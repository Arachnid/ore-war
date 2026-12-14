// What an agent is shown at a wake-up: only what its base and linked units know.
// Nothing here may read the true state of a unit that is out of contact.
import { PNG } from 'pngjs';
import { HARNESS } from '../config';
import { COLOURS, FACTION_COLOURS, FACTION_COLOUR_NAMES } from '../palette';
import type { Match } from '../sim/sim';
import type { EnemyRow, OwnRow, Remembered } from '../sim/types';
import { KIND, visibleFrom, type Seen } from '../sim/vision';
import { planText, type WakePlan } from './wakes';
import type { Library } from './library';

export type { EnemyRow, OwnRow };
export interface ObsData {
  ore: number; crystal: number; hp: number; queue: number;
  own: OwnRow[];
  enemies: { id: number; faction: number; kind: 'bot' | 'base'; x: number; y: number; hp: number }[];
  /** Other factions' units not in sight now, where and when they were last seen. */
  lastSeen?: EnemyRow[];
  base?: { id: number; x: number; y: number };
  map?: { width: number; height: number };
  /** Names of the other factions still in the match. */
  others?: string[];
}
/** One part of a report, by what it is about. The text of a report is its parts, in order, with a blank line between. */
export interface ReportPart { key: 'head' | 'alarm' | 'budget' | 'factions' | 'base' | 'queue' | 'linked' | 'lost' | 'foes' | 'lastseen' | 'wrecks' | 'deposits' | 'map' | 'events' | 'combat' | 'radio' | 'logs' | 'captures' | 'dms' | 'notes' | 'warnings'; text: string }
export interface Observation {
  tick: number; text: string; png?: Uint8Array; data: ObsData; parts?: ReportPart[];
  /** Tokens the agent may still spend in this match, when it has a budget. */
  tokensLeft?: number;
}

/** One faction's memory of the match, kept by the harness between wake-ups. */
export class FactionView {
  readonly deposits = new Map<number, Remembered>();
  /** Own bots believed alive: where and when each was last in contact. */
  readonly own = new Map<number, OwnRow>();
  /** Other factions' units, where and when last seen (those in sight now included). */
  readonly enemies = new Map<number, EnemyRow>();
  inbox: { from: number; text: string; tick: number }[] = [];
  lastWake = 0;
  /** How many cells of the map were known at the last report. */
  knownAtWake = 0;
  /** Take back the last report: its messages and events will be reported again. For a wake-up that was lost. */
  undeliver: () => void = () => {};
  private eventsRead = 0;
  /** Armed linked bots out now, by program design: since when one has been out, the last landed shot seen, and the
   *  farthest any of them has stood from the base since then. For the report's warnings. */
  readonly armed = new Map<string, { since: number; landed: number; far: number; count: number }>();
  /** Own linked bots carrying cargo: where they stand and since when they have stood there loaded. */
  readonly still = new Map<number, { x: number; y: number; since: number }>();
  /** Since when the base has held at least HARNESS.stockpile.ore ore, running; -1 while it holds less. */
  richSince = -1;
  constructor(readonly faction: number) {}

  /** Everything in sight of the base or a linked unit right now. */
  sightings(m: Match): Seen[] { return m.sightOf(this.faction); }

  /** Call after every tick. The simulator keeps each faction's memory, since a base's program can ask for it too;
   *  this takes a copy, so that a view is still what was known at the tick it was last brought up to. */
  track(m: Match): void {
    const mem = m.recall(this.faction);
    this.own.clear(); this.deposits.clear(); this.enemies.clear();
    for (const [id, row] of mem.own) this.own.set(id, { ...row });
    for (const [id, row] of mem.enemies) this.enemies.set(id, { ...row });
    for (const [key, d] of mem.deposits) this.deposits.set(key, { ...d });
    this.eventsRead = mem.eventsRead;
    this.watch(m);
  }

