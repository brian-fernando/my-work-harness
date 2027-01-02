import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, rmSync, utimesSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import type { Docker } from '../../core/sandbox/docker.ts';
import { installCommand, manifestsOf, scriptsOf } from '../../core/sandbox/node-project.ts';
import { type Entry, pack } from '../../core/sandbox/tar.ts';
import { dispatch } from '../../backend/dispatch.ts';
import { open, tempDir, USER, write, writeAgent } from '../helpers.ts';

const file = (path: string, content: unknown = ''): Entry => ({ path, kind: 'file', content: Buffer.from(typeof content === 'string' ? content : JSON.stringify(content)) });
const AGENT = { kind: 'agent', id: 'backend-engineer' } as const;

/** What a container prints, with the mark that the harness's wrapper adds when the command has ended. */
const printed = (args: readonly string[], text: string, seconds = 1) => `${text}\n${/echo ([0-9a-f-]{36}) \$\(\(/.exec(args.join(' '))?.[1]} ${seconds}\nKilled\n`;

function setup(answer: (args: readonly string[]) => Awaited<ReturnType<Docker>> | Promise<Awaited<ReturnType<Docker>>> | undefined = () => undefined, config: object = {}) {
  const root = tempDir();
  write(root, 'harness.config.json', config);
  write(root, 'package.json', { scripts: { test: 'x' } });
  write(root, 'commands/qa/run.json', { id: '/qa.run', title: 'Run', description: 'Runs tests', risk: 'write', permission: 'sandbox.execute' });
  writeAgent(root, { commands: ['/qa.run'], permissions: ['sandbox.execute'] });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd: root, stdio: 'ignore' });
  git('init', '--quiet');
  git('add', 'package.json');
  git('commit', '--quiet', '-m', 'first');
  const calls: (readonly string[])[] = [];
  const docker: Docker = async (args) => {
    calls.push(args);
    return (await answer(args)) ?? { code: 0, out: args[0] === 'version' ? 'linux\n' : args[0] === 'run' ? printed(args, 'fine') : '' };
  };
  const harness = open(root, { docker });
  const add = (path: string, content: unknown) => { write(root, path, content); git('add', '--force', path); };
  const run = (input: object = {}, actor: typeof USER | typeof AGENT = USER) => harness.commands.execute('/qa.run', input, { actor });
  return { root, harness, calls, run, add, git };
}

