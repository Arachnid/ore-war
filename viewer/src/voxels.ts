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
 * Ambient occlusion: the share of the sky's light that reaches a corner with 0, 1, 2 or 3 of the three blocks round
 * it filled. A corner in a crease (the foot of a wall, a step, a gap between two blocks) is darker than one in the
 * open, which is most of what makes blocks read as solid. It is worked out once, when a mesh is made, and kept in the
 * corners' colours: a frame costs what it did before, and no light, pass or texture is added.
 */
export const AO = [1, 0.8, 0.62, 0.46] as const;
/** The other half of the same shading: a corner of a top that stands out over a drop (nothing beside it at its own
 *  level, on one side or both) sees more sky than the middle of a flat, and is a little lighter. With the creases
 *  darker and the edges lighter, each step of a cliff reads from far out. For the ground only (terrain.ts). */
export const RIDGE = [1, 1.07, 1.13] as const;
/** How hidden a corner is, 0 to 3, from the blocks on its two sides and the one diagonally across: with both sides
 *  filled the corner is shut in whether or not the diagonal is. */
export const occluded = (side1: boolean, side2: boolean, corner: boolean): number => (side1 && side2 ? 3 : +side1 + +side2 + +corner);
/** The two triangles of a four-cornered face whose corners are hidden by `ao`, as offsets from its first corner. The
 *  face is cut along the diagonal that joins its two lighter corners: cut the other way, one dark corner would shade
 *  the whole face. */
export const split = (ao: readonly number[]): number[] => (ao[0] + ao[2] > ao[1] + ao[3] ? [1, 2, 3, 1, 3, 0] : [0, 1, 2, 0, 2, 3]);

/** The corners of a column's top, in the order its face is drawn: each as how far east and how far south it lies. */
export const TOP: readonly (readonly [number, number])[] = [[0, 0], [0, 1], [1, 1], [1, 0]];

/** How a field of columns hides a corner of one of its faces: `solid(x, y, z)` says whether the block from y to y + 1
 *  of column (x, z) is filled. `topAo` is for a top at height `h`; `sideAo` for a side looking out at column (ox, oz),
 *  at its layer `y`, for the corner towards (tx, tz) along the wall and `up` (1) or down (-1). */
export function heightAo(solid: (x: number, y: number, z: number) => boolean) {
  return {
    top: (x: number, z: number, h: number, dx: number, dz: number): number => {
      const sx = dx ? 1 : -1, sz = dz ? 1 : -1;
      return occluded(solid(x + sx, h, z), solid(x, h, z + sz), solid(x + sx, h, z + sz));
    },
    /** How far a top's corner stands out, 0 to 2: the sides of it (east or west, north or south) that drop away,
     *  with no block at the top's own level. A corner in a crease does not stand out. */
    ridge: (x: number, z: number, h: number, dx: number, dz: number): number => {
      const sx = dx ? 1 : -1, sz = dz ? 1 : -1;
      return +!solid(x + sx, h - 1, z) + +!solid(x, h - 1, z + sz);
    },
    side: (ox: number, oz: number, tx: number, tz: number, y: number, up: number): number =>
      occluded(solid(ox + tx, y, oz + tz), solid(ox, y + up, oz), solid(ox + tx, y + up, oz + tz)),
  };
}

/**
 * The seen faces of a field of columns, `w` across (x) and `d` deep (z), each one unit square. A column's top is
 * always drawn; a side only down to its neighbour's top, or to `floor` where there is no neighbour. Nothing is
 * drawn from below. `at` gives null (or a column no taller than the floor) for an empty place. Corners in creases
 * are darkened (AO); only the columns themselves hide a corner, never the floor they stand on.
 */
