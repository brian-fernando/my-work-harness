import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { checksum } from '../shared/definition-files.ts';
import { HarnessError, messageOf } from '../shared/errors.ts';

const BUSY_TIMEOUT_MS = 5_000;
const SQLITE_BUSY = 5;

export type Row = Record<string, string | number | null>;

/**
 * The only module that knows which database is used. Other modules depend on this
 * class, so another database can replace SQLite here.
 */
export class Database {
  readonly #db: DatabaseSync;
  #afterCommit: (() => void)[] = [];

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path, { timeout: BUSY_TIMEOUT_MS });
    try {
      this.#enableWal();
      // recursive_triggers makes INSERT OR REPLACE fire delete triggers, which protect the event log.
      this.#db.exec('PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA recursive_triggers = ON;');
    } catch (error) {
      this.#db.close();
      throw error;
    }
  }

  /** SQLite does not apply its busy timeout to this switch, so wait here when another process is opening the file. */
  #enableWal(): void {
    const deadline = Date.now() + BUSY_TIMEOUT_MS;
    for (;;) {
      try {
        this.#db.exec('PRAGMA journal_mode = WAL');
        return;
      } catch (error) {
        const busy = ((error as { errcode?: number }).errcode ?? 0) % 256 === SQLITE_BUSY;
        if (!busy || Date.now() > deadline) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
    }
  }

  run(sql: string, params: Record<string, SQLInputValue> = {}): { changes: number; lastId: number } {
    const result = this.#db.prepare(sql).run(params);
    return { changes: Number(result.changes), lastId: Number(result.lastInsertRowid) };
  }

  get(sql: string, params: Record<string, SQLInputValue> = {}): Row | undefined {
    return this.#db.prepare(sql).get(params) as Row | undefined;
  }

  all(sql: string, params: Record<string, SQLInputValue> = {}): Row[] {
    return this.#db.prepare(sql).all(params) as Row[];
  }

  /** Runs several statements. For migrations only. */
  script(sql: string): void {
    this.#db.exec(sql);
  }

  /** All or nothing. A nested call can fail and be caught without affecting the outer one. The function must be synchronous. */
  transaction<T>(work: () => T): T {
    const nested = this.#db.isTransaction;
    const queued = this.#afterCommit.length;
    this.#db.exec(nested ? 'SAVEPOINT nested' : 'BEGIN IMMEDIATE');
    let result: T;
    try {
      result = work();
      if (result instanceof Promise) throw new TypeError('a transaction must be synchronous');
      this.#db.exec(nested ? 'RELEASE nested' : 'COMMIT');
    } catch (error) {
      this.#afterCommit.length = Math.min(this.#afterCommit.length, queued);
      if (this.#db.isTransaction) this.#db.exec(nested ? 'ROLLBACK TO nested; RELEASE nested' : 'ROLLBACK');
      throw error;
    }
    if (nested) return result;
    const callbacks = this.#afterCommit;
    this.#afterCommit = [];
    for (const callback of callbacks) {
      // The data is already saved. Throwing here would make the caller repeat a write that succeeded.
      try {
        callback();
      } catch (error) {
        process.emitWarning(error instanceof Error ? error : String(error));
      }
    }
    return result;
  }

  /** Runs the callback once the data is durable, or at once outside a transaction. */
  afterCommit(callback: () => void): void {
    if (this.#db.isTransaction) this.#afterCommit.push(callback);
    else callback();
  }

  close(): void {
    if (this.#db.isOpen) this.#db.close();
  }
}

const MIGRATION_NAME = /^V(\d{3})__([a-z0-9_]+)\.sql$/;

/** Applies pending migrations in one transaction. Returns the names applied. */
export function migrate(db: Database, folder: string): string[] {
  const files = readdirSync(folder)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name, index) => {
      const version = Number(MIGRATION_NAME.exec(name)?.[1]);
      if (version !== index + 1) {
        throw new HarnessError('MIGRATION_FAILED', `${name}: expected V${String(index + 1).padStart(3, '0')}__name.sql`);
      }
      const sql = readFileSync(join(folder, name), 'utf8').replaceAll('\r\n', '\n');
      return { version, name, sql, checksum: checksum([sql]) };
    });

  return db.transaction(() => {
    db.script(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL) STRICT`,
    );
    const applied = new Map(db.all('SELECT * FROM schema_migrations').map((row) => [row['version'], row]));
    if (applied.size > files.length) {
      throw new HarnessError('MIGRATION_FAILED', 'the database was created by a newer version of the harness');
    }
    const added: string[] = [];
    for (const file of files) {
      const previous = applied.get(file.version);
      if (previous) {
        if (previous['checksum'] !== file.checksum) {
          throw new HarnessError('MIGRATION_FAILED', `${file.name} was changed after it was applied`);
        }
        continue;
      }
      try {
        db.script(file.sql);
      } catch (error) {
        throw new HarnessError('MIGRATION_FAILED', `${file.name}: ${messageOf(error)}`, { cause: error });
      }
      db.run('INSERT INTO schema_migrations VALUES (:version, :name, :checksum, :at)', {
        version: file.version,
        name: file.name,
        checksum: file.checksum,
        at: new Date().toISOString(),
      });
      added.push(file.name);
    }
    return added;
  });
}
