import { writeFileSync } from 'node:fs';
import { generateMap } from '../src/sim/mapgen';
const [out, seeds] = process.argv.slice(2);
writeFileSync(out, JSON.stringify(seeds.split(',').map((s) => generateMap({ seed: Number(s), factions: 2 }))));
