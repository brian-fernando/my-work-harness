import { cpSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { buildServer } from '../../backend/server.ts';
import { dispatch } from '../../backend/dispatch.ts';
import { open, tempDir, USER, write, writeAgent } from '../helpers.ts';
import { FakeProvider, never, report } from './fake-provider.ts';

const PORT = 4870;
const PASSWORD = 'correct horse battery';
const KEY = ['sk', 'ant', 'api03', 'y'.repeat(40)].join('-');

async function setup(provider: FakeProvider) {
  const root = tempDir();
  write(root, 'dist/index.html', '<h1>hi</h1>');
  cpSync(join(import.meta.dirname, '../../commands/system'), join(root, 'commands/system'), { recursive: true });
  write(root, 'commands/be/plan.json', {
    id: '/be.plan', title: 'Plan', description: 'A plan exists', risk: 'write', permission: 'task.manage', agent: 'backend-engineer', instructions: 'Plan it.',
  });
  writeAgent(root, { commands: ['/be.plan'], tools: [], permissions: [], limits: { maxTokens: 100_000, maxSeconds: 60, maxRetries: 0, maxCostUsd: 1 } });
  write(root, 'harness.config.json', { dashboard: { port: 4869 } });
  const harness = open(root, { provider });
  await harness.owner.setPassword(PASSWORD);
  const { token } = await harness.owner.signIn(PASSWORD);
  const server = buildServer(harness, { port: PORT, dist: `${root}/dist` });
  const call = async (method: 'GET' | 'POST', url: string, payload?: object, signedIn = true) => {
    const response = await server.inject({
      method, url, headers: { host: `127.0.0.1:${PORT}`, ...(signedIn && { authorization: `Bearer ${token}` }) }, ...(payload && { payload }),
    });
    return { status: response.statusCode, body: response.json<Record<string, never>>() as Record<string, any> };
  };
  const approve = () => harness.agents.approve('backend-engineer', harness.agents.get('backend-engineer').fingerprint, USER);
  return { root, harness, call, approve };
}

describe('agent work in the dashboard', () => {
  test('needs a session, an enabled agent and a command that an agent does', async () => {
    const { call, harness } = await setup(new FakeProvider());
    for (const [method, path] of [['GET', '/api/runs'], ['POST', '/api/runs'], ['POST', '/api/runs/0/cancel']] as const) {
      expect((await call(method, path, method === 'POST' ? {} : undefined, false)).status, path).toBe(401);
    }
    expect(await call('POST', '/api/runs', { command: '/be.plan', request: 'x' })).toMatchObject({ status: 409, body: { code: 'NOT_ENABLED' } });
    expect(await call('POST', '/api/runs', { command: '/system.health', request: 'x' })).toMatchObject({ status: 400 });
    expect(harness.ledger.recent()).toEqual([]);
  }, 20_000);
  test('starts work, shows its result and cost, and can stop it', async () => {
    const { call, approve } = await setup(new FakeProvider(report(), never));
    approve();
    expect((await call('GET', '/api/runs')).body).toMatchObject({ runs: [], spentUsd: 0, limitUsd: 50, commands: [{ id: '/be.plan', agent: 'backend-engineer', enabled: true }] });
    expect((await call('POST', '/api/runs', { command: '/be.plan', request: 'Add a page' })).status).toBe(202);
    expect((await call('GET', '/api/runs')).body).toMatchObject({ runs: [{ status: 'completed', request: 'Add a page', response: { deliverables: ['A plan'] } }], spentUsd: 0.0014 });
    expect((await call('POST', '/api/runs', { command: '/be.plan', request: 'Another' })).status).toBe(202);
    const running = (await call('GET', '/api/runs')).body['runs'][0];
    expect(running).toMatchObject({ status: 'running', request: 'Another' });
    expect((await call('POST', `/api/runs/${running.id}/cancel`, {})).status).toBe(200);
    await vi.waitFor(async () => expect((await call('GET', '/api/runs')).body['runs'][0].status).toBe('stopped'));
    expect((await call('POST', `/api/runs/${running.id}/cancel`, {})).status).toBe(409);
  }, 20_000);
});

describe('agent work and the rest of the harness', () => {
  test('long requests in any script are accepted, up to the stated length', async () => {
    const { call, approve } = await setup(new FakeProvider(report(), report()));
    approve();
    for (const request of ['\u0ba4'.repeat(50_000), 'a\n'.repeat(24_999)]) {
      expect((await call('POST', '/api/runs', { command: '/be.plan', request })).status).toBe(202);
    }
    expect((await call('POST', '/api/runs', { command: '/be.plan', request: 'a'.repeat(50_001) })).status).toBe(400);
  }, 20_000);
  test('the page closes runs that a dead process left behind', async () => {
    const { call, approve, harness } = await setup(new FakeProvider(never));
    approve();
    await call('POST', '/api/runs', { command: '/be.plan', request: 'x' });
    harness.db.run('UPDATE agent_runs SET pid = 2147483646');
    expect((await call('GET', '/api/runs')).body['runs'][0].status).toBe('interrupted');
    await harness.runtime.stop();
    await harness.commands.settled();
  }, 20_000);
  test('stopping the dashboard records how the work ended', async () => {
    const { approve, harness } = await setup(new FakeProvider(never));
    approve();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const before = process.listeners('SIGINT');
      const serving = dispatch(harness, USER, 'serve', []);
      await vi.waitFor(() => expect(log).toHaveBeenCalled());
      const work = harness.commands.execute('/be.plan', { request: 'x' }, { actor: USER });
      const ended = expect(work).rejects.toMatchObject({ code: 'CANCELLED' });
      await vi.waitFor(() => expect(harness.ledger.recent(1)[0]?.status).toBe('running'));
      for (const listener of process.listeners('SIGINT').filter((item) => !before.includes(item))) (listener as () => void)();
      await expect(serving).resolves.toBe(0);
      expect(harness.events.latest(3).map((event) => event.type)).toEqual(expect.arrayContaining(['run.stopped', 'command.failed']));
      await ended;
    } finally {
      log.mockRestore();
    }
  }, 20_000);
  test('the health check names commands whose agent is missing or does not list them', async () => {
    const { root, harness } = await setup(new FakeProvider());
    const command = { title: 'X', description: 'X', risk: 'write', permission: 'task.manage', instructions: 'X' };
    write(root, 'commands/be/typo.json', { ...command, id: '/be.typo', agent: 'backend-enginer' });
    write(root, 'commands/be/extra.json', { ...command, id: '/be.extra', agent: 'backend-engineer' });
    harness.refresh();
    const warnings = harness.health().warnings.join('\n');
    expect(warnings).toContain('command /be.typo names agent "backend-enginer"');
    expect(warnings).toContain('command /be.extra is missing from the list of agent "backend-engineer"');
  }, 20_000);
});

