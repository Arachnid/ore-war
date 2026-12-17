import { describe, expect, it } from 'vitest';
import {
  advance, bracketOrder, commentaryFor, gamesToPlay, inWindow, matchContext, monthOf, nextOpen, nextStart, pairUp, places, SEAM_INTEREST, slugOf, standings, startable,
  suggestedRounds, tournamentName, upcoming, type Game, type Tournament, type TournamentConfig,
} from '../src/server/tournament';
import { RICHNESS } from '../viewer/src/app/format';

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 14, 9, 0);
const config = (entrants: string[], over: Partial<TournamentConfig> = {}): TournamentConfig => ({
  entrants, rounds: 4, playoff: 4, commentary: 'playoffs',
  schedule: { concurrent: 2, gapMinutes: 30, window: null, timeZone: 'Europe/London' },
  match: { map: 'random-2p', tickCap: null, spendCapUsd: null }, earlier: null, ...over,
});
const make = (entrants: string[], over: Partial<TournamentConfig> = {}, games: Game[] = []): Tournament => ({
  id: 't1', series: { slug: 'open-weights-cup', name: 'Open Weights Cup', description: null }, month: '2026-12', name: 'Open Weights Cup Dec 2026',
  status: 'running', startAt: T0, created: T0, config: config(entrants, over), withdrawn: [], games, winner: null, finished: null,
});
let ids = 0;
const nextId = () => `g${++ids}`;
const done = (a: string, b: string, winner: string | null, extra: Partial<Game> = {}): Game =>
  ({ id: nextId(), stage: 'swiss', round: 1, slot: 0, a, b, status: 'done', winner, matchId: null, fixtureId: null, replayOf: null, started: null, note: null, ...extra });
const M = (n: number) => Array.from({ length: n }, (_, i) => `m/${String.fromCharCode(97 + i)}`);
/** Plays every waiting game: the better seed (earlier in the entrants) wins. */
function playAll(t: Tournament, decide: (g: Game) => string | null = (g) => (t.config.entrants.indexOf(g.a) < t.config.entrants.indexOf(g.b!) ? g.a : g.b!)): void {
  for (const g of t.games) if (g.status === 'waiting') { g.status = 'done'; g.winner = decide(g); }
}
function run(t: Tournament, decide?: (g: Game) => string | null): void {
  for (let guard = 0; guard < 50; guard++) {
    playAll(t, decide);
    const { add, winner } = advance(t, new Map(), nextId);
    t.games.push(...add);
    if (!add.length) { t.winner = winner; t.status = 'done'; return; }
  }
  throw new Error('did not finish');
}

describe('names', () => {
  it('names an instance by its series and short month, with a numeral for a second one that month', () => {
    expect(tournamentName('Open Weights Cup', '2026-12')).toBe('Open Weights Cup Dec 2026');
    expect(tournamentName('Frontier Cup', '2027-01-2')).toBe('Frontier Cup Jan 2027 II');
    expect(monthOf(Date.UTC(2026, 11, 31, 23, 30))).toBe('2026-12');
    expect(monthOf(Date.UTC(2027, 5, 30, 23, 30))).toBe('2027-07'); // London is an hour ahead in summer
    expect(slugOf(' Open Weights Cup! ')).toBe('open-weights-cup');
  });
});

describe('pairing', () => {
  it('pairs top down without rematches, backtracking when it must', () => {
    expect(pairUp(['a', 'b', 'c', 'd'], new Set())).toEqual([['a', 'b'], ['c', 'd']]);
    expect(pairUp(['a', 'b', 'c', 'd'], new Set(['a\nb']))).toEqual([['a', 'c'], ['b', 'd']]);
    expect(pairUp(['a', 'b', 'c', 'd'], new Set(['a\nb', 'c\nd', 'a\nc', 'b\nd']))).toEqual([['a', 'd'], ['b', 'c']]);
    expect(pairUp(['a', 'b'], new Set(['a\nb']))).toBeNull();
  });
  it('seeds the playoffs so the best two can only meet in the final', () => {
    expect(bracketOrder(4)).toEqual([[1, 4], [2, 3]]);
    expect(bracketOrder(8)).toEqual([[1, 8], [4, 5], [2, 7], [3, 6]]);
  });
});

