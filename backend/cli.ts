import { userInfo } from 'node:os';
import { messageOf } from '../core/shared/errors.ts';
import { createHarness } from './app.ts';
import { dispatch, ROOT, USAGE } from './dispatch.ts';

async function main([name, ...rest]: string[]): Promise<number> {
  if (!name || name === 'help' || name === '--help') {
    console.log(USAGE);
    return name ? 0 : 1;
  }
  const harness = createHarness(ROOT);
  try {
    return await dispatch(harness, { kind: 'user', id: userInfo().username }, name, rest);
  } finally {
    harness.close();
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(`Error: ${messageOf(error)}`);
  process.exitCode = 1;
}
