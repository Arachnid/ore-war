import { describe, expect, it } from 'vitest';
import { defaultLook } from '../src/look/defaults';
import { buildModel } from '../src/look/model';
import { DEFAULT_LIVERY } from '../src/look/types';
import { Ink } from '../viewer/src/ink';
import { AO, columns, gridMesh, linear, occluded, split, turretSeat, voxelMesh } from '../viewer/src/voxels';

const GUN = { drive: 1, plant: 1, battery: 1, armour: 0, weapon: 1, cargo: 0, hitch: 0, antenna: 1, sensor: 1, cpu: 1 };
const quads = (m: { index: Uint32Array }) => m.index.length / 6;
/** The faces of a mesh by the way they look: 'up', 'north', 'south', 'west', 'east'. */
function faces(m: { normal: Float32Array }): Record<string, number> {
  const out: Record<string, number> = { up: 0, north: 0, south: 0, west: 0, east: 0 };
  for (let i = 0; i < m.normal.length; i += 12) {
    const [x, y, z] = [m.normal[i], m.normal[i + 1], m.normal[i + 2]];
    out[y ? 'up' : z < 0 ? 'north' : z > 0 ? 'south' : x < 0 ? 'west' : 'east']++;
  }
  return out;
}

describe('columns', () => {
  it('draws a lone column as a top and four sides, and nothing from below', () => {
    const m = columns(1, 1, () => ({ h: 2, colour: 0xff0000 }));
    expect(faces(m)).toEqual({ up: 1, north: 1, south: 1, west: 1, east: 1 });
    expect(m.position.length).toBe(5 * 4 * 3);
    expect(Math.min(...m.position.filter((_v, i) => i % 3 === 1))).toBe(0);
    expect(Math.max(...m.position.filter((_v, i) => i % 3 === 1))).toBe(2);
  });

  it('leaves out the faces between columns of one height, and draws a step only down to the lower top', () => {
    expect(faces(columns(2, 1, () => ({ h: 1, colour: 0 })))).toEqual({ up: 2, north: 2, south: 2, west: 1, east: 1 });
    const step = columns(2, 1, (x) => ({ h: x ? 3 : 1, colour: 0 }));
    expect(faces(step).west).toBe(2); // the map's edge, and the step
    const westOfTall = [...step.position].filter((_v, i) => i % 3 === 1 && step.column[Math.floor(i / 3)] === 1 && step.normal[Math.floor(i / 3) * 3] === -1);
    expect([Math.min(...westOfTall), Math.max(...westOfTall)]).toEqual([1, 3]);
  });

  it('skips empty places and columns no taller than the floor, and stands the rest on the floor', () => {
    const m = columns(3, 1, (x) => (x === 0 ? null : x === 1 ? { h: -1, colour: 0 } : { h: 1, colour: 0 }), -1);
    expect(quads(m)).toBe(5);
    expect(Math.min(...m.position.filter((_v, i) => i % 3 === 1))).toBe(-1);
    expect(new Set(m.column)).toEqual(new Set([2]));
  });

  it('winds every face to look the way its normal says', () => {
    const m = columns(2, 2, (x, z) => ({ h: 1 + x + z, colour: 0 }));
    for (let i = 0; i < m.index.length; i += 3) {
      const [a, b, c] = [m.index[i], m.index[i + 1], m.index[i + 2]].map((k) => [m.position[k * 3], m.position[k * 3 + 1], m.position[k * 3 + 2]]);
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], k = m.index[i] * 3;
      expect(n[0] * m.normal[k] + n[1] * m.normal[k + 1] + n[2] * m.normal[k + 2]).toBeGreaterThan(0);
    }
  });

  it('colours tops and sides, in linear light', () => {
    expect(linear(0xffffff)).toEqual([1, 1, 1]);
    expect(linear(0x000000)).toEqual([0, 0, 0]);
    expect(linear(0x808080)[0]).toBeCloseTo(0.2158, 3);
    const m = columns(1, 1, () => ({ h: 1, colour: 0xff0000, side: 0x0000ff }));
    expect([...m.colour.slice(0, 3)]).toEqual([1, 0, 0]);
    expect([...m.colour.slice(12, 15)]).toEqual([0, 0, 1]);
  });
});

