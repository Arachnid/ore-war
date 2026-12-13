// Read-only view of a replay for the viewer: what is where at any frame.
import type { Parts } from '../../src/config';
import { FACTION_COLOURS } from '../../src/palette';
import type { DesignLine, Replay, TickLine } from '../../src/replay/format';

export interface UnitView {
  id: number; kind: 'bot' | 'base'; faction: number; x: number; y: number;
  hp: number; maxHp: number; fuel: number; tank: number; ore: number; cargoFuel: number;
  facing: number; towing: number; linked: boolean;
  /** Name of the program it runs, and of the design it was built as (they differ after a reflash). */
  program: string; design: string; programDesign: number; partsDesign: number; parts: Parts | null;
  /** The program it would write to a bot it flashed. */
  firmware: string;
}
export interface WreckView { id: number; x: number; y: number; faction: number; carriedBy: number }
export interface DepositView { x: number; y: number; kind: 'ore' | 'fuel'; amount: number; initial: number }
export interface Standing { name: string; model: string; colour: number; alive: boolean; baseHp: number; bots: number; ore: number; fuel: number }
export interface ReplayEvent { frame: number; type: string; faction?: number; /** for 'flashed' and 'consumed': whose the bot was before */ from?: number; id?: number; x?: number; y?: number }
export interface UnitLine { tick: number; kind: 'log' | 'trap'; text: string }
export interface RadioLine { tick: number; dir: 'tx' | 'rx'; ch: number; word: number; power?: number; bearing?: number; strength?: number }
export interface Known { id: number; faction: number; kind: 'bot' | 'base'; design: string; program: string; lastFrame: number; parts: Parts | null }

interface PartTable { armour: { hp: number[] }; tank: { capacity: number[] }; antenna: { range: number[] }; sensor: { radius: number[] } }
const LOOK_BACK = 600; // frames searched for a unit's recent lines

const NONE: readonly ReplayEvent[] = [];

export class ReplayModel {
  readonly length: number;
  readonly map: Replay['header']['map'];
  readonly factions: { name: string; model: string; colour: number }[];
  readonly events: ReplayEvent[] = [];
  private designs = new Map<number, DesignLine>();
  /** Per deposit: the frames at which its amount changed, and the amount from that frame on. */
  private depositSteps: { frame: number; amount: number }[][];
  private byFrame = new Map<number, ReplayEvent[]>();
  private lastRow = new Map<number, { row: number[]; frame: number }>();

  constructor(readonly replay: Replay) {
    this.length = replay.ticks.length;
    this.map = replay.header.map;
    this.factions = replay.header.factions.map((f, i) => ({ name: f.name, model: f.model, colour: FACTION_COLOURS[i % FACTION_COLOURS.length] }));
    for (const d of replay.designs) this.designs.set(d.id, d);
    const index = new Map(this.map.deposits.map((d, i) => [`${d.x},${d.y}`, i]));
    this.depositSteps = this.map.deposits.map(() => []);
    replay.ticks.forEach((t, frame) => {
      for (const [x, y, amount] of t.deposits) {
        const i = index.get(`${x},${y}`);
        if (i !== undefined) this.depositSteps[i].push({ frame, amount });
      }
      for (const e of t.ev) {
        const ev: ReplayEvent = { frame, type: e.type, faction: e.faction, from: e.from, id: e.id, x: e.x, y: e.y };
        this.events.push(ev);
        const list = this.byFrame.get(frame);
        if (list) list.push(ev); else this.byFrame.set(frame, [ev]);
      }
      for (const row of t.units) this.lastRow.set(row[0], { row, frame });
    });
  }

  private clamp(i: number): number { return Math.max(0, Math.min(this.length - 1, Math.floor(i))); }
  frame(i: number): TickLine { return this.replay.ticks[this.clamp(i)]; }
  tickOf(i: number): number { return this.frame(i).t; }

