// Trees in each biome's style, what is left when one is felled, and how a tree moves when shot and when it falls.
// No engine in here: blocks are FINE to a cell, keyed "x,y,z" with x and z from the middle of the cell, y up from the ground.
import type { Biome } from '../../src/sim/types';
import { hash, shade } from './terrain';

export type Blocks = Map<string, number>;
const put = (v: Blocks, x: number, y: number, z: number, c: number) => v.set(`${x},${y},${z}`, c);
const SNOW = 0xf0f5fa;

function oak(v: Blocks, s: number, seed: number): void {
  const trunk = 0x6b4a2e, leaves = [0x3f7a35, 0x4f8f3a, 0x35692e, 0x5c9c44];
  const th = 4 + Math.round(s * 2), r = 4 + s * 2, cy = th + r * 0.7;
  for (let y = 0; y < th; y++) for (let dx = -1; dx < 1; dx++) for (let dz = -1; dz < 1; dz++) put(v, dx, y, dz, shade(trunk, dx * 6));
  for (let y = th - 1; y < cy + r; y++) for (let dx = -Math.ceil(r); dx <= Math.ceil(r); dx++) for (let dz = -Math.ceil(r); dz <= Math.ceil(r); dz++) {
    if (Math.hypot(dx + 0.5, dz + 0.5, (y - cy) * (r / (r * 0.85))) / r > 1 - hash(dx * 7 + seed, dz * 5 + y * 13) * 0.25) continue;
    const top = y > cy + r * 0.4;
    put(v, dx, y, dz, leaves[Math.floor(hash(dx + seed, dz * 3 + y) * (top ? 4 : 3))]);
  }
}
function pine(v: Blocks, s: number, seed: number, snow: boolean): void {
  const trunk = 0x5a3f2a, needles = [0x2e5a3a, 0x356842, 0x284f33], h = 14 + Math.round(s * 6);
  for (let y = 0; y < 3; y++) for (let dx = -1; dx < 1; dx++) for (let dz = -1; dz < 1; dz++) put(v, dx, y, dz, trunk);
  for (let y = 2; y < h; y++) {
    const tier = (y - 2) % 4, r = (1 - (y - 2) / (h - 2)) * (5 + s * 1.5) * (1 - tier * 0.12) + 0.6;
    for (let dx = -Math.ceil(r); dx <= Math.ceil(r); dx++) for (let dz = -Math.ceil(r); dz <= Math.ceil(r); dz++)
      if (Math.hypot(dx + 0.5, dz + 0.5) <= r) put(v, dx, y, dz, needles[Math.floor(hash(dx + seed, dz + y * 7) * 3)]);
  }
  // Snow on the top of each tier, where nothing is above it.
  if (snow) for (const [k, c] of [...v]) {
    const [x, y, z] = k.split(',').map(Number);
    if (c !== trunk && (y - 2) % 4 === 3 && !v.has(`${x},${y + 1},${z}`) && hash(x + seed, z * 3 + y) > 0.45) v.set(k, SNOW);
  }
}
function cactus(v: Blocks, s: number, seed: number): void {
  const g = [0x4e8a48, 0x5a9a52, 0x447a40], h = 10 + Math.round(s * 6);
  const column = (x: number, y0: number, y1: number) => { for (let y = y0; y < y1; y++) for (let dx = 0; dx < 2; dx++) for (let dz = -1; dz < 1; dz++) put(v, x + dx, y, dz, g[(dx + dz + 3 + y) % 3]); };
  column(-1, 0, h);
  const a = 4 + Math.round(hash(seed, 1) * 3), b = 6 + Math.round(hash(seed, 2) * 3);
  for (let i = 2; i <= 4; i++) { put(v, -i, a, -1, g[0]); put(v, -i, a, 0, g[1]); }
  column(-5, a, a + 5);
  for (let i = 1; i <= 3; i++) { put(v, i, b, -1, g[0]); put(v, i, b, 0, g[1]); }
  column(3, b, b + 4);
  put(v, -1, h, -1, 0xe8a0b8); // a flower on top
}
function spire(v: Blocks, s: number, seed: number, strata: number[]): void {
  const h = 9 + Math.round(s * 7);
  for (let y = 0; y < h; y++) {
    const r = 3.6 * (1 - y / (h + 4)) + (hash(y, seed) - 0.5) * 0.8;
    for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) if (Math.hypot(dx + 0.5, dz + 0.5) <= r) put(v, dx, y, dz, strata[Math.floor(y / 2) % strata.length]);
  }
}