describe('a whole tournament', () => {
  it('plays every model its Swiss games with one bye each for an odd field, never a rematch, then top four and a final', () => {
    const t = make(M(9));
    run(t);
    const swiss = t.games.filter((g) => g.stage === 'swiss');
    for (const m of t.config.entrants) expect(swiss.filter((g) => g.a === m || g.b === m)).toHaveLength(4);
    const pairs = swiss.filter((g) => g.b).map((g) => [g.a, g.b].sort().join());
    expect(new Set(pairs).size).toBe(pairs.length);
    expect(swiss.filter((g) => g.b === null)).toHaveLength(4);
    const table = standings(t).map((r) => r.model);
    const semis = t.games.filter((g) => g.stage === 'playoff' && g.round === 1);
    expect(semis.map((g) => [g.a, g.b])).toEqual([[table[0], table[3]], [table[1], table[2]]]);
    const final = t.games.find((g) => g.stage === 'playoff' && g.round === 2)!;
    expect(t.winner).toBe(final.winner);
    const p = places(t);
    expect(p.get(t.winner!)).toEqual({ place: 1, shared: false });
    const semiLosers = semis.map((g) => (g.winner === g.a ? g.b : g.a));
    for (const m of semiLosers) expect(p.get(m!)).toEqual({ place: 3, shared: true });
    expect([...p.values()].filter((x) => x && !x.shared).map((x) => x!.place).sort((a, b) => a - b)).toEqual([1, 2, 5, 6, 7, 8, 9]);
  });

  it('crowns the Swiss leader when there are no playoffs, and plays only a final for two', () => {
    const none = make(M(4), { rounds: 2, playoff: 0 });
    run(none);
    expect(none.winner).toBe('m/a');
    expect(none.games.some((g) => g.stage === 'playoff')).toBe(false);
    const two = make(M(4), { rounds: 2, playoff: 2 });
    run(two);
    expect(two.games.filter((g) => g.stage === 'playoff')).toHaveLength(1);
  });

  it('counts earlier matches as Swiss games: a model they cover sits out the rounds they fill', () => {
    const priors = [done('m/a', 'm/b', 'm/a', { stage: 'prior', round: 0 }), done('m/a', 'm/c', 'm/c', { stage: 'prior', round: 0 })];
    const t = make(M(4), { rounds: 2, playoff: 0 }, priors);
    const first = advance(t, new Map(), nextId).add;
    // Only d is owed a first game; c, a game ahead, fills the odd place (a has played both of its games).
    expect(first.map((g) => [g.round, g.a, g.b])).toEqual([[1, 'm/c', 'm/d']]);
    expect(first.some((g) => g.a === 'm/a' || g.b === 'm/a')).toBe(false);
    t.games.push(...first);
    run(t);
    for (const m of t.config.entrants) expect(t.games.filter((g) => g.stage !== 'playoff' && (g.a === m || g.b === m))).toHaveLength(2);
    expect(new Set(t.games.filter((g) => g.b).map((g) => [g.a, g.b].sort().join())).size).toBe(t.games.filter((g) => g.b).length);
  });

  it('plays a void game again with the same pairing, and a drawn playoff game too', () => {
    const t = make(M(4), { rounds: 1, playoff: 2 });
    t.games.push(...advance(t, new Map(), nextId).add);
    const first = t.games[0];
    first.status = 'void';
    const again = advance(t, new Map(), nextId).add;
    expect(again).toEqual([expect.objectContaining({ a: first.a, b: first.b, round: 1, slot: first.slot, replayOf: first.id, status: 'waiting' })]);
    t.games.push(...again);
    playAll(t);
    t.games.push(...advance(t, new Map(), nextId).add);
    const final = t.games.find((g) => g.stage === 'playoff')!;
    final.status = 'done'; final.winner = null;
    const replay = advance(t, new Map(), nextId).add;
    expect(replay).toEqual([expect.objectContaining({ stage: 'playoff', a: final.a, b: final.b, replayOf: final.id, note: 'Replay after a draw' })]);
    t.games.push(...replay); playAll(t);
    expect(advance(t, new Map(), nextId)).toEqual({ add: [], winner: final.a });
  });

  it('leaves a withdrawn model out of later rounds and places it nowhere', () => {
    const t = make(M(5), { rounds: 3, playoff: 2 });
    t.games.push(...advance(t, new Map(), nextId).add);
    playAll(t);
    t.withdrawn.push({ model: 'm/e', reason: 'too slow', at: T0 });
    run(t);
    expect(t.games.filter((g) => g.round > 1 && (g.a === 'm/e' || g.b === 'm/e'))).toHaveLength(0);
    expect(places(t).get('m/e')).toBeNull();
    expect(standings(t).at(-1)).toMatchObject({ model: 'm/e', withdrawn: true });
  });
});

