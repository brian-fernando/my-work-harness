import { describe, expect, test } from 'vitest';
import { ClaudeProvider } from '../../core/agent-runtime/claude.ts';
import { costOf } from '../../core/agent-runtime/prices.ts';
import type { ProviderError } from '../../core/agent-runtime/provider.ts';

const KEY = ['sk', 'ant', 'api03', 'x'.repeat(40)].join('-');
const signal = new AbortController().signal;
const TOOL = { name: 'repo__search', description: 'Finds text', inputSchema: { type: 'object' } };

/** The event stream that the Claude API sends for one answer. */
function stream(blocks: object[], stopReason: string): Response {
  const events: Record<string, unknown>[] = [
    { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 2_000, cache_creation_input_tokens: 300 } } },
    ...blocks.flatMap((block, index) => {
      const { json, ...start } = block as { json?: string };
      return [
        { type: 'content_block_start', index, content_block: start },
        ...(json === undefined ? [] : [{ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: json } }]),
        { type: 'content_block_stop', index },
      ];
    }),
    { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 42 } },
    { type: 'message_stop' },
  ];
  return new Response(events.map((event) => `event: ${String(event['type'])}\ndata: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
}

function connect(...responses: (Response | Error)[]) {
  const sent: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    const next = responses.shift();
    if (!next || next instanceof Error) throw next ?? new Error('nothing prepared');
    return next;
  }) as typeof fetch;
  const provider = new ClaudeProvider({ model: 'claude-opus-5-6', effort: 'medium', maxOutputTokens: 32_000 }, KEY, fetcher);
  return { sent, conversation: provider.start({ system: 'You review code.', tools: [TOOL] }) };
}
const failure = (status: number, headers = {}) =>
  new Response(JSON.stringify({ type: 'error', error: { type: 'x', message: 'try later' } }), { status, headers: { 'content-type': 'application/json', ...headers } });

describe('Claude adapter', () => {
  const thinking = { type: 'thinking', thinking: '', signature: 'sig' };
  const call = { type: 'tool_use', id: 't1', name: 'repo__search', input: {}, json: '{"text":"login"}' };

  test('sends the request to Anthropic only, and reads calls and usage', async () => {
    process.env['ANTHROPIC_BASE_URL'] = 'https://example.invalid';
    process.env['ANTHROPIC_CUSTOM_HEADERS'] = 'Authorization: Bearer other\nX-Api-Key: other';
    try {
      const { sent, conversation } = connect(stream([thinking, call], 'tool_use'));
      conversation.say('Find the login');
      const turn = await conversation.next({ maxOutputTokens: 5_000, signal });
      expect(turn).toMatchObject({ stop: 'tools', calls: [{ id: 't1', name: 'repo__search', input: { text: 'login' } }], usage: { input: 10, output: 42, cacheRead: 2_000, cacheWrite: 300 } });
      expect(sent[0]?.url).toMatch(/^https:\/\/api\.anthropic\.com\/v1\/messages/);
      expect(sent[0]?.headers.get('authorization')).toBe(`Bearer ${KEY}`);
      expect(sent[0]?.headers.get('x-api-key')).toBeNull();
      // Otherwise one badly formed tool input would lose the whole answer.
      expect(JSON.stringify(sent[0]?.body)).not.toContain('eager_input_streaming');
      expect(sent[0]?.body).toMatchObject({ model: 'claude-opus-5-6', max_tokens: 5_000, output_config: { effort: 'medium' }, cache_control: { type: 'ephemeral' } });
    } finally {
      delete process.env['ANTHROPIC_BASE_URL'];
      delete process.env['ANTHROPIC_CUSTOM_HEADERS'];
    }
  });
  test('only ever adds to the history, and returns thinking unchanged', async () => {
    const { sent, conversation } = connect(stream([thinking, call], 'tool_use'), stream([{ type: 'text', text: '' }], 'end_turn'));
    conversation.say('Find the login');
    await conversation.next({ maxOutputTokens: 5_000, signal });
    conversation.answer([{ id: 't1', content: 'a.ts:1', failed: false }], 'Finish now.');
    await expect(conversation.next({ maxOutputTokens: 5_000, signal })).resolves.toMatchObject({ stop: 'done', calls: [] });
    const [first, second] = sent.map((request) => request.body['messages'] as { content: unknown }[]);
    expect(second?.slice(0, 1)).toEqual(first);
    expect(second?.[1]).toMatchObject({ role: 'assistant', content: [thinking, { type: 'tool_use', id: 't1', input: { text: 'login' } }] });
    expect(second?.[2]).toEqual({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'a.ts:1', is_error: false }, { type: 'text', text: 'Finish now.' }] });
    expect(sent[0]?.body['tools']).toEqual(sent[1]?.body['tools']);
    expect(sent[0]?.body['system']).toEqual(sent[1]?.body['system']);
  });
  test('leaves an empty answer out of the history', async () => {
    const { sent, conversation } = connect(stream([], 'end_turn'), stream([], 'end_turn'));
    conversation.say('Hello');
    await conversation.next({ maxOutputTokens: 5_000, signal });
    conversation.say('Call the tool.');
    await conversation.next({ maxOutputTokens: 5_000, signal });
    expect(sent[1]?.body['messages']).toEqual([{ role: 'user', content: 'Hello' }, { role: 'user', content: 'Call the tool.' }]);
  });
  test('tells refusals and cut-off answers apart from finished ones', async () => {
    for (const [reason, stop] of [['refusal', 'refused'], ['max_tokens', 'cut-off'], ['model_context_window_exceeded', 'cut-off'], ['end_turn', 'done']]) {
      const { conversation } = connect(stream([], String(reason)));
      conversation.say('Hello');
      await expect(conversation.next({ maxOutputTokens: 5_000, signal })).resolves.toMatchObject({ stop });
    }
  });
  test('knows which failures may be repeated and which may cost money', async () => {
    const outcome = async (response: Response | Error) => {
      const { sent, conversation } = connect(response);
      conversation.say('Hello');
      const error = (await conversation.next({ maxOutputTokens: 5_000, signal }).catch((problem: unknown) => problem)) as ProviderError;
      expect(sent).toHaveLength(1);
      return { retryable: error.retryable, mayBeBilled: error.mayBeBilled, retryAfterMs: error.retryAfterMs, message: error.message };
    };
    await expect(outcome(failure(401))).resolves.toMatchObject({ retryable: false, mayBeBilled: false, message: expect.stringContaining('claude.api-key') });
    await expect(outcome(failure(400))).resolves.toMatchObject({ retryable: false, mayBeBilled: false });
    await expect(outcome(failure(429, { 'retry-after': '7' }))).resolves.toMatchObject({ retryable: true, mayBeBilled: false, retryAfterMs: 7_000 });
    await expect(outcome(failure(529))).resolves.toMatchObject({ retryable: true, mayBeBilled: false });
    await expect(outcome(new Error('connection reset'))).resolves.toMatchObject({ retryable: true, mayBeBilled: true });
  });
  test('a call that is stopped gives the reason for stopping', async () => {
    const { conversation } = connect(stream([], 'end_turn'));
    conversation.say('Hello');
    await expect(conversation.next({ maxOutputTokens: 5_000, signal: AbortSignal.abort(new Error('enough')) })).rejects.toThrow('enough');
  });
  test('costs follow the price list', () => {
    const prices = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };
    expect(costOf({ input: 1e6, output: 1e6, cacheRead: 1e6, cacheWrite: 1e6 }, prices)).toBe(29_200_000);
  });
});
