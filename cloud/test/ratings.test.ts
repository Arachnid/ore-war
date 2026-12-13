import { afterEach, describe, expect, it } from 'vitest';
import type { MatchInfo } from '../../src/server/api';
import { rateAll, type MatchRatingsPage, type ModelRatingPage, type RatingsPage } from '../../src/server/ratings';
import { E, KEY, cleanUp, create, get, info, post, push, until } from './helpers';

afterEach(cleanUp);

const OPUS = { name: 'Red', adapter: 'anthropic', model: 'opus', apiKey: KEY };
const SONNET = { name: 'Blue', adapter: 'anthropic', model: 'sonnet', apiKey: KEY };
const SCRIPTED = { name: 'Grey', adapter: 'scripted' };
type Faction = { name: string; model?: string; baseUrl?: string };

/** Plays a match to its end with the given places; the runner reports each model under its dated name. */
async function played(factions: Faction[], places: number[], over: Record<string, unknown> = {}, result: Record<string, unknown> = {}): Promise<MatchInfo> {
  const made = await create({ factions, ...over });
  const models = factions.map((f) => (f.model ? `claude-${f.model}-5` : 'scripted'));
  const spend = factions.map((f, i) => ({ name: f.name, model: models[i], usd: 0.1 }));
  await push(made.id, [
    { type: 'lines', lines: [{ k: 'header', version: 2, seed: 7, factions: factions.map((f, i) => ({ name: f.name, site: i, model: models[i] })) }] },
    { type: 'lines', lines: [{ k: 'end', tick: 50, places }] },
    { type: 'status', phase: 'done', tick: 50, tickCap: 300, spend, spendUsd: 0.2, result: { ticks: 50, places, skippedWakeUps: 0, ...result } },
  ]);
  return until(() => info(made.id), (m) => m.status === 'done', 'the match to finish');
}
const ratedColumn = async (id: string) => (await E.DB.prepare('SELECT rated FROM matches WHERE id = ?').bind(id).first<{ rated: number }>())!.rated;
const page = async <T>(path: string): Promise<T> => (await (await get(path)).json()) as T;

