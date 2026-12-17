// The map's ground as blocks, in its biome's look: open ground, cliffs, water and the small scenery on open ground.
// No engine in here, so that it can be tested without a browser: scene.ts hands the arrays to three.js.
import type { MapFile } from '../../src/sim/types';
import type { BiomePalette } from './biomes';
import { AO, RIDGE, TOP, heightAo, linear, split, voxelMesh, type MeshData } from './voxels';

/** Ground blocks to a cell, each way. */
export const TSUB = 4;
/** Scenery blocks to a cell, each way: the size of the blocks units are made of. */
export const FINE = 16;
/** Where the top of open ground is, in ground blocks. Water lies below it, rock rises above it. */
export const GROUND_TOP = 2;
/** The highest a cliff stands above the open ground, in ground blocks (1.75 cells). */
export const CLIFF_MAX = 7;

/** Mesh data, and the map cell (y * width + x) each corner belongs to, so that fog can darken it by cell. */
export type CellMesh = MeshData & { cellOf: Uint32Array };
type MapLike = Pick<MapFile, 'width' | 'height' | 'rows' | 'sites' | 'deposits'>;

export function hash(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
export function shade(colour: number, by: number): number {
  const ch = (s: number) => Math.max(0, Math.min(255, ((colour >> s) & 255) + by));
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}
function mix(a: number, b: number, t: number): number {
  const ch = (s: number) => Math.round(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}
/** Smooth value noise, 0 to 1. */
function noise(x: number, y: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), s = (t: number) => t * t * (3 - 2 * t), u = s(x - xi), v = s(y - yi);
  const a = hash(xi + seed, yi), b = hash(xi + 1 + seed, yi), c = hash(xi + seed, yi + 1), d = hash(xi + 1 + seed, yi + 1);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}
const fbm = (x: number, y: number, seed: number) => noise(x, y, seed) * 0.6 + noise(x * 2.1, y * 2.1, seed + 17) * 0.3 + noise(x * 4.3, y * 4.3, seed + 31) * 0.1;

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

/** A column of ground: its top at `h`, coloured `top`, its sides coloured by layer (`side(y)` for the layer from y to y + 1). */
interface Column { h: number; top: number; side: (y: number) => number; /** Its top is drawn elsewhere (open ground, on the ground texture). */ flat?: boolean }

/** The seen faces of a field of columns, with sides that change colour by layer. Nothing is drawn from below; the
 *  map's edge goes down to 0. Corners in creases are darkened (AO, voxels.ts): the foot of a cliff, each step up it,
 *  the water under a bank. */
function layered(w: number, d: number, cols: Column[], cellOf: (x: number, z: number) => number): CellMesh {
  const position: number[] = [], normal: number[] = [], colour: number[] = [], column: number[] = [], cell: number[] = [], index: number[] = [];
  const tops = Float32Array.from(cols, (c) => c.h);
  const top = (x: number, z: number) => (x >= 0 && z >= 0 && x < w && z < d ? tops[z * w + x] : 0);
  const ao = heightAo((x, y, z) => y >= 0 && y + 0.5 < top(x, z));
  const quad = (p: number[][], n: number[], c: number, col: number, at: number, hidden: number[], out?: number[]) => {
    const base = position.length / 3, rgb = linear(c);
    p.forEach((v, i) => { const k = hidden[i] ? AO[hidden[i]] : RIDGE[out?.[i] ?? 0]; position.push(v[0], v[1], v[2]); normal.push(n[0], n[1], n[2]); colour.push(rgb[0] * k, rgb[1] * k, rgb[2] * k); column.push(col); cell.push(at); });
    for (const i of split(hidden)) index.push(base + i);
  };
  for (let z = 0; z < d; z++) for (let x = 0; x < w; x++) {
    const c = cols[z * w + x], h = c.h, col = z * w + x, at = cellOf(x, z);
    // Rock's tops catch the light at their edges; water lies in its bed and has none to catch.
    if (!c.flat) quad([[x, h, z], [x, h, z + 1], [x + 1, h, z + 1], [x + 1, h, z]], [0, 1, 0], c.top, col, at, TOP.map(([dx, dz]) => ao.top(x, z, h, dx, dz)), h > GROUND_TOP ? TOP.map(([dx, dz]) => ao.ridge(x, z, h, dx, dz)) : undefined);
    // Each side as [the column it looks out on, corners (y 0 = bottom of the layer, 1 = its top), the way it looks].
    const sides: [number, number, number[][], number[]][] = [
      [x, z - 1, [[x + 1, 0, z], [x, 0, z], [x, 1, z], [x + 1, 1, z]], [0, 0, -1]],
      [x, z + 1, [[x, 0, z + 1], [x + 1, 0, z + 1], [x + 1, 1, z + 1], [x, 1, z + 1]], [0, 0, 1]],
      [x - 1, z, [[x, 0, z], [x, 0, z + 1], [x, 1, z + 1], [x, 1, z]], [-1, 0, 0]],
      [x + 1, z, [[x + 1, 0, z + 1], [x + 1, 0, z], [x + 1, 1, z], [x + 1, 1, z + 1]], [1, 0, 0]],
    ];
    for (const [ox, oz, p, look] of sides) {
      const n = top(ox, oz);
      for (let y = Math.floor(n); y < h; y++) {
        const lo = Math.max(y, n), hi = Math.min(y + 1, h);
        if (hi <= lo) continue;
        // A corner's side along the wall is the way it lies from the middle of the face: east or west, north or south.
        const hidden = p.map((v) => ao.side(ox, oz, look[0] ? 0 : v[0] > x ? 1 : -1, look[2] ? 0 : v[2] > z ? 1 : -1, y, v[1] ? 1 : -1));
        quad(p.map((v) => [v[0], v[1] ? hi : lo, v[2]]), look, c.side(y), col, at, hidden);
      }
    }
  }
  return { position: new Float32Array(position), normal: new Float32Array(normal), colour: new Float32Array(colour), column: new Uint32Array(column), index: new Uint32Array(index), cellOf: new Uint32Array(cell) };
}

/** How much of the sky's light reaches open ground 1, 2 and 3 ground blocks from the foot of a cliff: the same
 *  shading as a crease's (AO), spread a little, since a cliff several blocks tall shuts out more sky than one block
 *  does. It goes into the ground's picture, which is drawn as it always was. */
export const CLIFF_SHADE = [1, 0.7, 0.85, 0.94] as const;

/** For every block of a w by d field, how many steps (N/E/S/W) it is from the nearest block where `outside` holds; 0 there. */
function distances(w: number, d: number, outside: (x: number, z: number) => boolean): Int32Array {
  const dist = new Int32Array(w * d).fill(1 << 30), queue: number[] = [];
  for (let z = 0; z < d; z++) for (let x = 0; x < w; x++) if (outside(x, z)) { dist[z * w + x] = 0; queue.push(z * w + x); }
  for (let i = 0; i < queue.length; i++) {
    const p = queue[i], x = p % w, z = (p - x) / w;
    for (const [nx, nz] of [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]]) {
      if (nx < 0 || nz < 0 || nx >= w || nz >= d || dist[nz * w + nx] <= dist[p] + 1) continue;
      dist[nz * w + nx] = dist[p] + 1;
      queue.push(nz * w + nx);
    }
  }
  return dist;
}

