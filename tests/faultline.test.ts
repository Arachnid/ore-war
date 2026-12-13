import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli';
import { loadMap } from '../src/sim/map';
import type { GameMap, MapFile } from '../src/sim/types';

const root = join(__dirname, '..');
const file = (): MapFile => JSON.parse(readFileSync(join(root, 'maps/faultline.json'), 'utf8'));
type P = { x: number; y: number };
const STEPS: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
/** A home pocket, for these tests: the open ground within this straight-line distance of a base. */
const HOME = 13;
const near = (c: P, s: P) => (c.x - s.x) ** 2 + (c.y - s.y) ** 2 <= HOME * HOME;

/** Walking distances from `from`, moving N/E/S/W over open ground; deposits, bases and `shut` cells block. */
function walk(m: GameMap, from: P, shut: (c: P) => boolean = () => false) {
  const W = m.width, H = m.height;
  const taken = new Set([...m.deposits, ...m.sites].map((d) => d.y * W + d.x));
  const dist = new Map<number, number>([[from.y * W + from.x, 0]]), prev = new Map<number, number>();
  const todo = [from.y * W + from.x];
  for (let i = 0; i < todo.length; i++) {
    const c = todo[i], x = c % W, y = (c - x) / W;
    for (const [dx, dy] of STEPS) {
      const nx = x + dx, ny = y + dy, n = ny * W + nx;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H || dist.has(n) || m.walls[n] || m.water[n]) continue;
      if (taken.has(n) || shut({ x: nx, y: ny })) {
        // a blocked cell can be the goal (a base) but not a stepping stone
        if (taken.has(n) && !shut({ x: nx, y: ny })) { dist.set(n, dist.get(c)! + 1); prev.set(n, c); }
        continue;
      }
      dist.set(n, dist.get(c)! + 1); prev.set(n, c); todo.push(n);
    }
  }
  const at = (p: P) => (p.x < 0 || p.y < 0 || p.x >= W || p.y >= H ? undefined : dist.get(p.y * W + p.x));
  const path = (to: P): P[] => {
    const out: P[] = [];
    for (let c: number | undefined = to.y * W + to.x; c !== undefined; c = prev.get(c)) out.push({ x: c % W, y: Math.floor(c / W) });
    return out.reverse();
  };
  return { at, path };
}

/** Gates out of a base's pocket. The pocket is the open ground reachable from the base without going more than HOME
 *  from it; its rim is the pocket cells more than HOME - 1 away. A gate is a run of rim cells (touching, diagonals
 *  included) from which the other base can be reached without coming back within HOME of this one. */
function gates(m: GameMap, base: P, other: P): number {
  const W = m.width;
  const pocket = walk(m, base, (c) => !near(c, base));
  const outside = walk(m, other, (c) => near(c, base));
  const taken = new Set(m.deposits.map((d) => d.y * W + d.x));
  const open = (x: number, y: number) => outside.at({ x, y }) !== undefined && !taken.has(y * W + x);
  const rim = new Set<number>();
  for (let y = 0; y < m.height; y++) for (let x = 0; x < W; x++) {
    const d = (x - base.x) ** 2 + (y - base.y) ** 2;
    if (pocket.at({ x, y }) !== undefined && d > (HOME - 1) ** 2 && d <= HOME * HOME && !m.walls[y * W + x] && !m.water[y * W + x]) rim.add(y * W + x);
  }
  let count = 0;
  while (rim.size) {
    const first = rim.values().next().value!;
    rim.delete(first);
    const run = [first];
    for (let i = 0; i < run.length; i++) {
      const x = run[i] % W, y = (run[i] - x) / W;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const n = (y + dy) * W + x + dx;
        if (rim.delete(n)) run.push(n);
      }
    }
    if (run.some((c) => STEPS.some(([dx, dy]) => open((c % W) + dx, Math.floor(c / W) + dy)))) count++;
  }
  return count;
}

