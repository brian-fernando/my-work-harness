import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, rmSync, statSync, utimesSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { HarnessConfig } from '../config/index.ts';
import type { Actor } from '../contracts/index.ts';
import type { Database, Row } from '../database/index.ts';
import type { EventLog } from '../event-bus/index.ts';
import type { Entry } from '../sandbox/tar.ts';
import { findCredentials, redact } from '../security/redact.ts';
import { HarnessError } from '../shared/errors.ts';
import { assertWorkingBranch, branchName, type BranchType, isProtected } from './branches.ts';
import type { GitRunner } from './git-runner.ts';

const NETWORK_MS = 120_000;
const MAX_PATCH = 200_000;
const DIFF = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--submodule=short'];
export const CREDENTIAL_FILE = /(^|\/)(\.env(\.(?!example$)[^/]*)?|id_(rsa|dsa|ecdsa|ed25519)|[^/]+\.(pem|pfx|p12|key))$/i;

export interface GitContext {
  actor: Actor;
  projectId?: string | undefined;
  taskId?: string | undefined;
}

export interface ManagedBranch {
  branch: string;
  base: string;
  baseCommit: string;
  worktree: string;
  projectId?: string;
  taskId?: string;
}

/** A copy of files for the sandbox, and what differs from the folder they came from. */
export interface Snapshot {
  entries: Entry[];
  withheld: string[];
  submodules: string[];
  /** Files that Git LFS keeps elsewhere. */
  pointers: string[];
}

export interface BranchDiff {
  files: string[];
  truncated: boolean;
  patch: string;
}

export interface CreateBranch {
  type: BranchType;
  ticket: string;
  description: string;
  base?: string | undefined;
}

/**
 * The only code that writes to Git. It works only on branches it created, in their own worktrees, and has no merge,
 * force-push or delete function. Every write names its full destination, so a change of branch cannot redirect it.
 */
