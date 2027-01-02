import { join } from 'node:path';
import { z } from 'zod';
import { AgentRegistry } from '../core/agent-registry/index.ts';
import { ClaudeProvider } from '../core/agent-runtime/claude.ts';
import { AgentRuntime } from '../core/agent-runtime/index.ts';
import { UsageLedger } from '../core/agent-runtime/ledger.ts';
import type { ModelProvider } from '../core/agent-runtime/provider.ts';
import { ApprovalEngine } from '../core/approval-engine/index.ts';
import { CommandRegistry } from '../core/command-registry/index.ts';
import { type HarnessConfig, loadConfig } from '../core/config/index.ts';
import { SYSTEM } from '../core/contracts/index.ts';
import { Database, migrate } from '../core/database/index.ts';
import { EventLog } from '../core/event-bus/index.ts';
import { GitHubClient } from '../core/git-governance/github.ts';
import { GitRunner } from '../core/git-governance/git-runner.ts';
import { GitService } from '../core/git-governance/git-service.ts';
import { createLogger, type Logger } from '../core/observability/logger.ts';
import { Tracer } from '../core/observability/tracer.ts';
import { createDocker, type Docker } from '../core/sandbox/docker.ts';
import { Sandbox } from '../core/sandbox/index.ts';
import { OwnerAccount } from '../core/security/owner.ts';
import { SecretStore } from '../core/security/secrets.ts';
import { SkillRegistry } from '../core/skill-registry/index.ts';
import { ToolRegistry } from '../core/tool-registry/index.ts';
import { HarnessError } from '../core/shared/errors.ts';
import { implementAgentCommands, registerAgentTools } from './agent-work.ts';
import { implementGitCommands } from './git-commands.ts';
import { implementSandboxCommands } from './sandbox-commands.ts';

const MIGRATIONS = join(import.meta.dirname, '..', 'database', 'migrations');

export interface Harness {
  config: HarnessConfig;
  logger: Logger;
  db: Database;
  events: EventLog;
  tracer: Tracer;
  skills: SkillRegistry;
  agents: AgentRegistry;
  commands: CommandRegistry;
  tools: ToolRegistry;
  approvals: ApprovalEngine;
  secrets: SecretStore;
  owner: OwnerAccount;
  git: GitService;
  github: GitHubClient;
  ledger: UsageLedger;
  runtime: AgentRuntime;
  sandbox: Sandbox;
  health(): Health;
  /** Reads all definition folders again. */
  refresh(): void;
  close(): void;
}

const Health = z.strictObject({
  healthy: z.boolean(),
  database: z.string(),
  agents: z.record(z.string(), z.number()),
  skills: z.number(),
  commands: z.number(),
  problems: z.array(z.strictObject({ path: z.string(), reason: z.string() })),
  warnings: z.array(z.string()),
});
export type Health = z.infer<typeof Health>;

export interface HarnessOptions {
  logger?: Logger;
  /** Replaces the key in the user's profile. For tests. */
  masterKey?: () => Buffer;
  /** Replaces the network. For tests. */
  fetch?: typeof fetch;
  /** Replaces Claude. For tests. */
  provider?: ModelProvider;
  /** Replaces Docker. For tests. */
  docker?: Docker;
}