describe('model ratings', () => {
  it('rates finished matches by the models the runner reported, and serves the table, a model and a match', async () => {
    expect(await page<RatingsPage>('/api/ratings')).toEqual({ models: [], matches: 0 });

    const first = await played([OPUS, SONNET], [0, 1]);
    expect(first.rated).toBe(true);
    expect(await ratedColumn(first.id)).toBe(1);
    const second = await played([SONNET, OPUS, SCRIPTED], [1, 0, 2]);
    const drawn = await played([OPUS, SCRIPTED], [0, 0]);

    const response = await get('/api/ratings');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('public, max-age=60');
    const table = (await response.json()) as RatingsPage;
    expect(table.matches).toBe(3);
    expect(table.models.map((m) => m.model)).toEqual(['claude-opus-5', 'claude-sonnet-5', 'scripted']);
    expect(table.models[0]).toMatchObject({ matches: 3, wins: 2, draws: 1, losses: 0, lastPlayed: drawn.finished });
    expect(table.models[0].rating).toBeGreaterThan(1000);

    // The same sum as the shared code makes of the same matches.
    const expected = rateAll([first, second, drawn].map((m) => ({ id: m.id, finished: m.finished!, factions: m.factions })));
    expect(table.models).toEqual(expected.table);

    const sonnet = await page<ModelRatingPage>('/api/ratings/model?name=claude-sonnet-5');
    expect(sonnet).toMatchObject({ position: 2, model: { model: 'claude-sonnet-5', matches: 2, losses: 2 } });
    expect(sonnet.history.map((c) => c.match)).toEqual([second.id, first.id]);
    expect(sonnet.history[0]).toMatchObject({ factions: ['Blue'], place: 1, opponents: ['claude-opus-5', 'scripted'] });

    const changes = await page<MatchRatingsPage>(`/api/matches/${second.id}/ratings`);
    expect(changes.changes.map((c) => [c.model, c.place])).toEqual([['claude-sonnet-5', 1], ['claude-opus-5', 0], ['scripted', 2]]);
    expect(changes.changes[1].after).toBeGreaterThan(changes.changes[1].before);
  });

  it('does not rate a private match, one with a base URL of its own, or one that was stopped by hand', async () => {
    const hidden = await played([OPUS, SONNET], [0, 1], { public: false });
    const own = await played([{ ...OPUS, baseUrl: 'https://models.example.com/v1' }, SONNET], [0, 1]);
    const stopped = await played([OPUS, SONNET], [0, 1], {}, { stopped: 'stop-requested' });
    const capped = await played([OPUS, SONNET], [1, 0], {}, { stopped: 'spend-cap' });
    expect([hidden.rated, own.rated, stopped.rated, capped.rated]).toEqual([false, false, false, true]);
    expect(await Promise.all([hidden, own, stopped, capped].map((m) => ratedColumn(m.id)))).toEqual([0, 0, 0, 1]);

    const table = await page<RatingsPage>('/api/ratings');
    expect(table.matches).toBe(1);
    expect(table.models.map((m) => m.model)).toEqual(['claude-sonnet-5', 'claude-opus-5']);
    expect(await page<MatchRatingsPage>(`/api/matches/${stopped.id}/ratings`)).toEqual({ changes: [] });
    expect((await page<MatchRatingsPage>(`/api/matches/${capped.id}/ratings`)).changes).toHaveLength(2);
  });

  it('says while a match is live whether it can still count, and a failed match never does', async () => {
    const made = await create({ factions: [OPUS, SONNET] });
    expect((await info(made.id)).rated).toBe(true);
    expect((await post(`/api/matches/${made.id}/stop`, {}, { authorization: `Bearer ${made.stopToken}` })).status).toBe(202);
    expect((await info(made.id)).rated).toBe(false);

    const failing = await create({ factions: [OPUS, SCRIPTED] });
    expect((await info(failing.id)).rated).toBe(true);
    await push(failing.id, [{ type: 'error', fatal: true, message: 'the model could not be used' }, { type: 'status', phase: 'failed', tick: 0, tickCap: 300, spend: [], spendUsd: 0, message: 'the model could not be used' }]);
    const failed = await until(() => info(failing.id), (m) => m.status === 'failed', 'the match to fail');
    expect(failed.rated).toBe(false);
    expect(await ratedColumn(failing.id)).toBe(0);
    expect(await page<RatingsPage>('/api/ratings')).toEqual({ models: [], matches: 0 });
  });

  it('a mirror match is kept as rated but moves nothing', async () => {
    const mirror = await played([OPUS, { ...OPUS, name: 'Blue' }], [0, 1]);
    expect(mirror.rated).toBe(true);
    expect(await page<RatingsPage>('/api/ratings')).toEqual({ models: [], matches: 0 });
    expect(await page<MatchRatingsPage>(`/api/matches/${mirror.id}/ratings`)).toEqual({ changes: [] });
  });

  it('answers the wrong questions plainly', async () => {
    expect((await get('/api/ratings/model')).status).toBe(400);
    expect((await get(`/api/ratings/model?name=${'x'.repeat(121)}`)).status).toBe(400);
    expect((await get('/api/ratings/model?name=nobody')).status).toBe(404);
    expect((await get('/api/ratings/other')).status).toBe(404);
    expect((await post('/api/ratings', {})).status).toBe(405);
    expect((await get('/api/matches/aaaaaaaaaaaaaaaa/ratings')).status).toBe(404);
    const made = await create();
    expect((await post(`/api/matches/${made.id}/ratings`, {})).status).toBe(405);
    expect(await page<MatchRatingsPage>(`/api/matches/${made.id}/ratings`)).toEqual({ changes: [] });
  });
});