describe('standings', () => {
  it('breaks ties on points by head-to-head, then by value destroyed or captured, and says which did it', () => {
    const t = make(M(4), { rounds: 2 }, [
      done('m/a', 'm/b', 'm/b', { matchId: 'x1' }), done('m/c', 'm/d', 'm/c', { matchId: 'x2' }),
      done('m/a', 'm/d', 'm/a', { round: 2, matchId: 'x3' }), done('m/b', 'm/c', 'm/c', { round: 2, matchId: 'x4' }),
    ]);
    const values = new Map([['x1', new Map([['m/a', 100], ['m/b', 50]])], ['x3', new Map([['m/a', 500], ['m/d', 0]])], ['x2', new Map([['m/c', 10]])], ['x4', new Map([['m/b', 900]])]]);
    const rows = standings(t, values);
    expect(rows.map((r) => [r.model, r.points, r.decidedBy])).toEqual([['m/c', 2, null], ['m/b', 1, 'head-to-head'], ['m/a', 1, null], ['m/d', 0, null]]);
    expect(rows[1].value).toBe(950);
    // b and a with no head-to-head game: value decides.
    const u = make(M(4), { rounds: 1 }, [done('m/a', 'm/c', 'm/a', { matchId: 'y1' }), done('m/b', 'm/d', 'm/b', { matchId: 'y2' })]);
    const rows2 = standings(u, new Map([['y1', new Map([['m/a', 10]])], ['y2', new Map([['m/b', 20]])]]));
    expect(rows2.slice(0, 2).map((r) => [r.model, r.decidedBy])).toEqual([['m/b', 'value'], ['m/a', null]]);
  });
});

