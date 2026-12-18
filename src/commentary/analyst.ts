// The replay analyst: answers a commentator's questions about a recorded match as short plain text.
//
// No model is involved. Everything said here is read from the replay or worked out from it by re-simulation
// (bot memory, variables, and counterfactual re-runs), through the same simulator and sandbox the match used.
// Every answer is bounded (see LIMITS) and a long list is given a page at a time, with a closing line that
// says how to ask for the next part. A bad argument gets an answer that starts "error: ", never a throw.
//
// Ticks. "Tick t" here is always the record of tick t: what happened during that tick and the state after it
// ran. It is the viewer's frame t and the `tick` of a note or a shot.
//
//   const a = new Analyst(parseReplay(bytes));
//   a.summary();  a.events({ from_tick: 400, to_tick: 500, type: 'died' });  a.counterfactual({ tick: 410, remove: [...] });
//
// ANALYST_TOOLS describes the same questions as tools (name, description, JSON schema, run) for an agent loop.
import type { Parts } from '../config';
import type { ToolDef } from '../harness/adapters/types';
import { b64decode, placesOf, standingsText, type Replay, type TickLine, type WakeLine } from '../replay/format';
import { Resim } from '../replay/resim';
import { dist2, lineOfSight } from '../sim/geometry';
import { stateHash } from '../sim/hash';
import { loadMap } from '../sim/map';
import { Match } from '../sim/sim';
import { stopText } from '../bot/srcmap';
import type { Command, SimEvent, TickRecord } from '../sim/types';

/** Every bound on an answer, in one place. */
export const LIMITS = {
  /** No answer is longer than this, whatever it holds. */
  answer: 8000,
  /** The rows of one page of a list: at most this many, and at most this many characters. */
  rows: 40, chars: 6000,
  /** One row of a list, and a name (a faction's, a design's) wherever it appears. */
  line: 240, name: 40,
  /** Points of a unit's path. */
  path: 24,
  /** Changes of owner or program, and other short lists inside an answer. */
  few: 8,
  /** Rows of the economy table. */
  curve: 8,
  /** The text map: cells each way from the centre, by default and at most. */
  radius: 6, radiusMax: 12,
  /** Bytes of memory in one answer, by default and at most. */
  mem: 64, memMax: 256,
  /** Of a wake-up: the report shown in brief, and one item of its transcript. */
  report: 700, item: 400,
  /** A counterfactual: ticks re-run by default and at most, and transmissions or packets removed at most. */
  rerun: 100, rerunMax: 300, removals: 16,
} as const;

export const EVENT_TYPES = ['built', 'died', 'eliminated', 'conceded', 'flashed', 'delivered', 'studied', 'scrapped', 'shot', 'trap', 'log', 'command', 'wake', 'contact', 'radio'] as const;
/** Types left out of a list when none is asked for: there are many of them. */
const MANY = new Set(['log', 'shot', 'radio']);

type Args = Record<string, unknown>;
/** A fault in the question: becomes an "error: " answer. */
class Bad extends Error {}
const ERR = 'error: ';
/** Whether an answer is a refusal (a bad argument, or nothing to answer from). */
export const isError = (answer: string): boolean => answer.startsWith(ERR);

// Columns of a tick record's unit row.
const ID = 0, KIND = 1, FACTION = 2, X = 3, Y = 4, HP = 5, CHARGE = 6 /* a base: crystal in store */, ORE = 7, CARGO_CRYSTAL = 8, TOWING = 10, LINKED = 11, PROGRAM = 12, PARTS = 13, FIRMWARE = 14;

const hex = (w: number, digits = 8): string => '0x' + (w >>> 0).toString(16).padStart(digits, '0');
const word = (w: number): string => `${hex(w)} (${w | 0})`;
const plural = (n: number, one: string, many = one + 's'): string => `${n} ${n === 1 ? one : many}`;
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
function clip(text: string, n: number): string { return text.length > n ? text.slice(0, n - 1) + '…' : text; }
const json = (v: unknown): string => { try { return JSON.stringify(v) ?? String(v); } catch { return String(v); } };

function int(a: Args, name: string, o: { min?: number; max?: number; def?: number } = {}): number {
  let v = a[name];
  if (v === undefined || v === null) { if (o.def === undefined) throw new Bad(`missing argument "${name}"`); return o.def; }
  if (typeof v === 'string' && /^(0x[0-9a-f]+|-?\d+)$/i.test(v.trim())) v = Number(v.trim());
  if (typeof v !== 'number' || !Number.isInteger(v)) throw new Bad(`${name} must be a whole number`);
  if ((o.min !== undefined && v < o.min) || (o.max !== undefined && v > o.max)) throw new Bad(`${name} must be ${o.max === undefined ? `${o.min} or more` : `from ${o.min ?? 'any'} to ${o.max}`}`);
  return v;
}
const opt = (a: Args, name: string, o: { min?: number; max?: number } = {}): number | undefined => (a[name] === undefined || a[name] === null ? undefined : int(a, name, o));

interface Info {
  id: number; kind: 'bot' | 'base'; first: number; last: number; faction: number; parts: number;
  built?: number; end?: { tick: number; how: string }; hauled?: { tick: number; by: number };
}
export interface Ev { t: number; type: string; factions: number[]; units: number[]; text: string }

/** A transmission or touch packet to leave out of a counterfactual: what unit `sender` sent at `tick`. With a
 *  channel, only its radio word on that channel; with a kind, only that kind; otherwise everything it sent then. */
export interface Removal { tick: number; sender: number; channel?: number; kind?: 'radio' | 'touch' }
export interface UnitDifference {
  id: number;
  /** The first tick at which each aspect of it differed from the record, in the order found. */
  aspects: [aspect: string, tick: number][];
  /** Its unit row at the last tick of the run, in the record and in the re-run (undefined: not on the map). */
  record?: number[]; rerun?: number[];
}
/** A counterfactual re-run beside the record, as data. */
export interface Rerun {
  /** The ticks re-run, first and last. */
  from: number; to: number;
  /** The re-run's tick records and the state hash after each, in order. */
  records: TickRecord[]; hashes: string[];
  /** Whether the state after each tick was the recorded match's (compared by state hash against the re-simulation). */
  same: boolean[];
  /** The replay's own hash lines inside the run, and whether the re-run's state matched each. */
  checkpoints: { tick: number; same: boolean }[];
  /** What the removals took out. */
  dropped: { radio: number; touch: number };
  /** Recorded commands the changed world refused. */
  refused: number;
  /** The first tick whose record or state differs; null if none does. */
  firstDifference: number | null;
  units: UnitDifference[];
  /** Simulator events in one and not the other. */
  onlyRecord: { tick: number; ev: SimEvent }[]; onlyRerun: { tick: number; ev: SimEvent }[];
}

export class Analyst {
  private ticks: TickLine[];
  private n: number;
  private info = new Map<number, Info>();
  private counts = new Map<string, number>();
  private cmds = new Map<number, Command[][]>();
  private wakesOf: WakeLine[][];
  private evs?: Ev[];
  private contacts?: Ev[];
  private engine?: Resim;
  private lastRerun?: { key: string; run: Rerun };
  private hashAfter = new Map<number, string>();

  /** `resim`: a re-simulation of the same replay to use; left out, one is made when a question first needs it.
   *  `view`: answer as one faction may be answered after its match (its debrief): only events it took part in, only
   *  its own units' lives, and other factions' designs by name and parts only where `known` has them (designs it
   *  studied in a wreck it hauled in). */
  constructor(readonly replay: Replay, resim?: Resim, readonly view?: { faction: number; known: ReadonlySet<number> }) {
    this.engine = resim;
    this.ticks = replay.ticks;
    this.n = this.ticks.length;
    this.wakesOf = replay.header.factions.map((_f, i) => replay.wakes.filter((w) => w.faction === i).sort((a, b) => a.tick - b.tick));
    for (const c of replay.cmds) { const l = this.cmds.get(c.tick) ?? []; l.push(c.commands); this.cmds.set(c.tick, l); }
    const count = (k: string, by: number) => { if (by) this.counts.set(k, (this.counts.get(k) ?? 0) + by); };
    this.ticks.forEach((rec, t) => {
      for (const r of rec.units) {
        const u = this.info.get(r[ID]);
        if (u) u.last = t; else this.info.set(r[ID], { id: r[ID], kind: r[KIND] ? 'base' : 'bot', first: t, last: t, faction: r[FACTION], parts: r[PARTS] });
      }
      for (const e of rec.ev) {
        count(e.type, 1);
        const u = e.id === undefined ? undefined : this.info.get(e.id);
        if (!u) continue;
        if (e.type === 'built') u.built = t;
        else if (e.type === 'died') u.end = { tick: t, how: 'destroyed' };
        else if (e.type === 'eliminated') u.end = { tick: t, how: 'destroyed, which eliminated its faction' };
        else if (e.type === 'scrapped') u.end = { tick: t, how: 'scrapped at its base' };
        else if (e.type === 'delivered') u.hauled = { tick: t, by: e.faction ?? -1 };
      }
      count('shot', rec.shots.length); count('radio sent', rec.tx.length); count('radio heard', rec.rx.length);
      count('touch packet', rec.touch.length); count('trap', rec.traps.length); count('log', rec.logs.length);
    });
    count('wake', replay.wakes.length); count('command', replay.cmds.reduce((a, c) => a + c.commands.length, 0));
    count('direct message', replay.wakes.reduce((a, w) => a + (w.dms?.length ?? 0), 0));
    count('captured wreck read', replay.wakes.reduce((a, w) => a + (w.studied?.length ?? 0), 0));
  }

  /** The re-simulation behind inspections and counterfactuals. */
  get resim(): Resim { return (this.engine ??= new Resim(this.replay, { views: false })); }

  // ---------- shared ----------