/**
 * The ground of a map in ground blocks (TSUB to a cell; scale by 1 / TSUB for cells), with open ground's top at
 * GROUND_TOP. The tops of open ground (and shore) are not in the mesh but in `texture`, RGBA, a pixel a ground block,
 * row by row from the north-west corner (alpha 0 where the block is rock or water), for one flat square at GROUND_TOP.
 * Rock rises higher the further it is from its edge, in layers; its edge is broken here and there, and a
 * cap of the biome's grass or snow covers part of its top. Water lies below the ground, shallow at its edge, with an
 * uneven shore around it.
 */
/** The tone of open ground at a sub-cell (`TSUB` to a cell): slow patches of the biome's three tones and its dry one.
 *  The minimap (ui.ts) draws the ground in the same patches. */
export function groundTone(p: BiomePalette, sx: number, sz: number): number {
  const n = fbm(sx / 22, sz / 22, 11), c = n < 0.4 ? p.ground[2] : n > 0.6 ? p.ground[1] : p.ground[0];
  return fbm(sx / 30, sz / 30, 41) > 0.68 ? mix(c, p.dry, 0.6) : c;
}

export function groundMesh(map: MapLike, p: BiomePalette): CellMesh & { texture: Uint8Array; textureSize: [number, number] } {
  const W = map.width * TSUB, D = map.height * TSUB, G = GROUND_TOP;
  const kind = (sx: number, sz: number) => map.rows[Math.floor(sz / TSUB)][Math.floor(sx / TSUB)];
  const intoRock = distances(W, D, (x, z) => kind(x, z) !== '#'), intoWater = distances(W, D, (x, z) => kind(x, z) !== '~'), toWater = distances(W, D, (x, z) => kind(x, z) === '~');
  const toRock = distances(W, D, (x, z) => kind(x, z) === '#');
  const strata = (y: number, sx: number, sz: number) => shade(p.strata[(y + (noise(sx / 9, sz / 9, 5) > 0.7 ? 1 : 0)) % p.strata.length], Math.round((hash(sx * 3 + y, sz) - 0.5) * 10));
  const cols: Column[] = new Array(W * D);
  for (let sz = 0; sz < D; sz++) for (let sx = 0; sx < W; sx++) {
    const k = kind(sx, sz), x = Math.floor(sx / TSUB), y = Math.floor(sz / TSUB), jitter = Math.round((hash(sx, sz) - 0.5) * 10);
    if (k === '#') {
      const d = intoRock[sz * W + sx];
      let h = G + 3 + Math.round(noise(sx / 14, sz / 14, 3) * 3) + Math.min(d - 1, 4);
      if (d === 1 && hash(sx, sz + 7) > 0.55) h -= 1 + Math.round(hash(sx + 1, sz) * 1.4); // a broken edge
      h = Math.max(G + 2, Math.min(G + CLIFF_MAX, h));
      const capped = noise(sx / 6, sz / 6, 23) + (d > 2 ? 0.25 : 0) > 0.55;
      const top = capped ? shade(d === 1 && hash(sx + 5, sz) > 0.6 ? p.lip : p.cap, jitter) : shade(p.strata[(h + 1) % p.strata.length], 10 + jitter);
      cols[sz * W + sx] = { h, top, side: (yy) => (capped && yy === h - 1 ? p.lip : strata(yy, sx, sz)) };
    } else if (k === '~') {
      if (p.floe && noise(sx / 3, sz / 3, 9) > 0.78) cols[sz * W + sx] = { h: G - 0.6, top: shade(p.floe, Math.round(jitter * 0.8)), side: () => shade(p.floe!, -30) };
      else {
        const c = mix(p.shallow, p.deep, Math.min(1, (intoWater[sz * W + sx] - 1) / 6));
        cols[sz * W + sx] = { h: G - 0.8, top: hash(sx + 31, sz + 17) > 0.93 ? shade(c, 18) : c, side: () => p.strata[2] };
      }
    } else if (toWater[sz * W + sx] <= 1 + Math.round(noise(sx / 3, sz / 3, 61) * 3)) {
      cols[sz * W + sx] = { h: G, top: shade(p.shore, jitter), side: () => p.strata[0], flat: true };
    } else {
      // Open ground: slow patches of the three tones and the dry one, a faint check by cell so that distances can be read.
      const c = groundTone(p, sx, sz);
      cols[sz * W + sx] = { h: G, top: shade(c, ((x + y) & 1 ? -p.check : p.check) + Math.round(jitter * 0.8)), side: () => p.strata[(sx + sz) % p.strata.length], flat: true };
    }
  }
  const mesh = layered(W, D, cols, (sx, sz) => Math.floor(sz / TSUB) * map.width + Math.floor(sx / TSUB));
  // Open ground is flat, so its blocks' tops are one picture on one square rather than tens of thousands of faces.
  const texture = new Uint8Array(W * D * 4);
  cols.forEach((c, i) => {
    if (!c.flat) return;
    // In the shade of a cliff's foot. The picture is sRGB, and the shade is of light: darkened in linear light.
    const k = CLIFF_SHADE[toRock[i]] ?? 1, lit = (v: number) => (k === 1 ? v : Math.round(toSrgb(toLinear(v / 255) * k) * 255));
    texture[i * 4] = lit((c.top >> 16) & 255); texture[i * 4 + 1] = lit((c.top >> 8) & 255); texture[i * 4 + 2] = lit(c.top & 255); texture[i * 4 + 3] = 255;
  });
  return { ...mesh, texture, textureSize: [W, D] };
}

