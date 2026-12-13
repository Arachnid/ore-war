// The model endpoint the runner's Container calls, and who may start a match that uses it.
import { afterEach, describe, expect, it } from 'vitest';
import { modelGate, spendsCredits } from '../src/admin';
import { AI_HOST, AI_URL, aiFetch, type AiEnv } from '../src/ai';
import { ACCESS, E, cleanUp, matchBody, post } from './helpers';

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

  it('passes a chat completion to the AI binding, through the gateway, and gives back what it answers', async () => {
    const { env, calls } = fakeAi();
    const messages = [{ role: 'system', content: [{ type: 'text', text: 'rules', cache_control: { type: 'ephemeral' } }] }, { role: 'user', content: 'go' }];
    const tools = [{ type: 'function', function: { name: 'scan', parameters: { type: 'object' } } }];
    const res = await ask(env, { model: 'anthropic/claude-opus-5.5', messages, tools, max_completion_tokens: 900 }, { 'cf-aig-metadata': JSON.stringify({ app: 'ore-war', match: 'm1', faction: 'Red' }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(COMPLETION);
    // The model is the first argument, not part of the input; everything else goes on untouched.
    expect(calls).toEqual([{ model: 'anthropic/claude-opus-5.5', input: { messages, tools, max_completion_tokens: 900 }, options: { gateway: { id: 'default', metadata: { app: 'ore-war', match: 'm1', faction: 'Red' } } } }]);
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

  it('refuses what it does not serve', async () => {
    const { env, calls } = fakeAi();
    expect((await ask(env, {}, {}, '/models', 'GET')).status).toBe(404);
    expect((await ask(env, {}, {}, '/chat/completions', 'GET')).status).toBe(405);
    expect((await ask(env, 'not json')).status).toBe(400);
    expect((await ask(env, { messages: [] })).status).toBe(400);
    expect((await ask(env, [1])).status).toBe(400);
    expect((await ask(env, { model: 'openai/gpt-5.5', messages: [], stream: true })).status).toBe(400);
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

  it('asks for the access code only when the match spends, and compares it whole', () => {
    expect(modelGate(scripted, null, 'code-1', true)).toBeNull();
    expect(modelGate(model, 'Bearer code-1', 'code-1', true)).toBeNull();
    expect(modelGate(commented, 'Bearer code-1', 'code-1', true)).toBeNull();
    expect(modelGate(model, null, 'code-1', true)).toMatchObject({ status: 401, error: expect.stringMatching(/needs the access code/) });
    expect(modelGate(model, 'Basic code-1', 'code-1', true)).toMatchObject({ status: 401 });
    for (const wrong of ['code-2', 'code-', 'code-11', 'c']) expect(modelGate(model, `Bearer ${wrong}`, 'code-1', true), wrong).toEqual({ status: 401, error: 'the access code is wrong' });
  });

  it('with no code set: refused on the deployed Worker, let through on the local stand-in', () => {
    expect(modelGate(model, 'Bearer anything', undefined, true)).toMatchObject({ status: 403, error: expect.stringMatching(/switched off/) });
    expect(modelGate(model, null, '', true)).toMatchObject({ status: 403 });
    expect(modelGate(model, null, undefined, false)).toBeNull();
    expect(modelGate(scripted, null, undefined, true)).toBeNull();
  });

  it('the API holds a model match to it, and leaves a scripted one open', async () => {
    const none = await post('/api/matches', matchBody(), { authorization: '' });
    expect([none.status, ((await none.json()) as { error: string }).error]).toEqual([401, expect.stringMatching(/needs the access code/)]);
    const wrong = await post('/api/matches', matchBody(), { authorization: 'Bearer not-the-code' });
    expect([wrong.status, ((await wrong.json()) as { error: string }).error]).toEqual([401, 'the access code is wrong']);
    const commentary = await post('/api/matches', matchBody({ factions: scripted.factions, commentary: { model: 'lab/m' } }), { authorization: '' });
    expect(commentary.status).toBe(401);
    expect((await E.DB.prepare('SELECT COUNT(*) AS n FROM matches').first<{ n: number }>())!.n).toBe(0); // nothing was begun
    expect((await post('/api/matches', matchBody({ factions: scripted.factions }), { authorization: '' })).status).toBe(201);
    expect((await post('/api/matches', matchBody(), { authorization: `Bearer ${ACCESS}` })).status).toBe(201);
  });
});
