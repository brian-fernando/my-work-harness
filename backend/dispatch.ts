import { join, resolve } from 'node:path';
import type { Actor } from '../core/contracts/index.ts';
import { installHooks } from '../core/git-governance/hooks.ts';
import { visible } from '../core/shared/visible.ts';
import type { Harness } from './app.ts';
import { askHidden } from './prompt.ts';
import { buildServer } from './server.ts';

export const ROOT = resolve(import.meta.dirname, '..');
export const USAGE = `Usage:
  pnpm dashboard                           Build and start the dashboard
  pnpm harness <group.name> [name=value]   Run a command, for example: system.events limit=5
  pnpm harness orchestrator.analyze request="..."   Ask an agent. Your Claude API key pays for it
  pnpm harness sandbox.setup               Prepare Docker for running code. See docs/SANDBOX.md
  pnpm harness qa.run [script=test]        Run a script of package.json in the sandbox
  pnpm harness owner set-password          Set or change the password that approves things
  pnpm harness approvals                   List what is waiting for a decision
  pnpm harness approvals approve|reject <id>
  pnpm harness agents approve <agent-id> <fingerprint>
  pnpm harness agents disable <agent-id>
  pnpm harness secret list
  pnpm harness secret set|remove <name>    Secrets are typed in, never passed as arguments
  pnpm harness hooks install               Block accidental commits and pushes to protected branches
  pnpm harness serve                       Start the dashboard without building it

After an approval, run the same command again with --approval=<id>.
The leading slash of a command is optional, because Git Bash rewrites it.
List every command with: pnpm harness system.commands`;

/** Runs one command line. `ask` reads a hidden value. Anything that approves needs the owner's password. */
export async function dispatch(harness: Harness, actor: Actor, name: string, rest: string[], ask = askHidden): Promise<number> {
  const { owner, approvals, agents, secrets } = harness;
  const confirm = async () => owner.verify(await ask('Dashboard password: '));

  if (name.includes('.')) {
    const approval = rest.find((item) => item.startsWith('--approval='))?.slice('--approval='.length);
    const input = parseInput(rest.filter((item) => !item.startsWith('--approval=')));
    const id = name.startsWith('/') ? name : `/${name}`;
    const result = await harness.commands.execute(id, input, { actor, ...(approval && { approvalId: approval }) });
    print(result);
    // So that a command after && does not run when the tests failed.
    return id === '/qa.run' && (result as { status?: string }).status !== 'passed' ? 1 : 0;
  }

  const [action, target, extra] = rest;
  switch (`${name} ${action ?? ''}`.trim()) {
    case 'serve':
      return serve(harness);
    case 'owner set-password': {
      const current = owner.exists() ? await ask('Current password: ') : undefined;
      const password = await ask('New password (12 characters or more): ');
      if ((await ask('New password again: ')) !== password) throw new Error('the passwords are different');
      await owner.setPassword(password, current);
      console.log('The password is set. Start the dashboard with: pnpm dashboard');
      return 0;
    }
    case 'approvals':
      print(approvals.pending().map((item) => ({ id: item.id, operation: item.operation, input: JSON.stringify(item.input) })));
      return 0;
    case 'approvals approve':
    case 'approvals reject': {
      if (!target) break;
      print(approvals.get(target));
      await confirm();
      const decided = approvals.decide(target, action === 'approve' ? 'approve' : 'reject', actor);
      console.log(`${decided.operation} is ${decided.status}`);
      return 0;
    }
    case 'agents approve': {
      if (!target || !extra) break;
      await confirm();
      console.log(`${target} is enabled with: ${agents.approve(target, extra, actor).granted.join(', ') || 'no permissions'}`);
      return 0;
    }
    case 'agents disable':
      if (!target) break;
      console.log(`${target} is ${agents.disable(target, actor)?.status ?? 'disabled'}`);
      return 0;
    case 'secret list':
      print(secrets.list().map(({ name: id, purpose, storedAt }) => ({ name: id, purpose, stored: storedAt ?? 'no' })));
      return 0;
    case 'secret set':
      if (!target) break;
      secrets.set(target, await ask(`Value of ${target}: `), actor);
      console.log(`${target} is stored, encrypted`);
      return 0;
    case 'secret remove':
      if (!target) break;
      secrets.remove(target, actor);
      console.log(`${target} is removed`);
      return 0;
    case 'hooks install':
      for (const line of await installHooks(ROOT, join(ROOT, 'scripts', 'git-hooks'))) console.log(line);
      return 0;
  }
  console.error(USAGE);
  return 1;
}

async function serve(harness: Harness): Promise<number> {
  if (!harness.owner.exists()) throw new Error('set a password first. Run: pnpm harness owner set-password');
  const { port } = harness.config.dashboard;
  const server = buildServer(harness, { port });
  await server.listen({ host: '127.0.0.1', port });
  console.log(`Dashboard: http://127.0.0.1:${port}\nStop it with Ctrl+C`);
  await new Promise<void>((stop) => {
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  await server.close();
  await harness.runtime.stop();
  await harness.commands.settled();
  return 0;
}

function parseInput(pairs: string[]): Record<string, unknown> {
  return Object.fromEntries(
    pairs.map((pair) => {
      const at = pair.indexOf('=');
      if (at < 1) throw new Error(`"${pair}" must have the form name=value`);
      const name = pair.slice(0, at);
      const value = pair.slice(at + 1);
      return [name, name === 'paths' ? value.split(',') : value];
    }),
  );
}

function print(result: unknown): void {
  if (Array.isArray(result)) {
    if (result.length === 0) console.log('None');
    else {
      const flat = (item: object) => Object.entries(item).map(([key, value]) => [key, Array.isArray(value) ? value.join(', ') : value]);
      console.table(result.map((item) => (item && typeof item === 'object' ? Object.fromEntries(flat(item)) : item)));
    }
  } else console.log(visible(JSON.stringify(result, null, 2)));
}
