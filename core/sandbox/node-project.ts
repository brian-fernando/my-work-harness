import { HarnessError, messageOf } from '../shared/errors.ts';
import type { Entry } from './tar.ts';

const LISTS = /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/;
const PNPM = 'pnpm-lock.yaml';

/**
 * The files that decide which packages are installed, and packages that the project keeps as archives. Settings such as
 * .npmrc stay out, because they can hold tokens and run code.
 */
export function manifestsOf(entries: readonly Entry[]): Entry[] {
  const files = entries.filter(({ kind }) => kind !== 'link');
  const lists = files.filter(({ path }) => LISTS.test(path)).map(({ content }) => content.toString('utf8'));
  const named = (path: string) => lists.some((text) => text.includes('file:') && text.includes(path.slice(path.lastIndexOf('/') + 1)));
  return files.filter(({ path }) =>
    LISTS.test(path) || (/(^|\/)patches\//.test(path) && path.endsWith('.patch')) || (/\.(tgz|tar\.gz|tar)$/.test(path) && named(path)));
}

/** What package.json offers to run, and the program that runs it. */
export function scriptsOf(entries: readonly Entry[]): { scripts: string[]; manager: 'pnpm' | 'npm' } {
  const { scripts } = packageJson(entries);
  // An empty script would run nothing and count as passed.
  const names = Object.entries(scripts ?? {}).flatMap(([name, script]) => (typeof script === 'string' && script.trim() ? [name] : []));
  return { scripts: names, manager: entries.some(({ path }) => path === PNPM) ? 'pnpm' : 'npm' };
}

/** The command that installs exactly what the lock file says, without running any code of the packages. */
export function installCommand(manifests: readonly Entry[]): string[] | undefined {
  const has = (path: string) => manifests.some((entry) => entry.path === path);
  if (manifests.some(({ path, content }) => path === PNPM && /^pnpmfileChecksum:/m.test(content.toString('utf8')))) {
    throw new HarnessError('INVALID_INPUT', 'projects with a .pnpmfile.cjs are not supported, because installing would run its code');
  }
  if (has(PNPM)) return ['pnpm', 'install', '--frozen-lockfile', '--ignore-scripts', '--ignore-pnpmfile'];
  if (has('package-lock.json') || has('npm-shrinkwrap.json')) return ['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'];
  const found = packageJson(manifests);
  if (['dependencies', 'devDependencies', 'optionalDependencies'].some((key) => Object.keys(found[key] ?? {}).length > 0)) {
    throw new HarnessError('INVALID_INPUT', 'package.json lists packages, but there is no pnpm-lock.yaml or package-lock.json that fixes their versions');
  }
  return undefined;
}

/**
 * Packages are installed without the project's own files. Where a package is part of the project, as in a workspace, its
 * files and commands are linked once they are there. This needs no network.
 */
export function linkCommand(entries: readonly Entry[]): string | undefined {
  const lists = manifestsOf(entries);
  const local = lists.filter(({ path }) => path.endsWith('package.json')).length > 1 || /"(file|link):/.test(packageText(lists));
  if (!local || !installCommand(lists)) return undefined;
  return lists.some(({ path }) => path === PNPM) ? 'pnpm install --offline --frozen-lockfile --ignore-scripts --ignore-pnpmfile' : 'npm rebuild --ignore-scripts';
}

const packageText = (entries: readonly Entry[]): string => entries.find(({ path }) => path === 'package.json')?.content.toString('utf8') ?? '';

function packageJson(entries: readonly Entry[]): Record<string, object | undefined> {
  const file = entries.find(({ path, kind }) => path === 'package.json' && kind !== 'link');
  if (!file) throw new HarnessError('NOT_FOUND', 'there is no package.json. The sandbox runs the scripts of Node.js projects only, for now');
  try {
    const parsed: unknown = JSON.parse(file.content.toString('utf8').replace(/^\uFEFF/, ''));
    if (parsed && typeof parsed === 'object') return parsed as Record<string, object | undefined>;
    throw new Error('it is not an object');
  } catch (error) {
    throw new HarnessError('INVALID_INPUT', `package.json cannot be read: ${messageOf(error)}`);
  }
}
