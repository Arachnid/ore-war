// How do scripted two-faction games end under given rules? Plays the scripted baseline against itself and reports
// how many games ended with a base destroyed (and when), how many reached the tick cap, base hit points at the end,
// shots at bases, and the crystal in each base's store over time (to spot starvation).
// usage: npx tsx scripts/outcomes.ts <map.json> [games=8] [ticks=6000] [rules-json={}] [firstSeed=1] [jobs=1] [players=default:default]
//   players names the scripted policy of each faction: default, foreman or rush, e.g. rush:foreman. Wins are counted per faction.
//   rules-json overrides RULES in src/config.ts, e.g. '{"base":{"hp":500}}' (nested objects are merged with the defaults).
//   A "parts" key patches PARTS in this process instead, for trying part numbers: '{"parts":{"weapon":{"energy":[0,100,200]}}}'.
// Sites alternate between games. With jobs > 1 the games are split over that many child processes.
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PARTS, RULES, type Rules } from '../src/config';
import { runMatch, rotation } from '../src/harness/match';
import { ScriptedAgent, defaultPolicy, oneShotPolicy, rushPolicy, type Policy } from '../src/harness/scripted';
import { parseReplay } from '../src/replay/reader';
import type { MapFile } from '../src/sim/types';

export interface GameOutcome {
  seed: number; ticks: number; cap: number;
  /** The scripted policy that played each faction. */
  players: string[];
  /** 'elimination': a base fell before the cap; 'hp': both stood at the cap, unequal hit points; 'draw': equal. */
  end: 'elimination' | 'hp' | 'draw';
  baseHp: number[];        // per faction at the end, 0 for a fallen base
  shotsAtBases: number; damageToBases: number;
  crystal: number[][];        // [sample][faction]: crystal in each base's store at each sample tick (-1 once the base is gone)
  dryShare: number;        // share of (100-tick samples x bases alive) with an empty crystal store
  built?: Record<string, number>; // bots built over the game, both factions together, by design name (to see crystal upgrades bought)
  wallMs: number;
}

/** The scripted players a game can be between. `default` is woken every interval and queues builds itself; the
 *  other two act once, at tick 0, and leave the rest to a base program (the foreman, or the rush example's rusher). */
export const POLICIES: Record<string, Policy> = { default: defaultPolicy, foreman: oneShotPolicy, rush: rushPolicy };

export const SAMPLES = [500, 1000, 2000, 3000, 4000, 5000, 6000, 8000];

/** Merges overrides into RULES one level deep, so '{"base":{"hp":500}}' keeps the other base numbers. */
export function mergeRules(over: Record<string, unknown>): Partial<Rules> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(over)) {
    const def = (RULES as Record<string, unknown>)[k];
    out[k] = v && typeof v === 'object' && def && typeof def === 'object' ? { ...def, ...v } : v;
  }
  return out as Partial<Rules>;
}

/** Patches PARTS in place (an experiment only: the replay records the patched numbers). */
export function patchParts(over: Record<string, Record<string, number[]>>): void {
  for (const [part, fields] of Object.entries(over)) Object.assign((PARTS as unknown as Record<string, object>)[part], fields);
}

export async function playGame(map: MapFile, seed: number, ticks: number, rulesOver: Record<string, unknown>, players: string[] = ['default', 'default']): Promise<GameOutcome> {
  for (const p of players) if (!POLICIES[p]) throw new Error(`no scripted policy "${p}": use ${Object.keys(POLICIES).join(', ')}`);
  const t0 = Date.now();
  const { parts, ...over } = rulesOver;
  if (parts) patchParts(parts as Record<string, Record<string, number[]>>);
  const sites = rotation(2, seed % 2);
  const r = await runMatch({ map, seed, sites, rules: { ...mergeRules(over), tickCap: ticks },
    factions: sites.map((_s, i) => ({ name: 'f' + i, model: 'scripted', prep: null, examples: true, makeAgent: () => new ScriptedAgent(POLICIES[players[i]]) })) });
  const rp = parseReplay(r.replay);
  const baseOf = new Map<number, number>(); // base unit id -> faction
  let shots = 0, dmg = 0, dry = 0, alive = 0;
  const crystal: number[][] = [];
  const last = rp.ticks[rp.ticks.length - 1];
  const seen = new Set<number>(), built: Record<string, number> = {};
  for (const t of rp.ticks) {
    for (const u of t.units) if (u[1] === 1) baseOf.set(u[0], u[2]);
    for (const u of t.units) if (u[1] === 0 && !seen.has(u[0])) { seen.add(u[0]); const n = rp.designs.find((d) => d.id === u[13])?.name ?? '?'; built[n] = (built[n] ?? 0) + 1; }
    for (const s of t.shots) if (baseOf.has(s[1])) { shots++; dmg += s[2]; }
    if ((t.t + 1) % 100 === 0 || SAMPLES.includes(t.t + 1)) {
      const row = [0, 1].map((f) => t.units.find((u) => u[1] === 1 && u[2] === f)?.[6] ?? -1);
      if ((t.t + 1) % 100 === 0) for (const v of row) if (v >= 0) { alive++; if (v === 0) dry++; }
      if (SAMPLES.includes(t.t + 1)) crystal.push(row);
    }
  }
  const baseHp = [0, 1].map((f) => Math.max(0, last.units.find((u) => u[1] === 1 && u[2] === f)?.[5] ?? 0));
  const end = r.ticks < ticks || baseHp.includes(0) ? 'elimination' : baseHp[0] === baseHp[1] ? 'draw' : 'hp';
  return { seed, ticks: r.ticks, cap: ticks, players, end, baseHp, shotsAtBases: shots, damageToBases: dmg, crystal, dryShare: alive ? dry / alive : 0, built, wallMs: Date.now() - t0 };
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[(s.length - 1) >> 1] : NaN; };

