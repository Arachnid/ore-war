// Scripted 2-faction games on random maps, each map from both seats, recording who won, how long it took, and how
// many trees were felled (examples fell belts at most two deep). For comparing forest layouts (MAPGEN_FORESTS).
// usage: npx tsx scripts/forest-games.ts <firstMap> <maps> [games=5] [ticks=4000] [out.jsonl]
import { appendFileSync } from 'node:fs';
import { runMatch, rotation } from '../src/harness/match';
import { ScriptedAgent, defaultPolicy, oneShotPolicy, rushPolicy, type Policy } from '../src/harness/scripted';
import { generateMap } from '../src/sim/mapgen';
import { parseReplayLines } from '../src/replay/reader';
import type { MapFile } from '../src/sim/types';

const [firstArg, mapsArg, gamesArg = '5', ticksArg = '4000', out = ''] = process.argv.slice(2);
const POLICIES: Record<string, Policy> = { default: defaultPolicy, foreman: oneShotPolicy, rush: rushPolicy };
const MIXES = ['default:default', 'foreman:foreman', 'default:foreman', 'rush:foreman', 'rush:default'].map((m) => m.split(':'));

function aimed(map: MapFile, home: number, inner: Policy): Policy {
  const t = map.sites[1 - home];
  return async (obs, tools, wake) => {
    if (wake === 0) for (const name of ['raider', 'fighter']) {
      const r = await tools.call('edit_design', { name, edits: [{ old_string: 'let tx = mapW() - 1 - bx, ty = mapH() - 1 - by;', new_string: `let tx = ${t.x}, ty = ${t.y};` }] });
      if (r.isError) throw new Error(r.text);
    }
    return inner(obs, tools, wake);
  };
}

for (let seed = Number(firstArg); seed < Number(firstArg) + Number(mapsArg); seed++) {
  const map = generateMap({ seed, factions: 2 });
  const games: { mix: string; seat0: number; winnerSite: number; ticks: number; felled: number; chops: number }[] = [];
  for (let g = 1; g <= Number(gamesArg); g++) for (let k = 0; k < 2; k++) {
    const sites = rotation(2, k), mix = MIXES[(g - 1) % MIXES.length];
    const r = await runMatch({ map, seed: g, sites, rules: { tickCap: Number(ticksArg) }, factions: sites.map((site, i) => ({ name: 'f' + i, model: 'scripted', prep: null, makeAgent: () => new ScriptedAgent(aimed(map, site, POLICIES[mix[i]])) })) });
    let felled = 0, chops = 0;
    for (const line of parseReplayLines(r.replay) as any[]) {
      if (line.trees) felled += line.trees.filter((t: number[]) => t[2] === 0).length;
      if (line.chops) chops += line.chops.length;
    }
    const firsts = r.places.map((p, f) => (p === 0 ? f : -1)).filter((f) => f >= 0);
    games.push({ mix: mix.join(':'), seat0: sites[0], winnerSite: firsts.length > 1 ? -1 : sites[firsts[0]], ticks: r.ticks, felled, chops });
  }
  const line = JSON.stringify({ name: map.name, forests: process.env.MAPGEN_FORESTS ?? 'now', games });
  console.log(line);
  if (out) appendFileSync(out, line + '\n');
}
process.exit(0);
