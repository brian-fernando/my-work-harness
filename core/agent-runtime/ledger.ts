import { randomUUID } from 'node:crypto';
import type { HarnessConfig } from '../config/index.ts';
import { type AgentDefinition, SYSTEM, type TaskRequest, type TaskResponse } from '../contracts/index.ts';
import type { Database, Row } from '../database/index.ts';
import type { EventLog } from '../event-bus/index.ts';
import { redact } from '../security/redact.ts';
import { HarnessError } from '../shared/errors.ts';
import { costOf, type Usage } from './prices.ts';
import type { ModelProvider } from './provider.ts';

/** With less room than this, an answer would only be cut off. */
const MIN_OUTPUT = 4_000;
const CLOSING_MS = 60_000;

export type RunStatus = 'running' | 'completed' | 'needs-input' | 'blocked' | 'failed' | 'stopped' | 'interrupted';
export interface Run {
  id: string;
  agentId: string;
  command?: string;
  projectId: string;
  taskId: string;
  request: string;
  status: RunStatus;
  reason?: string;
  response?: TaskResponse;
  startedAt: string;
  endedAt?: string;
  tokens: number;
  costUsd: number;
}

export interface RunLimits {
  tokensPerRun: number;
  tokensPerTask: number;
  costPerRun: number;
  costPerProject: number;
  seconds: number;
  retries: number;
}

export interface Reservation {
  callId: string;
  maxOutputTokens: number;
  /** The limit that left less room for the answer than the settings allow. */
  shortenedBy?: string;
}

/** The stricter of the agent's own limits and the harness settings. Costs are in millionths of a dollar. */
export const limitsFor = ({ limits: own, onError }: AgentDefinition, { limits }: HarnessConfig): RunLimits => ({
  tokensPerRun: Math.min(own.maxTokens, limits.maxTokensPerTask),
  tokensPerTask: limits.maxTokensPerTask,
  costPerRun: Math.min(own.maxCostUsd, limits.maxCostUsdPerExecution) * 1e6,
  costPerProject: limits.maxCostUsdPerProject * 1e6,
  seconds: Math.min(own.maxSeconds, limits.maxSecondsPerTask),
  retries: onError === 'escalate' ? 0 : Math.min(own.maxRetries, limits.maxRetries),
});

const TOKENS = 'input_tokens + output_tokens + cache_read_tokens + cache_write_tokens';
const USED = `SELECT COALESCE(SUM(${TOKENS}), 0) AS tokens, COALESCE(SUM(cost_micro_usd), 0) AS cost
  FROM model_calls JOIN agent_runs ON agent_runs.id = run_id`;
const RUNS = `SELECT agent_runs.*, COALESCE(SUM(${TOKENS}), 0) AS tokens, COALESCE(SUM(cost_micro_usd), 0) AS cost
  FROM agent_runs LEFT JOIN model_calls ON run_id = agent_runs.id`;

/** Records runs and what they use. Limits are checked here, in the database, so that they hold across processes. */
export class UsageLedger {
  readonly #db: Database;
  readonly #events: EventLog;
  constructor(db: Database, events: EventLog) {
    this.#db = db;
    this.#events = events;
  }

