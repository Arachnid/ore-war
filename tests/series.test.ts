// A rated series as data (src/server/series.ts): reading an uploaded one, what counts towards the ratings, and
// publishing one to a hosted site (`arena publish`, the local stand-in's /api/series).
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHosted, type Hosted } from '../scripts/dev-hosted';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { ACCESS_ID_ENV, ACCESS_SECRET_ENV, main } from '../src/cli';
import { rateAll, seriesMatches, seriesRatingsPage, type MatchRatingsPage, type RatingsPage } from '../src/server/ratings';
import {
  SERIES, SERIES_ID, SERIES_LIMITS, gameScore, parseSeries, schedule, tally, seriesFilePath, seriesListPath, seriesPath, summarise, summaryOf,
  type CreateSeriesResponse, type SeriesFile, type SeriesGame, type SeriesInfo, type SeriesListPage,
} from '../src/server/series';

const MAPS = ['faultline', 'highlands'];
/** A full schedule in which the first setup wins `wins` games (`lose`: loses them) and the rest are draws. */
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
const file = (): SeriesFile => summarise(ENTRIES, [
  { a: 'opus#1', b: 'sonnet#1', games: games(30) },
  { a: 'opus#2', b: 'sonnet#1', games: games(4) },
  { a: 'sonnet#1', b: 'examples#1', games: games(32, true) },
  { a: 'opus#1', b: 'opus#2', games: games(32) },
], HEAD);
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe('reading an uploaded series', () => {
  it('returns the same file for one that is sound, with or without its sums', () => {
    const s = file();
    expect(parseSeries(copy(s))).toEqual(s);
    const bare = { version: 1, ...HEAD, entries: ENTRIES, pairs: s.pairs.map(({ a, b, games }) => ({ a, b, games })) };
    expect(parseSeries(copy(bare))).toEqual(s);
    const { rules: _rules, ...noRules } = bare;
    expect(parseSeries(copy(noRules)).rules).toEqual({});
  });

  it('takes nothing but the games on trust', () => {
    const lie = copy(file());
    lie.pairs[1] = { ...lie.pairs[1], verdict: 'ahead', wins: 32, score: 1 };
    lie.entries[0] = { ...lie.entries[0], wins: 0 };
    lie.games = 7;
    expect(parseSeries(lie)).toEqual(file());
  });

  it('says what is wrong with one that is not', () => {
    const bad = (change: (s: any) => void, why: string) => { const s = copy(file()) as any; change(s); expect(() => parseSeries(s)).toThrow(`series: ${why}`); };
    expect(() => parseSeries(null)).toThrow('series: the body must be an object');
    expect(() => parseSeries([])).toThrow('series: the body must be an object');
    bad((s) => { s.version = 2; }, 'version must be 1');
    bad((s) => { s.maps = []; }, 'maps must be a list of 1 to 8');
    bad((s) => { s.maps = ['a', 'a']; }, 'maps must not repeat');
    bad((s) => { s.maps[0] = ''; }, 'maps[0] must be 1 to 120 characters of text');
    bad((s) => { s.maps[0] = 'a\nb'; }, 'maps[0] must be 1 to 120 characters of text');
    bad((s) => { s.seeds = 0; }, 'seeds must be a whole number from 1 to 400');
    bad((s) => { s.firstSeed = -1; }, 'firstSeed must be a whole number');
    bad((s) => { s.ticks = 1.5; }, 'ticks must be a whole number');
    bad((s) => { s.rules = []; }, 'rules must be an object');
    bad((s) => { s.rules = { note: 'x'.repeat(2000) }; }, 'rules is too long');
    bad((s) => { s.entries = 'all'; }, 'entries must be a list of 2 to 40');
    bad((s) => { s.entries[0] = 3; }, 'entries[0] must be an object');
    bad((s) => { s.entries[0].hash = 'abc'; }, 'entries[0].hash must be a SHA-256 in hex');
    bad((s) => { s.entries[1].model = 'x'.repeat(SERIES_LIMITS.text + 1); }, 'entries[1].model must be');
    bad((s) => { s.entries[1].id = s.entries[0].id; }, 'entry ids must not repeat');
    bad((s) => { s.pairs = []; }, 'pairs must be a list of 1 to 400');
    bad((s) => { s.pairs[0].b = 'nobody#1'; }, 'pairs[0] must name two different entries');
    bad((s) => { s.pairs[0].b = s.pairs[0].a; }, 'pairs[0] must name two different entries');
    bad((s) => { s.pairs[0].games = []; }, 'pairs[0].games must be a list of 1 to 400');
    bad((s) => { s.pairs[0].games[3].map = 'elsewhere'; }, 'pairs[0].games[3].map is not one of the series\' maps');
    bad((s) => { s.pairs[0].games[3].hp = [400]; }, 'pairs[0].games[3].hp must be a list of 2 to 2');
    bad((s) => { s.pairs[0].games[3].hp = [400, -1]; }, 'pairs[0].games[3].hp must be a whole number');
    bad((s) => { s.pairs[0].games[3].result = 2; }, 'pairs[0].games[3].result must be a whole number from -1 to 1');
    bad((s) => { s.pairs[0].games[3].result = 0; }, 'pairs[0].games[3].result does not follow from its hit points');
    bad((s) => { s.pairs[0].games[3].site = 2; }, 'pairs[0].games[3].site must be');
    bad((s) => { s.pairs[0].games[3].ticks = 6001; }, 'pairs[0].games[3].ticks must be');
    bad((s) => { s.pairs[0].games[3].killedAt = -2; }, 'pairs[0].games[3].killedAt must be');
    bad((s) => { s.pairs[0].games[1] = s.pairs[0].games[0]; }, 'pairs[0]: games (map, seed and site) must not repeat');
    bad((s) => { s.pairs[1] = { ...s.pairs[0], a: s.pairs[0].b, b: s.pairs[0].a }; }, 'pairs must not repeat');
  });
});

