// The practice map for simulate_match in prep. It is not a map any match is played on: prep is told nothing of
// those. It has what every map has, so that a setup that plays it through has been tried on each kind of thing:
// mountains to go round, water, ore near home and richer ore in the middle, fuel wells near home and a contested one.
import type { MapFile } from '../sim/types';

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
  const pair = (x: number, y: number, kind: 'ore' | 'fuel', amount: number, well?: { regen: number; cap: number }) => {
    deposits.push({ x, y, kind, amount, ...well }, { x: W - 1 - x, y: H - 1 - y, kind, amount, ...well });
  };
  pair(10, 4, 'ore', 900); pair(3, 10, 'ore', 700); pair(12, 9, 'ore', 700);
  pair(8, 9, 'fuel', 300, { regen: 30, cap: 300 }); pair(13, 3, 'fuel', 300, { regen: 30, cap: 300 });
  pair(21, 6, 'ore', 1200); pair(20, 17, 'ore', 1500);
  pair(23, 9, 'fuel', 600, { regen: 60, cap: 600 });
  return { name: 'practice', width: W, height: H, rows: g.map((r) => r.join('')), deposits, sites: [{ x: 6, y: 5 }, { x: W - 1 - 6, y: H - 1 - 5 }] };
}
