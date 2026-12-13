// Runs in Node, in its own process started by vitest.config.ts before the Workers tests start: plays a short match of the example bots
// (scripted agents, so no model is called) and hands its replay to the tests as base64. Compiling needs Node
// (the AssemblyScript compiler), so the replay is made here; the tests then re-simulate it inside workerd.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMatch } from '../src/harness/match';
import { ScriptedAgent } from '../src/harness/scripted';
import type { MapFile } from '../src/sim/types';

export async function exampleReplay(ticks = 400): Promise<string> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const map: MapFile = JSON.parse(readFileSync(path.join(here, '../maps/ridge-four.json'), 'utf8'));
  const r = await runMatch({
    map, seed: 9, sites: [0, 1], rules: { tickCap: ticks },
    factions: [0, 1].map((i) => ({ name: 'f' + i, model: 'scripted', prep: null, examples: true, makeAgent: () => new ScriptedAgent() })),
  });
  return Buffer.from(r.replay).toString('base64');
}

// `tsx scripts/example-replay.ts` prints the replay, as base64, and exits.
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.stdout.write(await exampleReplay());
  process.exit(0);
}