describe('games decided by the tiebreak', () => {
  const at = (result: 1 | 0 | -1, destroyed?: [number, number]) => ({ result, hp: [1000, 1000] as [number, number], killedAt: -1, ...(destroyed ? { destroyed } : {}) });
  it('a tiebreak win scores less than a whole win, and a close one is a draw', () => {
    expect(SERIES.tiebreakWin).toBe(0.75);
    expect(gameScore(at(1, [2570, 1000]))).toBe(0.75);
    expect(gameScore(at(-1, [1000, 2570]))).toBe(0.25);
    expect(gameScore(at(-1, [2365, 2570]))).toBe(0.5);   // within 15%: Sonnet v Gemini, 86yu24nhpfchwrhc
    expect(gameScore(at(1))).toBe(0.5);                  // no values recorded: nothing to go on
    expect(gameScore({ result: 1, hp: [400, 0], killedAt: 900 })).toBe(1);
    expect(gameScore({ result: 1, hp: [700, 300], killedAt: -1 })).toBe(1);   // ahead on hit points: a whole win
    expect(gameScore(at(0, [5, 5]))).toBe(0.5);
  });
  it('the tally scores them so, from either side, and counts a close one as a draw', () => {
    const gs = [at(1, [2000, 1000]), at(1, [2000, 1900]), { result: 1 as const, hp: [400, 0] as [number, number], killedAt: 900 }];
    expect(tally(gs)).toMatchObject({ n: 3, wins: 2, draws: 1, losses: 0, score: 0.75 });
    expect(tally(gs, true)).toMatchObject({ wins: 0, draws: 1, losses: 2, score: 0.25 });
  });
  it('an uploaded series may hold a tiebreak game with equal hit points, and keeps its values', () => {
    const s = copy(file()) as any;
    s.pairs[0].games[31] = { ...s.pairs[0].games[31], result: 1, hp: [400, 400], killedAt: -1, destroyed: [900, 300] };
    const parsed = parseSeries(s);
    expect(parsed.pairs[0].games[31].destroyed).toEqual([900, 300]);
    expect(parsed.pairs[0].wins).toBe(31);
    const bad = copy(s); bad.pairs[0].games[31].destroyed = [1];
    expect(() => parseSeries(bad)).toThrow('pairs[0].games[31].destroyed must be a list of 2 to 2');
  });
});

