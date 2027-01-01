import { HarnessError } from '../shared/errors.ts';

export const BRANCH_TYPES = [
  'feature', 'implementation', 'bugfix', 'vulnerability', 'hotfix', 'refactor', 'test', 'docs',
] as const;
export type BranchType = (typeof BRANCH_TYPES)[number];

const WORKING_BRANCH = new RegExp(`^(${BRANCH_TYPES.join('|')})/[A-Z][A-Z0-9]*-[0-9]+(-[a-z0-9]+)+$`);
const MAX_LENGTH = 100;

/** Windows and macOS store "Main" and "main" as the same branch, so compare without case. */
export const isProtected = (branch: string, protectedBranches: readonly string[]): boolean => {
  const name = branch.replace(/^refs\/heads\//i, '').toLowerCase();
  return protectedBranches.some((item) => item.toLowerCase() === name);
};

/** Throws unless the name is an allowed working branch. Anything unusual is refused, not cleaned up. */
export function assertWorkingBranch(branch: string, protectedBranches: readonly string[]): void {
  if (isProtected(branch, protectedBranches)) {
    throw new HarnessError(
      'PERMISSION_DENIED',
      `"${branch}" is a protected branch. The harness never writes to it, even on request. ` +
        'Create a working branch with /git.branch-create and open a pull request instead',
    );
  }
  if (!WORKING_BRANCH.test(branch) || branch.length > MAX_LENGTH) {
    throw new HarnessError(
      'PERMISSION_DENIED',
      `"${branch.slice(0, 200)}" is not a working branch. Use <type>/<TICKET-1>-<short-description>, where type is ` +
        BRANCH_TYPES.join(', '),
    );
  }
}

export function branchName(type: BranchType, ticket: string, description: string): string {
  const slug = description
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 50)
    .replace(/^-+|-+$/g, '');
  if (!slug) throw new HarnessError('INVALID_INPUT', 'the description needs at least one letter or digit');
  return `${type}/${ticket.toUpperCase()}-${slug}`;
}

const HINTS: [BranchType, RegExp][] = [
  ['hotfix', /\bhot-?fix|\bproduction (is )?(down|broken|outage)/i],
  ['vulnerability', /\bvulnerabilit|\b(sql|command|code) injection|\bxss\b|\bcsrf\b|\bcve-\d|\bsecurity (hole|flaw|fix|issue)/i],
  ['bugfix', /\b(fix|bug|broken|incorrect|wrong|crash|regression)/i],
  ['docs', /\b(docs?|documentation|readme|guide)\b/i],
  ['test', /\b(add|write|automate|extend)\b.*\b(tests?|coverage)\b/i],
  ['refactor', /\brefactor|\bclean ?up\b|\bwithout changing behaviou?r/i],
  ['implementation', /\bimplement/i],
  ['feature', /\b(add|create|new|introduce|support)\b/i],
];

/**
 * Suggests a branch type. A vulnerability or hotfix outranks an ordinary fix. In any other
 * case where two types fit, or none does, the user must choose.
 */
export function classify(request: string): { type: BranchType | null; candidates: BranchType[] } {
  const found = HINTS.filter(([, pattern]) => pattern.test(request)).map(([type]) => type);
  const urgent = found.filter((type) => type === 'hotfix' || type === 'vulnerability');
  const candidates = urgent.length > 0 ? urgent : found.filter((type) => !(type === 'feature' && found.length > 1));
  return { type: candidates.length === 1 ? (candidates[0] ?? null) : null, candidates };
}