describe('sandbox rules', () => {
  test('every container is locked down and shares nothing with this computer', async () => {
    const { run, calls } = setup();
    await expect(run()).resolves.toMatchObject({ status: 'passed', output: 'fine' });
    const args = calls.find((call) => call[0] === 'run')?.join(' ') ?? '';
    for (const rule of ['--network none', '--user 1000:1000', '--cap-drop ALL', '--security-opt no-new-privileges', '--memory 4096m --memory-swap 4096m', '--pids-limit', '--cpus 4', '--rm', '--pull never']) {
      expect(args).toContain(rule);
    }
    for (const call of calls) expect(call.join(' ')).not.toMatch(/--volume|-v |--mount|--privileged|docker\.sock|--env|-e [A-Z]+=|--publish|--device|host\b(?!\.)/);
  });
  test('packages are installed in a network that leads only to the gate, and once for runs that start together', async () => {
    const images = new Set<string>();
    const { run, calls, add, harness } = setup((args) => {
      if (args[0] === 'commit') images.add(String(args[2]));
      if (args[0] === 'image' && args[1] === 'inspect') return { code: String(args[4]).includes('/base:') || images.has(String(args[4])) ? 0 : 1, out: '' };
      return undefined;
    });
    add('package.json', { dependencies: { a: '1' }, scripts: { test: 'x' } });
    add('package-lock.json', {});
    await Promise.all([run(), run()]);
    const all = calls.map((call) => call.join(' '));
    expect(all.filter((call) => call.startsWith('commit'))).toHaveLength(1);
    expect(all.find((call) => call.startsWith('network create'))).toContain('--internal');
    const install = calls.find((call) => call.some((arg) => /^harness-.*-install$/.test(arg)) && call[0] === 'run') ?? [];
    const networks = install.filter((_, index) => install[index - 1] === '--network');
    expect(networks).toEqual([expect.stringMatching(/^harness-[0-9a-f-]{36}$/)]);
    expect(all.filter((call) => call.startsWith('network connect')).every((call) => call.endsWith('-gate'))).toBe(true);
    expect(harness.sandbox.recent(2).map((item) => item.status)).toEqual(['passed', 'passed']);
  });
  test('only the time of the script itself counts as its time, and Docker is not asked for processors it does not have', async () => {
    let [code, seconds] = [137, 899];
    const { run, calls } = setup((args) => (args[0] === 'info' ? { code: 0, out: '2\n' } : args[0] === 'run' ? { code, out: printed(args, 'x', seconds) } : undefined));
    await expect(run()).resolves.toMatchObject({ status: 'failed', reason: expect.stringContaining('memory') });
    code = 124;
    await expect(run()).resolves.toMatchObject({ status: 'failed', exitCode: 124 });
    seconds = 900;
    await expect(run()).resolves.toMatchObject({ status: 'timed-out', output: 'x' });
    expect(calls.find((call) => call[0] === 'run')?.join(' ')).toContain('--cpus 2 ');
  });
  test('the copy has edits that Git was told to skip, edits from the same second, and ignores strict line endings', async () => {
    const { harness, add, git, root } = setup();
    add('skip.txt', 'one');
    add('same.txt', 'A');
    git('commit', '--quiet', '-m', 'second');
    git('update-index', '--skip-worktree', 'skip.txt');
    git('config', 'core.autocrlf', 'true');
    git('config', 'core.safecrlf', 'true');
    write(root, 'skip.txt', 'LOCAL');
    write(root, 'lf.txt', 'a\nb\n');
    const time = new Date('2026-01-01T00:00:00.000Z');
    utimesSync(join(root, 'same.txt'), time, time);
    git('update-index', '--refresh');
    write(root, 'same.txt', 'B');
    for (const path of ['same.txt', '.git/index']) utimesSync(join(root, path), time, time);
    const before = readFileSync(join(root, '.git/index'));
    const { entries } = await harness.git.snapshot();
    const found = Object.fromEntries(entries.map(({ path, content }) => [path, content.toString()]));
    expect(found).toMatchObject({ 'skip.txt': 'LOCAL', 'same.txt': 'B', 'lf.txt': 'a\nb\n' });
    expect(readFileSync(join(root, '.git/index')).equals(before)).toBe(true);
  });
  test('clean-up does not remove a run that began while it was looking', async () => {
    let id = '';
    const { run, calls, harness } = setup((args) => {
      if (args[0] !== 'ps') return undefined;
      id = '00000000-0000-4000-8000-000000000001';
      harness.db.run(`INSERT INTO sandbox_runs (id, script, status, pid, started_at, expires_at) VALUES ('${id}', 'test', 'running', ${process.pid}, '2026-01-01', '2999-01-01')`);
      return { code: 0, out: `harness-${id}\nharness-00000000-0000-4000-8000-000000000002\nmine` };
    });
    await run();
    expect(calls.filter((call) => call[0] === 'rm')).toEqual([['rm', '--force', 'harness-00000000-0000-4000-8000-000000000002']]);
  });
  test('the command line fails when the script fails, and the reason names what was not copied', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    onTestFinished(() => log.mockRestore());
    let began = true;
    const { harness, add } = setup((args) => (args[0] === 'run' ? { code: 1, out: began ? printed(args, 'x') : 'no space left' } : undefined));
    add('.env', 'A=1');
    add('big.bin', 'version https://git-lfs.github.com/spec/v1\noid sha256:0\nsize 1\n');
    await expect(dispatch(harness, USER, 'qa.run', [])).resolves.toBe(1);
    expect(harness.sandbox.recent(1)).toMatchObject([{ status: 'failed', output: 'x', reason: expect.stringMatching(/secrets: \.env\. .*pointers only: big\.bin/) }]);
    began = false;
    await expect(dispatch(harness, USER, 'qa.run', [])).rejects.toThrow(/could not start: no space left/);
  });
  test('the copy follows what is staged, and leaves sparse and ignored files as Git knows them', async () => {
    const { harness, add, git, root } = setup();
    add('.gitignore', '.harness/\n');
    add('in/a.txt', 'a');
    add('out/b.txt', 'b');
    add('same.txt', 'old');
    git('commit', '--quiet', '-m', 'second');
    git('update-index', '--assume-unchanged', 'same.txt');
    git('update-index', '--skip-worktree', 'out/b.txt', '.gitignore');
    rmSync(join(root, 'out'), { recursive: true });
    rmSync(join(root, '.gitignore'));
    write(root, 'same.txt', 'new');
    write(root, 'run.sh', 'x');
    git('add', 'run.sh');
    git('config', 'core.filemode', 'false');
    git('update-index', '--chmod=+x', 'run.sh');
    const { entries } = await harness.git.snapshot();
    const found = Object.fromEntries(entries.map(({ path, content, kind }) => [path, `${kind} ${content.toString()}`]));
    expect(found).toMatchObject({ 'in/a.txt': 'file a', 'out/b.txt': 'file b', 'same.txt': 'file new', 'run.sh': 'executable x' });
    expect(Object.keys(found).filter((path) => path.startsWith('.harness'))).toEqual([]);
  });
  test('says what to do when Docker or the image is missing, and records no run', async () => {
    const off = setup(() => ({ code: 1, out: 'cannot connect' }));
    await expect(off.run()).rejects.toThrow(/Docker is not running/);
    const windows = setup((args) => (args[0] === 'version' ? { code: 0, out: 'windows' } : { code: 1, out: '' }));
    await expect(windows.run()).rejects.toThrow(/Linux containers/);
    const empty = setup((args) => (args[0] === 'image' ? { code: 1, out: '' } : undefined));
    await expect(empty.run()).rejects.toThrow(/sandbox\.setup/);
    await expect(empty.harness.sandbox.status()).resolves.toMatchObject({ ready: false, reason: expect.stringContaining('sandbox.setup'), runs: [] });
  }, 20_000);
  test('preparing succeeds if another process finished the same image first, and fails if there is none', async () => {
    let found = 0;
    const { harness } = setup((args) => (args[0] === 'build' ? { code: 1, out: 'already exists' } : args[1] === 'inspect' ? { code: found, out: '' } : undefined));
    await expect(harness.sandbox.setup(new AbortController().signal)).resolves.toMatchObject({ image: expect.stringContaining('/base:') });
    found = 1;
    await expect(harness.sandbox.setup(new AbortController().signal)).rejects.toThrow(/could not be built:\nalready exists/);
  });
  test('agents run only the branch of their task, never the project folder', async () => {
    const { run, harness } = setup();
    harness.agents.approve(AGENT.id, harness.agents.get(AGENT.id).fingerprint, USER);
    await expect(run({}, AGENT)).rejects.toThrow(/name the branch/);
    await expect(run({ branch: 'feature/HAR-1-x' }, AGENT)).rejects.toThrow(/was not created by the harness/);
    await expect(run({ branch: 'main' }, AGENT)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(harness.sandbox.recent(5)).toEqual([]);
  });
  test('only scripts of package.json run, by name', async () => {
    const { run, calls } = setup();
    await expect(run({ script: 'test; curl x' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(run({ script: '--version' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(run({ script: 'missing' })).rejects.toThrow(/It has: test/);
    expect(calls.some((call) => call[0] === 'run')).toBe(false);
  });
  test('only so many run at once, and secrets in the output are hidden', async () => {
    let release = () => {};
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    const secret = ['ghp', 'a'.repeat(36)].join('_');
    const { run, harness } = setup((args) => (args[0] === 'run' ? waiting.then(() => ({ code: 1, out: printed(args, `\u001b[31mtoken ${secret}`) })) : undefined), { sandbox: { maxParallel: 1 } });
    const first = run();
    await vi.waitFor(() => expect(harness.sandbox.recent(1)).toMatchObject([{ status: 'running' }]));
    await expect(run()).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    release();
    await expect(first).resolves.toMatchObject({ status: 'failed', exitCode: 1, output: 'token [redacted]' });
  });
});

describe('Node.js projects', () => {
  test('packages are installed from a lock file, without scripts', () => {
    const json = file('package.json', { dependencies: { a: '1' }, scripts: { test: 'x' } });
    expect(installCommand([json, file('pnpm-lock.yaml')])).toEqual(expect.arrayContaining(['pnpm', '--frozen-lockfile', '--ignore-scripts', '--ignore-pnpmfile']));
    expect(installCommand([json, file('package-lock.json')])).toEqual(expect.arrayContaining(['npm', 'ci', '--ignore-scripts']));
    expect(() => installCommand([json])).toThrow(/lock/);
    expect(installCommand([file('package.json', {})])).toBeUndefined();
    expect(() => installCommand([json, file('pnpm-lock.yaml', 'lockfileVersion: 9\npnpmfileChecksum: x\n')])).toThrow(/pnpmfile/);
    expect(scriptsOf([file('package.json', { scripts: { test: ' ', ok: 'x' } })]).scripts).toEqual(['ok']);
    expect(() => scriptsOf([])).toThrow(/Node\.js projects only/);
    expect(scriptsOf([json, file('pnpm-lock.yaml')])).toEqual({ scripts: ['test'], manager: 'pnpm' });
  });
  test('only package lists go into the step that has a connection', () => {
    const all = ['package.json', 'app/package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'patches/a.patch', '.npmrc', '.pnpmfile.cjs', 'src/index.ts', 'src/a.patch'].map((path) => file(path));
    expect(manifestsOf([...all, { ...file('x/package.json'), kind: 'link' }]).map(({ path }) => path)).toEqual(all.slice(0, 5).map(({ path }) => path));
    const archives = [file('package.json', { dependencies: { a: 'file:vendor/a.tgz' } }), file('vendor/a.tgz'), file('vendor/other.tgz')];
    expect(manifestsOf(archives).map(({ path }) => path)).toEqual(['package.json', 'vendor/a.tgz']);
  });
  test('the gate refuses every address but the registry', async () => {
    const gate = spawn(process.execPath, ['-e', readFileSync(join(import.meta.dirname, '../../core/sandbox/gate.cjs'), 'utf8').replace("listen(3128, '0.0.0.0')", "listen(0, '127.0.0.1', function () { console.log(this.address().port); })"), 'registry.invalid']);
    onTestFinished(() => void gate.kill());
    const port = Number(await new Promise((resolve) => gate.stdout.once('data', (data) => resolve(String(data)))));
    const ask = (options: object) => new Promise((resolve) => {
      const call = request({ host: '127.0.0.1', port, ...options });
      call.on('response', (answer) => resolve(answer.statusCode)).on('connect', (answer) => resolve(answer.statusCode)).on('error', () => resolve('closed')).end();
    });
    for (const path of ['example.com:443', 'registry.invalid:80', 'registry.invalid.example.com:443', '169.254.169.254:80']) {
      expect(await ask({ method: 'CONNECT', path }), path).toBe(403);
    }
    expect(await ask({ path: 'http://registry.invalid/' })).toBe(403);
    // Allowed, but this name does not exist, so the connection ends.
    expect(await ask({ method: 'CONNECT', path: 'registry.invalid:443' })).toBe('closed');
  });
  test('files are packed so that the standard tar program reads them', () => {
    const path = `${'long name ü/'.repeat(15)}a.txt`;
    const packed = pack([file(path, 'hello'), file('empty'), { path: 'run.sh', content: Buffer.from('x'.repeat(600)), kind: 'executable' }]);
    const list = execFileSync('tar', ['-tvf', '-'], { input: packed, encoding: 'utf8' });
    expect(list).toMatch(/-rwxr-xr-x.*600.*run\.sh/);
    expect(packed.length % 512).toBe(0);
  });
});