describe('the schedule', () => {
  const london = { concurrent: 2, gapMinutes: 30, window: { from: '08:00', to: '23:00' }, timeZone: 'Europe/London' };
  it('starts matches only inside the window, which may run past midnight', () => {
    expect(inWindow(Date.UTC(2026, 11, 15, 7, 59), london)).toBe(false);
    expect(inWindow(Date.UTC(2026, 11, 15, 8, 0), london)).toBe(true);
    expect(inWindow(Date.UTC(2026, 11, 15, 23, 0), london)).toBe(false);
    expect(inWindow(Date.UTC(2026, 11, 15, 1, 0), { ...london, window: { from: '20:00', to: '02:00' } })).toBe(true);
    expect(nextOpen(Date.UTC(2026, 11, 15, 23, 10), london)).toBe(Date.UTC(2026, 11, 16, 8, 0));
  });

  it('starts one game at a time, held to the number at once, the gap, and models already playing', () => {
    const t = make(M(6), { schedule: { ...london, window: null } });
    t.games.push(...advance(t, new Map(), nextId).add);
    expect(startable(t, T0).map((g) => g.slot)).toEqual([0]);
    t.games[0].status = 'scheduled'; t.games[0].started = T0;
    expect(startable(t, T0 + 10 * 60_000)).toEqual([]);
    expect(startable(t, T0 + 30 * 60_000).map((g) => g.slot)).toEqual([1]);
    t.games[1].status = 'live'; t.games[1].started = T0 + 30 * 60_000;
    expect(startable(t, T0 + 5 * HOUR)).toEqual([]); // two at once
    expect(startable({ ...t, status: 'paused' }, T0 + 5 * HOUR)).toEqual([]);
  });

  it('finds the next game to queue ahead, at the first time the gap and the window allow, within the lead', () => {
    const t = make(M(6), { schedule: { ...london, concurrent: 1, gapMinutes: 120 } });
    t.games.push(...advance(t, new Map(), nextId).add);
    const at = Date.UTC(2026, 11, 15, 12, 0);
    t.games[0].status = 'done'; t.games[0].started = at;
    expect(nextStart(t, at + 60 * 60_000, 30 * 60_000)).toBeNull(); // due in an hour: too far off
    expect(nextStart(t, at + 95 * 60_000, 30 * 60_000)).toEqual({ at: at + 120 * 60_000, game: t.games[1] });
    expect(nextStart(t, at + 150 * 60_000, 0)).toEqual({ at: at + 150 * 60_000, game: t.games[1] }); // already due
    // The window closes at 23:00 London: a game due after that waits for 08:00, out of reach.
    t.games[0].started = Date.UTC(2026, 11, 15, 21, 30);
    expect(nextStart(t, Date.UTC(2026, 11, 15, 22, 45), 30 * 60_000)).toBeNull();
    t.games[1].status = 'live';
    expect(nextStart(t, at + 150 * 60_000, 30 * 60_000)).toBeNull(); // one at a time
  });

  it('lists what is to come with placeholders and expected times', () => {
    const t = make(M(4), { rounds: 2, playoff: 2, schedule: { concurrent: 1, gapMinutes: 0, window: null, timeZone: 'Europe/London' } });
    t.games.push(...advance(t, new Map(), nextId).add);
    const slots = upcoming(t, T0, HOUR);
    expect(slots.map((s) => [s.label, s.a, s.pending, s.at - T0])).toEqual([
      ['Round 1', 'm/a', null, 0], ['Round 1', 'm/c', null, HOUR],
      ['Round 2', null, 'paired when round 1 ends', 2 * HOUR], ['Round 2', null, 'paired when round 1 ends', 3 * HOUR],
      ['Final', null, '1st v 2nd', 4 * HOUR],
    ]);
  });
});

describe('cost and commentary', () => {
  it('counts the games still to play, and suggests rounds for the field', () => {
    expect(gamesToPlay(9, 4, 4, 5)).toEqual({ swiss: 13, playoff: 3 });
    expect(gamesToPlay(3, 2, 8, 0)).toEqual({ swiss: 3, playoff: 1 });
    expect([2, 4, 8, 9, 16, 17].map(suggestedRounds)).toEqual([1, 2, 3, 4, 4, 5]);
  });
  it('asks for commentary as planned, at the Seam tier the New match slider uses', () => {
    expect(SEAM_INTEREST).toBe(RICHNESS.find((r) => r.short === 'Seam')!.min);
    expect(commentaryFor('playoffs', 'swiss')).toBeNull();
    expect(commentaryFor('playoffs', 'playoff')).toEqual({ model: 'anthropic/claude-opus-5.5' });
    expect(commentaryFor('seam', 'swiss')).toEqual({ model: 'anthropic/claude-opus-5.5', minInterest: SEAM_INTEREST });
    expect(commentaryFor('none', 'playoff')).toBeNull();
  });
});

