import { rate as openskill, rating } from 'openskill';
import { describe, expect, it } from 'vitest';
import {
  RATE_SINGLE_MATCHES, RATING, competitors, counts, modelSpend, matchRatingsPage, matchRatingsPath, modelRatingPage, modelRatingPath, rate, rateAll, rateable, eligible, ratingsPage,
  ratingsPath, seriesMatches, shown, spread, standingsOf, tentativeCounts, unranked, type RatedMatch, type Ratings, type Skill, type Standings,
} from '../src/server/ratings';
import type { Player } from '../src/server/api';

const fresh = (): Skill => ({ mu: RATING.mu0, sigma: RATING.sigma0 });
const match = (id: string, finished: number, ...factions: [model: string | null, place: number | null][]): RatedMatch =>
  ({ id, finished, factions: factions.map(([model, place], i) => ({ name: `F${i}`, model, place })) });

/** A small seeded generator, so the comparison below is the same every run. */
function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
}

describe('one match', () => {
  it('agrees with the openskill package on random fields of 2 to 8, draws included', () => {
    const next = random(42);
    for (let n = 0; n < 300; n++) {
      const size = 2 + Math.floor(next() * 7);
      const skills = Array.from({ length: size }, () => ({ mu: 10 + next() * 30, sigma: 0.5 + next() * 9 }));
      const ranks = skills.map(() => Math.floor(next() * (n % 3 === 0 ? 2 : size))); // every third field is mostly draws
      const theirs = openskill(skills.map((s) => [rating(s)]), { rank: ranks.map((r) => r + 1) }).map((team) => team[0]);
      const ours = rate(skills, ranks);
      ours.forEach((s, i) => {
        expect(s.mu).toBeCloseTo(theirs[i].mu, 9);
        expect(s.sigma).toBeCloseTo(theirs[i].sigma, 9);
      });
    }
  });

  it('uses the package defaults for a model nobody has seen', () => {
    expect(fresh()).toEqual({ mu: rating().mu, sigma: rating().sigma });
  });

  it('moves the winner up and the loser down by the same amount, and makes both more certain', () => {
    const [won, lost] = rate([fresh(), fresh()], [0, 1]);
    expect(won.mu).toBeGreaterThan(25);
    expect(won.mu - 25).toBeCloseTo(25 - lost.mu, 9);
    expect(won.sigma).toBeLessThan(RATING.sigma0);
    expect(lost.sigma).toBeCloseTo(won.sigma, 9);
  });

  it('a draw between equals moves neither mean; a draw pulls unequal models together', () => {
    const [a, b] = rate([fresh(), fresh()], [3, 3]);
    expect(a.mu).toBeCloseTo(25, 9);
    expect(b.mu).toBeCloseTo(25, 9);
    expect(a.sigma).toBeLessThan(RATING.sigma0);
    const [strong, weak] = rate([{ mu: 32, sigma: 3 }, { mu: 20, sigma: 3 }], [0, 0]);
    expect(strong.mu).toBeLessThan(32);
    expect(weak.mu).toBeGreaterThan(20);
  });

  it('an upset moves the ratings more than the expected result', () => {
    const strong = { mu: 32, sigma: 3 }, weak = { mu: 20, sigma: 3 };
    const expected = rate([strong, weak], [0, 1]), upset = rate([strong, weak], [1, 0]);
    expect(Math.abs(upset[0].mu - 32)).toBeGreaterThan(Math.abs(expected[0].mu - 32));
    expect(upset[1].mu - 20).toBeGreaterThan(20 - expected[1].mu);
  });

  it('only the order of the ranks counts, and the order of the competitors does not', () => {
    const skills = [{ mu: 27, sigma: 5 }, { mu: 22, sigma: 7 }, { mu: 30, sigma: 2 }];
    expect(rate(skills, [0, 1, 1])).toEqual(rate(skills, [5, 9.5, 9.5]));
    const turned = rate([skills[2], skills[0], skills[1]], [1, 0, 1]);
    const straight = rate(skills, [0, 1, 1]);
    expect(turned[1].mu).toBeCloseTo(straight[0].mu, 9);
    expect(turned[0].sigma).toBeCloseTo(straight[2].sigma, 9);
  });

  it('in a four-way match first gains, last loses, and the middle moves least', () => {
    const after = rate([fresh(), fresh(), fresh(), fresh()], [0, 1, 2, 3]);
    const mus = after.map((s) => s.mu);
    expect(mus).toEqual([...mus].sort((a, b) => b - a));
    expect(mus[0]).toBeGreaterThan(25);
    expect(mus[3]).toBeLessThan(25);
  });

  it('never lets certainty collapse: the variance keeps a floor, and every match adds a little doubt first', () => {
    const [a] = rate([{ mu: 25, sigma: 1e-9 }, fresh()], [0, 1]);
    expect(a.sigma).toBeGreaterThan(RATING.tau * Math.sqrt(RATING.minShrink) * 0.99);
    let s: Skill = { mu: 25, sigma: 0.2 }, t: Skill = { mu: 25, sigma: 0.2 };
    for (let i = 0; i < 2000; i++) [s, t] = rate([s, t], [i % 2, 1 - (i % 2)]);
    expect(s.sigma).toBeGreaterThan(0.5); // settles where the doubt added equals the doubt a match removes
  });
});