export function columns(w: number, d: number, at: (x: number, z: number) => Column | null, floor = 0): MeshData {
  const position: number[] = [], normal: number[] = [], colour: number[] = [], column: number[] = [], index: number[] = [];
  const get = (x: number, z: number) => (x >= 0 && z >= 0 && x < w && z < d ? at(x, z) : null);
  // Every column is asked for several times over (its own faces, its neighbours' corners): looked up once.
  const tops = new Float32Array(w * d);
  for (let z = 0; z < d; z++) for (let x = 0; x < w; x++) tops[z * w + x] = Math.max(floor, get(x, z)?.h ?? floor);
  const top = (x: number, z: number) => (x >= 0 && z >= 0 && x < w && z < d ? tops[z * w + x] : floor);
  const ao = heightAo((x, y, z) => y >= floor && y + 0.5 < top(x, z));
  const quad = (p: number[][], n: number[], c: number, col: number, hidden: number[]) => {
    const base = position.length / 3, rgb = linear(c);
    p.forEach((v, i) => { const k = AO[hidden[i]]; position.push(v[0], v[1], v[2]); normal.push(n[0], n[1], n[2]); colour.push(rgb[0] * k, rgb[1] * k, rgb[2] * k); column.push(col); });
    for (const i of split(hidden)) index.push(base + i);
  };
  for (let z = 0; z < d; z++) for (let x = 0; x < w; x++) {
    const c = get(x, z);
    if (!c || c.h <= floor || c.skip) continue;
    const h = c.h, col = z * w + x, side = c.side ?? c.colour;
    // No lighter edges here (RIDGE): these are the units, and a team's colour in the open is the team's colour exactly.
    quad([[x, h, z], [x, h, z + 1], [x + 1, h, z + 1], [x + 1, h, z]], [0, 1, 0], c.colour, col, TOP.map(([dx, dz]) => ao.top(x, z, h, dx, dz)));
    // A side runs from its neighbour's top `n` to this column's: its lower corners are in the layer just above the
    // neighbour, its upper ones in this column's top layer.
    const low = (n: number) => Math.floor(n), high = Math.ceil(h) - 1;
    let n = top(x, z - 1); // the face looking north
    if (n < h) quad([[x + 1, n, z], [x, n, z], [x, h, z], [x + 1, h, z]], [0, 0, -1], side, col, [ao.side(x, z - 1, 1, 0, low(n), -1), ao.side(x, z - 1, -1, 0, low(n), -1), ao.side(x, z - 1, -1, 0, high, 1), ao.side(x, z - 1, 1, 0, high, 1)]);
    n = top(x, z + 1);
    if (n < h) quad([[x, n, z + 1], [x + 1, n, z + 1], [x + 1, h, z + 1], [x, h, z + 1]], [0, 0, 1], side, col, [ao.side(x, z + 1, -1, 0, low(n), -1), ao.side(x, z + 1, 1, 0, low(n), -1), ao.side(x, z + 1, 1, 0, high, 1), ao.side(x, z + 1, -1, 0, high, 1)]);
    n = top(x - 1, z);
    if (n < h) quad([[x, n, z], [x, n, z + 1], [x, h, z + 1], [x, h, z]], [-1, 0, 0], side, col, [ao.side(x - 1, z, 0, -1, low(n), -1), ao.side(x - 1, z, 0, 1, low(n), -1), ao.side(x - 1, z, 0, 1, high, 1), ao.side(x - 1, z, 0, -1, high, 1)]);
    n = top(x + 1, z);
    if (n < h) quad([[x + 1, n, z + 1], [x + 1, n, z], [x + 1, h, z], [x + 1, h, z + 1]], [1, 0, 0], side, col, [ao.side(x + 1, z, 0, 1, low(n), -1), ao.side(x + 1, z, 0, -1, low(n), -1), ao.side(x + 1, z, 0, -1, high, 1), ao.side(x + 1, z, 0, 1, high, 1)]);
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

/** Free blocks, overhangs allowed, keyed "x,y,z" with their colour (0xRRGGBB): the faces that have no block beside
 *  them, their corners darkened where other blocks close them in (AO). */
export function voxelMesh(blocks: ReadonlyMap<string, number>): MeshData {
  const position: number[] = [], normal: number[] = [], colour: number[] = [], index: number[] = [];
  // Each block is asked after many times (a neighbour's faces, their corners): from a grid of the box round them all,
  // with a margin of one, which is far quicker than a key of text for every question.
  const list: number[] = [];
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (const [k, c] of blocks) {
    const a = k.indexOf(','), b = k.indexOf(',', a + 1), x = +k.slice(0, a), y = +k.slice(a + 1, b), z = +k.slice(b + 1);
    list.push(x, y, z, c);
    if (x < x0) x0 = x; if (y < y0) y0 = y; if (z < z0) z0 = z; if (x > x1) x1 = x; if (y > y1) y1 = y; if (z > z1) z1 = z;
  }
  const gx = x1 - x0 + 3, gy = y1 - y0 + 3, gz = z1 - z0 + 3, grid = new Uint8Array(list.length ? gx * gy * gz : 0);
  const at = (x: number, y: number, z: number) => ((x - x0 + 1) * gy + (y - y0 + 1)) * gz + (z - z0 + 1);
  for (let i = 0; i < list.length; i += 4) grid[at(list[i], list[i + 1], list[i + 2])] = 1;
  const has = (x: number, y: number, z: number) => grid[at(x, y, z)] === 1;
  const hidden = [0, 0, 0, 0];
  for (let b = 0; b < list.length; b += 4) {
    const x = list[b], y = list[b + 1], z = list[b + 2], rgb = linear(list[b + 3]);
    for (const [n, p] of FACES) {
      const ox = x + n[0], oy = y + n[1], oz = z + n[2]; // the place the face looks out on
      if (has(ox, oy, oz)) continue;
      const base = position.length / 3;
      p.forEach((v, i) => {
        // A corner's two sides lie along the face, each towards the corner; the way the face looks has neither.
        const t = [n[0] ? 0 : v[0] ? 1 : -1, n[1] ? 0 : v[1] ? 1 : -1, n[2] ? 0 : v[2] ? 1 : -1];
        const [a, b] = n[0] ? [[0, t[1], 0], [0, 0, t[2]]] : n[1] ? [[t[0], 0, 0], [0, 0, t[2]]] : [[t[0], 0, 0], [0, t[1], 0]];
        hidden[i] = occluded(has(ox + a[0], oy + a[1], oz + a[2]), has(ox + b[0], oy + b[1], oz + b[2]), has(ox + t[0], oy + t[1], oz + t[2]));
        const k = AO[hidden[i]];
        position.push(x + v[0], y + v[1], z + v[2]); normal.push(n[0], n[1], n[2]); colour.push(rgb[0] * k, rgb[1] * k, rgb[2] * k);
      });
      for (const i of split(hidden)) index.push(base + i);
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