export class GitService {
  readonly #root: string;
  readonly #config: HarnessConfig;
  readonly #db: Database;
  readonly #events: EventLog;
  readonly #git: GitRunner;
  readonly #token: () => Promise<string | undefined>;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(
    root: string,
    config: HarnessConfig,
    db: Database,
    events: EventLog,
    git: GitRunner,
    token: () => Promise<string | undefined>,
  ) {
    this.#root = resolve(root);
    this.#config = config;
    this.#db = db;
    this.#events = events;
    this.#git = git;
    this.#token = token;
  }

  // Reading

  async status(branch?: string): Promise<{ branch: string; commit: string; protected: boolean; changes: string[] }> {
    const cwd = branch ? this.#managed(branch).worktree : this.#root;
    const current = (await this.#read(['symbolic-ref', '--quiet', '--short', 'HEAD'], cwd, [1])) || '(detached)';
    const commit = (await this.#read(['rev-parse', '--verify', '--quiet', 'HEAD'], cwd, [1])) || '(none)';
    const changes = await this.#read(['status', '--porcelain=v1', '--untracked-files=normal'], cwd);
    return {
      branch: current,
      commit,
      protected: isProtected(current, this.#config.git.protectedBranches),
      changes: changes.split('\n').filter(Boolean),
    };
  }

  async branches(): Promise<{ name: string; commit: string; protected: boolean; managed: boolean }[]> {
    const managed = new Set(this.#db.all('SELECT branch FROM git_branches').map((row) => row['branch']));
    const out = await this.#read([
      'for-each-ref', '--format=%(refname) %(objectname:short)', 'refs/heads', 'refs/remotes/origin',
    ]);
    return out.split('\n').filter(Boolean).flatMap((line) => {
      const [ref = '', commit = ''] = line.split(' ');
      if (ref === 'refs/remotes/origin/HEAD') return [];
      const name = ref.replace(/^refs\/(heads|remotes)\//, '');
      const short = name.replace(/^origin\//, '');
      return [{
        name, commit, protected: isProtected(short, this.#config.git.protectedBranches), managed: managed.has(short),
      }];
    });
  }

  async history(branch: string | undefined, limit: number): Promise<{ commit: string; at: string; author: string; subject: string }[]> {
    const ref = branch ? await this.#resolve(branch) : 'HEAD';
    const out = await this.#read(['log', `--max-count=${limit}`, '--format=%h%x1f%cI%x1f%an%x1f%s', ref, '--']);
    return out.split('\n').filter(Boolean).map((line) => {
      const [commit = '', at = '', author = '', subject = ''] = line.split('\x1f');
      return { commit, at, author, subject };
    });
  }

  /** Regular files that Git tracks. Ignored and untracked files, links and submodules are left out. */
  async trackedFiles(): Promise<string[]> {
    const out = await this.#read(['ls-files', '--cached', '--stage', '-z']);
    const files = out.split('\0').filter((line) => line.startsWith('100')).map((line) => line.slice(line.indexOf('\t') + 1));
    return [...new Set(files)];
  }

  /**
   * The files of a branch, or of the project folder, as they are now, for the sandbox. Read through Git, so that text has
   * the line endings that Git stores, and files keep their modes, which Windows does not have. Ignored files, credential files and .npmrc stay out.
   */
  async snapshot(branch?: string): Promise<Snapshot> {
    const cwd = branch === undefined ? this.#root : this.#managed(branch).worktree;
    const index = resolve(cwd, await this.#read(['rev-parse', '--git-path', `harness-index-${randomUUID()}`], cwd));
    try {
      const run = async (args: string[], stdin?: string) =>
        (await this.#git.run(args, { cwd, index, timeoutMs: NETWORK_MS, bytes: true, ...(stdin !== undefined && { stdin }) })).out;
      // Starts from the user's own index, which knows about modes that were only staged and about sparse checkouts.
      const own = resolve(cwd, await this.#read(['rev-parse', '--git-path', 'index'], cwd));
      if (existsSync(own)) {
        // Git compares this time with the times of the files to find those that changed right after it was written.
        const { atime, mtime } = statSync(own);
        copyFileSync(own, index);
        utimesSync(index, atime, mtime);
      }
      const listed = Buffer.from(await run(['ls-files', '-v', '-z']), 'latin1').toString('utf8').split('\0');
      // A lowercase letter marks files whose changes Git was told to ignore.
      const unwatched = listed.filter((line) => /^[a-z] /.test(line));
      // The letter S marks files that Git leaves alone. Those that are missing are outside a sparse checkout.
      const skipped = listed.filter((line) => /^s /i.test(line) && existsSync(resolve(cwd, line.slice(2))));
      for (const [option, lines] of [['--no-assume-unchanged', unwatched], ['--no-skip-worktree', skipped]] as const) {
        if (lines.length > 0) await run(['update-index', option, '-z', '--stdin'], lines.map((line) => `${line.slice(2)}\0`).join(''));
      }
      // Nothing is written back to the folder, so a user's strict setting for line endings does not matter here.
      await run(['-c', 'core.safecrlf=false', 'add', '--all', '--', '.']);
      const list = Buffer.from(await run(['ls-files', '--stage', '-z']), 'latin1').toString('utf8');
      const files = list.split('\0').filter(Boolean).map((line) => {
        const [mode = '', id = ''] = line.split(' ');
        return { mode, id, path: line.slice(line.indexOf('\t') + 1) };
      });
      const secret = ({ path }: { path: string }) => CREDENTIAL_FILE.test(path) || /(^|\/)\.npmrc$/i.test(path);
      // Mode 160000 is another repository, whose files are not part of this one.
      const wanted = files.filter((file) => file.mode !== '160000' && !secret(file));
      const data = Buffer.from(await run(['cat-file', '--batch'], wanted.map(({ id }) => `${id}\n`).join('')), 'latin1');
      let at = 0;
      const entries = wanted.map(({ mode, path }): Entry => {
        const start = data.indexOf('\n', at) + 1;
        const size = Number(data.toString('latin1', at, start).split(' ')[2]);
        at = start + size + 1;
        return { path, content: data.subarray(start, start + size), kind: mode === '120000' ? 'link' : mode === '100755' ? 'executable' : 'file' };
      });
      const paths = (list: { path: string }[]) => list.map(({ path }) => path);
      return {
        entries,
        withheld: paths(files.filter(secret)),
        submodules: paths(files.filter(({ mode }) => mode === '160000')),
        pointers: paths(entries.filter(({ content }) => content.length < 1_024 && content.toString('utf8').startsWith('version https://git-lfs.github.com/spec/'))),
      };
    } finally {
      rmSync(index, { force: true });
      rmSync(`${index}.lock`, { force: true });
    }
  }

  /** Everything the branch changes against its base, including work that is not committed yet. */
  async diff(branch: string): Promise<BranchDiff> {
    const [files, patch] = await Promise.all([this.#changedFiles(branch), this.#patch(branch)]);
    return { files, ...shorten(patch) };
  }

  /** The same for agents, without the contents of credential files and of files that contain something like a secret. */
  async diffForAgents(branch: string, prefix = ''): Promise<BranchDiff & { withheld: string[] }> {
    // Judged by whole files. A short patch can show a key without the line that tells what it is.
    const [files, patch, whole] = await Promise.all([this.#changedFiles(branch), this.#patch(branch), this.#patch(branch, ['--unified=1000000'])]);
    const secret = (part: string) => CREDENTIAL_FILE.test(pathOf(part)) || findCredentials(part);
    const withheld = new Set([...partsOf(whole), ...partsOf(patch)].filter(secret).map(pathOf));
    const shown = partsOf(patch).filter((part) => pathOf(part).startsWith(prefix) && !withheld.has(pathOf(part)));
    // The patch comes last, because a long result is cut off at the end.
    return { files, withheld: [...withheld], ...shorten(shown.join('')) };
  }

  async #changedFiles(branch: string): Promise<string[]> {
    const { worktree, baseCommit } = this.#managed(branch);
    const [changed, untracked] = await Promise.all([
      this.#read([...DIFF, '--name-status', baseCommit, '--'], worktree),
      this.#read(['ls-files', '--others', '--exclude-standard'], worktree),
    ]);
    return [
      ...changed.split('\n').filter(Boolean).map((line) => line.replaceAll('\t', ' ')),
      ...untracked.split('\n').filter(Boolean).map((line) => `? ${line}`),
    ];
  }

  async #patch(branch: string, options: readonly string[] = []): Promise<string> {
    const { worktree, baseCommit } = this.#managed(branch);
    return `${await this.#read([...DIFF, '--no-renames', '--src-prefix=a/', '--dst-prefix=b/', ...options, baseCommit, '--'], worktree)}\n`;
  }

  /** The address that pull requests go to. Refuses a remote that pushes to a different place than it fetches from. */
  async remoteUrl(): Promise<string> {
    const push = await this.#read(['remote', 'get-url', '--push', '--all', 'origin']);
    const fetch = await this.#read(['remote', 'get-url', '--all', 'origin']);
    if (push !== fetch || push.includes('\n')) {
      throw new HarnessError('CONFLICT', 'the remote "origin" must have one address, used for both fetch and push');
    }
    return push;
  }

  // Writing

  /** Updates only refs/remotes/origin, whatever the repository's own fetch settings say. */
  async fetch(): Promise<void> {
    await this.#git.run(
      ['fetch', '--no-tags', '--no-recurse-submodules', '--refmap=', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*'],
      { cwd: this.#root, timeoutMs: NETWORK_MS, token: await this.#token() },
    );
  }

  /** Creates a branch and its own worktree. The user's checkout is not touched. */
  async createBranch(input: CreateBranch, context: GitContext): Promise<ManagedBranch> {
    const branch = branchName(input.type, input.ticket, input.description);
    return this.#write('create', branch, context, async () => {
      const base = this.#baseFor(input);
      await this.fetch();
      const existing = (await this.branches()).map(({ name }) => name.replace(/^origin\//, '').toLowerCase());
      if (existing.includes(branch.toLowerCase())) throw new HarnessError('CONFLICT', `branch ${branch} already exists`);
      const baseCommit = await this.#read(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${base}^{commit}`], this.#root, [1]);
      if (!baseCommit) throw new HarnessError('NOT_FOUND', `the base branch ${base} does not exist on the remote`);
      const worktree = join(this.#config.dataDir, 'worktrees', branch.replace('/', '-'));
      if (existsSync(worktree)) throw new HarnessError('CONFLICT', `${worktree} already exists`);

      try {
        await this.#git.run(['worktree', 'add', '--no-track', '-b', branch, worktree, baseCommit], {
          cwd: this.#root, timeoutMs: NETWORK_MS,
        });
        this.#save({ branch, base, baseCommit, worktree }, context);
      } catch (error) {
        // Nothing here existed a moment ago, and the branch goes only if it still points at its start.
        await this.#read(['worktree', 'remove', '--force', worktree]).catch(() => {});
        await this.#read(['update-ref', '-d', `refs/heads/${branch}`, baseCommit]).catch(() => {});
        throw error;
      }
      return this.#managed(branch);
    });
  }

  #save({ branch, base, baseCommit, worktree }: ManagedBranch, context: GitContext): void {
      this.#db.transaction(() => {
        // A row can remain from an earlier branch of this name that the user has deleted.
        this.#db.run(
          `INSERT OR REPLACE INTO git_branches VALUES (:branch, :base, :baseCommit, :worktree, :projectId, :taskId, :by, :at)`,
          {
            branch, base, baseCommit, worktree,
            projectId: context.projectId ?? null,
            taskId: context.taskId ?? null,
            by: `${context.actor.kind}:${context.actor.id}`,
            at: new Date().toISOString(),
          },
        );
        this.#record('git.branch-created', context, { branch, base, baseCommit });
      });
  }

  /**
   * Commits the named paths. Builds the commit directly, so no hook runs and only this branch can move. Uses an index
   * of its own, so that nothing else the user staged is included and a refused commit changes nothing.
   */
  async commit(branch: string, message: string, paths: readonly string[], context: GitContext): Promise<{ commit: string; files: string[] }> {
    return this.#write('commit', branch, context, async () => {
      const { worktree } = await this.#verify(branch, context);
      await this.#refuseUnfinished(worktree);
      await this.#token().catch(() => {}); // So that the stored token itself is recognized.
      refuseSecretIn(message);
      const index = resolve(worktree, await this.#read(['rev-parse', '--git-path', `harness-index-${randomUUID()}`], worktree));
      const run = async (args: string[], stdin?: string) =>
        (await this.#git.run(args, { cwd: worktree, index, ...(stdin !== undefined && { stdin }) })).out.trim();
      try {
        const parent = await run(['rev-parse', '--verify', 'HEAD']);
        await run(['read-tree', parent]);
        await run(['add', '--all', '--', ...paths]);
        const names = async (...filter: string[]) =>
          (await run(['diff', '--cached', '--name-only', '-z', '--no-renames', ...filter, parent])).split('\0').filter(Boolean);
        const files = await names();
        if (files.length === 0) throw new HarnessError('CONFLICT', 'there is nothing to commit');
        this.#refuseCredentials(await names('--diff-filter=d'), await run([...PATCH, '--cached', parent]));
        // Mode 160000 is another repository inside this one. Its content would not be committed.
        if (/^:\d+ 160000 /m.test(await run(['diff', '--cached', '--raw', '--no-renames', parent]))) {
          throw new HarnessError('CONFLICT', 'the changes contain another Git repository');
        }
        const tree = await run(['write-tree']);
        const commit = await run(['commit-tree', tree, '-p', parent, '-F', '-'], message);
        await run(['update-ref', '-m', 'commit: by the harness', `refs/heads/${branch}`, commit, parent]);
        this.#record('git.committed', context, { branch, commit, files: files.length });
        // Brings the user's own index up to date for these files only.
        await this.#git.run(['reset', '--quiet', '--pathspec-from-file=-', '--pathspec-file-nul'], {
          cwd: worktree, stdin: files.join('\0'), allow: [1],
        });
        return { commit, files };
      } finally {
        rmSync(index, { force: true });
        rmSync(`${index}.lock`, { force: true });
      }
    });
  }

  /** What a push would publish: every commit with its files, because history shows files that a later commit removed. */
  async pushPreview(branch: string, commit: string, context: GitContext): Promise<{ remote: string; commits: { commit: string; files: string[] }[] }> {
    return this.#guarded('push', branch, context, async () => {
      const { worktree } = await this.#verify(branch, context, commit);
      const log = await this.#read(['log', '--format=%x00%h %s', '--name-status', '--no-renames', '-m', ...unpublished(commit)], worktree);
      return {
        remote: withoutUser(await this.remoteUrl()),
        commits: log.split('\0').slice(1).map((entry) => {
          const [title = '', ...files] = entry.split('\n').filter(Boolean);
          return { commit: title, files: files.map((line) => line.replaceAll('\t', ' ')) };
        }),
      };
    });
  }

  /** Publishes exactly the given commit to the branch of the same name. Never forces. */
  async push(branch: string, commit: string, context: GitContext): Promise<{ commit: string }> {
    return this.#write('push', branch, context, async () => {
      const { worktree } = await this.#verify(branch, context, commit);
      await this.remoteUrl();
      const token = await this.#token();
      // Every commit, not only the end result: a secret that was added and removed again is still published.
      const log = (...args: string[]) => this.#read(['log', ...args, ...unpublished(commit)], worktree);
      refuseSecretIn(await log('--format=%B%an%ae'));
      const names = await log('--format=', '--name-only', '--no-renames', '--diff-filter=d', '-m');
      this.#refuseCredentials(names.split('\n').filter(Boolean), await log('--format=', ...PATCH.slice(1), '-p', '-m'));

      await this.#git.run(
        ['-c', 'push.followTags=false', 'push', '--no-recurse-submodules', '--porcelain', 'origin', `${commit}:refs/heads/${branch}`],
        { cwd: worktree, timeoutMs: NETWORK_MS, token },
      );
      const published = await this.remoteCommit(branch);
      if (published !== commit) throw new HarnessError('CONFLICT', `${branch} on the remote is not at ${commit}`);
      this.#record('git.pushed', context, { branch, commit });
      return { commit };
    });
  }

  async remoteCommit(branch: string): Promise<string | undefined> {
    const ref = `refs/heads/${branch}`;
    const { out } = await this.#git.run(['ls-remote', 'origin', ref], {
      cwd: this.#root, timeoutMs: NETWORK_MS, token: await this.#token(),
    });
    return out.split('\n').map((line) => line.split('\t')).find(([, name]) => name?.trim() === ref)?.[0];
  }

  /** Checks a pull request before it is opened. The target must be a protected branch and the commit must be published. */
  async verifyPullRequest(branch: string, commit: string, target: string, context: GitContext): Promise<void> {
    await this.#guarded('pull-request', branch, context, async () => {
      await this.#verify(branch, context, commit);
      if (!this.#config.git.protectedBranches.includes(target)) {
        throw new HarnessError('INVALID_INPUT', `a pull request must target one of: ${this.#config.git.protectedBranches.join(', ')}`);
      }
      if ((await this.remoteCommit(branch)) !== commit) {
        throw new HarnessError('CONFLICT', `push ${commit} to ${branch} before opening a pull request`);
      }
    });
  }

  /** Throws if the harness may not write to this branch now. */
  async validate(branch: string, context: GitContext): Promise<ManagedBranch> {
    return this.#guarded('validate', branch, context, () => this.#verify(branch, context));
  }

  // Checks

  #baseFor({ type, base }: CreateBranch): string {
    const { integrationBranch, productionBranch, securityBranch, protectedBranches } = this.#config.git;
    const chosen = base ?? (type === 'hotfix' ? productionBranch : type === 'vulnerability' ? securityBranch : integrationBranch);
    if (!chosen) {
      throw new HarnessError('INVALID_INPUT', `which branch should the fix start from? Pass base=${integrationBranch} or another, or set git.securityBranch`);
    }
    if (!protectedBranches.includes(chosen)) {
      throw new HarnessError('INVALID_INPUT', `the base must be one of: ${protectedBranches.join(', ')}`);
    }
    return chosen;
  }

  async #verify(branch: string, context: GitContext, commit?: string): Promise<ManagedBranch> {
    assertWorkingBranch(branch, this.#config.git.protectedBranches);
    const managed = this.#managed(branch);
    if (context.actor.kind === 'agent' && (managed.taskId === undefined || managed.taskId !== context.taskId)) {
      throw new HarnessError('PERMISSION_DENIED', `${branch} belongs to another task`);
    }
    const ref = `refs/heads/${branch}`;
    // A branch can be an alias of another one. Writing to it would then move that other branch.
    const alias = await this.#read(['symbolic-ref', '--quiet', ref], this.#root, [1]);
    if (alias) throw new HarnessError('PERMISSION_DENIED', `${branch} is an alias of ${alias}`);
    if (!existsSync(join(managed.worktree, '.git'))) {
      throw new HarnessError('NOT_FOUND', `the worktree of ${branch} is missing: ${managed.worktree}`);
    }
    const active = await this.#read(['symbolic-ref', '--quiet', 'HEAD'], managed.worktree, [1]);
    if (active !== ref) {
      throw new HarnessError('PERMISSION_DENIED', `the worktree of ${branch} is on ${active || 'no branch'}`);
    }
    if (commit !== undefined) {
      const head = await this.#read(['rev-parse', '--verify', ref], managed.worktree);
      if (head !== commit) throw new HarnessError('CONFLICT', `${branch} is at ${head}, not at ${commit}`);
    }
    return managed;
  }

  /** Committing now would record conflict markers as resolved, or lose the second parent of a merge. */
  async #refuseUnfinished(worktree: string): Promise<void> {
    const folder = resolve(worktree, await this.#read(['rev-parse', '--git-dir'], worktree));
    const unfinished = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'].some((name) => existsSync(join(folder, name)));
    if (unfinished || (await this.#read(['ls-files', '--unmerged'], worktree))) {
      throw new HarnessError('CONFLICT', `a merge or rebase is unfinished in ${worktree}. Finish or cancel it with Git first`);
    }
  }

  #refuseCredentials(files: readonly string[], patch: string): void {
    const file = files.find((name) => CREDENTIAL_FILE.test(name));
    if (file) throw new HarnessError('PERMISSION_DENIED', `${file} looks like a credential file and cannot be committed or pushed`);
    const added = patch.split('\n').filter((line) => !line.startsWith('-') && !line.startsWith(' ')).join('\n');
    refuseSecretIn(added);
  }

  #managed(branch: string): ManagedBranch {
    // The column ignores case, but Git names must match exactly.
    const row = this.#db.get('SELECT * FROM git_branches WHERE branch = :branch COLLATE BINARY', { branch });
    if (!row) throw new HarnessError('PERMISSION_DENIED', `${branch} was not created by the harness, so it is left alone`);
    return toManaged(row);
  }

  async #resolve(branch: string): Promise<string> {
    for (const ref of [`refs/heads/${branch}`, `refs/remotes/${branch}`]) {
      const commit = await this.#read(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], this.#root, [1]);
      if (commit) return commit;
    }
    throw new HarnessError('NOT_FOUND', `branch ${branch} does not exist`);
  }

  async #read(args: readonly string[], cwd = this.#root, allow: readonly number[] = []): Promise<string> {
    return (await this.#git.run(args, { cwd, allow })).out.trimEnd();
  }

  /** One write at a time, so that checks still hold when the write happens. */
  #write<T>(action: string, branch: string, context: GitContext, work: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(() => this.#guarded(action, branch, context, work));
    this.#queue = result.catch(() => {});
    return result;
  }

  /** Logs every refused attempt as a violation. */
  async #guarded<T>(action: string, branch: string, context: GitContext, work: () => Promise<T>): Promise<T> {
    try {
      assertWorkingBranch(branch, this.#config.git.protectedBranches);
      return await work();
    } catch (error) {
      if (error instanceof HarnessError && error.code === 'PERMISSION_DENIED') {
        this.#record('git.denied', context, { action, branch: branch.slice(0, 200), reason: error.message });
      }
      throw error;
    }
  }

  #record(type: string, { actor, projectId, taskId }: GitContext, payload: Record<string, string | number>): void {
    this.#events.append({ type, actor, projectId, taskId, payload });
  }
}