describe('what the commentary is told', () => {
  it('says the stage, what it decides, and each side\'s record from the games decided before the match began', () => {
    const [a, b, c, d] = M(4);
    const r1 = [done(a, b, a, { matchId: 'm1' }), done(c, d, null, { matchId: 'm2', slot: 1 })];
    const r2 = [done(a, c, a, { round: 2, matchId: 'm3' }), done(b, d, d, { round: 2, slot: 1, matchId: 'm4' })];
    const game = done(a, d, null, { stage: 'swiss', round: 3, status: 'waiting', matchId: null });
    const late = done(b, c, b, { round: 3, slot: 1, matchId: 'm5' });
    const t = make([a, b, c, d], { rounds: 3, playoff: 2 }, [...r1, ...r2, game, late]);
    const finished = new Map([['m1', T0], ['m2', T0], ['m3', T0 + HOUR], ['m4', T0 + HOUR], ['m5', T0 + 3 * HOUR]]);
    const ctx = matchContext(t, game.id, T0 + 2 * HOUR, finished, [{ name: 'Alpha', model: a }, { name: 'Delta', model: d }], new Map([[b, 'Bee']]))!;
    expect(ctx).toMatchObject({ name: 'Open Weights Cup Dec 2026', stage: 'Round 3', stakes: 'The last Swiss round: after it the top 2 go through to the playoffs.' });
    expect(ctx.format).toBe('4 models. 3 Swiss rounds: each round pairs models on the same record that have not met yet. Then the top 2 play knockout playoffs (the final); a drawn playoff game is played again.');
    // m5 ended after this match began: Bee's win over c is not known yet.
    expect(ctx.table).toEqual([{ name: 'Alpha', won: 2, lost: 0, drew: 0 }, { name: 'Delta', won: 1, lost: 0, drew: 1 }, { name: 'c', won: 0, lost: 1, drew: 1 }, { name: 'Bee', won: 0, lost: 2, drew: 0 }]);
    expect(ctx.sides).toEqual([
      { faction: 'Alpha', rank: 1, won: 2, lost: 0, drew: 0, games: [{ stage: 'Round 1', opponent: 'Bee', result: 'won' }, { stage: 'Round 2', opponent: 'c', result: 'won' }] },
      { faction: 'Delta', rank: 2, won: 1, lost: 0, drew: 1, games: [{ stage: 'Round 1', opponent: 'c', result: 'drew' }, { stage: 'Round 2', opponent: 'Bee', result: 'won' }] },
    ]);
    expect(matchContext(t, 'nope', T0, finished, [])).toBeNull();
  });

  it('knows the playoffs, byes, walkovers and a tournament with none decided yet', () => {
    const [a, b, c, d, e] = M(5);
    const semi = done(a, d, null, { stage: 'playoff', round: 1, status: 'waiting' });
    const t = make([a, b, c, d, e], { rounds: 1, playoff: 4 }, [done(a, null as unknown as string, a, { b: null }), done(b, d, d, { status: 'dropped', slot: 1 }), semi]);
    const ctx = matchContext(t, semi.id, T0, new Map(), [{ name: 'A', model: a }, { name: 'D', model: d }])!;
    expect(ctx.stage).toBe('Semi-final');
    expect(ctx.stakes).toBe('Knockout: the winner goes through to the final, the loser is out.');
    expect(ctx.format).toContain('Then the top 4 play knockout playoffs (semi-finals, then the final)');
    expect(ctx.sides.map((s) => s.games)).toEqual([[{ stage: 'Round 1', opponent: null, result: 'bye' }], [{ stage: 'Round 1', opponent: 'b', result: 'walkover' }]]);
    const first = done(a, b, null, { status: 'waiting' });
    const fresh = matchContext(make([a, b], { rounds: 2, playoff: 0 }, [first]), first.id, T0, new Map(), [])!;
    expect(fresh).toMatchObject({ table: [], stakes: 'Round 1 of 2: whoever leads after round 2 wins the tournament.' });
    expect(fresh.sides.map((s) => [s.faction, s.rank, s.games])).toEqual([['a', null, []], ['b', null, []]]);
    expect(fresh.format).toContain('No playoffs: whoever leads after the Swiss rounds wins.');
    const last = done(a, b, null, { status: 'waiting', round: 2 });
    expect(matchContext(make([a, b], { rounds: 2, playoff: 0 }, [last]), last.id, T0, new Map(), [])!.stakes).toBe('The last round: whoever leads after it wins the tournament.');
    const fin = done(a, b, null, { stage: 'playoff', round: 1, status: 'waiting' });
    expect(matchContext(make([a, b], { rounds: 1, playoff: 2 }, [fin]), fin.id, T0, new Map(), [])!.stakes).toBe('The winner takes the Open Weights Cup Dec 2026.');
    const prior = done(a, b, a, { stage: 'prior', round: 0 });
    expect(matchContext(make([a, b], { rounds: 1, playoff: 0 }, [prior]), prior.id, T0, new Map(), [])!.stakes).toMatch(/^Played before the tournament began/);
    const bye = done(a, null as unknown as string, a, { b: null });
    expect(matchContext(make([a, b], {}, [bye]), bye.id, T0, new Map(), [])).toBeNull();
  });
});