/**
 * The small things on open ground (grass, flowers, pebbles, lumps), in scenery blocks (FINE to a cell), standing on
 * y = 0 (the top of open ground). Never on rock or water, a site or a deposit's cell, or a cell `skip` says to leave.
 */
export function sceneryMesh(map: MapLike, p: BiomePalette, skip: (x: number, y: number) => boolean = () => false): CellMesh {
  const blocks = new Map<string, number>(), put = (x: number, y: number, z: number, c: number) => blocks.set(`${x},${y},${z}`, c);
  const taken = new Set([...map.sites, ...map.deposits].map((s) => s.y * map.width + s.x));
  const per = FINE / TSUB; // scenery blocks to a ground block
  for (let sz = 0; sz < map.height * TSUB; sz++) for (let sx = 0; sx < map.width * TSUB; sx++) {
    const x = Math.floor(sx / TSUB), y = Math.floor(sz / TSUB);
    if (map.rows[y][x] !== '.' || taken.has(y * map.width + x) || skip(x, y)) continue;
    if (hash(sx + 1000, sz) > 0.02 + noise(sx / 10, sz / 10, 3) * 0.03) continue;
    const s = p.scenery[Math.floor(hash(sx, sz + 500) * p.scenery.length)];
    // Kept a block in from the ground block's far edges, so that nothing spills into the next cell.
    const ox = sx * per + Math.floor(hash(sx, sz) * (per - 2)), oz = sz * per + Math.floor(hash(sz, sx) * (per - 2));
    if (s.kind === 'tuft') for (let i = 0; i < 3; i++) { const h = 1 + Math.floor(hash(sx + i, sz) * 3); for (let yy = 0; yy < h; yy++) put(ox + (i & 1), yy, oz + (i >> 1), shade(s.colour, yy * 8)); }
    else if (s.kind === 'flower') { put(ox, 0, oz, 0x4f7a35); put(ox, 1, oz, s.colour); put(ox + 1, 0, oz + 1, 0x4f7a35); put(ox + 1, 1, oz + 1, s.colour); }
    else if (s.kind === 'pebble') { put(ox, 0, oz, s.colour); put(ox + 1, 0, oz, shade(s.colour, -12)); put(ox, 0, oz + 1, shade(s.colour, 8)); }
    else for (let dx = 0; dx < 2; dx++) for (let dz = 0; dz < 2; dz++) put(ox + dx, 0, oz + dz, shade(s.colour, (dx - dz) * 5));
  }
  const mesh = voxelMesh(blocks), cellOf = new Uint32Array(mesh.position.length / 3);
  for (let q = 0; q < cellOf.length; q += 4) {
    // A face's cell is the one under its middle.
    let cx = 0, cz = 0;
    for (let k = 0; k < 4; k++) { cx += mesh.position[(q + k) * 3] / 4; cz += mesh.position[(q + k) * 3 + 2] / 4; }
    cellOf.fill(Math.floor(cz / FINE) * map.width + Math.floor(cx / FINE), q, q + 4);
  }
  return { ...mesh, cellOf };
}