describe('the number shown', () => {
  it('starts a new model at the base and shows three sigma as the spread', () => {
    expect(shown(fresh())).toBe(1000);
    expect(spread(fresh())).toBe(1000);
    expect(shown({ mu: 30, sigma: 2 })).toBe(1000 + 40 * 24);
    expect(spread({ mu: 30, sigma: 2 })).toBe(240);
  });
});

describe('which matches count', () => {
  it('single matches count, as series do, when they are eligible', () => {
    expect(RATE_SINGLE_MATCHES).toBe(true);
    expect(rateable([{ model: 'a/x' }, { model: 'b/y' }], true)).toBe(true);
    expect(rateable([{ model: 'a/x' }, { model: 'b/y' }], false)).toBe(false);
    expect(rateable([{ model: 'a/x' }, {}], true)).toBe(false); // a scripted side
    expect(rateable([{}, { model: 'custom-lab/some-model' }], true)).toBe(false);
  });

  it('a match would be fit to count unless it is private or a faction uses a custom endpoint', () => {
    expect(eligible([{}, {}], true)).toBe(true);
    expect(eligible([{}, {}], false)).toBe(false);
    expect(eligible([{ model: 'anthropic/claude-opus-5.5' }, {}], true)).toBe(true);
    expect(eligible([{}, { model: 'custom-lab/some-model' }], true)).toBe(false);
  });

  it('it does count once it has finished with a place for everyone and nobody stopped it', () => {
    const ok = { rateable: true, done: true, stopped: null, places: [0, 1] };
    expect(counts(ok)).toBe(true);
    expect(counts({ ...ok, stopped: 'spend-cap' })).toBe(true);
    expect(counts({ ...ok, stopped: undefined })).toBe(true);
    expect(counts({ ...ok, stopped: 'stop-requested' })).toBe(false);
    expect(counts({ ...ok, rateable: false })).toBe(false);
    expect(counts({ ...ok, done: false })).toBe(false);
    expect(counts({ ...ok, places: null })).toBe(false);
    expect(counts({ ...ok, places: [] })).toBe(false);
    expect(counts({ ...ok, places: [0, null] })).toBe(false);
  });

  it('the competitors are the models, each once; a model with several factions takes its average place', () => {
    expect(competitors(match('a', 1, ['opus', 1], ['sonnet', 0]))).toEqual([
      { model: 'opus', rank: 1, factions: ['F0'] }, { model: 'sonnet', rank: 0, factions: ['F1'] },
    ]);
    expect(competitors(match('a', 1, ['opus', 0], ['sonnet', 1], ['opus', 3], ['haiku', 2]))).toEqual([
      { model: 'opus', rank: 1.5, factions: ['F0', 'F2'] }, { model: 'sonnet', rank: 1, factions: ['F1'] }, { model: 'haiku', rank: 2, factions: ['F3'] },
    ]);
  });

  it('nothing is learned from one model against itself, or with a model or a place missing', () => {
    expect(competitors(match('a', 1, ['opus', 0], ['opus', 1]))).toBeNull();
    expect(competitors(match('a', 1, ['opus', 0], [null, 1]))).toBeNull();
    expect(competitors(match('a', 1, ['opus', 0], ['sonnet', null]))).toBeNull();
  });
});

