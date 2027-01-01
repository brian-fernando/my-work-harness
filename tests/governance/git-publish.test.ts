import { cpSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { Harness } from '../../backend/app.ts';
import { open, TOKEN, USER, write, writeAgent } from '../helpers.ts';
import { AGENT, denials, git, NAME, project, task, user } from './project.ts';

describe('publishing commands', () => {
  const rules = (missing?: string) =>
    [{ type: 'deletion' }, { type: 'non_fast_forward' }, { type: 'pull_request' },
      { type: 'required_status_checks', parameters: { required_status_checks: [{ context: missing === 'other check' ? 'x' : 'check' }] } }]
      .filter((rule) => rule.type !== missing);

  function published(missing?: string) {
    const setup = project();
    const github = { missing };
    const requests: { url: string; method: string; body: unknown; auth: string | null }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      requests.push({ url, method: String(init.method), body: init.body && JSON.parse(String(init.body)), auth: new Headers(init.headers).get('authorization') });
      return Response.json(init.method === 'POST' ? { number: 7, html_url: 'https://github.com/o/r/pull/7' } : rules(github.missing));
    }) as unknown as typeof fetch;
    setup.harness.close();
    cpSync(join(import.meta.dirname, '../../commands'), join(setup.root, 'commands'), { recursive: true });
    const harness = open(setup.root, { fetch: fake });
    // The stand-in remote is a folder, so pretend that its address is on GitHub.
    harness.git.remoteUrl = async () => 'https://github.com/o/r.git';
    return { ...setup, harness, requests, github };
  }

  async function ready(harness: Harness) {
    const { worktree } = await harness.git.createBranch(task, user);
    write(worktree, 'a.txt', 'a');
    return (await harness.git.commit(NAME, 'x', ['.'], user)).commit;
  }
  const askFor = async (harness: Harness, id: string, input: object) => {
    await expect(harness.commands.execute(id, input, user)).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
    return harness.approvals.pending()[0]?.id ?? '';
  };

  test('a push waits for an approval, which works once and only for that commit', async () => {
    const { remote, harness } = published();
    const commit = await ready(harness);
    const input = { branch: NAME, commit };
    const id = await askFor(harness, '/git.push', input);
    expect(harness.approvals.get(id).details).toMatchObject({ commits: [{ files: ['A a.txt'] }] });
    await expect(harness.commands.execute('/git.push', input, { ...user, approvalId: id })).rejects.toThrow(/is pending/);
    harness.approvals.decide(id, 'approve', USER);
    await expect(harness.commands.execute('/git.push', { branch: NAME, commit: 'a'.repeat(40) }, { ...user, approvalId: id })).rejects.toThrow(/different operation/);
    await harness.commands.execute('/git.push', input, { ...user, approvalId: id });
    expect(git(remote, 'rev-parse', NAME)).toBe(commit);
    await expect(harness.commands.execute('/git.push', input, { ...user, approvalId: id })).rejects.toThrow(/is used/);
  }, 60_000);

  test('a protected branch is refused without asking for an approval', async () => {
    const { harness, tips } = published();
    const before = tips();
    await expect(harness.commands.execute('/git.push', { branch: 'main', commit: 'a'.repeat(40) }, user)).rejects.toThrow(/protected branch/);
    await expect(harness.commands.execute('/git.commit', { branch: 'develop', message: 'x' }, user)).rejects.toThrow(/protected branch/);
    expect(harness.approvals.pending()).toEqual([]);
    expect(denials(harness)).toHaveLength(2);
    expect(tips()).toBe(before);
  }, 30_000);

  test('nothing is published while GitHub lacks any of the rules, even after an approval', async () => {
    const { remote, harness, github, requests } = published();
    harness.secrets.set('github.token', TOKEN, USER);
    const commit = await ready(harness);
    const push = { branch: NAME, commit };
    const pull = { ...push, title: 'A', body: 'B' };
    const lacking = ['deletion', 'non_fast_forward', 'pull_request', 'required_status_checks', 'other check'];
    for (const rule of lacking) {
      github.missing = rule;
      await expect(harness.commands.execute('/git.push', push, user), rule).rejects.toThrow(/does not fully protect: main/);
    }
    expect(harness.approvals.pending()).toEqual([]);
    github.missing = undefined;
    const id = await askFor(harness, '/git.push', push);
    harness.approvals.decide(id, 'approve', USER);
    github.missing = 'deletion';
    await expect(harness.commands.execute('/git.push', push, { ...user, approvalId: id })).rejects.toThrow(/does not fully protect/);
    expect(git(remote, 'branch', '--list', NAME)).toBe('');

    await harness.git.push(NAME, commit, user);
    await expect(harness.commands.execute('/git.pull-request', pull, user)).rejects.toThrow(/does not fully protect/);
    github.missing = undefined;
    const second = await askFor(harness, '/git.pull-request', pull);
    harness.approvals.decide(second, 'approve', USER);
    github.missing = 'deletion';
    await expect(harness.commands.execute('/git.pull-request', pull, { ...user, approvalId: second })).rejects.toThrow(/does not fully protect/);
    expect(requests.every((request) => request.method === 'GET')).toBe(true);
  }, 60_000);

  test('an approval does not count for another remote', async () => {
    const { remote, harness } = published();
    const input = { branch: NAME, commit: await ready(harness) };
    const id = await askFor(harness, '/git.push', input);
    harness.approvals.decide(id, 'approve', USER);
    harness.git.remoteUrl = async () => 'https://github.com/other/public.git';
    await expect(harness.commands.execute('/git.push', input, { ...user, approvalId: id })).rejects.toThrow(/destination/);
    expect(git(remote, 'branch', '--list', NAME)).toBe('');
  }, 60_000);

  test('a pull request needs its exact commit on the remote, and no secret in its text', async () => {
    const { remote, harness } = published();
    const commit = await ready(harness);
    await expect(harness.git.verifyPullRequest(NAME, commit, 'develop', user)).rejects.toThrow(/before opening/);
    await harness.git.push(NAME, commit, user);
    const input = { branch: NAME, commit, title: 'A', body: `log: ${TOKEN}` };
    await expect(harness.commands.execute('/git.pull-request', input, user)).rejects.toThrow(/looks like a secret/);
    git(remote, 'update-ref', `refs/heads/${NAME}`, git(remote, 'rev-parse', 'main'));
    await expect(harness.git.verifyPullRequest(NAME, commit, 'develop', user)).rejects.toThrow(/before opening/);
  }, 60_000);

  test('opens a pull request, and can never merge one', async () => {
    const { harness, requests } = published();
    const commit = await ready(harness);
    await harness.git.push(NAME, commit, user);
    harness.secrets.set('github.token', TOKEN, USER);
    const input = { branch: NAME, commit, title: 'A', body: 'B' };
    await expect(harness.commands.execute('/git.pull-request', { ...input, target: 'other' }, user)).rejects.toThrow(/must target/);
    const id = await askFor(harness, '/git.pull-request', input);
    harness.approvals.decide(id, 'approve', USER);
    await expect(harness.commands.execute('/git.pull-request', input, { ...user, approvalId: id })).resolves.toEqual({ number: 7, url: 'https://github.com/o/r/pull/7' });
    const writes = requests.filter((request) => request.method !== 'GET');
    expect(writes).toEqual([{
      url: 'https://api.github.com/repos/o/r/pulls', method: 'POST', auth: `Bearer ${TOKEN}`,
      body: { head: NAME, base: 'develop', title: 'A', body: 'B' },
    }]);
    expect(harness.commands.list().some((command) => /merge|force|delete/.test(command.id))).toBe(false);
  }, 60_000);

  test('an agent without git.write cannot even ask', async () => {
    const { root, harness } = published();
    writeAgent(root, { commands: ['/git.push'], permissions: ['git.read'] });
    harness.refresh();
    harness.agents.approve(AGENT.id, harness.agents.get(AGENT.id).fingerprint, USER);
    await expect(harness.commands.execute('/git.push', { branch: NAME, commit: 'a'.repeat(40) }, { actor: AGENT })).rejects.toThrow(/lacks permission git.write/);
  }, 30_000);
});
