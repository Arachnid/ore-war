import { describe, expect, it } from 'vitest';
import { HARNESS } from '../src/config';
import { BAND, TYPICAL_COMMENTARY, TYPICAL_SIDE, TYPICAL_SIDE_IMPLICIT, dollars, estimate, estimateLines, estimateTotal, estimateTournament, SEAM_SHARE, VOID_MARGIN, fittingCap, range, marksCache, spentAll } from '../src/harness/estimate';
import { PRICES, budgetTokens, usd } from '../src/harness/spend';

const OPUS = 'anthropic/claude-opus-5.5', HAIKU = 'anthropic/claude-haiku-5.5', KIMI = 'moonshotai/kimi-k3.1-pro';

describe('the cost estimate', () => {
  it('prices a typical side in a band, by how the model caches', () => {
    const e = estimate({ models: [OPUS, KIMI] });
    expect(marksCache(OPUS)).toBe(true);
    expect(marksCache(KIMI)).toBe(false);
    const opus = usd(TYPICAL_SIDE, PRICES[OPUS])!, kimi = usd(TYPICAL_SIDE_IMPLICIT, PRICES[KIMI])!;
    expect(e.sides[0].likely).toEqual({ low: opus * BAND.low, high: opus * BAND.high });
    expect(e.sides[1].likely!.low).toBeCloseTo(kimi * BAND.low);
    // Opus sides measured on the gateway cost $2.46 to $3.41: inside the band.
    expect(e.sides[0].likely!.low).toBeLessThan(2.46);
    expect(e.sides[0].likely!.high).toBeGreaterThan(3.41);
    expect(e.match!.likely.low).toBeCloseTo(e.sides[0].likely!.low + e.sides[1].likely!.low);
  });

  it('puts the most a side can cost at its whole budgets, its match part held to the hidden ceiling', () => {
    const p = PRICES[OPUS], s = estimate({ models: [OPUS] }).sides[0];
    expect(s.most).toBeCloseTo(Math.min(spentAll(HARNESS.matchTokens, p), HARNESS.matchUsd) + spentAll(HARNESS.devbox.debriefTokens, p));
    const dear = { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 };
    expect(spentAll(HARNESS.matchTokens, dear)).toBeGreaterThan(HARNESS.matchUsd);
    expect(estimate({ models: ['dear/model'], prices: { 'dear/model': dear } }).sides[0].most).toBeCloseTo(HARNESS.matchUsd + spentAll(HARNESS.devbox.debriefTokens, dear));
    expect(s.setup!.most).toBeCloseTo(spentAll(HARNESS.devbox.setupTokens, p));
    const cheap = estimate({ models: [HAIKU] }).sides[0];
    expect(cheap.most).toBeCloseTo(spentAll(HARNESS.matchTokens, PRICES[HAIKU]) + spentAll(HARNESS.devbox.debriefTokens, PRICES[HAIKU]));
  });

  it('spends exactly the budget it is given, as the budget counts tokens', () => {
    const tokens = 1_000_000, out = tokens * 0.15, written = tokens - out, read = tokens * 30;
    expect(budgetTokens({ input: written + read, cacheRead: read, output: out })).toBe(tokens);
  });

  it('holds the match to its spend cap', () => {
    const e = estimate({ models: [OPUS, KIMI], spendCapUsd: 5 });
    expect(e.match).toMatchObject({ most: 5, capped: true });
    const loose = estimate({ models: [HAIKU, HAIKU], spendCapUsd: 50 });
    expect(loose.match!.capped).toBe(false);
    expect(loose.match!.most).toBeCloseTo(loose.sides[0].most! * 2);
  });

  it('leaves out models with no list price, and says so', () => {
    const e = estimate({ models: [OPUS, 'custom-x/m', 'custom-x/m'] });
    expect(e.unpriced).toEqual(['custom-x/m']);
    expect(e.sides[1]).toMatchObject({ likely: null, most: null, setup: null });
    expect(estimateLines(e).join('\n')).toContain('No list price is built in for custom-x/m');
    expect(estimate({ models: ['custom-x/m'] }).match).toBeNull();
  });

  it('prices the commentary from its model, capped by its own spending limit', () => {
    const e = estimate({ models: [], commentary: { model: OPUS, maxUsd: 5 } });
    const c = usd(TYPICAL_COMMENTARY, PRICES[OPUS])!;
    expect(e.commentary).toEqual({ model: OPUS, likely: { low: c * BAND.low, high: c * BAND.high }, most: 5 });
    // Opus commentaries measured on the gateway: $1.07 to $2.42.
    expect(e.commentary!.likely!.low).toBeLessThan(1.07);
    expect(e.commentary!.likely!.high).toBeGreaterThan(2.42);
    expect(estimate({ models: [], commentary: { model: 'custom-x/m', maxUsd: 5 } }).commentary).toEqual({ model: 'custom-x/m', likely: null, most: null });
  });

  it('says it in plain words', () => {
    expect(estimateLines(estimate({ models: [] }))).toEqual(['Scripted factions call no model, so the match costs nothing.']);
    const lines = estimateLines(estimate({ models: [OPUS, HAIKU], spendCapUsd: 5, commentary: { model: OPUS, maxUsd: 5 } })).join('\n');
    expect(lines).toMatch(/^anthropic\/claude-opus-5\.5: likely \$\d+\.\d\d to \$\d+\.\d\d, at most about \$\d+\./m);
    expect(lines).toContain('The match: likely');
    expect(lines).toContain('where the spend cap stops it');
    expect(lines).toContain("A model's first match also has its setup turn: for all of them, likely");
    expect(lines).toContain('The commentary by anthropic/claude-opus-5.5: likely');
    expect(lines).toContain('at most $5.00 (its spending limit)');
    const solo = estimateLines(estimate({ models: [HAIKU], commentary: { model: 'custom-x/m', maxUsd: 5 } })).join('\n');
    expect(solo).not.toContain('The match:');
    expect(estimateLines(estimate({ models: [OPUS], spendCapUsd: 1 })).join('\n')).toContain('The match: likely');
    expect(solo).toContain("A model's first match also has its setup turn: likely");
    expect(solo).toContain('the tool-call limit is what stops it');
  });
});

