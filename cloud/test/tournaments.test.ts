import { afterEach, describe, expect, it } from 'vitest';
import type { EarlierPage, Fixture, FixturesPage, MatchTournamentPage, ModelTournamentsPage, TournamentView, TournamentsPage } from '../../src/server/api';
import { monthOf, tournamentName } from '../../src/server/tournament';
import type { Env } from '../src/env';
import { runTournaments, tournamentContextOf } from '../src/tournaments';
import { BASE, E, app, asAdmin, cleanUp, get } from './helpers';

afterEach(async () => {
  await cleanUp();
  await E.DB.exec('DELETE FROM tournament_games');
  await E.DB.exec('DELETE FROM tournaments');
  await E.DB.exec('DELETE FROM tournament_series');
});

const ENV = E as unknown as Env;
const OPUS = 'anthropic/claude-opus-5.5', FABLE = 'anthropic/claude-fable-5.2', ASTRA = 'openai/gpt-6.3-astra', CARBON = 'google/gemini-4-carbon';
const MIN = 60_000;
const call = async (method: string, path: string, body?: unknown, admin = true): Promise<Response> =>
  app.fetch(new Request(`${BASE}${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json', ...(admin ? await asAdmin() : {}) } }));
const anytime = { concurrent: 2, gapMinutes: 0, window: null, timeZone: 'Europe/London' };
const body = (over: Record<string, unknown> = {}) => ({
  series: { name: 'Test Cup', description: 'For the tests' }, startAt: Date.now() - MIN, entrants: [OPUS, FABLE, ASTRA, CARBON],
  rounds: 1, playoff: 2, commentary: 'playoffs', schedule: anytime, ...over,
});
async function make(over: Record<string, unknown> = {}): Promise<TournamentView> {
  const r = await call('POST', '/api/admin/tournaments', body(over));
  if (r.status !== 201) throw new Error(`create: ${r.status} ${await r.text()}`);
  return (await r.json()) as TournamentView;
}
const view = async (t: TournamentView): Promise<TournamentView> => (await (await get(`/api/tournaments/${t.series.slug}/${t.month}`)).json()) as TournamentView;
let seq = 0;
/** A finished match row between two models, as the Worker keeps one; `place` 0 wins. */
async function finished(a: string, b: string, winner: string | null, over: { void_reason?: string; tally?: string; finished?: number } = {}): Promise<string> {
  const id = `t${String(++seq).padStart(15, '0')}`;
  const factions = [{ name: 'A', adapter: 'devbox', model: a, place: winner === b ? 1 : 0 }, { name: 'B', adapter: 'devbox', model: b, place: winner === a ? 1 : 0 }];
  await E.DB.prepare("INSERT INTO matches (id, created, finished, status, map, seed, factions, public, stop_token_hash, void_reason, tally) VALUES (?, ?, ?, 'done', 'random-2p-3', 1, ?, 1, 'x', ?, ?)")
    .bind(id, Date.now() - 10 * MIN, over.finished ?? Date.now() - 5 * MIN, JSON.stringify(factions), over.void_reason ?? null, over.tally ?? null).run();
  return id;
}
/** Plays the game a fixture queued: the fixture starts as `match`, which has finished. */
async function played(f: { id: string }, match: string): Promise<void> {
  await E.DB.prepare("UPDATE fixtures SET status = 'started', match_id = ? WHERE id = ?").bind(match, f.id).run();
}
const queued = async (): Promise<Fixture[]> => ((await (await call('GET', '/api/admin/fixtures')).json()) as FixturesPage).fixtures.filter((f) => f.status === 'scheduled');
const requestOf = async (id: string) => JSON.parse((await E.DB.prepare('SELECT request FROM fixtures WHERE id = ?').bind(id).first<{ request: string }>())!.request);

describe('making a tournament', () => {
  it('names it by its series and the month it starts, makes the series, and lists it', async () => {
    const t = await make();
    expect(t).toMatchObject({ name: tournamentName('Test Cup', monthOf(Date.now())), series: { slug: 'test-cup', name: 'Test Cup', description: 'For the tests' }, status: 'scheduled', entrants: [OPUS, FABLE, ASTRA, CARBON] });
    expect(t.path).toBe(`/tournaments/test-cup/${t.month}`);
    expect(t.labels[OPUS]).toBe('Claude Opus 5.5');
    // Round 1 (2 games) and the final are still to come.
    expect(t.upcoming.map((s) => [s.label, s.pending])).toEqual([['Round 1', 'paired when it starts'], ['Round 1', 'paired when it starts'], ['Final', '1st v 2nd']]);
    expect(t.total).toBe(3);
    const again = await make({ series: { slug: 'test-cup' } });
    expect(again.name).toBe(`${t.name} II`);
    const list = (await (await get('/api/tournaments')).json()) as TournamentsPage;
    expect(list.tournaments.map((x) => x.name).sort()).toEqual([t.name, again.name].sort());
    expect(list.series).toEqual([{ slug: 'test-cup', name: 'Test Cup', description: 'For the tests' }]);
  });

  it('refuses what it cannot play, and anyone but the admin', async () => {
    const bad = async (over: Record<string, unknown>) => (await (await call('POST', '/api/admin/tournaments', body(over))).json() as { error: string }).error;
    expect(await bad({ series: { slug: 'nope' } })).toBe('series.slug: no such series');
    expect(await bad({ entrants: [OPUS, 'z-ai/glm-5.3'] })).toBe('entrants: z-ai/glm-5.3 is not an enabled player');
    expect(await bad({ entrants: [OPUS, OPUS] })).toBe('entrants: a model may enter once');
    expect(await bad({ playoff: 8 })).toBe('playoff: more places than entrants');
    expect(await bad({ schedule: { ...anytime, window: { from: '8am', to: '23:00' } } })).toMatch(/^schedule.window/);
    expect(await bad({ match: { spendCapUsd: 10_000 } })).toMatch(/^match.spendCapUsd: must be above 0 and at most/);
    expect((await call('POST', '/api/admin/tournaments', body(), false)).status).toBe(401);
    expect((await call('GET', '/api/admin/tournaments', undefined, false)).status).toBe(401);
  });

  it('offers earlier matches between entrants, and counts the chosen ones as Swiss games', async () => {
    const ab = await finished(OPUS, FABLE, FABLE, { tally: JSON.stringify({ destroyed: [100, 50], captured: [0, 25] }) });
    await finished(OPUS, 'z-ai/glm-5.3', OPUS); // not between two entrants
    await finished(ASTRA, CARBON, ASTRA, { void_reason: 'a side could not play' }); // void
    await finished(ASTRA, CARBON, CARBON, { finished: Date.now() - 50 * 86_400_000 }); // too old
    const offered = (await (await call('GET', `/api/admin/tournaments/earlier?models=${[OPUS, FABLE, ASTRA, CARBON].join(',')}&since=${Date.now() - 86_400_000}`)).json()) as EarlierPage;
    expect(offered.matches.map((m) => [m.id, m.a, m.b, m.winner])).toEqual([[ab, OPUS, FABLE, FABLE]]);
    const t = await make({ earlier: { since: Date.now() - 86_400_000, matchIds: [ab] } });
    expect(t.games).toEqual([expect.objectContaining({ stage: 'prior', label: 'Counted from before', a: OPUS, b: FABLE, winner: FABLE, status: 'done', matchId: ab })]);
    expect(t.standings[0]).toMatchObject({ model: FABLE, wins: 1, value: 75 });
    // A model whose player was removed since goes by the faction name it played under.
    const row = await E.DB.prepare('SELECT * FROM players WHERE model = ?').bind(FABLE).first<Record<string, unknown>>();
    await E.DB.prepare('DELETE FROM players WHERE model = ?').bind(FABLE).run();
    try {
      expect((await view(t)).labels).toMatchObject({ [OPUS]: 'Claude Opus 5.5', [FABLE]: 'B' });
    } finally {
      const cols = Object.keys(row!);
      await E.DB.prepare(`INSERT INTO players (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...cols.map((c) => row![c])).run();
    }
    const refused = await call('POST', '/api/admin/tournaments', body({ series: { slug: 'test-cup' }, earlier: { since: Date.now() - 86_400_000, matchIds: [ab, ab.replace(/.$/, 'z')] } }));
    expect((await refused.json() as { error: string }).error).toMatch(/is not a finished public match between two entrants/);
  });
});

