// Rated series on the hosted app: the owner uploads one, it is kept and listed, and its pairs count towards the ratings.
import { afterEach, describe, expect, it } from 'vitest';
import type { MatchRatingsPage, ModelRatingPage, RatingsPage } from '../../src/server/ratings';
import { SERIES, schedule, summarise, type CreateSeriesResponse, type SeriesFile, type SeriesGame, type SeriesInfo, type SeriesListPage } from '../../src/server/series';
import { BASE, E, accessToken, app, asAdmin, forgersKey, cleanUp, get, post } from './helpers';

const made: string[] = [];
afterEach(async () => {
  await cleanUp();
  for (const id of made.splice(0)) await E.DB.prepare('DELETE FROM series WHERE id = ?').bind(id).run();
});

const MAPS = ['faultline', 'highlands'];
/** A full schedule in which the first setup wins `wins` games and the rest are draws. */
function games(wins: number, lose = false): SeriesGame[] {
  return schedule(MAPS.length).map((f, i): SeriesGame => {
    const won = i < wins;
    return { map: MAPS[f.map], seed: f.seed, site: f.site, ticks: won ? 900 : 6000, result: won ? (lose ? -1 : 1) : 0, hp: won ? (lose ? [0, 400] : [400, 0]) : [400, 400], killedAt: won ? 900 : -1 };
  });
}
const HEAD = { maps: MAPS, seeds: SERIES.seeds, firstSeed: 1, ticks: 6000, rules: {} };
const ENTRIES = [
  { id: 'opus#1', model: 'opus', prep: 'prep-1.json', hash: 'a'.repeat(64) }, { id: 'opus#2', model: 'opus', prep: 'prep-2.json' },
  { id: 'sonnet#1', model: 'sonnet', prep: 'prep-1.json' }, { id: 'examples#1', model: 'examples', prep: 'examples' },
];
/** opus#1 beats sonnet, opus#2 is not separated from it, sonnet loses to the examples, and opus's two preps play each other. */
const file = (): SeriesFile => summarise(ENTRIES, [
  { a: 'opus#1', b: 'sonnet#1', games: games(30) },
  { a: 'opus#2', b: 'sonnet#1', games: games(4) },
  { a: 'sonnet#1', b: 'examples#1', games: games(32, true) },
  { a: 'opus#1', b: 'opus#2', games: games(32) },
], HEAD);
/** As the admin, signed in through Access, unless `headers` say otherwise. */
async function upload(body: unknown = file(), headers: Record<string, string> = {}): Promise<Response> {
  const response = await post('/api/admin/series', body, headers);
  if (response.status === 201) made.push(((await response.clone().json()) as CreateSeriesResponse).id);
  return response;
}
const page = async <T>(path: string): Promise<T> => (await (await get(path)).json()) as T;
const send = (method: string, path: string, headers: Record<string, string> = {}) => app.fetch(new Request(`${BASE}${path}`, { method, headers }));

