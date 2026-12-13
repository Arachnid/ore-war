import { describe, expect, it } from 'vitest';
import { loadMap } from '../src/sim/map';
import type { MapFile } from '../src/sim/types';
import { biomeOf, PALETTES } from '../viewer/src/biomes';
import { CLIFF_MAX, FINE, GROUND_TOP, TSUB, groundMesh, sceneryMesh } from '../viewer/src/terrain';
import { voxelMesh } from '../viewer/src/voxels';

const rows8 = (edit: (r: string[]) => void = () => {}) => { const r = Array.from({ length: 8 }, () => '........'); edit(r); return r; };
const file = (o: Partial<MapFile> = {}): MapFile => ({ name: 't', width: 8, height: 8, rows: rows8(), deposits: [], sites: [{ x: 0, y: 0 }], ...o });
const set = (r: string[], x: number, y: number, c: string) => { r[y] = r[y].slice(0, x) + c + r[y].slice(x + 1); };
/** The highest and lowest top (y of an upward face) over each cell, in ground blocks. */
function tops(m: { position: Float32Array; normal: Float32Array; cellOf: Uint32Array }) {
  const hi = new Map<number, number>(), lo = new Map<number, number>();
  for (let i = 0; i < m.cellOf.length; i++) {
    if (m.normal[i * 3 + 1] !== 1) continue;
    const y = m.position[i * 3 + 1], c = m.cellOf[i];
    hi.set(c, Math.max(hi.get(c) ?? -Infinity, y)); lo.set(c, Math.min(lo.get(c) ?? Infinity, y));
  }
  return { hi, lo };
}

describe('biome in the map file', () => {
  it('accepts each biome, and none', () => {
    for (const biome of ['meadow', 'mesa', 'frost'] as const) expect(() => loadMap(file({ biome }), 1)).not.toThrow();
    expect(() => loadMap(file(), 1)).not.toThrow();
  });
  it('refuses a biome it does not know, naming it', () => {
    expect(() => loadMap(file({ biome: 'jungle' as never }), 1)).toThrow(/jungle/);
  });
  it('draws a map with no biome, or one the viewer does not know, as meadow', () => {
    expect(biomeOf({})).toBe(PALETTES.meadow);
    expect(biomeOf({ biome: 'jungle' as never })).toBe(PALETTES.meadow);
    expect(biomeOf({ biome: 'frost' })).toBe(PALETTES.frost);
  });
});

describe('groundMesh', () => {
  const map = file({ rows: rows8((r) => { for (let y = 2; y < 6; y++) for (let x = 2; x < 6; x++) set(r, x, y, '#'); set(r, 7, 7, '~'); }) });
  for (const biome of ['meadow', 'mesa', 'frost'] as const) {
    it(`raises rock above the ground and no higher than a cliff may stand, and sinks water below it (${biome})`, () => {
      const g = groundMesh(map, PALETTES[biome]), { hi, lo } = tops(g);
      // open ground is on the flat picture, a pixel a ground block, not in the mesh; rock and water are see-through there
      expect(hi.get(0)).toBeUndefined();
      expect(g.textureSize).toEqual([8 * TSUB, 8 * TSUB]);
      const alpha = (cx: number, cy: number) => g.texture[((cy * TSUB + 1) * 8 * TSUB + cx * TSUB + 1) * 4 + 3];
      expect(alpha(0, 0)).toBe(255);
      expect(alpha(3, 3)).toBe(0);
      expect(alpha(7, 7)).toBe(0);
      for (let y = 2; y < 6; y++) for (let x = 2; x < 6; x++) {
        expect(lo.get(y * 8 + x)!).toBeGreaterThan(GROUND_TOP);
        expect(hi.get(y * 8 + x)!).toBeLessThanOrEqual(GROUND_TOP + CLIFF_MAX);
      }
      expect(hi.get(7 * 8 + 7)!).toBeLessThan(GROUND_TOP);
    });
  }
  it('gives every corner the map cell it stands over', () => {
    const m = groundMesh(map, PALETTES.meadow);
    for (let q = 0; q < m.cellOf.length; q += 4) {
      let cx = 0, cz = 0;
      for (let k = 0; k < 4; k++) { cx += m.position[(q + k) * 3] / 4; cz += m.position[(q + k) * 3 + 2] / 4; }
      // a side face sits on the line between two cells: it belongs to the column it is the side of, on one side of that line
      const cell = m.cellOf[q], x = cell % 8, y = Math.floor(cell / 8);
      expect(cx / TSUB).toBeGreaterThanOrEqual(x); expect(cx / TSUB).toBeLessThanOrEqual(x + 1);
      expect(cz / TSUB).toBeGreaterThanOrEqual(y); expect(cz / TSUB).toBeLessThanOrEqual(y + 1);
    }
  });
  it('is the same every time', () => {
    expect(groundMesh(map, PALETTES.mesa).colour).toEqual(groundMesh(map, PALETTES.mesa).colour);
  });
});

