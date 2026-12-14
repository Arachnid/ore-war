// How well can a player guess where the enemy bases are from its own base alone? For each generated map and each
// pair of real sites, measures how far the enemy is from the obvious guesses: the point opposite one's own base
// (the mirror), the far corner, and for any number of factions the "ring" guess: one's own base turned about the
// middle by a whole share of a turn (a third for three factions), in coordinates where the map is square. A map where those guesses land within a scout's sweep (12 cells) gives the base
// away. Also reports how many candidate sites (real and decoy) each map has.
// usage: npx tsx scripts/site-guess.ts <factions> <firstSeed> <maps> [style]
import { generateMap, type MapGenOptions } from '../src/sim/mapgen';

const [factionsArg = '2', firstArg = '1', mapsArg = '40', styleArg = ''] = process.argv.slice(2);
const factions = Number(factionsArg) as 2 | 3 | 4, first = Number(firstArg), maps = Number(mapsArg);
const style = (styleArg || undefined) as MapGenOptions['style'];
const NEAR = 12;

let pairs = 0, ringNear = 0, mirrorNear = 0, cornerNear = 0, mirrorErr = 0, candidates = 0;
const angles: number[] = [];
for (let seed = first; seed < first + maps; seed++) {
  const map = generateMap({ seed, factions, ...(style ? { style } : {}) });
  const W = map.width, H = map.height, diag = Math.hypot(W, H);
  candidates += map.sites.length + (map.outposts?.length ?? 0);
  for (const [i, s] of map.sites.entries()) for (const [j, e] of map.sites.entries()) {
    if (i === j) continue;
    pairs++;
    const m = Math.hypot(W - 1 - s.x - e.x, H - 1 - s.y - e.y);
    const corner = [[0, 0], [W - 1, 0], [0, H - 1], [W - 1, H - 1]].sort((a, b) => Math.hypot(b[0] - s.x, b[1] - s.y) - Math.hypot(a[0] - s.x, a[1] - s.y))[0];
    if (m <= NEAR) mirrorNear++;
    const ux = (s.x - (W - 1) / 2) / W, uy = (s.y - (H - 1) / 2) / H;
    let ring = Infinity;
    for (let k = 1; k < map.sites.length; k++) {
      const t = (2 * Math.PI * k) / map.sites.length, gx = (W - 1) / 2 + (ux * Math.cos(t) - uy * Math.sin(t)) * W, gy = (H - 1) / 2 + (ux * Math.sin(t) + uy * Math.cos(t)) * H;
      ring = Math.min(ring, Math.hypot(gx - e.x, gy - e.y));
    }
    if (ring <= NEAR) ringNear++;
    if (Math.hypot(corner[0] - e.x, corner[1] - e.y) <= NEAR) cornerNear++;
    mirrorErr += m / diag;
    const cx = (W - 1) / 2, cy = (H - 1) / 2;
    const a = Math.abs(Math.atan2(s.y - cy, s.x - cx) - Math.atan2(e.y - cy, e.x - cx)) * 180 / Math.PI;
    angles.push(Math.round(a > 180 ? 360 - a : a));
  }
}
const pct = (v: number) => `${Math.round((100 * v) / pairs)}%`;
angles.sort((a, b) => a - b);
console.log(JSON.stringify({
  factions, style: style ?? 'default', maps, sitesPerMap: +(candidates / maps).toFixed(2),
  enemyWithin12OfMirror: pct(mirrorNear), enemyWithin12OfRing: pct(ringNear), enemyWithin12OfFarCorner: pct(cornerNear), meanMirrorError: +(mirrorErr / pairs).toFixed(3),
  angleAboutCentre: { p10: angles[Math.floor(angles.length * 0.1)], median: angles[Math.floor(angles.length / 2)], p90: angles[Math.floor(angles.length * 0.9)] },
}));
