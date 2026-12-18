// The model endpoint the runner's Container calls, and who may start a match that uses it.
import { afterEach, describe, expect, it } from 'vitest';
import { spendsCredits } from '../src/admin';
import { AI_CALL_MS, AI_HOST, AI_URL, OUTPUT_CAPS, PROVIDERS, aiFetch, asStream, thoughtsApart, spentAsLength, usageOf, withOutputCap, type AiEnv } from '../src/ai';
import { BASE, E, accessToken, app, asAdmin, forgersKey, cleanUp, matchBody, post } from './helpers';

afterEach(cleanUp);

const COMPLETION = { id: 'c1', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'hello' } }], usage: { prompt_tokens: 9, completion_tokens: 2 } };
function fakeAi(reply: unknown = COMPLETION) {
  const calls: { model: string; input: Record<string, unknown>; options?: Record<string, unknown> }[] = [];
  const env: AiEnv = { AI: { run: async (model, input, options) => { calls.push({ model, input, options }); if (reply instanceof Error) throw reply; return reply; } } };
  return { env, calls };
}
const ask = (env: AiEnv, body: unknown, headers: Record<string, string> = {}, path = '/chat/completions', method = 'POST') =>
  aiFetch(new Request(`${AI_URL}${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined }), env);

describe('the runner\'s model endpoint', () => {
  it('is a name that exists only inside the Worker', () => {
    expect(AI_URL).toBe(`http://${AI_HOST}/v1`);
    expect(AI_HOST).toMatch(/\.internal$/);
  });

  it('keeps a model to the one provider it is pinned to, and leaves the rest to the gateway', async () => {
    expect(PROVIDERS['google/gemini-4-carbon']).toBe('google-ai-studio');
    const { env, calls } = fakeAi();
    await ask(env, { model: 'google/gemini-4-carbon', messages: [] });
    await ask(env, { model: 'openai/gpt-5.5', messages: [] });
    expect(calls[0].options).toMatchObject({ extraHeaders: { 'cf-aig-allowed-providers': 'google-ai-studio' } });
    expect(calls[1].options?.extraHeaders).toBeUndefined();
  });

  it('passes a chat completion to the AI binding, through the gateway, and gives back what it answers', async () => {
    const { env, calls } = fakeAi();
    const messages = [{ role: 'system', content: [{ type: 'text', text: 'rules', cache_control: { type: 'ephemeral' } }] }, { role: 'user', content: 'go' }];
    const tools = [{ type: 'function', function: { name: 'scan', parameters: { type: 'object' } } }];
    const res = await ask(env, { model: 'openai/gpt-5.5', messages, tools, max_completion_tokens: 900 }, { 'cf-aig-metadata': JSON.stringify({ app: 'ore-war', match: 'm1', faction: 'Red' }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(COMPLETION);
    // The model is the first argument, not part of the input; everything else goes on untouched.
    expect(calls).toEqual([{ model: 'openai/gpt-5.5', input: { messages, tools, max_completion_tokens: 900 }, options: { gateway: { id: 'default', metadata: { app: 'ore-war', match: 'm1', faction: 'Red' } } } }]);
  });

  it('uses the gateway it is told to, and drops tags it cannot use', async () => {
    const { env, calls } = fakeAi();
    env.AI_GATEWAY_ID = 'ore-war';
    await ask(env, { model: 'openai/gpt-5.5', messages: [] }, { 'cf-aig-metadata': 'not json' });
    await ask(env, { model: 'openai/gpt-5.5', messages: [] }, { 'cf-aig-metadata': JSON.stringify({ a: 1, b: 'x'.repeat(500), c: { deep: true }, d: null }) });
    await ask(env, { model: 'openai/gpt-5.5', messages: [] }, { 'cf-aig-metadata': JSON.stringify(['a']) });
    await ask(env, { model: 'openai/gpt-5.5', messages: [] }, { 'cf-aig-metadata': JSON.stringify({ c: { deep: true } }) });
    expect(calls.map((c) => c.options)).toEqual([
      { gateway: { id: 'ore-war' } },
      { gateway: { id: 'ore-war', metadata: { a: 1, b: 'x'.repeat(120) } } },
      { gateway: { id: 'ore-war' } },
      { gateway: { id: 'ore-war' } },
    ]);
  });

  it('answers 504, to be tried again, when the model does not answer in time', async () => {
    const env: AiEnv = { AI: { run: () => new Promise(() => undefined) } };
    const res = await aiFetch(new Request(`${AI_URL}/chat/completions`, { method: 'POST', body: JSON.stringify({ model: 'openai/gpt-5.5', messages: [] }) }), env, fetch, undefined, 30);
    expect([res.status, await res.json()]).toEqual([504, { error: { message: 'the model did not answer within 0 s' } }]);
    expect(AI_CALL_MS).toBe(11 * 60_000);
  });

  it('passes on a response the binding hands back whole', async () => {
    const { env } = fakeAi(new Response('{"raw":true}', { status: 200 }));
    expect(await (await ask(env, { model: 'openai/gpt-5.5', messages: [] })).json()).toEqual({ raw: true });
  });

  it('answers a failed call with what went wrong: a bad request once, anything else so that it is tried again', async () => {
    const refused = await ask(fakeAi(new Error('7003: User Input Error')).env, { model: 'lab/nope', messages: [] });
    expect([refused.status, await refused.json()]).toEqual([400, { error: { message: '7003: User Input Error' } }]);
    const down = await ask(fakeAi(new Error('upstream timed out')).env, { model: 'openai/gpt-5.5', messages: [] });
    expect([down.status, await down.json()]).toEqual([502, { error: { message: 'upstream timed out' } }]);
    const long = await ask(fakeAi(new Error('x'.repeat(2000))).env, { model: 'openai/gpt-5.5', messages: [] });
    expect(((await long.json()) as { error: { message: string } }).error.message.length).toBe(500);
  });

  it('answers a request for a stream with the whole answer as one event', async () => {
    const tool = { id: 't1', type: 'function', function: { name: 'scan', arguments: '{"r":3}' }, extra_content: { google: { thought_signature: 'sig' } } };
    const { env, calls } = fakeAi({ id: 'c2', model: 'google/gemini-3.5-flash', created: 5, choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [tool] } }], usage: { prompt_tokens: 20, completion_tokens: 4 } });
    const res = await ask(env, { model: 'google/gemini-3.5-flash', messages: [], stream: true, stream_options: { include_usage: true } });
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const events = (await res.text()).split('\n\n').filter(Boolean);
    expect(events[1]).toBe('data: [DONE]');
    expect(JSON.parse(events[0].slice('data: '.length))).toEqual({
      id: 'c2', object: 'chat.completion.chunk', created: 5, model: 'google/gemini-3.5-flash',
      choices: [{ index: 0, delta: { role: 'assistant', content: null, tool_calls: [{ index: 0, ...tool }] }, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 20, completion_tokens: 4 },
    });
    // The binding is asked for the whole answer: no stream.
    expect(calls[0].input).toEqual({ messages: [] });
    const plain = await (await ask(fakeAi().env, { model: 'm', messages: [], stream: true })).text();
    expect(JSON.parse(plain.split('\n\n')[0].slice(6)).choices).toEqual([{ index: 0, delta: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }]);
    const raw = await (await ask(fakeAi(new Response('{"choices":[]}')).env, { model: 'm', messages: [], stream: true })).text();
    expect(JSON.parse(raw.split('\n\n')[0].slice(6)).choices).toEqual([]);
  });

  it('sends Anthropic models to the gateway\'s own address, whole, with their cache marks on content parts', async () => {
    const { env, calls } = fakeAi();
    Object.assign(env, { GATEWAY_ADMIN_TOKEN: 'gw-token', CLOUDFLARE_ACCOUNT_ID: 'acct' });
    const sent: Request[] = [];
    const fetcher = (async (input: RequestInfo, init?: RequestInit) => { sent.push(new Request(input, init)); return Response.json(COMPLETION); }) as typeof fetch;
    const mark = { type: 'ephemeral' };
    const body = { model: 'anthropic/claude-haiku-5.5', stream: true, stream_options: { include_usage: true }, messages: [
      { role: 'system', content: 'rules', cache_control: mark },
      { role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }], cache_control: mark },
      { role: 'user', content: 'plain' },
    ] };
    const counted: unknown[] = [];
    const res = await aiFetch(new Request(`${AI_URL}/chat/completions`, { method: 'POST', headers: { 'cf-aig-metadata': '{"match":"m1"}' }, body: JSON.stringify(body) }), env, fetcher, async (u) => { counted.push(u); });
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(await res.text()).toContain('"content":"hello"');
    expect(calls).toEqual([]);
    expect(sent[0].url).toBe('https://gateway.ai.cloudflare.com/v1/acct/default/compat/chat/completions');
    expect(sent[0].headers.get('cf-aig-authorization')).toBe('Bearer gw-token');
    expect(sent[0].headers.get('cf-aig-metadata')).toBe('{"match":"m1"}');
    expect(await sent[0].json()).toEqual({ model: 'anthropic/claude-haiku-5.5', messages: [
      { role: 'system', content: [{ type: 'text', text: 'rules', cache_control: mark }] },
      { role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b', cache_control: mark }] },
      { role: 'user', content: 'plain' },
    ] });
    expect(counted).toEqual([{ input: 9, output: 2, cacheRead: 0, cacheWrite: 0 }]);
    // A refusal is passed on as it came.
    const refused = await aiFetch(new Request(`${AI_URL}/chat/completions`, { method: 'POST', body: JSON.stringify(body) }), env, (async () => new Response('{"error":"no"}', { status: 400 })) as typeof fetch);
    expect(refused.status).toBe(400);
  });

  it('holds a model with an output cap to it, and leaves other models as asked', async () => {
    const { env, calls } = fakeAi();
    const cap = OUTPUT_CAPS['google/gemini-4-neon'];
    expect(cap).toBeGreaterThan(0);
    await ask(env, { model: 'google/gemini-4-neon', messages: [], max_tokens: 32000, stream: true });
    await ask(env, { model: 'google/gemini-4-neon', messages: [], max_completion_tokens: 900 });
    await ask(env, { model: 'google/gemini-4-neon', messages: [] });
    await ask(env, { model: 'z-ai/glm-5.3', messages: [], max_tokens: 32000 });
    expect(calls.map((c) => [c.input.max_tokens, c.input.max_completion_tokens])).toEqual([[cap, undefined], [undefined, 900], [cap, undefined], [32000, undefined]]);
    expect(withOutputCap({ model: 'google/gemini-4-neon', max_tokens: 'lots' }).max_tokens).toBe(cap);
    expect(withOutputCap({ model: 7 })).toEqual({ model: 7 });
  });

  it('marks a capped model\'s empty answer that used its whole allowance as cut off', async () => {
    const cap = OUTPUT_CAPS['google/gemini-4-neon'];
    const empty = { id: 'c2', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '' } }], usage: { prompt_tokens: 9, completion_tokens: cap + 5000 } };
    const { env } = fakeAi(empty);
    const res = await ask(env, { model: 'google/gemini-4-neon', messages: [] });
    expect(((await res.json()) as typeof empty).choices[0].finish_reason).toBe('length');
    // Other models, answers with words or tool calls, and answers under the cap are left alone.
    expect(await (await ask(fakeAi(empty).env, { model: 'z-ai/glm-5.3', messages: [] })).json()).toEqual(empty);
    const said = { ...empty, choices: [{ ...empty.choices[0], message: { role: 'assistant', content: 'done' } }] };
    expect(spentAsLength(said, cap)).toBe(said);
    const thoughtOnly = { ...empty, choices: [{ ...empty.choices[0], message: { role: 'assistant', content: '<think>hmm</think>' } }] };
    expect((spentAsLength(thoughtOnly, cap) as typeof empty).choices[0].finish_reason).toBe('length');
    const acted = { ...empty, choices: [{ ...empty.choices[0], message: { role: 'assistant', content: '', tool_calls: [{ id: 't', type: 'function', function: { name: 'x', arguments: '{}' } }] } }] };
    expect(spentAsLength(acted, cap)).toBe(acted);
    const short = { ...empty, usage: { completion_tokens: cap - 1 } };
    expect(spentAsLength(short, cap)).toBe(short);
    expect(spentAsLength('nope', cap)).toBe('nope');
  });

  it('refuses what it does not serve', async () => {
    const { env, calls } = fakeAi();
    expect((await ask(env, {}, {}, '/models', 'GET')).status).toBe(404);
    expect((await ask(env, {}, {}, '/chat/completions', 'GET')).status).toBe(405);
    expect((await ask(env, 'not json')).status).toBe(400);
    expect((await ask(env, { messages: [] })).status).toBe(400);
    expect((await ask(env, [1])).status).toBe(400);
    expect((await ask(env, { model: 'custom-x/m', messages: [], stream: true })).status).toBe(503);
    expect((await ask(env, { model: 'anthropic/claude-haiku-5.5', messages: [] })).status).toBe(503);
    const none = await ask({}, { model: 'openai/gpt-5.5', messages: [] });
    expect([none.status, await none.json()]).toEqual([503, { error: { message: 'this Worker has no AI binding' } }]);
    expect(calls).toEqual([]);
  });
});

