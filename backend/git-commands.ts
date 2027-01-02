import { z } from 'zod';
import type { CommandGate } from '../core/command-registry/index.ts';
import { BRANCH_TYPES, classify } from '../core/git-governance/branches.ts';
import { repositoryOf } from '../core/git-governance/github.ts';
import type { Handler } from '../core/security/invoke.ts';
import { HarnessError } from '../core/shared/errors.ts';
import type { Harness } from './app.ts';

const READ: CommandGate = { risk: 'read', permission: 'git.read' };
const WRITE: CommandGate = { risk: 'write', permission: 'git.write' };
/** These publish work, so each one needs its own approval. */
const PUBLISH: CommandGate = { risk: 'sensitive', permission: 'git.write' };

const branch = z.string().min(1).max(300);
const commit = z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/, 'use the full commit ID');
const any = z.unknown();

export function implementGitCommands({ commands, events, git, github, config }: Harness): void {
  // Commands with a preview publish to the remote, so their approval is tied to its address.
  const implement = <I extends z.ZodType>(name: string, gate: CommandGate, input: I, run: Handler<I>['run'], preview?: Handler<I>['preview']) =>
    commands.implement(`/git.${name}`, gate, { input, output: any, timeoutMs: 300_000, run, ...(preview && { preview, destination: () => git.remoteUrl() }) });

  const repository = async () => {
    const found = repositoryOf(await git.remoteUrl());
    if (!found) throw new HarnessError('UNAVAILABLE', 'the remote "origin" is not a GitHub repository');
    return found;
  };
  const protection = async () =>
    github.protection(await repository(), config.git.protectedBranches, config.git.requiredChecks);
  /** Local checks can be bypassed, so nothing is published until GitHub itself protects the branches. */
  const requireProtection = async () => {
    const open = (await protection()).filter((item) => !item.protected);
    if (open.length > 0) {
      const list = open.map((item) => `${item.branch} (${item.missing.join(', ')})`).join('; ');
      throw new HarnessError('UNAVAILABLE', `GitHub does not fully protect: ${list}. See docs/GOVERNANCE.md`);
    }
  };

  implement('status', READ, z.strictObject({ branch: branch.optional() }), (input) => git.status(input.branch));
  implement('branch-list', READ, z.strictObject({}), () => git.branches());
  implement('history', READ, z.strictObject({ branch: branch.optional(), limit: z.coerce.number().int().min(1).max(200).default(20) }), (input) =>
    git.history(input.branch, input.limit));
  implement('diff', READ, z.strictObject({ branch }), (input) => git.diff(input.branch));
  implement('fetch', { risk: 'write', permission: 'git.read' }, z.strictObject({}), async () => {
    await git.fetch();
    return { fetched: true };
  });
  implement('branch-classify', READ, z.strictObject({ request: z.string().trim().min(1).max(5_000) }), (input) => classify(input.request));
  implement('branch-validate', READ, z.strictObject({ branch }), async (input, context) => {
    const { worktree, base } = await git.validate(input.branch, context);
    return { writable: true, base, worktree };
  });
  implement('branch-protection-check', READ, z.strictObject({}), protection);

  implement('branch-create', WRITE,
    z.strictObject({
      type: z.enum(BRANCH_TYPES),
      ticket: z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,15}-\d{1,8}$/, 'use the form HAR-001'),
      description: z.string().trim().min(1).max(200),
      base: branch.optional(),
    }),
    (input, context) => git.createBranch(input, context));
  implement('commit', WRITE,
    z.strictObject({
      branch,
      message: z.string().trim().min(1).max(5_000),
      paths: z.array(z.string().min(1)).min(1).max(1_000).default(['.']),
    }),
    (input, context) => git.commit(input.branch, input.message, input.paths, context));

  implement('push', PUBLISH, z.strictObject({ branch, commit }),
    async (input, context) => {
      // Checked first, so that a protected branch is always refused and logged as such.
      await git.validate(input.branch, context);
      await requireProtection();
      return git.push(input.branch, input.commit, context);
    },
    async (input, context) => {
      const preview = await git.pushPreview(input.branch, input.commit, context);
      await requireProtection();
      return preview;
    });

  const PullRequest = z.strictObject({
    branch,
    commit,
    target: branch.default(config.git.integrationBranch),
    title: z.string().trim().min(1).max(200),
    body: z.string().trim().min(1).max(50_000),
  });
  implement('pull-request', PUBLISH, PullRequest,
    async (input, context) => {
      await git.verifyPullRequest(input.branch, input.commit, input.target, context);
      await requireProtection();
      const opened = await github.openPullRequest(await repository(), {
        head: input.branch, base: input.target, title: input.title, body: input.body,
      });
      const { actor, projectId, taskId } = context;
      events.append({
        type: 'git.pull-request-opened', actor, projectId, taskId, payload: { branch: input.branch, target: input.target, ...opened },
      });
      return opened;
    },
    async (input, context) => {
      await git.verifyPullRequest(input.branch, input.commit, input.target, context);
      await requireProtection();
      return { repository: await repository() };
    });
}
