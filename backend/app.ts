import { join } from 'node:path';
import { z } from 'zod';
import { AgentRegistry } from '../core/agent-registry/index.ts';
import { CommandRegistry } from '../core/command-registry/index.ts';
import { type HarnessConfig, loadConfig } from '../core/config/index.ts';
import { SYSTEM } from '../core/contracts/index.ts';
import { Database, migrate } from '../core/database/index.ts';
import { EventLog } from '../core/event-bus/index.ts';
import { createLogger, type Logger } from '../core/observability/logger.ts';
import { Tracer } from '../core/observability/tracer.ts';
import { SkillRegistry } from '../core/skill-registry/index.ts';
import { ToolRegistry } from '../core/tool-registry/index.ts';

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
  /** Reads all definition folders again. */
  refresh(): void;
  close(): void;
}

/** Builds the harness from the definition folders and harness.config.json under root. */
export function createHarness(root: string, options: { logger?: Logger } = {}): Harness {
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
    const agents = new AgentRegistry(join(root, 'agents'), db, events, skills);
    const services = { agents, events, tracer };
    const commands = new CommandRegistry(join(root, 'commands'), services);
    const tools = new ToolRegistry(services);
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
      refresh() {
        skills.refresh();
        agents.refresh();
        commands.refresh();
      },
      close: () => db.close(),
    };
    // Before refresh(), so that definition files are checked against what the code requires.
    implementSystemCommands(harness);
    harness.refresh();
    return harness;
  } catch (error) {
    db.close();
    throw error;
  }
}

function implementSystemCommands({ db, skills, agents, commands, tools, events }: Harness): void {
  const none = z.strictObject({});
  const rows = z.array(z.record(z.string(), z.unknown()));
  const timeoutMs = 10_000;
  const gate = { risk: 'read', permission: 'events.read' } as const;

  // Not errors, because an agent may list commands and tools that a later version adds.
  const unknownReferences = () => {
    const known = new Set([...commands.list(), ...tools.list()].map((item) => item.id));
    return agents.list().flatMap(({ definition }) =>
      [...definition.commands, ...definition.tools]
        .filter((id) => !known.has(id))
        .map((id) => `agent "${definition.id}" lists ${id}, which does not exist`),
    );
  };

  commands.implement('/system.health', gate, {
    input: none,
    output: z.strictObject({
      healthy: z.boolean(),
      database: z.string(),
      agents: z.record(z.string(), z.number()),
      skills: z.number(),
      commands: z.number(),
      problems: z.array(z.strictObject({ path: z.string(), reason: z.string() })),
      warnings: z.array(z.string()),
    }),
    timeoutMs,
    run: () => {
      const database = String(db.get('PRAGMA quick_check')?.['quick_check'] ?? 'no result');
      const problems = [...skills.problems(), ...agents.problems(), ...commands.problems()];
      const byStatus = { enabled: 0, disabled: 0, changed: 0, new: 0 };
      for (const agent of agents.list()) byStatus[agent.status] += 1;
      return {
        healthy: database === 'ok' && problems.length === 0,
        database,
        agents: byStatus,
        skills: skills.list().length,
        commands: commands.list().length,
        problems,
        warnings: unknownReferences(),
      };
    },
  });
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
    run: () => commands.list().map(({ id, title, risk, available }) => ({ id, title, risk, available })),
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
