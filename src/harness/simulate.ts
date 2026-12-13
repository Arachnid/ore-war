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
}
export interface SimReport {
  ticks: number; places: number[]; factions: SimFaction[];
  /** tick, then per faction: ore, fuel, bots, queue, base hp */
  timeline: { tick: number; sides: { ore: number; fuel: number; bots: number; queue: number; hp: number }[] }[];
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
  }));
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
  return { ticks: m.state.tick, places, factions, timeline };
}

/** An idle stretch shorter than this is ordinary waiting and is not reported. */
const IDLE_WORTH_SAYING = 300;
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
    if (i === 0) {
      out.push(`program trouble (ticks): ${counts(f.traps)}`);
      for (const t of f.trapSamples) out.push(`  ${t}`);
      for (const t of f.stopped) out.push(`  never ran again: ${t}`);
      if (f.logs.length) out.push(`first log lines of your units:`, ...f.logs.map((l) => `  ${l}`));
    }
  });
  out.push('--- timeline: tick | you: ore fuel bots queue base-hp | opponent: ore fuel bots queue base-hp ---');
  for (const row of r.timeline) out.push(`${row.tick} | ${row.sides.map((s) => `${s.ore} ${s.fuel} ${s.bots} ${s.queue} ${s.hp}`).join(' | ')}`);
  return out.join('\n');
}
