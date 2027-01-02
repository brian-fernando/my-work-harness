import { HarnessError, type ErrorCode } from '../shared/errors.ts';
import type { Prices, Usage } from './prices.ts';

/** What a language model provider must offer. Nothing outside its adapter knows which provider is used. */
export interface ModelProvider {
  readonly name: string;
  readonly model: string;
  readonly prices: Prices;
  start(setup: { system: string; tools: readonly ToolSpec[] }): Conversation;
}

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}
export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}
export interface ToolOutcome {
  id: string;
  content: string;
  failed: boolean;
}

/** Keeps its own history, which only ever grows. Providers may reject a history that was edited. */
export interface Conversation {
  say(text: string): void;
  /** Answers every tool call of the last turn. The note comes from the harness. */
  answer(outcomes: readonly ToolOutcome[], note?: string): void;
  countInput(signal: AbortSignal): Promise<number>;
  next(options: { maxOutputTokens: number; signal: AbortSignal }): Promise<ModelTurn>;
}

export interface ModelTurn {
  /** done: nothing more to say. tools: answer the calls. cut-off and refused: the calls must not run. */
  stop: 'done' | 'tools' | 'cut-off' | 'refused';
  calls: readonly ToolCall[];
  usage: Usage;
  detail?: string | undefined;
}

export class ProviderError extends HarnessError {
  readonly retryable: boolean;
  /** False only when the provider certainly charged nothing. */
  readonly mayBeBilled: boolean;
  readonly retryAfterMs: number | undefined;
  constructor(message: string, options: { retryable: boolean; mayBeBilled: boolean; retryAfterMs?: number | undefined; code?: ErrorCode }) {
    super(options.code ?? 'UNAVAILABLE', message);
    this.name = 'ProviderError';
    this.retryable = options.retryable;
    this.mayBeBilled = options.mayBeBilled;
    this.retryAfterMs = options.retryAfterMs;
  }
}
