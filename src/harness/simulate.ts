// A full match with no agent in it, for prep: the agent's starting setup (base program, blueprints and an opening
// queue) plays a whole game on a practice map against another setup, and the agent reads what happened.
// It is the same thing a one-shot match is after its one wake-up.
import { HARNESS, designCost, type Rules } from '../config';
import { loadMap } from '../sim/map';
import { Match } from '../sim/sim';
import type { MapFile } from '../sim/types';
import type { SavedDesign } from './library';

/** One side's starting setup: what an agent would have in place when its one wake-up ends. */
export interface SimSide {
  name: string;
  designs: ReadonlyMap<string, SavedDesign>;
  /** The base program, or null for a base with none. */
  base: string | null;
  blueprints: string[];
  /** Builds queued by hand at tick 0, in order. */
  opening?: { design: string; count?: number; message?: number[] }[];
}
export interface SimOptions { map: MapFile; rules?: Partial<Rules>; seed?: number; ticks?: number; /** Starting site of the first side; the other gets the next. */ site?: number }

export interface SimFaction {
  name: string; place: number; baseHp: number; eliminatedAt: number;
  ore: number; fuel: number;
  built: Record<string, number>; alive: Record<string, number>;
  lost: number; scrapped: number; taken: number; captured: number;
  /** Damage its base took, and the first tick it did. */
  baseDamage: number; firstHit: number;
  traps: Record<string, number>; trapSamples: string[]; stopped: string[];
  logs: string[];
  /** The factory standing idle (nothing queued) while the store held enough ore for the cheapest blueprint: every such
   *  tick counted in `ticks`, and the longest unbroken stretch with the stores as they were through it. Null for a
   *  base with no blueprints, which cannot build for itself. */
  idle: { ticks: number; from: number; to: number; ore: number; fuelMin: number; fuelMax: number } | null;
  /** Its bots by the design they ran when last seen: how many there were, how much of their time they had no power
   *  (tank empty and nothing in the capacitor), and how many stood in one cell for a long stretch while they had power. */
  bots: Record<string, SimDesign>;
  /** Ticks the base's fuel store was nearly empty (under `STORE_LOW`), and the first of them (-1: never). */
  fuelLow: { ticks: number; first: number };
}
export interface SimDesign {
  count: number; botTicks: number; dryTicks: number; firstDry: number;
  /** Bots that stood `STILL_WORTH_SAYING` ticks or more in one cell with power, and the longest such stand. */
  still: number; longest: number; longestFrom: number; longestAt: [number, number]; longestDocked: boolean;
}
export interface SimReport {
  ticks: number; places: number[]; factions: SimFaction[];
  /** tick, then per faction: ore, fuel, bots, queue, base hp */
  timeline: { tick: number; sides: { ore: number; fuel: number; bots: number; queue: number; hp: number }[] }[];
  /** Deposits that reached nothing, in the order they first did: ore is gone for good, a fuel well refills. `dryTicks`
   *  is how long a well then stood at nothing in all. */
  exhausted: { x: number; y: number; kind: 'ore' | 'fuel'; tick: number; dryTicks: number }[];
}

/** Put a side's setup into a match. Returns what is wrong with it, or null. */
function install(m: Match, faction: number, side: SimSide): string | null {
  const ids = new Map<string, number>();
  const idOf = (name: string, kind: 'bot' | 'base'): number | string => {
    const d = side.designs.get(name);
    if (!d) return `no design named "${name}"`;
    if (d.kind !== kind) return `"${name}" is a ${d.kind} design; this needs a ${kind} design`;
    if (!ids.has(name)) ids.set(name, m.registerDesign({ faction, name: d.name, kind: d.kind, parts: d.parts, source: d.source, wasm: d.wasm }));
    return ids.get(name)!;
  };
  const prints: number[] = [];
  for (const name of side.blueprints) { const id = idOf(name, 'bot'); if (typeof id === 'string') return `blueprints: ${id}`; prints.push(id); }
  if (side.base !== null) {
    const id = idOf(side.base, 'base');
    if (typeof id === 'string') return id;
    const r = m.apply([{ t: 'baseProgram', faction, designId: id, blueprints: prints }])[0];
    if (!r.ok) return r.error ?? 'the base program was refused';
  }
  for (const o of side.opening ?? []) {
    const id = idOf(o.design, 'bot');
    if (typeof id === 'string') return `opening: ${id}`;
    for (let i = 0; i < (o.count ?? 1); i++) {
      const r = m.apply([{ t: 'build', faction, designId: id, ...(o.message ? { message: o.message } : {}) }])[0];
      if (!r.ok) return `opening: ${r.error}`;
    }
  }
  return null;
}

