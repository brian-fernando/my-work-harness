import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { type HarnessEvent, NewEvent } from '../contracts/index.ts';
import type { Database, Row } from '../database/index.ts';
import type { Logger } from '../observability/logger.ts';
import { redact } from '../security/redact.ts';
import { HarnessError, messageOf } from '../shared/errors.ts';

export interface EventFilter {
  afterSeq?: number;
  type?: string;
  taskId?: string;
  projectId?: string;
  limit?: number;
}

/** The append-only record of what happened. Status reports are built from it, never from agent claims. */
export class EventLog {
  readonly #db: Database;
  readonly #logger: Logger;
  readonly #pending: HarnessEvent[] = [];
  #publishing = false;
  readonly #listeners = new Set<(event: HarnessEvent) => void>();

  constructor(db: Database, logger: Logger) {
    this.#db = db;
    this.#logger = logger;
  }

  append(input: NewEvent): HarnessEvent {
    const parsed = NewEvent.safeParse(input);
    if (!parsed.success) throw new HarnessError('INVALID_INPUT', `invalid event: ${z.prettifyError(parsed.error)}`);
    const { payload, ...rest } = parsed.data;
    const draft = {
      id: randomUUID(),
      at: new Date().toISOString(),
      ...rest,
      payload: redact(payload) as Record<string, unknown>,
    };
    const { lastId } = this.#db.run(
      `INSERT INTO events (id, at, type, actor_kind, actor_id, project_id, task_id, correlation_id, payload)
       VALUES (:id, :at, :type, :actorKind, :actorId, :projectId, :taskId, :correlationId, :payload)`,
      {
        id: draft.id,
        at: draft.at,
        type: draft.type,
        actorKind: draft.actor.kind,
        actorId: draft.actor.id,
        projectId: draft.projectId ?? null,
        taskId: draft.taskId ?? null,
        correlationId: draft.correlationId ?? null,
        payload: JSON.stringify(draft.payload),
      },
    );
    const event = { seq: lastId, ...draft } as HarnessEvent;
    this.#db.afterCommit(() => this.#publish(event));
    return event;
  }

  /** Oldest first. Pass the last seen seq to continue, including from another thread or process. */
  read(filter: EventFilter = {}): HarnessEvent[] {
    return this.#db
      .all(
        `SELECT * FROM events
         WHERE seq > :afterSeq
           AND (:type IS NULL OR type = :type)
           AND (:taskId IS NULL OR task_id = :taskId)
           AND (:projectId IS NULL OR project_id = :projectId)
         ORDER BY seq LIMIT :limit`,
        {
          afterSeq: filter.afterSeq ?? 0,
          type: filter.type ?? null,
          taskId: filter.taskId ?? null,
          projectId: filter.projectId ?? null,
          limit: Math.min(Math.max(filter.limit ?? 100, 1), 1_000),
        },
      )
      .map(toEvent);
  }

  /** The newest events, oldest first. The pattern may use *, as in "git.*". Pass beforeSeq to page back. */
  latest(limit = 20, { pattern = '*', beforeSeq }: { pattern?: string; beforeSeq?: number | undefined } = {}): HarnessEvent[] {
    return this.#db
      .all(
        `SELECT * FROM events WHERE type GLOB :pattern AND (:beforeSeq IS NULL OR seq < :beforeSeq)
         ORDER BY seq DESC LIMIT :limit`,
        { pattern, beforeSeq: beforeSeq ?? null, limit: Math.min(Math.max(limit, 1), 1_000) },
      )
      .map(toEvent)
      .reverse();
  }

  /** Live events from this process. Returns a function that unsubscribes. */
  subscribe(listener: (event: HarnessEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** A listener may append events. They wait their turn, so every listener sees events in order. */
  #publish(event: HarnessEvent): void {
    this.#pending.push(event);
    if (this.#publishing) return;
    this.#publishing = true;
    try {
      for (let next = this.#pending.shift(); next; next = this.#pending.shift()) this.#deliver(next);
    } finally {
      this.#publishing = false;
    }
  }

  #deliver(event: HarnessEvent): void {
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch (error) {
        this.#logger.error('event listener failed', { eventType: event.type, error: messageOf(error) });
      }
    }
  }
}

function toEvent(row: Row): HarnessEvent {
  return {
    seq: Number(row['seq']),
    id: String(row['id']),
    at: String(row['at']),
    type: String(row['type']),
    actor: { kind: row['actor_kind'] as HarnessEvent['actor']['kind'], id: String(row['actor_id']) },
    ...(row['project_id'] !== null && { projectId: String(row['project_id']) }),
    ...(row['task_id'] !== null && { taskId: String(row['task_id']) }),
    ...(row['correlation_id'] !== null && { correlationId: String(row['correlation_id']) }),
    payload: JSON.parse(String(row['payload'])) as Record<string, unknown>,
  };
}
