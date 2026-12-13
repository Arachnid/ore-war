// Are two bot designs a fair choice at equal ore? Lines up as many of each as a budget buys on an open field, lets
// them fight with the same plain program (shoot the enemy in range with the lowest id, else walk at the nearest), and counts who is left.
// usage: npx tsx scripts/part-duel.ts <parts-a-json> <parts-b-json> [ore=1500] [fights=20] [parts-patch-json={}] [crystal-ore=0]
//   crystal-ore: what one crystal is worth in ore when pricing a design (0, the default, leaves crystal out).
//   Parts left out of a design take FIGHTER below. parts-patch patches PARTS for the run, as scripts/outcomes.ts does:
//   npx tsx scripts/part-duel.ts '{"weapon":1}' '{"weapon":2}' 1800 8 '{"weapon":{"cost":[0,20,60]}}'
// Energy is kept out of it as far as it can be (every bot gets the biggest plant and battery): this measures ore prices only.
import { fileURLToPath } from 'node:url';
import { PARTS, designCost, designCrystal, type Parts } from '../src/config';
import { compileProgram } from '../src/bot/compile';
import { loadMap } from '../src/sim/map';
import { Match } from '../src/sim/sim';

export const FIGHTER: Parts = { drive: 2, plant: 3, battery: 3, armour: 2, weapon: 2, cargo: 0, hitch: 0, antenna: 0, sensor: 2, cpu: 1 };
const W = 44, H = 30, TICKS = 600;

const program = (range: number) => `
export function tick(): void {
  const n = scan();
  let target = 0; let nx = -1; let ny = -1;
  for (let i = 0; i < n; i++) {                       // nearest first
    if (seenKind(i) != BOT || seenFaction(i) == faction()) continue;
    if (nx < 0) { nx = seenX(i); ny = seenY(i); }
    const dx = seenX(i) - posX(), dy = seenY(i) - posY();
    // Of those in range, the lowest id: every bot that can reach it picks the same one, so fire is concentrated.
    if (dx * dx + dy * dy <= ${range * range} && (target == 0 || seenId(i) < target)) target = seenId(i);
  }
  if (target != 0) { fire(target); return; }
  const d = nx >= 0 ? pathDir(nx, ny) : pathDir(mapW() - 1 - posX(), posY());   // nobody in sight: cross the field
  if (d >= 0) move(d);
}`;

export interface DuelResult { counts: number[]; costs: number[]; left: number[]; hpLeft: number[]; winner: number; ticks: number }

/** One fight: `ore` worth of each design, side 0 on the west unless `swap`. winner is the side with more bots left when one is wiped out or time is up; -1 if level. */
/** What a design costs in ore, with each crystal it takes counted as `crystalOre` ore. */
export const priceOf = (p: Parts, crystalOre = 0): number => designCost(p) + crystalOre * designCrystal(p);

export async function partDuel(a: Parts, b: Parts, ore: number, seed: number, swap = false, crystalOre = 0): Promise<DuelResult> {
  const sides = [a, b], costs = sides.map((p) => priceOf(p, crystalOre)), counts = costs.map((c) => Math.floor(ore / c));
  const map = loadMap({ name: 'field', width: W, height: H, rows: Array.from({ length: H }, () => '.'.repeat(W)), deposits: [], sites: [] }, 0);
  const m = new Match({ map, seed, factions: [{ name: 'a', site: null }, { name: 'b', site: null }] });
  for (const f of [0, 1]) {
    const src = program(PARTS.weapon.range[sides[f].weapon]);
    const r = await compileProgram(src);
    if (!r.ok) throw new Error(r.errors);
    const id = m.registerDesign({ faction: f, name: 'side' + f, kind: 'bot', parts: sides[f], source: src, wasm: r.wasm });
    const west = (f === 0) !== swap;
    for (let i = 0; i < counts[f]; i++) {             // columns of up to 12, filling back from the front line
      const col = Math.floor(i / 18), row = 6 + (i % 18);
      m.spawn(f, id, west ? 8 - col : W - 9 + col, row);
    }
  }
  const alive = (f: number) => m.state.units.filter((u) => u.faction === f);
  let t = 0;
  while (t < TICKS && alive(0).length && alive(1).length) { m.tick(); t++; }
  const left = [0, 1].map((f) => alive(f).length);
  const hpLeft = [0, 1].map((f) => alive(f).reduce((s, u) => s + u.hp, 0));
  return { counts, costs, left, hpLeft, winner: left[0] > left[1] ? 0 : left[1] > left[0] ? 1 : -1, ticks: t };
}

/** `fights` fights, sides swapped every other one. The budget steps up by a ninth each pair of fights (ore, ore x 10/9, ...
 *  ore x 2 and round again), so that one design does not win only because the budget happens to divide by its price. */
export async function partDuels(a: Parts, b: Parts, ore: number, fights: number, crystalOre = 0): Promise<{ wins: number[]; undecided: number; results: DuelResult[] }> {
  const results: DuelResult[] = [];
  for (let i = 0; i < fights; i++) results.push(await partDuel(a, b, Math.round(ore * (1 + ((i >> 1) % 10) / 9)), 1 + (i >> 1), i % 2 === 1, crystalOre));
  return { wins: [0, 1].map((f) => results.filter((r) => r.winner === f).length), undecided: results.filter((r) => r.winner < 0).length, results };
}

async function main() {
  const [aArg, bArg, oreArg = '1500', fightsArg = '20', patchArg = '{}', crystalArg = '0'] = process.argv.slice(2);
  for (const [part, fields] of Object.entries(JSON.parse(patchArg) as Record<string, Record<string, number[]>>)) Object.assign((PARTS as unknown as Record<string, object>)[part], fields);
  const a: Parts = { ...FIGHTER, ...JSON.parse(aArg) }, b: Parts = { ...FIGHTER, ...JSON.parse(bArg) };
  const r = await partDuels(a, b, Number(oreArg), Number(fightsArg), Number(crystalArg));
  const one = r.results[0];
  console.log(`A ${aArg} at ${one.costs[0]} ore, B ${bArg} at ${one.costs[1]} ore, budgets ${oreArg} to ${2 * Number(oreArg)}: A wins ${r.wins[0]}, B wins ${r.wins[1]}, level ${r.undecided}. Mean share of bots left: A ${share(r.results, 0)}%, B ${share(r.results, 1)}%.`);
  process.exit(0); // the compile worker would otherwise keep the script alive
}
const share = (rs: DuelResult[], f: number) => Math.round((100 * rs.reduce((s, x) => s + x.left[f] / x.counts[f], 0)) / rs.length);

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
