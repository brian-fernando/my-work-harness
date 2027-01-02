import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Run } from '../core/agent-runtime/ledger.ts';
import type { AgentCommand, CommandGate } from '../core/command-registry/index.ts';
import { type Permission, TaskResponse } from '../core/contracts/index.ts';
import { RepositoryReader } from '../core/repository/index.ts';
import type { Handler } from '../core/security/invoke.ts';
import type { Harness } from './app.ts';

/** Until projects can be added, the harness works on the repository it is in. */
export const PROJECT = 'harness';
const WORK: CommandGate = { risk: 'write', permission: 'task.manage' };
const any = z.unknown();

/** Every tool that agents have. All of them only read. */
export function registerAgentTools(root: string, { tools, git, agents, events, ledger }: Harness): void {
  const files = new RepositoryReader(root, git);
  const prefix = z.string().max(500).default('').describe('Only paths that start with this, for example core/');
  const add = <I extends z.ZodType>(id: string, permission: Permission, description: string, input: I, run: Handler<I>['run']) =>
    tools.register({ id, description, risk: 'read', permission }, { input, output: any, timeoutMs: 60_000, run });
  const upTo = (max: number, usual: number) => z.int().min(1).max(max).default(usual);

  add('repo.list-files', 'repo.read', 'Lists the paths of the files in the project.',
    z.strictObject({ prefix, limit: upTo(2_000, 500) }), (input) => files.list(input.prefix, input.limit));
  add('repo.read-file', 'repo.read', 'Shows part of a text file in the project. Use the exact path from the list of files.',
    z.strictObject({ path: z.string().min(1).max(1_000), fromLine: z.int().min(1).default(1), lines: upTo(2_000, 400) }),
    (input) => files.read(input.path, input.fromLine, input.lines));
  add('repo.search', 'repo.read', 'Finds lines that contain a piece of plain text, ignoring case. Not a regular expression.',
    z.strictObject({ text: z.string().min(2).max(200), prefix }), (input, { signal }) => files.search(input.text, input.prefix, signal));
  add('git.history', 'git.read', 'Lists the latest commits.',
    z.strictObject({ limit: upTo(100, 20) }), (input) => git.history(undefined, input.limit));
  add('git.diff', 'git.read', 'Shows everything that a branch made by the harness changes. Files with secrets are only named, as withheld. If the result is cut off, ask for one folder or file at a time.',
    z.strictObject({ branch: z.string().min(1).max(300), prefix }), (input) => git.diffForAgents(input.branch, input.prefix));
  add('agents.list', 'task.read', 'Lists the agents of the harness, what each one does, and whether it is enabled.',
    z.strictObject({}), () =>
      agents.list().map(({ definition: { id, name, role, skills }, status }) => ({ id, name, role, skills, status })));
  add('runs.list', 'task.read', 'Lists recent agent work with its status, times, tokens, estimated cost and open questions for the user.',
    z.strictObject({ limit: upTo(100, 20) }), (input) =>
      ledger.recent(input.limit).map((run) => ({ ...summary(run), questions: run.response?.questions ?? [] })));
  add('events.latest', 'events.read', 'Shows the newest entries of the audit log.',
    z.strictObject({ limit: upTo(200, 50) }), (input) => events.latest(input.limit));
}

const AgentWorkInput = z.strictObject({
  request: z.string().trim().min(1).max(50_000),
  context: z.string().max(50_000).default(''),
  /** Work with the same task name shares the token limit of that task. */
  task: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/, 'use letters, digits and hyphens').optional(),
});
const AgentWorkOutput = TaskResponse.safeExtend({ runId: z.string() });

/** Commands that name an agent, and the two that show what agents did. */
export function implementAgentCommands({ commands, runtime, ledger, config, agents }: Harness): void {
  const work = (command: AgentCommand): Handler<typeof AgentWorkInput, typeof AgentWorkOutput> => ({
    input: AgentWorkInput,
    output: AgentWorkOutput,
    // The run has its own, shorter time limit. This one only catches a run that fails to stop.
    timeoutMs: (config.limits.maxSecondsPerTask + 30) * 1_000,
    run: ({ request, context, task }, { actor, signal, projectId, taskId, correlationId }) =>
      runtime.run(
        {
          taskId: taskId ?? task ?? `ASK-${randomUUID().slice(0, 8)}`,
          projectId: projectId ?? PROJECT,
          correlationId: correlationId ?? randomUUID(),
          sourceAgent: actor.kind === 'agent' ? actor.id : 'orchestrator',
          destinationAgent: command.agent,
          objective: request,
          context,
          requirements: [],
          dependencies: [],
          acceptanceCriteria: [command.description],
          priority: 'normal',
          permissions: [...agents.get(command.agent).granted],
          outputContract: 'task-response@1',
        },
        { instructions: command.instructions, command: command.id, signal },
      ),
  });
  commands.implementAgentWork(WORK, (command) => work(command) as unknown as Handler);

  const read = { risk: 'read', permission: 'events.read' } as const;
  commands.implement('/system.runs', read, {
    input: z.strictObject({ limit: z.coerce.number().int().min(1).max(200).default(20) }),
    output: any,
    timeoutMs: 10_000,
    run: (input) => {
      ledger.closeAbandoned();
      return ledger.recent(input.limit).map(summary);
    },
  });
  commands.implement('/system.usage', read, {
    input: z.strictObject({}),
    output: any,
    timeoutMs: 10_000,
    run: () => ledger.totals().map(({ costUsd, ...total }) => ({ ...total, estimatedCost: dollars(costUsd) })),
  });
}

const dollars = (usd: number) => `$${usd.toFixed(4)}`;
const summary = ({ id, agentId, command, taskId, status, startedAt, endedAt, tokens, costUsd, reason }: Run) => ({
  run: id, agentId, command, taskId, status, startedAt, endedAt, tokens, estimatedCost: dollars(costUsd), reason,
});
