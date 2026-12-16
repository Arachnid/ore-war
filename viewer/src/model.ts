// Read-only view of a replay for the viewer: what is where at any frame.
import type { Parts } from '../../src/config';
import { FACTION_COLOURS } from '../../src/palette';
import { defaultLook } from '../../src/look/defaults';
import { DEFAULT_LIVERY, type Livery, type Look } from '../../src/look/types';
import type { DesignLine, Replay, ReplayLine, StyleLine, TickLine } from '../../src/replay/format';
import { addLine } from '../../src/replay/reader';
import { BotNamer } from '../../src/replay/bot-names';
import { sideNames } from './app/names';

export interface UnitView {
  id: number; kind: 'bot' | 'base'; faction: number; x: number; y: number;
  hp: number; maxHp: number; /** a bot: watt-ticks in its battery; a base: crystal in store */ charge: number; battery: number; ore: number; cargoCrystal: number;
  facing: number; towing: number; linked: boolean;
  /** Name of the program it runs, and of the design it was built as (they differ after a reflash). */
  program: string; design: string; programDesign: number; partsDesign: number; parts: Parts | null;
  /** The program it would write to a bot it flashed. */
  firmware: string;
}
export interface WreckView { id: number; x: number; y: number; faction: number; carriedBy: number }
export interface DepositView { x: number; y: number; kind: 'ore' | 'crystal'; amount: number; initial: number }
export interface Standing {
  name: string; model: string; colour: number; alive: boolean; baseHp: number; bots: number; ore: number; crystal: number;
  /** Enemy bots this faction's shots destroyed so far, and the ore they had cost (the tiebreak at the tick cap). */
  kills: number; destroyed: number;
  /** Enemy bots this faction has taken over by flashing them so far. */
  taken: number;
}
/** A bot's death, credited to each other faction that shot it in the tick it died. */
export interface Kill { frame: number; faction: number; cost: number; by: number[] }
export interface ReplayEvent { frame: number; type: string; faction?: number; /** for 'flashed': whose the bot was before */ from?: number; id?: number; x?: number; y?: number }
export interface UnitLine { tick: number; kind: 'log' | 'trap'; text: string }
/** One word sent: by whom really (the radio itself carries no sender), and who heard it. `clash` is how many others
 *  sent on the same channel that tick: then every listener heard the words XORed together, not this one. */
export interface Transmission { tick: number; frame: number; sender: number; faction: number; ch: number; word: number; clash: number;
  /** Listeners (other than the sender) by faction: units tuned to the channel, which read it next tick. */
  heard: number[] }
export interface Known { id: number; faction: number; kind: 'bot' | 'base'; design: string; program: string; lastFrame: number; parts: Parts | null; partsDesign: number }

interface PartTable { armour: { hp: number[] }; battery: { capacity: number[] }; antenna: { range: number[] }; sensor: { radius: number[] } }
const LOOK_BACK = 600; // frames searched for a unit's recent lines

const NONE: readonly ReplayEvent[] = [];

/** Built from a whole replay, or from the start of one and then `append`ed to as a match in progress sends more
 *  lines: both go through the same indexing, and what a query answers depends only on the lines so far. */
