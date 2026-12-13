import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { ChatAdapter } from '../src/harness/adapters/chat';
import { MODEL_ID, gatewayFromEnv, gatewayRoute, makeAdapter } from '../src/harness/adapters/gateway';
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
  usage: { prompt_tokens: 120, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 80, cache_write_tokens: 15 } },
};
describe('the chat-completions adapter', () => {
  const make = (url: string) => new ChatAdapter({ url, model: 'm1', headers: { authorization: 'Bearer sk-test-key' }, secrets: ['sk-test-key'], retryDelayMs: 1 });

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
    expect('reasoning_effort' in body).toBe(false);
  });

  it('names the output limit and the effort as it is told to', async () => {
    const { url, seen } = await mock([{ status: 200, json: OPENAI_OK }]);
    await new ChatAdapter({ url, model: 'm', maxTokensParam: 'max_completion_tokens', effort: 'low' }).complete(REQ);
    await new ChatAdapter({ url, model: 'm', effort: 'none' }).complete(REQ);
    expect(seen[0].body).toMatchObject({ max_completion_tokens: 500, reasoning_effort: 'low' });
    expect('max_tokens' in seen[0].body).toBe(false);
    expect('reasoning_effort' in seen[1].body).toBe(false);
    expect(seen[0].headers.authorization).toBeUndefined();
  });

  it('marks the system prompt and the newest message for the prompt cache when asked', async () => {
    const { url, seen } = await mock([{ status: 200, json: OPENAI_OK }]);
    const mark = { cache_control: { type: 'ephemeral' } };
    const adapter = new ChatAdapter({ url, model: 'm', cache: true });
    await adapter.complete(REQ); // ends with a user message of parts
    await adapter.complete({ ...REQ, messages: [...HISTORY.slice(0, 2), { role: 'user', content: [{ type: 'tool_result', id: 'call_1', text: 'queued' }] }] }); // ends with a tool message
    await adapter.complete({ ...REQ, messages: [] });
    const a = seen[0].body.messages, b = seen[1].body.messages;
    expect(a[0]).toEqual({ role: 'system', content: [{ type: 'text', text: 'You run a faction.', ...mark }] });
    expect(a[4]).toEqual({ role: 'user', content: [{ type: 'text', text: 'budget left: 3', ...mark }] });
    expect(JSON.stringify(a.slice(1, 4))).not.toContain('cache_control');
    expect(b[3]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: [{ type: 'text', text: 'queued', ...mark }] });
    expect(seen[2].body.messages).toEqual([a[0]]);
  });

  it('parses text and tool calls back into blocks', async () => {
    const { url } = await mock([{ status: 200, json: OPENAI_OK }]);
    const out = await make(url).complete(REQ);
    expect(out.content).toEqual([{ type: 'text', text: 'ok then' }, { type: 'tool_use', id: 'call_2', name: 'queue_build', input: { design: 'relay' } }]);
    expect(out.stop).toBe('tool_use');
    expect(out.usage).toEqual({ input: 120, output: 30, cacheRead: 80, cacheWrite: 15 });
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

describe('a picture with a tool result', () => {
  const WITH_PICTURE: Msg[] = [
    HISTORY[0], HISTORY[1],
    { role: 'user', content: [{ type: 'tool_result', id: 'call_1', text: 'look saved', pngBase64: 'BBBB' }, { type: 'text', text: 'budget left: 3' }] },
  ];
  it('follows the tool message, in the user message', async () => {
    const { url, seen } = await mock([{ status: 200, json: OPENAI_OK }]);
    await new ChatAdapter({ url, model: 'm', retryDelayMs: 1 }).complete({ ...REQ, messages: WITH_PICTURE });
    const m = seen[0].body.messages;
    expect(m[3]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: 'look saved' });
    expect(m[4]).toEqual({ role: 'user', content: [
      { type: 'text', text: 'Picture returned by tool call call_1:' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,BBBB' } },
      { type: 'text', text: 'budget left: 3' },
    ] });
  });
});

const TOKEN = 'cfat_gateway-token-0123456789';

describe('the gateway named by the environment', () => {
  it('is none when nothing is set', () => {
    expect(gatewayFromEnv({})).toBeNull();
    expect(gatewayFromEnv({ AI_GATEWAY_ID: 'ore-war' })).toBeNull();
  });

  it('takes the account and token, with the gateway called "default" unless named', () => {
    expect(gatewayFromEnv({ CLOUDFLARE_ACCOUNT_ID: 'acct123', CLOUDFLARE_API_TOKEN: TOKEN })).toEqual({ gateway: 'default', accountId: 'acct123', token: TOKEN });
    expect(gatewayFromEnv({ CLOUDFLARE_ACCOUNT_ID: 'acct123', CLOUDFLARE_API_TOKEN: TOKEN, AI_GATEWAY_ID: 'ore-war' })!.gateway).toBe('ore-war');
  });

  it('takes an address given outright, with or without a token', () => {
    expect(gatewayFromEnv({ AI_GATEWAY_URL: 'http://ai.internal/v1' })).toEqual({ gateway: 'default', url: 'http://ai.internal/v1' });
    expect(gatewayFromEnv({ AI_GATEWAY_URL: 'https://example.com/v1', CLOUDFLARE_API_TOKEN: TOKEN, CLOUDFLARE_ACCOUNT_ID: 'acct123' })).toEqual({ gateway: 'default', url: 'https://example.com/v1', token: TOKEN });
  });

  it('refuses a half-made or malformed setting, naming the variable and never the token', () => {
    const bad: [Record<string, string>, RegExp][] = [
      [{ CLOUDFLARE_API_TOKEN: TOKEN }, /CLOUDFLARE_ACCOUNT_ID is not/],
      [{ CLOUDFLARE_ACCOUNT_ID: 'acct123' }, /CLOUDFLARE_API_TOKEN is not/],
      [{ CLOUDFLARE_ACCOUNT_ID: 'acct/../x', CLOUDFLARE_API_TOKEN: TOKEN }, /CLOUDFLARE_ACCOUNT_ID must/],
      [{ CLOUDFLARE_ACCOUNT_ID: 'acct123', CLOUDFLARE_API_TOKEN: TOKEN, AI_GATEWAY_ID: 'a b' }, /AI_GATEWAY_ID must/],
      [{ CLOUDFLARE_ACCOUNT_ID: 'acct123', CLOUDFLARE_API_TOKEN: `${TOKEN}\r\nx-evil: 1` }, /CLOUDFLARE_API_TOKEN must/],
      [{ AI_GATEWAY_URL: 'not a url' }, /AI_GATEWAY_URL must be a web address/],
      [{ AI_GATEWAY_URL: 'file:///etc/passwd' }, /AI_GATEWAY_URL must be an http/],
    ];
    for (const [env, message] of bad) {
      let text = '';
      try { gatewayFromEnv(env); } catch (e) { text = (e as Error).message; }
      expect(text).toMatch(message);
      expect(text).not.toContain(TOKEN);
    }
  });
});

describe('a model\'s route on the gateway', () => {
  const g = { gateway: 'ore-war', accountId: 'acct123', token: TOKEN };

  it('a catalogue model goes to the REST API, with the token, the gateway\'s name and up to five tags', () => {
    expect(gatewayRoute(g, 'openai/gpt-6.2-sol')).toEqual({
      url: 'https://api.cloudflare.com/client/v4/accounts/acct123/ai/v1',
      headers: { authorization: `Bearer ${TOKEN}`, 'cf-aig-gateway-id': 'ore-war' },
    });
    const tagged = gatewayRoute(g, 'openai/gpt-5.5', { a: 1, b: 'two', c: 3, d: 4, e: 5, f: 6 });
    expect(JSON.parse(tagged.headers['cf-aig-metadata'])).toEqual({ a: 1, b: 'two', c: 3, d: 4, e: 5 });
  });

  it('a custom provider\'s model goes to the gateway\'s own address, where the token has its own header', () => {
    expect(gatewayRoute(g, 'custom-my-lab/some-model')).toEqual({
      url: 'https://gateway.ai.cloudflare.com/v1/acct123/ore-war/compat',
      headers: { 'cf-aig-authorization': `Bearer ${TOKEN}` },
    });
  });

  it('an Anthropic model goes to the gateway\'s own address too, where its cache marks are kept', () => {
    expect(gatewayRoute(g, 'anthropic/claude-opus-5.5', { match: 'm1' })).toEqual({
      url: 'https://gateway.ai.cloudflare.com/v1/acct123/ore-war/compat',
      headers: { 'cf-aig-authorization': `Bearer ${TOKEN}`, 'cf-aig-metadata': '{"match":"m1"}' },
    });
  });

  it('an address given outright is used as it is, and gets no token unless there is one', () => {
    expect(gatewayRoute({ gateway: 'default', url: 'http://ai.internal/v1/' }, 'custom-my-lab/some-model')).toEqual({ url: 'http://ai.internal/v1', headers: { 'cf-aig-gateway-id': 'default' } });
    expect(gatewayRoute({ gateway: 'g', url: 'https://gateway.ai.cloudflare.com/v1/acct123/g/compat', token: TOKEN }, 'openai/gpt-5.5').headers).toEqual({ 'cf-aig-authorization': `Bearer ${TOKEN}` });
  });

  it('knows a catalogue name from a bare one', () => {
    for (const ok of ['anthropic/claude-opus-5.5', 'openai/gpt-5.5', '@cf/meta/llama-4-70b', 'custom-my-lab/org/model:free', 'google/gemini-3-flash']) expect(MODEL_ID.test(ok), ok).toBe(true);
    for (const bad of ['claude-opus-5-5', '/x', 'a/', 'a b/c', 'anthropic/claude opus', '']) expect(MODEL_ID.test(bad), bad).toBe(false);
  });
});

describe('the adapter for a model', () => {
  it('through the gateway: the token, the tags, max_completion_tokens and the cache marks', async () => {
    const { url, seen } = await mock([{ status: 200, json: OPENAI_OK }]);
    const out = await makeAdapter({ model: 'anthropic/claude-opus-5.5', effort: 'high', metadata: { match: 'm1', faction: 'red' }, retryDelayMs: 1 }, { gateway: 'ore-war', url, token: TOKEN }).complete(REQ);
    expect(out.stop).toBe('tool_use');
    expect(seen[0].url).toBe('/chat/completions');
    expect(seen[0].headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(seen[0].headers['cf-aig-gateway-id']).toBe('ore-war');
    expect(JSON.parse(String(seen[0].headers['cf-aig-metadata']))).toEqual({ match: 'm1', faction: 'red' });
    expect(seen[0].body).toMatchObject({ model: 'anthropic/claude-opus-5.5', max_completion_tokens: 500, reasoning_effort: 'high' });
    expect(seen[0].body.messages[0].content[0].cache_control).toEqual({ type: 'ephemeral' });
  });

  it('keeps the gateway token out of error text', async () => {
    const { url } = await mock([{ status: 403, json: { errors: [{ message: `no access for Bearer ${TOKEN}` }] } }]);
    const err: Error = await makeAdapter({ model: 'openai/gpt-5.5' }, { gateway: 'default', url, token: TOKEN }).complete(REQ).then(() => new Error('did not throw'), (e) => e as Error);
    expect(err.message).toMatch(/403.*\[key\]/s);
    expect(err.message).not.toContain(TOKEN);
  });

  it('an endpoint of the caller\'s own is called directly: its key, no gateway token, no cache marks', async () => {
    const { url, seen } = await mock([{ status: 200, json: OPENAI_OK }, { status: 401, json: { error: 'bad key sk-own-key-123' } }]);
    const gateway = { gateway: 'default', url: 'http://127.0.0.1:1', token: TOKEN };
    await makeAdapter({ model: 'local-model', baseUrl: url, apiKey: 'sk-own-key-123' }, gateway).complete(REQ);
    expect(seen[0].headers.authorization).toBe('Bearer sk-own-key-123');
    expect(seen[0].headers['cf-aig-gateway-id']).toBeUndefined();
    expect(seen[0].body).toMatchObject({ model: 'local-model', max_tokens: 500 });
    expect(seen[0].body.messages[0]).toEqual({ role: 'system', content: 'You run a faction.' });
    const err: Error = await makeAdapter({ model: 'local-model', baseUrl: url, apiKey: 'sk-own-key-123' }, null).complete(REQ).then(() => new Error('did not throw'), (e) => e as Error);
    expect(err.message).not.toContain('sk-own-key-123');
    await makeAdapter({ model: 'local-model', baseUrl: url }, null).complete(REQ).catch(() => {});
    expect(seen[2].headers.authorization).toBeUndefined();
  });

  it('without a gateway there is no way to call a catalogue model', () => {
    expect(() => makeAdapter({ model: 'anthropic/claude-opus-5.5' }, null)).toThrow(/no AI Gateway/);
  });
});
