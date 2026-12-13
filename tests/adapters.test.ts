import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { OpenAiAdapter } from '../src/harness/adapters/openai';
import { AnthropicAdapter } from '../src/harness/adapters/anthropic';
import type { Msg, ToolDef } from '../src/harness/adapters/types';

interface Seen { url: string; headers: http.IncomingHttpHeaders; body: any }
type Reply = { status: number; json: unknown };

const servers: http.Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); });

async function mock(replies: Reply[]): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.push({ url: req.url ?? '', headers: req.headers, body: raw ? JSON.parse(raw) : null });
      const r = replies[Math.min(seen.length - 1, replies.length - 1)];
      res.writeHead(r.status, { 'content-type': 'application/json', 'retry-after-ms': '1' });
      res.end(JSON.stringify(r.json));
    });
  });
  servers.push(server);
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

const TOOLS: ToolDef[] = [{ name: 'queue_build', description: 'Queue a bot.', schema: { type: 'object', properties: { design: { type: 'string' } }, required: ['design'] } }];
const HISTORY: Msg[] = [
  { role: 'user', content: [{ type: 'text', text: 'tick 0' }, { type: 'image', pngBase64: 'AAAA' }] },
  { role: 'assistant', content: [{ type: 'text', text: 'building' }, { type: 'tool_use', id: 'call_1', name: 'queue_build', input: { design: 'miner' } }] },
  { role: 'user', content: [{ type: 'tool_result', id: 'call_1', text: 'no such design', isError: true }, { type: 'text', text: 'budget left: 3' }] },
];
const REQ = { system: 'You run a faction.', messages: HISTORY, tools: TOOLS, maxTokens: 500 };

const OPENAI_OK = {
  choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: 'ok then', tool_calls: [{ id: 'call_2', type: 'function', function: { name: 'queue_build', arguments: '{"design":"relay"}' } }] } }],
  usage: { prompt_tokens: 120, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 80 } },
};
const ANTHROPIC_OK = {
  id: 'msg_1', type: 'message', role: 'assistant', model: 'm', stop_reason: 'tool_use', stop_sequence: null,
  content: [
    { type: 'thinking', thinking: '', signature: 'sig' },
    { type: 'text', text: 'ok then' },
    { type: 'tool_use', id: 'toolu_2', name: 'queue_build', input: { design: 'relay' } },
  ],
  usage: { input_tokens: 20, cache_read_input_tokens: 100, cache_creation_input_tokens: 5, output_tokens: 30 },
};