export function summarize(games: GameOutcome[]): string {
  const n = games.length;
  const elim = games.filter((g) => g.end === 'elimination');
  const atCap = games.filter((g) => g.end !== 'elimination');
  const players = games[0]?.players ?? [];
  // A win is the other base destroyed, or more base hit points at the cap.
  const wins = [0, 1].map((f) => games.filter((g) => g.baseHp[f] > g.baseHp[1 - f]).length);
  const lines = [
    `${n} games, cap ${games[0]?.cap}`,
    `  wins: ${players[0]} ${wins[0]}, ${players[1]} ${wins[1]}, level ${n - wins[0] - wins[1]}`,
    `  base destroyed: ${elim.length}/${n} (${Math.round((100 * elim.length) / n)}%), median tick ${elim.length ? median(elim.map((g) => g.ticks)) : '-'}, range ${elim.length ? Math.min(...elim.map((g) => g.ticks)) + '-' + Math.max(...elim.map((g) => g.ticks)) : '-'}`,
    `  base destroyed by tick: ${[2000, 3000, 4000, 5000, 6000, 8000, 9000].filter((t) => t <= (games[0]?.cap ?? 0)).map((t) => `${t}:${elim.filter((g) => g.ticks <= t).length}`).join(' ')}`,
    `  at cap: decided on hp ${atCap.filter((g) => g.end === 'hp').length}, draws ${atCap.filter((g) => g.end === 'draw').length}; mean base hp at cap ${atCap.length ? Math.round(atCap.flatMap((g) => g.baseHp).reduce((a, b) => a + b, 0) / (2 * atCap.length)) : '-'}, lowest ${atCap.length ? Math.min(...atCap.flatMap((g) => g.baseHp)) : '-'}`,
    `  shots at bases per game: mean ${Math.round(games.reduce((a, g) => a + g.shotsAtBases, 0) / n)} (damage ${Math.round(games.reduce((a, g) => a + g.damageToBases, 0) / n)})`,
    `  base crystal store, median over live bases at tick: ${SAMPLES.filter((s) => s <= (games[0]?.cap ?? 0)).map((s, i) => `${s}:${median(games.flatMap((g) => (g.crystal[i] ?? []).filter((v) => v >= 0)))}`).join(' ')}`,
    `  base crystal store empty: ${(100 * games.reduce((a, g) => a + g.dryShare, 0) / n).toFixed(1)}% of 100-tick samples`,
    `  bots built per game (both sides): ${Object.entries(games.reduce((acc: Record<string, number>, g) => { for (const [k, v] of Object.entries(g.built ?? {})) acc[k] = (acc[k] ?? 0) + v; return acc; }, {})).sort().map(([k, v]) => `${k} ${(v / n).toFixed(1)}`).join(', ')}`,
    `  wall time: ${(games.reduce((a, g) => a + g.wallMs, 0) / 1000).toFixed(0)} s of play (${(games.reduce((a, g) => a + g.wallMs, 0) / n / 1000).toFixed(1)} s a game)`,
  ];
  return lines.join('\n');
}

async function main() {
  const [mapPath, gamesArg = '8', ticksArg = '6000', rulesArg = '{}', firstArg = '1', jobsArg = '1', playersArg = 'default:default', worker] = process.argv.slice(2);
  const games = Number(gamesArg), ticks = Number(ticksArg), first = Number(firstArg), jobs = Math.max(1, Number(jobsArg));
  const over = JSON.parse(rulesArg) as Record<string, unknown>;
  const players = playersArg.split(':');
  const map: MapFile = JSON.parse(readFileSync(mapPath, 'utf8'));
  const t0 = Date.now();
  let out: GameOutcome[] = [];
  if (worker === '--worker') { // one child: play every jobs-th seed, print each outcome as a JSON line
    for (let s = first; s < first + games; s += jobs) console.log(JSON.stringify(await playGame(map, s, ticks, over, players)));
    process.exit(0);
  }
  if (jobs === 1) for (let s = first; s < first + games; s++) out.push(await playGame(map, s, ticks, over, players));
  else {
    const self = fileURLToPath(import.meta.url);
    // Workers start a few seconds apart: several compiling the example programs at once can run out of memory.
    const runs = Array.from({ length: Math.min(jobs, games) }, (_x, j) => new Promise<GameOutcome[]>((resolve) => setTimeout(resolve, 4000 * j)).then(() => new Promise<GameOutcome[]>((done, fail) => {
      const p = spawn(process.execPath, ['--import', 'tsx', self, mapPath, String(games - j), ticksArg, rulesArg, String(first + j), String(jobs), playersArg, '--worker'], { stdio: ['ignore', 'pipe', 'inherit'] });
      let text = '';
      p.stdout.on('data', (b) => (text += b));
      p.on('exit', (code) => (code === 0 ? done(text.trim().split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))) : fail(new Error(`worker exited ${code}`))));
    })));
    out = (await Promise.all(runs)).flat().sort((a, b) => a.seed - b.seed);
  }
  console.log(`rules ${rulesArg} on "${map.name}", ${playersArg}`);
  console.log(summarize(out));
  console.log(`  real time: ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  process.exit(0); // the compile worker would otherwise keep the script alive
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
