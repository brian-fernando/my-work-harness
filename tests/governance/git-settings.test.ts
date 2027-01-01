import { join } from 'node:path';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { GitRunner } from '../../core/git-governance/git-runner.ts';
import { tempDir, TOKEN, write } from '../helpers.ts';
import { git, NAME, project, task, user } from './project.ts';

describe('GitService against hostile settings', () => {
  test('a hostile repository setting cannot make fetch or push touch protected branches', async () => {
    const { root, remote, harness } = project();
    const old = git(root, 'rev-parse', 'develop');
    const { worktree } = await harness.git.createBranch(task, user);
    write(worktree, 'a.txt', 'a');
    const { commit } = await harness.git.commit(NAME, 'x', ['.'], user);
    git(root, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/heads/*');
    git(root, 'config', 'remote.origin.push', `refs/heads/${NAME}:refs/heads/main`);
    git(root, 'config', 'remote.origin.mirror', 'true');
    git(remote, 'update-ref', 'refs/heads/develop', git(remote, 'commit-tree', '-p', old, '-m', 'theirs', `${old}^{tree}`));
    await harness.git.fetch();
    await harness.git.push(NAME, commit, user);
    expect(git(root, 'rev-parse', 'develop')).toBe(old);
    expect(git(remote, 'rev-parse', 'main')).toBe(old);
  }, 60_000);

  test('refuses a remote with a second push address', async () => {
    const { root, harness } = project();
    git(root, 'config', 'remote.origin.pushurl', 'https://example.invalid/x.git');
    await expect(harness.git.remoteUrl()).rejects.toThrow(/one address/);
    const { worktree } = await harness.git.createBranch(task, user);
    write(worktree, 'a.txt', 'a');
    const { commit } = await harness.git.commit(NAME, 'x', ['.'], user);
    await expect(harness.git.push(NAME, commit, user)).rejects.toThrow(/one address/);
  }, 30_000);

  test('ignores Git settings in the environment', async () => {
    const { harness } = project();
    const other = project();
    vi.stubEnv('GIT_DIR', join(other.root, '.git'));
    vi.stubEnv('GIT_INDEX_FILE', join(other.root, 'index'));
    onTestFinished(() => { vi.unstubAllEnvs(); });
    await harness.git.createBranch(task, user);
    vi.unstubAllEnvs();
    expect(git(other.root, 'branch', '--list', NAME)).toBe('');
  }, 30_000);

  test('offers the stored token only to github.com', async () => {
    const root = tempDir();
    const runner = new GitRunner(join(root, 'none'));
    const ask = (host: string) =>
      runner.run(['credential', 'fill'], { cwd: root, token: TOKEN, stdin: `protocol=https\nhost=${host}\n\n`, allow: [128] });
    expect((await ask('github.com')).out).toContain(`password=${TOKEN}`);
    for (const host of ['github.com.evil.test', 'evil.test', 'gist.github.com']) expect((await ask(host)).out).not.toContain(TOKEN);
  }, 30_000);
});
