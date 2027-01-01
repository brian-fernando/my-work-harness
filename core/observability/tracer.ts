import { randomUUID } from 'node:crypto';
import type { Database } from '../database/index.ts';
import { redact } from '../security/redact.ts';
import { currentSpan, spanStorage } from './context.ts';
import type { Logger } from './logger.ts';
import { messageOf } from '../shared/errors.ts';

/** Records how long work took and what it was part of. Nested calls form one trace. */
export class Tracer {
  readonly #db: Database;
  readonly #logger: Logger;

  constructor(db: Database, logger: Logger) {
    this.#db = db;
    this.#logger = logger;
  }

  async span<T>(name: string, attributes: Record<string, unknown>, work: () => T | Promise<T>): Promise<T> {
    const parent = currentSpan();
    const context = { id: randomUUID(), traceId: parent?.traceId ?? randomUUID() };
    const startedAt = new Date().toISOString();
    const start = performance.now();
    let status: 'ok' | 'error' = 'error';
    try {
      const result = await spanStorage.run(context, work);
      status = 'ok';
      return result;
    } finally {
      // A tracing failure must not change the result of the work it measures.
      try {
        this.#db.run('INSERT INTO spans VALUES (:id, :traceId, :parentId, :name, :startedAt, :duration, :status, :attributes)', {
          ...context,
          parentId: parent?.id ?? null,
          name,
          startedAt,
          duration: performance.now() - start,
          status,
          attributes: JSON.stringify(redact(attributes)),
        });
      } catch (error) {
        this.#logger.warn('span was not recorded', { span: name, error: messageOf(error) });
      }
    }
  }

  /** Removes old spans so that the database does not grow without limit. */
  prune(retentionDays: number): number {
    const before = new Date(Date.now() - retentionDays * 86_400_000).toISOString();
    return this.#db.run('DELETE FROM spans WHERE started_at < :before', { before }).changes;
  }
}
