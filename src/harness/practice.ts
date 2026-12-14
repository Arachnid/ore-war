// Practice maps for simulate_match. practiceMap() is the fixed one tests and examples use; it is not a map any match is played on: prep is told nothing of
// those. It has what every map has, so that a setup that plays it through has been tried on each kind of thing:
// mountains to go round, water, ore near home and richer ore in the middle, crystal near home and a richer deposit in the contested middle.
import { generateMap } from '../sim/mapgen';
import type { MapFile } from '../sim/types';

const made = new Map<number, MapFile>();
/** What simulate_match plays on by default: a random two-faction map from the game's seed, like the maps matches
 *  are played on, so that practice on several seeds tries a setup on different ground and different distances to
 *  the enemy. The seed of the match is the seed of the map. The last `keep` maps made are kept. */
export function practiceMapFor(seed: number, keep = 32): MapFile {
  let m = made.get(seed);
  if (!m) { m = generateMap({ seed, factions: 2 }); if (made.size >= keep) made.clear(); made.set(seed, m); }
  return m;
}

const W = 48, H = 30;

/** A two-site map with exact half-turn symmetry, like the match maps. */
export function practiceMap(): MapFile {
  const g = Array.from({ length: H }, () => Array<string>(W).fill('.'));
  const both = (x: number, y: number, c: string) => { g[y][x] = c; g[H - 1 - y][W - 1 - x] = c; };
  for (let y = 0; y < 9; y++) both(16, y, '#');            // a ridge beside each base, open at its foot
  for (let x = 4; x < 13; x++) both(x, 13, '#');           // and one across its front, with a way round each end
  for (let y = 11; y < 15; y++) both(23, y, '#');          // a spur shielding the middle
  for (let x = 20; x < 23; x++) both(x, 21, '~');          // a pond: sight crosses it, bots do not
  const deposits: MapFile['deposits'] = [];
  const pair = (x: number, y: number, kind: 'ore' | 'crystal', amount: number) => {
    deposits.push({ x, y, kind, amount }, { x: W - 1 - x, y: H - 1 - y, kind, amount });
  };
  pair(10, 4, 'ore', 900); pair(3, 10, 'ore', 700); pair(12, 9, 'ore', 700);
  pair(8, 9, 'crystal', 200); pair(13, 3, 'crystal', 200);
  pair(21, 6, 'ore', 1200); pair(20, 17, 'ore', 1500);
  pair(23, 9, 'crystal', 800);
  return { name: 'practice', width: W, height: H, rows: g.map((r) => r.join('')), deposits, sites: [{ x: 6, y: 5 }, { x: W - 1 - 6, y: H - 1 - 5 }] };
}