export class ReplayModel {
  readonly map: Replay['header']['map'];
  readonly factions: { name: string; model: string; colour: number }[];
  readonly events: ReplayEvent[] = [];
  /** Goes up each time lines are appended: something that shows the model can tell that it has grown. */
  version = 0;
  private designs = new Map<number, DesignLine>();
  /** Per deposit: the frames at which its amount changed, and the amount from that frame on. */
  private depositSteps: { frame: number; amount: number }[][];
  private depositIndex: Map<string, number>;
  private byFrame = new Map<number, ReplayEvent[]>();
  /** The map's forest cells (y * width + x), and per cell the frames at which its tree was hit and its hit points after. */
  readonly treeCells: number[] = [];
  private treeSteps = new Map<number, { frame: number; hp: number }[]>();
  private lastRow = new Map<number, { row: number[]; frame: number }>();
  /** Bots shot down, in frame order, and per faction the running totals after each (kills, then ore value). */
  readonly kills: Kill[] = [];
  private killTotals: { kills: number[]; destroyed: number[] }[] = [];
  /** Enemy bots taken over by flashing, in frame order, by the faction that took each. */
  private seized: { frame: number; faction: number }[] = [];
  /** How many of the replay's designs and ticks are indexed. */
  private designsDone = 0;
  /** Each bot's spectator name ("Fighter Charlie"), given as its first tick is indexed. */
  readonly names = new BotNamer((design) => this.designs.get(design)?.parts);
  private ticksDone = 0;

  /** `replay` is kept, and `append` adds to it. */
  constructor(readonly replay: Replay) {
    this.map = replay.header.map;
    // Named as the pages name them: a model's label where the name typed for its side said nothing more.
    const names = sideNames(replay.header.factions);
    this.factions = replay.header.factions.map((f, i) => ({ name: names[i], model: f.model, colour: FACTION_COLOURS[i % FACTION_COLOURS.length] }));
    this.depositIndex = new Map(this.map.deposits.map((d, i) => [`${d.x},${d.y}`, i]));
    this.depositSteps = this.map.deposits.map(() => []);
    this.map.rows.forEach((row, y) => { for (let x = 0; x < row.length; x++) if (row[x] === '^') { this.treeCells.push(y * this.map.width + x); this.treeSteps.set(y * this.map.width + x, []); } });
    this.index();
  }

  /** Frames so far: one per recorded tick. */
  get length(): number { return this.replay.ticks.length; }

  /** Add the lines that come next in file order. The cost is that of the new lines alone. */
  append(lines: readonly ReplayLine[]): void {
    for (const line of lines) addLine(this.replay, line);
    this.index();
    this.version++;
  }

  /** Index the designs and ticks the replay holds that are not indexed yet. */
  private index(): void {
    const { designs, ticks } = this.replay;
    for (; this.designsDone < designs.length; this.designsDone++) this.designs.set(designs[this.designsDone].id, designs[this.designsDone]);
    for (; this.ticksDone < ticks.length; this.ticksDone++) {
      const frame = this.ticksDone, t = ticks[frame];
      for (const [x, y, amount] of t.deposits) {
        const i = this.depositIndex.get(`${x},${y}`);
        if (i !== undefined) this.depositSteps[i].push({ frame, amount });
      }
      for (const e of t.ev) {
        const ev: ReplayEvent = { frame, type: e.type, faction: e.faction, from: e.from, id: e.id, x: e.x, y: e.y };
        this.events.push(ev);
        const list = this.byFrame.get(frame);
        if (list) list.push(ev); else this.byFrame.set(frame, [ev]);
      }
      for (const e of t.ev) if (e.type === 'died' && e.id !== undefined) this.credit(frame, e.id);
      for (const e of t.ev) if (e.type === 'flashed' && e.faction !== undefined && e.from !== undefined && e.from !== e.faction) this.seized.push({ frame, faction: e.faction });
      this.names.see(t.t, t.units);
      for (const row of t.units) this.lastRow.set(row[0], { row, frame });
      for (const [x, y, hp] of t.trees ?? []) this.treeSteps.get(y * this.map.width + x)?.push({ frame, hp });
    }
  }

