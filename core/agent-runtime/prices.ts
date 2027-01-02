/** US dollars per million tokens, which equals millionths of a dollar per token. */
export interface Prices {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** Anthropic's list prices, checked in January 2027. Estimates only: the invoice from Anthropic is what counts. */
export const CLAUDE_PRICES = {
  'claude-opus-5-6': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-sonnet-5-6': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
} as const satisfies Record<string, Prices>;

export type ClaudeModel = keyof typeof CLAUDE_PRICES;
export const CLAUDE_MODELS = Object.keys(CLAUDE_PRICES) as [ClaudeModel, ...ClaudeModel[]];

export interface Usage {
  /** Input that was neither read from nor written to the provider's cache. */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export const costOf = (usage: Usage, prices: Prices): number =>
  Math.ceil(
    usage.input * prices.input + usage.output * prices.output + usage.cacheRead * prices.cacheRead + usage.cacheWrite * prices.cacheWrite,
  );
