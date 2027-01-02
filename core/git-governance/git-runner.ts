import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { redact } from '../security/redact.ts';
import { HarnessError } from '../shared/errors.ts';

const WINDOWS = process.platform === 'win32';

/** The token is read by this helper from the environment, so it never appears in a command line or a file. */
const TOKEN_HELPER =
  '!f() { test "$1" = get && echo username=x-access-token && echo "password=$HARNESS_GIT_TOKEN"; }; f';

/** Windows would otherwise look in the current folder first and could run a git.exe placed there by a task. */
function findGit(): string {
  for (const folder of (process.env['PATH'] ?? '').split(delimiter)) {
    if (!isAbsolute(folder)) continue;
    const path = join(folder, WINDOWS ? 'git.exe' : 'git');
    if (statSync(path, { throwIfNoEntry: false })?.isFile()) return path;
  }
  throw new HarnessError('UNAVAILABLE', 'Git was not found. Install it and try again');
}

export interface GitOptions {
  cwd: string;
  stdin?: string;
  timeoutMs?: number;
  /** Sent only to https://github.com. */
  token?: string | undefined;
  /** A separate index file, so that the user's staged changes are not touched. */
  index?: string | undefined;
  /** Keeps every byte. Turn the output into bytes again with Buffer.from(out, 'latin1'). */
  bytes?: boolean;
  /** Exit codes that are an answer, not a failure. */
  allow?: readonly number[];
}

export interface GitResult {
  code: number;
  out: string;
}

/** Runs Git without a shell, without hooks and without prompts. Only GitService may use this. */
export class GitRunner {
  readonly #noHooks: string;
  #git: string | undefined;

  constructor(noHooksFolder: string) {
    this.#noHooks = noHooksFolder;
  }

  async run(args: readonly string[], options: GitOptions): Promise<GitResult> {
    this.#git ??= findGit();
    const config = [
      `core.hooksPath=${this.#noHooks}`,
      'core.fsmonitor=false',
      'core.quotePath=false',
      'core.longPaths=true',
      'protocol.ext.allow=never',
      'remote.origin.mirror=false',
      ...(options.token ? ['credential.helper=', `credential.https://github.com.helper=${TOKEN_HELPER}`] : []),
    ].flatMap((item) => ['-c', item]);
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(GIT|HARNESS)_/i.test(name)));
    Object.assign(env, {
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never',
      GIT_OPTIONAL_LOCKS: '0',
      LC_ALL: 'C',
      NoDefaultCurrentDirectoryInExePath: '1',
      ...(options.index && { GIT_INDEX_FILE: options.index }),
      ...(options.token && { HARNESS_GIT_TOKEN: options.token }),
    });

    const name = args.find((arg, index) => !arg.startsWith('-') && args[index - 1] !== '-c');
    return new Promise((resolve, reject) => {
      const child = execFile(
        this.#git as string,
        [...config, '--literal-pathspecs', ...args],
        { cwd: options.cwd, env, timeout: options.timeoutMs ?? 30_000, maxBuffer: (options.bytes ? 256 : 64) * 1024 * 1024, encoding: options.bytes ? 'latin1' : 'utf8', windowsHide: true },
        (error, stdout, stderr) => {
          const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0;
          if (code === 0 || options.allow?.includes(code)) return resolve({ code, out: stdout });
          const tooLarge = (error?.code as unknown) === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
          const reason = tooLarge ? `there is more than ${options.bytes ? 256 : 64} MB of data, which is too much` : error?.killed ? 'timed out' : String(redact(stderr.trim() || error?.message || `exit code ${code}`));
          reject(new HarnessError('UNAVAILABLE', `git ${name} failed: ${reason.slice(0, 1_500)}`));
        },
      );
      child.stdin?.on('error', () => {});
      child.stdin?.end(options.stdin ?? '');
    });
  }
}