describe('the table', () => {
  const history = [
    match('m3', 300, ['opus', 0], ['sonnet', 0]),                               // a draw
    match('m1', 100, ['opus', 0], ['sonnet', 1]),
    match('m2', 200, ['sonnet', 1], ['opus', 0], ['scripted', 2]),
    match('m4', 400, ['opus', 0], ['opus', 1]),                                 // a mirror: not rated
    match('m5', 500, ['scripted', 0], ['sonnet', 1]),
  ];
  const ratings = rateAll(history);

  it('lists the models best first with their record', () => {
    expect(ratings.table.map((m) => m.model)).toEqual(['opus', 'scripted', 'sonnet']);
    const [opus, scripted, sonnet] = ratings.table;
    expect(opus).toMatchObject({ matches: 3, wins: 2, draws: 1, losses: 0, lastPlayed: 300 });
    expect(sonnet).toMatchObject({ matches: 4, wins: 0, draws: 1, losses: 3, lastPlayed: 500 });
    expect(scripted).toMatchObject({ matches: 2, wins: 1, draws: 0, losses: 1, lastPlayed: 500 });
    for (const m of ratings.table) {
      expect(m.rating).toBe(shown(m));
      expect(m.spread).toBe(spread(m));
    }
    expect(opus.rating).toBeGreaterThan(1000);
  });

  it('plays the matches in the order they finished, whatever order they are given in', () => {
    expect(rateAll([...history].reverse())).toEqual(ratings);
    expect(ratings.changes.map((c) => c.match)).toEqual(['m1', 'm1', 'm2', 'm2', 'm2', 'm3', 'm3', 'm5', 'm5']);
    // Matches that finished in the same millisecond go by id.
    const tie = [match('b', 7, ['x', 0], ['y', 1]), match('a', 7, ['y', 0], ['x', 1])];
    expect(rateAll(tie).changes.map((c) => c.match)).toEqual(['a', 'a', 'b', 'b']);
    expect(rateAll(tie)).toEqual(rateAll([...tie].reverse()));
  });

  it('is the same sum as rating each match by hand', () => {
    let opus = fresh(), sonnet = fresh(), scripted = fresh();
    [opus, sonnet] = rate([opus, sonnet], [0, 1]);
    [sonnet, opus, scripted] = rate([sonnet, opus, scripted], [1, 0, 2]);
    [opus, sonnet] = rate([opus, sonnet], [0, 0]);
    [scripted, sonnet] = rate([scripted, sonnet], [0, 1]);
    const by = Object.fromEntries(ratings.table.map((m) => [m.model, m]));
    expect(by.opus.mu).toBeCloseTo(opus.mu, 9);
    expect(by.sonnet.sigma).toBeCloseTo(sonnet.sigma, 9);
    expect(by.scripted.mu).toBeCloseTo(scripted.mu, 9);
  });

  it('records what each match did to each model', () => {
    const first = ratings.changes.filter((c) => c.match === 'm1');
    expect(first).toMatchObject([
      { model: 'opus', factions: ['F0'], place: 0, opponents: ['sonnet'], before: 1000, finished: 100 },
      { model: 'sonnet', factions: ['F1'], place: 1, opponents: ['opus'], before: 1000 },
    ]);
    expect(first[0].after).toBeGreaterThan(first[1].after);
    const second = ratings.changes.filter((c) => c.match === 'm2');
    expect(second.map((c) => [c.model, c.place])).toEqual([['sonnet', 1], ['opus', 0], ['scripted', 2]]);
    expect(second[1].before).toBe(first[0].after);
    expect(second[2].opponents).toEqual(['sonnet', 'opus']);
    // A draw: both share place 0.
    expect(ratings.changes.filter((c) => c.match === 'm3').map((c) => c.place)).toEqual([0, 0]);
    expect(ratings.changes.some((c) => c.match === 'm4')).toBe(false);
  });

  it('a model with two factions is one line of the match, placed among the models', () => {
    const r = rateAll([match('m', 1, ['opus', 0], ['sonnet', 1], ['opus', 3], ['haiku', 2])]);
    expect(r.changes.map((c) => [c.model, c.place, c.factions])).toEqual([['opus', 1, ['F0', 'F2']], ['sonnet', 0, ['F1']], ['haiku', 2, ['F3']]]);
    expect(r.table.find((m) => m.model === 'opus')).toMatchObject({ matches: 1, wins: 0, losses: 1 });
  });

  it('equal ratings are listed by name', () => {
    expect(rateAll([match('m', 1, ['b', 0], ['a', 0])]).table.map((m) => m.model)).toEqual(['a', 'b']);
    expect(rateAll([]).table).toEqual([]);
  });
});

