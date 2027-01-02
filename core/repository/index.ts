import { lstat, readFile, realpath } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { CREDENTIAL_FILE, type GitService } from '../git-governance/git-service.ts';
import { findCredentials, redact } from '../security/redact.ts';
import { HarnessError } from '../shared/errors.ts';

const MAX_FILE = 1024 * 1024;
const MAX_LINE = 400;
const MAX_TEXT = 80_000;
const MAX_MATCHES = 100;

export interface Match {
  path: string;
  line: number;
  text: string;
}

/** Shows agents the project's files, and nothing else: only files that Git tracks, and none that contain a credential. */
export class RepositoryReader {
  readonly #root: string;
  readonly #git: GitService;

  constructor(root: string, git: GitService) {
    this.#root = resolve(root);
    this.#git = git;
  }

  async list(prefix: string, limit: number): Promise<{ files: string[]; total: number }> {
    const files = await this.#files(prefix);
    return { files: files.slice(0, limit), total: files.length };
  }

  async read(path: string, fromLine: number, lineCount: number): Promise<{ path: string; fromLine: number; totalLines: number; text: string; more: boolean }> {
    if (!(await this.#files('')).includes(path)) {
      throw new HarnessError('NOT_FOUND', `"${path}" is not a file you can read. List the files to see exact names`);
    }
    const lines = (await this.#load(path)).split(/\r?\n/);
    const end = Math.min(lines.length, fromLine - 1 + lineCount);
    let text = '';
    let next = fromLine - 1;
    for (; next < end; next += 1) {
      // Redact before cutting here and below, or half a secret could remain unrecognized.
      const line = `${String(redact(lines[next]))}\n`.slice(0, MAX_TEXT);
      if (text.length + line.length > MAX_TEXT && text) break;
      text += line;
    }
    return { path, fromLine, totalLines: lines.length, text, more: next < lines.length };
  }

  /** Finds plain text, ignoring upper and lower case. Files that cannot be shown are skipped. */
  async search(text: string, prefix: string, signal: AbortSignal): Promise<{ matches: Match[]; more: boolean }> {
    const wanted = text.toLowerCase();
    const matches: Match[] = [];
    for (const path of await this.#files(prefix)) {
      signal.throwIfAborted();
      const content = await this.#load(path).catch(() => '');
      if (!content.toLowerCase().includes(wanted)) continue;
      for (const [index, line] of content.split(/\r?\n/).entries()) {
        if (!line.toLowerCase().includes(wanted)) continue;
        if (matches.length === MAX_MATCHES) return { matches, more: true };
        matches.push({ path, line: index + 1, text: String(redact(line)).slice(0, MAX_LINE) });
      }
    }
    return { matches, more: false };
  }

  async #files(prefix: string): Promise<string[]> {
    return (await this.#git.trackedFiles()).filter((path) => path.startsWith(prefix) && !CREDENTIAL_FILE.test(path)).sort();
  }

  async #load(path: string): Promise<string> {
    const full = join(this.#root, path);
    const stat = await lstat(full).catch(() => undefined);
    if (!stat?.isFile()) throw new HarnessError('NOT_FOUND', `"${path}" is not in the project folder now`);
    // A folder on the way may have been replaced with a link that leads elsewhere.
    const real = relative(await realpath(this.#root), await realpath(full)).split(sep).join('/');
    if (real.toLowerCase() !== path.toLowerCase()) {
      throw new HarnessError('PERMISSION_DENIED', `"${path}" leads outside its place in the project`);
    }
    if (stat.size > MAX_FILE) throw new HarnessError('INVALID_INPUT', `"${path}" is larger than 1 MB`);
    const text = await readFile(full, 'utf8');
    if (text.includes('\0')) throw new HarnessError('INVALID_INPUT', `"${path}" is not a text file`);
    if (findCredentials(text)) {
      throw new HarnessError('PERMISSION_DENIED', `"${path}" contains something that looks like a secret, so it is not shown`);
    }
    return text;
  }
}
