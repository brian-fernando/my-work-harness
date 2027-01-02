import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, test } from 'vitest';
import { loadConfig } from '../../core/config/index.ts';
import { AgentDefinition, TaskRequest, TaskResponse } from '../../core/contracts/index.ts';
import { Database, migrate } from '../../core/database/index.ts';
import { createLogger } from '../../core/observability/logger.ts';
import { findCredentials, REDACTED, redact } from '../../core/security/redact.ts';
import { agentJson, open, tempDir, USER, write } from '../helpers.ts';

describe('configuration', () => {
  test('has safe defaults', () => {
    const config = loadConfig(tempDir());
    expect(config.git.protectedBranches).toEqual(['main', 'develop', 'staging']);
    expect(config.storage.maxMegabytes).toBe(2048);
  });
  test('cannot remove the default protected branches', () => {
    const root = tempDir();
    write(root, 'harness.config.json', { git: { protectedBranches: ['release'] } });
    expect(loadConfig(root).git.protectedBranches).toEqual(['main', 'develop', 'staging', 'release']);
  });
  test('rejects unknown settings and broken JSON', () => {
    const root = tempDir();
    write(root, 'harness.config.json', { limits: { maxRetry: 1 } });
    expect(() => loadConfig(root)).toThrow(/maxRetry/);
    write(root, 'harness.config.json', '{');
    expect(() => loadConfig(root)).toThrow(/not valid JSON/);
    write(root, 'harness.config.json', { storage: { traceRetentionDays: 1e9 } });
    expect(() => loadConfig(root)).toThrow(/traceRetentionDays/);
  });
  test('accepts the byte order mark that Windows tools add', () => {
    const root = tempDir();
    write(root, 'harness.config.json', '\uFEFF{"logLevel":"warn"}');
    expect(loadConfig(root).logLevel).toBe('warn');
  });
});

describe('contracts', () => {
  const response = {
    taskId: 'T-1', agentId: 'qa-engineer', correlationId: crypto.randomUUID(), status: 'completed', summary: 'Done', questions: [],
    deliverables: [], filesModified: [], tests: { executed: 2, passed: 2, failed: 0 },
    knownIssues: [], risks: [], recommendations: [], nextSteps: [],
  };
  test('a task cannot be completed with failing or invented test results', () => {
    expect(TaskResponse.safeParse(response).success).toBe(true);
    expect(TaskResponse.safeParse({ ...response, status: 'needs-input' }).success).toBe(false);
    expect(TaskResponse.safeParse({ ...response, tests: { executed: 2, passed: 1, failed: 1 } }).success).toBe(false);
    expect(TaskResponse.safeParse({ ...response, tests: { executed: 1, passed: 2, failed: 0 } }).success).toBe(false);
    expect(TaskResponse.safeParse({ ...response, tests: { executed: 2, passed: 0, failed: 0 } }).success).toBe(false);
  });
  test('a task request needs every field and allows no others', () => {
    const request: TaskRequest = {
      taskId: 'T-1', projectId: 'P-1', correlationId: crypto.randomUUID(), sourceAgent: 'orchestrator',
      destinationAgent: 'qa-engineer', objective: 'Test it', context: '', requirements: [], dependencies: [],
      acceptanceCriteria: ['Works'], priority: 'normal', permissions: [], outputContract: 'task-response@1',
    };
    expect(TaskRequest.safeParse(request).success).toBe(true);
    expect(TaskRequest.safeParse({ ...request, extra: 1 }).success).toBe(false);
    for (const key of Object.keys(request)) {
      expect(TaskRequest.safeParse({ ...request, [key]: undefined }).success, key).toBe(false);
    }
  });
  test.each(['workspace.write', 'git.write', 'sandbox.execute', 'database.migrate', 'deploy.production'])(
    'operations agents cannot request %s',
    (permission) => {
      const agent = agentJson({ kind: 'operations', permissions: [permission] });
      expect(AgentDefinition.safeParse(agent).success).toBe(false);
    },
  );
});

