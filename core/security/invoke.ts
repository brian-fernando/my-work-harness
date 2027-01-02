import { z } from 'zod';
import type { AgentRegistry } from '../agent-registry/index.ts';
import type { ApprovalEngine } from '../approval-engine/index.ts';
import type { Actor, NewEvent } from '../contracts/index.ts';
import type { EventLog } from '../event-bus/index.ts';
import type { Tracer } from '../observability/tracer.ts';
import { HarnessError, messageOf } from '../shared/errors.ts';
import { redact } from './redact.ts';
import { authorize, needsApproval, type Operation } from './authorize.ts';

export interface InvocationContext {
  actor: Actor;
  projectId?: string;
  taskId?: string;
  correlationId?: string;
  /** An approval to spend on this call, if the operation needs one. */
  approvalId?: string;
  /** Stops the operation early, for example when the agent that called it is stopped. */
  signal?: AbortSignal;
}

export interface Handler<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> {
  input: I;
  output: O;
  /** Cannot interrupt code that blocks the thread, so run() must not block. */
  timeoutMs: number;
  run: (input: z.output<I>, context: InvocationContext & { signal: AbortSignal }) => unknown;
  /** Extra facts for the person who approves the operation. May throw, so that nobody is asked about something impossible. */
  preview?: (input: z.output<I>, context: InvocationContext & { signal: AbortSignal }) => unknown;
  /** Where the operation goes. An approval does not count if this changes before it is used. */
  destination?: () => Promise<string>;
}

export interface InvocationServices {
  agents: AgentRegistry;
  approvals: ApprovalEngine;
  events: EventLog;
  tracer: Tracer;
}

/** The single path for running a command or tool: authorize, validate, check the approval, run with a time limit, record. */
export async function invoke(
  services: InvocationServices,
  operation: Operation,
  handler: Handler,
  rawInput: unknown,
  context: InvocationContext,
): Promise<unknown> {
  const { events, tracer, agents } = services;
  const record = (action: string, payload?: Record<string, string | number>) =>
    recordCall(events, operation, action, context, payload);

  let input: unknown;
  try {
    authorize(agents, context.actor, operation);
    input = parse(handler.input, rawInput, 'INVALID_INPUT', operation.id);
    if (needsApproval(operation)) await requireApproval(services, operation, handler, input, context);
  } catch (error) {
    record('denied', failure(error));
    throw error;
  }

  record('started');
  const start = performance.now();
  try {
    const result = await tracer.span(`${operation.kind} ${operation.id}`, { actor: context.actor.id }, async () => {
      const output = await withTimeout(handler.timeoutMs, operation.id, context.signal, (signal) =>
        handler.run(input, { ...context, signal }),
      );
      return parse(handler.output, output, 'INVALID_OUTPUT', operation.id);
    });
    record('completed', { durationMs: Math.round(performance.now() - start) });
    return result;
  } catch (error) {
    record('failed', { ...failure(error), durationMs: Math.round(performance.now() - start) });
    throw error;
  }
}

/** Spends the given approval, or asks a user for one and throws. */
async function requireApproval(
  { approvals }: InvocationServices,
  operation: Operation,
  handler: Handler,
  input: unknown,
  context: InvocationContext,
): Promise<void> {
  const { actor, projectId, taskId, approvalId } = context;
  const request = async () => ({
    operation: operation.id, input, actor, projectId, taskId, destination: await handler.destination?.(),
  });
  if (approvalId !== undefined) return approvals.use(approvalId, await request());
  const details = handler.preview
    ? await withTimeout(handler.timeoutMs, operation.id, context.signal, (signal) => handler.preview?.(input, { ...context, signal }))
    : {};
  const { id, status } = approvals.request(await request(), details);
  throw new HarnessError('APPROVAL_REQUIRED', `${operation.id} needs an approval. Approval ${id} is ${status}`);
}

/** Records an attempt that cannot reach invoke(), such as an unknown tool, and returns the error to throw. */
export function refuse(
  events: EventLog,
  operation: Pick<Operation, 'kind' | 'id'>,
  context: InvocationContext,
  error: HarnessError,
): HarnessError {
  recordCall(events, operation, 'denied', context, failure(error));
  return error;
}

/** Picks fields by name, because handlers may pass on a context that carries more, such as a signal. */
function recordCall(
  events: EventLog,
  operation: Pick<Operation, 'kind' | 'id'>,
  action: string,
  { actor, projectId, taskId, correlationId }: InvocationContext,
  payload: Record<string, string | number> = {},
): void {
  events.append({
    type: `${operation.kind}.${action}`,
    actor,
    projectId,
    taskId,
    correlationId,
    payload: { id: operation.id.slice(0, 200), ...payload },
  } as NewEvent);
}

// Redact before cutting, or half a secret could remain unrecognized.
const failure = (error: unknown) => ({
  code: error instanceof HarnessError ? error.code : 'ERROR',
  reason: String(redact(messageOf(error))).slice(0, 2_000),
});

function parse(schema: z.ZodType, value: unknown, code: 'INVALID_INPUT' | 'INVALID_OUTPUT', id: string): unknown {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new HarnessError(code, `${id}: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

async function withTimeout(ms: number, id: string, outer: AbortSignal | undefined, work: (signal: AbortSignal) => unknown): Promise<unknown> {
  const controller = new AbortController();
  const { promise: ended, reject } = Promise.withResolvers<never>();
  const end = (error: unknown) => {
    controller.abort(error);
    reject(error);
  };
  const stop = () => end(outer?.reason);
  outer?.throwIfAborted();
  outer?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(() => end(new HarnessError('TIMEOUT', `${id} did not finish within ${ms} ms`)), ms);
  try {
    return await Promise.race([Promise.resolve().then(() => work(controller.signal)), ended]);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', stop);
  }
}