  /** Keep the counters behind the report's warnings. Only linked bots count: nothing else is known to the side. */
  private watch(m: Match): void {
    const t = m.state.tick, base = m.unit(m.state.factions[this.faction].baseId);
    if ((base?.ore ?? 0) < HARNESS.stockpile.ore) this.richSince = -1;
    else if (this.richSince < 0) this.richSince = t;
    const landed = m.landedAt[this.faction], out = new Map<string, { far: number; count: number }>();
    for (const row of this.own.values()) {
      const u = row.linked ? m.unit(row.id) : undefined;
      if (!u) { this.still.delete(row.id); continue; }
      const was = this.still.get(u.id);
      if (u.ore + u.cargoCrystal <= 0) this.still.delete(u.id);
      else if (!was || was.x !== u.x || was.y !== u.y) this.still.set(u.id, { x: u.x, y: u.y, since: t });
      if (!base || m.statsOf(u).weaponRange === 0) continue;
      const name = m.designs[u.programDesign]?.name ?? '?', d = Math.max(Math.abs(u.x - base.x), Math.abs(u.y - base.y));
      const o = out.get(name);
      out.set(name, { far: Math.max(o?.far ?? 0, d), count: (o?.count ?? 0) + 1 });
    }
    for (const id of this.still.keys()) if (!this.own.get(id)?.linked) this.still.delete(id);
    for (const name of this.armed.keys()) if (!out.has(name)) this.armed.delete(name);
    for (const [name, { far, count }] of out) {
      const a = this.armed.get(name), last = landed?.get(name) ?? -1;
      if (!a) this.armed.set(name, { since: t, landed: last, far, count });
      else if (a.landed !== last) Object.assign(a, { landed: last, far, count });
      else Object.assign(a, { far: Math.max(a.far, far), count });
    }
  }

  /** What the report warns of: armed designs that have gone `HARNESS.idleTicks` without landing a shot, and loaded
   *  bots that have stood still as long. Match review M2: six guards on a short leash never fired while fifteen
   *  miners died ten cells out, and a relay parked in a doorway trapped a loaded miner. */
  warnings(m: Match): string[] {
    const s = m.state, t = s.tick, f = s.factions[this.faction], base = m.unit(f.baseId), n = HARNESS.idleTicks;
    const out: string[] = [];
    for (const [name, a] of [...this.armed].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
      const from = Math.max(a.since, a.landed);
      if (t - from < n) continue;
      let line = `${a.count} armed bot${a.count === 1 ? '' : 's'} running ${name} ${a.count === 1 ? 'has' : 'have'} landed no shot in ${t - from} ticks; ${a.count === 1 ? 'it has' : 'they have'} stayed within ${a.far} cells of your base.`;
      if (base) {
        const d = f.events.filter((e) => e.type === 'lost' && e.tick >= from).map((e) => Math.max(Math.abs(e.x! - base.x), Math.abs(e.y! - base.y))).sort((x, y) => x - y);
        if (d.length) line += ` In that time ${d.length} of your bots ${d.length === 1 ? 'was' : 'were'} lost, ${d[0] === d[d.length - 1] ? `${d[0]}` : `${d[0]} to ${d[d.length - 1]}`} cells from your base${d.length > 2 ? ` (median ${d[d.length >> 1]})` : ''}.`;
      }
      out.push(line);
    }
    const stuck = [...this.still].filter(([, w]) => t - w.since >= n).sort((x, y) => x[0] - y[0]);
    for (const [id, w] of stuck.slice(0, HARNESS.stuckInReport)) {
      const u = m.unit(id)!;
      out.push(`unit ${id} (${this.own.get(id)?.design}) has stood still at (${w.x},${w.y}) for ${t - w.since} ticks carrying ${u.ore} ore and ${u.cargoCrystal} crystal.`);
    }
    if (stuck.length > HARNESS.stuckInReport) out.push(`and ${stuck.length - HARNESS.stuckInReport} more loaded bots standing still as long.`);
    if (this.richSince >= 0 && t - this.richSince >= HARNESS.stockpile.ticks) {
      out.push(`your base has held ${HARNESS.stockpile.ore} ore or more for ${t - this.richSince} ticks (${base?.ore ?? 0} now${f.queue.length ? `, ${f.queue.length} in the factory queue` : ', the factory queue is empty'}). Ore in store does nothing and counts for nothing at the end: build with it, or change your base program so it does.`);
    }
    return out;
  }

