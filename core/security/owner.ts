import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Actor } from '../contracts/index.ts';
import type { Database } from '../database/index.ts';
import type { EventLog } from '../event-bus/index.ts';
import { HarnessError } from '../shared/errors.ts';

const derive = promisify<string, Buffer, number, { N: number; r: number; p: number; maxmem: number }, Buffer>(scrypt);
const COST = { N: 2 ** 16, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
const SESSION_MS = 12 * 3_600_000;
const FREE_ATTEMPTS = 5;
const MAX_WAIT_MS = 15 * 60_000;

export const OWNER: Actor = { kind: 'user', id: 'owner' };

/** The one account. Decisions need its password, so that another program on this computer cannot approve things. */
export class OwnerAccount {
  readonly #db: Database;
  readonly #events: EventLog;
  readonly #now: () => number;
  /** Kept in memory only: a restart signs everyone out, and the database never holds a usable session. */
  readonly #sessions = new Map<string, { version: string; expiresAt: number }>();
  #failures = 0;
  #blockedUntil = 0;
  #checking: Promise<unknown> = Promise.resolve();

  constructor(db: Database, events: EventLog, now: () => number = Date.now) {
    this.#db = db;
    this.#events = events;
    this.#now = now;
  }

  exists(): boolean {
    return this.#row() !== undefined;
  }

  /** Also signs out every session. The current password is needed once one is set. */
  async setPassword(password: string, current?: string): Promise<void> {
    if (password.length < 12 || password.length > 200) {
      throw new HarnessError('INVALID_INPUT', 'the password must have 12 to 200 characters');
    }
    const before = this.#row();
    if (before) await this.verify(current ?? '');
    const salt = randomBytes(16);
    const hash = await derive(password.normalize('NFKC'), salt, 32, COST);
    this.#db.transaction(() => {
      if (this.#row()?.['version'] !== before?.['version']) throw new HarnessError('CONFLICT', 'the password was just changed');
      this.#db.run('INSERT OR REPLACE INTO owner VALUES (1, :salt, :hash, :version)', {
        salt: salt.toString('base64'), hash: hash.toString('base64'), version: randomBytes(16).toString('hex'),
      });
      this.#events.append({ type: 'owner.password-changed', actor: OWNER });
    });
  }

  /** Throws if the password is wrong. Attempts run one by one, and repeated failures must wait longer each time. */
  async verify(password: string): Promise<void> {
    await this.#check(password);
  }

  /** Returns the version of the password that was checked. */
  #check(password: string): Promise<string> {
    const result = this.#checking.then(() => this.#verify(password));
    this.#checking = result.catch(() => {});
    return result;
  }

  async signIn(password: string): Promise<{ token: string; expiresAt: string }> {
    const version = await this.#check(password);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = this.#now() + SESSION_MS;
    for (const [key, session] of this.#sessions) if (session.expiresAt <= this.#now()) this.#sessions.delete(key);
    this.#sessions.set(digest(token), { version, expiresAt });
    this.#events.append({ type: 'session.started', actor: OWNER });
    return { token, expiresAt: new Date(expiresAt).toISOString() };
  }

  isSignedIn(token: string): boolean {
    const session = this.#sessions.get(digest(token));
    return session !== undefined && session.expiresAt > this.#now() && session.version === this.#row()?.['version'];
  }

  signOut(token: string): void {
    if (this.#sessions.delete(digest(token))) this.#events.append({ type: 'session.ended', actor: OWNER });
  }

  async #verify(password: string): Promise<string> {
    const wait = this.#blockedUntil - this.#now();
    if (wait > 0) throw new HarnessError('RATE_LIMITED', `too many wrong passwords. Try again in ${Math.ceil(wait / 1_000)} seconds`);
    const row = this.#row();
    if (!row) throw new HarnessError('UNAVAILABLE', 'no password is set yet. Run: pnpm harness owner set-password');
    const expected = Buffer.from(String(row['password_hash']), 'base64');
    const actual = await derive(password.slice(0, 200).normalize('NFKC'), Buffer.from(String(row['salt']), 'base64'), 32, COST);
    if (timingSafeEqual(actual, expected)) {
      this.#failures = 0;
      return String(row['version']);
    }
    this.#failures += 1;
    const extra = this.#failures - FREE_ATTEMPTS;
    if (extra >= 0) this.#blockedUntil = this.#now() + Math.min(30_000 * 2 ** extra, MAX_WAIT_MS);
    this.#events.append({ type: 'session.denied', actor: { kind: 'system', id: 'sign-in' }, payload: { failures: this.#failures } });
    throw new HarnessError('UNAUTHENTICATED', 'the password is wrong');
  }

  #row() {
    return this.#db.get('SELECT * FROM owner WHERE id = 1');
  }
}

const digest = (token: string): string => createHash('sha256').update(token).digest('hex');