describe('who may start a match that spends AI credits', () => {
  const scripted = { factions: [{ name: 'a', adapter: 'scripted' as const }, { name: 'b', adapter: 'scripted' as const }] };
  const model = { factions: [{ name: 'a', adapter: 'gateway' as const, model: 'lab/m' }, scripted.factions[1]] };
  const commented = { ...scripted, commentary: { model: 'lab/m' } };

  it('a model faction or a commentary spends; scripted factions alone do not', () => {
    expect([spendsCredits(scripted), spendsCredits(model), spendsCredits(commented)]).toEqual([false, true, true]);
  });

  it('only the admin starts a match that spends: anyone may start a scripted one', async () => {
    for (const body of [matchBody(), matchBody({ factions: scripted.factions, commentary: { model: 'lab/m' } })]) {
      const open = await post('/api/matches', body);
      expect([open.status, ((await open.json()) as { error: string }).error]).toEqual([403, expect.stringMatching(/only the admin starts one \(\/api\/admin\/matches/)]);
      const forged = await post('/api/admin/matches', body, { 'cf-access-jwt-assertion': await accessToken({}, await forgersKey()) });
      expect(forged.status).toBe(401);
      expect((await post('/api/admin/matches', body, { 'cf-access-jwt-assertion': '' })).status).toBe(401);
    }
    expect((await E.DB.prepare('SELECT COUNT(*) AS n FROM matches').first<{ n: number }>())!.n).toBe(0); // nothing was begun
    expect((await post('/api/matches', matchBody({ factions: scripted.factions }))).status).toBe(201);
    expect((await post('/api/admin/matches', matchBody())).status).toBe(201);
    expect((await app.fetch(new Request(`${BASE}/api/admin/matches`, { headers: await asAdmin() }))).status).toBe(405);
  });
});

describe('token counts of a completion', () => {
  it('counts every prompt token as input, cached or not', () => {
    expect(usageOf({ usage: { prompt_tokens: 100, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 80 } } })).toEqual({ input: 100, output: 7, cacheRead: 80, cacheWrite: 0 });
  });
  it('adds the cached part back when the provider left it out of prompt_tokens', () => {
    expect(usageOf({ usage: { prompt_tokens: 3, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 50_000, cache_write_tokens: 2_000 } } })).toEqual({ input: 52_003, output: 7, cacheRead: 50_000, cacheWrite: 2_000 });
    expect(usageOf({})).toBeNull();
  });
});

