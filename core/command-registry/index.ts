import { basename, join } from 'node:path';
import { z } from 'zod';
import { CommandDefinition } from '../contracts/index.ts';
import { type Handler, type InvocationContext, type InvocationServices, invoke, refuse } from '../security/invoke.ts';
import { type DiscoveryProblem, listFolders, listJsonFiles, readDefinitionFile } from '../shared/definition-files.ts';
import { HarnessError, messageOf } from '../shared/errors.ts';

export interface CommandInfo extends CommandDefinition {
  /** False while no code implements the command. It is listed but cannot run. */
  available: boolean;
}

/** What a command needs. Declared in code, so that editing a definition file cannot weaken it. */
export type CommandGate = Pick<CommandDefinition, 'risk' | 'permission'>;

/** Commands are described in commands/<group>/<name>.json and implemented by registered handlers. */
export class CommandRegistry {
  readonly #root: string;
  readonly #services: InvocationServices;
  readonly #handlers = new Map<string, { gate: CommandGate; handler: Handler }>();
  #commands = new Map<string, CommandDefinition>();
  #problems: DiscoveryProblem[] = [];

  constructor(root: string, services: InvocationServices) {
    this.#root = root;
    this.#services = services;
  }

  refresh(): void {
    const commands = new Map<string, CommandDefinition>();
    const problems: DiscoveryProblem[] = [];
    for (const group of listFolders(this.#root)) {
      const folder = join(this.#root, group);
      let paths: string[] = [];
      try {
        paths = listJsonFiles(folder);
      } catch (error) {
        problems.push({ path: folder, reason: messageOf(error) });
      }
      for (const path of paths) {
        try {
          const parsed = CommandDefinition.safeParse(JSON.parse(readDefinitionFile(path)));
          if (!parsed.success) throw new Error(z.prettifyError(parsed.error));
          const expected = `/${group}.${basename(path, '.json')}`;
          if (parsed.data.id !== expected) throw new Error(`id "${parsed.data.id}" must be "${expected}"`);
          const gate = this.#handlers.get(expected)?.gate;
          if (gate && (gate.risk !== parsed.data.risk || gate.permission !== parsed.data.permission)) {
            throw new Error(`must have risk "${gate.risk}" and permission "${gate.permission}", as set in code`);
          }
          commands.set(expected, parsed.data);
        } catch (error) {
          problems.push({ path, reason: messageOf(error) });
        }
      }
    }
    this.#commands = commands;
    this.#problems = problems;
  }

  implement<I extends z.ZodType, O extends z.ZodType>(id: string, gate: CommandGate, handler: Handler<I, O>): void {
    if (this.#handlers.has(id)) throw new HarnessError('CONFLICT', `command ${id} already has a handler`);
    this.#handlers.set(id, { gate, handler: handler as unknown as Handler });
  }

  list(): CommandInfo[] {
    return [...this.#commands.values()].map((command) => ({ ...command, available: this.#handlers.has(command.id) }));
  }

  problems(): readonly DiscoveryProblem[] {
    return this.#problems;
  }

  async execute(id: string, input: unknown, context: InvocationContext): Promise<unknown> {
    const command = this.#commands.get(id);
    const implementation = this.#handlers.get(id);
    if (!command || !implementation) {
      const error = command
        ? new HarnessError('UNAVAILABLE', `command ${id} is not implemented yet`)
        : new HarnessError('NOT_FOUND', `command ${id} does not exist`);
      throw refuse(this.#services.events, { kind: 'command', id }, context, error);
    }
    const { gate, handler } = implementation;
    return invoke(this.#services, { kind: 'command', id, ...gate }, handler, input, context);
  }
}
