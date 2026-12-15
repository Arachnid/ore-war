// GET /api/admin/suggestions: pairs of enabled players, from the finished matches in the database.
import { afterEach, describe, expect, it } from 'vitest';
import type { SuggestionsPage } from '../../src/server/suggest';
import { BASE, E, app, asAdmin, cleanUp } from './helpers';

afterEach(async () => { await E.DB.exec('DELETE FROM matches'); await cleanUp(); });

const ask = async (headers?: Record<string, string>) => app.fetch(new Request(`${BASE}/api/admin/suggestions`, { headers: headers ?? await asAdmin() }));

describe('match suggestions', () => {
  it('pairs the enabled players, with head-to-head from finished matches, for the admin only', async () => {
    const insert = E.DB.prepare("INSERT INTO matches (id, created, finished, status, map, seed, factions, stop_token_hash) VALUES (?, 1, ?, ?, 'faultline', 1, ?, 'h')");
    const f = (a: string, b: string) => JSON.stringify([{ name: 'red', adapter: 'devbox', model: a, place: 0 }, { name: 'blue', adapter: 'devbox', model: b, place: 1 }]);
    await E.DB.batch([
      insert.bind('aaaaaaaaaaaaaaa1', Date.now() - 3 * 86_400_000, 'done', f('anthropic/claude-opus-5.5', 'openai/gpt-5.5')),
      insert.bind('aaaaaaaaaaaaaaa2', Date.now() - 2 * 86_400_000, 'done', f('anthropic/claude-opus-5.5', 'openai/gpt-5.5')),
      insert.bind('aaaaaaaaaaaaaaa3', null, 'running', f('openai/gpt-5.5', 'anthropic/claude-opus-5.5')),
    ]);
    const res = await ask();
    expect(res.status).toBe(200);
    const page = await res.json() as SuggestionsPage;
    expect(page.suggestions.length).toBeGreaterThan(3);
    expect(page.suggestions.every((s) => !s.a.startsWith('z-ai/') && !s.b.startsWith('z-ai/'))).toBe(true); // GLM is held back
    const pair = page.suggestions.find((s) => [s.a, s.b].sort().join() === 'anthropic/claude-opus-5.5,openai/gpt-5.5');
    if (pair) expect(pair.met).toBe(2);
    expect(page.suggestions[0].reasons[0]).toBe('Never met');
    expect((await ask({})).status).toBe(401);
    expect((await app.fetch(new Request(`${BASE}/api/admin/suggestions`, { method: 'POST', headers: await asAdmin() }))).status).toBe(405);
  });
});

describe('who is the admin', () => {
  it('answers the admin, signed in through Access, and refuses anyone else', async () => {
    const me = async (init: RequestInit = {}) => app.fetch(new Request(`${BASE}/api/admin/me`, init));
    const res = await me({ headers: await asAdmin() });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ admin: true });
    expect((await me()).status).toBe(401);
    expect((await me({ method: 'POST', headers: await asAdmin() })).status).toBe(405);
  });
});