describe('playing one', () => {
  it('queues the next game ahead as a fixture due at its time, when it is due within the lead', async () => {
    const t = await make({ schedule: { ...anytime, concurrent: 1, gapMinutes: 60 } });
    const now = Date.now();
    await runTournaments(ENV, now);
    const [first] = await queued();
    const g1 = (await view(t)).games.find((g) => g.status === 'scheduled')!;
    await played(first, await finished(g1.a, g1.b!, g1.a));
    // The next is due an hour after the first started: not queued 40 minutes before, queued 20 minutes before.
    expect((await runTournaments(ENV, now + 20 * MIN, 30 * MIN)).queued).toEqual([]);
    expect((await runTournaments(ENV, now + 40 * MIN, 30 * MIN)).queued).toHaveLength(1);
    const [second] = await queued();
    expect(second.runAt).toBe(now + 60 * MIN);
    expect((await view(t)).games.filter((g) => g.status === 'scheduled')).toHaveLength(1);
    // Queued once: the next run leaves it.
    expect((await runTournaments(ENV, now + 41 * MIN, 30 * MIN)).queued).toEqual([]);
  });
  it('queues each game as a fixture when its turn comes, follows its match, and plays the final', async () => {
    const t = await make({ schedule: { ...anytime, concurrent: 1 } });
    const now = Date.now();
    expect(await runTournaments(ENV, now)).toMatchObject({ queued: [expect.any(String)] });
    let after = await view(t);
    expect(after.status).toBe('running');
    // Round 1 pairs the table from the top: entry order stands in for seeding.
    expect(after.games.filter((g) => g.stage === 'swiss').map((g) => [g.a, g.b, g.status])).toEqual([[OPUS, FABLE, 'scheduled'], [ASTRA, CARBON, 'waiting']]);
    // One at a time: the second waits for the first.
    expect((await runTournaments(ENV, now + MIN)).queued).toEqual([]);
    const [first] = await queued();
    expect(first.tournament).toEqual({ name: t.name, path: t.path, label: 'Round 1' });
    const request = await requestOf(first.id);
    expect(first.public).toBe(true);
    expect(request).toMatchObject({ map: 'random-2p', factions: [{ adapter: 'devbox' }, { adapter: 'devbox' }] });
    expect(request.commentary).toBeUndefined(); // playoffs only
    expect((await call('DELETE', `/api/admin/fixtures/${first.id}`)).status).toBe(409);
    const g1 = after.games.find((g) => g.status === 'scheduled')!;
    await played(first, await finished(g1.a, g1.b!, g1.a));
    await runTournaments(ENV, now + 2 * MIN);
    const [second] = await queued();
    const g2 = (await view(t)).games.find((g) => g.status === 'scheduled')!;
    // A void match is played again with the same pairing.
    const voided = await finished(g2.a, g2.b!, null, { void_reason: 'Void: provider outage.' });
    await played(second, voided);
    await runTournaments(ENV, now + 3 * MIN);
    after = await view(t);
    expect(after.games.filter((g) => g.a === g2.a && g.b === g2.b).map((g) => [g.status, g.note])).toEqual([['void', 'Void: provider outage.'], ['scheduled', 'Replay of a void match']]);
    const [replay] = await queued();
    const again = await finished(g2.a, g2.b!, g2.b);
    await played(replay, again);
    await runTournaments(ENV, now + 4 * MIN);
    after = await view(t);
    const final = after.games.find((g) => g.stage === 'playoff')!;
    expect(final).toMatchObject({ label: 'Final', a: after.standings[0].model, b: after.standings[1].model });
    const [finalFixture] = await queued();
    expect((await requestOf(finalFixture.id)).commentary).toMatchObject({ model: 'anthropic/claude-opus-5.5' });
    // The final's commentary is told where it stands: by its game as it starts, by its match afterwards.
    const sides = [{ name: 'Alpha', model: final.a }, { name: 'Beta', model: final.b }];
    const told = await tournamentContextOf(ENV, sides, Date.now(), { game: final.id });
    expect(told).toMatchObject({ name: t.name, description: 'For the tests', stage: 'Final', stakes: `The winner takes the ${t.name}.` });
    expect(told!.sides.map((x) => [x.faction, x.won + x.lost + x.drew, x.rank])).toEqual([['Alpha', 1, expect.any(Number)], ['Beta', 1, expect.any(Number)]]);
    expect(told!.table).toHaveLength(4);
    const fm = await finished(final.a, final.b!, final.b);
    await played(finalFixture, fm);
    await runTournaments(ENV, now + 4 * MIN + 30_000);
    expect(await tournamentContextOf(ENV, sides, Date.now(), { match: fm })).toEqual(told);
    expect(await tournamentContextOf(ENV, sides, Date.now(), { match: 'nosuchmatch00000' })).toBeNull();
    await runTournaments(ENV, now + 5 * MIN);
    after = await view(t);
    expect(after).toMatchObject({ status: 'done', winner: final.b, runnerUp: final.a, upcoming: [] });
    expect(after.places.find((p) => p.model === final.b)).toEqual({ model: final.b, place: 1, shared: false });
    const mine = (await (await get(`/api/tournaments/model?name=${encodeURIComponent(final.b!)}`)).json()) as ModelTournamentsPage;
    expect(mine.tournaments).toEqual([expect.objectContaining({ place: 1, shared: false, playoff: [{ label: 'Final', opponent: final.a, won: true }], withdrawn: false, games: expect.arrayContaining([{ matchId: expect.any(String), label: 'Final' }]) })]);
    // Each match's page is told which game it played.
    const entryOf = async (id: string) => ((await (await get(`/api/tournaments/match?id=${id}`)).json()) as MatchTournamentPage);
    const ended = await entryOf(fm);
    expect(ended.entry).toMatchObject({ tournament: { name: t.name, path: t.path }, stage: 'playoff', label: 'Final', status: 'done', stakes: null, replay: null });
    expect(ended.entry!.sides.map((x) => [x.model, x.champion, x.out])).toEqual([[final.a, false, true], [final.b, true, false]]);
    expect(ended.labels[final.a]).toEqual(expect.any(String));
    expect((await entryOf(voided)).entry).toMatchObject({ status: 'void', sides: [], replay: { matchId: again, winner: g2.b, decided: true } });
    expect(await entryOf('nosuchmatch00000')).toEqual({ entry: null, labels: {} });
    expect(await entryOf('not-an-id')).toEqual({ entry: null, labels: {} });
  });

  it('starts nothing before its time, while paused, or outside the window', async () => {
    const later = await make({ startAt: Date.now() + 60 * MIN });
    expect((await runTournaments(ENV, Date.now())).queued).toEqual([]);
    expect((await view(later)).status).toBe('scheduled');
    await call('POST', `/api/admin/tournaments/${later.id}/pause`);
    expect((await runTournaments(ENV, Date.now() + 2 * 60 * MIN)).queued).toEqual([]);
    expect((await (await call('POST', `/api/admin/tournaments/${later.id}/resume`)).json() as TournamentView).status).toBe('scheduled');
    expect((await runTournaments(ENV, Date.now() + 2 * 60 * MIN)).queued).toHaveLength(1);
  });

  it('drops a withdrawn model\'s games, and cancels a tournament with its queued fixtures', async () => {
    const t = await make();
    await runTournaments(ENV, Date.now());
    const [f] = await queued();
    const g = (await view(t)).games.find((x) => x.fixtureId === f.id)!;
    const out = (await (await call('POST', `/api/admin/tournaments/${t.id}/withdraw`, { model: g.a, reason: 'too slow' })).json()) as TournamentView;
    expect(out.withdrawn).toEqual([{ model: g.a, reason: 'too slow', at: expect.any(Number) }]);
    expect(out.games.find((x) => x.id === g.id)).toMatchObject({ status: 'dropped', winner: g.b, note: 'Not played: withdrew' });
    expect(await queued()).toEqual([]);
    await runTournaments(ENV, Date.now() + MIN);
    const [next] = await queued();
    expect((await call('POST', `/api/admin/tournaments/${t.id}/cancel`)).status).toBe(200);
    expect((await E.DB.prepare('SELECT status FROM fixtures WHERE id = ?').bind(next.id).first<{ status: string }>())!.status).toBe('cancelled');
    expect((await get(`/api/tournaments/${t.series.slug}/${t.month}`)).status).toBe(404);
    expect((await call('POST', `/api/admin/tournaments/${t.id}/pause`)).status).toBe(409);
  });
});
