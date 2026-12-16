import { describe, it, expect } from 'vitest';
import { generateMap, surveyMap, walk } from '../src/sim/mapgen';
import { STYLES, generateWild, measureBalance, spacingSpread, subsets } from '../src/sim/mapgen-wild';
import { loadMap } from '../src/sim/map';
import type { MapFile } from '../src/sim/types';

/** Steps from each site to each deposit, around deposits and standing trees. */
function stepsFromSites(m: MapFile) {
  const W = m.width, H = m.height, blocked = new Set(m.deposits.map((d) => d.y * W + d.x));
  return m.sites.map((s) => {
    const d = walk(W, H, (j) => m.rows[Math.floor(j / W)][j % W] === '.' && !blocked.has(j), s.x, s.y);
    return m.deposits.map((dep) => Math.min(...[[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dy]) => {
      const x = dep.x + dx, y = dep.y + dy;
      return x < 0 || y < 0 || x >= W || y >= H || d[y * W + x] < 0 ? Infinity : d[y * W + x] + 1;
    })));
  });
}

/** Generating a big map takes ~5 s alone but 7x that under v8 coverage, and more again on a busy CI runner (55-80 s
 *  seen there since ways are measured with diagonal steps), so the tests that generate the largest maps get longer
 *  than the suite's 60 s. */
const GENERATE_TIMEOUT = 180_000;

function grid(m: MapFile) {
  const W = m.width, g = new Uint8Array(W * m.height);
  m.rows.forEach((row, y) => [...row].forEach((ch, x) => { g[y * W + x] = '.#~^'.indexOf(ch); }));
  return { W, H: m.height, grid: g };
}