describe('redaction', () => {
  test('knows common keys of other services, and encrypted and PGP keys', () => {
    const body = 'QUJD'.repeat(16);
    const keys = [
      ['sk', 'live', 'a1'.repeat(12)].join('_'), ['xoxb', '123456789012', 'abcdefghij'].join('-'), `AI${'za'}${'b2'.repeat(17)}c`,
      ['glpat', 'c3'.repeat(10)].join('-'), ['npm', 'd4'.repeat(18)].join('_'),
      ['-----BEGIN RSA PRIVATE', `KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00\n\n${body}\n`].join(' '),
      ['-----BEGIN PGP PRIVATE', `KEY BLOCK-----\nVersion: 1\n\n${body}\n`].join(' '),
      ['------BEGIN PRIVATE', `KEY-----\n-${body}\n`].join(' '),
    ];
    for (const key of keys) {
      expect(findCredentials(`x = ${key}`), key).toBe(true);
      expect(redact(key), key).not.toContain(key.slice(-20, -2));
    }
    for (const text of ['xoxb-your-token-here', 'npm_config_cache', '-----BEGIN PRIVATE KEY-----\nComment: none\n']) {
      expect(findCredentials(text), text).toBe(false);
      expect(redact(`${text} after`), text).toContain(' after');
    }
    const start = performance.now();
    findCredentials(`-----BEGIN PRIVATE KEY-----${'Comment: '.repeat(20_000)}`);
    findCredentials(`-----BEGIN PRIVATE KEY-----${'Comment: a\n'.repeat(20_000)}`);
    redact('-----BEGIN PRIVATE KEY-----'.repeat(4_000));
    expect(performance.now() - start).toBeLessThan(1_000);
  });
  test('hides secrets but keeps token counts', () => {
    const jwt = `eyJ${'a'.repeat(10)}.${'b'.repeat(10)}.${'c'.repeat(10)}`;
    expect(
      redact({
        apiKey: 'x', access_token: 'x', accessToken: 'x', maxTokens: 5, tokensUsed: 7,
        nested: [{ note: `key sk-ant-${'a'.repeat(30)} end`, url: 'https://me:hunter2@host/x', jwt }],
      }),
    ).toEqual({
      apiKey: REDACTED, access_token: REDACTED, accessToken: REDACTED, maxTokens: 5, tokensUsed: 7,
      nested: [{ note: `key ${REDACTED} end`, url: `https://me:${REDACTED}@host/x`, jwt: REDACTED }],
    });
  });
  test('covers other token names, embedded tokens and passwords with @', () => {
    const jwt = `eyJ${'a'.repeat(10)}.${'b'.repeat(10)}.${'c'.repeat(10)}`;
    expect(redact({ apiToken: 'x', botToken: 'x' })).toEqual({ apiToken: REDACTED, botToken: REDACTED });
    expect(redact(`session-${jwt}`)).toBe(REDACTED);
    expect(redact('https://u:p@ssw0rd@h/x')).toBe(`https://u:${REDACTED}@h/x`);
  });
  test('stays fast on hostile input', () => {
    const start = performance.now();
    redact('eyJaaaaaaaa-'.repeat(20_000));
    expect(performance.now() - start).toBeLessThan(1_000);
  });
  test('logging keeps errors and dates, and never throws', () => {
    const lines: string[] = [];
    const logger = createLogger('info', (line) => lines.push(line));
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    logger.info('a', { error: new Error('boom'), when: new Date(0), big: 1n });
    logger.info('b', circular);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({ error: { message: 'boom' }, when: '1970-01-01T00:00:00.000Z', big: '1' });
    expect(JSON.parse(lines[1] ?? '')).toMatchObject({ message: 'b', note: expect.any(String) });
  });
  test('applies to logs, which respect the level', () => {
    const lines: string[] = [];
    const logger = createLogger('info', (line) => lines.push(line));
    logger.debug('hidden');
    logger.info('shown', { password: 'hunter2' });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({ level: 'info', message: 'shown', password: REDACTED });
  });
});

describe('migrations', () => {
  const setup = () => {
    const root = tempDir();
    write(root, 'm/V001__a.sql', 'CREATE TABLE a (x INTEGER) STRICT;');
    return { folder: join(root, 'm'), root, db: new Database(':memory:') };
  };
  test('apply once', () => {
    const { folder, db } = setup();
    expect(migrate(db, folder)).toEqual(['V001__a.sql']);
    expect(migrate(db, folder)).toEqual([]);
  });
  test('roll back completely when one fails', () => {
    const { folder, root, db } = setup();
    write(root, 'm/V002__b.sql', 'CREATE TABLE b (x INTEGER); BROKEN;');
    expect(() => migrate(db, folder)).toThrow(/V002__b.sql/);
    expect(db.all("SELECT name FROM sqlite_schema WHERE type = 'table'")).toEqual([]);
  });
  test('refuse edited files, gaps and newer databases', () => {
    const { folder, root, db } = setup();
    migrate(db, folder);
    write(root, 'm/V001__a.sql', 'CREATE TABLE a (y INTEGER);');
    expect(() => migrate(db, folder)).toThrow(/changed after/);
    write(root, 'gap/V002__b.sql', 'SELECT 1;');
    expect(() => migrate(db, join(root, 'gap'))).toThrow(/expected V001/);
    write(root, 'empty/readme.txt', 'x');
    expect(() => migrate(db, join(root, 'empty'))).toThrow(/newer version/);
  });
});

