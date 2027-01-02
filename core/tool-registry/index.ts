import { z } from 'zod';
import { Permission, Risk, ToolId } from '../contracts/index.ts';
import { type Handler, type InvocationContext, type InvocationServices, invoke, refuse } from '../security/invoke.ts';
import { HarnessError } from '../shared/errors.ts';

const ToolInfo = z.object({ id: ToolId, description: z.string().min(1), risk: Risk, permission: Permission });
export type ToolInfo = z.infer<typeof ToolInfo>;

/** Tools are registered by harness code, never by definition files. Agents can reach them only through call(). */
export class ToolRegistry {
  readonly #services: InvocationServices;
  readonly #tools = new Map<string, { info: ToolInfo; handler: Handler }>();

  constructor(services: InvocationServices) {
    this.#services = services;
  }

  register<I extends z.ZodType, O extends z.ZodType>(info: ToolInfo, handler: Handler<I, O>): void {
    const parsed = ToolInfo.parse(info);
    if (this.#tools.has(parsed.id)) throw new HarnessError('CONFLICT', `tool ${parsed.id} is already registered`);
    this.#tools.set(parsed.id, { info: parsed, handler: handler as unknown as Handler });
  }

  list(): ToolInfo[] {
    return [...this.#tools.values()].map((tool) => tool.info);
  }

  /** What a tool expects, as JSON Schema, for the model that may use it. */
  inputSchema(id: string): Record<string, unknown> {
    const tool = this.#tools.get(id);
    if (!tool) throw new HarnessError('NOT_FOUND', `tool ${id} does not exist`);
    return z.toJSONSchema(tool.handler.input, { io: 'input' });
  }

  async call(id: string, input: unknown, context: InvocationContext): Promise<unknown> {
    const tool = this.#tools.get(id);
    if (!tool) {
      const error = new HarnessError('NOT_FOUND', `tool ${id} does not exist`);
      throw refuse(this.#services.events, { kind: 'tool', id }, context, error);
    }
    return invoke(this.#services, { kind: 'tool', ...tool.info }, tool.handler, input, context);
  }
}
