import { describe, it, expect } from 'vitest';
import { bearing16, lineOfSight, pathDir, pathStep, pathStepReference, dist2 } from '../src/sim/geometry';
import { Rng } from '../src/sim/rng';
import { designCost, designStats, validateParts, RULES } from '../src/config';

const grid = (rows: string[]) => (x: number, y: number) =>
  y >= 0 && y < rows.length && x >= 0 && x < rows[0].length && rows[y][x] !== '#';

describe('geometry', () => {
  it('bearing16 points north at 0 and runs clockwise', () => {
    expect(bearing16(0, -1)).toBe(0);
    expect(bearing16(1, 0)).toBe(4);
    expect(bearing16(0, 1)).toBe(8);
    expect(bearing16(-1, 0)).toBe(12);
    expect(bearing16(3, -3)).toBe(2);
  });
  it('line of sight is blocked by a wall between the two cells', () => {
    const open = grid(['.....', '..#..', '.....']);
    expect(lineOfSight(open, 0, 1, 4, 1)).toBe(false);
    expect(lineOfSight(open, 0, 0, 4, 0)).toBe(true);
    expect(lineOfSight(open, 0, 1, 1, 1)).toBe(true);
  });
  it('pathDir routes around a wall', () => {
    const rows = ['.....', '.###.', '.....'];
    // from (2,2) to (2,0): must go west or east first, never north into the wall
    const d = pathDir(grid(rows), 5, 3, 2, 2, 2, 0);
    expect([1, 3]).toContain(d);
  });
  // Cells visited walking from one cell to another by following pathDir.
  const walk = (rows: string[], from: [number, number], to: [number, number]): [number, number][] => {
    const cells: [number, number][] = [from]; let [x, y] = from;
    const step = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    for (let i = 0; i < 500; i++) {
      const d = pathDir(grid(rows), rows[0].length, rows.length, x, y, to[0], to[1]);
      if (d < 0) break;
      x += step[d][0]; y += step[d][1]; cells.push([x, y]);
    }
    return cells;
  };
  const OPEN = Array.from({ length: 12 }, () => '.'.repeat(12));
  it('pathDir covers the longer leg first, whichever way that is', () => {
    expect(pathDir(grid(OPEN), 12, 12, 0, 3, 10, 0)).toBe(1);  // east 10, north 3
    expect(pathDir(grid(OPEN), 12, 12, 3, 0, 0, 10)).toBe(2);  // south 10, west 3
    expect(pathDir(grid(OPEN), 12, 12, 10, 8, 0, 11)).toBe(3); // west 10, south 3
    expect(pathDir(grid(OPEN), 12, 12, 8, 10, 11, 0)).toBe(0); // north 10, east 3
  });
  it('pathDir crosses a diagonal in a staircase, not along two edges', () => {
    for (const [x, y] of walk(OPEN, [1, 1], [9, 9])) expect(Math.abs(x - y)).toBeLessThanOrEqual(1);
    for (const [x, y] of walk(OPEN, [10, 2], [2, 10])) expect(Math.abs(x + y - 12)).toBeLessThanOrEqual(1);
  });
  it('pathDir favours no compass direction: a route turned a quarter is the route between the turned ends', () => {
    // Walls that look the same after a quarter turn, so only the route can differ.
    const rows = OPEN.map((r) => r.split(''));
    const turn = ([x, y]: [number, number]): [number, number] => [11 - y, x];
    for (let p: [number, number] = [3, 4], i = 0; i < 4; i++, p = turn(p)) { rows[p[1]][p[0]] = '#'; }
    for (let p: [number, number] = [5, 2], i = 0; i < 4; i++, p = turn(p)) { rows[p[1]][p[0]] = '#'; }
    const walls = rows.map((r) => r.join(''));
    const trips: [[number, number], [number, number]][] = [[[0, 0], [11, 11]], [[1, 9], [10, 2]], [[0, 5], [11, 6]], [[2, 2], [9, 4]], [[5, 0], [5, 11]], [[3, 3], [3, 6]]];
    for (const [a, b] of trips) expect(walk(walls, turn(a), turn(b))).toEqual(walk(walls, a, b).map(turn));
  });
  it('pathDir returns -1 when the target is sealed off, and when already there', () => {
    const rows = ['.#...', '##...', '.....'];
    expect(pathDir(grid(rows), 5, 3, 4, 2, 0, 0)).toBe(-1);
    expect(pathDir(grid(rows), 5, 3, 4, 2, 4, 2)).toBe(-1);
  });
  it('pathDir treats an impassable target as reachable from its neighbours', () => {
    const rows = ['..#..'];
    expect(pathDir(grid(rows), 5, 1, 0, 0, 2, 0)).toBe(1);
  });
  it('pathStep gives pathDir\'s step and the length of the path', () => {
    const rows = ['.....', '.###.', '.....'];
    expect(pathStep(grid(rows), 5, 3, 2, 2, 2, 0)).toEqual({ dir: pathDir(grid(rows), 5, 3, 2, 2, 2, 0), dist: 6 });
    expect(pathStep(grid(rows), 5, 3, 2, 2, 2, 2)).toEqual({ dir: -1, dist: 0 });
  });
  it('dist2 is squared distance', () => { expect(dist2(0, 0, 3, 4)).toBe(25); });
});

