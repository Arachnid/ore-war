// The look of each biome: ground, rock, water and scenery colours, and the light. Looks only: no rule depends on a biome.
import type { Biome, MapFile } from '../../src/sim/types';
import type { TrackLook } from './tracks';

export interface Scenery { colour: number; kind: 'tuft' | 'flower' | 'pebble' | 'lump' }
export interface BiomePalette {
  name: Biome;
  /** Behind the map; the sun's colour; the sky and ground colours of the soft light. */
  clear: number; sun: number; sky: number; bounce: number;
  /** Open ground: three tones laid out in slow patches, a dry tone in larger ones, and how strong the check by cell is. */
  ground: [number, number, number]; dry: number; check: number;
  /** Rock: the cap on cliff tops, its lip over the edge, and the layers down the sides. */
  cap: number; lip: number; strata: number[];
  /** Water: the shore around it, shallow at the edge, deep in the middle; ice floes on it, if any. */
  shore: number; shallow: number; deep: number; floe?: number;
  scenery: Scenery[];
  /** A forest cell seen from above, as the minimap draws it: the trees' leaves (trees.ts). */
  canopy: number;
  /** Ore and crystal deposits, tinted to stand out from this ground. */
  ore: number; crystal: number;
  /** Marks bots leave on open ground: at once in snow, only on ways driven again and again elsewhere (tracks.ts). */
  track: TrackLook;
}

export const PALETTES: Record<Biome, BiomePalette> = {
  meadow: {
    name: 'meadow', clear: 0x141c17, sun: 0xfff0d8, sky: 0xe8f2ff, bounce: 0x3a4a2a,
    ground: [0x56743a, 0x648440, 0x4d6a36], dry: 0x7d7a4a, check: 3,
    cap: 0x6c9a3e, lip: 0x5a8434, strata: [0x8c7c66, 0x9d8c72, 0x7b6c59, 0xa89a82, 0x857563],
    shore: 0xc9b787, shallow: 0x4a9bb0, deep: 0x1f5a80, canopy: 0x3f7a35, ore: 0xffb060, crystal: 0x6fe0f0,
    track: { colour: 0x6e5a3a, from: 3, full: 10, most: 0.75 },
    scenery: [{ colour: 0x7ea54a, kind: 'tuft' }, { colour: 0x45642c, kind: 'tuft' }, { colour: 0xf0e6a8, kind: 'flower' }, { colour: 0xe7a3c3, kind: 'flower' }, { colour: 0x9a978c, kind: 'pebble' }],
  },
  mesa: {
    name: 'mesa', clear: 0x211812, sun: 0xffe6c4, sky: 0xfff0dc, bounce: 0x6a4a30,
    ground: [0xc6a06a, 0xbb935c, 0xcfab76], dry: 0xa88456, check: 3,
    cap: 0xd39a5e, lip: 0xc78a50, strata: [0xb4532f, 0xc6703e, 0xdb9c60, 0xa4452b, 0xe2b47e, 0xbf6436],
    shore: 0x7d9a48, shallow: 0x3fa6a2, deep: 0x1d6c7e, canopy: 0x4e8a48, ore: 0x7a3010, crystal: 0x10606e,
    track: { colour: 0x8e6a42, from: 3, full: 10, most: 0.6 },
    scenery: [{ colour: 0x8e7a4c, kind: 'pebble' }, { colour: 0x8f8c4a, kind: 'tuft' }, { colour: 0x9e6a42, kind: 'pebble' }, { colour: 0xb8a070, kind: 'lump' }],
  },
  frost: {
    name: 'frost', clear: 0x111720, sun: 0xfff6ec, sky: 0xe6f0ff, bounce: 0x4a5668,
    ground: [0xbcc8d6, 0xb0bdcc, 0xc6d1dd], dry: 0x7d8676, check: 3,
    cap: 0xf2f6fa, lip: 0xe2eaf2, strata: [0x5d6a7a, 0x6e7c8c, 0x52606f, 0x788796, 0x63707f],
    shore: 0xa9cfe2, shallow: 0x3a7698, deep: 0x1a3f62, floe: 0xe4f1f8, canopy: 0x2e5a3a, ore: 0xb85a20, crystal: 0x2070a0,
    track: { colour: 0x627187, from: 1, full: 2, most: 0.85, treads: true },
    scenery: [{ colour: 0x6b7563, kind: 'tuft' }, { colour: 0x8b95a2, kind: 'pebble' }, { colour: 0xeef3f8, kind: 'lump' }],
  },
};

/** The palette a map is drawn in: its biome's, or meadow's when it names none (or one this viewer does not know). */
export function biomeOf(map: Pick<MapFile, 'biome'>): BiomePalette {
  return PALETTES[map.biome as Biome] ?? PALETTES.meadow;
}