describe('a look as blocks', () => {
  const look = defaultLook(GUN);

  it('has a top for every filled cell of the mirrored model, as tall as the look says', () => {
    const model = buildModel(look), mesh = gridMesh(look, DEFAULT_LIVERY, 0xe5484d);
    let filled = 0;
    for (let y = 0; y < model.d; y++) for (let x = 0; x < model.w; x++) if ((model.cell(x, y)?.height ?? 0) > 0) filled++;
    expect(faces(mesh).up).toBe(filled);
    expect([mesh.w, mesh.d, mesh.h]).toEqual([model.w, model.d, model.h]);
    expect(Math.max(...mesh.position.filter((_v, i) => i % 3 === 1))).toBe(model.h);
  });

  it('paints team cells in the team colour', () => {
    const team = linear(0xe5484d), mesh = gridMesh(look, DEFAULT_LIVERY, 0xe5484d);
    let found = 0;
    for (let i = 0; i < mesh.colour.length; i += 3) if (Math.abs(mesh.colour[i] - team[0]) < 1e-6 && Math.abs(mesh.colour[i + 1] - team[1]) < 1e-6 && Math.abs(mesh.colour[i + 2] - team[2]) < 1e-6) found++;
    expect(found).toBeGreaterThanOrEqual(4 * 4);
  });

  it('can draw just one role, with the faces the other blocks hide still left out', () => {
    const look = { colour: ['.GPP'], height: ['0322'] } as never;
    const all = gridMesh(look, DEFAULT_LIVERY, 0), glow = gridMesh(look, DEFAULT_LIVERY, 0);
    const only = gridMesh(look, DEFAULT_LIVERY, 0, 'G');
    expect(faces(all).up).toBe(6);
    expect(faces(only).up).toBe(2); // the two glowing cells, mirrored
    // their outer sides go to the ground; their inner sides only down to the top of the hull beside them
    expect(faces(only).east + faces(only).west).toBe(4);
    const lows = [...only.position].filter((_v, i) => i % 3 === 1 && only.normal[Math.floor(i / 3) * 3] !== 0);
    expect(lows.filter((y) => y === 0)).toHaveLength(4);
    expect(lows.filter((y) => y === 2)).toHaveLength(4);
    expect(glow.w).toBe(only.w);
    expect(faces(gridMesh(look, DEFAULT_LIVERY, 0, 'W')).up).toBe(0);
  });

  it('seats a turret on the hull at its mount row, turning about its pivot', () => {
    const seat = turretSeat(look)!, hull = buildModel(look);
    expect(seat.x).toBe(hull.w / 2);
    expect(seat.z).toBe(look.turret!.mount_row + 0.5);
    expect(seat.y).toBe(hull.cell(hull.w / 2, look.turret!.mount_row)?.height ?? 0);
    expect(seat.pivotZ).toBe(look.turret!.pivot_row + 0.5);
    expect(turretSeat(defaultLook({ ...GUN, weapon: 0 }))).toBeNull();
  });
});

describe('ink', () => {
  it('draws lines, boxes and rings as flat triangles at its height, and starts again when cleared', () => {
    const ink = new Ink(0.25, false, 1);
    ink.line(0, 0, 4, 0, 2, 0xffffff).rect(1, 1, 2, 2, 0xff0000, 0.5);
    expect(ink.triangles).toBe(4);
    ink.flush();
    const pos = ink.mesh.geometry.attributes.position.array, col = ink.mesh.geometry.attributes.color.array;
    expect([...pos.slice(0, 9)]).toEqual([0, 0.25, 1, 4, 0.25, 1, 4, 0.25, -1]); // the line is 2 wide, about y = 0
    expect([...col.slice(6 * 4, 6 * 4 + 4)]).toEqual([1, 0, 0, 0.5]);
    expect(ink.mesh.geometry.drawRange.count).toBe(12);
    ink.frame(0, 0, 1, 1, 0.1, 0);
    expect(ink.triangles).toBe(12);
    expect(ink.clear().triangles).toBe(0);
    ink.ring(0, 0, 2, 0.5, 0, 1, 0, Math.PI / 2);
    const arc = ink.triangles;
    expect(ink.clear().ring(0, 0, 2, 0.5, 0).triangles).toBeGreaterThan(arc * 3);
    expect(ink.clear().disc(0, 0, 1, 0).triangles).toBeGreaterThan(5);
  });

  it('says whether what it hands over differs from last time, so that a frame that looks the same need not be drawn', () => {
    const ink = new Ink(0, false, 1);
    expect(ink.flush()).toBe(false); // nothing, as before
    expect(ink.rect(0, 0, 1, 1, 0xff0000).flush()).toBe(true);
    expect(ink.clear().rect(0, 0, 1, 1, 0xff0000).flush()).toBe(false);
    expect(ink.clear().rect(0, 0, 1, 1, 0x00ff00).flush()).toBe(true); // another colour
    expect(ink.clear().rect(0, 0.5, 1, 1, 0x00ff00).flush()).toBe(true); // moved
    expect(ink.clear().flush()).toBe(true); // gone
  });

  it('makes room for as much as is drawn', () => {
    const ink = new Ink(0, true, 1);
    for (let i = 0; i < 2000; i++) ink.rect(i, 0, 1, 1, 0x00ff00);
    ink.flush();
    expect(ink.triangles).toBe(4000);
    const pos = ink.mesh.geometry.attributes.position.array;
    expect(pos.length).toBeGreaterThanOrEqual(4000 * 9);
    expect([pos[1999 * 18], pos[1999 * 18 + 2]]).toEqual([1999, 0]);
  });
});