  private view(row: number[]): UnitView {
    const [id, kind, faction, x, y, hp, fuel, ore, cargoFuel, facing, towing, linked, programDesign, partsDesign, firmware = programDesign] = row;
    const built = this.designs.get(partsDesign), parts = built?.parts ?? null;
    const table = this.replay.header.parts as PartTable, base = this.replay.header.rules.base;
    return {
      id, kind: kind ? 'base' : 'bot', faction, x, y, hp, fuel, ore, cargoFuel, facing, towing, linked: !!linked,
      maxHp: parts ? table.armour.hp[parts.armour] : base.hp,
      tank: parts ? table.tank.capacity[parts.tank] : 0,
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

  standing(i: number): Standing[] {
    const out: Standing[] = this.factions.map((f) => ({ ...f, alive: false, baseHp: 0, bots: 0, ore: 0, fuel: 0 }));
    for (const r of this.frame(i).units) {
      const s = out[r[2]];
      if (!s) continue;
      if (r[1]) { s.alive = true; s.baseHp = r[5]; s.fuel = r[6]; s.ore = r[7]; } else s.bots++;
    }
    return out;
  }

  eventsAt(frame: number): readonly ReplayEvent[] { return this.byFrame.get(frame) ?? NONE; }
  /** What is known of a unit from the last frame it was on the map; for wrecks and units that are gone. */
  known(id: number): Known | undefined {
    const last = this.lastRow.get(id);
    if (!last) return undefined;
    const v = this.view(last.row);
    return { id, faction: v.faction, kind: v.kind, design: v.design, program: v.program, lastFrame: last.frame, parts: v.parts };
  }
  /** An event in words for the feed, or null for one that is not worth a line. */
  eventText(e: ReplayEvent): string | null {
    const name = (f: number | undefined) => this.factions[f ?? -1]?.name ?? 'unknown';
    const k = e.id === undefined ? undefined : this.known(e.id);
    const what = k ? `${k.design} #${k.id}` : `#${e.id}`;
    switch (e.type) {
      case 'built': return `${name(e.faction)} built ${what}`;
      case 'died': return k?.kind === 'base' ? `${name(e.faction)}'s base was destroyed` : `${name(e.faction)} lost ${what}`;
      case 'eliminated': return `${name(e.faction)} is eliminated`;
      case 'delivered': return `${name(e.faction)} hauled in the wreck of ${k ? name(k.faction) + ' ' : ''}${what}`;
      case 'consumed': return `${name(e.faction)} hauled in ${name(e.from)}'s dry ${what}`;
      case 'scrapped': return `${name(e.faction)} scrapped its ${what}`;
      case 'flashed': return e.from !== undefined && e.from !== e.faction ? `${name(e.faction)} took over ${name(e.from)}'s ${what}` : `${name(e.faction)} reflashed its ${what} in the field`;
      default: return null;
    }
  }
  design(id: number): DesignLine | undefined { return this.designs.get(id); }
  radioRange(u: UnitView): number {
    return u.parts ? (this.replay.header.parts as PartTable).antenna.range[u.parts.antenna] : this.replay.header.rules.base.radioRange;
  }
  sight(u: UnitView): number {
    return u.parts ? (this.replay.header.parts as PartTable).sensor.radius[u.parts.sensor] : this.replay.header.rules.base.sight;
  }

  /** What a unit sent and heard, up to and including frame `i`, newest first. */
  recentRadio(id: number, i: number, n: number): RadioLine[] {
    const out: RadioLine[] = [];
    for (let f = this.clamp(i); f >= 0 && f > i - LOOK_BACK && out.length < n; f--) {
      const t = this.replay.ticks[f];
      for (const [who, ch, word, power] of t.tx) if (who === id) out.push({ tick: t.t, dir: 'tx', ch, word: word >>> 0, power });
      for (const [who, ch, word, bearing, strength] of t.rx) if (who === id) out.push({ tick: t.t, dir: 'rx', ch, word: word >>> 0, bearing, strength });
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