describe('asymmetric random maps', () => {
  it('is the default, and the same options give the same map', () => {
    const a = generateMap({ seed: 11 }), b = generateMap({ seed: 11 });
    expect(a).toEqual(b);
    expect(surveyMap(a).symmetric).toBe(false);
    expect(generateMap({ seed: 12 }).rows).not.toEqual(a.rows);
  });

  describe.each(STYLES)('style %s', (style) => {
    it.each([2, 3, 4] as const)('with %i factions: playable, nothing behind trees, and every site its own home deposits', (factions) => {
      const map = generateMap({ seed: 21, factions, style });
      const where = map.name;
      expect(where).toBe(`random-${factions}p-21-${style}`);
      expect(() => loadMap(map, factions)).not.toThrow();
      expect(map.sites).toHaveLength(factions);
      const s = surveyMap(map);
      expect(s.unreachableSites, where).toBe(0);
      expect(s.unreachableDeposits, where).toBe(0);
      expect(s.cutOffOpen, where).toBe(0);
      expect(s.cutOffByTrees, where).toBeLessThanOrEqual(12);
      expect(s.nearestKept, where).toBe(true);
      for (const site of map.sites) for (let dy = -1; dy <= 1; dy++) expect(map.rows[site.y + dy].slice(site.x - 1, site.x + 2), where).toBe('...');
      // The home package: each site has ore 1,500 and 800 within 12 steps, and no crystal: crystal is fought for.
      const steps = stepsFromSites(map);
      for (let i = 0; i < factions; i++) {
        const home = map.deposits.map((d, k) => ({ d, steps: steps[i][k] })).filter((x) => x.steps <= 12);
        expect(map.deposits.filter((d, k) => d.kind === 'crystal' && steps[i][k] <= 7), `${where} site ${i} crystal at home`).toEqual([]);
        for (const [kind, amount] of [['ore', 1500], ['ore', 800]] as const)
          expect(home.some((x) => x.d.kind === kind && x.d.amount === amount), `${where} site ${i} ${kind} ${amount}`).toBe(true);
      }
      // One or more outposts: open clearings, not bases, most with a stash of their own.
      expect(map.outposts!.length, where).toBeGreaterThanOrEqual(1);
      for (const o of map.outposts!) {
        for (let dy = -1; dy <= 1; dy++) expect(map.rows[o.y + dy].slice(o.x - 1, o.x + 2), where).toBe('...');
        expect(map.sites.some((p) => p.x === o.x && p.y === o.y), where).toBe(false);
      }
      expect(map.deposits.filter((d) => d.kind === 'ore' && d.amount === 900).length, where).toBeGreaterThanOrEqual(1);
      // Crystal is all away from the bases, and there is some: a rich deposit between each pair of rivals.
      expect(map.deposits.filter((d) => d.kind === 'crystal' && d.amount >= 3000).length, where).toBeGreaterThanOrEqual(1);
      // The sites are about equally far apart on foot with every tree standing, walking round deposits as the
      // generator measures it (with diagonal steps, through a deposit is a different number).
      const g = grid(map), dep = new Set(map.deposits.map((d) => d.y * g.W + d.x));
      const walked = map.sites.map((a) => walk(g.W, g.H, (j) => g.grid[j] === 0 && !dep.has(j), a.x, a.y, (j) => g.grid[j] === 0));
      expect(spacingSpread(map.sites.map((_a, i) => map.sites.map((b) => walked[i][b.y * g.W + b.x]))), where).toBeLessThanOrEqual(0.15);
      // The generator's balance score, recomputed from the file.
      const b = measureBalance(grid(map), map.sites.map((p) => [p.x, p.y]), map.deposits);
      expect(b.score, where).toBeLessThan(1);
    }, GENERATE_TIMEOUT);
  });

  it('does not give away the enemy base: with two factions it is seldom opposite one\'s own', () => {
    let opposite = 0, outposts = 0;
    const seeds = 16;
    for (let seed = 1; seed <= seeds; seed++) {
      const m = generateMap({ seed, factions: 2 });
      const [a, b] = m.sites;
      if (Math.hypot(m.width - 1 - a.x - b.x, m.height - 1 - a.y - b.y) <= 12) opposite++;
      outposts += m.outposts!.length;
    }
    expect(opposite).toBeLessThanOrEqual(seeds / 2);
    expect(outposts / seeds).toBeGreaterThanOrEqual(2);
  }, 240_000); // sixteen maps: about 7 s on a laptop, and over a minute on a busy CI runner

  it('lists every way of choosing k of n', () => {
    expect(subsets(4, 2)).toEqual([[0, 1], [0, 2], [1, 2], [0, 3], [1, 3], [2, 3]]);
    expect(subsets(3, 3)).toEqual([[0, 1, 2]]);
    expect(subsets(5, 0)).toEqual([[]]);
  });

  it('keeps the most balanced of its candidates', () => {
    const one = generateWild({ seed: 5, factions: 3, style: 'open', candidates: 1 })!;
    const six = generateWild({ seed: 5, factions: 3, style: 'open', candidates: 6 })!;
    expect(six.balance.score).toBeLessThanOrEqual(one.balance.score);
  });

  it('honours a chosen size and refuses impossible ones', () => {
    const m = generateMap({ seed: 2, width: 60, height: 40, style: 'rivers' });
    expect([m.width, m.height]).toEqual([60, 40]);
    expect(() => generateMap({ seed: 1, width: 20 })).toThrow(/from 32 to 128/);
    expect(() => generateMap({ seed: 1, factions: 5 as 2 })).toThrow(/2, 3 or 4/);
  });

  it('measures spacing by rank: zero for an even triangle, more when one site stands off', () => {
    expect(spacingSpread([[0, 50], [50, 0]])).toBe(0);
    expect(spacingSpread([[0, 50, 50], [50, 0, 50], [50, 50, 0]])).toBe(0);
    // Sites 0 and 1 are 50 apart, site 2 is 80 from both and watches them fight: nearest rivals 50, 50 and 80.
    expect(spacingSpread([[0, 50, 80], [50, 0, 80], [80, 80, 0]])).toBeCloseTo(30 / 50, 5);
  });

  it('measures balance: identical surroundings score zero, lopsided ones more', () => {
    const W = 40, H = 40, g = new Uint8Array(W * H);
    const even = measureBalance({ W, H, grid: g }, [[5, 20], [34, 20]], [{ x: 9, y: 20, kind: 'ore', amount: 100 }, { x: 30, y: 20, kind: 'ore', amount: 100 }]);
    expect(even.score).toBeCloseTo(0, 5);
    const lop = measureBalance({ W, H, grid: g }, [[5, 20], [34, 20]], [{ x: 9, y: 20, kind: 'ore', amount: 100 }, { x: 30, y: 20, kind: 'crystal', amount: 100 }]);
    expect(lop.access).toBeGreaterThan(0.4);
  });
});

describe('trees and contested deposits', () => {
  it('leaves the rich middle deposits about equally far from both bases on foot, trees standing', () => {
    // random-2p-878 once had its middle crystal 38 steps from one base and 18 from the other: trees planted after
    // the deposits lengthened one way only (18 / 18 with the trees felled).
    for (const seed of [878, 1005, 1013, 1014, 1021, 1029]) {
      const map = generateMap({ seed, factions: 2 });
      const steps = stepsFromSites(map);
      map.deposits.forEach((d, k) => {
        if (d.amount < 3600) return;
        // Trees may add 2 steps, or a tenth of the nearer walk (CONTEST_SHARE), to the gap placement left.
        const near = Math.min(steps[0][k], steps[1][k]);
        expect(Math.abs(steps[0][k] - steps[1][k]), `${map.name} ${d.kind} ${d.amount}`).toBeLessThanOrEqual(4 + Math.floor(near / 10));
      });
    }
  }, GENERATE_TIMEOUT);
});
