import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { GitRunner } from './git-runner.ts';

const HOOKS = ['pre-commit', 'pre-merge-commit', 'pre-push'] as const;

/**
 * Copies the hooks into the repository. Hooks that somebody else wrote are left alone. They only prevent accidents,
 * because Git can skip them. The real protection is GitHub's.
 */
export async function installHooks(root: string, source: string): Promise<string[]> {
  const { out: settings } = await new GitRunner('').run(['config', '--show-scope', '--get-all', 'core.hooksPath'], { cwd: root });
  const other = settings.split('\n').find((line) => line.includes('\t') && !line.startsWith('command'))?.split('\t')[1];
  if (other) {
    return [`Not installed: this repository takes its hooks from "${other}" (core.hooksPath). Call the files in ${source} from there`];
  }
  const { out } = await new GitRunner('').run(['rev-parse', '--git-common-dir'], { cwd: root });
  const folder = join(resolve(root, out.trim()), 'hooks');
  mkdirSync(folder, { recursive: true });
  return HOOKS.map((name) => {
    const target = join(folder, name);
    const content = readFileSync(join(source, name), 'utf8').replaceAll('\r\n', '\n');
    if (existsSync(target) && !readFileSync(target, 'utf8').includes('installed by the engineering harness')) {
      return `${name}: skipped, because you already have your own`;
    }
    writeFileSync(target, content);
    chmodSync(target, 0o755);
    return `${name}: installed`;
  });
}