  /** Credit a bot that died at `frame` to each other faction that shot it in that tick, once per faction. Called
   *  before the frame's rows are indexed, so the dead bot is known by the last frame it was on the map. */
  private credit(frame: number, id: number): void {
    const dead = this.known(id);
    if (dead?.kind !== 'bot') return;
    const sides = this.factions.length, by = new Set<number>();
    for (const [from, to] of this.replay.ticks[frame].shots ?? []) {
      const f = to === id ? (this.lastRow.get(from)?.row[2] ?? this.ownerAt(frame, from)) : undefined;
      if (f !== undefined && f !== dead.faction && f < sides) by.add(f);
    }
    if (!by.size) return;
    const cost = this.costOf(dead.partsDesign), prev = this.killTotals[this.killTotals.length - 1];
    const kills = prev ? [...prev.kills] : new Array<number>(sides).fill(0), destroyed = prev ? [...prev.destroyed] : new Array<number>(sides).fill(0);
    for (const f of by) { kills[f]++; destroyed[f] += cost; }
    this.kills.push({ frame, faction: dead.faction, cost, by: [...by].sort((a, b) => a - b) });
    this.killTotals.push({ kills, destroyed });
  }
  /** The faction of a unit on the map at `frame`, if it is there. */
  private ownerAt(frame: number, id: number): number | undefined { return this.replay.ticks[frame].units.find((r) => r[0] === id)?.[2]; }

