// Forest that matters on random maps: belts across the ways between rivals and to the rich deposits, groves round
// the rich deposits. Nothing may ever need felling (Nick, 2026-12-14: felling must not be the only way anywhere), but
// felling a belt is a shortcut.
import { describe, expect, it } from 'vitest';
import { generateMap, walk } from '../src/sim/mapgen';
import { LAND, ROCK, TREE, addBelts, addGroves, gateRoutes, routeLengths, type Ctx, type PlacedDeposit } from '../src/sim/mapgen-core';
import { Rng } from '../src/sim/rng';
import type { MapFile } from '../src/sim/types';

function ctx(W: number, H: number, rows?: string[]): Ctx {
  const grid = new Uint8Array(W * H);
  rows?.forEach((row, y) => [...row].forEach((ch, x) => { grid[y * W + x] = ch === '#' ? ROCK : LAND; }));
  return { W, H, factions: 2, rng: new Rng(1), seed: 7, grid, orbit: (x, y) => [[x, y]] };
}

const lengths = (c: Ctx, sites: [number, number][], deposits: PlacedDeposit[]) =>
  routeLengths(c, sites, new Set(deposits.map((d) => d.y * c.W + d.x)), gateRoutes(c, sites, deposits));

describe('belts', () => {
  // Two sites either side of a rock ridge with one wide gap in the middle: a belt across the gap (it may end in the
  // open) makes the way round longer, and felling it is the shortcut.
  const W = 40, H = 24;
  const rows = Array.from({ length: H }, (_r, y) => [...Array(W)].map((_c, x) => (x === 20 && y > 3 && y < 20 && (y < 9 || y > 15) ? '#' : '.')).join(''));
  const sites: [number, number][] = [[4, 12], [35, 12]];
  // Three each by the sites, so that each site's nearest three are its own (gateRoutes: those must stay as near).
  const deposits: PlacedDeposit[] = [[7, 12], [4, 15], [4, 9], [32, 12], [35, 15], [35, 9]].map(([x, y]) => ({ x, y, kind: 'ore', amount: 1500 }));

  it('plants a belt that lengthens the way between rivals, never past the detour cap, and keeps home ways', () => {
    const c = ctx(W, H, rows);
    const before = lengths(c, sites, deposits);
    const planted = addBelts(c, sites, deposits, new Set(), undefined);
    expect(planted).toBeGreaterThan(0);
    const after = lengths(c, sites, deposits);
    const routes = gateRoutes(c, sites, deposits);
    routes.forEach((r, k) => {
      expect(after[k]).toBeGreaterThan(0); // still reachable, trees standing
      expect(after[k]).toBeLessThanOrEqual(before[k] * 1.6);
      if (r.kind === 'home') expect(after[k]).toBe(before[k]);
    });
    const between = routes.findIndex((r) => r.kind === 'site');
    expect(after[between] - before[between]).toBeGreaterThanOrEqual(6);
  });

  it('plants nothing that keep turns down', () => {
    const c = ctx(W, H, rows);
    expect(addBelts(c, sites, deposits, new Set(), () => false)).toBe(0);
    expect([...c.grid].filter((g) => g === TREE)).toHaveLength(0);
  });
});

describe('groves', () => {
  it('rings a rich deposit, open where each site comes in, so its ways stay as long', () => {
    const c = ctx(40, 24);
    const sites: [number, number][] = [[4, 12], [35, 12]];
    const deposits: PlacedDeposit[] = [{ x: 20, y: 12, kind: 'crystal', amount: 3600 }];
    const before = lengths(c, sites, deposits);
    const planted = addGroves(c, sites, deposits, [0], undefined);
    expect(planted).toBeGreaterThan(8);
    expect(lengths(c, sites, deposits)).toEqual(before);
    // Every tree is within four cells of it.
    let ring = 0;
    for (let y = 8; y <= 16; y++) for (let x = 16; x <= 24; x++) if (c.grid[y * 40 + x] === TREE) ring++;
    expect(ring).toBe(planted);
  });

  it('plants nothing that keep turns down', () => {
    const c = ctx(40, 24);
    expect(addGroves(c, [[4, 12], [35, 12]], [{ x: 20, y: 12, kind: 'crystal', amount: 3600 }], [0], () => false)).toBe(0);
  });
});