  cellSeen(m: Match, x: number, y: number): boolean { return m.cellSeenBy(this.faction, x, y); }
}

/** A token count, short: 950, 12k, 1.4M. */
const tokens = (n: number): string => (n < 1000 ? String(Math.round(n)) : n < 1_000_000 ? `${Math.round(n / 1000)}k` : `${+(n / 1_000_000).toFixed(2)}M`);

const table = (rows: (string | number)[][]): string => {
  const w = rows[0].map((_c, i) => Math.max(...rows.map((r) => String(r[i]).length)));
  return rows.map((r) => r.map((c, i) => String(c).padEnd(w[i])).join('  ').trimEnd()).join('\n');
};

/** Build the wake-up report for one faction. Consumes its inbox and advances its "since last wake-up" mark. */
export function observe(m: Match, view: FactionView, lib: Library, opts: {
  image: boolean; oneShot?: boolean;
  /** In a match: when it asked to be woken, and why it was woken now if early (the triggers that fired). */
  wake?: { plan: WakePlan; woken: string[] };
  /** The match's token budget: how much the agent has spent of it so far. */
  budget?: { used: number; total: number };
}): Observation {
  const s = m.state, fi = view.faction, f = s.factions[fi];
  const base = m.unit(f.baseId);
  const name = (i: number) => `${s.factions[i]?.name ?? '?'} (faction ${i})`;
  const parts: ReportPart[] = [];
  const put = (key: ReportPart['key'], text: string) => { parts.push({ key, text }); };
  const seen = view.sightings(m);
  const data: ObsData = { ore: base?.ore ?? 0, crystal: base?.crystal ?? 0, hp: base?.hp ?? 0, queue: f.queue.length, own: [], enemies: [] };
  data.map = { width: m.map.width, height: m.map.height };
  data.others = s.factions.filter((o, i) => i !== fi && o.alive && o.baseId).map((o) => o.name);

  const plan = opts.wake?.plan ?? { every: m.rules.wakeInterval, on: [] };
  put('head', `=== Wake-up at tick ${s.tick} of at most ${m.rules.tickCap}. ${opts.oneShot ? 'This is your only wake-up: the match runs to its end without you' : `Next wake-up ${planText(plan)}`}. ===`);
  // Woken early: what woke it comes first, so that it is read first.
  if (opts.wake?.woken.length) put('alarm', `WOKEN EARLY: ${opts.wake.woken.join('; ')}`);
  if (opts.budget) put('budget', `Token budget: ${tokens(Math.max(0, opts.budget.total - opts.budget.used))} of ${tokens(opts.budget.total)} left for this match (prompt tokens not read from the cache, and output tokens). When it is spent you are woken no more, and your side plays on by its programs.`);
  put('factions', `Factions still in the match: ${s.factions.map((o, i) => (o.alive && o.baseId ? name(i) : null)).filter(Boolean).join(', ')}`);
  if (base) {
    data.base = { id: base.id, x: base.x, y: base.y };
    put('base', `Your base: unit ${base.id} at (${base.x},${base.y}), ${base.hp} hp, ${base.ore} ore, ${base.crystal} crystal, program: ${m.designs[base.programDesign]?.name ?? 'none'}`);
    put('queue', f.queue.length
      ? 'Factory queue:\n' + table([['#', 'design', 'progress'], ...f.queue.map((q, i) => [i, m.designs[q.designId].name, q.started ? `${Math.min(q.progress, q.cost)}/${q.cost}` : `waiting for ${q.cost} ore${q.crystal ? ` and ${q.crystal} crystal` : ''}`])])
      : 'Factory queue: empty');
  }

  const linked: (string | number)[][] = [['id', 'design', 'x', 'y', 'hp', 'charge Wt', 'ore', 'cargo crystal', 'at base']];
  const lostContact: (string | number)[][] = [['id', 'design', 'last x', 'last y', 'last contact']];
  for (const row of [...view.own.values()].sort((a, b) => a.id - b.id)) {
    const u = row.linked ? m.unit(row.id) : undefined;
    data.own.push({ ...row });
    if (u && base) linked.push([u.id, row.design, u.x, u.y, u.hp, m.chargeOf(u), u.ore, u.cargoCrystal, Math.max(Math.abs(u.x - base.x), Math.abs(u.y - base.y)) <= 1 ? 'yes' : '']);
    else lostContact.push([row.id, row.design, row.x, row.y, row.tick === s.tick ? 'in sight now' : `tick ${row.tick}`]);
  }
  put('linked', linked.length > 1 ? `Your linked units (${linked.length - 1}):\n${table(linked)}` : 'Your linked units: none');
  if (lostContact.length > 1) put('lost', `Out of contact (${lostContact.length - 1}). Position and time are from the last radio contact or sighting; what has happened since is unknown:\n${table(lostContact)}`);

  const foes: (string | number)[][] = [['id', 'faction', 'kind', 'x', 'y', 'hp']];
  const wrecks: (string | number)[][] = [['id', 'built by', 'x', 'y', 'ore if delivered', 'crystal']];
  for (const v of seen.sort((a, b) => a.id - b.id)) {
    if ((v.kind === KIND.BOT || v.kind === KIND.BASE) && v.faction !== fi) {
      const kind = v.kind === KIND.BASE ? 'base' : 'bot';
      foes.push([v.id, name(v.faction), kind, v.x, v.y, v.hp]);
      data.enemies.push({ id: v.id, faction: v.faction, kind, x: v.x, y: v.y, hp: v.hp });
    } else if (v.kind === KIND.WRECK) {
      const w = s.wrecks.find((x) => x.id === v.id);
      wrecks.push([v.id, name(v.faction), v.x, v.y, w ? m.wreckValue(w) : '?', w?.cargoCrystal ?? '?']);
    }
  }
  put('foes', foes.length > 1 ? `Other factions' units in sight now:\n${table(foes)}` : 'Other factions\' units in sight now: none');
  // Out of sight now: bases first, then the most recently seen.
  const gone = lastSeen(view, s.tick);
  if (gone.length) {
    data.lastSeen = gone.map((e) => ({ ...e }));
    const shown = gone.slice(0, HARNESS.lastSeenInReport);
    put('lastseen', `Other factions' units last seen, out of sight now (${gone.length}${shown.length < gone.length ? `, ${shown.length} shown: bases, then the latest seen` : ''}). A bot may have moved on or been destroyed since; it is dropped when your side sees its wreck, and a base when its site is seen empty:\n` +
      table([['id', 'faction', 'kind', 'x', 'y', 'hp', 'seen'], ...shown.map((e) => [e.id, name(e.faction), e.kind, e.x, e.y, e.hp, `tick ${e.tick}`])]));
  }
  if (wrecks.length > 1) put('wrecks', `Wrecks in sight now (a wreck delivered to your base gives ${m.rules.scrapPct}% of its build cost in ore plus its cargo):\n${table(wrecks)}`);

  const deps = [...view.deposits.values()].sort((a, b) => a.y - b.y || a.x - b.x);
  put('deposits', deps.length
    ? 'Deposits known (amount as last seen):\n' + table([['x', 'y', 'kind', 'amount', 'seen'], ...deps.map((d) => [d.x, d.y, d.kind, d.amount, d.tick === s.tick ? 'now' : `tick ${d.tick}`])])
    : 'Deposits known: none yet');

  const box = knownBox(m, fi);
  if (box) {
    const head = `Map: ${box.cells} of ${m.map.width * m.map.height} cells known (${box.cells - view.knownAtWake} new since the last wake-up), within x ${box.x0}..${box.x1}, y ${box.y0}..${box.y1}.`;
    const rows = knownRows(m, fi, box.x0, box.y0, box.x1, box.y1, true);
    put('map', rows.join('\n').length <= HARNESS.mapInReportChars
      ? `${head} Columns x ${box.x0}..${box.x1} left to right, y on the left; ${MAP_KEY}:\n${rows.join('\n')}`
      : `${head} It is too large to show here: read_map shows it, whole or in part.`);
  }

  const events: string[] = [];
  let hits = 0, unlisted = 0, botSightings = 0;
  for (const e of f.events) {
    if (e.tick < view.lastWake) continue;
    if (e.type === 'sighted' && e.kind === 'base')
      events.push(`tick ${e.tick}: enemy base found: the base of ${name(e.faction!)}, unit ${e.id}, is at (${e.x},${e.y}). Seen by your unit ${e.by}.`);
    else if (e.type === 'sighted') {
      // A big fight can bring many new units into view at once; the table of units in sight has the rest.
      if (++botSightings > HARNESS.sightingsInReport) unlisted++;
      else events.push(`tick ${e.tick}: first sighting of unit ${e.id}, a bot of ${name(e.faction!)}, at (${e.x},${e.y}) by your unit ${e.by}`);
    }
    else if (e.type === 'built') events.push(`tick ${e.tick}: built unit ${e.id} (${m.designs[e.designId!]?.name})`);
    else if (e.type === 'scrapped') events.push(`tick ${e.tick}: unit ${e.id} scrapped at your base for ${e.amount} ore`);
    else if (e.type === 'lost') events.push(`tick ${e.tick}: unit ${e.id} lost at (${e.x},${e.y})`);
    else if (e.type === 'seized') events.push(`tick ${e.tick}: your unit ${e.by} took over unit ${e.id} of ${name(e.fromFaction!)} at (${e.x},${e.y}). It is yours now and runs your unit's program.`);
    else if (e.type === 'captured') events.push(`tick ${e.tick}: wreck ${e.id} delivered to your base (built by ${name(e.fromFaction!)})${e.ore === undefined ? '' : `, bringing ${e.ore} ore${e.crystal ? ` and ${e.crystal} crystal` : ''}`}. Study it with read_capture.`);
    else if (e.type === 'base_hit') hits += e.amount ?? 0;
  }
  if (unlisted) events.push(`and ${unlisted} more units of other factions first sighted`);
  if (hits) events.push(`your base took ${hits} damage`);
  put('events', events.length ? `Since the last wake-up:\n${events.join('\n')}` : 'Since the last wake-up: nothing to report');
  const warn = view.warnings(m);
  if (warn.length) put('warnings', `Warnings (your bots may not be doing what you meant):\n${warn.map((w) => `- ${w}`).join('\n')}`);
  // Test match 3: defenders fired from beyond their guns' reach all match and nobody was told (play drops such shots).
  const fights = [...(m.combat[fi] ?? new Map())].sort((x, y) => (x[0] < y[0] ? -1 : 1));
  m.combat[fi] = new Map();
  if (fights.length) {
    const why = (c: { range: number; sight: number; charge: number; gone: number }) => [[c.range, 'out of range'], [c.sight, 'no clear line'], [c.charge, 'too little charge'], [c.gone, 'target gone']].filter(([n]) => n).map(([n, w]) => `${n} ${w}`).join(', ') || '';
    put('combat', `Shots at units by your linked bots since the last wake-up (a shot that does not land does no damage and costs no energy):\n${table([['design', 'ordered', 'landed', 'damage', 'did not land'], ...fights.map(([d, c]) => [d, c.ordered, c.landed, c.damage, why(c)])])}`);
  }

  const heard = f.heard.filter((h) => h.tick >= view.lastWake);
  const perCh = new Map<number, number>();
  for (const h of heard) perCh.set(h.ch, (perCh.get(h.ch) ?? 0) + 1);
  put('radio', `Radio: ${heard.length} word(s) heard by your base since the last wake-up` +
    (heard.length ? ` (${[...perCh].sort((a, b) => a[0] - b[0]).map(([ch, n]) => `channel ${ch}: ${n}`).join(', ')}). See radio_log.` : '.'));
  // What its programs logged where its side could hear: the base always, a bot while in radio contact.
  const logs = f.logs.filter((l) => l.tick >= view.lastWake);
  if (logs.length) {
    const shown = logs.slice(-HARNESS.logsInReport);
    const who = (id: number) => (id === f.baseId ? 'base' : `unit ${id}${view.own.get(id) ? ` (${view.own.get(id)!.design})` : ''}`);
    put('logs', `Log lines from your base and your bots in contact since the last wake-up (${logs.length}${shown.length < logs.length ? `, the last ${shown.length} shown` : ''}):\n` +
      shown.map((l) => `tick ${l.tick} ${who(l.id)}: ${l.text}`).join('\n'));
  }
  if (f.captures.length) put('captures', `Delivered wrecks you can study: ${f.captures.map((c) => c.id).join(', ')}`);

  put('dms', view.inbox.length ? 'Direct messages:\n' + view.inbox.map((d) => `from ${name(d.from)}: ${d.text}`).join('\n') : 'Direct messages: none');
  put('notes', `Your notes:\n${lib.notes || '(empty)'}`);

  const obs: Observation = { tick: s.tick, text: parts.map((p) => p.text).join('\n\n'), data, parts, ...(opts.budget ? { tokensLeft: Math.max(0, opts.budget.total - opts.budget.used) } : {}) };
  if (opts.image) obs.png = drawMap(m, view, seen);
  const shown = view.inbox, since = view.lastWake, knownBefore = view.knownAtWake;
  view.knownAtWake = box?.cells ?? 0;
  view.inbox = [];
  view.lastWake = s.tick;
  view.undeliver = () => { view.inbox = [...shown, ...view.inbox]; view.lastWake = since; view.knownAtWake = knownBefore; view.undeliver = () => {}; };
  return obs;
}

