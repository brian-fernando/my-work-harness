import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Actor } from '../contracts/index.ts';
import type { Database } from '../database/index.ts';
import type { EventLog } from '../event-bus/index.ts';
import { HarnessError, messageOf } from '../shared/errors.ts';
import { hideSecret } from './redact.ts';

/** Every secret the harness uses. An unknown name is refused, so that a typing mistake is noticed. */
export const SECRET_NAMES = {
  'github.token': 'Pushes working branches and opens pull requests',
  'claude.api-key': 'Runs the agents. Anthropic bills its use',
} as const;
export type SecretName = keyof typeof SECRET_NAMES;

/** Only formats that the logs can recognize and hide, even before the value is loaded. Also catches incomplete pastes. */
const FORMATS: Record<SecretName, { pattern: RegExp; hint: string }> = {
  'github.token': { pattern: /^(github_pat_\w{20,500}|gh[pousr]_[A-Za-z0-9]{20,500})$/, hint: 'a GitHub token that starts with github_pat_ or ghp_' },
  // Not sk-ant-admin: an administration key can manage the whole organization, and the harness must not hold one.
  'claude.api-key': { pattern: /^sk-ant-(?!admin)[\w-]{30,500}$/, hint: 'a Claude API key that starts with sk-ant-, but not an admin key' },
};

/** Secrets are encrypted in the database. They can be set, used by harness code and removed, but never displayed. */
export class SecretStore {
  readonly #db: Database;
  readonly #events: EventLog;
  readonly #loadKey: () => Buffer;
  #key: Buffer | undefined;

  constructor(db: Database, events: EventLog, loadKey: () => Buffer = loadMasterKey) {
    this.#db = db;
    this.#events = events;
    this.#loadKey = loadKey;
  }

  set(name: string, value: string, actor: Actor): void {
    const secret = value.trim();
    assertName(name);
    requireUser(actor);
    if (!FORMATS[name].pattern.test(secret)) {
      throw new HarnessError('INVALID_INPUT', `${name} must be ${FORMATS[name].hint}. Nothing was stored`);
    }
    hideSecret(secret);
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#masterKey(), nonce).setAAD(Buffer.from(name));
    const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
    this.#db.transaction(() => {
      this.#db.run('INSERT OR REPLACE INTO secrets VALUES (:name, :nonce, :tag, :ciphertext, :at)', {
        name,
        nonce: nonce.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        ciphertext: ciphertext.toString('base64'),
        at: new Date().toISOString(),
      });
      this.#events.append({ type: 'secret.stored', actor, payload: { name } });
    });
  }

  remove(name: string, actor: Actor): void {
    assertName(name);
    requireUser(actor);
    this.#db.transaction(() => {
      const { changes } = this.#db.run('DELETE FROM secrets WHERE name = :name', { name });
      if (changes > 0) this.#events.append({ type: 'secret.removed', actor, payload: { name } });
    });
  }

  list(): { name: SecretName; purpose: string; storedAt: string | null }[] {
    return (Object.entries(SECRET_NAMES) as [SecretName, string][]).map(([name, purpose]) => {
      const row = this.#db.get('SELECT updated_at FROM secrets WHERE name = :name', { name });
      return { name, purpose, storedAt: row ? String(row['updated_at']) : null };
    });
  }

  /** For harness code only. No command, tool or web address returns this value. */
  use(name: SecretName): string | undefined {
    const row = this.#db.get('SELECT * FROM secrets WHERE name = :name', { name });
    if (!row) return undefined;
    const bytes = (column: string) => Buffer.from(String(row[column]), 'base64');
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.#masterKey(), bytes('nonce'), { authTagLength: 16 })
        .setAAD(Buffer.from(name))
        .setAuthTag(bytes('tag'));
      const value = Buffer.concat([decipher.update(bytes('ciphertext')), decipher.final()]).toString('utf8');
      hideSecret(value);
      return value;
    } catch (error) {
      if (error instanceof HarnessError) throw error;
      throw new HarnessError('UNAVAILABLE', `the secret ${name} cannot be read on this computer. Set it again`);
    }
  }

  #masterKey(): Buffer {
    return (this.#key ??= this.#loadKey());
  }
}

function assertName(name: string): asserts name is SecretName {
  if (!Object.hasOwn(SECRET_NAMES, name)) {
    throw new HarnessError('INVALID_INPUT', `unknown secret "${name}". Known: ${Object.keys(SECRET_NAMES).join(', ')}`);
  }
}

function requireUser(actor: Actor): void {
  if (actor.kind !== 'user') throw new HarnessError('PERMISSION_DENIED', 'only a user can change secrets');
}

const WINDOWS = process.platform === 'win32';

/** Kept in the user's profile, away from the project. On Windows it is also locked to the user's account. */
function loadMasterKey(): Buffer {
  const base = WINDOWS
    ? (process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local'))
    : (process.env['XDG_CONFIG_HOME'] ?? join(homedir(), '.config'));
  const path = join(base, 'engineering-harness', 'master.key');
  const read = (): Buffer | undefined => {
    try {
      const stored = Buffer.from(readFileSync(path, 'utf8'), 'base64');
      return WINDOWS ? protectedData('Unprotect', stored) : stored;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw unusable(path, messageOf(error));
    }
  };
  let key = read();
  if (!key) {
    const fresh = randomBytes(32);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const draft = `${path}.${randomBytes(6).toString('hex')}`;
    try {
      writeFileSync(draft, (WINDOWS ? protectedData('Protect', fresh) : fresh).toString('base64'), { flag: 'wx', mode: 0o600, flush: true });
      // The complete file appears at once. This fails if another process created the key first, and then that one is used.
      linkSync(draft, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    } finally {
      rmSync(draft, { force: true });
    }
    key = read();
  }
  if (key?.length !== 32) throw unusable(path, 'it is damaged');
  return key;
}

const unusable = (path: string, reason: string) =>
  new HarnessError('UNAVAILABLE', `the key file ${path} cannot be used: ${reason.slice(0, 300)}\nTo start again, delete that file and set the secrets again`);

/** Windows data protection (DPAPI) for the current user. The data travels through standard input only. */
function protectedData(action: 'Protect' | 'Unprotect', data: Buffer): Buffer {
  const script =
    'Add-Type -AssemblyName System.Security; $d = [Convert]::FromBase64String([Console]::In.ReadToEnd()); ' +
    `[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${action}($d, $null, 'CurrentUser'))`;
  const shell = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const out = execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: data.toString('base64'), encoding: 'utf8', timeout: 20_000, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  return Buffer.from(out.trim(), 'base64');
}