describe('what a series adds to the ratings', () => {
  it('marks a pair as rated when it qualifies and its setups are from different models', () => {
    const summary = summaryOf(file());
    expect(summary.pairs.map((p) => p.rated)).toEqual([true, true, true, false]);
    expect((summary.pairs[0] as Record<string, unknown>).games).toBeUndefined();
    expect(summary.entries).toEqual(file().entries);
    const thin = summaryOf(summarise(ENTRIES, [{ a: 'opus#1', b: 'sonnet#1', games: games(32).slice(0, SERIES.minGames - 1) }], HEAD));
    expect(thin.pairs.map((p) => p.rated)).toEqual([false]);
  });

  it('turns each rated pair into one result: the setup ahead wins, an unseparated pair draws', () => {
    const rated = seriesMatches('s1', 5000, summaryOf(file()));
    expect(rated).toEqual([
      { id: 's1.1', series: 's1', finished: 5000, factions: [{ name: 'opus#1', model: 'opus', place: 0 }, { name: 'sonnet#1', model: 'sonnet', place: 1 }] },
      { id: 's1.2', series: 's1', finished: 5000, factions: [{ name: 'opus#2', model: 'opus', place: 0 }, { name: 'sonnet#1', model: 'sonnet', place: 0 }] },
      { id: 's1.3', series: 's1', finished: 5000, factions: [{ name: 'sonnet#1', model: 'sonnet', place: 1 }, { name: 'examples#1', model: 'examples', place: 0 }] },
    ]);
    const r = rateAll([...rated, { id: 'm1', finished: 100, factions: [{ name: 'Red', model: 'opus', place: 1 }, { name: 'Blue', model: 'sonnet', place: 0 }] }]);
    expect(r.changes.map((c) => [c.match, c.series])).toEqual([['m1', undefined], ['m1', undefined], ['s1.1', 's1'], ['s1.1', 's1'], ['s1.2', 's1'], ['s1.2', 's1'], ['s1.3', 's1'], ['s1.3', 's1']]);
    expect(r.table.find((m) => m.model === 'opus')).toMatchObject({ matches: 3, wins: 1, draws: 1, losses: 1 });
    expect(seriesRatingsPage(r, 's1').changes.length).toBe(6);
    expect(seriesRatingsPage(r, 'other').changes).toEqual([]);
    // A setup the entries do not list cannot be rated: the pair is skipped by the fold.
    const orphan = seriesMatches('s2', 1, { entries: [{ id: 'a#1', model: 'a' }], pairs: [{ a: 'a#1', b: 'ghost#1', verdict: 'ahead', rated: true }] });
    expect(orphan[0].factions[1].model).toBeNull();
    expect(rateAll(orphan).changes).toEqual([]);
  });

  it('names its addresses', () => {
    expect(seriesListPath).toBe('/api/series');
    expect(seriesPath('abc')).toBe('/api/series/abc');
    expect(seriesFilePath('abc')).toBe('/api/series/abc/file');
    expect(SERIES_ID.test('0123456789abcdef')).toBe(true);
  });
});

