// A full match with no agent in it, for prep: the agent's starting setup (base program, blueprints and an opening
// queue) plays a whole game on a practice map against another setup, and the agent reads what happened.
// It is the same thing a one-shot match is after its one wake-up. What the agent reads is the whole game as a woken
// agent would have seen it: every wake-up report it would have been given (src/harness/updates.ts).
import { HARNESS, RULES, type Rules } from '../config';
import { stopText, trapText } from '../bot/srcmap';
import { loadMap } from '../sim/map';
import { Match } from '../sim/sim';
import type { MapFile, TickRecord } from '../sim/types';
import { REPLAY_VERSION, type Replay } from '../replay/format';
import type { SavedDesign } from './library';
import { FactionView } from './observe';
import { UPDATES_KEY, UpdateLog } from './updates';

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
export interface SimOptions {
  map: MapFile; rules?: Partial<Rules>; seed?: number; ticks?: number;
  /** Starting site of the first side; the other gets the other. */
  site?: number;
  /** Whose view the turn updates are told from: 0 (default) the first side, 1 the second. False: none are kept,
   *  which is quicker when only the result is wanted (a series). */
  viewer?: 0 | 1 | false;
  /** The longest a game may be. Default: what an agent's practice match is held to (HARNESS.simulate.maxTicks). */
  maxTicks?: number;
  /** Keep the match to be studied afterwards (SimReport.kept): every tick's record, with what each unit asked for and
   *  what came of it (Match.recordActions), and the viewer's whole wake-up report at each wake interval. A dev box
   *  saves it (src/devbox/sims.ts) so that an agent can ask about the match without playing it again. */
  keep?: boolean;
}

/** The example setup as a side starting at `site`: the example `foreman` base program with the example bots, and a
 *  relay sent out a few steps towards the middle of the map, as the example base expects. */
export function exampleSide(designs: ReadonlyMap<string, SavedDesign>, blueprints: string[], map: MapFile, site: number): Omit<SimSide, 'name'> {
  const home = map.sites[site] ?? map.sites[0];
  return { designs, base: 'foreman', blueprints, opening: [{ design: 'relay', message: relayPost(home, map) }] };
}

/** Where the example relay goes: four steps from home towards the middle of the map on each axis. The middle of a
 *  map with an even side lies between two cells, so a base on either of them steps away from its own one: comparing
 *  with `width >> 1` instead sent a base one cell above the middle line down and its half-turn twin nowhere. */
export function relayPost(home: { x: number; y: number }, map: { width: number; height: number }): [number, number] {
  const step = (from: number, size: number) => from + Math.sign(size - 1 - 2 * from) * 4;
  return [step(home.x, map.width), step(home.y, map.height)];
}

export interface SimFaction {
  name: string; place: number; baseHp: number; eliminatedAt: number;
  /** Ore value of other factions' bots this one destroyed: the tiebreak at the cap after base hit points. */
  valueDestroyed: number;
  ore: number; crystal: number;
  built: Record<string, number>; alive: Record<string, number>;
  lost: number; scrapped: number; taken: number; captured: number;
  /** Damage its base took, and the first tick it did. */
  baseDamage: number; firstHit: number;
  /** Program runs cut short, by design, kind and where (when the line is known): "raider: ran out of steps at
   *  bots/raider.ts:84". */
  traps: Record<string, number>; trapSamples: string[]; stopped: string[];
  /** The same stops, for those whose line is known, as data: most first. */
  stops: StopCount[];
  /** The most steps one run of a design's program used, by design ("base" for the base's program). */
  maxSteps: Record<string, number>;
  logs: string[];
  /** Shots its bots ordered that never went off, by design: out of range, or with a wall in the way. */
  misfires: Record<string, number>;
}
/** Program runs of one design that stopped the same way on the same line of its source, over a whole match. kind:
 *  'budget' ran out of steps, 'trap' trapped, 'stopped' stopped for good. inCall: the steps ran out inside a call
 *  made on that line. first: the first tick it happened. */
export interface StopCount { design: string; file?: string; kind: 'budget' | 'trap' | 'stopped'; line: number; inCall?: boolean; n: number; first: number }

export interface SimReport {
  ticks: number; places: number[]; factions: SimFaction[];
  /** The interval a woken agent's reports come at. */
  wakeInterval: number;
  /** The first side's turn updates, at the wake interval and at each longer interval on offer, shortest first. */
  updates: { every: number; text: string[] }[];
  /** With SimOptions.keep: the match as a replay (no programs' wasm, memory or hashes: it is read, never re-run), and
   *  the viewer's full wake-up report at each wake interval and at the end. */
  kept?: { replay: Replay; reports: { tick: number; text: string; map: string[] }[] };
}