describe('shade in the creases (ambient occlusion)', () => {
  /** The light each corner of a face keeps, for a face of one colour: its red, which is 1 in the open. */
  const light = (m: { colour: Float32Array }, face: number) => [0, 1, 2, 3].map((k) => +m.colour[(face * 4 + k) * 3].toFixed(2));
  const faceOf = (m: { normal: Float32Array; position: Float32Array }, n: number[], where: (x: number, y: number, z: number) => boolean) => {
    for (let f = 0; f < m.position.length / 12; f++) {
      const i = f * 12, mid = [0, 1, 2].map((a) => (m.position[i + a] + m.position[i + 3 + a] + m.position[i + 6 + a] + m.position[i + 9 + a]) / 4);
      if (n.every((v, a) => m.normal[i + a] === v) && where(mid[0], mid[1], mid[2])) return f;
    }
    throw new Error('no such face');
  };

  it('says how hidden a corner is from the three blocks round it', () => {
    expect(occluded(false, false, false)).toBe(0);
    expect(occluded(true, false, false)).toBe(1);
    expect(occluded(false, false, true)).toBe(1);
    expect(occluded(true, false, true)).toBe(2);
    expect(occluded(true, true, false)).toBe(3); // shut in by its two sides, whatever is diagonally across
    expect(AO).toEqual([...AO].sort((a, b) => b - a));
    expect(AO[0]).toBe(1);
  });

  it('leaves a column in the open as it was, and darkens a low top where a taller column stands beside it', () => {
    const lone = columns(1, 1, () => ({ h: 2, colour: 0xff0000 }));
    for (let f = 0; f < 5; f++) expect(light(lone, f)).toEqual([1, 1, 1, 1]);
    // A step: the low column's top is darker along the side where the high one rises, and nowhere else.
    const step = columns(2, 1, (x) => ({ h: x ? 3 : 1, colour: 0xff0000 }));
    const low = faceOf(step, [0, 1, 0], (x) => x < 1);
    expect(light(step, low)).toEqual([1, 1, AO[1], AO[1]]); // corners in the order west, west, east, east
    expect(light(step, faceOf(step, [0, 1, 0], (x) => x > 1))).toEqual([1, 1, 1, 1]);
    // The wall between them is darker at its foot, where it meets the low top, than at its head.
    const wall = faceOf(step, [-1, 0, 0], (x) => x === 1);
    expect(light(step, wall)).toEqual([AO[1], AO[1], 1, 1]);
  });

  it('darkens an inside corner most, and cuts a face so that one dark corner does not shade all of it', () => {
    // An L of tall columns round a low one: the low top's corner in the angle has both its sides filled.
    const m = columns(2, 2, (x, z) => ({ h: x === 0 && z === 0 ? 1 : 3, colour: 0xff0000 }));
    const low = faceOf(m, [0, 1, 0], (x, _y, z) => x < 1 && z < 1);
    expect(light(m, low)).toEqual([1, AO[1], AO[3], AO[1]]);
    expect(split([0, 1, 3, 1])).toEqual([1, 2, 3, 1, 3, 0]); // cut between its two like corners
    expect(split([0, 0, 0, 0])).toEqual([0, 1, 2, 0, 2, 3]);
    expect(split([3, 0, 0, 0])).toEqual([1, 2, 3, 1, 3, 0]);
    expect(split([0, 3, 0, 0])).toEqual([0, 1, 2, 0, 2, 3]);
  });

  it('never counts the floor a model stands on: only its own blocks hide a corner', () => {
    const m = columns(3, 1, (x) => (x === 1 ? null : { h: 2, colour: 0xff0000 }), 0);
    for (let f = 0; f < m.position.length / 12; f++) expect(light(m, f)).toEqual([1, 1, 1, 1]);
  });

  it('darkens the corners of free blocks that other blocks close in, overhangs included', () => {
    const lone = voxelMesh(new Map([['0,0,0', 0xff0000]]));
    for (let f = 0; f < 6; f++) expect(light(lone, f)).toEqual([1, 1, 1, 1]);
    // A block with another standing on its far edge's neighbour: the top of the first is darker towards it.
    const two = voxelMesh(new Map([['0,0,0', 0xff0000], ['1,1,0', 0xff0000]]));
    const top = faceOf(two, [0, 1, 0], (x, y) => x < 1 && y === 1);
    expect(light(two, top).filter((v) => v === AO[1])).toHaveLength(2);
    expect(light(two, top).filter((v) => v === 1)).toHaveLength(2);
    // Under an overhang: the side of the lower block is darker at its head.
    const side = faceOf(two, [1, 0, 0], (x, y) => x === 1 && y < 1);
    expect(Math.min(...light(two, side))).toBe(AO[1]);
    // The same blocks give the same mesh, and as many corners as before the shading: it adds none.
    expect(voxelMesh(new Map([['0,0,0', 0xff0000], ['1,1,0', 0xff0000]])).colour).toEqual(two.colour);
    expect(two.position.length / 3).toBe((6 + 6) * 4);
  });
});
