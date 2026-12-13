// How fair are a map's starting sites? Plays the scripted baseline against itself from every site,
// over several seeds and rotations, and reports how each site did.
// usage: npx tsx scripts/site-balance.ts <map.json> [seeds=6] [ticks=3000] [firstSeed=1]
import { readFileSync } from 'node:fs';
import { runMatch, rotation, seriesPoints } from '../src/harness/match';
import { ScriptedAgent } from '../src/harness/scripted';
import type { MapFile } from '../src/sim/types';

const map: MapFile = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const seeds = Number(process.argv[3] ?? 6), ticks = Number(process.argv[4] ?? 3000), first = Number(process.argv[5] ?? 1);
const n = map.sites.length;
const points = Array(n).fill(0), wins = Array(n).fill(0), draws = Array(n).fill(0), baseHp = Array(n).fill(0);
let games = 0;
for (let seed = first; seed < first + seeds; seed++) for (let k = 0; k < n; k++) {
  const sites = rotation(n, k);
  const r = await runMatch({ map, seed, sites, rules: { tickCap: ticks }, factions: sites.map((_s, i) => ({ name: 'f' + i, model: 'scripted', prep: null, makeAgent: () => new ScriptedAgent() })) });
  const pts = seriesPoints(r.places);
  r.places.forEach((place, f) => { points[sites[f]] += pts[f]; if (place === 0) (r.places.filter((p) => p === 0).length > 1 ? draws : wins)[sites[f]]++; });
  games++;
}
console.log(`${games} games of ${ticks} ticks on "${map.name}"`);
for (let s = 0; s < n; s++) console.log(`site ${s} (${map.sites[s].x},${map.sites[s].y}): wins ${wins[s]}, shared firsts ${draws[s]}, average points ${(points[s] / games).toFixed(2)} of ${n - 1}`);

process.exit(0); // the compile worker would otherwise keep the script alive
