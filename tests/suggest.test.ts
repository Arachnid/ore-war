// Match suggestions: close, unmet, little-known pairs first.
import { describe, expect, it } from 'vitest';
import { RATING, type ModelRating, type RatedMatch } from '../src/server/ratings';
import { quality, suggestMatches } from '../src/server/suggest';

const P = (model: string) => ({ model, label: model });
const H = 3_600_000, NOW = 1_800_000_000_000;
let n = 0;
/** A finished match: `a` beat `b` (or drew, with `draw`), `ago` hours ago. */
const match = (a: string, b: string, ago = 48, draw = false): RatedMatch => ({
  id: `m${++n}`, finished: NOW - ago * H,
  factions: [{ name: 'red', model: a, place: 0 }, { name: 'blue', model: b, place: draw ? 0 : 1 }],
});

describe('match quality', () => {
  it('is highest for equal skills and falls as they part or grow uncertain', () => {
    const s = { mu: 25, sigma: 2 };
    expect(quality(s, s)).toBeGreaterThan(quality(s, { mu: 30, sigma: 2 }));
    expect(quality(s, s)).toBeGreaterThan(quality({ mu: 25, sigma: 8 }, { mu: 25, sigma: 8 }));
    expect(quality(s, s)).toBeLessThanOrEqual(1);
  });
});

describe('suggestions', () => {
  it('puts pairs that have not met first, and says why', () => {
    const history = [match('x/a', 'x/b'), match('x/b', 'x/a'), match('x/a', 'x/b', 48, true)];
    const s = suggestMatches([P('x/a'), P('x/b'), P('x/c')], history, [], NOW);
    expect(s).toHaveLength(3);
    expect(s[2]).toMatchObject({ a: 'x/a', b: 'x/b', met: 3, record: [1, 1, 1] });
    expect(s[2].reasons).toContain('Met 3 times: 1-1-1');
    for (const x of s.slice(0, 2)) expect(x.reasons[0]).toBe('Never met');
  });

  it('prefers close skills, from form when no series rates them', () => {
    // a has beaten d again and again; b and c are level.
    const history = [...Array.from({ length: 6 }, () => match('x/a', 'x/d')), match('x/b', 'x/c', 30, true)];
    const s = suggestMatches([P('x/a'), P('x/b'), P('x/c'), P('x/d')], history, [], NOW, 10);
    const ad = s.find((x) => x.a === 'x/a' && x.b === 'x/d');
    // a v d is lopsided and has been played: it comes last if at all.
    expect(ad === undefined || s.indexOf(ad) === s.length - 1).toBe(true);
    expect(s[0].rated).toEqual([false, false]);
  });

  it('uses a rated series\' number over form, and marks it', () => {
    const official: ModelRating[] = [{ model: 'x/a', mu: 30, sigma: 2, rating: 1000, spread: 10, matches: 5, wins: 5, draws: 0, losses: 0, lastPlayed: NOW }];
    const [s] = suggestMatches([P('x/a'), P('x/b')], [], official, NOW);
    expect(s.rated).toEqual([true, false]);
    expect(s.shown[0]).toBe(Math.round(RATING.base + RATING.scale * (30 - 6)));
  });

  it('marks down a pair that met in the last day, and a model plays at most twice', () => {
    const recent = suggestMatches([P('x/a'), P('x/b')], [match('x/a', 'x/b', 2)], [], NOW)[0];
    const older = suggestMatches([P('x/a'), P('x/b')], [match('x/a', 'x/b', 50)], [], NOW)[0];
    expect(recent.reasons).toContain('Met in the last day');
    expect(recent.score).toBeLessThan(older.score);
    const many = suggestMatches(['a', 'b', 'c', 'd', 'e'].map((m) => P(`x/${m}`)), [], [], NOW, 10);
    const count = new Map<string, number>();
    for (const s of many) for (const m of [s.a, s.b]) count.set(m, (count.get(m) ?? 0) + 1);
    expect(Math.max(...count.values())).toBeLessThanOrEqual(2);
    expect(many[0].reasons).toEqual(['Never met', 'Close on form', 'Little known of either']);
  });

  it('skips matches it cannot learn from, and a pair beyond the limit', () => {
    const odd: RatedMatch = { id: 'z', finished: NOW, factions: [{ name: 'red', model: 'x/a', place: null }, { name: 'blue', model: 'x/b', place: 1 }] };
    const s = suggestMatches([P('x/a'), P('x/b'), P('x/c')], [odd], [], NOW, 1);
    expect(s).toHaveLength(1);
    expect(s[0].met).toBe(0);
    expect(suggestMatches([P('x/a')], [], [], NOW)).toEqual([]);
  });
});
