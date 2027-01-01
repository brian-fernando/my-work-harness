import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { write } from '../helpers.ts';
import { git, NAME, project, task, user } from './project.ts';

describe('GitService commits and creation', () => {
  test('commits only the named files and keeps what the user staged', async () => {
    const { harness } = project();
    const { worktree } = await harness.git.createBranch(task, user);
    write(worktree, 'a.txt', 'a');
    write(worktree, 'b é.txt', 'b');
    git(worktree, 'add', 'b é.txt');
    expect((await harness.git.commit(NAME, 'a', ['a.txt'], user)).files).toEqual(['a.txt']);
    expect(git(worktree, '-c', 'core.quotePath=false', 'status', '--porcelain')).toBe('A  "b é.txt"');
    expect((await harness.git.commit(NAME, 'b', ['b é.txt'], user)).files).toEqual(['b é.txt']);
    expect(git(worktree, 'status', '--porcelain')).toBe('');
    expect(readdirSync(git(worktree, 'rev-parse', '--git-dir')).filter((name) => name.startsWith('harness-index'))).toEqual([]);
  }, 60_000);

  test('allows removing a credential file, and refuses a repository inside the worktree', async () => {
    const { root, harness } = project();
    write(root, '.env', 'X=1');
    git(root, 'checkout', '--quiet', '-b', 'seed');
    git(root, 'add', '-f', '.env');
    git(root, 'commit', '--quiet', '-m', 'seed');
    git(root, 'push', '--quiet', 'origin', 'seed:develop');
    const { worktree } = await harness.git.createBranch(task, user);
    rmSync(join(worktree, '.env'));
    const { commit } = await harness.git.commit(NAME, 'remove it', ['.'], user);
    await harness.git.push(NAME, commit, user);
    git(worktree, 'init', '--quiet', 'inner');
    write(worktree, 'inner/x', 'x');
    git(join(worktree, 'inner'), 'add', '.');
    git(join(worktree, 'inner'), '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '--quiet', '-m', 'x');
    await expect(harness.git.commit(NAME, 'x', ['.'], user)).rejects.toThrow(/another Git repository/);
  }, 60_000);

  test('a failed creation leaves nothing behind, and a deleted branch can be created again', async () => {
    const { root, harness } = project();
    write(root, '.gitattributes', '* filter=broken\n');
    git(root, 'checkout', '--quiet', '-b', 'seed');
    git(root, 'add', '.');
    git(root, 'commit', '--quiet', '-m', 'seed');
    git(root, 'push', '--quiet', 'origin', 'seed:develop');
    git(root, 'config', 'filter.broken.smudge', 'false');
    git(root, 'config', 'filter.broken.required', 'true');
    await expect(harness.git.createBranch(task, user)).rejects.toThrow(/worktree failed/);
    expect(git(root, 'branch', '--list', NAME)).toBe('');
    git(root, 'config', '--unset', 'filter.broken.smudge');
    git(root, 'config', '--unset', 'filter.broken.required');
    const { worktree } = await harness.git.createBranch(task, user);
    git(root, 'worktree', 'remove', worktree);
    git(root, 'branch', '-D', NAME);
    await expect(harness.git.createBranch({ ...task, base: 'main' }, user)).resolves.toMatchObject({ base: 'main' });
  }, 60_000);
});