describe('database', () => {
  const setup = () => {
    const db = new Database(':memory:');
    db.script('CREATE TABLE t (x INTEGER) STRICT');
    return { db, add: (x: number) => db.run('INSERT INTO t VALUES (:x)', { x }), values: () => db.all('SELECT x FROM t').map((row) => row['x']) };
  };
  test('undoes a nested failure that the caller handles', () => {
    const { db, add, values } = setup();
    const fired: string[] = [];
    db.transaction(() => {
      add(1);
      db.afterCommit(() => fired.push('outer'));
      try {
        db.transaction(() => { add(2); db.afterCommit(() => fired.push('inner')); throw new Error('no'); });
      } catch { /* handled */ }
      db.transaction(() => add(3));
    });
    expect(values()).toEqual([1, 3]);
    expect(fired).toEqual(['outer']);
  });
  test('a failing after-commit callback does not hide that the data was saved', () => {
    const { db, add, values } = setup();
    const fired: string[] = [];
    db.transaction(() => {
      add(1);
      db.afterCommit(() => { throw new Error('expected by this test'); });
      db.afterCommit(() => fired.push('second'));
    });
    expect(values()).toEqual([1]);
    expect(fired).toEqual(['second']);
  });
  test('can be created by several processes at once', async () => {
    const root = tempDir();
    const app = pathToFileURL(join(import.meta.dirname, '../../backend/app.ts')).href;
    const script = `import { createHarness } from ${JSON.stringify(app)}; createHarness(${JSON.stringify(root)}).close();`;
    await Promise.all(
      Array.from({ length: 6 }, () => promisify(execFile)(process.execPath, ['--input-type=module', '-e', script])),
    );
    expect(open(root).events.read({ type: 'database.migrated' })).toHaveLength(1);
  }, 30_000);
});

describe('event log', () => {
  test('delivers events in order when a listener appends another', () => {
    const { events } = open(tempDir());
    const seen: string[] = [];
    events.subscribe((event) => { if (event.type === 'a.first') events.append({ type: 'a.second', actor: USER }); });
    events.subscribe((event) => seen.push(event.type));
    events.append({ type: 'a.first', actor: USER });
    expect(seen).toEqual(['a.first', 'a.second']);
  });
  test('survives a restart and continues from a position', () => {
    const root = tempDir();
    const first = open(root);
    const event = first.events.append({ type: 'task.created', actor: USER, taskId: 'T-1', payload: { title: 'x' } });
    first.close();
    const second = open(root);
    expect(second.events.read({ taskId: 'T-1' })).toEqual([event]);
    expect(second.events.read({ afterSeq: event.seq })).toEqual([]);
    expect(readdirSync(root)).toEqual(['.harness']);
  });
  test('cannot be rewritten', () => {
    const { db, events } = open(tempDir());
    events.append({ type: 'task.created', actor: USER });
    expect(() => db.run('UPDATE events SET type = :t', { t: 'x.y' })).toThrow(/append-only/);
    expect(() => db.run('DELETE FROM events')).toThrow(/append-only/);
    expect(() => db.run('INSERT OR REPLACE INTO events SELECT * FROM events')).toThrow(/append-only/);
  });
  test('publishes only committed events, and survives a broken listener', () => {
    const { db, events } = open(tempDir());
    const seen: string[] = [];
    events.subscribe(() => { throw new Error('broken'); });
    const stop = events.subscribe((event) => seen.push(event.type));
    expect(() => db.transaction(() => { events.append({ type: 'task.lost', actor: USER }); throw new Error('no'); })).toThrow('no');
    db.transaction(() => { events.append({ type: 'task.kept', actor: USER }); expect(seen).toEqual([]); });
    stop();
    events.append({ type: 'task.later', actor: USER });
    expect(seen).toEqual(['task.kept']);
    expect(events.read({ type: 'task.lost' })).toEqual([]);
  });
  test('rejects malformed events and redacts payloads', () => {
    const { events } = open(tempDir());
    expect(() => events.append({ type: 'Bad', actor: USER })).toThrow(/invalid event/);
    expect(events.append({ type: 'a.b', actor: USER, payload: { password: 'x' } }).payload).toEqual({ password: REDACTED });
  });
});

describe('tracing', () => {
  test('hides secrets and adds the trace to log lines', async () => {
    const { db, tracer } = open(tempDir());
    const lines: string[] = [];
    await tracer.span('work', { password: 'x' }, () => createLogger('info', (line) => lines.push(line)).info('inside'));
    const span = db.get('SELECT * FROM spans');
    expect(span).toMatchObject({ status: 'ok', attributes: JSON.stringify({ password: REDACTED }) });
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({ traceId: span?.['trace_id'], spanId: span?.['id'] });
  });
  test('links nested work, records failures and prunes', async () => {
    const { db, tracer } = open(tempDir());
    await expect(
      tracer.span('outer', {}, () => tracer.span('inner', {}, () => { throw new Error('boom'); })),
    ).rejects.toThrow('boom');
    const inner = db.get("SELECT * FROM spans WHERE name = 'inner'");
    const outer = db.get("SELECT * FROM spans WHERE name = 'outer'");
    expect(inner).toMatchObject({ parent_id: outer?.['id'], trace_id: outer?.['trace_id'], status: 'error' });
    expect(tracer.prune(1)).toBe(0);
    db.run("UPDATE spans SET started_at = '2000-01-01T00:00:00.000Z'");
    expect(tracer.prune(1)).toBe(2);
  });
});
