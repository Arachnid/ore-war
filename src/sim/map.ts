import { RULES } from '../config';
import { BIOMES, type MapFile, type GameMap } from './types';

/** Validate a map file and turn it into the form the simulator uses. Throws with a message naming the problem.
 *  Each forest cell gets `RULES.forestHp`; a match started with other rules gives its trees its own. */
export function loadMap(file: MapFile, factions: number): GameMap {
  if (!file || typeof file !== 'object' || Array.isArray(file)) throw new Error('this is not a map file: expected an object with name, width, height, rows, sites and deposits');
  const { width, height } = file;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 8 || height < 8 || width > 128 || height > 128)
    throw new Error(`map "${file.name}": width and height must be integers between 8 and 128`);
  if (file.biome !== undefined && !(BIOMES as readonly string[]).includes(file.biome))
    throw new Error(`map "${file.name}": unknown biome "${file.biome}" (expected one of ${BIOMES.join(', ')})`);
  if (!Array.isArray(file.rows) || file.rows.length !== height)
    throw new Error(`map "${file.name}": expected ${height} rows, found ${file.rows?.length ?? 0}`);
  const walls = new Uint8Array(width * height), water = new Uint8Array(width * height), forest = new Uint8Array(width * height);
  file.rows.forEach((row, y) => {
    if (typeof row !== 'string' || row.length !== width)
      throw new Error(`map "${file.name}": row ${y} has length ${row?.length}, expected ${width}`);
    for (let x = 0; x < width; x++) {
      const c = row[x];
      if (c === '#') walls[y * width + x] = 1;
      else if (c === '~') water[y * width + x] = 1;
      else if (c === '^') forest[y * width + x] = RULES.forestHp;
      else if (c !== '.') throw new Error(`map "${file.name}": row ${y} has unknown cell "${c}" at column ${x}`);
    }
  });
  const inside = (x: number, y: number) => Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < width && y < height;
  const taken = new Set<number>();
  (file.deposits ?? []).forEach((d, i) => {
    if (!inside(d.x, d.y)) throw new Error(`map "${file.name}": deposit ${i} at (${d.x},${d.y}) is outside the map`);
    if (walls[d.y * width + d.x]) throw new Error(`map "${file.name}": deposit ${i} at (${d.x},${d.y}) is on a wall`);
    if (water[d.y * width + d.x]) throw new Error(`map "${file.name}": deposit ${i} at (${d.x},${d.y}) is in the water`);
    if (forest[d.y * width + d.x]) throw new Error(`map "${file.name}": deposit ${i} at (${d.x},${d.y}) is in a forest`);
    if (d.kind !== 'ore' && d.kind !== 'crystal') throw new Error(`map "${file.name}": deposit ${i} has unknown kind "${d.kind}"`);
    if (!Number.isInteger(d.amount) || d.amount < 0 || d.amount === 0) throw new Error(`map "${file.name}": deposit ${i} needs a positive whole amount`);
    if (taken.has(d.y * width + d.x)) throw new Error(`map "${file.name}": deposit ${i} shares a cell with another deposit`);
    taken.add(d.y * width + d.x);
  });
  const sites = file.sites ?? [];
  if (sites.length < factions)
    throw new Error(`map "${file.name}" has ${sites.length} starting sites but the match has ${factions} factions`);
  sites.forEach((s, i) => {
    if (!inside(s.x, s.y)) throw new Error(`map "${file.name}": site ${i} at (${s.x},${s.y}) is outside the map`);
    if (walls[s.y * width + s.x]) throw new Error(`map "${file.name}": site ${i} at (${s.x},${s.y}) is on a wall`);
    if (water[s.y * width + s.x]) throw new Error(`map "${file.name}": site ${i} at (${s.x},${s.y}) is in the water`);
    if (forest[s.y * width + s.x]) throw new Error(`map "${file.name}": site ${i} at (${s.x},${s.y}) is in a forest`);
    if (taken.has(s.y * width + s.x)) throw new Error(`map "${file.name}": site ${i} shares a cell with a deposit or another site`);
    taken.add(s.y * width + s.x);
  });
  return {
    name: file.name, width, height, walls, water, forest,
    deposits: (file.deposits ?? []).map((d) => ({ ...d })),
    sites: sites.map((s) => ({ ...s })),
  };
}