/** Steps from site 0 to everything, with trees standing or felled. */
function from0(m: MapFile, felled: boolean) {
  const W = m.width, blocked = new Set(m.deposits.map((d) => d.y * W + d.x));
  const ok = (j: number) => { const ch = m.rows[Math.floor(j / W)][j % W]; return (ch === '.' || (felled && ch === '^')) && !blocked.has(j); };
  const land = (j: number) => { const ch = m.rows[Math.floor(j / W)][j % W]; return ch === '.' || (felled && ch === '^'); };
  return walk(W, m.height, ok, m.sites[0].x, m.sites[0].y, land);
}
const near = (m: MapFile, d: Float64Array, x: number, y: number) => Math.min(...[[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dy]) => {
  const v = d[(y + dy) * m.width + x + dx]; return x + dx < 0 || y + dy < 0 || x + dx >= m.width || y + dy >= m.height || v < 0 ? Infinity : v + 1;
}));

describe('two-player random maps', () => {
  const maps = Array.from({ length: 16 }, (_v, k) => generateMap({ seed: 300 + k, factions: 2 }));

  it('never need a tree felled to reach a base or a deposit', () => {
    for (const m of maps) {
      const d = from0(m, false);
      for (const s of m.sites) expect(d[s.y * m.width + s.x], m.name).toBeGreaterThanOrEqual(0);
      for (const dep of m.deposits) expect(near(m, d, dep.x, dep.y), `${m.name} ${dep.x},${dep.y}`).toBeLessThan(Infinity);
    }
  });

  it('often have a shortcut through trees between the bases, and groves round the rich deposits', () => {
    let shortcuts = 0, groves = 0, rich = 0;
    for (const m of maps) {
      const [a, b] = [from0(m, false), from0(m, true)], t = m.sites[1].y * m.width + m.sites[1].x;
      if (b[t] <= a[t] * 0.85) shortcuts++;
      for (const dep of m.deposits.filter((x) => x.amount === 6000 || x.amount === 3600)) {
        rich++;
        let trees = 0;
        for (let y = dep.y - 3; y <= dep.y + 3; y++) for (let x = dep.x - 3; x <= dep.x + 3; x++) if (m.rows[y]?.[x] === '^') trees++;
        if (trees >= 6) groves++;
      }
    }
    // Diagonal steps cut the way round a belt short: with belts tuned for four-way moves 2 of these 16 had one. With
    // belts square to the way (diagonal ones too), longer and counting from 4 steps, 7.
    expect(shortcuts).toBeGreaterThanOrEqual(5);
    expect(groves).toBeGreaterThanOrEqual(rich / 2);
  });
});

describe('belts on a diagonal way', () => {
  it('stand square to it, as a diagonal band that diagonal steps cannot cut through', () => {
    // Open ground, sites at opposite corners: the way between them runs diagonally, and a belt across it does too.
    const W = 40, H = 40, c = ctx(W, H);
    const sites: [number, number][] = [[4, 4], [35, 35]];
    const deposits: PlacedDeposit[] = [[7, 4], [4, 7], [7, 7], [32, 35], [35, 32], [32, 32]].map(([x, y]) => ({ x, y, kind: 'ore', amount: 1500 }));
    const before = lengths(c, sites, deposits);
    expect(addBelts(c, sites, deposits, new Set(), undefined)).toBeGreaterThan(0);
    const after = lengths(c, sites, deposits), between = gateRoutes(c, sites, deposits).findIndex((r) => r.kind === 'site');
    expect(after[between] - before[between]).toBeGreaterThanOrEqual(4);
    // Square to the way: some anti-diagonal (x + y the same) holds trees spread 8 or more cells across.
    const spread = new Map<number, [number, number]>();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (c.grid[y * W + x] === TREE) {
      const [lo, hi] = spread.get(x + y) ?? [Infinity, -Infinity];
      spread.set(x + y, [Math.min(lo, x - y), Math.max(hi, x - y)]);
    }
    expect(Math.max(...[...spread.values()].map(([lo, hi]) => hi - lo))).toBeGreaterThanOrEqual(8);
  });
});