describe('sceneryMesh', () => {
  const rows = Array.from({ length: 24 }, () => '.'.repeat(24));
  for (let y = 10; y < 14; y++) rows[y] = '....##~~' + '.'.repeat(16);
  const map: MapFile = { name: 's', width: 24, height: 24, rows, sites: [{ x: 1, y: 1 }], deposits: [{ x: 20, y: 20, kind: 'ore', amount: 10 }] };
  it('puts something on open ground, and nothing on rock, water, a site, a deposit or a cell it is told to leave', () => {
    const m = sceneryMesh(map, PALETTES.meadow, (x, y) => x === 15 && y === 15);
    const cells = new Set(m.cellOf);
    expect(cells.size).toBeGreaterThan(50);
    for (const c of cells) {
      const x = c % 24, y = Math.floor(c / 24);
      expect(rows[y][x]).toBe('.');
      expect([1 * 24 + 1, 20 * 24 + 20, 15 * 24 + 15]).not.toContain(c);
    }
  });
  it('keeps each thing inside its own cell, on the ground, and low', () => {
    const m = sceneryMesh(map, PALETTES.frost);
    for (let i = 0; i < m.cellOf.length; i++) {
      const x = m.position[i * 3], y = m.position[i * 3 + 1], z = m.position[i * 3 + 2], c = m.cellOf[i];
      expect(Math.floor(x / FINE - 1e-9) === c % 24 || Math.floor(x / FINE) === c % 24).toBe(true);
      expect(Math.floor(z / FINE - 1e-9) === Math.floor(c / 24) || Math.floor(z / FINE) === Math.floor(c / 24)).toBe(true);
      expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(4);
    }
  });
  it('is the same every time', () => {
    expect(sceneryMesh(map, PALETTES.mesa).position).toEqual(sceneryMesh(map, PALETTES.mesa).position);
  });
});

describe('voxelMesh', () => {
  it('hides the faces where two blocks touch', () => {
    const m = voxelMesh(new Map([['0,0,0', 0xff0000], ['1,0,0', 0x00ff00]]));
    expect(m.index.length / 6).toBe(10);
  });
  it('draws a block standing on another from the sides and top only where open', () => {
    expect(voxelMesh(new Map([['0,0,0', 1], ['0,1,0', 2]])).index.length / 6).toBe(10);
    expect(voxelMesh(new Map([['0,0,0', 1]])).index.length / 6).toBe(6);
  });
});

describe('biome readability', () => {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const lum = (h: number) => 0.2126 * lin(((h >> 16) & 255) / 255) + 0.7152 * lin(((h >> 8) & 255) / 255) + 0.0722 * lin((h & 255) / 255);
  const contrast = (a: number, b: number) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
  for (const p of Object.values(PALETTES)) {
    it(`tints ore and crystal to stand out from ${p.name} ground`, () => {
      for (const g of p.ground) {
        expect(contrast(p.ore, g)).toBeGreaterThanOrEqual(2);
        expect(contrast(p.crystal, g)).toBeGreaterThanOrEqual(2);
      }
    });
  }
});