const bump = (r: Record<string, number>, k: string) => { r[k] = (r[k] ?? 0) + 1; };

/** Play two setups against each other to the end, with nobody awake. Deterministic for a given seed. */
export function simulateMatch(sides: [SimSide, SimSide], o: SimOptions): SimReport | { error: string } {
  const S = HARNESS.simulate;
  const ticks = Math.max(1, Math.min(o.ticks ?? o.rules?.tickCap ?? S.defaultTicks, S.maxTicks));
  const site = o.site ?? 0;
  if (site !== 0 && site !== 1) return { error: 'site must be 0 or 1' };
  const m = new Match({ map: loadMap(o.map, 2), seed: o.seed ?? 1, rules: { ...o.rules, tickCap: ticks }, factions: sides.map((s, i) => ({ name: s.name, site: i === 0 ? site : 1 - site })) });
  for (let i = 0; i < 2; i++) { const bad = install(m, i, sides[i]); if (bad) return { error: `${i === 0 ? 'your setup' : 'the opponent\'s setup'}: ${bad}` }; }

  const baseIds = m.state.factions.map((f) => f.baseId);
  const factions: SimFaction[] = sides.map((s) => ({
    name: s.name, place: 0, baseHp: 0, eliminatedAt: -1, ore: 0, fuel: 0, built: {}, alive: {}, lost: 0, scrapped: 0, taken: 0, captured: 0,
    baseDamage: 0, firstHit: -1, traps: {}, trapSamples: [], stopped: [], logs: [],
    idle: s.blueprints.length ? { ticks: 0, from: 0, to: 0, ore: 0, fuelMin: 0, fuelMax: 0 } : null,
    bots: {}, fuelLow: { ticks: 0, first: -1 },
  }));
  // Every bot ever seen: where it stands and since when (with power), and its longest stand.
  interface Track { faction: number; design: string; x: number; y: number; since: number; ticks: number; dry: number; firstDry: number; longest: number; from: number; at: [number, number]; docked: boolean }
  const tracks = new Map<number, Track>();
  const kinds = new Map(o.map.deposits.map((d) => [`${d.x},${d.y}`, d.kind]));
  const exhausted: SimReport['exhausted'] = [];
  const watch = () => {
    const t = m.state.tick;
    m.state.factions.forEach((fs, i) => { const b = m.unit(fs.baseId); if (b && b.fuel < STORE_LOW) { if (factions[i].fuelLow.first < 0) factions[i].fuelLow.first = t; factions[i].fuelLow.ticks++; } });
    for (const u of m.state.units) {
      if (u.kind !== 'bot') continue;
      let k = tracks.get(u.id);
      if (!k) tracks.set(u.id, k = { faction: u.faction, design: '?', x: u.x, y: u.y, since: t, ticks: 0, dry: 0, firstDry: -1, longest: 0, from: t, at: [u.x, u.y], docked: false });
      k.faction = u.faction; k.design = m.designs[u.programDesign]?.name ?? '?'; k.ticks++;
      const powerless = u.fuel <= 0 && u.energy <= 0;
      if (powerless) { k.dry++; if (k.firstDry < 0) k.firstDry = t; }
      // A bot with no power stands because it must; only standing with power is worth pointing at.
      if (powerless || u.x !== k.x || u.y !== k.y) { k.x = u.x; k.y = u.y; k.since = t; }
      else if (t - k.since > k.longest) {
        const b = m.unit(m.state.factions[u.faction].baseId);
        k.longest = t - k.since; k.from = k.since; k.at = [u.x, u.y]; k.docked = !!b && Math.max(Math.abs(b.x - u.x), Math.abs(b.y - u.y)) <= 1;
      }
    }
    for (const d of exhausted) if (d.kind === 'fuel' && (m.state.deposits.find((p) => p.x === d.x && p.y === d.y)?.amount ?? 1) <= 0) d.dryTicks++;
  };
  // What the cheapest blueprint costs each side, and the idle stretch each is in now (from < 0: none).
  const cheapest = sides.map((s) => Math.min(...s.blueprints.map((n) => { const d = s.designs.get(n); return d?.parts ? designCost(d.parts) : Infinity; })));
  const run = sides.map(() => ({ from: -1, fuelMin: 0, fuelMax: 0 }));
  const idleCheck = () => m.state.factions.forEach((fs, i) => {
    const f = factions[i], b = m.unit(fs.baseId), r = run[i];
    if (!f.idle) return;
    if (!b || fs.queue.length || b.ore < cheapest[i]) { r.from = -1; return; }
    const t = m.state.tick;
    if (r.from < 0) { r.from = t; r.fuelMin = r.fuelMax = b.fuel; }
    r.fuelMin = Math.min(r.fuelMin, b.fuel); r.fuelMax = Math.max(r.fuelMax, b.fuel);
    f.idle.ticks++;
    if (t - r.from >= f.idle.to - f.idle.from) f.idle = { ticks: f.idle.ticks, from: r.from, to: t + 1, ore: b.ore, fuelMin: r.fuelMin, fuelMax: r.fuelMax };
  });
  const timeline: SimReport['timeline'] = [];
  const every = Math.max(1, Math.ceil(ticks / S.timelineRows));
  const sample = () => timeline.push({ tick: m.state.tick, sides: m.state.factions.map((f, i) => {
    const b = m.unit(f.baseId);
    return { ore: b?.ore ?? 0, fuel: b?.fuel ?? 0, bots: m.state.units.filter((u) => u.kind === 'bot' && u.faction === i).length, queue: f.queue.length, hp: Math.max(0, b?.hp ?? 0) };
  }) });
  const nameOf = (id: number): string => { const u = m.unit(id); return u ? (u.kind === 'base' ? 'base' : m.designs[u.programDesign]?.name ?? '?') : '?'; };
  /** The faction a unit belonged to when it was last seen alive, for attributing a tick's records. */
  const owner = new Map<number, number>();

  while (!m.finished()) {
    if (m.state.tick % every === 0) sample();
    idleCheck();
    for (const u of m.state.units) owner.set(u.id, u.faction);
    const names = new Map<number, string>();
    for (const u of m.state.units) names.set(u.id, nameOf(u.id));
    const rec = m.tick();
    for (const e of rec.ev) {
      const f = e.faction === undefined ? undefined : factions[e.faction];
      if (!f) continue;
      if (e.type === 'built') bump(f.built, m.designs[e.designId!]?.name ?? '?');
      else if (e.type === 'died') f.lost++;
      else if (e.type === 'scrapped') f.scrapped++;
      else if (e.type === 'flashed' && e.from !== undefined && e.from !== e.faction) { f.taken++; factions[e.from].lost++; }
      else if (e.type === 'consumed' && e.from !== undefined) { f.captured++; factions[e.from].lost++; }
      else if (e.type === 'delivered') f.captured++;
    }
    for (const [x, y, amount] of rec.deposits) {
      if (amount <= 0 && !exhausted.some((d) => d.x === x && d.y === y)) exhausted.push({ x, y, kind: kinds.get(`${x},${y}`) ?? 'ore', tick: rec.t, dryTicks: 0 });
    }
    watch();
    for (const [, to, dmg] of rec.shots) {
      const fi = baseIds.indexOf(to);
      if (fi < 0) continue;
      factions[fi].baseDamage += dmg;
      if (factions[fi].firstHit < 0) factions[fi].firstHit = rec.t;
    }
    for (const [id, why] of rec.traps) {
      const fi = owner.get(id) ?? m.unit(id)?.faction;   // a bot built this tick was not there before it
      if (fi === undefined) continue;
      const f = factions[fi], who = names.get(id) ?? nameOf(id);
      const kind = why === 'budget' ? 'ran out of steps' : why.startsWith('stopped for good') ? 'stopped for good' : 'trapped';
      bump(f.traps, `${who}: ${kind}`);
      if (why !== 'budget' && f.trapSamples.length < S.samples) f.trapSamples.push(`t${rec.t} ${who} (unit ${id}): ${why}`);
    }
    for (const [id, text] of rec.logs) {
      const fi = owner.get(id) ?? m.unit(id)?.faction;
      if (fi !== undefined && factions[fi].logs.length < S.logLines) factions[fi].logs.push(`t${rec.t} ${names.get(id) ?? nameOf(id)} (unit ${id}): ${text}`);
    }
  }
  sample();
  const places = m.placings();
  m.state.factions.forEach((fs, i) => {
    const f = factions[i], b = m.unit(fs.baseId);
    f.place = places[i]; f.baseHp = Math.max(0, b?.hp ?? 0); f.eliminatedAt = fs.eliminatedAt; f.ore = b?.ore ?? 0; f.fuel = b?.fuel ?? 0;
    for (const u of m.state.units) {
      if (u.kind !== 'bot' || u.faction !== i) continue;
      bump(f.alive, m.designs[u.programDesign]?.name ?? '?');
      const dead = m.programStopped(u.id);
      if (dead && f.stopped.length < S.samples) f.stopped.push(`${m.designs[u.programDesign]?.name ?? '?'} (unit ${u.id}): ${dead}`);
    }
  });
  for (const k of tracks.values()) {
    const d = (factions[k.faction].bots[k.design] ??= { count: 0, botTicks: 0, dryTicks: 0, firstDry: -1, still: 0, longest: 0, longestFrom: 0, longestAt: [0, 0], longestDocked: false });
    d.count++; d.botTicks += k.ticks; d.dryTicks += k.dry;
    if (k.firstDry >= 0 && (d.firstDry < 0 || k.firstDry < d.firstDry)) d.firstDry = k.firstDry;
    if (k.longest >= STILL_WORTH_SAYING) d.still++;
    if (k.longest > d.longest) { d.longest = k.longest; d.longestFrom = k.from; d.longestAt = k.at; d.longestDocked = k.docked; }
  }
  return { ticks: m.state.tick, places, factions, timeline, exhausted };
}

