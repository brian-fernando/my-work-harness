import Anthropic from '@anthropic-ai/sdk';
import type { HarnessConfig } from '../config/index.ts';
import { redact } from '../security/redact.ts';
import { CLAUDE_PRICES } from './prices.ts';
import { type Conversation, type ModelProvider, type ModelTurn, ProviderError, type ToolOutcome, type ToolSpec } from './provider.ts';

const IDLE_MS = 600_000;

/** The Claude API. The only file that uses Anthropic's SDK. */
export class ClaudeProvider implements ModelProvider {
  readonly name = 'claude';
  readonly model: HarnessConfig['claude']['model'];
  readonly prices;
  readonly #client: Anthropic;
  readonly #effort: HarnessConfig['claude']['effort'];

  constructor({ model, effort }: HarnessConfig['claude'], apiKey: string, fetcher?: typeof fetch) {
    this.model = model;
    this.prices = CLAUDE_PRICES[model];
    this.#effort = effort;
    // Everything is set here, so that environment variables and sign-ins on this computer cannot change the key or where it is sent.
    // The SDK has no option to ignore this one, which can replace the key.
    delete process.env['ANTHROPIC_CUSTOM_HEADERS'];
    this.#client = new Anthropic({
      apiKey,
      authToken: null,
      baseURL: 'https://api.anthropic.com',
      timeout: IDLE_MS,
      // The runtime repeats failed calls itself, because each attempt must fit within the limits.
      maxRetries: 0,
      logLevel: 'off',
      ...(fetcher && { fetch: fetcher }),
    });
  }

  start({ system, tools }: { system: string; tools: readonly ToolSpec[] }): Conversation {
    const client = this.#client;
    const messages: Anthropic.MessageParam[] = [];
    const fixed = {
      model: this.model,
      system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
      tools: tools.map(({ name, description, inputSchema }) => ({
        name, description, input_schema: inputSchema as Anthropic.Tool.InputSchema,
      })),
      output_config: { effort: this.#effort },
    } satisfies Partial<Anthropic.MessageCreateParams>;

    return {
      say(text) {
        messages.push({ role: 'user', content: text });
      },
      answer(outcomes: readonly ToolOutcome[], note) {
        const results = outcomes.map(({ id, content, failed }) => ({ type: 'tool_result' as const, tool_use_id: id, content, is_error: failed }));
        messages.push({ role: 'user', content: note ? [...results, { type: 'text', text: note }] : results });
      },
      async countInput(signal) {
        try {
          return (await client.messages.countTokens({ ...fixed, messages }, { signal })).input_tokens;
        } catch (error) {
          throw translate(error, signal, false);
        }
      },
      async next({ maxOutputTokens, signal }): Promise<ModelTurn> {
        let message: Anthropic.Message;
        try {
          message = await client.messages
            .stream({ ...fixed, messages, max_tokens: maxOutputTokens, cache_control: { type: 'ephemeral' } }, { signal })
            .finalMessage();
        } catch (error) {
          throw translate(error, signal, true);
        }
        // Kept exactly as received, thinking included. The API checks that it was not changed. An empty answer does not belong in the history.
        if (message.content.length > 0) messages.push({ role: 'assistant', content: message.content });
        return {
          stop: stopOf(message),
          calls: message.content.flatMap((block) => (block.type === 'tool_use' ? [{ id: block.id, name: block.name, input: block.input }] : [])),
          usage: {
            input: message.usage.input_tokens,
            output: message.usage.output_tokens,
            cacheRead: message.usage.cache_read_input_tokens ?? 0,
            cacheWrite: message.usage.cache_creation_input_tokens ?? 0,
          },
          detail: message.stop_details?.type === 'refusal' ? (message.stop_details.category ?? undefined) : (message.stop_reason ?? undefined),
        };
      },
    };
  }
}

function stopOf({ stop_reason }: Anthropic.Message): ModelTurn['stop'] {
  if (stop_reason === 'end_turn') return 'done';
  if (stop_reason === 'tool_use') return 'tools';
  return stop_reason === 'refusal' ? 'refused' : 'cut-off';
}

function translate(error: unknown, signal: AbortSignal, generating: boolean): unknown {
  if (signal.aborted) return signal.reason;
  const message = String(redact(error instanceof Error ? error.message : String(error))).slice(0, 500);
  // Without a status, the connection broke or the answer was unreadable. Anthropic may have done the work by then.
  if (!(error instanceof Anthropic.APIError) || typeof error.status !== 'number') {
    return new ProviderError(`the answer from Claude was lost: ${message}`, { retryable: true, mayBeBilled: generating });
  }
  const { status } = error;
  if (error instanceof Anthropic.AuthenticationError) {
    return new ProviderError('Claude refused the API key. Store a valid one with: pnpm harness secret set claude.api-key', { retryable: false, mayBeBilled: false });
  }
  const seconds = Number(error.headers?.get('retry-after') ?? Number.NaN);
  return new ProviderError(`Claude answered with error ${status}: ${message}`, {
    retryable: status === 408 || status === 409 || status === 429 || status >= 500,
    // An error status means that no answer was produced. Once streaming has begun, the status is 200 and the work may count.
    mayBeBilled: generating && status < 400,
    retryAfterMs: Number.isFinite(seconds) ? seconds * 1_000 : undefined,
  });
}