describe('rated series', () => {
  it('only the admin can add one, and not at the public address', async () => {
    const other = await forgersKey();
    for (const token of ['', 'not-a-token', await accessToken({}, other), await accessToken({ aud: 'another-app' }), await accessToken({ exp: Math.floor(Date.now() / 1000) - 60 })]) {
      const refused = await upload(file(), { 'cf-access-jwt-assertion': token });
      expect(refused.status, token).toBe(401);
    }
    const old = await post('/api/series', file(), await asAdmin());
    expect([old.status, ((await old.json()) as { error: string }).error]).toEqual([405, 'a series is added by the admin, at /api/admin/series']);
    expect(await page<SeriesListPage>('/api/series')).toEqual({ series: [] });
  });

  it('keeps an uploaded series, lists it, and serves its summary and its file', async () => {
    const response = await upload();
    expect(response.status).toBe(201);
    const { id, url, rated } = (await response.json()) as CreateSeriesResponse;
    expect(id).toMatch(/^[a-z0-9]{16}$/);
    expect(url).toBe(`/api/series/${id}`);
    expect(rated).toBe(3); // the pair of opus's own preps does not count

    const one = await page<SeriesInfo>(url);
    expect(one).toMatchObject({ id, fileUrl: `/api/series/${id}/file`, summary: { maps: MAPS, games: 32, ticks: 6000 } });
    expect(one.created).toBeGreaterThan(0);
    expect(one.summary.pairs.map((p) => [p.a, p.b, p.verdict, p.rated])).toEqual([
      ['opus#1', 'sonnet#1', 'ahead', true], ['opus#2', 'sonnet#1', 'even', true], ['sonnet#1', 'examples#1', 'behind', true], ['opus#1', 'opus#2', 'ahead', false],
    ]);
    expect(one.summary.pairs[0]).toMatchObject({ n: 32, wins: 30, draws: 2, losses: 0 });
    expect((one.summary.pairs[0] as Record<string, unknown>).games).toBeUndefined();
    expect(one.summary.models.map((m) => `${m.a} v ${m.b}`)).toEqual(['opus v sonnet', 'sonnet v examples']);

    expect((await page<SeriesListPage>('/api/series')).series).toEqual([one]);
    const whole = await get(`/api/series/${id}/file`);
    expect(whole.headers.get('content-type')).toBe('application/json');
    expect(await whole.json()).toEqual(file());
  });

  it('counts each rated pair once towards the model ratings', async () => {
    expect(await page<RatingsPage>('/api/ratings')).toMatchObject({ models: [], matches: 0 });
    const { id } = (await (await upload()).json()) as CreateSeriesResponse;

    const table = await page<RatingsPage>('/api/ratings');
    expect(table.matches).toBe(3);
    expect(table.models.map((m) => [m.model, m.matches, m.wins, m.draws, m.losses])).toEqual([['opus', 2, 1, 1, 0], ['examples', 1, 1, 0, 0], ['sonnet', 3, 0, 1, 2]]);

    const changes = await page<MatchRatingsPage>(`/api/series/${id}/ratings`);
    expect(changes.changes.map((c) => [c.match, c.series, c.model, c.factions, c.place])).toEqual([
      [`${id}.1`, id, 'opus', ['opus#1'], 0], [`${id}.1`, id, 'sonnet', ['sonnet#1'], 1],
      [`${id}.2`, id, 'opus', ['opus#2'], 0], [`${id}.2`, id, 'sonnet', ['sonnet#1'], 0],
      [`${id}.3`, id, 'sonnet', ['sonnet#1'], 1], [`${id}.3`, id, 'examples', ['examples#1'], 0],
    ]);
    const opus = await page<ModelRatingPage>('/api/ratings/model?name=opus');
    expect(opus.history.map((c) => c.series)).toEqual([id, id]);
    expect(opus.model!.rating).toBeGreaterThan(1000);

    // Removing the series takes its results out again; only the admin can.
    expect((await send('DELETE', `/api/admin/series/${id}`)).status).toBe(401);
    expect((await send('DELETE', `/api/series/${id}`, await asAdmin())).status).toBe(405);
    expect((await page<RatingsPage>('/api/ratings')).matches).toBe(3);
    const gone = await send('DELETE', `/api/admin/series/${id}`, await asAdmin());
    expect(gone.status).toBe(200);
    expect(await page<RatingsPage>('/api/ratings')).toMatchObject({ models: [], matches: 0 });
    expect((await get(`/api/series/${id}`)).status).toBe(404);
    expect(await E.REPLAYS.get(`series/${id}.json`)).toBeNull();
  });

  it('works every figure out again from the games, whatever the upload claims', async () => {
    const lie = file();
    lie.pairs[1] = { ...lie.pairs[1], verdict: 'ahead', wins: 32, score: 1 };
    lie.models = [];
    const { id } = (await (await upload(lie)).json()) as CreateSeriesResponse;
    const kept = await page<SeriesInfo>(`/api/series/${id}`);
    expect(kept.summary.pairs[1]).toMatchObject({ verdict: 'even', wins: 4 });
    expect(kept.summary.models.length).toBe(2);
  });

  it('a series too thin to rate is kept and counts for nothing', async () => {
    const thin = summarise(ENTRIES, [{ a: 'opus#1', b: 'sonnet#1', games: games(32).slice(0, 8) }], { ...HEAD, seeds: 4 });
    const response = await upload(thin);
    expect(((await response.json()) as CreateSeriesResponse).rated).toBe(0);
    expect(await page<RatingsPage>('/api/ratings')).toMatchObject({ models: [], matches: 0 });
  });

  it('refuses what is not a series, and other methods and addresses', async () => {
    const refused = async (body: unknown, why: RegExp | string) => {
      const response = await upload(body);
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: string }).error).toMatch(why);
    };
    await refused('not json', /JSON/);
    await refused({ version: 2 }, 'series: version must be 1');
    await refused({ ...file(), entries: [ENTRIES[0]] }, 'series: entries must be a list of 2 to 40');
    const wrong = file();
    wrong.pairs[0].games[0] = { ...wrong.pairs[0].games[0], result: -1 };
    await refused(wrong, 'pairs[0].games[0].result does not follow from its hit points');
    expect((await send('PUT', '/api/series')).status).toBe(405);
    expect((await get('/api/series/nope')).status).toBe(404);
    expect((await get('/api/series/abcdefgh12345678')).status).toBe(404);
    const { id } = (await (await upload()).json()) as CreateSeriesResponse;
    expect((await send('POST', `/api/series/${id}`)).status).toBe(405);
    expect((await send('DELETE', `/api/series/${id}/file`, await asAdmin())).status).toBe(405);
    expect((await send('GET', `/api/admin/series/${id}`, await asAdmin())).status).toBe(405);
    expect((await send('GET', '/api/admin/series', await asAdmin())).status).toBe(405);
    expect((await send('DELETE', '/api/admin/series/abcdefgh12345678', await asAdmin())).status).toBe(404);
    expect((await get(`/api/series/${id}/games`)).status).toBe(404);
    expect((await get(`/api/series/${id}/a/b`)).status).toBe(404);
    await E.REPLAYS.delete(`series/${id}.json`);
    expect((await get(`/api/series/${id}/file`)).status).toBe(404);
  });
});