  begin(request: TaskRequest, command: string | undefined, seconds: number, maxParallel: number): string {
    const id = randomUUID();
    const now = Date.now();
    this.#db.transaction(() => {
      this.closeAbandoned();
      const running = Number(this.#db.get("SELECT COUNT(*) AS n FROM agent_runs WHERE status = 'running'")?.['n']);
      if (running >= maxParallel) {
        throw new HarnessError('RATE_LIMITED', `${running} agents are already working, which is the limit. Try again when one has finished`);
      }
      this.#db.run(
        `INSERT INTO agent_runs (id, agent_id, command, project_id, task_id, correlation_id, request, status, pid, started_at, expires_at)
         VALUES (:id, :agent, :command, :project, :task, :correlation, :request, 'running', :pid, :at, :expires)`,
        {
          id, agent: request.destinationAgent, command: command ?? null, project: request.projectId, task: request.taskId,
          correlation: request.correlationId, request: String(redact(request.objective)), pid: process.pid,
          at: new Date(now).toISOString(), expires: new Date(now + seconds * 1_000 + CLOSING_MS).toISOString(),
        },
      );
    });
    return id;
  }

  /** Runs of a process that ended, or that are far past their time. Their highest possible use stays counted. */
  closeAbandoned(): void {
    for (const row of this.#db.all("SELECT id, pid, expires_at FROM agent_runs WHERE status = 'running'")) {
      if (String(row['expires_at']) > new Date().toISOString() && isAlive(Number(row['pid']))) continue;
      this.finish(String(row['id']), 'interrupted', 'the harness stopped while the agent was working');
    }
  }

  /**
   * Sets aside the highest possible use of the next model call, and returns how long the answer may be.
   * Throws when not enough is left. Nothing is sent to the model before this has succeeded.
   */
  reserve(runId: string, provider: ModelProvider, countedInput: number, maxOutput: number, limits: RunLimits): Reservation {
    const input = withMargin(countedInput);
    const inputPrice = highestInputPrice(provider);
    return this.#db.transaction(() => {
      if (this.#db.get('SELECT status FROM agent_runs WHERE id = :runId', { runId })?.['status'] !== 'running') {
        throw new HarnessError('UNAVAILABLE', 'another process closed this run');
      }
      let room = maxOutput;
      let limit = '';
      for (const { name, tokens, cost } of this.#remaining(runId, limits)) {
        const output = Math.floor(Math.min(tokens - input, (cost - input * inputPrice) / provider.prices.output));
        if (output < room) [room, limit] = [output, name];
      }
      if (room < Math.min(MIN_OUTPUT, maxOutput)) throw new HarnessError('LIMIT_REACHED', `the next step would pass the limit for ${limit}`);
      const callId = randomUUID();
      const worst = { input: 0, output: room, cacheRead: 0, cacheWrite: input };
      this.#db.run(
        `INSERT INTO model_calls VALUES (:id, :run, :at, :provider, :model, 'reserved', 0, :output, 0, :input, :cost)`,
        {
          id: callId, run: runId, at: new Date().toISOString(), provider: provider.name, model: provider.model,
          output: room, input, cost: costOf(worst, { ...provider.prices, cacheWrite: inputPrice }),
        },
      );
      return { callId, maxOutputTokens: room, ...(limit && { shortenedBy: limit }) };
    });
  }

  settle(callId: string, usage: Usage, provider: ModelProvider): void {
    this.#db.run(
      `UPDATE model_calls SET status = 'measured', input_tokens = :input, output_tokens = :output, cache_read_tokens = :cacheRead,
         cache_write_tokens = :cacheWrite, cost_micro_usd = :cost WHERE id = :id AND status = 'reserved'`,
      { id: callId, ...usage, cost: costOf(usage, provider.prices) },
    );
  }

  /** The limits that are at least 80 percent used. */
  nearly(runId: string, limits: RunLimits): { name: string; percent: number }[] {
    return this.#remaining(runId, limits).flatMap(({ name, used }) => (used >= 0.8 ? [{ name, percent: Math.round(used * 100) }] : []));
  }

  /**
   * True when the agent should hand in its report now: after one more step like the last one, the call that hands in
   * the report might no longer fit. This looks at what is left, because a share of a large limit can still be plenty.
   */
  lastChance(runId: string, provider: ModelProvider, last: Usage, newCharacters: number, limits: RunLimits): boolean {
    // The whole conversation is sent again each time, and the next step may add as much as this one did.
    // Three characters per token is a careful guess.
    const added = last.output + Math.ceil(newCharacters / 3);
    const next = last.input + last.cacheRead + last.cacheWrite + 2 * added;
    const report = withMargin(next) + MIN_OUTPUT;
    const reportCost = withMargin(next) * highestInputPrice(provider) + MIN_OUTPUT * provider.prices.output;
    // What the next step sends again is read from the cache, and what was added is written to it.
    const again = { input: 0, output: last.output, cacheRead: next - 2 * added, cacheWrite: added };
    const step = Math.max(costOf(last, provider.prices), costOf(again, provider.prices));
    return this.#remaining(runId, limits).some(({ tokens, cost }) => tokens < next + report || cost < step + reportCost);
  }

  #remaining(runId: string, limits: RunLimits): { name: string; tokens: number; cost: number; used: number }[] {
    const run = this.#db.get('SELECT project_id, task_id FROM agent_runs WHERE id = :runId', { runId });
    const [project, task] = [String(run?.['project_id']), String(run?.['task_id'])];
    const byRun = this.#used('WHERE run_id = :runId', { runId });
    const byTask = this.#used('WHERE project_id = :project AND task_id = :task', { project, task });
    const byProject = this.#used('WHERE project_id = :project', { project });
    const tokens = (name: string, used: number, limit: number) => ({ name, tokens: limit - used, cost: Infinity, used: used / limit });
    const cost = (name: string, used: number, limit: number) => ({ name, tokens: Infinity, cost: limit - used, used: used / limit });
    return [
      tokens('tokens per run', byRun.tokens, limits.tokensPerRun),
      tokens('tokens per task', byTask.tokens, limits.tokensPerTask),
      cost('cost per run', byRun.cost, limits.costPerRun),
      cost('cost per project', byProject.cost, limits.costPerProject),
    ];
  }

  #used(where: string, values: Record<string, string>): { tokens: number; cost: number } {
    const row = this.#db.get(`${USED} ${where}`, values);
    return { tokens: Number(row?.['tokens']), cost: Number(row?.['cost']) };
  }

  /** Ends a run and records it in the event log, both or neither. Returns false if the run had already ended. */
  finish(runId: string, status: Exclude<RunStatus, 'running'>, reason?: string, response?: TaskResponse): boolean {
    const why = reason && String(redact(reason)).slice(0, 2_000);
    return this.#db.transaction(() => {
      const { changes } = this.#db.run(
        "UPDATE agent_runs SET status = :status, reason = :reason, response = :response, ended_at = :at WHERE id = :id AND status = 'running'",
        { id: runId, status, reason: why ?? null, response: response ? JSON.stringify(redact(response)) : null, at: new Date().toISOString() },
      );
      if (changes === 0) return false;
      const run = this.#db.get('SELECT agent_id, project_id, task_id, correlation_id FROM agent_runs WHERE id = :runId', { runId });
      this.#events.append({
        type: `run.${status}`,
        actor: status === 'interrupted' ? SYSTEM : { kind: 'agent', id: String(run?.['agent_id']) },
        projectId: String(run?.['project_id']),
        taskId: String(run?.['task_id']),
        correlationId: String(run?.['correlation_id']),
        payload: { runId, ...(why && { reason: why }) },
      });
      return true;
    });
  }

  get(id: string): Run {
    const row = this.#db.get(`${RUNS} WHERE agent_runs.id = :id GROUP BY agent_runs.id`, { id });
    if (!row) throw new HarnessError('NOT_FOUND', `run "${id}" does not exist`);
    return toRun(row);
  }

  recent(limit = 20): Run[] {
    return this.#db.all(`${RUNS} GROUP BY agent_runs.id ORDER BY started_at DESC, agent_runs.rowid DESC LIMIT :limit`, { limit }).map(toRun);
  }

  totals(): { projectId: string; agentId: string; runs: number; tokens: number; costUsd: number }[] {
    return this.#db
      .all(
        `SELECT project_id, agent_id, COUNT(DISTINCT agent_runs.id) AS runs, COALESCE(SUM(${TOKENS}), 0) AS tokens, COALESCE(SUM(cost_micro_usd), 0) AS cost
         FROM agent_runs LEFT JOIN model_calls ON run_id = agent_runs.id GROUP BY project_id, agent_id ORDER BY cost DESC`,
      )
      .map((row) => ({
        projectId: String(row['project_id']), agentId: String(row['agent_id']), runs: Number(row['runs']),
        tokens: Number(row['tokens']), costUsd: Number(row['cost']) / 1e6,
      }));
  }
}

/** The provider's count is an estimate, so some room is added. */
const withMargin = (tokens: number): number => Math.ceil(tokens * 1.05) + 500;
const highestInputPrice = ({ prices }: ModelProvider): number => Math.max(prices.input, prices.cacheWrite);

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function toRun(row: Row): Run {
  const optional = (name: string, column: string) => (row[column] === null ? {} : { [name]: String(row[column]) });
  return {
    id: String(row['id']),
    agentId: String(row['agent_id']),
    ...optional('command', 'command'),
    projectId: String(row['project_id']),
    taskId: String(row['task_id']),
    request: String(row['request']),
    status: String(row['status']) as RunStatus,
    ...optional('reason', 'reason'),
    ...(row['response'] !== null && { response: JSON.parse(String(row['response'])) as TaskResponse }),
    startedAt: String(row['started_at']),
    ...optional('endedAt', 'ended_at'),
    tokens: Number(row['tokens']),
    costUsd: Number(row['cost']) / 1e6,
  };
}
