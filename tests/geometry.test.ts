import { describe, it, expect } from 'vitest';
import { bearing16, lineOfSight, pathDir, dist2 } from '../src/sim/geometry';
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
  it('pathDir returns -1 when the target is sealed off, and when already there', () => {
    const rows = ['.#...', '##...', '.....'];
    expect(pathDir(grid(rows), 5, 3, 4, 2, 0, 0)).toBe(-1);
    expect(pathDir(grid(rows), 5, 3, 4, 2, 4, 2)).toBe(-1);
  });
  it('pathDir treats an impassable target as reachable from its neighbours', () => {
    const rows = ['..#..'];
    expect(pathDir(grid(rows), 5, 1, 0, 0, 2, 0)).toBe(1);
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
  const p = { drive: 1, tank: 1, solar: 0, armour: 1, weapon: 0, cargo: 1, hitch: 0, antenna: 1, sensor: 1, cpu: 1 };
  it('costs more with better parts', () => {
    expect(designCost({ ...p, weapon: 2 })).toBeGreaterThan(designCost(p));
    expect(designCost({ ...p, solar: 1 })).toBeGreaterThan(designCost(p));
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
    expect(validateParts({ ...p, drive: 0 })).toMatch(/drive/);
    expect(validateParts({ drive: 1 } as any)).toMatch(/tank/);
  });
  it('keeps the spec-fixed radio numbers', () => {
    expect(RULES.channels).toBe(8);
    expect(RULES.touchBytes).toBe(256);
    expect(RULES.mixThresholdPct).toBe(50);
  });
});
