// A tournament game on its match's page: what the API says of it (matchEntry) and how the page words it.
import { describe, expect, it } from 'vitest';
import { matchEntry } from '../src/server/tournament-view';
import type { Game, Tournament } from '../src/server/tournament';
import { recordText, sideLines, stageText } from '../viewer/src/app/match-tourney';

let n = 0;
const g = (stage: Game['stage'], round: number, slot: number, a: string, b: string | null, status: Game['status'], winner: string | null, matchId: string | null = null, over: Partial<Game> = {}): Game =>
  ({ id: `g${++n}`, stage, round, slot, a, b, status, winner, matchId, fixtureId: null, replayOf: null, started: null, note: null, ...over });
const [A, B, C, D] = ['lab/astra', 'lab/carbon', 'lab/fable', 'lab/grok'];
const labels = new Map([[A, 'Astra'], [B, 'Carbon'], [C, 'Fable'], [D, 'Grok']]);
function cup(games: Game[], over: Partial<Tournament> = {}): Tournament {
  return {
    id: 't', series: { slug: 'frontier-cup', name: 'Frontier Cup', description: null }, month: '2026-12', name: 'Frontier Cup Dec 2026', status: 'running',
    startAt: 0, created: 0, finished: null, winner: null, withdrawn: [],
    config: { entrants: [A, B, C, D], rounds: 2, playoff: 4, commentary: 'playoffs', schedule: { concurrent: 1, gapMinutes: 0, window: null, timeZone: 'Europe/London' }, match: { map: 'random-2p', tickCap: null, spendCapUsd: null }, earlier: null },
    games, ...over,
  };
}
const swiss = () => [g('swiss', 1, 0, A, B, 'done', A, 'm1'), g('swiss', 1, 1, C, D, 'done', C, 'm2'), g('swiss', 2, 0, A, C, 'done', A, 'm3'), g('swiss', 2, 1, B, D, 'done', B, 'm4')];

describe('matchEntry', () => {
  it('is null for a match no game of the tournament plays', () => {
    expect(matchEntry(cup(swiss()), 'nope')).toBeNull();
  });

  it('gives a mid-Swiss game each side\'s record before and after, and its next game once paired', () => {
    const t = cup([...swiss().slice(0, 2), g('swiss', 2, 0, A, C, 'waiting', null)]);
    const e = matchEntry(t, 'm1', new Map(), labels)!;
    expect(e.label).toBe('Round 1');
    expect(e.tournament).toEqual({ name: 'Frontier Cup Dec 2026', path: '/tournaments/frontier-cup/2026-12', playoff: 4, rounds: 2 });
    expect(e.sides[0]).toMatchObject({ model: A, before: { wins: 0, losses: 0 }, after: { wins: 1, losses: 0 }, seed: null, next: { label: 'Round 2', opponent: C } });
    expect(e.sides[1]).toMatchObject({ model: B, after: { wins: 0, losses: 1 }, next: null });
    expect(e.stakes).toBeNull();
  });

  it('seeds both sides after the last Swiss round, and names their playoff games', () => {
    const t = cup([...swiss(), g('playoff', 1, 0, A, D, 'scheduled', null), g('playoff', 1, 1, C, B, 'waiting', null)]);
    const e = matchEntry(t, 'm3', new Map(), labels)!;
    expect(e.sides.map((s) => [s.seed, s.next?.label, s.next?.opponent])).toEqual([[1, 'Semi-final', D], [3, 'Semi-final', B]]);
    expect(e.sides[0].before).toEqual({ wins: 1, draws: 0, losses: 0, byes: 0 });
    expect(e.sides[0].after).toEqual({ wins: 2, draws: 0, losses: 0, byes: 0 });
  });

  it('says what an undecided last-round or playoff game decides, naming the other semi-final', () => {
    const live = cup([...swiss().slice(0, 2), g('swiss', 2, 0, A, C, 'live', null, 'm3')]);
    expect(matchEntry(live, 'm3', new Map(), labels)!.stakes).toBe('The last Swiss round: the top 4 go through to the playoffs.');
    const semi = cup([...swiss(), g('playoff', 1, 0, A, D, 'live', null, 'm5'), g('playoff', 1, 1, C, B, 'waiting', null)]);
    const e = matchEntry(semi, 'm5', new Map(), labels)!;
    expect(e.stakes).toBe('The winner meets Fable or Carbon in the final.');
    expect(e.sides.map((s) => s.seed)).toEqual([1, 4]);
    // A playoff game changes no record.
    expect(e.sides[0].after).toBeNull();
    semi.games[5] = { ...semi.games[5], status: 'done', winner: B, matchId: 'm6' };
    expect(matchEntry(semi, 'm5', new Map(), labels)!.stakes).toBe('The winner meets Carbon in the final.');
    const final = cup([...swiss(), g('playoff', 1, 0, A, D, 'done', A, 'm5'), g('playoff', 1, 1, C, B, 'done', C, 'm6'), g('playoff', 2, 0, A, C, 'scheduled', null, 'm7')]);
    expect(matchEntry(final, 'm7', new Map(), labels)!.stakes).toBe('The winner takes the Frontier Cup Dec 2026.');
  });

  it('marks the champion and those knocked out', () => {
    const t = cup([...swiss(), g('playoff', 1, 0, A, D, 'done', A, 'm5'), g('playoff', 1, 1, C, B, 'done', C, 'm6'), g('playoff', 2, 0, A, C, 'done', C, 'm7')], { status: 'done', winner: C });
    const semi = matchEntry(t, 'm5')!;
    expect(semi.sides.map((s) => [s.out, s.champion, s.next?.label ?? null])).toEqual([[false, false, 'Final'], [true, false, null]]);
    const final = matchEntry(t, 'm7')!;
    expect(final.sides.map((s) => [s.out, s.champion])).toEqual([[true, false], [false, true]]);
  });

  it('points a void game at the game that played it again, and leaves its sides out', () => {
    const v = g('swiss', 2, 0, A, C, 'void', null, 'm3');
    const t = cup([...swiss().slice(0, 2), v]);
    expect(matchEntry(t, 'm3')!.replay).toEqual({ matchId: null, a: A, b: C, winner: null, decided: false });
    t.games.push(g('swiss', 2, 0, A, C, 'done', C, 'm9', { replayOf: v.id }));
    const e = matchEntry(t, 'm3')!;
    expect(e.status).toBe('void');
    expect(e.sides).toEqual([]);
    expect(e.replay).toEqual({ matchId: 'm9', a: A, b: C, winner: C, decided: true });
    // The replay's own record leaves the void game out.
    expect(matchEntry(t, 'm9')!.sides[0].before).toEqual({ wins: 1, draws: 0, losses: 0, byes: 0 });
  });

  it('counts byes and walkovers in the record', () => {
    const t = cup([g('swiss', 1, 0, A, null, 'done', A), g('swiss', 1, 1, B, C, 'dropped', B), g('swiss', 2, 0, A, B, 'done', null, 'm1')], { config: { ...cup([]).config, rounds: 3 } });
    const e = matchEntry(t, 'm1')!;
    expect(e.sides.map((s) => s.after)).toEqual([{ wins: 0, draws: 1, losses: 0, byes: 1 }, { wins: 1, draws: 1, losses: 0, byes: 0 }]);
  });
});

