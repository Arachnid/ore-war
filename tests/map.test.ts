import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { loadMap, spreadSites } from '../src/sim/map';
import type { MapFile } from '../src/sim/types';

const file = (): MapFile => JSON.parse(readFileSync('maps/ridge-four.json', 'utf8'));

describe('loadMap', () => {
  it('accepts the shipped four-site map', () => {
    const m = loadMap(file(), 4);
    expect(m.width).toBe(48);
    expect(m.sites.length).toBeGreaterThanOrEqual(4);
    expect(m.deposits.some((d) => d.kind === 'ore')).toBe(true);
    expect(m.deposits.some((d) => d.kind === 'crystal')).toBe(true);
  });
  it.each(['ridge-four', 'highlands'])('the shipped map %s gives every starting site the same surroundings', (name) => {
    // A quarter turn about the centre takes site i to site i + 1 and leaves terrain and deposits where they were.
    const f: MapFile = JSON.parse(readFileSync(`maps/${name}.json`, 'utf8')), n = f.width;
    loadMap(f, 4);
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
  it('highlands has mountains and water, and every site and deposit can be reached on foot', () => {
    const f: MapFile = JSON.parse(readFileSync('maps/highlands.json', 'utf8'));
    const m = loadMap(f, 4), W = m.width, H = m.height;
    expect(m.walls.some((c) => c === 1) && m.water.some((c) => c === 1)).toBe(true);
    const shut = new Set(m.deposits.map((d) => d.y * W + d.x));
    const seen = new Set([m.sites[0].y * W + m.sites[0].x]), todo = [...seen];
    while (todo.length) {
      const c = todo.pop()!, x = c % W, y = (c - x) / W;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy, n = ny * W + nx;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H || seen.has(n) || m.walls[n] || m.water[n] || shut.has(n)) continue;
        seen.add(n); todo.push(n);
      }
    }
    for (const s of m.sites) expect(seen.has(s.y * W + s.x)).toBe(true);
    for (const d of m.deposits) expect([[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => seen.has((d.y + dy) * W + d.x + dx))).toBe(true);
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
  it('reads water as well as mountain, and refuses a site or a deposit in the water', () => {
    const rows = Array.from({ length: 8 }, () => '........'); rows[3] = '..~~#...';
    const f = (): MapFile => ({ name: 'wet', width: 8, height: 8, rows: [...rows], deposits: [{ x: 6, y: 6, kind: 'ore', amount: 10 }], sites: [{ x: 0, y: 0 }, { x: 7, y: 7 }] });
    const m = loadMap(f(), 2);
    expect([m.water[3 * 8 + 2], m.water[3 * 8 + 4], m.walls[3 * 8 + 4], m.walls[3 * 8 + 2]]).toEqual([1, 0, 1, 0]);
    const a = f(); a.sites[0] = { x: 2, y: 3 };
    expect(() => loadMap(a, 2)).toThrow(/site 0.*water/);
    const b = f(); b.deposits[0].x = 3; b.deposits[0].y = 3;
    expect(() => loadMap(b, 2)).toThrow(/deposit 0.*water/);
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

describe('spreadSites', () => {
  const sites = [{ x: 5, y: 5 }, { x: 40, y: 5 }, { x: 40, y: 40 }, { x: 5, y: 40 }];
  it('uses every site when there are as many factions', () => {
    expect(spreadSites({ sites }, 4)).toEqual([0, 1, 2, 3]);
    expect(spreadSites({ sites: sites.slice(0, 2) }, 2)).toEqual([0, 1]);
  });
  it('puts two factions on a four-site map in opposite corners, not side by side', () => {
    expect(spreadSites({ sites }, 2)).toEqual([0, 2]);
    expect(spreadSites({ sites: [sites[0], sites[1], sites[3], sites[2]] }, 2)).toEqual([0, 3]);
  });
  it('spreads three factions over four sites', () => {
    expect(spreadSites({ sites: [...sites, { x: 22, y: 22 }] }, 3)).toHaveLength(3);
  });
});
