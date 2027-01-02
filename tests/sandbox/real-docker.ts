import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, onTestFinished } from 'vitest';
import { createHarness, type Harness } from '../../backend/app.ts';
import { BASE_IMAGE, type SandboxRun } from '../../core/sandbox/index.ts';
import { open, tempDir, USER, write } from '../helpers.ts';

// These tests use the real Docker. Without it they are skipped, except where SANDBOX_TESTS=required, as on GitHub.
export const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
export const ready = (() => {
  try {
    return docker('version', '--format', '{{.Server.Os}}') === 'linux';
  } catch {
    return false;
  }
})();
export const required = process.env['SANDBOX_TESTS'] === 'required';

export const CONFIG = { sandbox: { seconds: 25, memoryMb: 512, cpus: 2, diskMb: 100 } };
export function project(files: Record<string, unknown>, config: object = CONFIG) {
  const root = tempDir();
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: root, stdio: 'ignore' });
  write(root, 'harness.config.json', config);
  write(root, '.gitignore', '.harness/\nignored.txt\n');
  for (const [path, content] of Object.entries(files)) write(root, path, content);
  git('init', '--quiet');
  git('add', '--force', '.');
  git('commit', '--quiet', '-m', 'first');
  const harness = open(root);
  onTestFinished(() => {
    // Only what this test made: each test has a data folder of its own, and so a label of its own.
    const label = labelOf(harness);
    for (const image of docker('image', 'ls', '--filter', `label=${label}`, '--format', '{{.Repository}}:{{.Tag}}').split('\n').filter((name) => name.startsWith('engineering-harness/deps:'))) docker('image', 'rm', image);
  });
  return { root, harness, git };
}
export const labelOf = (harness: Harness) => harness.sandbox.label;
export const run = (harness: Harness, input: object = {}) => harness.commands.execute('/qa.run', input, { actor: USER }) as Promise<SandboxRun>;
export const left = (harness: Harness) =>
  [docker('ps', '--all', '--filter', `label=${labelOf(harness)}`, '--format', '{{.Names}}'), docker('network', 'ls', '--filter', `label=${labelOf(harness)}`, '--format', '{{.Name}}')].join('');
export const commands = {
  'commands/qa/run.json': { id: '/qa.run', title: 'Run', description: 'Runs tests', risk: 'write', permission: 'sandbox.execute' },
};

/** Builds the image once, if this computer does not have it yet. */
export const prepare = () => beforeAll(async () => {
  if (docker('image', 'ls', '--quiet', BASE_IMAGE)) return;
  // Not the helpers for tests, because they clean up when a test ends, and none runs yet.
  const root = mkdtempSync(join(tmpdir(), 'harness-test-'));
  const harness = createHarness(root, { masterKey: () => Buffer.alloc(32, 7) });
  try {
    await harness.sandbox.setup(new AbortController().signal);
  } finally {
    harness.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 600_000);