describe('words on the page', () => {
  const t = cup([...swiss(), g('playoff', 1, 0, A, D, 'scheduled', null), g('playoff', 1, 1, C, B, 'waiting', null)]);
  it('writes records with draws and byes', () => {
    expect(recordText({ wins: 2, draws: 0, losses: 1, byes: 0 })).toBe('2-1');
    expect(recordText({ wins: 1, draws: 1, losses: 0, byes: 1 })).toBe('1-0-1 +bye');
    expect(recordText({ wins: 0, draws: 0, losses: 2, byes: 2 })).toBe('0-2 +2 byes');
  });
  it('words a Swiss side by its record, seed and next game', () => {
    const e = matchEntry(t, 'm3')!;
    expect(sideLines(e, e.sides[0])).toEqual({ figure: '1-0 → 2-0', then: '1st seed. Semi-final v ', opponent: D });
    expect(stageText(e)).toBe('Round 2');
    const early = matchEntry(cup([...swiss().slice(0, 2), g('swiss', 2, 0, A, C, 'waiting', null)]), 'm1')!;
    expect(sideLines(early, early.sides[0])).toEqual({ figure: '0-0 → 1-0', then: 'Next: Round 2 v ', opponent: C });
  });
  it('says a side missed the playoffs, with no next opponent', () => {
    const six = cup([...swiss(), g('playoff', 1, 0, A, B, 'scheduled', null)], { config: { ...cup([]).config, playoff: 2 } });
    const e = matchEntry(six, 'm4')!;
    expect(sideLines(e, e.sides[1])).toEqual({ figure: '0-1 → 0-2', then: '4th in the Swiss, out of the playoffs', opponent: null });
  });
  it('words a playoff side by its seed, Swiss record and outcome', () => {
    const done = cup([...swiss(), g('playoff', 1, 0, A, D, 'done', D, 'm5'), g('playoff', 1, 1, C, B, 'done', C, 'm6'), g('playoff', 2, 0, D, C, 'waiting', null)]);
    const e = matchEntry(done, 'm5')!;
    expect(sideLines(e, e.sides[0])).toEqual({ figure: '1st seed', then: '2-0 in the Swiss. Out in the semi-final', opponent: null });
    expect(sideLines(e, e.sides[1])).toEqual({ figure: '4th seed', then: '0-2 in the Swiss. Final v ', opponent: C });
    const v = matchEntry(cup([...swiss().slice(0, 2), g('swiss', 2, 0, A, C, 'void', null, 'm3')]), 'm3')!;
    expect(stageText(v)).toBe('Round 2 · void');
  });
});