function refuseSecretIn(text: string): void {
  if (findCredentials(text)) {
    throw new HarnessError('PERMISSION_DENIED', 'the changes contain something that looks like a credential. Remove it first');
  }
}

const unpublished = (commit: string) => [commit, '--not', '--remotes=origin', '--'];

/** An address can carry a token as its user name. */
export const withoutUser = (url: string): string => String(redact(url.replace(/^(https?:\/\/)[^/]*@/i, '$1')));

function shorten(patch: string): { truncated: boolean; patch: string } {
  const safe = String(redact(patch)).trimEnd();
  return { truncated: safe.length > MAX_PATCH, patch: safe.slice(0, MAX_PATCH) };
}

/** One part for each file. Lines of content start with a space, + or -, so only Git itself can write this at the start of a line. */
const partsOf = (patch: string): string[] => patch.split(/(?<=^|\n)(?=diff --git )/).filter((part) => part.startsWith('diff --git '));

/** From "diff --git a/path b/path". Without renames both halves are the same, so the path may contain anything. */
function pathOf(part: string): string {
  const names = part.slice('diff --git '.length, part.indexOf('\n'));
  return names.slice((names.length + 1) / 2).replace(/^"?b\/|"$/g, '');
}

// --text: otherwise a file marked as binary, or one line in .gitattributes, would hide its content from the check.
const PATCH = ['diff', '--text', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=0'];

const toManaged = (row: Row): ManagedBranch => ({
  branch: String(row['branch']),
  base: String(row['base']),
  baseCommit: String(row['base_commit']),
  worktree: String(row['worktree']),
  ...(row['project_id'] !== null && { projectId: String(row['project_id']) }),
  ...(row['task_id'] !== null && { taskId: String(row['task_id']) }),
});
