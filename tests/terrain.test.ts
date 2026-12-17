import { describe, expect, it } from 'vitest';
import { loadMap } from '../src/sim/map';
import type { MapFile } from '../src/sim/types';
import { biomeOf, PALETTES } from '../viewer/src/biomes';
import { CLIFF_MAX, CLIFF_SHADE, FINE, GROUND_TOP, TSUB, groundMesh, sceneryMesh, splitWater } from '../viewer/src/terrain';
import { AO, RIDGE, voxelMesh } from '../viewer/src/voxels';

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

describe('shade and light on the ground (worked out once, when its mesh is made)', () => {
  const rocky = file({ rows: rows8((r) => { for (let y = 2; y < 6; y++) for (let x = 2; x < 6; x++) set(r, x, y, '#'); }) });
  const wet = file({ rows: rows8((r) => { for (let y = 2; y < 6; y++) for (let x = 2; x < 6; x++) set(r, x, y, '~'); }) });
  const W = 8 * TSUB;
  /** Each face: the way it looks, its middle, and the light each corner keeps as a share of its brightest corner's. */
  function faces(m: { position: Float32Array; normal: Float32Array; colour: Float32Array }) {
    const out: { n: number[]; mid: number[]; ys: number[]; share: number[] }[] = [];
    for (let f = 0; f < m.position.length / 12; f++) {
      const i = f * 12, corner = (k: number) => [0, 1, 2].map((a) => m.position[i + k * 3 + a]);
      const sum = (k: number) => m.colour[i + k * 3] + m.colour[i + k * 3 + 1] + m.colour[i + k * 3 + 2];
      const light = [0, 1, 2, 3].map(sum), most = Math.max(...light);
      out.push({ n: [m.normal[i], m.normal[i + 1], m.normal[i + 2]], mid: [0, 1, 2].map((a) => (corner(0)[a] + corner(1)[a] + corner(2)[a] + corner(3)[a]) / 4), ys: [0, 1, 2, 3].map((k) => corner(k)[1]), share: light.map((v) => +(v / most).toFixed(2)) });
    }
    return out;
  }

  it('shades open ground at the foot of a cliff, less with each block away, and nowhere else', () => {
    const open = groundMesh(file(), PALETTES.meadow), shaded = groundMesh(rocky, PALETTES.meadow);
    const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4), toSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
    // Along the row of ground blocks through the cliff's middle, walking west from its foot.
    const z = 4 * TSUB;
    for (const [away, k] of [[1, CLIFF_SHADE[1]], [2, CLIFF_SHADE[2]], [3, CLIFF_SHADE[3]], [4, 1], [7, 1]] as const) {
      const at = (z * W + (2 * TSUB - away)) * 4;
      for (let c = 0; c < 3; c++) expect(shaded.texture[at + c], `${away} blocks away`).toBe(k === 1 ? open.texture[at + c] : Math.round(toSrgb(toLinear(open.texture[at + c] / 255) * k) * 255));
      expect(shaded.texture[at + 3]).toBe(255);
    }
    expect(CLIFF_SHADE[1]).toBeLessThan(CLIFF_SHADE[2]);
    expect(CLIFF_SHADE[2]).toBeLessThan(CLIFF_SHADE[3]);
    // Water casts no such shade: the ground beside it is as it was (but for its shore).
    const far = (1 * W + 1) * 4;
    expect([...groundMesh(wet, PALETTES.meadow).texture.slice(far, far + 4)]).toEqual([...open.texture.slice(far, far + 4)]);
  });

  it('darkens the water under its bank and leaves the middle of it alone', () => {
    const tops = faces(groundMesh(wet, PALETTES.meadow)).filter((f) => f.n[1] === 1 && f.mid[1] < GROUND_TOP);
    expect(tops.length).toBe(16 * TSUB * TSUB);
    // A block of water at the west bank: its two west corners are under the bank, which runs on past them both ways.
    const bank = tops.find((f) => f.mid[0] === 2 * TSUB + 0.5 && f.mid[2] === 4 * TSUB + 0.5)!;
    expect(bank.share.filter((s) => s === AO[2])).toHaveLength(2);
    expect(bank.share.filter((s) => s === 1)).toHaveLength(2);
    // In the corner of the pond: the corner in the angle of two banks is the darkest there is.
    const corner = tops.find((f) => f.mid[0] === 2 * TSUB + 0.5 && f.mid[2] === 2 * TSUB + 0.5)!;
    expect(Math.min(...corner.share)).toBe(AO[3]);
    const middle = tops.find((f) => f.mid[0] === 4 * TSUB + 0.5 && f.mid[2] === 4 * TSUB + 0.5)!;
    expect(middle.share).toEqual([1, 1, 1, 1]);
    // Water has no edge that catches the light: nothing on it is lighter than its own colour.
    for (const f of tops) for (const s of f.share) expect([1, AO[1], AO[2], AO[3]]).toContain(s);
  });

  it('darkens a cliff at its foot and lightens the edges of its tops, by the same few steps everywhere', () => {
    const all = faces(groundMesh(rocky, PALETTES.meadow));
    expect(RIDGE[0]).toBe(1);
    expect(RIDGE[2]).toBeGreaterThan(RIDGE[1]);
    // The west wall's lowest layer, where it stands on the ground: its two lower corners are in the crease.
    const foot = all.filter((f) => f.n[0] === -1 && f.mid[0] === 2 * TSUB && Math.min(...f.ys) === GROUND_TOP);
    expect(foot.length).toBe(4 * TSUB);
    for (const f of foot) f.ys.forEach((y, k) => { if (y === GROUND_TOP) expect(f.share[k]).toBeLessThan(1); });
    // Tops along the cliff's edge are lighter towards the drop than away from it; some top in the middle is even.
    const tops = all.filter((f) => f.n[1] === 1 && f.mid[1] > GROUND_TOP);
    expect(tops.some((f) => f.mid[0] === 2 * TSUB + 0.5 && Math.max(...f.share) / Math.min(...f.share) > 1.05)).toBe(true);
    expect(tops.some((f) => f.share.every((s) => s === 1))).toBe(true);
    // It is the same mesh every time, with as many corners as before the shading.
    expect(groundMesh(rocky, PALETTES.meadow).colour).toEqual(groundMesh(rocky, PALETTES.meadow).colour);
  });
});

