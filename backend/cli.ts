import { resolve } from 'node:path';
import { userInfo } from 'node:os';
import type { Actor } from '../core/contracts/index.ts';
import { messageOf } from '../core/shared/errors.ts';
import { createHarness, type Harness } from './app.ts';

const USAGE = `Usage:
  pnpm harness system.health             Run a command
  pnpm harness system.events limit=5     Run a command with input
  pnpm harness approve <agent-id> <fingerprint>
  pnpm harness disable <agent-id>

The leading slash of a command is optional, because Git Bash rewrites it.
List every command with: pnpm harness system.commands
List agents and their fingerprints with: pnpm harness system.agents`;

async function main(args: string[]): Promise<number> {
  const [name, ...rest] = args;
  if (!name || name === 'help' || name === '--help') {
    console.log(USAGE);
    return name ? 0 : 1;
  }
  const actor: Actor = { kind: 'user', id: userInfo().username };
  const harness = createHarness(resolve(import.meta.dirname, '..'));
  try {
    return await dispatch(harness, actor, name, rest);
  } finally {
    harness.close();
  }
}

async function dispatch(harness: Harness, actor: Actor, name: string, rest: string[]): Promise<number> {
  if (name.includes('.')) {
    const id = name.startsWith('/') ? name : `/${name}`;
    print(await harness.commands.execute(id, parseInput(rest), { actor }));
    return 0;
  }
  const [id, fingerprint] = rest;
  if (name === 'approve' && id && fingerprint) {
    const agent = harness.agents.approve(id, fingerprint, actor);
    console.log(`${id} is enabled with: ${agent.granted.join(', ') || 'no permissions'}`);
    return 0;
  }
  if (name === 'disable' && id) {
    console.log(`${id} is ${harness.agents.disable(id, actor)?.status ?? 'disabled'}`);
    return 0;
  }
  console.error(USAGE);
  return 1;
}

function parseInput(pairs: string[]): Record<string, string> {
  return Object.fromEntries(
    pairs.map((pair) => {
      const at = pair.indexOf('=');
      if (at < 1) throw new Error(`"${pair}" must have the form name=value`);
      return [pair.slice(0, at), pair.slice(at + 1)];
    }),
  );
}

function print(result: unknown): void {
  if (Array.isArray(result)) {
    if (result.length === 0) console.log('None');
    else console.table(result);
  } else console.log(JSON.stringify(result, null, 2));
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(`Error: ${messageOf(error)}`);
  process.exitCode = 1;
}
