import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { loadMap } from '../src/sim/map';
import type { MapFile } from '../src/sim/types';

const file = (): MapFile => JSON.parse(readFileSync('maps/ridge-four.json', 'utf8'));

describe('loadMap', () => {
  it('accepts the shipped four-site map', () => {
    const m = loadMap(file(), 4);
    expect(m.width).toBe(48);
    expect(m.sites.length).toBeGreaterThanOrEqual(4);
    expect(m.deposits.some((d) => d.kind === 'ore')).toBe(true);
    expect(m.deposits.some((d) => d.kind === 'fuel')).toBe(true);
  });
  it('the shipped map gives every starting site the same surroundings', () => {
    // A quarter turn about the centre takes site i to site i + 1 and leaves walls and deposits where they were.
    const f = file(), n = f.width;
    expect(f.height).toBe(n);
    const turn = (p: { x: number; y: number }) => ({ x: n - 1 - p.y, y: p.x });
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const t = turn({ x, y });
      if (f.rows[t.y][t.x] !== f.rows[y][x]) throw new Error(`terrain at ${x},${y} differs from its quarter turn ${t.x},${t.y}`);
    }
    f.sites.forEach((s, i) => expect(turn(s)).toEqual(f.sites[(i + 1) % f.sites.length]));
    const key = (d: { x: number; y: number; kind: string; amount: number }) => `${d.kind} ${d.amount} at ${d.x},${d.y}`;
    const all = new Set(f.deposits.map(key));
    for (const d of f.deposits) expect(all).toContain(key({ ...d, ...turn(d) }));
  });
  it('a map file with no deposits list is a map with no deposits', () => {
    const f = file() as Partial<MapFile>; delete f.deposits;
    expect(loadMap(f as MapFile, 4).deposits).toEqual([]);
  });
  it('a map file that is not a map is refused with a reason', () => {
    expect(() => loadMap({} as MapFile, 2)).toThrow(/map/i);
    expect(() => loadMap(null as unknown as MapFile, 2)).toThrow(/map/i);
    expect(() => loadMap({ name: 'x', width: 8, height: 8, rows: Array(8).fill('........'), deposits: [] } as unknown as MapFile, 2)).toThrow(/sites/);
  });
  it('rejects a map with fewer starting sites than factions', () => {
    const f = file(); f.sites = f.sites.slice(0, 2);
    expect(() => loadMap(f, 4)).toThrow(/2 starting sites.*4 factions/);
  });
  it('rejects a starting site on a wall', () => {
    const f = file(); const s = f.sites[0];
    const row = f.rows[s.y]; f.rows[s.y] = row.slice(0, s.x) + '#' + row.slice(s.x + 1);
    expect(() => loadMap(f, 4)).toThrow(/site 0.*wall/);
  });
  it('rejects a deposit outside the map', () => {
    const f = file(); f.deposits[0].x = 99;
    expect(() => loadMap(f, 4)).toThrow(/deposit 0.*outside/);
  });
  it('rejects rows of the wrong length', () => {
    const f = file(); f.rows[3] = f.rows[3] + '.';
    expect(() => loadMap(f, 4)).toThrow(/row 3/);
  });
});
