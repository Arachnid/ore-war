// The random map choice on the New match page: the options as picked, turned into the name the server makes the
// map from (random-<n>p-<seed>[-<biome>][-<style>]) and the map itself, made here as the server will make it.
import { generateMap, parseRandomMapName, randomMapName, type MapGenOptions } from '../../../src/sim/mapgen';
import { STYLES } from '../../../src/sim/mapgen-wild';
import { BIOMES } from '../../../src/sim/types';
import type { MapFile, MapIndex } from './mapdata';

export const RANDOM = '__random';
export const RANDOM_STYLES: readonly string[] = [...STYLES, 'mirror'];
export const RANDOM_BIOMES: readonly string[] = BIOMES;
export const MAX_SEED = 999_999_999;

/** As picked: '' for "any" style or biome, picked by the seed. */
export interface RandomPick { sides: number; style: string; biome: string; seed: string }

/** The generator's options for a pick, or why it cannot be made. */
export function randomOptions(p: RandomPick): MapGenOptions | string {
  if (![2, 3, 4].includes(p.sides)) return 'A random map has 2, 3 or 4 sites.';
  const seed = /^\d{1,9}$/.test(p.seed.trim()) ? Number(p.seed.trim()) : NaN;
  if (Number.isNaN(seed)) return `The seed is a whole number from 0 to ${MAX_SEED}.`;
  if (p.style && !RANDOM_STYLES.includes(p.style)) return 'Choose a style.';
  if (p.biome && !RANDOM_BIOMES.includes(p.biome)) return 'Choose a biome.';
  if (p.style === 'mirror' && p.sides === 3) return 'A mirror map has 2 or 4 sites.';
  return { seed, factions: p.sides as 2 | 3 | 4, ...(p.biome ? { biome: p.biome as MapGenOptions['biome'] } : {}), ...(p.style ? { style: p.style as MapGenOptions['style'] } : {}) };
}

/** The map for a pick, under the name the server knows it by; or why it cannot be made. */
export function makeRandomMap(p: RandomPick): MapFile | string {
  const o = randomOptions(p);
  if (typeof o === 'string') return o;
  try { return { ...generateMap(o), name: randomMapName(o) }; } catch { return 'No map could be made from this seed. Try another.'; }
}

export const newSeed = (random = Math.random): string => String(1 + Math.floor(random() * MAX_SEED));

/** A match's map by its name: from the index of map files, or made again from a random map's name. Null if neither. */
export function mapNamed(index: MapIndex | null, name: string): MapFile | null {
  const file = index?.maps.find((x) => x.name === name);
  if (file) return file;
  const o = parseRandomMapName(name);
  if (!o) return null;
  try { return { ...generateMap(o), name }; } catch { return null; }
}
