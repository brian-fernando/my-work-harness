import type { AgentRegistry } from '../agent-registry/index.ts';
import type { Actor, Permission, Risk } from '../contracts/index.ts';
import { HarnessError } from '../shared/errors.ts';

export interface Operation {
  kind: 'command' | 'tool';
  id: string;
  risk: Risk;
  permission: Permission;
}

/** These need an approval even if the operation is mislabelled as low risk. */
const ALWAYS_SENSITIVE: readonly Permission[] = ['database.migrate', 'deploy.production'];

/** Throws unless the actor may perform the operation. Every command and tool call passes through here. */
export function authorize(agents: AgentRegistry, actor: Actor, operation: Operation): void {
  if (actor.kind === 'agent') {
    const agent = agents.get(actor.id);
    if (agent.status !== 'enabled') {
      throw new HarnessError('NOT_ENABLED', `agent "${actor.id}" is not enabled (${agent.status})`);
    }
    const listed: readonly string[] = operation.kind === 'command' ? agent.definition.commands : agent.definition.tools;
    if (!listed.includes(operation.id)) {
      throw new HarnessError('PERMISSION_DENIED', `agent "${actor.id}" does not have ${operation.kind} ${operation.id}`);
    }
    if (!agent.granted.includes(operation.permission)) {
      throw new HarnessError('PERMISSION_DENIED', `agent "${actor.id}" lacks permission ${operation.permission}`);
    }
  }
  // The approval engine arrives in step 3. Until then nothing can approve a sensitive operation, so refuse it.
  if (operation.risk === 'sensitive' || ALWAYS_SENSITIVE.includes(operation.permission)) {
    throw new HarnessError('APPROVAL_REQUIRED', `${operation.id} needs an approval, and approvals are not available yet`);
  }
}
