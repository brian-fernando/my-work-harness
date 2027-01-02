import { execFileSync } from 'node:child_process';
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { branchName, classify } from '../../core/git-governance/branches.ts';
import { repositoryOf } from '../../core/git-governance/github.ts';
import { installHooks } from '../../core/git-governance/hooks.ts';
import { open, tempDir, TOKEN, USER, write } from '../helpers.ts';
import { project, PROTECTED } from './project.ts';

describe('branch rules', () => {
  test('names follow the convention', () => {
    expect(branchName('bugfix', 'auth-102', 'Login: validation!')).toBe('bugfix/AUTH-102-login-validation');
    expect(() => branchName('feature', 'A-1', '!!!')).toThrow(/letter or digit/);
  });
  test.each([
    ['Add a new module', 'feature'],
    ['Implement a new workflow', 'implementation'],
    ['Fix incorrect validation', 'bugfix'],
    ['Fix SQL injection vulnerability', 'vulnerability'],
    ['Improve an existing algorithm without changing behavior', 'refactor'],
    ['Add automated tests', 'test'],
    ['Update technical documentation', 'docs'],
  ])('classifies "%s" as %s', (request, type) => expect(classify(request).type).toBe(type));
  test('asks when a request is ambiguous', () => {
    expect(classify('Fix the bug and refactor the module')).toEqual({ type: null, candidates: ['bugfix', 'refactor'] });
    expect(classify('Look at this')).toEqual({ type: null, candidates: [] });
  });
});

describe('GitHub settings', () => {
  const ruleset = JSON.parse(readFileSync(join(import.meta.dirname, '../../.github/rulesets/protected-branches.json'), 'utf8'));

  test('the supplied ruleset satisfies the check, and a bypass does not', async () => {
    const answers = (bypass: string) => (async (url: string) =>
      Response.json(url.includes('/rulesets/') ? { current_user_can_bypass: bypass } : ruleset.rules.map((rule: object) => ({ ...rule, ruleset_id: 1 })))
    ) as unknown as typeof fetch;
    const check = (bypass: string) => {
      const harness = open(tempDir(), { fetch: answers(bypass) });
      harness.secrets.set('github.token', TOKEN, USER);
      return harness.github.protection('o/r', PROTECTED, harness.config.git.requiredChecks);
    };
    expect((await check('never')).every((item) => item.protected)).toBe(true);
    expect((await check('always')).every((item) => item.protected)).toBe(false);
    expect(ruleset.conditions.ref_name.include).toEqual(['refs/heads/main', 'refs/heads/develop', 'refs/heads/staging']);
    expect(ruleset.bypass_actors).toEqual([]);
  });
  test('reads only github.com addresses', () => {
    expect(repositoryOf('https://github.com/o/r.git')).toBe('o/r');
    expect(repositoryOf('git@github.com:o/r.git')).toBe('o/r');
    for (const url of ['https://github.com.evil.test/o/r', 'https://evil.test/github.com/o/r', 'https://github.com/o/r/../x', '/tmp/r']) {
      expect(repositoryOf(url), url).toBeUndefined();
    }
  });
});

describe('local hooks', () => {
  test('say so when the repository uses another hooks folder', async () => {
    const { root } = project();
    appendFileSync(join(root, '.git/config'), '[core]\n\thooksPath = .husky\n');
    expect(await installHooks(root, 'source')).toEqual([expect.stringMatching(/^Not installed.*\.husky/)]);
  }, 30_000);

  const source = join(import.meta.dirname, '../../scripts/git-hooks');
  test('block commits and pushes to protected branches, and keep hooks that exist', async () => {
    const { root, tips } = project();
    const before = tips();
    write(root, '.git/hooks/pre-merge-commit', '#!/bin/sh\n# mine\n');
    expect(await installHooks(root, source)).toEqual(['pre-commit: installed', expect.stringMatching(/skipped/), 'pre-push: installed']);
    expect(readdirSync(join(root, '.git/hooks'))).toContain('pre-push');
    const real = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
    write(root, 'b.txt', 'b');
    real('add', '.');
    expect(() => real('commit', '-m', 'x')).toThrow(/protected/);
    real('checkout', '--quiet', '-b', 'feature/HAR-2-b');
    real('commit', '--quiet', '-m', 'x');
    expect(() => real('push', 'origin', 'HEAD:develop')).toThrow(/protected/);
    real('push', '--quiet', 'origin', 'HEAD');
    expect(tips()).toBe(before);
  }, 30_000);
});
