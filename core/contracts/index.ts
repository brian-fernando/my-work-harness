import { z } from 'zod';

const text = z.string().trim().min(1);
const slug = z.string().regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/, 'use lowercase words joined by hyphens');
const uniqueList = <T extends z.ZodType>(item: T) =>
  z.array(item).refine((list) => new Set(list).size === list.length, 'contains duplicates');

export const PERMISSIONS = [
  'repo.read',
  'workspace.write',
  'git.read',
  'git.write',
  'sandbox.execute',
  'memory.read',
  'memory.write',
  'task.read',
  'task.manage',
  'events.read',
  'notify.send',
  'network.external',
  'database.migrate',
  'deploy.production',
] as const;
export const Permission = z.enum(PERMISSIONS);
export type Permission = z.infer<typeof Permission>;

/** Permissions that change a project. Operations agents (PM, Notification) can never hold them. */
export const PROJECT_WRITE_PERMISSIONS: readonly Permission[] = [
  'workspace.write',
  'git.write',
  'sandbox.execute',
  'database.migrate',
  'deploy.production',
];

/** read: no side effects. write: reversible change. sensitive: needs its own approval. */
export const Risk = z.enum(['read', 'write', 'sensitive']);
export type Risk = z.infer<typeof Risk>;

export const CommandId = z.string().regex(/^\/[a-z]+(-[a-z]+)*\.[a-z0-9]+(-[a-z0-9]+)*$/, 'use the form /group.name');
export const ToolId = z.string().regex(/^[a-z]+(\.[a-z]+(-[a-z]+)*)+$/, 'use the form group.name');

export const AgentDefinition = z
  .strictObject({
    id: slug,
    name: text,
    kind: z.enum(['orchestrator', 'specialist', 'operations']),
    role: text,
    description: text,
    responsibilities: z.array(text).min(1),
    skills: uniqueList(slug),
    commands: uniqueList(CommandId),
    tools: uniqueList(ToolId),
    permissions: uniqueList(Permission),
    contracts: z.strictObject({
      input: z.literal('task-request@1'),
      output: z.literal('task-response@1'),
    }),
    memory: z.strictObject({ scopes: uniqueList(z.enum(['global', 'project', 'agent', 'task'])) }),
    limits: z.strictObject({
      maxTokens: z.int().positive().max(5_000_000),
      maxSeconds: z.int().positive().max(86_400),
      maxRetries: z.int().min(0).max(10),
      maxCostUsd: z.number().positive().max(1_000),
    }),
    onError: z.enum(['retry-then-escalate', 'escalate']),
    evaluation: z.array(text).min(1),
  })
  .superRefine((agent, ctx) => {
    if (agent.kind !== 'operations') return;
    for (const permission of agent.permissions) {
      if (PROJECT_WRITE_PERMISSIONS.includes(permission)) {
        ctx.addIssue({ code: 'custom', path: ['permissions'], message: `operations agents cannot request ${permission}` });
      }
    }
  });
export type AgentDefinition = z.infer<typeof AgentDefinition>;

export const SkillDefinition = z.strictObject({
  id: slug,
  name: text,
  description: text,
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  tags: uniqueList(slug).default([]),
});
export type SkillDefinition = z.infer<typeof SkillDefinition>;

export const CommandDefinition = z
  .strictObject({
    id: CommandId,
    title: text,
    description: text,
    risk: Risk,
    permission: Permission,
    /** The agent that does the work, and what it is asked to do. Without them, harness code does the work. */
    agent: slug.optional(),
    instructions: text.optional(),
  })
  .refine(({ agent, instructions }) => (agent === undefined) === (instructions === undefined), 'agent and instructions belong together');
export type CommandDefinition = z.infer<typeof CommandDefinition>;

export const TaskRequest = z.strictObject({
  taskId: text,
  projectId: text,
  correlationId: z.uuid(),
  sourceAgent: slug,
  destinationAgent: slug,
  objective: text,
  context: z.string(),
  requirements: z.array(text),
  dependencies: uniqueList(text),
  acceptanceCriteria: z.array(text).min(1),
  priority: z.enum(['low', 'normal', 'high', 'urgent']),
  permissions: uniqueList(Permission),
  outputContract: z.literal('task-response@1'),
});
export type TaskRequest = z.infer<typeof TaskRequest>;

/** The part of a response that an agent writes. Facts such as changed files and test results come from the harness. */
const report = {
  status: z.enum(['completed', 'failed', 'blocked', 'needs-input']),
  summary: text,
  questions: z.array(text),
  deliverables: z.array(text),
  knownIssues: z.array(text),
  risks: z.array(text),
  recommendations: z.array(text),
  nextSteps: z.array(text),
};
const asksWhenItNeedsInput = ({ status, questions }: { status: string; questions: string[] }) => status !== 'needs-input' || questions.length > 0;
const NO_QUESTION = { path: ['questions'], message: 'needs-input requires at least one question' };
export const AgentReport = z.strictObject(report).refine(asksWhenItNeedsInput, NO_QUESTION);
export type AgentReport = z.infer<typeof AgentReport>;

const count = z.int().min(0);
export const TaskResponse = z
  .strictObject({
    ...report,
    taskId: text,
    agentId: slug,
    correlationId: z.uuid(),
    filesModified: uniqueList(text),
    tests: z.strictObject({ executed: count, passed: count, failed: count }),
  })
  .refine(asksWhenItNeedsInput, NO_QUESTION)
  .superRefine((response, ctx) => {
    const { executed, passed, failed } = response.tests;
    if (passed + failed !== executed) {
      ctx.addIssue({ code: 'custom', path: ['tests'], message: 'passed and failed must add up to executed' });
    }
    if (response.status === 'completed' && failed > 0) {
      ctx.addIssue({ code: 'custom', path: ['status'], message: 'cannot be completed while tests fail' });
    }
  });
export type TaskResponse = z.infer<typeof TaskResponse>;

export const Actor = z.strictObject({ kind: z.enum(['user', 'agent', 'system']), id: text });
export type Actor = z.infer<typeof Actor>;
export const SYSTEM: Actor = { kind: 'system', id: 'harness' };

export const NewEvent = z.strictObject({
  type: z.string().regex(/^[a-z]+(-[a-z]+)*(\.[a-z]+(-[a-z]+)*)+$/, 'use the form subject.action'),
  actor: Actor,
  projectId: text.optional(),
  taskId: text.optional(),
  correlationId: z.uuid().optional(),
  payload: z.record(z.string(), z.json()).default({}),
});
export type NewEvent = z.input<typeof NewEvent>;

export interface HarnessEvent {
  seq: number;
  id: string;
  at: string;
  type: string;
  actor: Actor;
  projectId?: string;
  taskId?: string;
  correlationId?: string;
  payload: Record<string, unknown>;
}
