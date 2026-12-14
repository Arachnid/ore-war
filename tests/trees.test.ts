import { RULES } from '../src/config';
import { describe, expect, it } from 'vitest';
import { Match } from '../src/sim/sim';
import { loadMap } from '../src/sim/map';
import type { Command, MapFile } from '../src/sim/types';
import { ReplayWriter, packLines } from '../src/replay/writer';
import { MatchRecorder } from '../src/replay/record';
import { parseReplay } from '../src/replay/reader';
import { ReplayModel } from '../viewer/src/model';
import { firstContacts } from '../viewer/src/timeline';
import { FALL_TICKS, SHAKE_TICKS, fall, shake, stumpBlocks, treeBlocks } from '../viewer/src/trees';
import { FINE } from '../viewer/src/terrain';
import { BASIC, open, wasmOf } from './helpers';

const extent = (b: Map<string, number>) => {
  const p = [...b.keys()].map((k) => k.split(',').map(Number));
  return { x: [Math.min(...p.map((q) => q[0])), Math.max(...p.map((q) => q[0])) + 1], y: [Math.min(...p.map((q) => q[1])), Math.max(...p.map((q) => q[1])) + 1], z: [Math.min(...p.map((q) => q[2])), Math.max(...p.map((q) => q[2])) + 1] };
};

describe('tree models', () => {
  for (const biome of ['meadow', 'mesa', 'frost'] as const) {
    it(`stands on the ground within its own cell and no taller than two cells (${biome})`, () => {
      for (let i = 0; i < 40; i++) {
        const e = extent(treeBlocks(biome, i * 7, i * 3 + 1));
        expect(e.y[0]).toBe(0);
        expect(e.y[1]).toBeLessThanOrEqual(2 * FINE);
        for (const r of [e.x, e.z]) { expect(r[0]).toBeGreaterThanOrEqual(-FINE / 2 - 2); expect(r[1]).toBeLessThanOrEqual(FINE / 2 + 2); }
      }
    });
    it(`leaves a stump that lies low and stays in its cell (${biome})`, () => {
      for (let i = 0; i < 20; i++) {
        const e = extent(stumpBlocks(biome, i, i + 5));
        expect(e.y[1]).toBeLessThanOrEqual(2);
        for (const r of [e.x, e.z]) { expect(r[0]).toBeGreaterThanOrEqual(-FINE / 2); expect(r[1]).toBeLessThanOrEqual(FINE / 2); }
      }
    });
  }
  it('is the same tree for the same cell, and varies between cells', () => {
    expect([...treeBlocks('meadow', 4, 9)]).toEqual([...treeBlocks('meadow', 4, 9)]);
    const shapes = new Set(Array.from({ length: 12 }, (_v, i) => treeBlocks('meadow', i, 2).size));
    expect(shapes.size).toBeGreaterThan(3);
  });
});

describe('tree motion', () => {
  it('shakes after a hit and is still again after SHAKE_TICKS', () => {
    expect(shake(-0.5)).toBe(0);
    expect(Math.abs(shake(0.1))).toBeGreaterThan(0);
    expect(shake(SHAKE_TICKS)).toBe(0);
  });
  it('falls over to flat, sinks, and is gone after FALL_TICKS', () => {
    expect(fall(-1)).toEqual({ tilt: 0, sink: 0, gone: false });
    const mid = fall(FALL_TICKS / 2), end = fall(FALL_TICKS);
    expect(mid.tilt).toBeGreaterThan(0); expect(mid.tilt).toBeLessThan(Math.PI / 2); expect(mid.gone).toBe(false);
    expect(end.tilt).toBeCloseTo(Math.PI / 2); expect(end.gone).toBe(true); expect(end.sink).toBeGreaterThan(0);
  });
});

describe('trees in the replay model', () => {
  const LUMBER = `export function tick(): void { fireAt(posX() + 1, posY()); fireAt(posX(), posY() - 1); move(random() & 3); }`;
  const rows = open(24, 16).map((r, y) => (y >= 2 && y <= 13 ? r.slice(0, 6) + '^^^^' + r.slice(10, 14) + '^^^^' + r.slice(18) : r));
  const MAP: MapFile = { name: 'woods', width: 24, height: 16, rows, deposits: [], sites: [{ x: 2, y: 3 }, { x: 21, y: 12 }] };

  it('gives each forest cell its hit points, last hit and fall at every frame, as the match had them', async () => {
    const m = new Match({ map: loadMap(MAP, 2), seed: 7, factions: [{ name: 'a', site: 0 }, { name: 'b', site: 1 }], rules: { spawn: 'middle', base: { ...RULES.base, startCrystal: 200 } } });
    const w = new ReplayWriter(), r = new MatchRecorder(w, m);
    r.header(MAP, 7, [{ name: 'a', site: 0, model: 'scripted' }, { name: 'b', site: 1, model: 'scripted' }]);
    const wasm = await wasmOf(LUMBER);
    for (const f of [0, 1]) r.design(m.registerDesign({ faction: f, name: 'lumber', kind: 'bot', parts: { ...BASIC, weapon: 2, battery: 3, plant: 3 }, source: LUMBER, wasm }));
    const cmds: Command[] = [0, 1].flatMap((f) => [1, 2, 3, 4].map((): Command => ({ t: 'build', faction: f, designId: f })));
    r.commands(cmds); m.apply(cmds);
    const after: Uint8Array[] = [];
    for (let i = 0; i < 300; i++) { r.tick(m.tick()); after.push(m.map.forest.slice()); }
    r.end();
    const model = new ReplayModel(parseReplay(packLines(w.lines())));
    expect(model.treeCells.length).toBe(rows.join('').split('^').length - 1);
    let fell = 0, hits = 0;
    for (const cell of model.treeCells) {
      let lastHp = 30, felled: number | null = null;
      for (let f = 0; f < model.length; f++) {
        const t = model.tree(cell, f);
        expect(t.hp).toBe(after[f][cell]);
        if (after[f][cell] !== lastHp) { expect(t.hit).toBe(f); hits++; }
        if (after[f][cell] === 0 && felled === null) felled = f;
        expect(t.felled).toBe(felled);
        lastHp = after[f][cell];
      }
      if (felled !== null) fell++;
    }
    expect(hits).toBeGreaterThan(0);
    expect(fell).toBeGreaterThan(0);
    expect(model.tree(0, 10)).toEqual({ hp: 0, hit: null, felled: null }); // not a forest cell
    expect(() => firstContacts(model)).not.toThrow();
  });
});
