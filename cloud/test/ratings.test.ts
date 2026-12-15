import { afterEach, describe, expect, it } from 'vitest';
import type { MatchInfo } from '../../src/server/api';
import type { MatchRatingsPage, ModelRatingPage, RatingsPage } from '../../src/server/ratings';
import { E, cleanUp, create, get, info, post, push, until } from './helpers';

afterEach(cleanUp);

const OPUS = { name: 'Red', adapter: 'devbox', model: 'anthropic/opus' };
const SONNET = { name: 'Blue', adapter: 'devbox', model: 'anthropic/sonnet' };
const SCRIPTED = { name: 'Grey', adapter: 'scripted' };
type Faction = { name: string; model?: string };

/** Plays a match to its end with the given places; the runner reports each model under its dated name. */
async function played(factions: Faction[], places: number[], over: Record<string, unknown> = {}, result: Record<string, unknown> = {}): Promise<MatchInfo> {
  const made = await create({ factions, ...over });
  const models = factions.map((f) => (f.model ? `claude-${f.model.split('/').pop()}-5` : 'scripted'));
  const spend = factions.map((f, i) => ({ name: f.name, model: models[i], usd: 0.1, usage: { calls: 10, input: 1000, cacheRead: 0, cacheWrite: 0, output: 100 } }));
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
  it('a finished public single match between models is rated, a match stopped at its spend cap too, and moves the table', async () => {
    const won = await played([OPUS, SONNET], [0, 1]);
    const four = await played([SONNET, OPUS], [1, 0]);
    const capped = await played([OPUS, SONNET], [1, 0], {}, { stopped: 'spend-cap' });
    expect([won.rated, four.rated, capped.rated]).toEqual([true, true, true]);
    expect(await Promise.all([won, four, capped].map((m) => ratedColumn(m.id)))).toEqual([1, 1, 1]);
    // One with a scripted side is a test or a demo: not rated, though the tentative line still plays it.
    const demo = await played([OPUS, SCRIPTED], [0, 1]);
    expect(demo.rated).toBe(false);
    const live = await create({ factions: [OPUS, SONNET] });
    expect((await info(live.id)).rated).toBe(true); // may count, once it ends

    const response = await get('/api/ratings');
    expect(response.headers.get('cache-control')).toBe('public, max-age=60');
    const table = (await response.json()) as RatingsPage;
    expect(table.matches).toBe(3);
    expect(table.models.map((m) => [m.model, m.wins, m.draws, m.losses])).toEqual([['claude-opus-5', 2, 0, 1], ['claude-sonnet-5', 1, 0, 2]]);
    expect(table.unranked).toEqual([]); // ranked now, so not listed again below
    expect((await page<MatchRatingsPage>(`/api/matches/${won.id}/ratings`)).changes.length).toBeGreaterThan(0);

    // One of its matches has a cut: the page names it, so the list can mark it.
    await E.DB.prepare("UPDATE matches SET commentary = 'done', shots_key = 'replays/x.shots.json' WHERE id = ?").bind(four.id).run();
    const opus = await page<ModelRatingPage>('/api/ratings/model?name=claude-opus-5');
    expect(opus.commentated).toEqual([four.id]);
    expect([opus.model?.model, opus.position]).toEqual(['claude-opus-5', 1]);
    expect(opus.matches.map((c) => [c.match, c.result])).toEqual([[demo.id, 'won'], [capped.id, 'lost'], [four.id, 'won'], [won.id, 'won']]);
    // What it spent, over its finished matches: the model page shows it per match.
    expect(opus.spend).toEqual({ matches: 4, calls: 40, input: 4000, output: 400, usd: expect.closeTo(0.4), priced: 4, ms: 0, timed: 0 }); // these rows recorded no model time
  });

  it('a match stopped by hand is not rated', async () => {
    const stopped = await played([OPUS, SONNET], [0, 1], {}, { stopped: 'stop-requested' });
    expect(stopped.rated).toBe(false);
    expect(await ratedColumn(stopped.id)).toBe(0);
  });

  it('a void match has no places, is not rated, says why, and is not in the tentative line', async () => {
    const why = "Void: Red's first wake-up failed.";
    const v = await played([OPUS, SONNET], [1, 0], {}, { ticks: 1, stopped: 'harness-failed', void: why });
    expect(v.void).toBe(why);
    expect(v.factions.map((f) => f.place)).toEqual([null, null]);
    expect(v.rated).toBe(false);
    const row = await E.DB.prepare('SELECT void_reason FROM matches WHERE id = ?').bind(v.id).first<{ void_reason: string | null }>();
    expect(row!.void_reason).toBe(why);
    const listed = ((await page<{ matches: MatchInfo[] }>('/api/matches')).matches).find((m) => m.id === v.id)!;
    expect([listed.void, listed.factions.map((f) => f.place)]).toEqual([why, [null, null]]);
    expect((await page<RatingsPage>('/api/ratings')).unranked).toEqual([]);
    const ok = await played([OPUS, SONNET], [0, 1]);
    expect(ok.void ?? null).toBeNull();
  });

  it('a match voided after it finished (its row marked by hand) counts in neither table', async () => {
    const later = await played([OPUS, SONNET], [0, 1]);
    expect(await page<RatingsPage>('/api/ratings')).toMatchObject({ matches: 1 });
    await E.DB.prepare("UPDATE matches SET void_reason = 'Void: Blue barely answered.' WHERE id = ?").bind(later.id).run();
    expect(await page<RatingsPage>('/api/ratings')).toMatchObject({ matches: 0, models: [], unranked: [] });
  });

  it('a private match, or one still running, is not in the tentative line', async () => {
    await played([OPUS, SONNET], [0, 1], { public: false });
    await create({ factions: [OPUS, SONNET] });
    expect((await page<RatingsPage>('/api/ratings')).unranked).toEqual([]);
  });

  it('a player has a page before it plays: its name and a line about it', async () => {
    const luna = await page<ModelRatingPage>(`/api/ratings/model?name=${encodeURIComponent('openai/gpt-6-luna')}`);
    expect(luna).toMatchObject({ model: null, tentative: null, matches: [], player: { label: 'GPT-6 Luna', description: 'Low-cost model from OpenAI.' } });
    const fable = await page<ModelRatingPage>(`/api/ratings/model?name=${encodeURIComponent('anthropic/claude-fable-5.2')}`);
    expect(fable.player!.description).toBe('Frontier model from Anthropic.');
  });

  it('a row marked rated after it ended (as the 14 December matches were) counts', async () => {
    const old = await played([OPUS, SONNET], [0, 1], { public: false });
    expect(await ratedColumn(old.id)).toBe(0);
    await E.DB.prepare('UPDATE matches SET rated = 1 WHERE id = ?').bind(old.id).run();
    expect((await info(old.id)).rated).toBe(true);
    expect(await page<RatingsPage>('/api/ratings')).toMatchObject({ matches: 1 });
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
