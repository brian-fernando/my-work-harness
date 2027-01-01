import { z } from 'zod';
import type { AgentRegistry } from '../agent-registry/index.ts';
import type { Actor, NewEvent } from '../contracts/index.ts';
import type { EventLog } from '../event-bus/index.ts';
import type { Tracer } from '../observability/tracer.ts';
import { HarnessError, messageOf } from '../shared/errors.ts';
import { redact } from './redact.ts';
import { authorize, type Operation } from './authorize.ts';

export interface InvocationContext {
  actor: Actor;
  projectId?: string;
  taskId?: string;
  correlationId?: string;
}

export interface Handler<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> {
  input: I;
  output: O;
  /** Cannot interrupt code that blocks the thread, so run() must not block. */
  timeoutMs: number;
  run: (input: z.output<I>, context: InvocationContext & { signal: AbortSignal }) => unknown;
}

export interface InvocationServices {
  agents: AgentRegistry;
  events: EventLog;
  tracer: Tracer;
}

/** The single path for running a command or tool: authorize, validate, run with a time limit, record. */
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
  } catch (error) {
    record('denied', failure(error));
    throw error;
  }

  record('started');
  const start = performance.now();
  try {
    const result = await tracer.span(`${operation.kind} ${operation.id}`, { actor: context.actor.id }, async () => {
      const output = await withTimeout(handler.timeoutMs, operation.id, (signal) =>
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

async function withTimeout(ms: number, id: string, work: (signal: AbortSignal) => unknown): Promise<unknown> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new HarnessError('TIMEOUT', `${id} did not finish within ${ms} ms`);
      controller.abort(error);
      reject(error);
    }, ms);
  });
  try {
    return await Promise.race([Promise.resolve().then(() => work(controller.signal)), expired]);
  } finally {
    clearTimeout(timer);
  }
}