describe('OpenAI-compatible adapter', () => {
  const make = (url: string) => new OpenAiAdapter({ baseUrl: url, model: 'm1', apiKey: 'sk-test-key', retryDelayMs: 1 });

  it('sends system, tools, images and tool results in chat-completions shape', async () => {
    const { url, seen } = await mock([{ status: 200, json: OPENAI_OK }]);
    await make(url).complete(REQ);
    const { body, headers } = seen[0];
    expect(seen[0].url).toBe('/chat/completions');
    expect(headers.authorization).toBe('Bearer sk-test-key');
    expect(body.model).toBe('m1');
    expect(body.max_tokens).toBe(500);
    expect(body.messages[0]).toEqual({ role: 'system', content: 'You run a faction.' });
    expect(body.messages[1].content).toEqual([{ type: 'text', text: 'tick 0' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }]);
    expect(body.messages[2].tool_calls).toEqual([{ id: 'call_1', type: 'function', function: { name: 'queue_build', arguments: '{"design":"miner"}' } }]);
    expect(body.messages[3]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: 'ERROR: no such design' });
    expect(body.messages[4]).toEqual({ role: 'user', content: [{ type: 'text', text: 'budget left: 3' }] });
    expect(body.tools).toEqual([{ type: 'function', function: { name: 'queue_build', description: 'Queue a bot.', parameters: TOOLS[0].schema } }]);
  });

  it('parses text and tool calls back into blocks', async () => {
    const { url } = await mock([{ status: 200, json: OPENAI_OK }]);
    const out = await make(url).complete(REQ);
    expect(out.content).toEqual([{ type: 'text', text: 'ok then' }, { type: 'tool_use', id: 'call_2', name: 'queue_build', input: { design: 'relay' } }]);
    expect(out.stop).toBe('tool_use');
    expect(out.usage).toEqual({ input: 120, output: 30, cacheRead: 80, cacheWrite: 0 });
  });

  it('keeps unparseable tool arguments as a bad-arguments block instead of throwing', async () => {
    const bad = structuredClone(OPENAI_OK);
    bad.choices[0].message.tool_calls[0].function.arguments = '{"design": ';
    const { url } = await mock([{ status: 200, json: bad }]);
    const out = await make(url).complete(REQ);
    expect(out.content[1]).toEqual({ type: 'tool_use', id: 'call_2', name: 'queue_build', input: null, badJson: '{"design": ' });
  });

  it('retries a 500 and succeeds', async () => {
    const { url, seen } = await mock([{ status: 500, json: { error: 'boom' } }, { status: 200, json: OPENAI_OK }]);
    const out = await make(url).complete(REQ);
    expect(out.stop).toBe('tool_use');
    expect(seen.length).toBe(2);
  });

  it('throws after three failures', async () => {
    const { url, seen } = await mock([{ status: 500, json: { error: 'boom' } }]);
    await expect(make(url).complete(REQ)).rejects.toThrow(/500/);
    expect(seen.length).toBe(3);
  });

  it('does not retry a 400', async () => {
    const { url, seen } = await mock([{ status: 400, json: { error: { message: 'bad model' } } }]);
    await expect(make(url).complete(REQ)).rejects.toThrow(/400.*bad model/s);
    expect(seen.length).toBe(1);
  });

  it('never puts the key in an error message', async () => {
    const { url } = await mock([{ status: 401, json: { error: { message: 'Incorrect API key provided: sk-test-key' } } }]);
    const err: Error = await make(url).complete(REQ).then(() => new Error('did not throw'), (e) => e as Error);
    expect(err.message).not.toContain('sk-test-key');
  });
});