describe('rng', () => {
  it('is deterministic for a seed and differs across seeds', () => {
    const a = new Rng(7), b = new Rng(7), c = new Rng(8);
    const xs = [a.next(), a.next(), a.next()];
    expect([b.next(), b.next(), b.next()]).toEqual(xs);
    expect(c.next()).not.toBe(xs[0]);
  });
});

describe('parts', () => {
  const p = { drive: 1, plant: 1, battery: 1, armour: 1, weapon: 0, cargo: 1, hitch: 0, antenna: 1, sensor: 1, cpu: 1 };
  it('costs more with better parts', () => {
    expect(designCost({ ...p, weapon: 2 })).toBeGreaterThan(designCost(p));
    expect(designCost({ ...p, plant: 2 })).toBeGreaterThan(designCost(p));
  });
  it('turns levels into stats', () => {
    const s = designStats({ ...p, cpu: 2, antenna: 2 });
    expect(s.steps).toBeGreaterThan(designStats(p).steps);
    expect(s.txRange).toBeGreaterThan(designStats(p).txRange);
    expect(s.hp).toBeGreaterThan(0);
  });
  it('rejects unknown or out-of-range levels with a message', () => {
    expect(validateParts(p)).toBeNull();
    expect(validateParts({ ...p, cpu: 9 })).toMatch(/cpu/);
    expect(validateParts({ ...p, plant: 0 })).toMatch(/plant/);
    expect(validateParts({ ...p, drive: 0 })).toBeNull();
    expect(validateParts({ drive: 1 } as any)).toMatch(/plant/);
  });
  it('keeps the spec-fixed radio numbers', () => {
    expect(RULES.channels).toBe(8);
    expect(RULES.touchBytes).toBe(256);
    expect(RULES.mixThresholdPct).toBe(50);
  });
});

describe('pathStep search', () => {
  it('gives exactly the answer of a whole-map breadth-first search or Dijkstra, four ways and eight', () => {
    let seed = 7;
    const r = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    let compared = 0;
    for (let t = 0; t < 400; t++) {
      const w = 3 + Math.floor(r() * 30), h = 3 + Math.floor(r() * 30), dens = r() * 0.45;
      const wall = Array.from({ length: w * h }, () => r() < dens);
      // Corners mostly agree with the walls, and sometimes not (pathDir's corners are its knowledge of the land).
      const cut = Array.from({ length: w * h }, (_v, i) => (wall[i] ? r() < 0.9 : r() < 0.05));
      const open = (x: number, y: number) => !wall[y * w + x];
      const corner = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && !cut[y * w + x];
      for (let q = 0; q < 10; q++) {
        const sx = Math.floor(r() * w), sy = Math.floor(r() * h), tx = Math.floor(r() * w), ty = Math.floor(r() * h);
        for (const diag of [undefined, { corner }]) {
          expect(pathStep(open, w, h, sx, sy, tx, ty, diag)).toEqual(pathStepReference(open, w, h, sx, sy, tx, ty, diag));
          compared++;
        }
      }
    }
    expect(compared).toBe(8000);
  });
});