describe('agent work on the command line', () => {
  test('runs an agent and lists what it used', async () => {
    const { harness, approve } = await setup(new FakeProvider(report()));
    approve();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const table = vi.spyOn(console, 'table').mockImplementation(() => {});
    try {
      await expect(dispatch(harness, USER, 'be.plan', ['request=Add a page'])).resolves.toBe(0);
      expect(log.mock.calls.flat().join('')).toContain('"A plan"');
      await dispatch(harness, USER, 'system.usage', []);
      await dispatch(harness, USER, 'system.runs', []);
      expect(table.mock.calls[0]?.[0]).toMatchObject([{ agentId: 'backend-engineer', runs: 1, tokens: 150, estimatedCost: '$0.0014' }]);
      expect(table.mock.calls[1]?.[0]).toMatchObject([{ status: 'completed' }]);
    } finally {
      log.mockRestore();
      table.mockRestore();
    }
  }, 20_000);
  test('stores a Claude key, but not an administration key', async () => {
    const { harness } = await setup(new FakeProvider());
    harness.secrets.set('claude.api-key', KEY, USER);
    expect(harness.secrets.use('claude.api-key')).toBe(KEY);
    for (const wrong of [KEY.replace('api03', 'admin01'), 'sk-other', KEY.slice(0, 15)]) {
      expect(() => harness.secrets.set('claude.api-key', wrong, USER)).toThrow(/Nothing was stored/);
    }
  }, 20_000);
});