describe('a spend cap that fits the token budgets', () => {
  it('covers every priced side spending its whole budget, in whole dollars, between the floor and the ceiling', () => {
    const most = estimate({ models: [OPUS, OPUS.replace('opus', 'sonnet')] }).sides.reduce((a, s) => a + s.most!, 0);
    expect(most).toBeGreaterThan(5); // two frontier sides: the old $5 default stopped them early
    expect(fittingCap([OPUS, OPUS.replace('opus', 'sonnet')], 5, 50)).toBe(Math.ceil(most));
    expect(fittingCap([OPUS, OPUS], 5, 20)).toBe(20);
    expect(fittingCap(['anthropic/claude-haiku-5.5'], 5, 50)).toBe(5); // cheap: the floor
    expect(fittingCap([], 5, 50)).toBe(5);
    expect(fittingCap(['lab/unpriced'], 5, 50)).toBe(5);
  });

  it('totals the match and its commentary, and writes dollars as the page shows them', () => {
    const e = estimate({ models: [OPUS, HAIKU], commentary: { model: OPUS, maxUsd: 5 } });
    const total = estimateTotal(e)!;
    expect(total.likely.low).toBeCloseTo(e.match!.likely.low + e.commentary!.likely!.low);
    expect(total.likely.high).toBeCloseTo(e.match!.likely.high + e.commentary!.likely!.high);
    expect(total.most).toBeCloseTo(e.match!.most + 5);
    // No commentary: the match alone. Nothing priced: no total.
    expect(estimateTotal(estimate({ models: [OPUS] }))!.most).toBeCloseTo(estimate({ models: [OPUS] }).match!.most);
    expect(estimateTotal(estimate({ models: ['lab/unpriced'], commentary: { model: 'lab/other', maxUsd: 5 } }))).toBeNull();
    expect(estimateTotal(estimate({ models: [], commentary: { model: OPUS, maxUsd: 5 } }))!.most).toBe(5);
    // Held to the spend cap: the likely band goes no higher than it.
    const capped = estimateTotal(estimate({ models: [OPUS, OPUS], spendCapUsd: 3 }))!;
    expect([capped.likely.high, capped.most]).toEqual([3, 3]);
    expect([dollars(1.234), dollars(12.6), range({ low: 0.5, high: 14 })]).toEqual(['$1.23', '$13', '$0.50 to $14']);
  });
});

describe("a tournament's cost", () => {
  const side = (m: string) => estimate({ models: [m] }).sides[0];
  it('prices each game as an average pairing, at most the two dearest sides, with room for voids', () => {
    const e = estimateTournament({ models: [OPUS, HAIKU, KIMI, 'lab/unpriced'], swiss: 6, playoff: 3, commentary: 'playoffs', commentaryMaxUsd: 5 });
    const avg = (side(OPUS).likely!.low + side(HAIKU).likely!.low + side(KIMI).likely!.low) / 3;
    expect(e.swiss.games).toBe(6);
    expect(e.swiss.likely.low).toBeCloseTo(2 * avg * 6);
    const [a, b] = [side(OPUS).most!, side(HAIKU).most!, side(KIMI).most!].sort((x, y) => y - x);
    expect(e.playoff.most).toBeCloseTo((a + b) * 3);
    expect(e.unpriced).toEqual(['lab/unpriced']);
    // Commentary on the playoffs only; voids: 10% of the 9 games, rounded up.
    expect([e.commentary.games, e.commentary.upTo, e.commentary.most]).toEqual([3, 3, 15]);
    expect(e.margin).toMatchObject({ share: VOID_MARGIN, games: 1 });
    expect(e.total.most).toBeCloseTo(e.swiss.most + e.playoff.most + e.commentary.most + e.margin.most);
    expect(e.total.likely.high).toBeCloseTo(e.swiss.likely.high + e.playoff.likely.high + e.commentary.likely.high + e.margin.likely.high);
  });
  it('counts commentaries by the plan', () => {
    const n = (commentary: 'playoffs' | 'seam' | 'all' | 'none') => {
      const c = estimateTournament({ models: [OPUS, HAIKU], swiss: 10, playoff: 1, commentary, commentaryMaxUsd: 5 }).commentary;
      return [c.games, c.upTo];
    };
    expect(n('none')).toEqual([0, 0]);
    expect(n('playoffs')).toEqual([1, 1]);
    expect(n('seam')).toEqual([1 + Math.round(10 * SEAM_SHARE), 11]);
    expect(n('all')).toEqual([11, 11]);
  });
});