  private answer(make: () => string): string {
    let text: string;
    try { text = make(); } catch (e) { text = ERR + (e instanceof Bad ? e.message : `could not answer: ${(e as Error).message}`); }
    return text.length > LIMITS.answer ? text.slice(0, LIMITS.answer - 14) + '\n… (cut off)' : text;
  }
  private get last(): number { return this.n - 1; }
  private needTicks(): void { if (!this.n) throw new Bad('the replay has no ticks recorded'); }
  private tickArg(a: Args, name = 'tick'): number {
    this.needTicks();
    const t = int(a, name);
    if (t < 0 || t > this.last) throw new Bad(`there is no ${name} ${t}: the match has ticks 0 to ${this.last}`);
    return t;
  }
  /** from_tick and to_tick, each optional; a `to_tick` past the end means the end. */
  private range(a: Args): [number, number] {
    this.needTicks();
    const from = int(a, 'from_tick', { min: 0, def: 0 }), to = Math.min(this.last, int(a, 'to_tick', { min: 0, def: this.last }));
    if (from > this.last) throw new Bad(`there is no from_tick ${from}: the match has ticks 0 to ${this.last}`);
    if (from > to) throw new Bad(`from_tick (${from}) is after to_tick (${to})`);
    return [from, to];
  }
  private fname(f: number | undefined): string { const name = this.replay.header.factions[f ?? -1]?.name; return name === undefined ? 'unknown' : clip(name, LIMITS.name); }
  /** A faction given by number or by name; undefined when left out. */
  private factionArg(a: Args, name = 'faction', required = false): number | undefined {
    const v = a[name], fs = this.replay.header.factions;
    if (v === undefined || v === null) { if (required) throw new Bad(`missing argument "${name}"`); return undefined; }
    const i = typeof v === 'string' && !/^\d+$/.test(v) ? fs.findIndex((f) => f.name === v || clip(f.name, LIMITS.name) === v) : Number(v);
    if (!Number.isInteger(i) || i < 0 || i >= fs.length) throw new Bad(`there is no faction ${json(v)}. Factions: ${fs.map((f, k) => `${k} ${f.name}`).join(', ')}`);
    return i;
  }
  private unitArg(a: Args, name = 'unit', required = true): number | undefined {
    const id = required ? int(a, name) : opt(a, name);
    if (id !== undefined && !this.info.has(id)) throw new Bad(`there is no unit ${id} in the record (unit ids are the numbers after # in other answers)`);
    return id;
  }
  private design(id: number): string {
    const d = this.replay.designs.find((x) => x.id === id);
    if (d && this.hidden(id)) return `a design of ${this.fname(d.faction)}'s`;
    return d ? `"${clip(d.name, LIMITS.name)}"` : id < 0 ? 'no program' : `design ${id}`;
  }
  /** A design that the faction this answers for may not see: another faction's, not studied. */
  private hidden(id: number): boolean {
    const v = this.view, d = v && this.replay.designs.find((x) => x.id === id);
    return !!d && d.faction !== v!.faction && !v!.known.has(id);
  }
  /** Whether the faction this answers for may follow a unit: it was its own at some time. */
  private mine(id: number): boolean {
    const v = this.view;
    if (!v || this.info.get(id)?.faction === v.faction) return true;
    return this.ticks.some((t) => t.units.some((r) => r[ID] === id && r[FACTION] === v.faction));
  }
  private row(t: number, id: number): number[] | undefined { return this.ticks[t]?.units.find((r) => r[ID] === id); }
  /** A unit for a reader: "#412 (red miner)". Its side is taken at tick `t` when it was on the map then. */
  private label(id: number, t?: number): string {
    const u = this.info.get(id);
    if (!u) return `#${id}`;
    const r = t === undefined ? undefined : this.row(t, id) ?? this.row(t - 1, id);
    return `#${id} (${this.fname(r ? r[FACTION] : u.faction)} ${u.kind === 'base' ? 'base' : this.hidden(u.parts) ? 'bot' : this.design(u.parts).replace(/"/g, '')})`;
  }
  private factionAt(t: number, id: number): number | undefined { return (this.row(t, id) ?? this.row(t - 1, id))?.[FACTION] ?? this.info.get(id)?.faction; }
  private warning(): string {
    const m = this.engine?.status().mismatches[0];
    return m ? `\nWarning: the re-simulation disagreed with the recording at tick ${m.tick - 1}; anything worked out after that is unreliable.` : '';
  }

  /** One page of a list: `head`, then rows from row `from` (counted from 1), then how to get the rest. */
  private page(head: string, rows: string[], a: Args, none: string, width: number = LIMITS.line): string {
    const from = int(a, 'from', { min: 1, def: 1 });
    if (!rows.length) return `${head}\n${none}`;
    if (from > rows.length) throw new Bad(`from is past the end: there are only ${plural(rows.length, 'row')}`);
    // What comes before the rows counts against the page, so that the closing line is never lost.
    const room = Math.max(LIMITS.chars / 6, LIMITS.chars - head.length), shown: string[] = [];
    let used = 0;
    for (let i = from - 1; i < rows.length && shown.length < LIMITS.rows; i++) {
      const r = clip(rows[i], width);
      if (shown.length && used + r.length + 1 > room) break;
      shown.push(r); used += r.length + 1;
    }
    const end = from - 1 + shown.length;
    const body = `${head}\n${shown.join('\n')}`;
    if (from === 1 && end === rows.length) return body;
    return `${body}\n… rows ${from}-${end} of ${rows.length}.` + (end < rows.length ? ` For more, call again with from = ${end + 1}.` : ' That is the end.');
  }

  // ---------- the match ----------

  /** The match at a glance: who played, how it ended, how much of everything happened, each side's economy over
   *  time, when sides first met, and what each side designed. No arguments. */
  summary(_a: Args = {}): string {
    return this.answer(() => {
      const h = this.replay.header, end = this.replay.end, fs = h.factions;
      const out = [`Match on map "${clip(h.map.name, 60)}" (${h.map.width}×${h.map.height}), seed ${h.seed}${h.oneShot ? ', one-shot (agents were woken at tick 0 only)' : ''}: ${plural(this.n, 'tick')} recorded${this.n ? ` (0 to ${this.last})` : ''}.`,
        'Tick t in every answer is the record of tick t: what happened in it and the state after it ran (frame t in the viewer).',
        'Factions:'];
      fs.forEach((f, i) => {
        const base = [...this.info.values()].find((u) => u.kind === 'base' && u.faction === i), at = base && this.row(base.first, base.id);
        out.push(`  ${i} ${f.name} (model ${clip(f.model, 60)})` + (base && at ? `, base #${base.id} at (${at[X]},${at[Y]})` : ', no base in the record'));
      });
      out.push(end ? `Result at tick ${end.tick}: ${standingsText(placesOf(end), (f) => this.fname(f)).join(', ')}${end.stopped ? ` (stopped early: ${clip(end.stopped, 120)})` : ''}.` : 'Result: none recorded (the replay has no end line).');
      out.push('Counts: ' + ([...this.counts].map(([k, v]) => `${k} ${v}`).join(', ') || 'nothing happened') + '.');
      if (this.n) {
        out.push('Economy, per faction: bots alive / ore at base / crystal at base / base hit points ("out": no base).');
        const steps = Math.min(LIMITS.curve, this.n), at = [...new Set(Array.from({ length: steps }, (_x, i) => (steps === 1 ? this.last : Math.round((i * this.last) / (steps - 1)))))];
        out.push('  tick'.padEnd(8) + fs.map((f) => clip(f.name, 18).padEnd(20)).join(''));
        for (const t of at) {
          const rows = this.ticks[t].units;
          out.push(`  ${String(t).padEnd(6)}` + fs.map((_f, i) => {
            const base = rows.find((r) => r[KIND] === 1 && r[FACTION] === i);
            return (base ? `${rows.filter((r) => r[KIND] === 0 && r[FACTION] === i).length}/${base[ORE]}/${base[CHARGE]}/${base[HP]}` : 'out').padEnd(20);
          }).join('').trimEnd());
        }
        // The table's samples miss the store a base held when it fell, often hundreds of ticks after the last one
        // (and spent since): say it, so that what is told of the loser's ore is what it had at the end.
        for (const u of this.info.values()) {
          const r = u.kind === 'base' && u.last < this.last ? this.row(u.last, u.id) : undefined;
          if (r) out.push(`  ${this.fname(u.faction)}'s base fell at tick ${u.last + 1} with ${r[ORE]} ore and ${r[CHARGE]} crystal in store, ${this.ticks[u.last].units.filter((b) => b[KIND] === 0 && b[FACTION] === u.faction).length} bots alive.`);
        }
      }
      const met = this.firstContacts();
      out.push('First contacts:' + (met.length ? '' : ' none: no unit ever stood within sight of another faction\'s.'));
      for (const c of met) out.push(`  tick ${c.t}: ${clip(c.text, LIMITS.line)}`);
      out.push('Designs (list_designs has the parts; design_source the programs):');
      fs.forEach((f, i) => {
        const mine = this.replay.designs.filter((d) => d.faction === i);
        const shown = mine.slice(0, LIMITS.rows / fs.length).map((d) => `${d.id} ${clip(this.design(d.id), 30)} (${d.kind}${d.kind === 'bot' ? `, built ${this.builtOf(d.id)}` : ''})`);
        out.push(`  ${f.name}: ${shown.join(', ') || 'none'}${mine.length > shown.length ? `, and ${mine.length - shown.length} more` : ''}`);
      });
      return out.join('\n');
    });
  }
  private builtOf(design: number): number { let n = 0; for (const t of this.ticks) for (const e of t.ev) if (e.type === 'built' && e.designId === design) n++; return n; }

