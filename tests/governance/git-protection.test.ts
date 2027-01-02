import { describe, expect, test } from 'vitest';
import { write } from '../helpers.ts';
import { denials, git, NAME, project, PROTECTED, task, user } from './project.ts';

describe('GitService', () => {
  test('creates a branch in its own worktree, commits and pushes, and leaves everything else alone', async () => {
    const { root, remote, harness, tips } = project();
    const before = tips();
    write(root, 'mine.txt', 'not committed');
    const { worktree, base } = await harness.git.createBranch(task, user);
    expect(base).toBe('develop');
    write(worktree, 'src/a.txt', 'a\n');
    const { commit, files } = await harness.git.commit(NAME, 'Add a', ['.'], user);
    expect(files).toEqual(['src/a.txt']);
    expect(git(worktree, 'status', '--porcelain')).toBe('');
    expect(await harness.git.pushPreview(NAME, commit, user)).toMatchObject({ commits: [{ files: ['A src/a.txt'] }] });
    await harness.git.push(NAME, commit, user);
    expect(git(remote, 'rev-parse', NAME)).toBe(commit);
    expect(tips()).toBe(before);
    expect(git(root, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
    expect(git(root, 'status', '--porcelain')).toBe('?? mine.txt');
    expect(harness.events.read({ type: 'git.pushed' })).toHaveLength(1);
  }, 60_000);

  test('refuses every write to a protected or unusual branch, and logs it', async () => {
    const { harness, tips } = project();
    const before = tips();
    const commit = before.split(/\s/)[1] ?? '';
    const names = [
      ...PROTECTED, 'Main', 'DEVELOP', 'refs/heads/main', 'refs/heads/Staging', 'feature/x', '--force', 'main:main',
      'feature/HAR-1-a/../../main', 'HEAD',
    ];
    for (const branch of names) {
      const attempts = [
        () => harness.git.commit(branch, 'x', ['.'], user),
        () => harness.git.push(branch, commit, user),
        () => harness.git.pushPreview(branch, commit, user),
        () => harness.git.validate(branch, user),
        () => harness.git.verifyPullRequest(branch, commit, 'develop', user),
      ];
      const logged = denials(harness).length;
      for (const attempt of attempts) await expect(attempt(), branch).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
      expect(denials(harness)).toHaveLength(logged + attempts.length);
    }
    expect(tips()).toBe(before);
  }, 30_000);

  test('cannot be redirected to a protected branch', async () => {
    const { root, harness, tips } = project();
    const before = tips();
    const { worktree } = await harness.git.createBranch(task, user);
    write(worktree, 'a.txt', 'a');

    git(worktree, 'checkout', '--quiet', '--ignore-other-worktrees', 'develop');
    await expect(harness.git.commit(NAME, 'x', ['.'], user)).rejects.toThrow(/is on refs\/heads\/develop/);
    git(worktree, 'checkout', '--quiet', NAME);

    git(root, 'symbolic-ref', `refs/heads/${NAME}`, 'refs/heads/develop');
    await expect(harness.git.commit(NAME, 'x', ['.'], user)).rejects.toThrow(/alias/);
    expect(tips()).toBe(before);
  }, 60_000);
});