describe('the pages of the API', () => {
  const ratings = rateAll([match('m1', 100, ['opus', 0], ['sonnet', 1]), match('m2', 200, ['opus', 1], ['sonnet', 0]), match('m3', 300, ['opus', 0], ['haiku', 1])]);
  const only = (r: Ratings): Standings => ({ rated: r, tentative: r });

  it('the table, with how many matches are behind it', () => {
    expect(ratingsPage(only(ratings))).toEqual({ models: ratings.table, matches: 3, unranked: [] });
  });
  it('one model: its line, its position and its matches, newest first', () => {
    const page = modelRatingPage(only(ratings), 'sonnet')!;
    expect(page.model!.model).toBe('sonnet');
    expect(page.position).toBe(ratings.table.findIndex((m) => m.model === 'sonnet') + 1);
    expect(page.history.map((c) => c.match)).toEqual(['m2', 'm1']);
    expect(page.history[0].after).toBe(page.model!.rating);
    expect(page.tentativePosition).toBeNull();
    expect(page.player).toBeNull();
    expect(modelRatingPage(only(ratings), 'nobody')).toBeNull();
  });
  it('what one model spent over its matches: its factions in each added together, cost over the priced ones', () => {
    const f = (model: string, calls: number, usd: number | null, ms?: number) => ({ name: 'x', model, usd, usage: { calls, input: calls * 100, cacheRead: 0, cacheWrite: 0, output: calls * 10 }, ...(ms === undefined ? {} : { ms }) });
    // Time counts only the matches that recorded it for every one of the model's sides.
    expect(modelSpend([[f('opus', 10, 1, 60_000), f('sonnet', 5, 0.5)], [f('opus', 4, 0.5, 1000), f('opus', 6, 0.5)], [f('opus', 2, null, 30_000)], null, [f('haiku', 1, 0)]], 'opus'))
      .toEqual({ matches: 3, calls: 22, input: 2200, output: 220, usd: 2, priced: 2, ms: 90_000, timed: 2 });
    expect(modelSpend([[f('sonnet', 1, 0)], null], 'opus')).toBeNull();
    // Old rows without usage are passed over.
    expect(modelSpend([[{ name: 'x', model: 'opus', usd: 1 } as never]], 'opus')).toBeNull();
    expect(modelRatingPage(only(ratings), 'opus', null, { matches: 1, calls: 1, input: 1, output: 1, usd: 1, priced: 1, ms: 0, timed: 0 })!.spend!.calls).toBe(1);
    expect(modelRatingPage(only(ratings), 'opus')!.spend).toBeNull();
  });
  it('one match: what it did to its models', () => {
    expect(matchRatingsPage(ratings, 'm3').changes.map((c) => c.model)).toEqual(['opus', 'haiku']);
    expect(matchRatingsPage(ratings, 'zz').changes).toEqual([]);
  });
  it('their addresses', () => {
    expect(ratingsPath).toBe('/api/ratings');
    expect(modelRatingPath('org/model:v1')).toBe('/api/ratings/model?name=org%2Fmodel%3Av1');
    expect(matchRatingsPath('abc')).toBe('/api/matches/abc/ratings');
  });
});

