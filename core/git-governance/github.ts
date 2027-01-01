import { z } from 'zod';
import { HarnessError, messageOf } from '../shared/errors.ts';

const API = 'https://api.github.com';
const REQUIRED_RULES = ['deletion', 'non_fast_forward', 'pull_request'] as const;

const Rules = z.array(
  z.looseObject({
    type: z.string(),
    ruleset_id: z.number().optional(),
    parameters: z.looseObject({ required_status_checks: z.array(z.looseObject({ context: z.string() })).optional() }).optional(),
  }),
);
const Ruleset = z.looseObject({ current_user_can_bypass: z.string().optional() });
const PullRequest = z.looseObject({ number: z.number(), html_url: z.string() });

export interface BranchProtection {
  branch: string;
  protected: boolean;
  /** What GitHub does not enforce yet. */
  missing: string[];
}

/** Talks to GitHub. It has no function to merge a pull request or to change protection rules. */
export class GitHubClient {
  readonly #token: () => Promise<string | undefined>;
  readonly #fetch: typeof fetch;

  constructor(token: () => Promise<string | undefined>, fetcher: typeof fetch = fetch) {
    this.#token = token;
    this.#fetch = fetcher;
  }

  /** Asks GitHub which rules are active. Works without a token for a public repository. */
  async protection(repository: string, branches: readonly string[], checks: readonly string[]): Promise<BranchProtection[]> {
    const bypass = new Map<number, boolean>();
    const signedIn = (await this.#token()) !== undefined;
    return Promise.all(
      branches.map(async (branch) => {
        const rules = await this.#call('GET', `/repos/${repository}/rules/branches/${encodeURIComponent(branch)}?per_page=100`, Rules);
        const missing: string[] = REQUIRED_RULES.filter((type) => !rules.some((rule) => rule.type === type));
        const required = rules.flatMap((rule) => rule.parameters?.required_status_checks ?? []).map((check) => check.context);
        missing.push(...checks.filter((check) => !required.includes(check)).map((check) => `required check "${check}"`));
        // GitHub tells who can bypass a ruleset only to people who can edit it.
        if (signedIn) {
          for (const id of new Set(rules.flatMap((rule) => rule.ruleset_id ?? []))) {
            if (!bypass.has(id)) {
              const ruleset = await this.#call('GET', `/repos/${repository}/rulesets/${id}`, Ruleset);
              bypass.set(id, !['never', undefined].includes(ruleset.current_user_can_bypass));
            }
            if (bypass.get(id)) missing.push('no bypass for your own account');
          }
        }
        return { branch, protected: missing.length === 0, missing: [...new Set(missing)] };
      }),
    );
  }

  async openPullRequest(repository: string, input: { head: string; base: string; title: string; body: string }): Promise<{ number: number; url: string }> {
    if (!(await this.#token())) {
      throw new HarnessError('UNAVAILABLE', 'no GitHub token is stored. Add one with: pnpm harness secret set github.token');
    }
    const { number, html_url: url } = await this.#call('POST', `/repos/${repository}/pulls`, PullRequest, input);
    return { number, url };
  }

  async #call<T extends z.ZodType>(method: 'GET' | 'POST', path: string, schema: T, body?: unknown): Promise<z.output<T>> {
    const token = await this.#token();
    let response: Response;
    let data: unknown;
    try {
      response = await this.#fetch(`${API}${path}`, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
        headers: {
          accept: 'application/vnd.github+json',
          'user-agent': 'engineering-harness',
          'x-github-api-version': '2026-03-10',
          ...(token && { authorization: `Bearer ${token}` }),
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      data = await response.json();
    } catch (error) {
      throw new HarnessError('UNAVAILABLE', `GitHub could not be reached: ${messageOf(error)}`);
    }
    if (!response.ok) {
      const { message, errors } = z
        .looseObject({ message: z.string().default('no reason given'), errors: z.array(z.looseObject({ message: z.string().optional() })).optional() })
        .catch({ message: 'no reason given' })
        .parse(data);
      const details = errors?.flatMap((item) => item.message ?? []).join('; ');
      throw new HarnessError('UNAVAILABLE', `GitHub answered ${response.status}: ${message}${details ? ` (${details})` : ''}`);
    }
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw new HarnessError('INVALID_OUTPUT', `GitHub sent an unexpected answer: ${z.prettifyError(parsed.error)}`);
    return parsed.data;
  }
}

/** "owner/name" of a github.com address, or undefined for any other host. */
export function repositoryOf(url: string): string | undefined {
  const match =
    /^https:\/\/(?:[^@/]+@)?github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url) ??
    /^(?:ssh:\/\/)?git@github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url);
  return match?.[1];
}
