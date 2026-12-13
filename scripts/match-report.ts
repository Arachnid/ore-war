// Print a plain-text summary of a replay: what each faction built, lost, shot and said.
// Usage: npx tsx scripts/match-report.ts <replay.gz>
import { readFileSync } from 'node:fs';
import { placesOf, standingsText } from '../src/replay/format';
import { parseReplay } from '../src/replay/reader';
import { PRICES, addUsage, describeUsage, noUsage, usd } from '../src/harness/spend';

const r = parseReplay(readFileSync(process.argv[2]));
const F = r.header.factions;
const n = F.length;
const last = r.ticks[r.ticks.length - 1];
const owner = new Map<number, number>(), kindOf = new Map<number, number>(), progOf = new Map<number, number>();
for (const t of r.ticks) for (const u of t.units) { owner.set(u[0], u[2]); kindOf.set(u[0], u[1]); if (!progOf.has(u[0])) progOf.set(u[0], u[12]); }
const dname = (id: number) => r.designs.find((d) => d.id === id)?.name ?? '?';
const zero = () => Array.from({ length: n }, () => 0);
const dealt = Array.from({ length: n }, zero), tx = zero(), evCount: Record<string, number[]> = {};
const built: Record<string, number>[] = Array.from({ length: n }, () => ({}));
for (const [id, f] of owner) if (kindOf.get(id) === 0) { const k = dname(progOf.get(id)!); built[f][k] = (built[f][k] ?? 0) + 1; }
for (const t of r.ticks) {
  for (const s of t.shots) dealt[owner.get(s[0])!][owner.get(s[1]) ?? 0] += s[2];
  for (const x of t.tx) tx[owner.get(x[0])!]++;
  for (const e of t.ev) { (evCount[e.type] ??= zero()); if (e.faction !== undefined) evCount[e.type][e.faction]++; }
}
console.log(`ticks ${last.t}; ${r.end ? standingsText(placesOf(r.end), (f) => F[f].name).join(', ') : 'no result'}`);
let total = 0;
for (let f = 0; f < n; f++) {
  const base = last.units.find((u) => u[1] === 1 && u[2] === f);
  const bots = last.units.filter((u) => u[1] === 0 && u[2] === f);
  const wakes = r.wakes.filter((w) => w.faction === f);
  const calls = wakes.reduce((a, w) => a + (w.transcript as { content?: { type: string }[] }[]).reduce((b, m) => b + (m.content ?? []).filter((c) => c.type === 'tool_use').length, 0), 0);
  const tools: Record<string, number> = {};
  for (const w of wakes) for (const m of w.transcript as { content?: { type: string; name?: string }[] }[]) for (const c of m.content ?? []) if (c.type === 'tool_use') tools[c.name!] = (tools[c.name!] ?? 0) + 1;
  console.log(`\n== ${F[f].name} (${F[f].model}) site ${F[f].site}`);
  console.log(`   instructions: ${(F[f].instructions ?? '').slice(0, 60)}…`);
  console.log(`   base hp ${base ? base[5] : 'DESTROYED'}  ore ${base?.[7]}  crystal ${base?.[6]}  bots alive ${bots.length}`);
  console.log(`   built: ${Object.entries(built[f]).map(([k, v]) => `${k}×${v}`).join(', ')}`);
  console.log(`   damage dealt to: ${dealt[f].map((d, g) => `${F[g].name} ${d}`).join(', ')};  radio words sent ${tx[f]}`);
  console.log(`   wake-ups ${wakes.length}, skipped ${wakes.filter((w) => w.skipped).length}, tool calls ${calls}: ${Object.entries(tools).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  const used = noUsage();
  for (const w of wakes) if (w.usage) addUsage(used, w.usage);
  if (used.calls) { const cost = usd(used, PRICES[F[f].model ?? '']); if (cost !== null) total += cost; console.log(`   spend: ${describeUsage(used, cost)}`); }
  console.log(`   designs saved in match: ${r.designs.filter((d) => d.faction === f).map((d) => d.name).join(', ')}`);
  for (const w of wakes) for (const d of w.dms) console.log(`   DM @${w.tick} -> ${F[d.to].name}: ${d.text.slice(0, 300)}`);
  for (const w of wakes) if (w.skipped) console.log(`   skipped @${w.tick}: ${w.skipped.slice(0, 200)}`);
}
if (total) console.log(`\nspend on the match, at list prices: $${total.toFixed(2)}`);
console.log('\nevents by type and faction:', JSON.stringify(evCount));
