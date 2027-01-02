import { randomUUID } from 'node:crypto';
import type { Actor } from '../contracts/index.ts';
import type { Database, Row } from '../database/index.ts';
import type { EventLog } from '../event-bus/index.ts';
import { redact } from '../security/redact.ts';
import { checksum } from '../shared/definition-files.ts';
import { HarnessError } from '../shared/errors.ts';

const PENDING_MS = 24 * 3_600_000;
const APPROVED_MS = 3_600_000;

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'used' | 'expired';

export interface ApprovalRequest {
  operation: string;
  input: unknown;
  actor: Actor;
  projectId?: string | undefined;
  taskId?: string | undefined;
  /** Where the operation goes, if that can change between the approval and its use. */
  destination?: string | undefined;
}

export interface Approval {
  id: string;
  operation: string;
  /** What will run, with secrets hidden. */
  input: unknown;
  /** Context for the person who decides, such as the commits that would be pushed. */
  details: unknown;
  requestedBy: Actor;
  projectId?: string;
  taskId?: string;
  status: ApprovalStatus;
  createdAt: string;
  expiresAt: string;
  decidedBy?: string;
  decidedAt?: string;
  note?: string;
}

/** Records decisions by a user. An approval is tied to the exact operation, input and requester, and works once. */
export class ApprovalEngine {
  readonly #db: Database;
  readonly #events: EventLog;
  readonly #now: () => number;

  constructor(db: Database, events: EventLog, now: () => number = Date.now) {
    this.#db = db;
    this.#events = events;
    this.#now = now;
  }

  /** Repeating a request that is still open returns the same approval, so that a retry does not flood the user. */
  request(request: ApprovalRequest, details: unknown = {}): Approval {
    // Otherwise the user would approve text that the page hides but the operation uses.
    if (canonical(redact(request.input)) !== canonical(request.input)) {
      throw new HarnessError('PERMISSION_DENIED', `the input of ${request.operation} contains something that looks like a secret. Remove it first`);
    }
    return this.#db.transaction(() => {
      const hash = hashOf(request);
      const open = this.#db.get(
        `SELECT id FROM approvals WHERE input_hash = :hash AND status IN ('pending', 'approved') AND expires_at > :now`,
        { hash, now: this.#time() },
      );
      if (open) return this.get(String(open['id']));
      const id = randomUUID();
      this.#db.run(
        `INSERT INTO approvals (id, operation, input_hash, input, details, requested_kind, requested_by,
           project_id, task_id, status, created_at, expires_at)
         VALUES (:id, :operation, :hash, :input, :details, :kind, :by, :projectId, :taskId, 'pending', :at, :expires)`,
        {
          id,
          operation: request.operation,
          hash,
          input: JSON.stringify(redact(request.input) ?? null),
          details: JSON.stringify(redact(details) ?? null),
          kind: request.actor.kind,
          by: request.actor.id,
          projectId: request.projectId ?? null,
          taskId: request.taskId ?? null,
          at: this.#time(),
          expires: this.#time(PENDING_MS),
        },
      );
      this.#record('approval.requested', request.actor, this.get(id));
      return this.get(id);
    });
  }

  decide(id: string, decision: 'approve' | 'reject', actor: Actor, note?: string): Approval {
    if (actor.kind !== 'user') throw new HarnessError('PERMISSION_DENIED', 'only a user can decide an approval');
    return this.#db.transaction(() => {
      const approval = this.get(id);
      if (approval.status !== 'pending') {
        throw new HarnessError('CONFLICT', `approval ${id} is ${approval.status} and cannot be decided again`);
      }
      this.#db.run(
        `UPDATE approvals SET status = :status, decided_by = :by, decided_at = :at, expires_at = :expires, note = :note
         WHERE id = :id`,
        {
          id,
          status: decision === 'approve' ? 'approved' : 'rejected',
          by: actor.id,
          at: this.#time(),
          expires: decision === 'approve' ? this.#time(APPROVED_MS) : approval.expiresAt,
          note: note === undefined ? null : String(redact(note)),
        },
      );
      const decided = this.get(id);
      this.#record(decision === 'approve' ? 'approval.approved' : 'approval.rejected', actor, decided);
      return decided;
    });
  }

  /** Spends the approval. Throws unless it was approved for exactly this request. */
  use(id: string, request: ApprovalRequest): void {
    this.#db.transaction(() => {
      const approval = this.get(id);
      const row = this.#db.get('SELECT input_hash FROM approvals WHERE id = :id', { id });
      if (row?.['input_hash'] !== hashOf(request)) {
        throw new HarnessError('APPROVAL_REQUIRED', `approval ${id} was given for a different operation or destination`);
      }
      if (approval.status !== 'approved') {
        throw new HarnessError('APPROVAL_REQUIRED', `approval ${id} is ${approval.status}`);
      }
      this.#db.run(`UPDATE approvals SET status = 'used' WHERE id = :id`, { id });
      this.#record('approval.used', request.actor, approval);
    });
  }

  get(id: string): Approval {
    const row = this.#db.get('SELECT * FROM approvals WHERE id = :id', { id });
    if (!row) throw new HarnessError('NOT_FOUND', `approval "${id}" does not exist`);
    return this.#toApproval(row);
  }

  pending(): Approval[] {
    return this.#db
      .all(`SELECT * FROM approvals WHERE status = 'pending' AND expires_at > :now ORDER BY created_at`, { now: this.#time() })
      .map((row) => this.#toApproval(row));
  }

  /** Decided, used and expired approvals, newest first. */
  history(limit = 50): Approval[] {
    return this.#db
      .all(
        `SELECT * FROM approvals WHERE status <> 'pending' OR expires_at <= :now
         ORDER BY coalesce(decided_at, expires_at) DESC LIMIT :limit`,
        { now: this.#time(), limit },
      )
      .map((row) => this.#toApproval(row));
  }

  #time(offset = 0): string {
    return new Date(this.#now() + offset).toISOString();
  }

  #record(type: string, actor: Actor, { id, operation, taskId, projectId }: Approval): void {
    this.#events.append({ type, actor, taskId, projectId, payload: { approvalId: id, operation } });
  }

  #toApproval(row: Row): Approval {
    const stored = row['status'] as ApprovalStatus;
    const open = stored === 'pending' || stored === 'approved';
    return {
      id: String(row['id']),
      operation: String(row['operation']),
      input: JSON.parse(String(row['input'])),
      details: JSON.parse(String(row['details'])),
      requestedBy: { kind: row['requested_kind'] as Actor['kind'], id: String(row['requested_by']) },
      ...(row['project_id'] !== null && { projectId: String(row['project_id']) }),
      ...(row['task_id'] !== null && { taskId: String(row['task_id']) }),
      status: open && String(row['expires_at']) <= this.#time() ? 'expired' : stored,
      createdAt: String(row['created_at']),
      expiresAt: String(row['expires_at']),
      ...(row['decided_by'] !== null && { decidedBy: String(row['decided_by']) }),
      ...(row['decided_at'] !== null && { decidedAt: String(row['decided_at']) }),
      ...(row['note'] !== null && { note: String(row['note']) }),
    };
  }
}

const hashOf = ({ operation, input, actor, projectId, taskId, destination }: ApprovalRequest): string =>
  checksum([operation, actor.kind, actor.id, canonical([projectId ?? null, taskId ?? null, destination ?? null]), canonical(input)]);

/** The same data always gives the same text, whatever the order of its keys. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  ) ?? '';
}
