import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import type { Agent, AgentRegistry } from '../agent-registry/index.ts';
import type { HarnessConfig } from '../config/index.ts';
import { type Actor, AgentReport, SYSTEM, type TaskRequest, TaskResponse } from '../contracts/index.ts';
import type { EventLog } from '../event-bus/index.ts';
import type { Tracer } from '../observability/tracer.ts';
import { findCredentials, redact } from '../security/redact.ts';
import { type ErrorCode, HarnessError, messageOf } from '../shared/errors.ts';
import type { SkillRegistry } from '../skill-registry/index.ts';
import type { ToolRegistry } from '../tool-registry/index.ts';
import { limitsFor, type RunLimits, type RunStatus, type UsageLedger } from './ledger.ts';
import { REPORT_TOOL, requestText, systemPrompt } from './prompt.ts';
import { type Conversation, type ModelProvider, type ModelTurn, ProviderError, type ToolCall, type ToolOutcome, type ToolSpec } from './provider.ts';

/** A last resort against endless loops. The token, cost and time limits normally end a run much sooner. */
const MAX_TURNS = 60;
const MAX_REMINDERS = 2;
const MAX_RESULT = 100_000;
const LAST_CHANCE = `Most of the budget for this work is used. Call ${REPORT_TOOL} now with what you have, and say what is missing.`;
const NOTHING = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export interface RuntimeServices {
  agents: AgentRegistry;
  skills: SkillRegistry;
  tools: ToolRegistry;
  events: EventLog;
  tracer: Tracer;
  config: HarnessConfig;
  ledger: UsageLedger;
  /** Throws when no provider is set up. */
  provider: () => ModelProvider;
}
export interface RunOptions {
  /** What the agent is asked to do with the request. */
  instructions: string;
  command?: string;
  signal?: AbortSignal;
}
export type RunResult = TaskResponse & { runId: string };
type EndStatus = Exclude<RunStatus, 'running'>;

interface Work {
  agent: Agent;
  request: TaskRequest;
  conversation: Conversation;
  provider: ModelProvider;
  limits: RunLimits;
  runId: string;
  signal: AbortSignal;
}

/** Why a run ended early, and the status that it gets. */
class Ended extends Error {
  readonly status: EndStatus;
  constructor(status: EndStatus, message: string) {
    super(message);
    this.status = status;
  }
}

/** Runs an agent on a request: asks the model, runs the tools it calls through the gateway, and checks its report. */
export class AgentRuntime {
  readonly #services: RuntimeServices;
  readonly #running = new Map<string, { controller: AbortController; done: Promise<unknown> }>();
  #stopped = false;

  constructor(services: RuntimeServices) {
    this.#services = services;
  }

