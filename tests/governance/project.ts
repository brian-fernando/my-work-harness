import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';
import type { Harness } from '../../backend/app.ts';
import type { Actor } from '../../core/contracts/index.ts';
import { open, tempDir, USER, write } from '../helpers.ts';

export const AGENT: Actor = { kind: 'agent', id: 'backend-engineer' };
export const PROTECTED = ['main', 'develop', 'staging'];
export const user = { actor: USER };

/** The program itself. On Windows, the git.exe on the path only starts this one, which doubles the time. */
const GIT = join(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), 'git');
export const git = (cwd: string, ...args: string[]) =>
  execFileSync(GIT, ['-c', 'core.hooksPath=none', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** Prepared once per test file and then copied, because starting Git dozens of times is slow on Windows. */
let template: string | undefined;
afterAll(() => {
  if (template) rmSync(template, { recursive: true, force: true });
});
function prepare(): string {
  const folder = mkdtempSync(join(tmpdir(), 'harness-template-'));
  const [root, remote] = [join(folder, 'root'), join(folder, 'remote')];
  const identity = '[user]\n\tname = Test\n\temail = test@example.invalid\n[core]\n\tautocrlf = false\n';
  git(folder, 'init', '--quiet', '--bare', '--template=', 'remote');
  git(folder, 'init', '--quiet', '--template=', 'root');
  appendFileSync(join(root, '.git/config'), identity);
  appendFileSync(join(remote, 'config'), identity);
  write(root, 'readme.md', 'hello\n');
  write(root, '.gitignore', '.harness/\n');
  git(root, 'add', '.');
  git(root, 'commit', '--quiet', '-m', 'first');
  git(root, 'branch', '-M', 'main');
  git(root, 'branch', 'develop');
  git(root, 'branch', 'staging');
  git(root, 'push', '--quiet', remote, ...PROTECTED);
  return folder;
}

/** A project with the three protected branches on a remote, and the harness opened on it. */
export function project(): { root: string; remote: string; harness: Harness; tips: () => string } {
  template ??= prepare();
  const root = tempDir();
  const remote = tempDir();
  cpSync(join(template, 'root'), root, { recursive: true });
  cpSync(join(template, 'remote'), remote, { recursive: true });
  appendFileSync(
    join(root, '.git/config'),
    `[remote "origin"]\n\turl = ${remote.replaceAll('\\', '/')}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`,
  );
  const refs = (cwd: string) => git(cwd, 'for-each-ref', '--format=%(refname) %(objectname)', ...PROTECTED.map((name) => `refs/heads/${name}`));
  return { root, remote, harness: open(root), tips: () => `${refs(root)}\n${refs(remote)}` };
}
export const task = { type: 'feature', ticket: 'HAR-1', description: 'Add a thing' } as const;
export const NAME = 'feature/HAR-1-add-a-thing';
export const denials = (harness: Harness) => harness.events.read({ type: 'git.denied', limit: 1000 });