  /** For each pair of factions, the first tick at which a unit of one stood within sight of a unit of the other,
   *  as the viewer's timeline works it out: sensor radius, no mountain between, at the positions the record holds. */
  private firstContacts(): Ev[] {
    if (this.contacts) return this.contacts;
    const h = this.replay.header, map = h.map, n = h.factions.length, pairs = (n * (n - 1)) / 2;
    const clear = (x: number, y: number) => x >= 0 && y >= 0 && x < map.width && y < map.height && map.rows[y][x] !== '#';
    const radius = (h.parts as { sensor: { radius: number[] } }).sensor.radius;
    const sight = (r: number[]) => (r[KIND] ? h.rules.base.sight : radius[(this.replay.designs.find((d) => d.id === r[PARTS])?.parts as Parts | null)?.sensor ?? 0] ?? 0);
    const found = new Set<string>(), out: Ev[] = [];
    for (let t = 0; t < this.n && found.size < pairs; t++) {
      const units = this.ticks[t].units;
      for (const a of units) for (const b of units) {
        if (a[FACTION] === b[FACTION]) continue;
        const key = `${Math.min(a[FACTION], b[FACTION])}:${Math.max(a[FACTION], b[FACTION])}`;
        if (found.has(key)) continue;
        const r = sight(a);
        if (dist2(a[X], a[Y], b[X], b[Y]) > r * r || !lineOfSight(clear, a[X], a[Y], b[X], b[Y])) continue;
        found.add(key);
        out.push({ t, type: 'contact', factions: [a[FACTION], b[FACTION]], units: [a[ID], b[ID]],
          text: `first contact between ${this.fname(a[FACTION])} and ${this.fname(b[FACTION])}: ${this.label(a[ID], t)} at (${a[X]},${a[Y]}) had ${this.label(b[ID], t)} at (${b[X]},${b[Y]}) within sight` });
      }
    }
    return (this.contacts = out);
  }

  private commandText(c: Command): string {
    const extra = (x: { message?: number[]; firmware?: number }) => (x.message ? `, telling it [${clip(x.message.join(', '), 60)}]` : '') + (x.firmware === undefined ? '' : `, carrying ${this.design(x.firmware)}`);
    switch (c.t) {
      case 'build': return `build ${this.design(c.designId)}${extra(c)}`;
      case 'cancel': return `cancel build queue item ${c.index}`;
      case 'baseProgram': return `run ${this.design(c.designId)} on the base` + (c.blueprints ? ` with blueprints ${c.blueprints.map((d) => this.design(d)).join(', ') || 'none'}` : '');
      case 'reflash': return `reflash #${c.unitId} with ${this.design(c.designId)}${extra(c)}`;
      case 'touch': return `touch-send [${clip(c.message.join(', '), 60)}] to #${c.unitId}`;
      case 'scrap': return `scrap #${c.unitId}`;
      case 'concede': return 'concede the match';
      default: return json(c);
    }
  }

  private allEvents(): Ev[] {
    if (this.evs) return this.evs;
    const out: Ev[] = [], contacts = this.firstContacts();
    const wakes = [...this.replay.wakes].sort((a, b) => a.tick - b.tick);
    let wi = 0, ci = 0;
    const before = (t: number) => {
      for (; wi < wakes.length && wakes[wi].tick <= t; wi++) {
        const w = wakes[wi];
        const did = w.skipped ? `skipped: ${oneLine(w.skipped)}` : `${plural(w.commands?.length ?? 0, 'command')}, ${plural(w.dms?.length ?? 0, 'message')} sent`;
        out.push({ t: w.tick, type: 'wake', factions: [w.faction], units: [], text: `${this.fname(w.faction)}'s agent woke (${did})` });
        for (const r of w.studied ?? []) out.push({ t: w.tick, type: 'studied', factions: [w.faction, r.from], units: [r.id], text: `${this.fname(w.faction)}'s agent read the captured wreck of ${this.fname(r.from)}'s ${r.design} #${r.id} (its memory, variables and program: where signing keys and plans can be found)` });
      }
      for (const list of this.cmds.get(t) ?? []) for (const c of list)
        out.push({ t, type: 'command', factions: [c.faction], units: 'unitId' in c ? [c.unitId] : [], text: `${this.fname(c.faction)}'s agent ordered: ${this.commandText(c)}` });
    };
    this.ticks.forEach((rec, t) => {
      before(t);
      const shooters = (id: number | undefined) => rec.shots.filter((s) => s[1] === id).map((s) => this.label(s[0], t));
      for (const e of rec.ev) {
        const who = e.id === undefined ? '' : this.label(e.id, t), f = this.fname(e.faction), at = e.x === undefined ? '' : ` at (${e.x},${e.y})`;
        const factions = [e.faction, e.from].filter((x): x is number => x !== undefined);
        let text: string;
        switch (e.type) {
          case 'built': text = `${f} built ${who} from ${this.design(e.designId ?? -1)}`; break;
          case 'died': { const by = shooters(e.id); for (const s of rec.shots) if (s[1] === e.id) factions.push(this.factionAt(t, s[0]) ?? -1); text = `${who} was destroyed${at}${by.length ? `, shot this tick by ${clip(by.join(', '), 120)}` : ''}`; break; }
          case 'eliminated': text = `${f}'s base #${e.id} was destroyed: ${f} is eliminated`; break;
          case 'conceded': { const words = this.partingWords(e.faction ?? -1); text = `${f} conceded the match: its base falls at the end of the next tick${words ? `. Its parting message to the other sides: "${clip(oneLine(words), 300)}"` : ''}`; break; }
          case 'flashed': text = e.from !== undefined && e.from !== e.faction ? `${f} flashed ${this.fname(e.from)}'s #${e.id}${at}: it changed side and now runs ${this.design(e.designId ?? -1)}` : `${f} reflashed its own #${e.id} in the field${at} with ${this.design(e.designId ?? -1)}`; break;
          case 'delivered': text = `${f} hauled the wreck of ${who} into its base`; break;
          case 'scrapped': text = `${f} scrapped ${who} at its base`; break;
          default: text = `${e.type}: ${json(e)}`;
        }
        out.push({ t, type: e.type, factions, units: e.id === undefined ? [] : [e.id], text });
      }
      for (const [from, to, dmg] of rec.shots) out.push({ t, type: 'shot', factions: [this.factionAt(t, from), this.factionAt(t, to)].filter((x): x is number => x !== undefined), units: [from, to], text: `${this.label(from, t)} shot ${this.label(to, t)} for ${dmg}` });
      for (const [id, why, line, inCall] of rec.traps) out.push({ t, type: 'trap', factions: [this.factionAt(t, id) ?? -1], units: [id], text: `the program of ${this.label(id, t)} stopped: ${oneLine(why)}${line ? ` ${stopText({ line, inCall: !!inCall }, this.fileOf(id, t))}` : ''}` });
      for (const [from, ch, w] of rec.tx) out.push({ t, type: 'radio', factions: [this.factionAt(t, from) ?? -1], units: [from], text: `${this.label(from, t)} sent ${word(w)} on channel ${ch}` });
      for (const [id, text] of rec.logs) out.push({ t, type: 'log', factions: [this.factionAt(t, id) ?? -1], units: [id], text: `${this.label(id, t)} logged: ${oneLine(text)}` });
      for (; ci < contacts.length && contacts[ci].t === t; ci++) out.push(contacts[ci]);
    });
    before(Infinity);
    return (this.evs = out);
  }

  /** Whether the faction this answers for may hear of an event: one it took part in; of agents' wake-ups, commands
   *  and studies, only its own. */
  private seen(e: Ev): boolean {
    const v = this.view?.faction;
    if (v === undefined) return true;
    return e.type === 'wake' || e.type === 'command' || e.type === 'studied' ? e.factions[0] === v : e.factions.includes(v);
  }

  /** The file a unit's program was read from at tick `t`, when it came from a repository. */
  private fileOf(id: number, t: number): string | undefined {
    const prog = this.row(t, id)?.[PROGRAM] ?? this.row(t - 1, id)?.[PROGRAM];
    return prog === undefined ? undefined : this.replay.designs.find((d) => d.id === prog)?.origin?.path;
  }

  /** The events `events` lists, as data: in a range of ticks, of the types asked for, involving a faction, a unit
   *  or any of `units`, and with `text` in them (any case). Throws Bad on a bad argument. */
  eventList(a: Args, units?: ReadonlySet<number>): { rows: Ev[]; from: number; to: number; given?: string[] } {
    const [from, to] = this.range(a);
    const given = a.type === undefined || a.type === null ? undefined : (Array.isArray(a.type) ? a.type : [a.type]).map(String);
    for (const t of given ?? []) if (!(EVENT_TYPES as readonly string[]).includes(t)) throw new Bad(`there is no event type "${clip(t, 40)}". Types: ${EVENT_TYPES.join(', ')}`);
    const faction = this.factionArg(a), unit = this.unitArg(a, 'unit', false);
    const text = typeof a.text === 'string' && a.text ? a.text.toLowerCase() : undefined;
    const types = new Set(given ?? (text ? EVENT_TYPES : EVENT_TYPES.filter((t) => !MANY.has(t))));
    const rows = this.allEvents().filter((e) => e.t >= from && e.t <= to && types.has(e.type) && this.seen(e) && (faction === undefined || e.factions.includes(faction))
      && (unit === undefined || e.units.includes(unit)) && (!units || e.units.some((u) => units.has(u))) && (!text || e.text.toLowerCase().includes(text)));
    return { rows, from, to, given };
  }

  /** What happened in a range of ticks, oldest first. `type`: one of EVENT_TYPES or a list of them (left out:
   *  all but logs, shots and radio, which are many); `faction`, `unit`: only what involved them; `text`: only those
   *  that say it (then of every type unless asked). Paged by `from`. */
  events(a: Args = {}): string {
    return this.answer(() => {
      const { rows, from, to, given } = this.eventList(a);
      const faction = this.factionArg(a), unit = this.unitArg(a, 'unit', false), text = typeof a.text === 'string' && a.text ? a.text : undefined;
      const what = [given ? `of type ${given.join(', ')}` : text ? 'of every type' : 'of every type but log, shot and radio', ...(faction === undefined ? [] : [`involving ${this.fname(faction)}`]), ...(unit === undefined ? [] : [`involving ${this.label(unit)}`]), ...(text ? [`saying "${clip(text, 40)}"`] : [])].join(', ');
      return this.page(`Events in ticks ${from} to ${to}, ${what}: ${rows.length}.`, rows.map((e) => `tick ${e.t} [${e.type}] ${e.text}`), a, 'None.');
    });
  }

