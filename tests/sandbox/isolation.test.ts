import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { createDocker } from '../../core/sandbox/docker.ts';
import { tempDir, write } from '../helpers.ts';
import { commands, left, prepare, project, ready, required, run } from './real-docker.ts';

test.runIf(required)('Docker is there, as this environment promises', () => expect(ready).toBe(true));

describe.skipIf(!ready)('what code in the sandbox can reach', { timeout: 120_000 }, () => {
  prepare();

  test('cannot reach the network, this computer, secrets or anything outside its copy of the files', async () => {
    const probe = `
      const fs = require('fs'), net = require('net'), dns = require('dns/promises'), os = require('os');
      const connect = (host, port) => new Promise((done) => {
        const socket = net.connect({ host, port, timeout: 1500 }, () => done('OPEN'));
        socket.on('error', (error) => done(error.code)).on('timeout', () => { socket.destroy(); done('timeout'); });
      });
      const attempt = (work) => { try { return work(); } catch (error) { return error.code; } };
      (async () => console.log('RESULT' + JSON.stringify({
        internet: await connect('1.1.1.1', 443), host: await connect('host.docker.internal', 4870), gateway: await connect('172.17.0.1', 22),
        dns: await dns.lookup('registry.npmjs.org').then(() => 'OPEN', (error) => error.code),
        interfaces: Object.keys(os.networkInterfaces()),
        env: process.env, user: process.getuid(),
        socket: fs.existsSync('/var/run/docker.sock') || fs.existsSync('/run/docker.sock'),
        mounts: fs.readFileSync('/proc/self/mountinfo', 'utf8').split('\\n').filter((line) => / - (9p|virtiofs|drvfs|fuse|cifs|nfs)/.test(line)),
        root: attempt(() => fs.writeFileSync('/etc/passwd', 'x')), git: fs.existsSync('/work/.git'),
        status: fs.readFileSync('/proc/self/status', 'utf8').match(/(CapEff|CapBnd|NoNewPrivs|Seccomp):\\s*\\w+/g),
        memory: fs.readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim(), pids: fs.readFileSync('/sys/fs/cgroup/pids.max', 'utf8').trim(),
        files: fs.readdirSync('/work').sort(),
      })))();`;
    process.env['HARNESS_TEST_MARKER'] = 'from-this-computer';
    const { root, harness } = project({
      ...commands, 'package.json': { scripts: { test: 'node probe.js' } }, 'probe.js': probe,
      '.env': 'A=1', 'server.key': 'x', '.npmrc': 'x=1', 'ignored.txt': 'x', 'new file ü.txt': 'x',
    });
    write(root, 'not-added.txt', 'x');
    write(root, '.harness/data.txt', 'ignored, so it stays out');
    const result = await run(harness);
    delete process.env['HARNESS_TEST_MARKER'];
    expect(result).toMatchObject({ status: 'passed', exitCode: 0 });
    const seen = JSON.parse(/RESULT(.*)/.exec(result.output ?? '')?.[1] ?? '{}');
    for (const way of ['internet', 'host', 'gateway', 'dns']) expect(seen[way], way).toMatch(/^(E[A-Z_]+|timeout)$/);
    expect(seen.interfaces).toEqual(['lo']);
    expect(JSON.stringify(seen.env)).not.toMatch(/from-this-computer|https?_proxy|token|windows|\/users\//i);
    expect(seen).toMatchObject({ user: 1000, socket: false, mounts: [], root: 'EACCES', git: false, memory: String(512 * 1024 * 1024), pids: '1024' });
    expect(seen.status.map((line: string) => line.replace(/\s+/g, '')).toSorted()).toEqual(['CapBnd:0000000000000000', 'CapEff:0000000000000000', 'NoNewPrivs:1', 'Seccomp:2']);
    expect(seen.files).toEqual(['.gitignore', 'commands', 'harness.config.json', 'ignored.txt', 'new file ü.txt', 'not-added.txt', 'package.json', 'probe.js'].toSorted());
    expect(left(harness)).toBe('');
  });

  test('gets exact files, returns the real result, and cannot change the project', async () => {
    const script = `test "$(./tool.sh)" = ok && test "$(wc -c < data.bin)" = 256 && test "$(cat ${'deep/'.repeat(25)}file.txt)" = deep && echo changed > package.json && echo CHECKED && exit 3`;
    const { root, harness, git } = project({ ...commands, 'package.json': { scripts: { test: script } }, [`${'deep/'.repeat(25)}file.txt`]: 'deep' });
    write(root, 'tool.sh', '#!/bin/sh\necho ok\n');
    chmodSync(join(root, 'tool.sh'), 0o755);
    writeFileSync(join(root, 'data.bin'), Buffer.from(Array.from({ length: 256 }, (_, index) => index)));
    git('add', '.');
    // As on Windows, where only the index can hold this, so it must count before it is committed.
    git('config', 'core.filemode', 'false');
    git('update-index', '--chmod=+x', 'tool.sh');
    const result = await run(harness);
    expect(result).toMatchObject({ status: 'failed', exitCode: 3, output: expect.stringContaining('CHECKED') });
    expect(harness.events.read({ type: 'sandbox.failed' })).toMatchObject([{ payload: { runId: result.id, exitCode: 3 } }]);
    expect(readFileSync(join(root, 'package.json'), 'utf8')).toContain('scripts');
  });

  test('reports the exit codes of a script as they are', async () => {
    const { harness } = project({ ...commands, 'package.json': { scripts: { a: 'echo useful; exit 124', b: 'echo useful; exit 125' } } });
    const [a, b] = await Promise.all([run(harness, { script: 'a' }), run(harness, { script: 'b' })]);
    expect(a).toMatchObject({ status: 'failed', exitCode: 124, output: expect.stringMatching(/useful$/) });
    expect(b).toMatchObject({ status: 'failed', exitCode: 125, output: expect.stringMatching(/useful$/) });
  });

  test('refuses a Docker that runs on another computer', async () => {
    process.env['DOCKER_HOST'] = 'tcp://192.0.2.1:2375';
    try {
      await expect(createDocker(tempDir())(['version'])).rejects.toThrow(/another computer/);
    } finally {
      delete process.env['DOCKER_HOST'];
    }
  });
});