describe('arena publish', () => {
  let hosted: Hosted, dir: string, path: string;
  const cli = async (...argv: string[]): Promise<{ code: number; out: string }> => { const lines: string[] = []; const code = await main(argv, (l) => lines.push(l)); return { code, out: lines.join('\n') }; };
  const get = async <T>(p: string): Promise<T> => (await (await fetch(hosted.url + p)).json()) as T;
  /** A site that answers as Cloudflare Access does in front of the admin addresses: a redirect to its sign-in page
   *  unless the service token is the right one, and then what the stand-in answers. */
  let gate: http.Server, gated = '';
  const seen: Record<string, string | undefined>[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'arena-publish-'));
    path = join(dir, 'series.json');
    writeFileSync(path, JSON.stringify(file()));
    hosted = await startHosted({ port: 0, dist: join(dir, 'dist'), outDir: join(dir, 'hosted') });
    gate = http.createServer((req, res) => {
      seen.push({ id: req.headers['cf-access-client-id'] as string | undefined, secret: req.headers['cf-access-client-secret'] as string | undefined });
      if (req.headers['cf-access-client-secret'] !== 'right-secret') { req.resume(); res.writeHead(302, { location: 'https://team.cloudflareaccess.com/cdn-cgi/access/login' }); return res.end(); }
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c)).on('end', async () => {
        const r = await fetch(hosted.url + req.url, { method: req.method, headers: { 'content-type': 'application/json' }, body: Buffer.concat(chunks) });
        res.writeHead(r.status, { 'content-type': 'application/json' }); res.end(await r.text());
      });
    });
    await new Promise<void>((ok) => gate.listen(0, '127.0.0.1', ok));
    gated = `http://localhost:${(gate.address() as AddressInfo).port}`;
  });
  afterAll(async () => { await hosted.close(); gate.close(); delete process.env[ACCESS_ID_ENV]; delete process.env[ACCESS_SECRET_ENV]; });

  it('explains what it cannot send', async () => {
    expect((await cli('publish', path)).out).toContain('Usage:');
    expect((await cli('publish', join(dir, 'gone.json'), '--to', hosted.url)).out).toContain('no such series file');
    expect((await cli('publish', path, '--to', 'not an address')).out).toContain('--to must be the address of the site');
    expect((await cli('publish', path, '--to', 'http://ore.example')).out).toContain('--to must be an https address');
    const broken = join(dir, 'broken.json');
    writeFileSync(broken, '{"version":1}');
    expect((await cli('publish', broken, '--to', hosted.url)).out).toContain('is not a series file: series: maps must be');
    writeFileSync(broken, ' '.repeat(SERIES_LIMITS.bytes + 1));
    expect((await cli('publish', broken, '--to', hosted.url)).out).toContain('is larger than');
    // A site elsewhere is behind Access: without a service token there is nothing to send.
    expect((await cli('publish', path, '--to', 'https://ore.example')).out).toContain(`${ACCESS_ID_ENV} and ${ACCESS_SECRET_ENV} must hold a Cloudflare Access service token`);
    expect((await cli('publish', path, '--to', 'http://127.0.0.1:9')).out).toContain('could not reach http://127.0.0.1:9');
    process.env[ACCESS_ID_ENV] = 'client-id.access'; process.env[ACCESS_SECRET_ENV] = 'the-wrong-secret';
    const refused = await cli('publish', path, '--to', gated);
    expect(refused.code).toBe(1);
    expect(refused.out).toContain('Cloudflare Access did not accept the service token');
    expect(seen.at(-1)).toEqual({ id: 'client-id.access', secret: 'the-wrong-secret' });
    expect(await get<SeriesListPage>('/api/series')).toEqual({ series: [] });
  });

  it('adds the series to the site, where its pairs count towards the ratings until it is removed', async () => {
    process.env[ACCESS_ID_ENV] = 'client-id.access'; process.env[ACCESS_SECRET_ENV] = 'right-secret';
    const r = await cli('publish', path, '--to', gated);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/published: 4 pair\(s\), 3 counting towards the ratings {2}->  http:\/\/localhost:\d+\/api\/series\/[0-9a-f]{16}/);
    const { series } = await get<SeriesListPage>('/api/series');
    expect(series.length).toBe(1);
    const { id } = series[0];
    expect(await get<SeriesInfo>(`/api/series/${id}`)).toEqual(series[0]);
    expect(series[0].summary).toEqual(summaryOf(file()));
    expect(await get<SeriesFile>(`/api/series/${id}/file`)).toEqual(file());
    const table = await get<RatingsPage>('/api/ratings');
    expect(table.matches).toBe(3);
    expect(table.models.map((m) => m.model)).toEqual(['opus', 'examples', 'sonnet']);
    expect((await get<MatchRatingsPage>(`/api/series/${id}/ratings`)).changes.length).toBe(6);

    // On this machine the admin addresses are open (there is no Access in front of it); the public ones only read.
    const send = (method: string, p: string) => fetch(hosted.url + p, { method });
    expect((await send('GET', '/api/series/nope')).status).toBe(404);
    expect((await send('GET', `/api/series/${id}/games`)).status).toBe(404);
    expect((await send('PUT', '/api/series')).status).toBe(405);
    expect((await send('POST', '/api/series')).status).toBe(405);
    expect((await send('POST', `/api/series/${id}`)).status).toBe(405);
    expect((await send('DELETE', `/api/series/${id}`)).status).toBe(405);
    expect((await send('GET', '/api/admin/series')).status).toBe(405);
    expect((await send('GET', `/api/admin/series/${id}`)).status).toBe(405);
    expect((await send('DELETE', '/api/admin/series/0000000000000000')).status).toBe(404);
    expect((await send('DELETE', `/api/admin/series/${id}`)).status).toBe(200);
    expect(await get<RatingsPage>('/api/ratings')).toMatchObject({ models: [], matches: 0 });

    // A series too thin to rate is kept all the same, and the command says so; a local site needs no token.
    delete process.env[ACCESS_ID_ENV]; delete process.env[ACCESS_SECRET_ENV];
    const thin = join(dir, 'thin.json');
    writeFileSync(thin, JSON.stringify(summarise(ENTRIES, [{ a: 'opus#1', b: 'sonnet#1', games: games(32).slice(0, 8) }], { ...HEAD, seeds: 4 })));
    const again = await cli('publish', thin, '--to', hosted.url);
    expect(again.code, again.out).toBe(0);
    expect(again.out).toContain('note: no pair of this series counts towards the ratings');
    const bad = await fetch(hosted.url + '/api/admin/series', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"version":3}' });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as CreateSeriesResponse & { error: string }).error).toBe('series: version must be 1');
  });
});
