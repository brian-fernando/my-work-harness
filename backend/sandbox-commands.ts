import { z } from 'zod';
import { longestRunMs } from '../core/sandbox/index.ts';
import type { Harness } from './app.ts';

const any = z.unknown();

export function implementSandboxCommands({ commands, sandbox, config }: Harness): void {
  commands.implement('/qa.run', { risk: 'write', permission: 'sandbox.execute' }, {
    input: z.strictObject({
      branch: z.string().min(1).max(300).optional(),
      script: z.string().regex(/^[A-Za-z0-9][\w:.-]{0,99}$/, 'use the name of a script in package.json').default('test'),
    }),
    output: any,
    timeoutMs: longestRunMs(config),
    run: (input, context) => sandbox.run(input, context),
  });
  commands.implement('/sandbox.setup', { risk: 'write', permission: 'sandbox.execute' }, {
    input: z.strictObject({}),
    output: any,
    timeoutMs: 960_000,
    run: (_, { signal }) => sandbox.setup(signal),
  });
  commands.implement('/sandbox.status', { risk: 'read', permission: 'events.read' }, {
    input: z.strictObject({}),
    output: any,
    timeoutMs: 60_000,
    // The output of a run can be long. It is shown when the run ends, and stays in the database.
    run: async () => {
      const { runs, ...status } = await sandbox.status();
      return { ...status, runs: runs.map(({ output: _, ...run }) => run) };
    },
  });
}
