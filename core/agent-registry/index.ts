import { join } from 'node:path';
import { z } from 'zod';
import { type Actor, AgentDefinition, type Permission } from '../contracts/index.ts';
import type { Database } from '../database/index.ts';
import type { EventLog } from '../event-bus/index.ts';
import { checksum, type DiscoveryProblem, listFolders, readDefinitionFile } from '../shared/definition-files.ts';
import { HarnessError, messageOf } from '../shared/errors.ts';
import type { SkillRegistry } from '../skill-registry/index.ts';

const DOCUMENTS = ['AGENT.md', 'SKILLS.md', 'COMMANDS.md'] as const;

/** new: never approved. changed: differs from what was approved. Only enabled agents can act. */
export type AgentStatus = 'new' | 'changed' | 'disabled' | 'enabled';

export interface Agent {
  definition: AgentDefinition;
  systemPrompt: string;
  /** Covers the agent's files, the skills it uses and the instructions its commands give. */
  fingerprint: string;
  status: AgentStatus;
  /** Permissions in force now. Empty unless the agent is enabled. */
  granted: readonly Permission[];
  /** Everything that an approval covers, for the person who reviews it. */
  files: Readonly<Record<string, string>>;
  /** Names of the files that differ from what was approved. */
  changes: readonly string[];
}

type Discovered = Pick<Agent, 'definition' | 'systemPrompt' | 'fingerprint' | 'files'>;

/** Loads agents/<agent-id>/. Discovery is automatic, but acting needs a user's approval. */
export class AgentRegistry {
  readonly #root: string;
  readonly #db: Database;
  readonly #events: EventLog;
  readonly #skills: SkillRegistry;
  readonly #commandInstructions: (agentId: string) => Record<string, string>;
  #agents = new Map<string, Discovered>();
  #problems: DiscoveryProblem[] = [];

  constructor(
    root: string, db: Database, events: EventLog, skills: SkillRegistry,
    commandInstructions: (agentId: string) => Record<string, string> = () => ({}),
  ) {
    this.#commandInstructions = commandInstructions;
    this.#root = root;
    this.#db = db;
    this.#events = events;
    this.#skills = skills;
  }

  /** Call after refreshing the skills and commands. */
  refresh(): void {
    const agents = new Map<string, Discovered>();
    const problems: DiscoveryProblem[] = [];
    for (const folder of listFolders(this.#root)) {
      const path = join(this.#root, folder);
      try {
        const json = readDefinitionFile(join(path, 'agent.json'));
        const documents = DOCUMENTS.map((name) => {
          try {
            return readDefinitionFile(join(path, name));
          } catch (error) {
            throw new Error(`${name}: ${messageOf(error)}`);
          }
        });
        const parsed = AgentDefinition.safeParse(JSON.parse(json));
        if (!parsed.success) throw new Error(z.prettifyError(parsed.error));
        const definition = parsed.data;
        if (definition.id !== folder) throw new Error(`id "${definition.id}" must match its folder name`);
        const skillChecksums = definition.skills.map((id) => {
          const skill = this.#skills.find(id);
          if (!skill) throw new Error(`skill "${id}" does not exist or is invalid`);
          return `${id}=${skill.checksum}`;
        });
        const skillFiles = definition.skills.map((id) => {
          const skill = this.#skills.get(id);
          return [`skill ${id}`, `${skill.name} ${skill.version}: ${skill.description}\n\n${skill.instructions}`];
        });
        const instructions = this.#commandInstructions(definition.id);
        agents.set(definition.id, {
          files: {
            'agent.json': json,
            ...Object.fromEntries(DOCUMENTS.map((name, index) => [name, documents[index] ?? ''])),
            ...Object.fromEntries(skillFiles),
            ...instructions,
          },
          definition,
          systemPrompt: documents[0] ?? '',
          fingerprint: checksum([json, ...documents, ...skillChecksums, ...Object.entries(instructions).flat()]),
        });
      } catch (error) {
        problems.push({ path, reason: messageOf(error) });
      }
    }
    this.#agents = agents;
    this.#problems = problems;
  }

  list(): Agent[] {
    return [...this.#agents.values()].map((agent) => this.#withStatus(agent));
  }

  get(id: string): Agent {
    const agent = this.#agents.get(id);
    if (!agent) throw new HarnessError('NOT_FOUND', `agent "${id}" does not exist`);
    return this.#withStatus(agent);
  }

  problems(): readonly DiscoveryProblem[] {
    return this.#problems;
  }

  /** The fingerprint must be the one the user was shown, so a last-second change is not approved by accident. */
  approve(id: string, fingerprint: string, actor: Actor): Agent {
    requireUser(actor);
    const { definition, fingerprint: current, files } = this.get(id);
    if (current !== fingerprint) {
      throw new HarnessError('CONFLICT', `agent "${id}" changed since it was reviewed. Review it again`);
    }
    this.#db.transaction(() => {
      this.#db.run(
        `INSERT INTO agent_approvals VALUES (:id, :fingerprint, :permissions, 1, :by, :at, :files)
         ON CONFLICT (agent_id) DO UPDATE SET fingerprint = excluded.fingerprint, permissions = excluded.permissions,
           files = excluded.files, enabled = 1, approved_by = excluded.approved_by, approved_at = excluded.approved_at`,
        {
          id,
          fingerprint,
          permissions: JSON.stringify(definition.permissions),
          by: actor.id,
          at: new Date().toISOString(),
          files: JSON.stringify(checksums(files)),
        },
      );
      this.#events.append({
        type: 'agent.approved',
        actor,
        payload: { agentId: id, fingerprint, permissions: definition.permissions },
      });
    });
    return this.get(id);
  }

  /** Also works while the agent's files are missing or invalid. Returns undefined in that case. */
  disable(id: string, actor: Actor): Agent | undefined {
    requireUser(actor);
    this.#db.transaction(() => {
      const { changes } = this.#db.run('UPDATE agent_approvals SET enabled = 0 WHERE agent_id = :id AND enabled = 1', { id });
      if (changes > 0) this.#events.append({ type: 'agent.disabled', actor, payload: { agentId: id } });
      else if (!this.#db.get('SELECT 1 FROM agent_approvals WHERE agent_id = :id', { id })) this.get(id);
    });
    return this.#agents.has(id) ? this.get(id) : undefined;
  }

  #withStatus(agent: Discovered): Agent {
    const approval = this.#db.get('SELECT * FROM agent_approvals WHERE agent_id = :id', { id: agent.definition.id });
    const status: AgentStatus = !approval
      ? 'new'
      : approval['enabled'] !== 1
        ? 'disabled'
        : approval['fingerprint'] !== agent.fingerprint
          ? 'changed'
          : 'enabled';
    const granted = status === 'enabled' ? (JSON.parse(String(approval?.['permissions'])) as Permission[]) : [];
    const approved = JSON.parse(String(approval?.['files'] ?? '{}')) as Record<string, string>;
    const current = checksums(agent.files);
    const names = [...new Set([...Object.keys(current), ...Object.keys(approved)])];
    const changes = approval ? names.filter((name) => current[name] !== approved[name]) : [];
    return { ...agent, status, granted, changes };
  }
}

const checksums = (files: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(Object.entries(files).map(([name, content]) => [name, checksum([content])]));

function requireUser(actor: Actor): void {
  if (actor.kind !== 'user') throw new HarnessError('PERMISSION_DENIED', 'only a user can approve or disable agents');
}