describe('the faultline map', () => {
  it('loads for two factions, 64 by 44, with mountains, water, ore and refilling fuel wells', () => {
    const m = loadMap(file(), 2);
    expect([m.width, m.height, m.sites.length]).toEqual([64, 44, 2]);
    expect(m.walls.some((c) => c === 1) && m.water.some((c) => c === 1)).toBe(true);
    expect(m.deposits.some((d) => d.kind === 'ore')).toBe(true);
    const wells = m.deposits.filter((d) => d.kind === 'fuel');
    expect(wells.length).toBeGreaterThanOrEqual(4);
    for (const w of wells) expect(w.regen).toBeGreaterThan(0);
  });

  it('is the same from both sites: a half turn about the centre maps terrain, deposits and sites onto themselves', () => {
    const f = file(), W = f.width, H = f.height;
    const half = (p: P) => ({ x: W - 1 - p.x, y: H - 1 - p.y });
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const t = half({ x, y });
      if (f.rows[t.y][t.x] !== f.rows[y][x]) throw new Error(`terrain at ${x},${y} differs from its half turn ${t.x},${t.y}`);
    }
    expect(half(f.sites[0])).toEqual(f.sites[1]);
    const key = (d: MapFile['deposits'][number]) => JSON.stringify([d.x, d.y, d.kind, d.amount, d.regen ?? null, d.cap ?? null]);
    const all = new Set(f.deposits.map(key));
    expect(all.size).toBe(f.deposits.length);
    for (const d of f.deposits) expect(all).toContain(key({ ...d, ...half(d) }));
  });

  it('the bases are 50 to 60 steps apart on foot, so a medium tank (150) makes the round trip', () => {
    const m = loadMap(file(), 2);
    const d = walk(m, m.sites[0]).at(m.sites[1]);
    expect(d).toBeGreaterThanOrEqual(50);
    expect(d).toBeLessThanOrEqual(60);
    expect(walk(m, m.sites[1]).at(m.sites[0])).toBe(d);
  });

  it('there are at least three distinct routes between the bases', () => {
    // Find the shortest route, close every cell of it outside both home pockets, and look again.
    const m = loadMap(file(), 2), [a, b] = m.sites;
    const shut = new Set<string>(), lengths: number[] = [];
    for (;;) {
      const w = walk(m, a, (c) => shut.has(`${c.x},${c.y}`));
      const d = w.at(b);
      if (d === undefined) break;
      lengths.push(d);
      for (const c of w.path(b)) if (!near(c, a) && !near(c, b)) shut.add(`${c.x},${c.y}`);
    }
    expect(lengths.length).toBeGreaterThanOrEqual(3);
    expect(lengths[2]).toBeLessThanOrEqual(75); // the third route is not a long way round
  });

  it('each base has at least three gates out of its home pocket', () => {
    const m = loadMap(file(), 2), [a, b] = m.sites;
    expect(gates(m, a, b)).toBeGreaterThanOrEqual(3);
    expect(gates(m, b, a)).toBeGreaterThanOrEqual(3);
  });

  it('every deposit can be reached on foot, and the ground round each base is open', () => {
    const m = loadMap(file(), 2), W = m.width;
    const w = walk(m, m.sites[0]);
    for (const d of m.deposits) expect(w.at(d), `${d.kind} at ${d.x},${d.y}`).toBeDefined();
    const taken = new Set(m.deposits.map((d) => d.y * W + d.x));
    for (const s of m.sites) for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const c = (s.y + dy) * W + s.x + dx;
      expect(m.walls[c] || m.water[c] || taken.has(c), `next to site ${s.x},${s.y}`).toBeFalsy();
    }
  });

  it('the rich contested wells are as far on foot from one base as from the other, and each side has wells of its own', () => {
    const m = loadMap(file(), 2), [a, b] = m.sites;
    const wa = walk(m, a), wb = walk(m, b);
    const rich = m.deposits.filter((d) => d.kind === 'fuel' && (d.cap ?? 0) >= 600);
    expect(rich.length).toBeGreaterThanOrEqual(2);
    for (const d of rich) expect(Math.abs(wa.at(d)! - wb.at(d)!), `well at ${d.x},${d.y}`).toBeLessThanOrEqual(2);
    const home = m.deposits.filter((d) => d.kind === 'fuel' && wa.at(d)! <= 12);
    expect(home.length).toBeGreaterThanOrEqual(1);
  });

  it('the duel example plays on faultline with two factions', async () => {
    const cfg = JSON.parse(readFileSync(join(root, 'examples/duel.json'), 'utf8'));
    expect(cfg.map).toBe('../maps/faultline.json');
    expect(cfg.factions.length).toBe(2);
    const lines: string[] = [];
    const out = mkdtempSync(join(tmpdir(), 'arena-duel-'));
    expect(await main(['run', join(root, 'examples/duel.json'), '--out', out, '--ticks', '150'], (l) => lines.push(l)), lines.join('\n')).toBe(0);
  });
});
