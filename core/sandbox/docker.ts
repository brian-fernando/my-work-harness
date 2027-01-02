import { execFile, spawn } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { HarnessError } from '../shared/errors.ts';

const MAX_OUTPUT = 1024 * 1024;

export interface DockerResult {
  code: number;
  out: string;
}
export interface DockerOptions {
  stdin?: Buffer | string;
  timeoutMs?: number;
  signal?: AbortSignal | undefined;
}
/** Runs one Docker command. Replaced in tests. */
export type Docker = (args: readonly string[], options?: DockerOptions) => Promise<DockerResult>;

/**
 * The Docker program. It gets a settings folder of its own, because the user's settings can add proxy addresses with
 * passwords to every container, and the environment of this process stays out of it.
 */
export function createDocker(settingsFolder: string): Docker {
  let found: Promise<{ path: string; host: string }> | undefined;
  return async (args, options = {}) => {
    found ??= locate();
    const { path, host } = await found.catch((error: unknown) => {
      found = undefined;
      throw error;
    });
    mkdirSync(settingsFolder, { recursive: true });
    return run(path, ['--host', host, '--config', settingsFolder, ...args], options);
  };
}

async function locate(): Promise<{ path: string; host: string }> {
  const path = findDocker();
  const host = await new Promise<string>((resolve, reject) => {
    // With the user's own settings, because they name the connection in use.
    execFile(path, ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], { timeout: 15_000, windowsHide: true }, (error, out) =>
      error ? reject(new HarnessError('UNAVAILABLE', 'Docker did not say how to reach it. Check your Docker installation')) : resolve(out.trim()));
  });
  // Otherwise the project's files would be sent to another computer.
  if (!/^(npipe|unix):\/\//.test(host)) throw new HarnessError('UNAVAILABLE', 'Docker is set to run on another computer. The sandbox uses only Docker on this one');
  return { path, host };
}

/** Windows would otherwise look in the current folder first. */
function findDocker(): string {
  const name = process.platform === 'win32' ? 'docker.exe' : 'docker';
  for (const folder of (process.env['PATH'] ?? '').split(delimiter)) {
    if (isAbsolute(folder) && statSync(join(folder, name), { throwIfNoEntry: false })?.isFile()) return join(folder, name);
  }
  throw new HarnessError('UNAVAILABLE', 'Docker was not found. Install Docker Desktop to run code');
}

function run(path: string, args: readonly string[], { stdin, timeoutMs = 60_000, signal }: DockerOptions): Promise<DockerResult> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const names = ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'ProgramData', 'ProgramFiles'];
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => names.some((known) => known.toLowerCase() === name.toLowerCase())));
    const child = spawn(path, args, { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    // Only the end is kept, because that is where tests report what failed.
    let output = Buffer.alloc(0);
    const keep = (data: Buffer) => {
      output = Buffer.concat([output, data]);
      if (output.length > 2 * MAX_OUTPUT) output = output.subarray(-MAX_OUTPUT);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const end = (error: unknown) => {
      child.kill('SIGKILL');
      finish(() => reject(error));
    };
    const stop = () => end(signal?.reason);
    const timer = setTimeout(() => end(new HarnessError('TIMEOUT', `docker ${args[4] ?? ''} did not finish in time`)), timeoutMs);
    const finish = (settle: () => void) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      settle();
    };
    signal?.addEventListener('abort', stop, { once: true });
    child.on('error', (error) => end(new HarnessError('UNAVAILABLE', `Docker could not be started: ${error.message}`)));
    child.on('close', (code) => finish(() => resolve({ code: code ?? -1, out: output.subarray(-MAX_OUTPUT).toString('utf8') })));
    child.stdin.on('error', () => {});
    child.stdin.end(stdin ?? '');
  });
}
