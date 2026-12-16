import { afterEach, describe, expect, it } from 'vitest';
import type { Player, PlayersPage } from '../../src/server/api';
import { thinkingOf, parseCreatePlayer, parseUpdatePlayer } from '../src/players';
import { BASE, E, app, asAdmin, cleanUp, create, info } from './helpers';

afterEach(cleanUp);

const call = async (method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<Response> =>
  app.fetch(new Request(`${BASE}${path}`, { method, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': 'application/json', ...(headers ?? await asAdmin()) } }));
const list = async (path: string): Promise<Player[]> => ((await (await call('GET', path)).json()) as PlayersPage).players;
const NEW = { model: 'openai/gpt-6.1-terra', label: 'GPT-6.1 Terra', vendor: 'OpenAI', tier: 'cheap' };

describe('players', () => {
  it('starts with the seeded models, strongest tier first, and shows anyone only the enabled ones', async () => {
    const all = await list('/api/admin/players');
    expect(all).toHaveLength(15);
    expect(all.map((p) => p.tier)).toEqual([...all.map((p) => p.tier)].sort((a, b) => ['frontier', 'mid', 'cheap'].indexOf(a) - ['frontier', 'mid', 'cheap'].indexOf(b)));
    const opus = all.find((p) => p.model === 'anthropic/claude-opus-5.5')!;
    expect(opus).toMatchObject({ repo: 'anthropic-claude-opus-5-5', label: 'Claude Opus 5.5', vendor: 'Anthropic', tier: 'frontier', enabled: true, note: null, narrate: false, effort: 'high' });
    // Claude returns a summary of its thinking only when given an effort; others keep their own default.
    expect(all.filter((p) => p.effort).map((p) => p.model).sort()).toEqual(all.filter((p) => p.model.startsWith('anthropic/')).map((p) => p.model).sort());
    // OpenAI's models return none of their reasoning: they are the ones asked to think out loud.
    expect(all.filter((p) => p.narrate).map((p) => p.model).sort()).toEqual(all.filter((p) => p.model.startsWith('openai/')).map((p) => p.model).sort());
    expect(all.some((p) => p.narrate)).toBe(true);
    const glm = all.find((p) => p.model === 'z-ai/glm-5.3')!;
    expect(glm.enabled).toBe(false);
    expect(glm.note).toMatch(/OpenCode/);
    const open = await list('/api/players');
    expect(open).toHaveLength(14);
    expect(open.some((p) => p.model === 'z-ai/glm-5.3')).toBe(false);
    expect((await call('GET', '/api/players', undefined, {})).status).toBe(200);
    expect((await call('POST', '/api/players', NEW)).status).toBe(405);
  });

  it('keeps every admin call behind Cloudflare Access', async () => {
    for (const [method, path] of [['GET', '/api/admin/players'], ['POST', '/api/admin/players'], ['PATCH', '/api/admin/players/minimax-m4'], ['DELETE', '/api/admin/players/minimax-m4']]) {
      expect((await call(method, path, method === 'GET' || method === 'DELETE' ? undefined : NEW, {})).status, `${method} ${path}`).toBe(401);
    }
    expect((await list('/api/players')).some((p) => p.repo === 'minimax-m4')).toBe(true);
  });

  it('adds, changes and removes a player, keyed by its repository name', async () => {
    const made = await call('POST', '/api/admin/players', NEW);
    expect(made.status).toBe(201);
    expect(await made.json()).toMatchObject({ ...NEW, repo: 'openai-gpt-6-1-terra', enabled: true, note: null, narrate: false, effort: null });
    expect(await (await call('PATCH', '/api/admin/players/openai-gpt-6-1-terra', { narrate: true })).json()).toMatchObject({ narrate: true, enabled: true });
    expect(await (await call('PATCH', '/api/admin/players/openai-gpt-6-1-terra', { effort: 'medium' })).json()).toMatchObject({ narrate: true, effort: 'medium' });
    expect(await thinkingOf(E, 'openai/gpt-6.1-terra')).toEqual({ narrate: true, effort: 'medium' });
    expect(await (await call('PATCH', '/api/admin/players/openai-gpt-6-1-terra', { effort: null })).json()).toMatchObject({ effort: null });
    expect((await call('PATCH', '/api/admin/players/openai-gpt-6-1-terra', { effort: 'max' })).status).toBe(400);
    expect(await thinkingOf(E, 'no/such-model')).toEqual({ narrate: false, effort: null });
    expect((await call('POST', '/api/admin/players', NEW)).status).toBe(409);
    // A different id that makes the same repository name would share a box.
    const twin = await call('POST', '/api/admin/players', { ...NEW, model: 'openai/gpt-6-1-terra' });
    expect(twin.status).toBe(409);
    expect(((await twin.json()) as { error: string }).error).toMatch(/same repository name/);

    const changed = await call('PATCH', '/api/admin/players/openai-gpt-6-1-terra', { enabled: false, note: 'held back', description: 'Mid-tier model from OpenAI.' });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({ enabled: false, note: 'held back', description: 'Mid-tier model from OpenAI.' });
    expect((await list('/api/players')).some((p) => p.repo === 'openai-gpt-6-1-terra')).toBe(false);
    expect(await (await call('GET', '/api/admin/players/openai-gpt-6-1-terra')).json()).toMatchObject({ enabled: false });

    expect((await call('DELETE', '/api/admin/players/openai-gpt-6-1-terra')).status).toBe(204);
    expect((await call('DELETE', '/api/admin/players/openai-gpt-6-1-terra')).status).toBe(404);
    expect((await call('PATCH', '/api/admin/players/openai-gpt-6-1-terra', { enabled: true })).status).toBe(404);
    expect((await call('GET', '/api/admin/players/openai-gpt-6-1-terra')).status).toBe(404);
    expect((await call('GET', '/api/admin/players/Not_A_Repo')).status).toBe(404);
    expect((await call('PUT', '/api/admin/players/minimax-m4', {})).status).toBe(405);
    expect((await call('PUT', '/api/admin/players', {})).status).toBe(405);
  });

  it('takes a model on a custom endpoint as a player too: one list of every model that can play', async () => {
    const made = await call('POST', '/api/admin/players', { ...NEW, model: 'custom-lab/llama-4', label: 'Llama 4 (lab)', vendor: 'Lab' });
    expect(made.status).toBe(201);
    expect(await made.json()).toMatchObject({ model: 'custom-lab/llama-4', repo: 'custom-lab-llama-4' });
  });

  it('refuses a malformed player', async () => {
    for (const [body, error] of [
      [{ ...NEW, model: 'no-slash' }, /catalogue id/],
      [{ ...NEW, tier: 'legendary' }, /tier/],
      [{ ...NEW, label: '' }, /label/],
      [{ ...NEW, instructions: 'play aggressively' }, /unknown field "instructions"/],
      [[], /JSON object/],
    ] as const) {
      const response = await call('POST', '/api/admin/players', body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(((await response.json()) as { error: string }).error).toMatch(error);
    }
    expect((await call('PATCH', '/api/admin/players/minimax-m4', {})).status).toBe(400);
    expect((await call('PATCH', '/api/admin/players/minimax-m4', { enabled: 'yes' })).status).toBe(400);
  });

  it('parses bodies', () => {
    expect(parseCreatePlayer({ ...NEW, enabled: false, note: ' x ' })).toEqual({ ...NEW, enabled: false, note: 'x', description: null, narrate: false, effort: null });
    expect(parseCreatePlayer({ ...NEW, narrate: true }).narrate).toBe(true);
    expect(parseUpdatePlayer({ narrate: false })).toEqual({ narrate: false });
    expect(parseCreatePlayer({ ...NEW, effort: 'low' }).effort).toBe('low');
    expect(() => parseCreatePlayer({ ...NEW, effort: 'extreme' })).toThrow(/effort: one of low, medium, high/);
    expect(() => parseUpdatePlayer({ narrate: 'yes' })).toThrow(/narrate: true or false/);
    expect(parseCreatePlayer({ ...NEW, description: 'Cheap.' }).description).toBe('Cheap.');
    expect(parseUpdatePlayer({ label: 'L', vendor: 'V', tier: 'mid', note: null })).toEqual({ label: 'L', vendor: 'V', tier: 'mid', note: null });
    expect(parseUpdatePlayer({ description: ' A line. ' })).toEqual({ description: 'A line.' });
    expect(parseUpdatePlayer({ description: null })).toEqual({ description: null });
    expect(() => parseUpdatePlayer({ description: 'x'.repeat(201) })).toThrow(/description/);
    expect(() => parseUpdatePlayer({ model: 'a/b' })).toThrow(/unknown field/);
  });
});

describe('side names', () => {
  it('names a model\'s side by its player\'s label when the name typed says nothing more, when the match starts', async () => {
    const plain = await create({ factions: [{ name: 'Claude Haiku 5-5', adapter: 'devbox', model: 'anthropic/claude-haiku-5.5' }, { name: 'Blue', adapter: 'devbox', model: 'anthropic/claude-opus-5.5' }, { name: 'Red', adapter: 'scripted' }] });
    expect((await info(plain.id)).factions.map((f) => f.name)).toEqual(['Claude Haiku 5.5', 'Claude Opus 5.5', 'Red']);
    // A name of its own stands, as does any side whose model is not a listed player.
    const own = await create({ factions: [{ name: 'The Swarm', adapter: 'devbox', model: 'anthropic/claude-sonnet-5.5' }, { name: 'Claude Test', adapter: 'devbox', model: 'anthropic/claude-test' }] });
    expect((await info(own.id)).factions.map((f) => f.name)).toEqual(['The Swarm', 'Claude Test']);
  });
});