describe('thinking put inline', () => {
  it('moves the thinking a model puts at the start of its text to reasoning_content, where OpenCode reads thinking', async () => {
    expect(thoughtsApart({ role: 'assistant', content: '<think>\n**Plan**\nGo east.\n</think>\n\nMoving east.' })).toEqual({ role: 'assistant', content: 'Moving east.', reasoning_content: '**Plan**\nGo east.' });
    // Only thoughts, then tool calls: no text is left.
    expect(thoughtsApart({ role: 'assistant', content: '<think>Go east.</think>', tool_calls: [] })).toEqual({ role: 'assistant', content: null, reasoning_content: 'Go east.', tool_calls: [] });
    // Google AI Studio's tag (2026-12-18).
    expect(thoughtsApart({ role: 'assistant', content: '<thought>**Plan**\nGo east.\n\n</thought>Moving east.' })).toEqual({ role: 'assistant', content: 'Moving east.', reasoning_content: '**Plan**\nGo east.' });
    expect(thoughtsApart({ content: '<think>a</thought>b' })).toEqual({ content: '<think>a</thought>b' });
    for (const m of [{ content: 'I think <think> is a tag.' }, { content: null }, { content: '<think>a</think>b', reasoning_content: 'kept' }]) expect(thoughtsApart(m)).toBe(m);
    const streamed = await asStream({ choices: [{ message: { role: 'assistant', content: '<think>Go east.</think>Moving east.' } }] }).text();
    expect(streamed).toContain('"content":"Moving east.","reasoning_content":"Go east."');
  });
});