/** Put a side's setup into a match. Returns what is wrong with it, or null. */
function install(m: Match, faction: number, side: SimSide): string | null {
  const ids = new Map<string, number>();
  const idOf = (name: string, kind: 'bot' | 'base'): number | string => {
    const d = side.designs.get(name);
    if (!d) return `no design named "${name}"`;
    if (d.kind !== kind) return `"${name}" is a ${d.kind} design; this needs a ${kind} design`;
    if (!ids.has(name)) ids.set(name, m.registerDesign({ faction, name: d.name, kind: d.kind, parts: d.parts, source: d.source, wasm: d.wasm, ...(d.origin ? { file: d.origin.path } : {}) }));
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
  const ticks = Math.max(1, Math.min(o.ticks ?? o.rules?.tickCap ?? RULES.tickCap, o.maxTicks ?? S.maxTicks));
  const site = o.site ?? 0;
  if (site !== 0 && site !== 1) return { error: 'site must be 0 or 1' };
  const m = new Match({ map: loadMap(o.map, 2), seed: o.seed ?? 1, rules: { ...o.rules, tickCap: ticks }, factions: sides.map((s, i) => ({ name: s.name, site: i === 0 ? site : 1 - site })) });
  for (let i = 0; i < 2; i++) { const bad = install(m, i, sides[i]); if (bad) return { error: `${i === 0 ? 'your setup' : 'the opponent\'s setup'}: ${bad}` }; }
  const kept: TickRecord[] | null = o.keep ? [] : null;
  if (kept) m.recordActions = true;

  const baseIds = m.state.factions.map((f) => f.baseId);
  const factions: SimFaction[] = sides.map((s) => ({
    name: s.name, place: 0, baseHp: 0, eliminatedAt: -1, valueDestroyed: 0, ore: 0, crystal: 0, built: {}, alive: {}, lost: 0, scrapped: 0, taken: 0, captured: 0,
    baseDamage: 0, firstHit: -1, traps: {}, trapSamples: [], stopped: [], stops: [], maxSteps: {}, logs: [], misfires: {},
  }));
  // The first side's view of the match, kept as a woken match keeps it, and its turn updates at each interval.
  const view = o.viewer === false ? null : new FactionView(o.viewer ?? 0);
  const logs = view ? S.updateEvery.map((k, i) => new UpdateLog(view, k * m.rules.wakeInterval, !!kept && i === 0)) : [];
  const nameOf = (id: number): string => { const u = m.unit(id); return u ? (u.kind === 'base' ? 'base' : m.designs[u.programDesign]?.name ?? '?') : '?'; };
  const fileOf = (id: number): string | undefined => { const u = m.unit(id); return u ? m.designs[u.programDesign]?.file : undefined; };
  const stops = factions.map(() => new Map<string, StopCount>());
  /** The faction a unit belonged to when it was last seen alive, for attributing a tick's records. */
  const owner = new Map<number, number>();
  // Test match 3: Gemini's defenders fired from 3 cells with 2-cell guns all match long, and play drops such orders without a word.
  m.missed = (id, why) => { const u = m.unit(id); if (u) bump(factions[u.faction].misfires, `${nameOf(id)}: ${why === 'range' ? 'out of range' : 'wall in the way'}`); };

  while (!m.finished()) {
    for (const l of logs) l.step(m);
    for (const u of m.state.units) owner.set(u.id, u.faction);
    const names = new Map<number, string>(), files = new Map<number, string | undefined>();
    for (const u of m.state.units) { names.set(u.id, nameOf(u.id)); files.set(u.id, fileOf(u.id)); }
    const heardBefore = m.state.factions.map((f) => f.logs.length);
    const rec = m.tick();
    kept?.push(rec);
    view?.track(m);
    for (const e of rec.ev) {
      const f = e.faction === undefined ? undefined : factions[e.faction];
      if (!f) continue;
      if (e.type === 'built') bump(f.built, m.designs[e.designId!]?.name ?? '?');
      else if (e.type === 'died') f.lost++;
      else if (e.type === 'scrapped') f.scrapped++;
      else if (e.type === 'flashed' && e.from !== undefined && e.from !== e.faction) { f.taken++; factions[e.from].lost++; }
      else if (e.type === 'delivered') f.captured++;
    }
    for (const [, to, dmg] of rec.shots) {
      const fi = baseIds.indexOf(to);
      if (fi < 0) continue;
      factions[fi].baseDamage += dmg;
      if (factions[fi].firstHit < 0) factions[fi].firstHit = rec.t;
    }
    for (const [id, why, line, inCall] of rec.traps) {
      const fi = owner.get(id) ?? m.unit(id)?.faction;   // a bot built this tick was not there before it
      if (fi === undefined) continue;
      const f = factions[fi], who = names.get(id) ?? nameOf(id), file = files.has(id) ? files.get(id) : fileOf(id);
      const kind = why === 'budget' ? 'budget' : why.startsWith('stopped for good') ? 'stopped' : 'trap';
      const where = line ? ` ${stopText({ line, inCall: !!inCall }, file)}` : '';
      bump(f.traps, `${who}: ${kind === 'budget' ? 'ran out of steps' : kind === 'stopped' ? 'stopped for good' : 'trapped'}${where}`);
      if (why !== 'budget' && f.trapSamples.length < S.samples) f.trapSamples.push(`t${rec.t} ${who} (unit ${id}): ${trapText(why, line ? { line, inCall: !!inCall } : undefined, file)}`);
      if (line) {
        const key = `${who}\0${kind}\0${line}\0${inCall ? 1 : 0}`, had = stops[fi].get(key);
        if (had) had.n++;
        else stops[fi].set(key, { design: who, ...(file ? { file } : {}), kind, line, ...(inCall ? { inCall: true } : {}), n: 1, first: rec.t });
      }
    }
    for (const [id, n] of rec.steps) {
      const fi = owner.get(id) ?? m.unit(id)?.faction;
      if (fi === undefined) continue;
      const who = names.get(id) ?? nameOf(id), most = factions[fi].maxSteps;
      if (n > (most[who] ?? -1)) most[who] = n;
    }
    // Lines that reached the faction's side are in its turn updates. The rest were written out of radio contact:
    // no report carries them, so the first few are kept for the agent to debug by.
    const heard = m.state.factions.map((f, i) => f.logs.slice(heardBefore[i]).map((l) => `${l.id}:${l.text}`));
    for (const [id, text] of rec.logs) {
      const fi = owner.get(id) ?? m.unit(id)?.faction;
      if (fi === undefined) continue;
      const at = heard[fi].indexOf(`${id}:${text}`);
      if (at >= 0) heard[fi].splice(at, 1);
      else if (factions[fi].logs.length < S.logLines) factions[fi].logs.push(`t${rec.t} ${names.get(id) ?? nameOf(id)} (unit ${id}): ${text}`);
    }
  }
  for (const l of logs) l.step(m, true);
  const places = m.placings();
  m.state.factions.forEach((fs, i) => {
    const f = factions[i], b = m.unit(fs.baseId);
    f.stops = [...stops[i].values()].sort((x, y) => y.n - x.n || x.first - y.first);
    f.place = places[i]; f.baseHp = Math.max(0, b?.hp ?? 0); f.eliminatedAt = fs.eliminatedAt; f.valueDestroyed = fs.botValueDestroyed ?? 0; f.ore = b?.ore ?? 0; f.crystal = b?.crystal ?? 0;
    for (const u of m.state.units) {
      if (u.kind !== 'bot' || u.faction !== i) continue;
      bump(f.alive, m.designs[u.programDesign]?.name ?? '?');
      const dead = m.programStopped(u.id);
      if (dead && f.stopped.length < S.samples) f.stopped.push(`${m.designs[u.programDesign]?.name ?? '?'} (unit ${u.id}): ${dead}`);
    }
  });
  const report: SimReport = { ticks: m.state.tick, places, factions, wakeInterval: m.rules.wakeInterval, updates: logs.map((l) => ({ every: l.every, text: l.updates })) };
  if (kept) report.kept = { replay: keptReplay(m, o, sides, site, kept), reports: logs[0]?.full ?? [] };
  return report;
}

/** A kept match as a replay, which the match record and the analyst read (src/harness/record.ts). */
function keptReplay(m: Match, o: SimOptions, sides: [SimSide, SimSide], site: number, ticks: TickRecord[]): Replay {
  return {
    header: { k: 'header', version: REPLAY_VERSION, map: o.map, seed: o.seed ?? 1, rules: m.rules, parts: m.parts, factions: sides.map((s, i) => ({ name: s.name, site: i === 0 ? site : 1 - site, model: '' })) },
    designs: m.designs.map((d, id) => ({ k: 'design', id, faction: d.faction, name: d.name, kind: d.kind, parts: d.parts, source: '', wasm: '', ...(d.file ? { origin: { commit: '', path: d.file, blob: '' } } : {}) })),
    cmds: [], wakes: [], mems: [], hashes: [], styles: [],
    ticks: ticks.map((t) => ({ k: 'tick', ...t })),
    end: { k: 'end', tick: m.state.tick, ranking: m.ranking(), places: m.placings() },
  };
}

const counts = (r: Record<string, number>): string => Object.entries(r).map(([k, n]) => `${n} ${k}`).join(', ') || 'none';

/** The updates the agent is shown: at the interval asked for (or the next longer one on offer), else at the shortest
 *  interval at which the whole game fits in `chars`. `cut` says how many were left off the end for want of room. */
export function chooseUpdates(r: SimReport, o: { every?: number; chars?: number } = {}): { every: number; text: string; cut: number } {
  const room = o.chars ?? HARNESS.simulate.recordChars;
  const size = (u: { text: string[] }) => u.text.reduce((n, t) => n + t.length + 2, 0);
  const last = r.updates[r.updates.length - 1];
  const u = o.every !== undefined ? r.updates.find((x) => x.every >= o.every!) ?? last : r.updates.find((x) => size(x) <= room) ?? last;
  const shown: string[] = [];
  let used = 0;
  for (const t of u.text) { if (shown.length && used + t.length + 2 > room) break; shown.push(t); used += t.length + 2; }
  return { every: u.every, text: shown.join('\n\n'), cut: u.text.length - shown.length };
}

/** Who won and how, and how long the match ran: "YOU WON: the opponent's base fell at tick 2210. The match ran 2211 ticks." */
export function resultLine(r: Pick<SimReport, 'places' | 'factions' | 'ticks'>): string {
  const [me, them] = r.factions;
  const result = r.places[0] === r.places[1] ? `DRAW: both bases stand with ${me.baseHp === them.baseHp ? 'equal' : 'the same'} hit points`
    : r.places[0] < r.places[1] ? (them.eliminatedAt >= 0 ? `YOU WON: the opponent's base fell at tick ${them.eliminatedAt}` : 'YOU WON on base hit points at the tick cap')
      : me.eliminatedAt >= 0 ? `YOU LOST: your base fell at tick ${me.eliminatedAt}` : 'YOU LOST on base hit points at the tick cap';
  return `${result}. The match ran ${r.ticks} ticks.`;
}

/** The report as the agent reads it. `you` is faction 0. The agent's own side is told as turn updates; the opponent's,
 *  which no report of its own would show it, as totals. */
export function describeSimulation(r: SimReport, o: { every?: number; chars?: number } = {}): string {
  const [me, them] = r.factions;
  const out: string[] = [];
  out.push(resultLine(r));
  out.push(`--- opponent (${them.name}), the truth at the end ---`);
  out.push(`base ${them.baseHp} hp${them.baseDamage ? `, took ${them.baseDamage} damage, first hit at tick ${them.firstHit}` : ', never hit'}; stores at the end: ${them.ore} ore, ${them.crystal} crystal`);
  out.push(`built: ${counts(them.built)}`);
  out.push(`alive at the end: ${counts(them.alive)}; destroyed or taken: ${them.lost}; scrapped: ${them.scrapped}; enemy bots flashed: ${them.taken}; wrecks hauled in: ${them.captured}`);
  out.push('--- your programs ---');
  out.push(`program trouble (ticks): ${counts(me.traps)}`);
  for (const t of me.trapSamples) out.push(`  ${t}`);
  for (const t of me.stopped) out.push(`  never ran again: ${t}`);
  if (Object.keys(me.misfires).length) out.push(`shots ordered that never went off (no damage, no energy spent; check the range with weaponRange() and the line of sight): ${counts(me.misfires)}`);
  if (me.logs.length) out.push(`first log lines your bots wrote out of radio contact (these reach no report; the lines of your base and of bots in contact are in the updates below):`, ...me.logs.map((l) => `  ${l}`));
  const u = chooseUpdates(r, o);
  out.push(`--- the match as your wake-up reports would have shown it, one update every ${u.every} ticks${u.every === r.wakeInterval ? '' : ` (a woken agent gets one every ${r.wakeInterval})`} ---`);
  out.push(UPDATES_KEY + (u.every === r.wakeInterval ? '' : ` Each update covers everything since the one before. This is the shortest interval at which the whole match fits here${o.every === undefined ? '' : ', or the one you asked for'}.`));
  out.push(u.text);
  if (u.cut) out.push(`… ${u.cut} later update(s) do not fit here. Ask for a longer interval with updates_every, or play fewer ticks.`);
  return out.join('\n');
}