describe('tentative standings: models with no rated series yet', () => {
  const series = seriesMatches('s1', 500, {
    entries: [{ id: 'opus#1', model: 'opus' }, { id: 'sonnet#1', model: 'sonnet' }],
    pairs: [{ a: 'opus#1', b: 'sonnet#1', verdict: 'ahead', rated: true }],
  });
  const singles = [
    match('m1', 100, ['kimi', 0], ['gemini', 1]),
    match('m2', 200, ['kimi', 0], ['scripted', 1]),
    match('m3', 300, ['gemini', 0], ['opus', 0]),
    match('m4', 400, ['scripted', 0], ['scripted', 1]),
  ];
  const s = standingsOf(singles, series);

  it('ranks only series; the tentative table adds the single matches', () => {
    expect(s.rated.table.map((m) => m.model)).toEqual(['opus', 'sonnet']);
    expect(s.tentative.table.map((m) => m.model).sort()).toEqual(['gemini', 'kimi', 'opus', 'scripted', 'sonnet']);
  });
  it('lists the unranked by their tentative line, best first, without the scripted side', () => {
    const list = unranked(s);
    expect(list.map((m) => m.model)).toEqual(['kimi', 'gemini']);
    expect(list.map((m) => [m.wins, m.draws, m.losses])).toEqual([[2, 0, 0], [0, 1, 1]]);
    expect(ratingsPage(s)).toEqual({ models: s.rated.table, matches: 1, unranked: list });
  });
  it('says whether each match was won, drawn or lost', () => {
    expect(s.tentative.changes.filter((c) => c.match === 'm3').map((c) => c.result)).toEqual(['drew', 'drew']);
    expect(s.tentative.changes.filter((c) => c.match === 'm1').map((c) => [c.model, c.result])).toEqual([['kimi', 'won'], ['gemini', 'lost']]);
  });
  it('a model page for an unranked model: its tentative line, place and single matches', () => {
    const page = modelRatingPage(s, 'gemini')!;
    expect(page.model).toBeNull();
    expect(page.position).toBeNull();
    expect(page.history).toEqual([]);
    expect(page.tentative!.model).toBe('gemini');
    expect(page.tentativePosition).toBe(2);
    expect(page.matches.map((c) => c.match)).toEqual(['m3', 'm1']);
  });
  it('a ranked model page lists its single matches too, but no series pairs among them', () => {
    const page = modelRatingPage(s, 'opus')!;
    expect(page.position).toBe(1);
    expect(page.tentativePosition).toBeNull();
    expect(page.history.map((c) => c.series)).toEqual(['s1']);
    expect(page.matches.map((c) => c.match)).toEqual(['m3']);
  });
  it('a player with no matches still has a page; anyone else is not found', () => {
    const player: Player = { model: 'luna', repo: 'luna', label: 'Luna', vendor: 'OpenAI', tier: 'cheap', enabled: true, note: null, description: 'Low-cost model from OpenAI.', narrate: false, effort: null, created: 0 };
    expect(modelRatingPage(s, 'luna', player)).toEqual({ model: null, position: null, history: [], tentative: null, tentativePosition: null, matches: [], player, spend: null });
    expect(modelRatingPage(s, 'luna')).toBeNull();
  });
  it('which single matches count towards it', () => {
    const f = (model: string | null, place: number | null) => ({ model, place });
    expect(tentativeCounts({ status: 'done', public: true, factions: [f('a', 0), f('scripted', 1)] })).toBe(true);
    expect(tentativeCounts({ status: 'failed', public: true, factions: [f('a', 0), f('b', 1)] })).toBe(false);
    expect(tentativeCounts({ status: 'done', public: false, factions: [f('a', 0), f('b', 1)] })).toBe(false);
    expect(tentativeCounts({ status: 'done', public: true, factions: [f('a', 0), f('custom-x/y', 1)] })).toBe(false);
    expect(tentativeCounts({ status: 'done', public: true, factions: [f('a', 0), f('b', null)] })).toBe(false);
    expect(tentativeCounts({ status: 'done', public: true, factions: [f('a', 0)] })).toBe(false);
  });
});
