// The sample maps' forests: nothing needs cutting to play, but cutting pays. Every base and deposit can be reached
// without felling a tree, and belts of forest across passes make some ways between bases, and to deposits the bases
// share, longer than they are once the trees are down. A base's own deposits are never behind trees.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadMap } from '../src/sim/map';
import type { GameMap, MapFile } from '../src/sim/types';

type P = { x: number; y: number };
const STEPS: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/** Steps from `from` to every cell, over open ground (and, if `felled`, over forest); a deposit or a site can be a goal but not a stepping stone. */
function steps(m: GameMap, from: P, felled: boolean): (to: P) => number | undefined {
  const W = m.width, H = m.height;
  const taken = new Set([...m.deposits, ...m.sites].map((d) => d.y * W + d.x));
  const dist = new Map<number, number>([[from.y * W + from.x, 0]]), todo = [from.y * W + from.x];
  for (let i = 0; i < todo.length; i++) {
    const c = todo[i], x = c % W, y = (c - x) / W;
    for (const [dx, dy] of STEPS) {
      const nx = x + dx, ny = y + dy, n = ny * W + nx;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H || dist.has(n) || m.walls[n] || m.water[n] || (m.forest[n] && !felled)) continue;
      dist.set(n, dist.get(c)! + 1);
      if (!taken.has(n)) todo.push(n);
    }
  }
  return (to) => dist.get(to.y * W + to.x);
}

describe.each(['faultline', 'ridge-four', 'highlands'])('the forests of %s', (name) => {
  const file: MapFile = JSON.parse(readFileSync(join(__dirname, '..', 'maps', `${name}.json`), 'utf8'));
  const m = loadMap(file, file.sites.length);
  const standing = m.sites.map((s) => steps(m, s, false)), felled = m.sites.map((s) => steps(m, s, true));

  it('has forest, and every base and every deposit can be reached from every base without felling a tree', () => {
    expect(m.forest.some((hp) => hp > 0)).toBe(true);
    for (const [i, from] of standing.entries()) {
      for (const s of m.sites) expect(from(s), `base ${i} to site ${s.x},${s.y}`).toBeDefined();
      for (const d of m.deposits) expect(from(d), `base ${i} to ${d.kind} at ${d.x},${d.y}`).toBeDefined();
    }
  });

  it('felling trees opens a shorter way between bases, and to deposits they share', () => {
    let between = 0, toDeposits = 0;
    for (let i = 0; i < m.sites.length; i++) {
      for (let j = i + 1; j < m.sites.length; j++) between = Math.max(between, standing[i](m.sites[j])! - felled[i](m.sites[j])!);
      for (const d of m.deposits) if (standing[i](d)! - felled[i](d)! >= 6) toDeposits++;
    }
    expect(between).toBeGreaterThanOrEqual(10);
    expect(toDeposits).toBeGreaterThanOrEqual(m.sites.length * 2);
  });

  it('a base\'s nearest deposits are as near as they would be with no trees at all', () => {
    for (let i = 0; i < m.sites.length; i++) {
      const nearest = [...m.deposits].sort((a, b) => felled[i](a)! - felled[i](b)!).slice(0, 3);
      for (const d of nearest) expect(standing[i](d), `base ${i} to ${d.kind} at ${d.x},${d.y}`).toBe(felled[i](d));
    }
  });
});