describe('the water\'s tops apart from the ground', () => {
  const wet = file({ rows: rows8((r) => { for (let y = 2; y < 6; y++) for (let x = 2; x < 6; x++) set(r, x, y, '~'); }) });
  it('takes out exactly the tops below the open ground, and the two together are the ground as it was', () => {
    const ground = groundMesh(wet, PALETTES.meadow), [dry, water] = splitWater(ground);
    const faces = (m: { index: Uint32Array }) => m.index.length / 6;
    expect(faces(dry) + faces(water)).toBe(faces(ground));
    expect(faces(water)).toBe(16 * TSUB * TSUB);
    for (let v = 0; v < water.position.length / 3; v++) {
      expect(water.normal[v * 3 + 1]).toBe(1);
      expect(water.position[v * 3 + 1]).toBeLessThan(GROUND_TOP);
    }
    // Every triangle of each part is one of the ground's, corner for corner: none is stretched across the map.
    const triangles = (m: { position: Float32Array; index: Uint32Array }) => {
      const out: string[] = [];
      for (let t = 0; t < m.index.length; t += 3) out.push([0, 1, 2].map((k) => [...m.position.slice(m.index[t + k] * 3, m.index[t + k] * 3 + 3)].join(',')).join('|'));
      return out;
    };
    expect([...triangles(dry), ...triangles(water)].sort()).toEqual(triangles(ground).sort());
    // Each corner keeps its colour and its cell, for the fog.
    const key = (m: { position: Float32Array; colour: Float32Array; cellOf: Uint32Array }, v: number) => `${[...m.position.slice(v * 3, v * 3 + 3)]}:${[...m.colour.slice(v * 3, v * 3 + 3)]}:${m.cellOf[v]}`;
    const all = new Set(Array.from({ length: ground.position.length / 3 }, (_, v) => key(ground, v)));
    for (const part of [dry, water]) for (let v = 0; v < part.position.length / 3; v++) expect(all.has(key(part, v))).toBe(true);
  });
  it('leaves a map with no water with nothing to take out', () => {
    const [dry, water] = splitWater(groundMesh(file(), PALETTES.meadow));
    expect(water.index.length).toBe(0);
    expect(dry.index.length).toBe(groundMesh(file(), PALETTES.meadow).index.length);
  });
});
