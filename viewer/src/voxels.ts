// Block models as triangles: a grid of columns, each a colour and a height, turned into the faces that can be seen.
// No engine in here, so that it can be tested without a browser: scene.ts hands the arrays to three.js.
import { buildModel, roleColour } from '../../src/look/model';
import type { Grid, Livery, Role } from '../../src/look/types';

/** Triangles for one mesh. `colour` is linear RGB, three numbers a corner; `column` is the column each corner belongs to. */
export interface MeshData { position: Float32Array; normal: Float32Array; colour: Float32Array; column: Uint32Array; index: Uint32Array }
/** A column: its top at `h`, coloured `colour` (0xRRGGBB) on top and `side` (the same when left out) down its sides. */
export interface Column { h: number; colour: number; side?: number; /** It is there, hiding its neighbours' faces, but is not drawn. */ skip?: boolean }

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
/** 0xRRGGBB as linear RGB, each 0 to 1: what a vertex colour has to be. */
export function linear(colour: number): [number, number, number] {
  return [toLinear(((colour >> 16) & 255) / 255), toLinear(((colour >> 8) & 255) / 255), toLinear((colour & 255) / 255)];
}

/**
 * The seen faces of a field of columns, `w` across (x) and `d` deep (z), each one unit square. A column's top is
 * always drawn; a side only down to its neighbour's top, or to `floor` where there is no neighbour. Nothing is
 * drawn from below. `at` gives null (or a column no taller than the floor) for an empty place.
 */
export function columns(w: number, d: number, at: (x: number, z: number) => Column | null, floor = 0): MeshData {
  const position: number[] = [], normal: number[] = [], colour: number[] = [], column: number[] = [], index: number[] = [];
  const get = (x: number, z: number) => (x >= 0 && z >= 0 && x < w && z < d ? at(x, z) : null);
  const top = (x: number, z: number) => Math.max(floor, get(x, z)?.h ?? floor);
  const quad = (p: number[][], n: number[], c: number, col: number) => {
    const base = position.length / 3, rgb = linear(c);
    for (const v of p) { position.push(v[0], v[1], v[2]); normal.push(n[0], n[1], n[2]); colour.push(rgb[0], rgb[1], rgb[2]); column.push(col); }
    index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  for (let z = 0; z < d; z++) for (let x = 0; x < w; x++) {
    const c = get(x, z);
    if (!c || c.h <= floor || c.skip) continue;
    const h = c.h, col = z * w + x, side = c.side ?? c.colour;
    quad([[x, h, z], [x, h, z + 1], [x + 1, h, z + 1], [x + 1, h, z]], [0, 1, 0], c.colour, col);
    let n = top(x, z - 1); // the face looking north
    if (n < h) quad([[x + 1, n, z], [x, n, z], [x, h, z], [x + 1, h, z]], [0, 0, -1], side, col);
    n = top(x, z + 1);
    if (n < h) quad([[x, n, z + 1], [x + 1, n, z + 1], [x + 1, h, z + 1], [x, h, z + 1]], [0, 0, 1], side, col);
    n = top(x - 1, z);
    if (n < h) quad([[x, n, z], [x, n, z + 1], [x, h, z + 1], [x, h, z]], [-1, 0, 0], side, col);
    n = top(x + 1, z);
    if (n < h) quad([[x + 1, n, z + 1], [x + 1, n, z], [x + 1, h, z], [x + 1, h, z + 1]], [1, 0, 0], side, col);
  }
  return { position: new Float32Array(position), normal: new Float32Array(normal), colour: new Float32Array(colour), column: new Uint32Array(column), index: new Uint32Array(index) };
}

/** One part of a look (a hull, a base or a turret) as blocks one unit across: x across, z from the front (row 0) back. */
/** `only`: draw just the cells of this role (the rest are still there to hide the faces they cover). */
export function gridMesh(grid: Grid, livery: Livery, team: number, only?: Role): MeshData & { w: number; d: number; h: number } {
  const m = buildModel(grid);
  const mesh = columns(m.w, m.d, (x, z) => {
    const c = m.cell(x, z);
    return c && c.height > 0 ? { h: c.height, colour: roleColour(c.role, livery, team), skip: only !== undefined && c.role !== only } : null;
  });
  return { ...mesh, w: m.w, d: m.d, h: m.h };
}

/** Where a look's turret sits on its hull, in blocks from the hull's front left corner on the ground; and the point in the turret it turns about. */
export function turretSeat(look: Grid & { turret?: Grid & { pivot_row: number; mount_row: number } }): { x: number; y: number; z: number; pivotX: number; pivotZ: number } | null {
  if (!look.turret) return null;
  const hull = buildModel(look), t = buildModel(look.turret), row = look.turret.mount_row;
  const under = hull.cell(hull.w / 2, row) ?? hull.cell(hull.w / 2 - 1, row);
  return { x: hull.w / 2, y: under ? under.height : 0, z: row + 0.5, pivotX: t.w / 2, pivotZ: look.turret.pivot_row + 0.5 };
}

/** Free blocks, overhangs allowed, keyed "x,y,z" with their colour (0xRRGGBB): the faces that have no block beside them. */
export function voxelMesh(blocks: ReadonlyMap<string, number>): MeshData {
  const position: number[] = [], normal: number[] = [], colour: number[] = [], index: number[] = [];
  for (const [k, c] of blocks) {
    const [x, y, z] = k.split(',').map(Number), rgb = linear(c);
    for (const [n, p] of FACES) {
      if (blocks.has(`${x + n[0]},${y + n[1]},${z + n[2]}`)) continue;
      const base = position.length / 3;
      for (const v of p) { position.push(x + v[0], y + v[1], z + v[2]); normal.push(n[0], n[1], n[2]); colour.push(rgb[0], rgb[1], rgb[2]); }
      index.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  return { position: new Float32Array(position), normal: new Float32Array(normal), colour: new Float32Array(colour), column: new Uint32Array(position.length / 3), index: new Uint32Array(index) };
}
/** A unit cube's six faces: the way each looks and its corners, wound to face outwards. */
const FACES: [number[], number[][]][] = [
  [[0, 1, 0], [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]]],
  [[0, -1, 0], [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]]],
  [[0, 0, -1], [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]]],
  [[0, 0, 1], [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]],
  [[-1, 0, 0], [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]]],
  [[1, 0, 0], [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]]],
];