  // ---------- units ----------

  /** One unit from first to last: when and as what it was built, whose it was, what it ran, where it went (a
   *  sampled path), what it carried, the damage it took and did, and how it ended. `from_tick` and `to_tick`
   *  narrow the path and the figures to a stretch of its life. */
  unitLife(a: Args = {}): string {
    return this.answer(() => {
      const id = this.unitArg(a)!, u = this.info.get(id)!;
      if (!this.mine(id)) throw new Bad(`unit ${id} was never yours: you can follow only your own units`);
      const [lo, hi] = this.range(a);
      const from = Math.max(lo, u.first), to = Math.min(hi, u.last);
      if (from > to) throw new Bad(`unit ${id} is in the record only from tick ${u.first} to tick ${u.last}`);
      const out: string[] = [];
      const first = this.row(u.first, id)!;
      out.push(u.kind === 'base' ? `#${id}: the base of ${this.fname(u.faction)} at (${first[X]},${first[Y]}).`
        : `#${id}: a bot built as ${this.design(u.parts)} (design ${u.parts}) for ${this.fname(u.faction)}` + (u.built === undefined ? `, first in the record at tick ${u.first}.` : ` at tick ${u.built}.`));
      out.push(`In the record from tick ${u.first} to tick ${u.last}${from !== u.first || to !== u.last ? `; what follows covers ticks ${from} to ${to}` : ''}.`);
      // One pass over its rows.
      const pts: [number, number, number][] = [], owners: string[] = [], programs: string[] = [], towed: string[] = [];
      let prev: number[] | undefined, moved = 0, maxOre = [0, from], maxCargo = [0, from], minCharge = [Infinity, from], linked = 0, rows = 0;
      for (let t = from; t <= to; t++) {
        const r = this.row(t, id);
        if (!r) continue;
        rows++; pts.push([t, r[X], r[Y]]);
        if (prev) moved += Math.abs(r[X] - prev[X]) + Math.abs(r[Y] - prev[Y]);
        if (!prev || prev[FACTION] !== r[FACTION]) owners.push(`${this.fname(r[FACTION])} from tick ${t}`);
        if (!prev || prev[PROGRAM] !== r[PROGRAM]) programs.push(`${this.design(r[PROGRAM])} from tick ${t}`);
        if (r[TOWING] && prev?.[TOWING] !== r[TOWING]) towed.push(`#${r[TOWING]} from tick ${t}`);
        if (r[ORE] > maxOre[0]) maxOre = [r[ORE], t];
        if (r[CARGO_CRYSTAL] > maxCargo[0]) maxCargo = [r[CARGO_CRYSTAL], t];
        if (r[CHARGE] < minCharge[0]) minCharge = [r[CHARGE], t];
        linked += r[LINKED];
        prev = r;
      }
      const a0 = this.row(pts[0][0], id)!, z = prev!;
      const few = (l: string[]) => (l.length > LIMITS.few ? [...l.slice(0, LIMITS.few), `and ${l.length - LIMITS.few} more`] : l).join('; ');
      out.push(`Owner: ${few(owners)}.`);
      if (u.kind === 'bot' || z[PROGRAM] >= 0) out.push(`Program: ${few(programs)}.` + (u.kind === 'bot' ? ` Firmware it carried at tick ${to}: ${this.design(z[FIRMWARE])}.` : ''));
      if (u.kind === 'bot') {
        const step = Math.max(1, Math.ceil((pts.length - 1) / (LIMITS.path - 1))), path: string[] = [];
        for (let i = 0; i < pts.length; i += step) path.push(`${pts[i][0]}: ${pts[i][1]},${pts[i][2]}`);
        const end = pts[pts.length - 1];
        if ((pts.length - 1) % step) path.push(`${end[0]}: ${end[1]},${end[2]}`);
        out.push(`Path (tick: x,y; ${pts.length > path.length ? `every ${step} ticks` : 'every tick'}): ${path.join(' · ')}`);
        out.push(`Moved ${plural(moved, 'cell')} in ${plural(rows, 'tick')}; in radio contact with its base for ${linked} of them.`);
        out.push(`Carried: most ore ${maxOre[0]}${maxOre[0] ? ` (tick ${maxOre[1]})` : ''}, most cargo crystal ${maxCargo[0]}${maxCargo[0] ? ` (tick ${maxCargo[1]})` : ''}; at tick ${to}: ore ${z[ORE]}, cargo crystal ${z[CARGO_CRYSTAL]}. Battery (watt-ticks): ${a0[CHARGE]} at tick ${from}, lowest ${minCharge[0]} (tick ${minCharge[1]}), ${z[CHARGE]} at tick ${to}.`);
        if (towed.length) out.push(`Towed: ${few(towed)}.`);
      } else out.push(`Stores: ore ${a0[ORE]} at tick ${from}, ${z[ORE]} at tick ${to}; crystal ${a0[CHARGE]} at tick ${from}, ${z[CHARGE]} at tick ${to}.`);
      // What the tick records say it did and had done to it.
      let took = 0, tookN = 0, firstHit = -1, dealt = 0, dealtN = 0, sent = 0, heard = 0, tSent = 0, tGot = 0, logs = 0, traps: string[] = [];
      const by = new Set<number>(), at = new Set<number>();
      for (let t = from; t <= to; t++) {
        const rec = this.ticks[t];
        for (const s of rec.shots) {
          if (s[1] === id) { took += s[2]; tookN++; by.add(s[0]); if (firstHit < 0) firstHit = t; }
          if (s[0] === id) { dealt += s[2]; dealtN++; at.add(s[1]); }
        }
        for (const x of rec.tx) if (x[0] === id) sent++;
        for (const x of rec.rx) if (x[0] === id) heard++;
        for (const x of rec.touch) { if (x[0] === id) tSent++; if (x[1] === id) tGot++; }
        for (const l of rec.logs) if (l[0] === id) logs++;
        for (const x of rec.traps) if (x[0] === id) traps.push(`tick ${t}: ${clip(oneLine(x[1]), 100)}${x[2] ? ` ${stopText({ line: x[2], inCall: !!x[3] }, this.fileOf(id, t))}` : ''}`);
      }
      const ids = (s: Set<number>) => clip([...s].map((x) => this.label(x)).join(', '), 160);
      out.push(`Damage: hit points ${a0[HP]} at tick ${from}, ${z[HP]} at tick ${to}. Took ${took} in ${plural(tookN, 'shot')}${tookN ? ` (first at tick ${firstHit}; from ${ids(by)})` : ''}; dealt ${dealt} in ${plural(dealtN, 'shot')}${dealtN ? ` (at ${ids(at)})` : ''}.`);
      out.push(`Signals: sent ${plural(sent, 'radio word')}, heard ${heard}; sent ${plural(tSent, 'touch packet')}, was sent ${tGot}. Log lines: ${logs}.` + (traps.length ? ` Its program stopped: ${few(traps)}.` : ''));
      const last = this.row(u.last, id)!;
      out.push('End: ' + (u.end ? `${u.end.how} at tick ${u.end.tick}, last at (${last[X]},${last[Y]}).` : u.last < this.last ? `gone from the record after tick ${u.last}, last at (${last[X]},${last[Y]}).` : `still on the map at the last tick (${this.last}), at (${last[X]},${last[Y]}) with ${last[HP]} hit points.`)
        + (u.hauled ? ` Its wreck was hauled into ${this.fname(u.hauled.by)}'s base at tick ${u.hauled.tick}.` : ''));
      return out.join('\n');
    });
  }

  private depositsAt(t: number): Map<string, { x: number; y: number; kind: 'ore' | 'crystal'; amount: number }> {
    const out = new Map(this.replay.header.map.deposits.map((d) => [`${d.x},${d.y}`, { x: d.x, y: d.y, kind: d.kind, amount: d.amount }]));
    for (let i = 0; i <= t; i++) for (const [x, y, amount] of this.ticks[i].deposits) {
      const d = out.get(`${x},${y}`);
      if (d) { d.amount = amount; if (amount <= 0 && d.kind === 'ore') out.delete(`${x},${y}`); }
    }
    return out;
  }