  async run(request: TaskRequest, options: RunOptions): Promise<RunResult> {
    const { agents, config, ledger } = this.#services;
    if (this.#stopped) throw new HarnessError('CANCELLED', 'the harness is shutting down');
    const agent = agents.get(request.destinationAgent);
    if (agent.status !== 'enabled') {
      throw new HarnessError('NOT_ENABLED', `agent "${agent.definition.id}" is ${agent.status}. Review and approve it on the Agents page first`);
    }
    const first = requestText(request, options.instructions);
    if (findCredentials(first)) {
      throw new HarnessError('INVALID_INPUT', 'the request contains something that looks like a secret. Remove it, because requests are sent to the model provider');
    }
    const provider = this.#services.provider();
    const limits = limitsFor(agent.definition, config);
    const runId = ledger.begin(request, options.command, limits.seconds, config.limits.maxParallelAgents);
    const controller = new AbortController();
    const done = this.#work(agent, request, options, { provider, limits, runId, first, controller })
      .finally(() => this.#running.delete(runId));
    this.#running.set(runId, { controller, done });
    return done;
  }

  async #work(
    agent: Agent,
    request: TaskRequest,
    options: RunOptions,
    { provider, limits, runId, first, controller }: { provider: ModelProvider; limits: RunLimits; runId: string; first: string; controller: AbortController },
  ): Promise<RunResult> {
    const { skills, ledger, events, tracer } = this.#services;
    const { projectId, taskId, correlationId } = request;
    const { id, name } = agent.definition;
    const time = AbortSignal.timeout(limits.seconds * 1_000);
    const signal = AbortSignal.any([controller.signal, time, ...(options.signal ? [options.signal] : [])]);
    try {
      events.append({
        type: 'run.started', actor: { kind: 'agent', id }, projectId, taskId, correlationId,
        payload: { runId, command: options.command ?? '', model: provider.model },
      });
      const system = systemPrompt(agent, agent.definition.skills.map((skill) => skills.get(skill)));
      const conversation = provider.start({ system, tools: this.#toolsFor(agent, request) });
      // The same text that is stored and shown. Formats that are only sometimes a secret do not stop the request.
      conversation.say(String(redact(first)));
      const report = await tracer.span(`run ${id}`, { runId }, () =>
        this.#loop({ agent, request, conversation, provider, limits, runId, signal }));
      const response = TaskResponse.parse({
        ...report,
        taskId,
        agentId: id,
        correlationId,
        // Measured, never claimed. Agents cannot change files or run tests yet.
        filesModified: [],
        tests: { executed: 0, passed: 0, failed: 0 },
      });
      if (!ledger.finish(runId, response.status, undefined, response)) throw new Ended('interrupted', 'another process closed this run');
      return { ...(redact(response) as TaskResponse), runId };
    } catch (error) {
      const { status, message, code } = explain(error, time, controller.signal, limits);
      ledger.finish(runId, status, message);
      throw new HarnessError(code, `${name} ${status === 'stopped' ? 'was stopped' : 'could not finish'}: ${message}`, { cause: error });
    }
  }

  /** Stops a run that this process started. Returns false if there is none. */
  cancel(runId: string, actor: Actor): boolean {
    const running = this.#running.get(runId);
    if (!running) return false;
    this.#services.events.append({ type: 'run.cancel-requested', actor, payload: { runId } });
    running.controller.abort(new HarnessError('CANCELLED', `${actor.id} cancelled it`));
    return true;
  }

  /** Stops every run and waits until each one is recorded. Call before closing the database. */
  async stop(): Promise<void> {
    this.#stopped = true;
    const all = [...this.#running.values()];
    for (const { controller } of all) controller.abort(new HarnessError('CANCELLED', 'the harness is shutting down'));
    await Promise.allSettled(all.map(({ done }) => done));
  }

  /** Only tools that exist, that the agent lists and may use, and that this request allows. */
  #toolsFor({ definition, granted }: Agent, request: TaskRequest): ToolSpec[] {
    const { tools } = this.#services;
    const own = tools.list().filter(({ id, permission }) =>
      definition.tools.includes(id) && granted.includes(permission) && request.permissions.includes(permission));
    return [
      ...own.map(({ id, description }) => ({ name: nameOf(id), description, inputSchema: tools.inputSchema(id) })),
      {
        name: REPORT_TOOL,
        description: 'Hands in your finished report and ends your work. Call it once, alone, when you are done.',
        inputSchema: z.toJSONSchema(AgentReport, { io: 'input' }),
      },
    ];
  }

  async #loop(work: Work): Promise<AgentReport> {
    const { agents } = this.#services;
    const { agent, conversation, signal } = work;
    const warned = new Set<string>();
    let reminders = 0;
    for (let step = 0; step < MAX_TURNS; step += 1) {
      const now = agents.get(agent.definition.id);
      if (now.status !== 'enabled' || now.fingerprint !== agent.fingerprint) {
        throw new Ended('stopped', 'the agent was disabled or changed while it worked');
      }
      const { turn, shortenedBy } = await this.#ask(work);
      this.#recordLimits(work, warned);
      if (turn.stop === 'refused') {
        throw new Ended('failed', `the model declined the request for safety reasons${turn.detail ? ` (${turn.detail})` : ''}. Rephrase it, or leave out the part that is not needed`);
      }
      if (turn.stop === 'cut-off') {
        if (turn.detail === 'max_tokens' && shortenedBy) throw new Ended('stopped', `the answer was cut off, because little was left of the limit for ${shortenedBy}`);
        throw new Ended('failed', `the answer was cut off (${turn.detail ?? 'unknown reason'}). Ask for something smaller, or raise claude.maxOutputTokens`);
      }

      const handedIn = turn.calls.find((call) => call.name === REPORT_TOOL);
      const report = handedIn && AgentReport.safeParse(handedIn.input);
      if (report?.success) return report.data;
      if (handedIn || turn.calls.length === 0) reminders += 1;
      if (reminders > MAX_REMINDERS) throw new Ended('failed', 'the agent did not hand in a valid report');

      if (turn.calls.length === 0) {
        conversation.say(`Your work only counts once you call ${REPORT_TOOL}. Call it now.`);
        continue;
      }
      const outcomes = await Promise.all(turn.calls.map((call) => {
        if (call.name !== REPORT_TOOL) return this.#callTool(call, work);
        const problems = report?.error ? z.prettifyError(report.error) : 'Call it only once.';
        return { id: call.id, failed: true, content: `The report is not valid. Correct it and call ${REPORT_TOOL} again.\n${problems}` };
      }));
      signal.throwIfAborted();
      const characters = outcomes.reduce((sum, { content }) => sum + content.length, 0);
      const lastChance = this.#services.ledger.lastChance(work.runId, work.provider, turn.usage, characters, work.limits);
      conversation.answer(outcomes, lastChance ? LAST_CHANCE : undefined);
    }
    throw new Ended('stopped', `it needed more than ${MAX_TURNS} steps`);
  }

  /** Records each limit once when it is nearly used up. */
  #recordLimits({ runId, limits, request: { projectId, taskId } }: Work, warned: Set<string>): void {
    for (const { name, percent } of this.#services.ledger.nearly(runId, limits)) {
      if (warned.has(name)) continue;
      warned.add(name);
      this.#services.events.append({ type: 'limit.approaching', actor: SYSTEM, projectId, taskId, payload: { runId, limit: name, percent } });
    }
  }

  /** One answer from the model. Every attempt must fit within the limits. */
  async #ask({ conversation, provider, limits, runId, signal }: Work): Promise<{ turn: ModelTurn; shortenedBy?: string | undefined }> {
    const { ledger, config } = this.#services;
    for (let attempt = 0; ; attempt += 1) {
      signal.throwIfAborted();
      let callId: string | undefined;
      try {
        const input = await conversation.countInput(signal);
        const reserved = ledger.reserve(runId, provider, input, config.claude.maxOutputTokens, limits);
        callId = reserved.callId;
        const turn = await conversation.next({ maxOutputTokens: reserved.maxOutputTokens, signal });
        ledger.settle(callId, turn.usage, provider);
        return { turn, shortenedBy: reserved.shortenedBy };
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
        if (callId && !error.mayBeBilled) ledger.settle(callId, NOTHING, provider);
        if (!error.retryable || attempt >= limits.retries) throw error;
        await sleep(Math.min(error.retryAfterMs ?? 1_000 * 2 ** attempt, 60_000), undefined, { signal });
      }
    }
  }

  async #callTool(call: ToolCall, { agent, request, signal }: Work): Promise<ToolOutcome> {
    const { projectId, taskId, correlationId } = request;
    try {
      if (!this.#toolsFor(agent, request).some((tool) => tool.name === call.name)) {
        throw new HarnessError('NOT_FOUND', `there is no tool ${call.name.slice(0, 100)}`);
      }
      const actor: Actor = { kind: 'agent', id: agent.definition.id };
      const output = await this.#services.tools.call(idOf(call.name), call.input, { actor, projectId, taskId, correlationId, signal });
      // Nothing that looks like a credential leaves this computer. JSON hides line starts, so this comes before it.
      const safe = redact(output);
      const text = typeof safe === 'string' ? safe : JSON.stringify(safe);
      const content = text.length > MAX_RESULT ? `${text.slice(0, MAX_RESULT)}\n[cut off: ask for a smaller part]` : text || '(empty)';
      return { id: call.id, failed: false, content };
    } catch (error) {
      return { id: call.id, failed: true, content: String(redact(messageOf(error))).slice(0, 2_000) };
    }
  }
}

/** Models accept only letters, digits, hyphens and underscores in tool names. */
const nameOf = (toolId: string): string => toolId.replaceAll('.', '__');
const idOf = (name: string): string => name.replaceAll('__', '.');

function explain(error: unknown, time: AbortSignal, cancelled: AbortSignal, limits: RunLimits): { status: EndStatus; message: string; code: ErrorCode } {
  if (cancelled.aborted) return { status: 'stopped', message: messageOf(cancelled.reason), code: 'CANCELLED' };
  if (time.aborted) return { status: 'stopped', message: `it reached its time limit of ${limits.seconds} seconds`, code: 'LIMIT_REACHED' };
  if (error instanceof Ended) return { status: error.status, message: error.message, code: error.status === 'stopped' ? 'LIMIT_REACHED' : 'UNAVAILABLE' };
  if (error instanceof HarnessError) return { status: error.code === 'LIMIT_REACHED' ? 'stopped' : 'failed', message: error.message, code: error.code };
  return { status: 'failed', message: messageOf(error), code: 'UNAVAILABLE' };
}