/** Mesa spires take the mesa's rock bands. */
const SPIRE = [0xb4532f, 0xc6703e, 0xdb9c60, 0xa4452b, 0xe2b47e];

/** The tree that stands in cell (x, y): a biome's kind, its size and shape varying from cell to cell, always the same for the same cell. */
export function treeBlocks(biome: Biome, x: number, y: number): Blocks {
  const v: Blocks = new Map(), s = hash(x, y + 1), seed = x * 31 + y, pick = hash(x, y + 5);
  if (biome === 'frost') pine(v, s, seed, true);
  else if (biome === 'mesa') { if (pick > 0.5) cactus(v, s, seed); else spire(v, s, seed, SPIRE); }
  else if (pick > 0.45) oak(v, s, seed); else pine(v, s, seed, false);
  return v;
}

/** What a felled tree leaves: a stump (or rubble, for a spire), a log along the ground and a few scattered bits. Nothing in it blocks. */
export function stumpBlocks(biome: Biome, x: number, y: number): Blocks {
  const v: Blocks = new Map(), seed = x * 31 + y, rock = biome === 'mesa' && hash(x, y + 5) <= 0.5;
  const wood = biome === 'mesa' ? 0x5a8a50 : 0x6b4a2e, ring = biome === 'mesa' ? 0x9cba70 : 0xc8a676;
  const bits = biome === 'frost' ? [0x2e5a3a, SNOW] : biome === 'mesa' ? [0x8e7a4c, 0xc6703e] : [0x4f8f3a, 0x3f7a35];
  if (rock) for (let i = 0; i < 9; i++) put(v, Math.floor((hash(i, seed) - 0.5) * 9), 0, Math.floor((hash(seed, i) - 0.5) * 9), SPIRE[i % SPIRE.length]);
  else {
    for (let dx = -1; dx < 2; dx++) for (let dz = -1; dz < 2; dz++) { put(v, dx, 0, dz, wood); put(v, dx, 1, dz, dx === 0 && dz === 0 ? shade(ring, -20) : ring); }
    const along = hash(seed, 3) > 0.5;
    for (let i = 0; i < 6; i++) for (let t = 0; t < 2; t++) put(v, along ? 2 + i : t - 4, 0, along ? t - 4 : 2 + i, shade(wood, (i % 3) * 6));
  }
  for (let i = 0; i < 8; i++) put(v, Math.floor((hash(i + 40, seed) - 0.5) * 14), 0, Math.floor((hash(seed, i + 40) - 0.5) * 14), bits[i % bits.length]);
  return v;
}

/** How long a tree shakes after a hit, and how long it takes to fall, in ticks. */
export const SHAKE_TICKS = 1.5, FALL_TICKS = 4;

/** How far a tree leans (radians), `age` ticks after it was hit: a few quick swings that die away. */
export function shake(age: number): number {
  if (age < 0 || age >= SHAKE_TICKS) return 0;
  return Math.sin(age * Math.PI * 4) * 0.07 * (1 - age / SHAKE_TICKS);
}

/** A falling tree `age` ticks after it was felled: how far over it is (radians, to 90 degrees), how far it has sunk (cells), and whether it is gone. */
export function fall(age: number): { tilt: number; sink: number; gone: boolean } {
  if (age < 0) return { tilt: 0, sink: 0, gone: false };
  const t = Math.min(1, age / FALL_TICKS);
  return { tilt: (Math.PI / 2) * Math.min(1, t * t * 1.6), sink: Math.max(0, t - 0.6) * 0.5, gone: age >= FALL_TICKS };
}

/** The way a tree in cell (x, y) falls, as a bearing in radians. */
export function fallBearing(x: number, y: number): number { return hash(x + 17, y + 23) * Math.PI * 2; }