/**
 * The tops of the water apart from the rest of the ground: [the rest, the water's tops]. A top is water when it lies
 * below the open ground (GROUND_TOP); the sides of its bed stay with the ground. Each face keeps its corners, colours
 * and cells, so the two together are the ground as it was.
 */
export function splitWater(m: CellMesh): [CellMesh, CellMesh] {
  const parts = [0, 1].map(() => ({ position: [] as number[], normal: [] as number[], colour: [] as number[], column: [] as number[], cell: [] as number[], index: [] as number[] }));
  // Every face is four corners and two triangles, made one after another (layered()).
  for (let f = 0; f < m.index.length / 6; f++) {
    // Its first corner: the lowest index among its two triangles (which may be cut either way: voxels.ts split()).
    const lo = Math.min(m.index[f * 6], m.index[f * 6 + 1], m.index[f * 6 + 2], m.index[f * 6 + 3], m.index[f * 6 + 4], m.index[f * 6 + 5]), wet = m.normal[lo * 3 + 1] === 1 && m.position[lo * 3 + 1] < GROUND_TOP ? 1 : 0, out = parts[wet];
    const base = out.position.length / 3;
    for (let v = lo; v < lo + 4; v++) {
      out.position.push(m.position[v * 3], m.position[v * 3 + 1], m.position[v * 3 + 2]);
      out.normal.push(m.normal[v * 3], m.normal[v * 3 + 1], m.normal[v * 3 + 2]);
      out.colour.push(m.colour[v * 3], m.colour[v * 3 + 1], m.colour[v * 3 + 2]);
      out.column.push(m.column[v]); out.cell.push(m.cellOf[v]);
    }
    for (let k = 0; k < 6; k++) out.index.push(base + m.index[f * 6 + k] - lo);
  }
  return parts.map((p) => ({ position: new Float32Array(p.position), normal: new Float32Array(p.normal), colour: new Float32Array(p.colour), column: new Uint32Array(p.column), index: new Uint32Array(p.index), cellOf: new Uint32Array(p.cell) })) as [CellMesh, CellMesh];
}