  /** Per faction, the enemy bots its shots destroyed up to and including frame `i`, and the ore they had cost. */
  tally(i: number): { kills: number[]; destroyed: number[] } {
    let lo = 0, hi = this.kills.length; // first kill after frame i
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.kills[mid].frame <= i) lo = mid + 1; else hi = mid; }
    const t = lo ? this.killTotals[lo - 1] : undefined, zero = () => new Array<number>(this.factions.length).fill(0);
    return { kills: t ? [...t.kills] : zero(), destroyed: t ? [...t.destroyed] : zero() };
  }

  /** A forest cell's tree at a frame: its hit points (0 once felled), the frame it was last hit (null if never), and the frame it fell (null if standing). */
  tree(cell: number, frame: number): { hp: number; hit: number | null; felled: number | null } {
    const steps = this.treeSteps.get(cell);
    if (!steps) return { hp: 0, hit: null, felled: null };
    let hp = (this.replay.header.rules as { forestHp?: number }).forestHp ?? 30, hit: number | null = null;
    for (const s of steps) { if (s.frame > frame) break; hp = s.hp; hit = s.frame; }
    return { hp, hit, felled: hp <= 0 ? hit : null };
  }

  private clamp(i: number): number { return Math.max(0, Math.min(this.length - 1, Math.floor(i))); }
  frame(i: number): TickLine { return this.replay.ticks[this.clamp(i)]; }
  tickOf(i: number): number { return this.frame(i).t; }

  private view(row: number[]): UnitView {
    const [id, kind, faction, x, y, hp, charge, ore, cargoCrystal, facing, towing, linked, programDesign, partsDesign, firmware = programDesign] = row;
    const built = this.designs.get(partsDesign), parts = built?.parts ?? null;
    const table = this.replay.header.parts as PartTable, base = this.replay.header.rules.base;
    return {
      id, kind: kind ? 'base' : 'bot', faction, x, y, hp, charge, ore, cargoCrystal, facing, towing, linked: !!linked,
      maxHp: parts ? table.armour.hp[parts.armour] : base.hp,
      battery: parts ? table.battery.capacity[parts.battery] : 0,
      program: this.designs.get(programDesign)?.name ?? (kind ? 'none' : '?'),
      design: kind ? 'base' : built?.name ?? '?', programDesign, partsDesign, parts,
      firmware: this.designs.get(firmware)?.name ?? (kind ? 'none' : '?'),
    };
  }
  units(i: number): UnitView[] { return this.frame(i).units.map((r) => this.view(r)); }
  unit(i: number, id: number): UnitView | undefined {
    const row = this.frame(i).units.find((r) => r[0] === id);
    return row && this.view(row);
  }
  wrecks(i: number): WreckView[] { return this.frame(i).wrecks.map(([id, x, y, faction, carriedBy]) => ({ id, x, y, faction, carriedBy })); }

  deposits(i: number): DepositView[] {
    const at = this.clamp(i);
    return this.map.deposits.map((d, k) => {
      const steps = this.depositSteps[k];
      let lo = 0, hi = steps.length; // first step after `at`
      while (lo < hi) { const mid = (lo + hi) >> 1; if (steps[mid].frame <= at) lo = mid + 1; else hi = mid; }
      return { x: d.x, y: d.y, kind: d.kind, initial: d.amount, amount: lo ? steps[lo - 1].amount : d.amount };
    });
  }

  /** The frame a deposit (by index) ran out, if it had by frame `i`; null if it still holds something. */
  depositEmptied(k: number, i: number): number | null {
    const at = this.clamp(i);
    for (const s of this.depositSteps[k] ?? []) { if (s.frame > at) break; if (s.amount <= 0) return s.frame; }
    return null;
  }

  standing(i: number): Standing[] {
    const { kills, destroyed } = this.tally(this.clamp(i));
    const at = this.clamp(i);
    const out: Standing[] = this.factions.map((f, k) => ({ ...f, alive: false, baseHp: 0, bots: 0, ore: 0, crystal: 0, kills: kills[k], destroyed: destroyed[k], taken: 0 }));
    for (const t of this.seized) { if (t.frame > at) break; if (out[t.faction]) out[t.faction].taken++; }
    for (const r of this.frame(i).units) {
      const s = out[r[2]];
      if (!s) continue;
      if (r[1]) { s.alive = true; s.baseHp = r[5]; s.crystal = r[6]; s.ore = r[7]; } else s.bots++;
    }
    return out;
  }

  /** The ore a design's parts cost, by the price list the match was played with; 0 for a design not known or without parts. */
  costOf(design: number): number {
    const parts = this.designs.get(design)?.parts, table = this.replay.header.parts as Record<string, { cost?: number[] }> | undefined;
    if (!parts || !table) return 0;
    let c = 0;
    for (const [name, level] of Object.entries(parts)) c += table[name]?.cost?.[level] ?? 0;
    return c;
  }

  eventsAt(frame: number): readonly ReplayEvent[] { return this.byFrame.get(frame) ?? NONE; }
  /** What is known of a unit from the last frame it was on the map; for wrecks and units that are gone. */
  known(id: number): Known | undefined {
    const last = this.lastRow.get(id);
    if (!last) return undefined;
    const v = this.view(last.row);
    return { id, faction: v.faction, kind: v.kind, design: v.design, program: v.program, lastFrame: last.frame, parts: v.parts, partsDesign: v.partsDesign };
  }
  /** A bot's spectator name ("Fighter Charlie"), or `#id` for a unit that has none (a base, or one not seen). */
  botName(id: number): string { return this.names.label(id); }
  /** An event in words for the feed, or null for one that is not worth a line. */
  eventText(e: ReplayEvent): string | null {
    const name = (f: number | undefined) => this.factions[f ?? -1]?.name ?? 'unknown';
    const k = e.id === undefined ? undefined : this.known(e.id);
    const what = k?.kind === 'bot' ? this.botName(k.id) : k ? `${k.design} #${k.id}` : `#${e.id}`;
    switch (e.type) {
      case 'built': return `${name(e.faction)} built ${what}`;
      case 'died': return k?.kind === 'base' ? `${name(e.faction)}'s base was destroyed` : `${name(e.faction)} lost ${what}`;
      case 'eliminated': return `${name(e.faction)} is eliminated`;
      case 'conceded': return `${name(e.faction)} concedes`;
      case 'delivered': return `${name(e.faction)} hauled in the wreck of ${k ? name(k.faction) + ' ' : ''}${what}`;
      case 'blast': return `${what} self-destructed`;
      case 'scrapped': return `${name(e.faction)} scrapped its ${what}`;
      case 'flashed': return e.from !== undefined && e.from !== e.faction ? `${name(e.faction)} took over ${name(e.from)}'s ${what}` : `${name(e.faction)} reflashed its ${what} in the field`;
      default: return null;
    }
  }
  design(id: number): DesignLine | undefined { return this.designs.get(id); }
  /** How bots built from a design are drawn: the look its agent gave it, or the default for its parts. */
  lookOf(designId: number): Look {
    const d = this.designs.get(designId);
    return d?.look ?? defaultLook(d?.kind === 'base' ? null : d?.parts ?? null);
  }
  /** How a faction is drawn at a tick (left out: at the end of what is loaded). A replay from before looks gives the defaults. */
  factionStyle(faction: number, tick = Infinity): { livery: Livery; team: number; baseLook: Look } {
    let found: StyleLine | undefined;
    for (const s of this.replay.styles) if (s.faction === faction && s.tick <= tick) found = s;
    return { livery: found?.livery ?? { ...DEFAULT_LIVERY }, team: found?.team ?? FACTION_COLOURS[faction % FACTION_COLOURS.length], baseLook: found?.baseLook ?? defaultLook(null) };
  }
  /** Radio reaches the whole map, with no power or strength (matches from 2026-12-14 on). */
  /** The match's self-destruct rules (arming ticks, reach in cells), or null where it has none. */
  blastRules(): { armTicks: number; radius: number } | null { return (this.replay.header.rules as { blast?: { armTicks: number; radius: number } | null }).blast ?? null; }
  openRadio(): boolean { return (this.replay.header.rules as { radio?: string }).radio === 'open'; }

  /** How far a unit's radio reaches, in cells; 0 with open radio, where it has no range. */
  radioRange(u: UnitView): number {
    if (this.openRadio()) return 0;
    return u.parts ? (this.replay.header.parts as PartTable).antenna.range[u.parts.antenna] : this.replay.header.rules.base.radioRange;
  }
  sight(u: UnitView): number {
    return u.parts ? (this.replay.header.parts as PartTable).sensor.radius[u.parts.sensor] : this.replay.header.rules.base.sight;
  }

  /** The last `n` words sent on the radio, up to and including frame `i`, newest first, with their true senders. */
  radioLog(i: number, n: number): Transmission[] {
    const out: Transmission[] = [];
    for (let f = this.clamp(i); f >= 0 && f > i - LOOK_BACK && out.length < n; f--) {
      const t = this.replay.ticks[f];
      if (!t.tx.length) continue;
      const factionOf = new Map(this.frame(f).units.map((r) => [r[0], r[2]]));
      const perCh = new Map<number, number>();
      for (const [, ch] of t.tx) perCh.set(ch, (perCh.get(ch) ?? 0) + 1);
      // The tick's record holds what listeners will hear of its words (they read them next tick).
      for (const [who, ch, word] of t.tx) {
        const heard = this.factions.map(() => 0);
        for (const [by, c] of t.rx) {
          const fi = factionOf.get(by);
          if (c === ch && by !== who && fi !== undefined && fi < heard.length) heard[fi]++;
        }
        out.push({ tick: t.t, frame: f, sender: who, faction: factionOf.get(who) ?? this.known(who)?.faction ?? -1, ch, word: word >>> 0, clash: (perCh.get(ch) ?? 1) - 1, heard });
      }
    }
    return out.slice(0, n);
  }

  /** The last `n` things a unit logged or trapped on, up to and including frame `i`, newest first. */
  recentLines(id: number, i: number, n: number): UnitLine[] {
    const out: UnitLine[] = [];
    for (let f = this.clamp(i); f >= 0 && f > i - LOOK_BACK && out.length < n; f--) {
      const t = this.replay.ticks[f];
      for (const [who, text] of t.traps) if (who === id) out.push({ tick: t.t, kind: 'trap', text });
      for (const [who, text] of t.logs) if (who === id) out.push({ tick: t.t, kind: 'log', text });
    }
    return out.slice(0, n);
  }
}