export const MAP_KEY = "'.' open, '#' mountain, '~' water, '^' forest (as last seen), '?' not yet seen; 'E' an enemy base and 'e' an enemy bot, in sight or where last seen";

/** Other factions' units out of sight at `tick`, as a view remembers them: bases first, then the latest seen. */
export function lastSeen(view: FactionView, tick: number): EnemyRow[] {
  return [...view.enemies.values()].filter((e) => e.tick < tick)
    .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'base' ? -1 : 1) || b.tick - a.tick || a.id - b.id);
}

/** The smallest box holding every cell a faction knows, or null if it knows none. */
export function knownBox(m: Match, faction: number): { x0: number; y0: number; x1: number; y1: number; cells: number } | null {
  const k = m.knownTo(faction), W = m.map.width;
  let x0 = W, y0 = m.map.height, x1 = -1, y1 = -1, cells = 0;
  for (let c = 0; c < k.length; c++) {
    if (!k[c]) continue;
    const x = c % W, y = (c - x) / W;
    cells++;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return cells ? { x0, y0, x1, y1, cells } : null;
}

/** Rows y0..y1 of the map as a faction knows it, columns x0..x1, each row led by its y. A tree is shown as the faction
 *  last saw it: standing, though it may have been felled since. */
export function knownRows(m: Match, faction: number, x0: number, y0: number, x1: number, y1: number, enemies = false): string[] {
  const k = m.knownTo(faction), W = m.map.width, out: string[] = [];
  // With `enemies`, other factions' units where the faction's memory has them: in sight now, or where last seen.
  const marks = new Map<number, string>();
  if (enemies) for (const e of m.recall(faction).enemies.values()) if (marks.get(e.y * W + e.x) !== 'E') marks.set(e.y * W + e.x, e.kind === 'base' ? 'E' : 'e');
  for (let y = y0; y <= y1; y++) {
    let row = '';
    for (let x = x0; x <= x1; x++) { const c = y * W + x; row += marks.get(c) ?? (!k[c] ? '?' : k[c] === 2 ? '^' : m.map.walls[c] ? '#' : m.map.water[c] ? '~' : '.'); }
    out.push(`${String(y).padStart(3)} ${row}`);
  }
  return out;
}

export const IMAGE_LEGEND =
  `Map image: ${HARNESS.image.cell} pixels per cell, (0,0) top left, x to the right, y down. Grey blocks are mountains; dark blue is water; dark green is forest (as last seen); black is ground not yet seen. ` +
  'Lighter ground is in sight right now. Large squares are bases, small squares are bots, in faction colours ' +
  `(${FACTION_COLOUR_NAMES.map((c, i) => `${i} ${c}`).join(', ')}). A hollow square is one of your bots out of contact, at its last known position. ` +
  'Orange diamonds are ore, cyan diamonds are crystal (dimmer if remembered, not in sight). Grey crosses are wrecks. The table has the exact numbers.';

function drawMap(m: Match, view: FactionView, seen: Seen[]): Uint8Array {
  const C = HARNESS.image.cell, W = m.map.width, H = m.map.height;
  const png = new PNG({ width: W * C, height: H * C });
  const px = (x: number, y: number, rgb: number, a = 1) => {
    if (x < 0 || y < 0 || x >= W * C || y >= H * C) return;
    const i = (y * W * C + x) * 4;
    const mix = (old: number, c: number) => Math.round(old * (1 - a) + c * a);
    png.data[i] = mix(png.data[i], (rgb >> 16) & 255); png.data[i + 1] = mix(png.data[i + 1], (rgb >> 8) & 255); png.data[i + 2] = mix(png.data[i + 2], rgb & 255); png.data[i + 3] = 255;
  };
  const rect = (cx: number, cy: number, inset: number, rgb: number, a = 1, hollow = false) => {
    for (let y = inset; y < C - inset; y++) for (let x = inset; x < C - inset; x++)
      if (!hollow || x === inset || y === inset || x === C - inset - 1 || y === C - inset - 1) px(cx * C + x, cy * C + y, rgb, a);
  };
  const diamond = (cx: number, cy: number, rgb: number, a: number) => {
    const h = C / 2;
    for (let y = 0; y < C; y++) for (let x = 0; x < C; x++) if (Math.abs(x + 0.5 - h) + Math.abs(y + 0.5 - h) <= h - 1) px(cx * C + x, cy * C + y, rgb, a);
  };
  const known = m.knownTo(view.faction);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++)
    rect(x, y, 0, !known[y * W + x] ? COLOURS.unknown : known[y * W + x] === 2 ? COLOURS.forest : m.map.walls[y * W + x] ? COLOURS.wall : m.map.water[y * W + x] ? COLOURS.water : view.cellSeen(m, x, y) ? COLOURS.seen : COLOURS.ground);
  for (let x = 0; x < W * C; x += 8 * C) for (let y = 0; y < H * C; y++) px(x, y, 0xffffff, 0.08); // a faint line every 8 cells
  for (let y = 0; y < H * C; y += 8 * C) for (let x = 0; x < W * C; x++) px(x, y, 0xffffff, 0.08);

  for (const d of view.deposits.values()) diamond(d.x, d.y, d.kind === 'ore' ? COLOURS.ore : COLOURS.crystal, d.tick === m.state.tick ? 1 : 0.45);
  const colour = (f: number) => FACTION_COLOURS[f % FACTION_COLOURS.length];
  for (const v of seen) {
    if (v.kind === KIND.WRECK) for (let i = 2; i < C - 2; i++) { px(v.x * C + i, v.y * C + i, COLOURS.wreck); px(v.x * C + C - 1 - i, v.y * C + i, COLOURS.wreck); }
    else if (v.kind === KIND.BOT) rect(v.x, v.y, 2, colour(v.faction));
    else if (v.kind === KIND.BASE) { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) rect(v.x + dx, v.y + dy, 0, colour(v.faction), dx || dy ? 0.45 : 1); }
  }
  const base = m.unit(m.state.factions[view.faction].baseId);
  if (base) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) rect(base.x + dx, base.y + dy, 0, colour(view.faction), dx || dy ? 0.45 : 1);
  for (const e of lastSeen(view, m.state.tick)) {
    if (e.kind === 'bot') rect(e.x, e.y, 2, colour(e.faction), 1, true);
    else for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx || dy) rect(e.x + dx, e.y + dy, 0, colour(e.faction), 0.6, true); else rect(e.x, e.y, 0, colour(e.faction), 1, true);
  }
  for (const row of view.own.values()) {
    const u = row.linked ? m.unit(row.id) : undefined;
    if (u) rect(u.x, u.y, 2, colour(view.faction)); else rect(row.x, row.y, 2, colour(view.faction), 1, true);
  }
  return new Uint8Array(PNG.sync.write(png));
}
