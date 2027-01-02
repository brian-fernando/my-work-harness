import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { TOKEN, write } from '../helpers.ts';
import { AGENT, git, NAME, project, task, user } from './project.ts';

describe('GitService content and ownership', () => {
  test('shows agents the changes of a branch without credential files and secrets', async () => {
    const { harness } = project();
    const { worktree } = await harness.git.createBranch(task, user);
    write(worktree, '.env', 'DB_PASSWORD=hunter2\n');
    write(worktree, 'my keys/a b.pem', 'hunter2\n');
    write(worktree, 'pay.ts', `const key = '${TOKEN}'; // hunter2\n`);
    write(worktree, 'ok.txt', 'diff --git a/x b/x\nvisible\n');
    write(worktree, 'readme.md', 'changed\n');
    git(worktree, 'add', '--force', '.');
    const { patch, withheld, files } = await harness.git.diffForAgents(NAME);
    expect(withheld.toSorted()).toEqual(['.env', 'my keys/a b.pem', 'pay.ts']);
    expect(files).toHaveLength(5);
    expect(patch).not.toContain('hunter2');
    expect(patch).toContain('+visible');
    expect(patch).toContain('-hello\n+changed');
    const part = await harness.git.diffForAgents(NAME, 'ok');
    expect(part.patch).toContain('+visible');
    expect(part.patch).not.toContain('+changed');
    expect(Object.keys(part).at(-1)).toBe('patch');
  });
  test('hides a key from agents when only a line below it changes', async () => {
    const { root, harness } = project();
    const body = 'QUJD'.repeat(16);
    const key = (port: number) => `${['-----BEGIN', 'PRIVATE KEY-----'].join(' ')}\n${body}\n${['-----END', 'PRIVATE KEY-----'].join(' ')}\nport=${port}\n`;
    write(root, 'notes.txt', key(1));
    git(root, 'switch', '--quiet', 'develop');
    git(root, 'add', '.');
    git(root, 'commit', '--quiet', '-m', 'key');
    git(root, 'push', '--quiet', 'origin', 'develop');
    const { worktree } = await harness.git.createBranch(task, user);
    write(worktree, 'notes.txt', key(2));
    write(worktree, 'readme.md', `Files with ${['-----BEGIN', 'PRIVATE KEY-----'].join(' ')} are refused.\nafter\n`);
    git(worktree, 'add', '.');
    expect(git(worktree, 'diff', '--cached')).toContain(body);
    const { patch, withheld } = await harness.git.diffForAgents(NAME);
    expect(withheld).toEqual(['notes.txt']);
    expect(patch).not.toContain(body);
    // A header that is only mentioned must not hide what follows.
    expect(patch).toContain('+after');
  });
  test('does not run hooks', async () => {
    const { root, harness } = project();
    for (const hook of ['pre-commit', 'post-checkout', 'pre-push', 'reference-transaction']) {
      write(root, `.git/hooks/${hook}`, `#!/bin/sh\necho ran >> "${root.replaceAll('\\', '/')}/hooked"\n`);
    }
    const { worktree } = await harness.git.createBranch(task, user);
    write(worktree, 'a.txt', 'a');
    const { commit } = await harness.git.commit(NAME, 'x', ['.'], user);
    await harness.git.push(NAME, commit, user);
    expect(existsSync(join(root, 'hooked'))).toBe(false);
  }, 60_000);

  test('keeps credentials out of commits, messages and earlier commits', async () => {
    const { harness } = project();
    const { worktree } = await harness.git.createBranch(task, user);
    const secret = `ghp_${'a1B2'.repeat(9)}`;
    write(worktree, '.env', 'X=1');
    await expect(harness.git.commit(NAME, 'x', ['.'], user)).rejects.toThrow(/\.env looks like a credential file/);
    expect(git(worktree, 'diff', '--cached', '--name-only')).toBe('');
    expect(readFileSync(join(worktree, '.env'), 'utf8')).toBe('X=1');
    write(worktree, '.env', '');
    execFileSync(process.execPath, ['-e', 'require("fs").unlinkSync(".env")'], { cwd: worktree });
    write(worktree, 'a.txt', `token = ${secret}\n`);
    await expect(harness.git.commit(NAME, 'x', ['.'], user)).rejects.toThrow(/looks like a credential/);
    await expect(harness.git.commit(NAME, `- ${secret}`, ['.'], user)).rejects.toThrow(/looks like a credential/);

    git(worktree, 'add', '.');
    git(worktree, 'commit', '--quiet', '-m', 'by hand');
    write(worktree, 'a.txt', 'clean\n');
    const { commit } = await harness.git.commit(NAME, 'remove it', ['.'], user);
    await expect(harness.git.push(NAME, commit, user)).rejects.toThrow(/looks like a credential/);
    expect(JSON.stringify(harness.events.latest(1000))).not.toContain(secret);
  }, 60_000);

  test('pushes only the approved commit and never forces', async () => {
    const { remote, harness } = project();
    const { worktree } = await harness.git.createBranch(task, user);
    write(worktree, 'a.txt', '1');
    const first = (await harness.git.commit(NAME, 'one', ['.'], user)).commit;
    write(worktree, 'a.txt', '2');
    const second = (await harness.git.commit(NAME, 'two', ['.'], user)).commit;
    await expect(harness.git.push(NAME, first, user)).rejects.toMatchObject({ code: 'CONFLICT' });
    await harness.git.push(NAME, second, user);
    const theirs = git(remote, 'commit-tree', '-p', second, '-m', 'theirs', `${second}^{tree}`);
    git(remote, 'update-ref', `refs/heads/${NAME}`, theirs);
    write(worktree, 'a.txt', '3');
    const third = (await harness.git.commit(NAME, 'three', ['.'], user)).commit;
    await expect(harness.git.push(NAME, third, user)).rejects.toThrow(/push failed/);
    expect(git(remote, 'rev-parse', NAME)).toBe(theirs);
  }, 60_000);

  test('an agent can write only to the branch of its own task', async () => {
    const { harness } = project();
    await harness.git.createBranch(task, { actor: AGENT, taskId: 'T-1' });
    await expect(harness.git.validate(NAME, { actor: AGENT, taskId: 'T-2' })).rejects.toThrow(/another task/);
    await expect(harness.git.validate(NAME, { actor: AGENT })).rejects.toThrow(/another task/);
    await expect(harness.git.validate(NAME, { actor: AGENT, taskId: 'T-1' })).resolves.toMatchObject({ base: 'develop' });
  }, 30_000);

  test('leaves branches alone that it did not create, and asks for an unclear base', async () => {
    const { root, harness } = project();
    git(root, 'branch', 'feature/HAR-9-mine');
    await expect(harness.git.validate('feature/HAR-9-mine', user)).rejects.toThrow(/not created by the harness/);
    await expect(harness.git.createBranch({ ...task, ticket: 'HAR-9', description: 'mine' }, user)).rejects.toThrow(/already exists/);
    await expect(harness.git.createBranch({ ...task, type: 'vulnerability' }, user)).rejects.toThrow(/which branch/);
    await expect(harness.git.createBranch({ ...task, base: 'feature/HAR-9-mine' }, user)).rejects.toThrow(/base must be one of/);
    await expect(harness.git.createBranch({ ...task, type: 'hotfix' }, user)).resolves.toMatchObject({ base: 'main' });
  }, 30_000);

  test('finds credentials that a file format or a Git attribute would hide', async () => {
    const { harness } = project();
    const { worktree } = await harness.git.createBranch(task, user);
    const pem = ['-----BEGIN PRIVATE', 'KEY-----\\nMII'].join(' ') + 'a'.repeat(60);
    const cases: [string, string | Buffer][] = [
      ['utf16.txt', Buffer.from(`\ufefftoken=${TOKEN}\r\n`, 'utf16le')],
      ['z.cfg', `token=${TOKEN}`],
      ['sa.json', JSON.stringify({ key: 'x' }).replace('x', pem)],
    ];
    write(worktree, '.gitattributes', '*.cfg -diff\n');
    await harness.git.commit(NAME, 'attributes', ['.'], user);
    for (const [name, content] of cases) {
      writeFileSync(join(worktree, name), content);
      await expect(harness.git.commit(NAME, 'x', [name], user), name).rejects.toThrow(/looks like a credential/);
    }
  }, 60_000);

  test('finds a credential file that a merge by hand added, and shows files that were removed again', async () => {
    const { root, harness } = project();
    const { worktree } = await harness.git.createBranch(task, user);
    write(worktree, 'dump.csv', 'private');
    await harness.git.commit(NAME, 'Add readme', ['.'], user);
    rmSync(join(worktree, 'dump.csv'));
    const { commit } = await harness.git.commit(NAME, 'Tidy', ['.'], user);
    const { commits } = await harness.git.pushPreview(NAME, commit, user);
    expect(commits.map((item) => item.files)).toEqual([['D dump.csv'], ['A dump.csv']]);

    git(root, 'checkout', '--quiet', '-b', 'other');
    write(root, 'other.txt', 'x');
    git(root, 'add', '.');
    git(root, 'commit', '--quiet', '-m', 'other');
    git(worktree, 'merge', '--quiet', '--no-commit', '--no-ff', 'other');
    write(worktree, '.env', 'X=1');
    await expect(harness.git.commit(NAME, 'x', ['.'], user)).rejects.toThrow(/unfinished/);
    git(worktree, 'add', '.');
    git(worktree, 'commit', '--quiet', '-m', 'merge');
    await expect(harness.git.push(NAME, git(worktree, 'rev-parse', 'HEAD'), user)).rejects.toThrow(/\.env looks like/);
  }, 60_000);
});
