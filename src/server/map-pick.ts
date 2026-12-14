// A fresh random map, picked when a match or series starts. "random-2p" (with any biome or style after it, but no seed)
// stands for a random map of that kind with a new seed; the seed is chosen here, and the full name (which makes the same
// map again) is what the match or series records. Rated play uses these rather than a fixed map, so that a setup tuned
// to one map's corners has no edge (match review, 2026-12-14).
import { parseRandomMapName } from '../sim/mapgen';

/** The largest seed a random map name takes (mapgen reads up to nine digits). */
export const MAX_MAP_SEED = 999_999_999;

/** `name` with a seed put in when it is a random map without one; any other name as it is. */
export function freshMap(name: string, seed: () => number = () => 1 + Math.floor(Math.random() * MAX_MAP_SEED)): string {
  const m = /^random-([234])p((?:-[a-z]+){0,2})$/.exec(name);
  if (!m) return name;
  const named = `random-${m[1]}p-${seed()}${m[2]}`;
  return parseRandomMapName(named) ? named : name;
}