describe('Anthropic adapter', () => {
  const make = (url: string) => new AnthropicAdapter({ baseUrl: url, model: 'claude-opus-5-5', apiKey: 'sk-ant-test' });

  it('sends system, tools, images and tool results in Messages shape', async () => {
    const { url, seen } = await mock([{ status: 200, json: ANTHROPIC_OK }]);
    await make(url).complete(REQ);
    const { body, headers } = seen[0];
    expect(seen[0].url).toBe('/v1/messages');
    expect(headers['x-api-key'] ?? headers.authorization).toContain('sk-ant-test'); // the SDK chooses the header
    expect(body.model).toBe('claude-opus-5-5');
    expect(body.max_tokens).toBe(500);
    expect(JSON.stringify(body.system)).toContain('You run a faction.');
    expect(body.thinking).toEqual({ type: 'adaptive', display: 'summarized' }); // summaries are what the replay shows of the model's reasoning
    expect(body.output_config).toEqual({ effort: 'high' });
    expect(body.cache_control).toEqual({ type: 'ephemeral' });
    expect(body.tools).toEqual([{ name: 'queue_build', description: 'Queue a bot.', input_schema: TOOLS[0].schema }]);
    expect(body.messages[0].content).toEqual([
      { type: 'text', text: 'tick 0' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
    ]);
    expect(body.messages[1].content[1]).toEqual({ type: 'tool_use', id: 'call_1', name: 'queue_build', input: { design: 'miner' } });
    expect(body.messages[2].content).toEqual([
      { type: 'tool_result', tool_use_id: 'call_1', content: 'no such design', is_error: true },
      { type: 'text', text: 'budget left: 3' },
    ]);
  });

  it('parses blocks, keeping thinking as an opaque block in its place', async () => {
    const { url } = await mock([{ status: 200, json: ANTHROPIC_OK }]);
    const out = await make(url).complete(REQ);
    expect(out.content).toEqual([
      { type: 'opaque', provider: 'anthropic', data: { type: 'thinking', thinking: '', signature: 'sig' } },
      { type: 'text', text: 'ok then' },
      { type: 'tool_use', id: 'toolu_2', name: 'queue_build', input: { design: 'relay' } },
    ]);
    expect(out.stop).toBe('tool_use');
    expect(out.usage).toEqual({ input: 125, output: 30, cacheRead: 100, cacheWrite: 5 });
  });

  it('sends its own opaque blocks back unchanged and drops other providers\'', async () => {
    const { url, seen } = await mock([{ status: 200, json: ANTHROPIC_OK }]);
    const think = { type: 'thinking', thinking: '', signature: 'sig' };
    const messages: Msg[] = [
      HISTORY[0],
      { role: 'assistant', content: [{ type: 'opaque', provider: 'anthropic', data: think }, { type: 'opaque', provider: 'other', data: { x: 1 } }, { type: 'text', text: 'hm' }] },
      { role: 'user', content: [{ type: 'text', text: 'go on' }] },
    ];
    await make(url).complete({ ...REQ, messages });
    expect(seen[0].body.messages[1].content).toEqual([think, { type: 'text', text: 'hm' }]);
  });

  it('keeps the key out of error text', async () => {
    const { url } = await mock([{ status: 401, json: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key: sk-ant-test' } } }]);
    const err: Error = await make(url).complete(REQ).then(() => new Error('did not throw'), (e) => e as Error);
    expect(err.message).toMatch(/401/);
    expect(err.message).not.toContain('sk-ant-test');
  });

  it('leaves thinking and effort out when the config turns them off', async () => {
    const { url, seen } = await mock([{ status: 200, json: ANTHROPIC_OK }]);
    await new AnthropicAdapter({ baseUrl: url, model: 'm', apiKey: 'k', thinking: false, effort: 'none' }).complete(REQ);
    expect(seen[0].body.thinking).toBeUndefined();
    expect(seen[0].body.output_config).toBeUndefined();
  });

  it('reports a refusal as a stop reason, not an error', async () => {
    const { url } = await mock([{ status: 200, json: { ...ANTHROPIC_OK, stop_reason: 'refusal', content: [] } }]);
    expect((await make(url).complete(REQ)).stop).toBe('refusal');
  });

  it('retries a 500 and succeeds', async () => {
    const { url, seen } = await mock([{ status: 500, json: { type: 'error', error: { type: 'api_error', message: 'boom' } } }, { status: 200, json: ANTHROPIC_OK }]);
    expect((await make(url).complete(REQ)).stop).toBe('tool_use');
    expect(seen.length).toBe(2);
  });

  it('throws after three failures', async () => {
    const { url, seen } = await mock([{ status: 500, json: { type: 'error', error: { type: 'api_error', message: 'boom' } } }]);
    await expect(make(url).complete(REQ)).rejects.toThrow();
    expect(seen.length).toBe(3);
  });
});

describe('a picture with a tool result', () => {
  const WITH_PICTURE: Msg[] = [
    HISTORY[0], HISTORY[1],
    { role: 'user', content: [{ type: 'tool_result', id: 'call_1', text: 'look saved', pngBase64: 'BBBB' }, { type: 'text', text: 'budget left: 3' }] },
  ];
  it('Anthropic: goes inside the tool result', async () => {
    const { url, seen } = await mock([{ status: 200, json: ANTHROPIC_OK }]);
    await new AnthropicAdapter({ baseUrl: url, model: 'm', apiKey: 'k' }).complete({ ...REQ, messages: WITH_PICTURE });
    expect(seen[0].body.messages[2].content[0]).toEqual({
      type: 'tool_result', tool_use_id: 'call_1',
      content: [{ type: 'text', text: 'look saved' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'BBBB' } }],
    });
  });
  it('OpenAI-compatible: follows the tool message, in the user message', async () => {
    const { url, seen } = await mock([{ status: 200, json: OPENAI_OK }]);
    await new OpenAiAdapter({ baseUrl: url, model: 'm', apiKey: 'k', retryDelayMs: 1 }).complete({ ...REQ, messages: WITH_PICTURE });
    const m = seen[0].body.messages;
    expect(m[3]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: 'look saved' });
    expect(m[4]).toEqual({ role: 'user', content: [
      { type: 'text', text: 'Picture returned by tool call call_1:' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,BBBB' } },
      { type: 'text', text: 'budget left: 3' },
    ] });
  });
});
