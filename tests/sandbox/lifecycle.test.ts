import { describe, expect, test, vi } from 'vitest';
import { BASE_IMAGE } from '../../core/sandbox/index.ts';
import { USER } from '../helpers.ts';
import { commands, CONFIG, docker, labelOf, left, prepare, project, ready, run } from './real-docker.ts';

describe.skipIf(!ready)('limits and clean-up of the sandbox', { timeout: 120_000 }, () => {
  prepare();

  test('is stopped at its limits for time and disk space, and when the user stops it', async () => {
    const config = { sandbox: { ...CONFIG.sandbox, seconds: 10, maxParallel: 3 } };
    const { harness } = project({ ...commands, 'package.json': { scripts: {
      forever: 'echo hanging; trap "" TERM; while :; do sleep 1; done', fill: 'while :; do echo filling; head -c 20000000 /dev/zero > big$((i=i+1)); sleep 0.1; done', wait: 'sleep 100',
    } } }, config);
    const stop = new AbortController();
    const check = expect(harness.sandbox.run({ script: 'wait' }, { actor: USER, signal: stop.signal })).rejects.toThrow('enough');
    await vi.waitFor(() => expect(left(harness)).toMatch(/harness-/), { timeout: 40_000, interval: 1_000 });
    stop.abort(new Error('enough'));
    await check;
    const [forever, fill] = await Promise.all([run(harness, { script: 'forever' }), run(harness, { script: 'fill' })]);
    expect(forever).toMatchObject({ output: expect.stringContaining('hanging'), status: 'timed-out', reason: expect.stringContaining('10 seconds') });
    expect(fill).toMatchObject({ output: expect.stringContaining('filling'), status: 'stopped', reason: expect.stringContaining('100 MB') });
    expect(harness.sandbox.recent(3).map((item) => item.status).toSorted()).toEqual(['stopped', 'stopped', 'timed-out']);
    expect(left(harness)).toBe('');
  });

  test('removes what a crash left behind, and nothing of anyone else', async () => {
    const { harness } = project({ ...commands, 'package.json': { scripts: { test: 'echo hi' } } });
    const id = '00000000-0000-4000-8000-000000000000';
    const start = (name: string, label: string) => docker('run', '--detach', '--rm', '--name', name, '--label', label, '--network', 'none', BASE_IMAGE, 'sleep', '60');
    const foreign = `someone-else-${process.pid}`;
    start(`harness-${id}`, labelOf(harness));
    start(foreign, 'other=1');
    try {
      harness.db.run(`INSERT INTO sandbox_runs (id, script, status, pid, started_at, expires_at) VALUES ('${id}', 'test', 'running', ${process.pid}, '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z')`);
      await expect(run(harness)).resolves.toMatchObject({ status: 'passed' });
      expect(harness.sandbox.recent(5).map((item) => item.status)).toEqual(['passed', 'interrupted']);
      expect(left(harness)).toBe('');
      expect(docker('ps', '--filter', `name=${foreign}`, '--format', '{{.Names}}')).toBe(foreign);
    } finally {
      docker('rm', '--force', foreign);
    }
  });
});