/** An idle stretch shorter than this is ordinary waiting and is not reported. */
const IDLE_WORTH_SAYING = 300;
/** A bot that stands this long in one cell, with power, is counted as standing still. */
const STILL_WORTH_SAYING = 300;
/** A base fuel store under this cannot fill the smallest tank. */
const STORE_LOW = 20;
const MOST_EXHAUSTED = 12;
const counts = (r: Record<string, number>): string => Object.entries(r).map(([k, n]) => `${n} ${k}`).join(', ') || 'none';

/** The report as the agent reads it. `you` is faction 0. */
export function describeSimulation(r: SimReport): string {
  const [me, them] = r.factions;
  const out: string[] = [];
  const result = r.places[0] === r.places[1] ? `DRAW: both bases stand with ${me.baseHp === them.baseHp ? 'equal' : 'the same'} hit points`
    : r.places[0] < r.places[1] ? (them.eliminatedAt >= 0 ? `YOU WON: the opponent's base fell at tick ${them.eliminatedAt}` : 'YOU WON on base hit points at the tick cap')
      : me.eliminatedAt >= 0 ? `YOU LOST: your base fell at tick ${me.eliminatedAt}` : 'YOU LOST on base hit points at the tick cap';
  out.push(`${result}. The match ran ${r.ticks} ticks.`);
  r.factions.forEach((f, i) => {
    out.push(`--- ${i === 0 ? 'you' : 'opponent'} (${f.name}) ---`);
    out.push(`base ${f.baseHp} hp${f.baseDamage ? `, took ${f.baseDamage} damage, first hit at tick ${f.firstHit}` : ', never hit'}; stores at the end: ${f.ore} ore, ${f.fuel} fuel`);
    out.push(`built: ${counts(f.built)}`);
    if (f.idle && f.idle.to - f.idle.from >= IDLE_WORTH_SAYING) out.push(`FACTORY IDLE: nothing was queued from tick ${f.idle.from} to tick ${f.idle.to} (${f.idle.to - f.idle.from} ticks) though the store held enough ore for the cheapest blueprint all that time (${f.idle.ore} ore at the end of it; fuel in store between ${f.idle.fuelMin} and ${f.idle.fuelMax}). Idle with ore to spend for ${f.idle.ticks} of the match's ${r.ticks} ticks in all. Ore in the store at the cap counts for nothing.`);
    out.push(`alive at the end: ${counts(f.alive)}; destroyed or taken: ${f.lost}; scrapped: ${f.scrapped}; enemy bots flashed: ${f.taken}; wrecks and dry bots hauled in: ${f.captured}`);
    if (f.fuelLow.ticks) out.push(`FUEL STORE NEARLY EMPTY (under ${STORE_LOW}) for ${f.fuelLow.ticks} of ${r.ticks} ticks, first at tick ${f.fuelLow.first}: a new bot's tank is filled from the store, and nothing docked can refuel.`);
    if (i === 0) {
      const rows = Object.entries(f.bots);
      if (rows.length) out.push('your bots by design (the program each ran when last seen): how many | share of their time with no power (tank empty, capacitor empty: cannot move, shoot or transmit) | how many stood in one cell for 300 ticks or more while they had power. A guard at its post is meant to stand; a miner or a fighter that stands is waiting for something or stuck.');
      for (const [name, d] of rows) {
        const dry = d.dryTicks ? `no power ${Math.max(1, Math.round((d.dryTicks * 100) / d.botTicks))}% of the time (${d.dryTicks} bot-ticks, first at tick ${d.firstDry})` : 'never without power';
        const still = d.still ? `${d.still} stood still, the longest ${d.longest} ticks from tick ${d.longestFrom} at (${d.longestAt[0]},${d.longestAt[1]})${d.longestDocked ? ', beside your base' : ''}` : 'none stood still';
        out.push(`  ${name}: ${d.count} | ${dry} | ${still}`);
      }
      out.push(`program trouble (ticks): ${counts(f.traps)}`);
      for (const t of f.trapSamples) out.push(`  ${t}`);
      for (const t of f.stopped) out.push(`  never ran again: ${t}`);
      if (f.logs.length) out.push(`first log lines of your units:`, ...f.logs.map((l) => `  ${l}`));
    }
  });
  if (r.exhausted.length) {
    out.push(`--- deposits that ran out (${r.exhausted.length}): ore is gone for good; a fuel well refills slowly, and its ticks at nothing are how long bots found it empty ---`);
    for (const d of r.exhausted.slice(0, MOST_EXHAUSTED)) out.push(`  ${d.kind} at (${d.x},${d.y}): first empty at tick ${d.tick}${d.kind === 'fuel' ? `, empty for ${d.dryTicks} ticks in all` : ''}`);
    if (r.exhausted.length > MOST_EXHAUSTED) out.push(`  … and ${r.exhausted.length - MOST_EXHAUSTED} more`);
  }
  out.push('--- timeline: tick | you: ore fuel bots queue base-hp | opponent: ore fuel bots queue base-hp ---');
  for (const row of r.timeline) out.push(`${row.tick} | ${row.sides.map((s) => `${s.ore} ${s.fuel} ${s.bots} ${s.queue} ${s.hp}`).join(' | ')}`);
  return out.join('\n');
}