  /** The ground around a cell at a tick as a small text map, with a legend and a table of the units, wrecks and
   *  deposits in it. `radius`: cells each way (default LIMITS.radius, at most LIMITS.radiusMax). */
  mapAt(a: Args = {}): string {
    return this.answer(() => {
      const t = this.tickArg(a), map = this.replay.header.map;
      const cx = int(a, 'x', { min: 0, max: map.width - 1 }), cy = int(a, 'y', { min: 0, max: map.height - 1 });
      const r = int(a, 'radius', { min: 1, max: LIMITS.radiusMax, def: LIMITS.radius });
      const x0 = Math.max(0, cx - r), x1 = Math.min(map.width - 1, cx + r), y0 = Math.max(0, cy - r), y1 = Math.min(map.height - 1, cy + r);
      const inside = (x: number, y: number) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
      const grid: string[][] = [];
      for (let y = y0; y <= y1; y++) grid.push([...map.rows[y].slice(x0, x1 + 1)]);
      const put = (x: number, y: number, c: string) => { grid[y - y0][x - x0] = c; };
      const rec = this.ticks[t], table: string[] = [];
      for (const d of this.depositsAt(t).values()) if (inside(d.x, d.y)) { put(d.x, d.y, d.kind === 'ore' ? '$' : '%'); table.push(`${d.kind} deposit at (${d.x},${d.y}): ${d.amount} left`); }
      for (const w of rec.wrecks) if (inside(w[1], w[2])) { put(w[1], w[2], 'x'); table.push(`wreck of ${this.label(w[0])} at (${w[1]},${w[2]})${w[4] ? `, towed by #${w[4]}` : ''}`); }
      const units: string[] = [];
      for (const u of rec.units) {
        if (!inside(u[X], u[Y])) continue;
        put(u[X], u[Y], String.fromCharCode((u[KIND] ? 65 : 97) + u[FACTION]));
        units.push(`${this.label(u[ID], t)} at (${u[X]},${u[Y]}): hp ${u[HP]}, ${u[KIND] ? `ore ${u[ORE]}, crystal ${u[CHARGE]}` : `battery ${u[CHARGE]} Wt, ore ${u[ORE]}, cargo crystal ${u[CARGO_CRYSTAL]}${u[TOWING] ? `, towing #${u[TOWING]}` : ''}, ${u[LINKED] ? 'in contact' : 'out of contact'}, runs ${this.design(u[PROGRAM])}`}`);
      }
      const fs = this.replay.header.factions;
      const head = [`Tick ${t}, cells x ${x0} to ${x1} (left to right), y ${y0} to ${y1} (top to bottom):`,
        ...grid.map((row, i) => `${String(y0 + i).padStart(3)} ${row.join('')}`),
        `Legend: . open, # mountain, ~ water, $ ore, % crystal, x wreck; a base is a capital and a bot a small letter: ${fs.map((f, i) => `${String.fromCharCode(65 + i)}/${String.fromCharCode(97 + i)} ${clip(f.name, 20)}`).join(', ')}. A cell shows the last thing listed below that stands on it.`,
        `In it: ${plural(units.length, 'unit')}, ${plural(table.length, 'other thing')}.`];
      return this.page(head.join('\n'), [...units, ...table], a, 'Nothing but ground.');
    });
  }

  /** One unit (or the wreck it left) at a tick, by re-simulation: its program, whether it still runs, its
   *  module-level variables (paged by `from`), how much of its memory changed in that tick, and, with `mem_from`
   *  (and `mem_len`), a range of its memory in hex. */
  inspect(a: Args = {}): string {
    return this.answer(() => {
      const t = this.tickArg(a), id = this.unitArg(a)!;
      const memFrom = opt(a, 'mem_from', { min: 0, max: 65535 }), memLen = int(a, 'mem_len', { min: 1, max: LIMITS.memMax, def: LIMITS.mem });
      const x = this.resim.inspect(t, id);
      if (!x) { const u = this.info.get(id)!; throw new Bad(`unit ${id} is neither on the map nor a wreck at tick ${t} (it is in the record from tick ${u.first} to tick ${u.last})`); }
      const ref = (p: { id: number } | null) => (p ? `${this.design(p.id)} (design ${p.id})` : 'none');
      const head = [`${this.label(id, t)} at tick ${t}: ${x.state === 'wreck' ? 'a wreck; this is the state it was destroyed with' : `a ${x.kind} on the map`}.`,
        `Program: ${ref(x.program)}${x.kind === 'bot' ? `; built as ${ref(x.built)}; carries ${ref(x.firmware)} as firmware` : ''}. ${x.state === 'wreck' ? 'It no longer runs.' : x.stopped ? `It has stopped for good: ${clip(oneLine(x.stopped), 160)}.` : x.program ? 'It runs.' : 'Nothing runs on it.'}`,
        'Source line: not available. A program runs as compiled WebAssembly and the record keeps no line positions; read its source with design_source and its variables below.'];
      if (x.memory) {
        const spans: string[] = [];
        if (x.changed) for (let i = 0; i < 65536 && spans.length <= LIMITS.few; i++) {
          if (!x.changed[i]) continue;
          let j = i;
          while (j + 1 < 65536 && x.changed[j + 1]) j++;
          spans.push(j > i ? `${hex(i, 4)}-${hex(j, 4)}` : hex(i, 4));
          i = j;
        }
        head.push(`Memory: ${x.changed ? `${plural(x.changedCount, 'byte')} of 65536 changed in this tick${spans.length ? ` (${spans.slice(0, LIMITS.few).join(', ')}${spans.length > LIMITS.few ? ', …' : ''})` : ''}` : 'nothing to compare with the tick before'}.`);
        if (memFrom !== undefined) {
          const end = Math.min(65536, memFrom + memLen);
          head.push(`Bytes ${hex(memFrom, 4)} to ${hex(end - 1, 4)}:`);
          for (let at = memFrom; at < end; at += 16) head.push(`  ${hex(at, 4).slice(2)}: ${[...x.memory.subarray(at, Math.min(end, at + 16))].map((b) => b.toString(16).padStart(2, '0')).join(' ')}`);
        }
      } else head.push('Memory: none (no program has run on it).');
      head.push(`Variables (module level; * changed in this tick): ${x.globals.length}.`);
      return this.page(head.join('\n'), x.globals.map((g) => `  ${g.name} = ${g.value}${g.changed ? ' *' : ''}`), a, '  none') + this.warning();
    });
  }

  // ---------- designs ----------

  /** Every design in the replay: number, name, kind, owner, parts, size of its source and how many were built. */
  designs(a: Args = {}): string {
    return this.answer(() => {
      const rows = [...this.replay.designs].sort((x, y) => x.id - y.id).map((d) => {
        const parts = d.parts ? Object.entries(d.parts).map(([k, v]) => `${k} ${v}`).join(' ') : '';
        return `${d.id} ${this.design(d.id)}: ${d.kind} design of ${this.fname(d.faction)}, ${plural(d.source.split('\n').length, 'line')}` + (d.kind === 'bot' ? `, built ${this.builtOf(d.id)}; parts: ${parts}` : '');
      });
      return this.page(`Designs: ${rows.length}. Read one with design_source.`, rows, a, 'None.');
    });
  }

  /** A design's source, with line numbers, a page at a time (`from`: the line to start at). */
  source(a: Args = {}): string {
    return this.answer(() => {
      const id = int(a, 'design'), d = this.replay.designs.find((x) => x.id === id);
      if (!d) throw new Bad(`there is no design ${id}. Designs: ${this.replay.designs.map((x) => `${x.id} ${this.design(x.id)}`).join(', ') || 'none'}`);
      const lines = d.source.split('\n');
      return this.page(`Design ${id} ${this.design(id)}, ${d.kind} program of ${this.fname(d.faction)}, ${plural(lines.length, 'line')}:`, lines.map((l, i) => `${i + 1}: ${l}`), a, '(empty)', LIMITS.chars / 4);
    });
  }

  // ---------- signals ----------

  /** Radio in a range of ticks: each word sent, with its true sender, channel, word and power (range radio only), and who heard what
   *  on the next tick (a receiver hears the XOR of overlapping words). Filter by `channel`, `sender` (a unit) or
   *  `word`. Paged by `from`. */
  radio(a: Args = {}): string {
    return this.answer(() => {
      const [from, to] = this.range(a);
      const ch = opt(a, 'channel', { min: 0 }), sender = this.unitArg(a, 'sender', false), w = opt(a, 'word');
      const rows: string[] = [], open = (this.replay.header.rules as { radio?: string }).radio === 'open';
      for (let t = from; t <= to; t++) {
        const rec = this.ticks[t];
        for (const [id, c, sent, power] of rec.tx) {
          if ((ch !== undefined && c !== ch) || (sender !== undefined && id !== sender) || (w !== undefined && (sent | 0) !== (w | 0))) continue;
          const s = this.row(t, id);
          // Those in range and tuned in. A sender destroyed in the same tick has no position in the record: then everyone on the channel.
          // Open radio (power 0) reaches everyone on the channel.
          const got = rec.rx.filter((r) => { const u = this.row(t, r[0]); return r[1] === c && r[0] !== id && (open || !s || !u || dist2(s[X], s[Y], u[X], u[Y]) <= power * power); })
            .map((r) => `#${r[0]}${(r[2] | 0) === (sent | 0) ? '' : ` as ${hex(r[2])} (mixed with another word)`}`);
          rows.push(`tick ${t}: ${this.label(id, t)}${s ? ` at (${s[X]},${s[Y]})` : ''} sent ${word(sent)} on channel ${c}${open ? '' : `, power ${power}`}; heard by ${got.length ? clip(got.join(', '), 110) : 'nobody'}`);
        }
      }
      const what = [...(ch === undefined ? [] : [`on channel ${ch}`]), ...(sender === undefined ? [] : [`sent by ${this.label(sender)}`]), ...(w === undefined ? [] : [`of the word ${word(w)}`])].join(', ');
      return this.page(`Radio words sent in ticks ${from} to ${to}${what ? ', ' + what : ''}: ${rows.length}. The sender shown is the true one; a word is heard on the tick after it is sent.`, rows, a, 'None.');
    });
  }

  /** Touch packets in a range of ticks: who handed how many bytes to whom. `unit`: only those it sent or was
   *  sent. The record keeps a packet's length, not its bytes. Paged by `from`. */
  touches(a: Args = {}): string {
    return this.answer(() => {
      const [from, to] = this.range(a), unit = this.unitArg(a, 'unit', false);
      const rows: string[] = [];
      for (let t = from; t <= to; t++) for (const [f, to2, len] of this.ticks[t].touch) {
        if (unit !== undefined && f !== unit && to2 !== unit) continue;
        const ordered = (this.cmds.get(t) ?? []).flat().some((c) => (c.t === 'touch' || c.t === 'reflash') && c.unitId === to2) && this.info.get(f)?.kind === 'base';
        rows.push(`tick ${t}: ${this.label(f, t)} → ${this.label(to2, t)}, ${plural(len, 'byte')}` + (ordered ? ' (on its agent\'s order: the bytes are in that command, see list_events type command)' : ''));
      }
      return this.page(`Touch packets in ticks ${from} to ${to}${unit === undefined ? '' : ` to or from ${this.label(unit)}`}: ${rows.length}. Only lengths are recorded; to see what a packet did, inspect the receiver on the next tick.`, rows, a, 'None.');
    });
  }

  // ---------- agents ----------

  /** A transcript as rows: what the agent reasoned and said, and each tool call with its result. */
  private transcript(w: WakeLine): string[] {
    const out: string[] = [], calls = new Map<string, number>();
    const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
    const str = (v: unknown) => (typeof v === 'string' ? oneLine(v) : json(v));
    const call = (name: unknown, input: unknown) => `called ${str(name)} ${clip(json(input ?? {}), 160)}`;
    const result = (text: unknown, bad: unknown) => ` → ${bad ? 'error: ' : ''}${clip(str(text ?? ''), 160)}`;
    let first = true;
    for (const e of w.transcript ?? []) {
      if (!isObj(e)) continue;
      if (typeof e.name === 'string' && 'result' in e) { out.push(call(e.name, e.input) + result(e.result, e.isError)); continue; } // the scripted agent's tool log
      const user = e.role !== 'assistant';
      for (const b of Array.isArray(e.content) ? e.content : typeof e.content === 'string' ? [{ type: 'text', text: e.content }] : []) {
        if (!isObj(b)) continue;
        if (b.type === 'text') {
          // The first message repeats the report: only what the harness added to it is shown.
          let text = String(b.text ?? '');
          if (user && first && w.observation?.text && text.startsWith(w.observation.text)) text = text.slice(w.observation.text.length);
          if (text.trim()) out.push(`${user ? 'was told' : 'said'}: ${oneLine(text)}`);
        } else if (b.type === 'reasoning') out.push(`reasoned: ${str(b.text ?? '')}`);
        else if (b.type === 'tool_use') { if (typeof b.id === 'string') calls.set(b.id, out.length); out.push(call(b.name, b.badJson ?? b.input)); }
        else if (b.type === 'tool_result') { const i = calls.get(String(b.id)); if (i === undefined) out.push(`result of an unknown call${result(b.text, b.isError)}`); else out[i] += result(b.text, b.isError); }
        first = false;
      }
    }
    return out.map((r, i) => `  ${i + 1} ${r}`);
  }
  private wakeArg(a: Args): { f: number; i: number; w: WakeLine; list: WakeLine[] } {
    const f = this.factionArg(a, 'faction', true)!, list = this.wakesOf[f];
    if (!list.length) throw new Bad(`${this.fname(f)} has no wake-ups in the record`);
    const i = int(a, 'index', { min: 1, def: 1 });
    if (i > list.length) throw new Bad(`${this.fname(f)} has only ${plural(list.length, 'wake-up')}`);
    return { f, i, w: list[i - 1], list };
  }

  /** A faction's wake-ups, one row each: tick, what its agent did, and the start of what it said. Paged by `from`. */
  wakes(a: Args = {}): string {
    return this.answer(() => {
      const f = this.factionArg(a, 'faction', true)!, list = this.wakesOf[f];
      const rows = list.map((w, i) => {
        const next = w.next ? ` Next asked for: tick ${w.tick + w.next.every}.` : '';
        if (w.skipped) return `${i + 1}, tick ${w.tick}: lost (${oneLine(w.skipped)}).${next}`;
        const items = this.transcript(w), said = items.find((x) => /^ +\d+ said: /.test(x));
        const error = this.endedOnError(w);
        return `${i + 1}, tick ${w.tick}: ${plural(items.filter((x) => /^ +\d+ called /.test(x)).length, 'tool call')}, ${plural(w.commands?.length ?? 0, 'command')}, ${plural(w.dms?.length ?? 0, 'message')} sent` + (error ? `; ended on an error (${clip(oneLine(error), 160)})` : '') + (said ? `; ${said.replace(/^ +\d+ /, '')}` : '') + `.${next}`;
      });
      return this.page(`Wake-ups of ${this.fname(f)} (model ${clip(this.replay.header.factions[f].model, 60)}): ${rows.length}. ${this.afterLast(f)} Read one with agent_wake (index is the first number of a row).`, rows, a, 'None.');
    });
  }

  /** The error a wake-up's turn ended on, as its harness wrote it in the transcript ("[error: ...]"), if it did. */
  private endedOnError(w: WakeLine): string | undefined {
    const said = ((w.transcript ?? []) as { role?: string; content?: unknown }[]).filter((m) => m?.role === 'assistant').at(-1);
    const parts = Array.isArray(said?.content) ? (said!.content as { type?: string; text?: string }[]) : [];
    const last = parts.filter((p) => p?.type === 'text' && typeof p.text === 'string').at(-1)?.text?.trim();
    return last?.startsWith('[error: ') ? last.slice(8, -1) : undefined;
  }

  /** Why a faction's agent was not woken after its last wake-up: so that a wake-up due after the end, or a spent
   *  budget, is not taken for a broken agent (match 4nhhhcz3oe4g9rir's commentary said Gemini's agent "errors out for
   *  good" after a wake-up that ended on a provider error, when its next was simply due after the match ended). */
  private afterLast(f: number): string {
    const list = this.wakesOf[f], w = list.at(-1);
    if (!w) return 'Its agent was never woken.';
    const end = this.replay.end?.tick ?? this.last, b = this.replay.header.budget;
    const tokens = list.reduce((a, x) => a + (x.usage ? Math.max(0, x.usage.input - x.usage.cacheRead) + x.usage.output : 0), 0);
    const ms = list.reduce((a, x) => a + (x.ms ?? 0), 0);
    const spent = b?.tokens && tokens >= b.tokens ? 'token' : b?.ms && ms >= b.ms ? 'time' : undefined;
    const fell = [...this.info.values()].some((u) => u.kind === 'base' && u.faction === f && u.end);
    const due = w.next ? w.tick + w.next.every : undefined;
    const why = spent ? `its ${spent} budget for the match was spent, so it was woken no more and its programs played on alone`
      : fell ? 'its side was eliminated'
      : due !== undefined && due > end ? `its next wake-up was due at tick ${due}, after the match ended at tick ${end}, and nothing woke it sooner: it was not woken again because the match was over, not because anything failed`
      : due !== undefined ? `it had asked to be woken next at tick ${due}; the match ended at tick ${end}` : `the match ended at tick ${end}`;
    return `After its last wake-up (tick ${w.tick}) ${why}.`;
  }

  /** One wake-up. `show`: "transcript" (default: the report it was shown in brief, the commands and messages, then
   *  what it reasoned, said and called, paged by `from`), "report" (the whole report, by line) or "notes" (its notes
   *  after the wake-up, by line). */
  wake(a: Args = {}): string {
    return this.answer(() => {
      const { f, i, w, list } = this.wakeArg(a), show = a.show ?? 'transcript';
      const title = `${this.fname(f)}'s wake-up ${i} of ${list.length}, at tick ${w.tick}`;
      if (show === 'report') return this.page(`${title}: the report it was shown.`, (w.observation?.text ?? '').split('\n'), a, '(empty)');
      if (show === 'notes') return this.page(`${title}: its notes afterwards.`, (w.notes ?? '').split('\n'), a, '(empty)');
      if (show !== 'transcript') throw new Bad('show must be "transcript", "report" or "notes"');
      const report = w.observation?.text ?? '';
      const head = [`${title}.${w.skipped ? ` Lost: ${clip(oneLine(w.skipped), 200)}.` : ''}`,
        `Shown (${report.length > LIMITS.report ? `the first ${LIMITS.report} of ${report.length} characters; show = "report" for all` : 'in full'}): ${clip(oneLine(report), LIMITS.report)}`];
      if (w.usage) head.push(`Model calls ${w.usage.calls}; tokens in ${w.usage.input}, out ${w.usage.output}.`);
      head.push(`Commands accepted: ${clip((w.commands ?? []).map((c) => this.commandText(c)).join('; ') || 'none', 600)}.`);
      const sent = (w.dms ?? []).map((d) => `to ${this.fname(d.to)}: "${clip(oneLine(d.text), 200)}"`);
      head.push(`Messages sent: ${clip(sent.join('; ') || 'none', 700)}.`);
      // What was waiting for it: sent to it since its previous wake-up that was not lost.
      let since = -1;
      for (let k = i - 2; k >= 0; k--) if (!list[k].skipped) { since = list[k].tick; break; }
      const got = this.dms().filter((d) => d.to === f && d.tick < w.tick && d.tick >= since).map((d) => `from ${this.fname(d.from)} (tick ${d.tick}): "${clip(oneLine(d.text), 200)}"`);
      head.push(`Messages waiting for it: ${clip(got.join('; ') || 'none', 700)}.`);
      head.push(`Notes afterwards: ${w.notes ? `${w.notes.length} characters (show = "notes")` : 'none'}.`);
      const error = this.endedOnError(w);
      if (error) head.push(`Its turn ended on an error from its model or harness: ${clip(oneLine(error), 300)}. That ended this wake-up only; whether it was woken again is on the next line.`);
      head.push(i < list.length ? `Next wake-up: tick ${list[i].tick}${w.next ? ` (it had asked for tick ${w.tick + w.next.every})` : ''}.` : this.afterLast(f));
      const items = this.transcript(w);
      head.push(`Transcript: ${plural(items.length, 'item')}.`);
      return this.page(head.join('\n'), items, a, '  nothing recorded', LIMITS.item);
    });
  }

  /** The words a faction sent with its concession, if any. */
  private partingWords(f: number): string | undefined {
    for (const w of this.replay.wakes) if (w.faction === f) for (const d of w.dms ?? []) if (d.parting) return d.text;
    return undefined;
  }

  private dms(): { tick: number; from: number; to: number; text: string }[] {
    return [...this.replay.wakes].sort((a, b) => a.tick - b.tick || a.faction - b.faction).flatMap((w) => (w.dms ?? []).map((d) => ({ tick: w.tick, from: w.faction, to: d.to, text: d.text })));
  }
  /** Direct messages between agents in a range of ticks. `faction`: only those it sent or received. A message is
   *  read at the recipient's next wake-up. Paged by `from`. */
  messages(a: Args = {}): string {
    return this.answer(() => {
      const f = this.factionArg(a);
      const from = int(a, 'from_tick', { min: 0, def: 0 }), to = int(a, 'to_tick', { min: 0, def: Infinity });
      if (from > to) throw new Bad(`from_tick (${from}) is after to_tick (${to})`);
      const rows = this.dms().filter((d) => d.tick >= from && d.tick <= to && (f === undefined || d.from === f || d.to === f)).map((d) => `tick ${d.tick}: ${this.fname(d.from)} → ${this.fname(d.to)}: "${oneLine(d.text)}"`);
      return this.page(`Direct messages${f === undefined ? '' : ` to or from ${this.fname(f)}`}${a.from_tick === undefined && a.to_tick === undefined ? '' : ` sent in ticks ${from} to ${to === Infinity ? 'the end' : to}`}: ${rows.length}.`, rows, a, 'None.', LIMITS.item);
    });
  }

  // ---------- counterfactual ----------

  /**
   * Run the match again from the start of tick `from` for `count` ticks with some transmissions or touch packets
   * taken out, beside the record. The state at `from` comes from the re-simulation; the re-run is a second match of
   * the same simulator with the same compiled programs, given the recorded commands at the recorded ticks. With
   * nothing removed it reproduces the record, hashes included. Throws on a bad argument; `counterfactual` is the
   * one that answers in text.
   */
  rerun(from: number, count: number, removals: readonly Removal[]): Rerun {
    const h = this.replay.header, resim = this.resim;
    const to = Math.min(this.last, from + count - 1);
    const snap = resim.seekTick(from).snapshot();
    const fork = new Match({ map: loadMap(h.map, h.factions.length), seed: h.seed, factions: h.factions.map((f) => ({ name: f.name, site: f.site })), rules: h.rules, parts: h.parts });
    for (const d of [...this.replay.designs].sort((x, y) => x.id - y.id)) fork.registerDesign({ faction: d.faction, name: d.name, kind: d.kind, parts: d.parts, source: d.source, wasm: b64decode(d.wasm) });
    fork.restore(snap);
    const out: Rerun = { from, to, records: [], hashes: [], same: [], checkpoints: [], dropped: { radio: 0, touch: 0 }, refused: 0, firstDifference: null, units: [], onlyRecord: [], onlyRerun: [] };
    if (removals.length) fork.drop = (kind, sender, channelOrTo) => {
      const t = fork.state.tick;
      const hit = removals.some((r) => r.tick === t && r.sender === sender && (kind === 'tx' ? r.kind !== 'touch' && (r.channel === undefined || r.channel === channelOrTo) : r.kind !== 'radio' && r.channel === undefined));
      if (hit) out.dropped[kind === 'tx' ? 'radio' : 'touch']++;
      return hit;
    };
    const recorded = new Map(this.replay.hashes.map((x) => [x.t, x.h]));
    const diffs = new Map<number, UnitDifference>();
    const mark = (id: number, aspect: string, t: number) => {
      let d = diffs.get(id);
      if (!d) diffs.set(id, (d = { id, aspects: [] }));
      if (!d.aspects.some((x) => x[0] === aspect)) d.aspects.push([aspect, t]);
    };
    const has = (id: number, aspect: string) => !!diffs.get(id)?.aspects.some((x) => x[0] === aspect);
    /** Rows gathered by the unit in column `col`, as text to compare. */
    const per = (rows: readonly (readonly unknown[])[], col: number) => { const m = new Map<number, string>(); for (const r of rows) m.set(r[col] as number, (m.get(r[col] as number) ?? '') + json(r)); return m; };
    const compare = (a: Map<number, string>, b: Map<number, string>, aspect: string, t: number) => { for (const id of new Set([...a.keys(), ...b.keys()])) if (a.get(id) !== b.get(id)) mark(id, aspect, t); };
    for (let t = from; t <= to; t++) {
      for (const list of this.cmds.get(t) ?? []) out.refused += fork.apply(list).filter((r) => !r.ok).length;
      const got = fork.tick(), want = this.ticks[t];
      const truth = resim.seekTick(t + 1), hash = stateHash(fork);
      // The recorded match's own hash after this tick, worked out once: a state hash is most of what a re-run costs.
      let real = this.hashAfter.get(t);
      if (real === undefined) this.hashAfter.set(t, (real = stateHash(truth)));
      const same = hash === real;
      out.records.push(got); out.hashes.push(hash); out.same.push(same);
      if (recorded.has(t + 1)) out.checkpoints.push({ tick: t + 1, same: recorded.get(t + 1) === hash });
      const { k: _k, ...rest } = want;
      if (same && json(rest) === json(got)) continue;
      out.firstDifference ??= t;
      const a = new Map(want.units.map((r) => [r[ID], r])), b = new Map(got.units.map((r) => [r[ID], r]));
      for (const id of new Set([...a.keys(), ...b.keys()])) {
        const p = a.get(id), q = b.get(id);
        if (!p || !q) { mark(id, p ? 'on the map in the record only' : 'on the map in the re-run only', t); continue; }
        if (p[X] !== q[X] || p[Y] !== q[Y]) mark(id, 'position', t);
        if (p[HP] !== q[HP]) mark(id, 'hit points', t);
        if (p[FACTION] !== q[FACTION]) mark(id, 'owner', t);
        if (p[PROGRAM] !== q[PROGRAM] || p[FIRMWARE] !== q[FIRMWARE]) mark(id, 'program', t);
        if (p[CHARGE] !== q[CHARGE] || p[ORE] !== q[ORE] || p[CARGO_CRYSTAL] !== q[CARGO_CRYSTAL]) mark(id, 'charge or cargo', t);
        if (p[TOWING] !== q[TOWING] || p[LINKED] !== q[LINKED]) mark(id, 'tow or radio contact', t);
      }
      compare(per(want.rx, 0), per(got.rx, 0), 'radio heard', t);
      compare(per(want.tx, 0), per(got.tx, 0), 'radio sent', t);
      compare(per(want.touch, 0), per(got.touch, 0), 'touch packets sent', t);
      compare(per(want.shots, 0), per(got.shots, 0), 'shots fired', t);
      // A trap's line is reporting only, and a re-run may have no line table for the program: not a difference.
      const stops = (r: TickRecord) => r.traps.map(([id, why]): [number, string] => [id, why]);
      compare(per([...want.logs, ...stops(want)], 0), per([...got.logs, ...stops(got)], 0), 'logs', t);
      const evA = want.ev.map(json), evB = got.ev.map(json);
      want.ev.forEach((e, i) => { if (!evB.includes(evA[i])) { out.onlyRecord.push({ tick: t, ev: e }); if (e.id !== undefined) mark(e.id, 'events', t); } });
      got.ev.forEach((e, i) => { if (!evA.includes(evB[i])) { out.onlyRerun.push({ tick: t, ev: e }); if (e.id !== undefined) mark(e.id, 'events', t); } });
      // What the programs hold, for units in both.
      for (const id of b.keys()) {
        if (!a.has(id)) continue;
        if (!has(id, 'variables') && json(truth.globalsOf(id)) !== json(fork.globalsOf(id))) mark(id, 'variables', t);
        if (has(id, 'memory')) continue;
        const m1 = truth.memoryOf(id), m2 = fork.memoryOf(id);
        if (m1 && m2 && m1.some((v, i) => v !== m2[i])) mark(id, 'memory', t);
      }
    }
    const end = this.ticks[to], endRun = out.records[out.records.length - 1];
    out.units = [...diffs.values()].sort((x, y) => x.aspects[0][1] - y.aspects[0][1] || x.id - y.id)
      .map((d) => ({ ...d, record: end.units.find((r) => r[ID] === d.id), rerun: endRun.units.find((r) => r[ID] === d.id) }));
    return out;
  }

  private removalsArg(a: Args, from: number, to: number): Removal[] {
    const list = a.remove ?? [];
    if (!Array.isArray(list)) throw new Bad('remove must be a list of { tick, sender } (with channel or kind to narrow it)');
    if (list.length > LIMITS.removals) throw new Bad(`remove holds at most ${LIMITS.removals} entries`);
    return list.map((x, i) => {
      if (typeof x !== 'object' || x === null) throw new Bad(`remove[${i}] must be an object: { tick, sender }`);
      const r = x as Args, where = `remove[${i}]`;
      const named = (k: string) => { try { return opt(r, k); } catch (e) { throw new Bad(`${where}: ${(e as Error).message}`); } };
      const tick = named('tick'), sender = named('sender'), channel = named('channel'), kind = r.kind ?? undefined;
      if (tick === undefined || sender === undefined) throw new Bad(`${where} needs a tick and a sender`);
      if (kind !== undefined && kind !== 'radio' && kind !== 'touch') throw new Bad(`${where}: kind must be "radio" or "touch"`);
      if (kind === 'touch' && channel !== undefined) throw new Bad(`${where}: a touch packet has no channel`);
      if (tick < from || tick > to) throw new Bad(`${where}: tick ${tick} is outside the re-run (ticks ${from} to ${to})`);
      const rec = this.ticks[tick];
      const radio = kind !== 'touch' && rec.tx.some((t) => t[0] === sender && (channel === undefined || t[1] === channel));
      const touch = kind !== 'radio' && channel === undefined && rec.touch.some((t) => t[0] === sender);
      if (!radio && !touch) throw new Bad(`${where}: the record has no ${kind === 'touch' ? 'touch packet' : kind === 'radio' || channel !== undefined ? 'radio word' : 'radio word or touch packet'} sent by unit ${sender} at tick ${tick}${channel === undefined ? '' : ` on channel ${channel}`} (see radio and touches)`);
      return { tick, sender, ...(channel === undefined ? {} : { channel }), ...(kind === undefined ? {} : { kind: kind as 'radio' | 'touch' }) };
    });
  }

  /**
   * What if these signals had not arrived? Re-runs from the start of tick `tick` for `ticks` ticks (default
   * LIMITS.rerun, at most LIMITS.rerunMax) with the transmissions and touch packets named in `remove` taken out
   * (each { tick, sender }, with `channel` for one radio channel or `kind`: "radio" | "touch"), and says which
   * units differ from the record, in what, and from which tick. The sender still sends and pays; nobody receives.
   * Agents are not asked again: their recorded commands are applied as they were. Units paged by `from`.
   */
  counterfactual(a: Args = {}): string {
    return this.answer(() => {
      const from = this.tickArg(a), count = int(a, 'ticks', { min: 1, max: LIMITS.rerunMax, def: LIMITS.rerun });
      const to = Math.min(this.last, from + count - 1);
      const removals = this.removalsArg(a, from, to);
      const key = json([from, to, removals]);
      const run = this.lastRerun?.key === key ? this.lastRerun.run : this.rerun(from, count, removals);
      this.lastRerun = { key, run };
      const what = removals.map((r) => `${r.kind === 'touch' ? 'touch packets' : r.kind === 'radio' || r.channel !== undefined ? 'radio' : 'radio and touch packets'} of #${r.sender} at tick ${r.tick}${r.channel === undefined ? '' : ` on channel ${r.channel}`}`);
      const head = [`Re-run of ticks ${from} to ${to} (${plural(to - from + 1, 'tick')}${to - from + 1 < count ? '; the match ends there' : ''}) without: ${what.join('; ') || 'nothing (this should reproduce the record)'}.`,
        `Taken out: ${plural(run.dropped.radio, 'radio word')}, ${plural(run.dropped.touch, 'touch packet')}. Same simulator and compiled programs as the match; the agents' recorded commands were applied at their ticks, not asked for again${run.refused ? ` (${run.refused} of them were refused in the changed world)` : ''}.`];
      const marks = run.checkpoints.length ? ` ${run.checkpoints.filter((c) => c.same).length} of the replay's ${plural(run.checkpoints.length, 'state hash', 'state hashes')} in this stretch matched.` : '';
      if (run.firstDifference === null) return [...head, `Result: no difference. Every tick record of the re-run is the record's, and its state after every tick is the re-simulated match's.${marks}`].join('\n') + this.warning();
      const still = run.same[run.same.length - 1];
      head.push(`Result: the re-run first differs from the record at tick ${run.firstDifference}; at tick ${to} the whole state is ${still ? 'the same again' : 'still different'}.${marks}`);
      const evText = (l: { tick: number; ev: SimEvent }[]) => clip(l.slice(0, LIMITS.few).map((x) => `tick ${x.tick} ${x.ev.type}${x.ev.id === undefined ? '' : ` #${x.ev.id}`}${x.ev.faction === undefined ? '' : ` (${this.fname(x.ev.faction)})`}`).join('; ') + (l.length > LIMITS.few ? `; and ${l.length - LIMITS.few} more` : ''), 500);
      head.push(`Events in the record only: ${evText(run.onlyRecord) || 'none'}.`, `Events in the re-run only: ${evText(run.onlyRerun) || 'none'}.`);
      head.push(`Units that differ: ${run.units.length} (aspect and the first tick it differed).`);
      const state = (r: number[] | undefined) => (r ? `at (${r[X]},${r[Y]}) hp ${r[HP]}` : 'not on the map');
      const rows = run.units.map((d) => `${this.label(d.id, to)}: ${d.aspects.map(([k, t]) => `${k} ${t}`).join(', ')}. At tick ${to}: record ${state(d.record)}; re-run ${state(d.rerun)}.`);
      return this.page(head.join('\n'), rows, a, 'None: the difference is in state no unit row shows.', LIMITS.item) + this.warning();
    });
  }
}

// ---------- as tools ----------

export interface ToolAnswer { text: string; isError?: boolean }
/** A question as a tool: a ToolDef (name, description, schema) with the function that answers it. */
export interface AnalystTool extends ToolDef { run(analyst: Analyst, args: unknown): ToolAnswer }

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const INT = { type: 'integer' };
const TICK = { type: 'integer', description: 'A tick: the record of that tick, the state after it ran (the viewer\'s frame).' };
const FROM_TICK = { type: 'integer', description: 'First tick. Default 0.' }, TO_TICK = { type: 'integer', description: 'Last tick, inclusive. Default: the last tick.' };
const FROM = { type: 'integer', description: 'Row to start at, from 1: a long answer ends by saying what to pass here for the next part.' };
const A_FACTION = { type: ['integer', 'string'], description: 'A faction, by number or name.' };
const A_UNIT = { type: 'integer', description: 'A unit id: the number after # in other answers.' };

function tool(name: string, description: string, schema: ReturnType<typeof obj>, ask: (a: Analyst, args: Args) => string): AnalystTool {
  return {
    name, description, schema,
    run(analyst, args) {
      const fail = (text: string): ToolAnswer => ({ text: ERR + text, isError: true });
      if (args === null || typeof args !== 'object' || Array.isArray(args)) return fail('arguments must be a JSON object');
      for (const k of schema.required) if ((args as Args)[k] === undefined) return fail(`missing argument "${k}"`);
      for (const k of Object.keys(args)) if (!(k in schema.properties)) return fail(`unknown argument "${k}". Arguments: ${Object.keys(schema.properties).join(', ') || 'none'}`);
      const text = ask(analyst, args as Args);
      return isError(text) ? { text, isError: true } : { text };
    },
  };
}

/** The analyst's questions as tools, in a fixed order: hand `name`, `description` and `schema` to a model, and
 *  answer its call with `run(analyst, input)`. */
export const ANALYST_TOOLS: AnalystTool[] = [
  tool('match_summary', 'The match at a glance: factions and models, result, length, how many of each kind of event, each faction\'s economy over time (bots, ore, crystal, base hit points), first contacts, designs. Start here.', obj({}), (x, a) => x.summary(a)),
  tool('list_events', `What happened in a range of ticks, oldest first. Types: ${EVENT_TYPES.join(', ')}. Without a type, all but log, shot and radio.`,
    obj({ from_tick: FROM_TICK, to_tick: TO_TICK, type: { type: ['string', 'array'], items: { type: 'string', enum: EVENT_TYPES }, description: 'One type, or a list of types.' }, faction: A_FACTION, unit: A_UNIT, from: FROM }), (x, a) => x.events(a)),
  tool('unit_life', 'One unit from first to last: built when and as what, owner, program, a sampled path, what it carried, damage taken and dealt, signals, how it ended. from_tick and to_tick narrow it to a stretch.',
    obj({ unit: A_UNIT, from_tick: FROM_TICK, to_tick: TO_TICK }, ['unit']), (x, a) => x.unitLife(a)),
  tool('map_at', `A small text map of the ground around a cell at a tick, with a legend and a table of the units, wrecks and deposits in it. radius: cells each way, default ${LIMITS.radius}, at most ${LIMITS.radiusMax}.`,
    obj({ tick: TICK, x: INT, y: INT, radius: INT, from: FROM }, ['tick', 'x', 'y']), (x, a) => x.mapAt(a)),
  tool('inspect_unit', `A unit (or its wreck) at a tick, by re-simulation: program, whether it runs, module-level variables, how much memory changed, and with mem_from (0..65535) a range of memory in hex (mem_len bytes, default ${LIMITS.mem}, at most ${LIMITS.memMax}).`,
    obj({ tick: TICK, unit: A_UNIT, mem_from: INT, mem_len: INT, from: FROM }, ['tick', 'unit']), (x, a) => x.inspect(a)),
  tool('list_designs', 'Every design in the replay: number, name, kind, owner, parts, source length, how many were built.', obj({ from: FROM }), (x, a) => x.designs(a)),
  tool('design_source', 'A design\'s program source with line numbers, a page at a time.', obj({ design: { type: 'integer', description: 'The design\'s number, from list_designs.' }, from: FROM }, ['design']), (x, a) => x.source(a)),
  tool('radio', 'Radio words sent in a range of ticks: true sender, channel, word, power, and who heard what. Filter by channel, sender or word.',
    obj({ from_tick: FROM_TICK, to_tick: TO_TICK, channel: INT, sender: A_UNIT, word: { type: ['integer', 'string'], description: 'The 32-bit word, as a number or "0x…".' }, from: FROM }), (x, a) => x.radio(a)),
  tool('touches', 'Touch packets in a range of ticks: who handed how many bytes to whom. unit: only those it sent or was sent.', obj({ from_tick: FROM_TICK, to_tick: TO_TICK, unit: A_UNIT, from: FROM }), (x, a) => x.touches(a)),
  tool('agent_wakes', 'A faction\'s wake-ups, one row each: tick, tool calls, commands, messages, and the start of what its agent said.', obj({ faction: A_FACTION, from: FROM }, ['faction']), (x, a) => x.wakes(a)),
  tool('agent_wake', 'One wake-up of a faction\'s agent: the report it was shown in brief, commands, messages, and what it reasoned, said and called. show: "transcript" (default), "report" (all of the report) or "notes".',
    obj({ faction: A_FACTION, index: { type: 'integer', description: 'Which wake-up, from 1 (the first number of a row of agent_wakes).' }, show: { type: 'string', enum: ['transcript', 'report', 'notes'] }, from: FROM }, ['faction', 'index']), (x, a) => x.wake(a)),
  tool('direct_messages', 'Direct messages between agents, oldest first. faction: only those it sent or received.', obj({ faction: A_FACTION, from_tick: FROM_TICK, to_tick: TO_TICK, from: FROM }), (x, a) => x.messages(a)),
  tool('counterfactual', `What if some signals had not arrived? Re-runs the match from the start of a tick for up to ${LIMITS.rerunMax} ticks (default ${LIMITS.rerun}) in the same simulator, with the named transmissions or touch packets taken out, and says which units' positions, hit points, memory, variables or events differ from the record and from which tick. With nothing removed it reproduces the record. Agents are not asked again.`,
    obj({ tick: { type: 'integer', description: 'The first tick to re-run.' }, ticks: { type: 'integer', description: 'How many ticks to re-run.' },
      remove: { type: 'array', maxItems: LIMITS.removals, description: 'What to take out: everything the sender sent at that tick, or only one radio channel, or only one kind.',
        items: obj({ tick: INT, sender: A_UNIT, channel: INT, kind: { type: 'string', enum: ['radio', 'touch'] } }, ['tick', 'sender']) },
      from: FROM }, ['tick']), (x, a) => x.counterfactual(a)),
];