/** Builds the harness from the definition folders and harness.config.json under root. */
export function createHarness(root: string, options: HarnessOptions = {}): Harness {
  const config = loadConfig(root);
  const logger = options.logger ?? createLogger(config.logLevel);
  const db = new Database(join(config.dataDir, 'harness.db'));
  try {
    const applied = migrate(db, MIGRATIONS);
    const events = new EventLog(db, logger);
    if (applied.length > 0) events.append({ type: 'database.migrated', actor: SYSTEM, payload: { applied } });
    const tracer = new Tracer(db, logger);
    tracer.prune(config.storage.traceRetentionDays);

    const skills = new SkillRegistry(join(root, 'skills'));
    const agents = new AgentRegistry(join(root, 'agents'), db, events, skills, (id) => commands.instructionsFor(id));
    const approvals = new ApprovalEngine(db, events);
    const secrets = new SecretStore(db, events, options.masterKey);
    const token = async () => secrets.use('github.token');
    const services = { agents, approvals, events, tracer };
    const commands = new CommandRegistry(join(root, 'commands'), services);
    const tools = new ToolRegistry(services);
    const ledger = new UsageLedger(db, events);
    ledger.closeAbandoned();
    const provider = () => {
      if (options.provider) return options.provider;
      const key = secrets.use('claude.api-key');
      if (!key) throw new HarnessError('UNAVAILABLE', 'agents need a Claude API key. Store it with: pnpm harness secret set claude.api-key');
      return new ClaudeProvider(config.claude, key, options.fetch);
    };
    const git = new GitService(root, config, db, events, new GitRunner(join(config.dataDir, 'no-hooks')), token);
    const docker = options.docker ?? createDocker(join(config.dataDir, 'docker'));
    const harness: Harness = {
      config,
      logger,
      db,
      events,
      tracer,
      skills,
      agents,
      commands,
      tools,
      approvals,
      secrets,
      owner: new OwnerAccount(db, events),
      git,
      github: new GitHubClient(token, options.fetch),
      ledger,
      runtime: new AgentRuntime({ agents, skills, tools, events, tracer, config, ledger, provider }),
      sandbox: new Sandbox({ docker, db, events, git, config }),
      health: () => checkHealth(harness),
      refresh() {
        skills.refresh();
        commands.refresh();
        agents.refresh();
      },
      close: () => db.close(),
    };
    // Before refresh(), so that definition files are checked against what the code requires.
    implementSystemCommands(harness);
    implementGitCommands(harness);
    implementSandboxCommands(harness);
    registerAgentTools(root, harness);
    implementAgentCommands(harness);
    harness.refresh();
    return harness;
  } catch (error) {
    db.close();
    throw error;
  }
}

function checkHealth({ db, skills, agents, commands, tools }: Harness): Health {
  const database = String(db.get('PRAGMA quick_check')?.['quick_check'] ?? 'no result');
  const problems = [...skills.problems(), ...agents.problems(), ...commands.problems()];
  const byStatus = { enabled: 0, disabled: 0, changed: 0, new: 0 };
  for (const agent of agents.list()) byStatus[agent.status] += 1;
  // Warnings, not problems, because an agent may list commands and tools that a later version adds.
  const known = new Set([...commands.list(), ...tools.list()].map((item) => item.id));
  const warnings = agents.list().flatMap(({ definition }) =>
    [...definition.commands, ...definition.tools]
      .filter((id) => !known.has(id))
      .map((id) => `agent "${definition.id}" lists ${id}, which does not exist`),
  );
  const owners = new Map(agents.list().map(({ definition }) => [definition.id, definition.commands]));
  for (const { id, agent } of commands.list()) {
    if (!agent || owners.get(agent)?.includes(id)) continue;
    warnings.push(owners.has(agent) ? `command ${id} is missing from the list of agent "${agent}"` : `command ${id} names agent "${agent}", which does not exist or did not load`);
  }
  return {
    healthy: database === 'ok' && problems.length === 0,
    database,
    agents: byStatus,
    skills: skills.list().length,
    commands: commands.list().length,
    problems,
    warnings,
  };
}

function implementSystemCommands({ skills, agents, commands, events, health }: Harness): void {
  const none = z.strictObject({});
  const rows = z.array(z.record(z.string(), z.unknown()));
  const timeoutMs = 10_000;
  const gate = { risk: 'read', permission: 'events.read' } as const;

  commands.implement('/system.health', gate, { input: none, output: Health, timeoutMs, run: health });
  commands.implement('/system.agents', gate, {
    input: none,
    output: rows,
    timeoutMs,
    run: () =>
      agents.list().map(({ definition, status, fingerprint }) => ({
        id: definition.id,
        kind: definition.kind,
        status,
        permissions: definition.permissions.join(', '),
        fingerprint,
      })),
  });
  commands.implement('/system.commands', gate, {
    input: none,
    output: rows,
    timeoutMs,
    run: () => commands.list().map(({ id, title, agent, risk, available }) => ({ id, title, agent: agent ?? '', risk, available })),
  });
  commands.implement('/system.skills', gate, {
    input: none,
    output: rows,
    timeoutMs,
    run: () => skills.list().map(({ id, category, version, description }) => ({ id, category, version, description })),
  });
  commands.implement('/system.events', gate, {
    input: z.strictObject({ limit: z.coerce.number().int().min(1).max(1_000).default(20) }),
    output: rows,
    timeoutMs,
    run: ({ limit }) =>
      events.latest(limit).map(({ seq, at, type, actor, payload }) => ({
        seq,
        at,
        type,
        actor: `${actor.kind}:${actor.id}`,
        payload: JSON.stringify(payload),
      })),
  });
}
