import { RULES, collapseOf, designCost, designStats, txFuelCost, type Rules, type Stats } from '../config';
import { BotInstance, type HostCalls, type InstanceSave } from '../bot/runtime';
import { Rng } from './rng';
import { DIRS, dist2, lineOfSight, pathStep } from './geometry';
import { receive, type Tx, type Rx } from './radio';
import { visibleFrom, linkedIds, nearestFirst, KIND, type Seen } from './vision';
import type {
  GameMap, Design, State, Unit, Wreck, FactionState, TickRecord, Command, CommandResult, SimEvent, Deposit, FactionMemory, OwnRow, Remembered,
} from './types';

const ORE = 4, FUEL = 5, TANK = 6;
const MEM = 65536;
const SPAWN_CELLS: readonly (readonly [number, number])[] = [[0, -1], [1, 0], [0, 1], [-1, 0], [1, -1], [1, 1], [-1, 1], [-1, -1]];

interface Acts {
  move?: number; fire?: number; mine?: number; refuel?: number; tow?: number; release?: boolean; flash?: number;
  transfer?: [number, number, number]; tx?: [number, number, number]; touch?: [number, Uint8Array];
  // A base program's orders. Slots are positions in its faction's blueprints; a firmware slot of -1 is "its own".
  build?: [slot: number, firmware: number, message: Uint8Array]; cancel?: number;
  reflash?: [unit: number, slot: number, firmware: number, message: Uint8Array]; scrap?: number;
}
interface TouchPacket { from: number; faction: number; bytes: Uint8Array }

/** A match's whole state at the start of a tick, from `Match.snapshot`. Opaque: hand it back to `Match.restore`.
 *  It shares unchanging data (programs, wreck memories) with the match it came from, so it is only good for a
 *  match with the same designs, in the same process. */
export interface MatchSnapshot { readonly tick: number; readonly bytes: number; readonly data: unknown }
interface SnapshotData {
  designs: number; tick: number; rng: number;
  units: Unit[]; wrecks: Wreck[]; deposits: Deposit[]; factions: FactionState[];
  occ: [number, number][];
  instances: { id: number; wasm: Uint8Array; save: Omit<InstanceSave, 'memory'> & { memory: Packed }; seen: Seen[] }[];
  radioIn: [number, Rx[]][]; touchIn: [number, TouchPacket[]][]; orders: [number, TouchPacket[]][]; injected: Tx[]; pendingEv: SimEvent[];
  maps: [number, Uint8Array][]; fresh: [number, number[]][]; factionMaps: Uint8Array[]; factionMapVersion: number[];
  taken: [number, number][]; sighted: number[][];
  memory: { own: OwnRow[]; deposits: [number, Remembered][]; eventsRead: number }[];
}
/** Bytes kept as their non-zero 1 KB chunks: a program's 64 KB memory is mostly zeros. */
interface Packed { length: number; chunks: [number, Uint8Array][] }
const CHUNK = 1024;
function pack(b: Uint8Array): Packed {
  const chunks: [number, Uint8Array][] = [];
  for (let at = 0; at < b.length; at += CHUNK) {
    const c = b.subarray(at, at + CHUNK);
    if (c.some((x) => x !== 0)) chunks.push([at, c.slice()]);
  }
  return { length: b.length, chunks };
}
function unpack(p: Packed): Uint8Array {
  const out = new Uint8Array(p.length);
  for (const [at, c] of p.chunks) out.set(c, at);
  return out;
}
const cloneUnit = (u: Unit): Unit => ({ ...u, lastLinked: u.lastLinked && { ...u.lastLinked } });
// Memories, captures, heard signals and events are never changed once made, so copies share them.
const cloneWreck = (w: Wreck): Wreck => ({ ...w, globals: w.globals.map((g) => [g[0], g[1]]) });
const cloneFaction = (f: FactionState): FactionState => ({
  ...f, blueprints: [...f.blueprints], queue: f.queue.map((q) => ({ ...q, message: q.message && [...q.message] })),
  captures: [...f.captures], heard: [...f.heard], events: [...f.events], logs: [...f.logs],
});

export interface MatchOptions {
  map: GameMap; seed: number;
  factions: { name: string; site: number | null }[];
  rules?: Partial<Rules>;
}

/** One match. Deterministic: the same options, designs and commands always give the same ticks. */
export class Match {
  readonly state: State;
  readonly rules: Rules;
  readonly map: GameMap;
  readonly designs: Design[] = [];
  private rng: Rng;
  private byId = new Map<number, Unit>();
  private instances = new Map<number, BotInstance>();
  private stats = new Map<number, Stats>();
  private occ = new Map<number, number>(); // cell -> unit id
  private radioIn = new Map<number, Rx[]>();
  private touchIn = new Map<number, TouchPacket[]>();
  /** Packets sent on an agent's order (a touch command, or the message of a build or a reflash), each kept until
   *  the bot's program next runs and put in its touch inbox for that tick, after anything programs sent it. */
  private orders = new Map<number, TouchPacket[]>();
  private acts = new Map<number, Acts>();
  private logs: [number, string][] = [];
  private injected: Tx[] = [];
  /** Things done between ticks, by command, that the next tick's record should carry. */
  private pendingEv: SimEvent[] = [];
  // Terrain is learnt, not given. Each bot carries a map of the cells it has seen for itself or been handed at
  // its base; each faction has the map its base and its agent go by. 1 = known.
  private maps = new Map<number, Uint8Array>();
  /** Cells a bot has learnt and not yet passed on to its faction. */
  private fresh = new Map<number, number[]>();
  private factionMaps: Uint8Array[] = [];
  private factionMapVersion: number[] = [];
  /** The version of its faction's map each bot last took in at the base. */
  private taken = new Map<number, number>();
  /** Per faction, the ids of other factions' units it has been told it has seen. */
  private sighted: Set<number>[] = [];
  /** What each faction's side remembers: its own bots as last known, and deposits as last seen. Brought up to date
   *  at the end of every tick. */
  private memory: FactionMemory[] = [];
  /** Per running program, what its last scan saw. */
  private scans = new WeakMap<BotInstance, { seen: Seen[] }>();

  constructor(opts: MatchOptions) {
    this.rules = { ...RULES, ...opts.rules, base: { ...RULES.base, ...(opts.rules?.base ?? {}) } };
    // Every fuel deposit is a well; a map says how fast each refills, or the rules do.
    this.map = { ...opts.map, deposits: opts.map.deposits.map((d) => (d.kind === 'fuel' ? { ...d, regen: d.regen ?? this.rules.fuelRegen, cap: d.cap ?? Math.max(d.amount, 1) } : { ...d })) };
    this.rng = new Rng(opts.seed);
    this.state = { tick: 0, units: [], wrecks: [], deposits: this.map.deposits, factions: [] };
    opts.factions.forEach((f, i) => {
      this.factionMaps.push(new Uint8Array(this.map.width * this.map.height)); this.factionMapVersion.push(0); this.sighted.push(new Set());
      this.memory.push({ own: new Map(), deposits: new Map(), eventsRead: 0 });
      const fs: FactionState = { name: f.name, site: f.site, alive: true, baseId: 0, eliminatedAt: -1, baseDamage: 0, blueprints: [], queue: [], captures: [], heard: [], events: [], logs: [] };
      this.state.factions.push(fs);
      if (f.site === null) return;
      const s = this.map.sites[f.site];
      if (!s) throw new Error(`faction ${i} wants starting site ${f.site}, which the map does not have`);
      this.addBase(i, s.x, s.y);
    });
  }

  /** Give a faction its base. The constructor does this from the map's sites; the test bench places them by hand. */
  addBase(faction: number, x: number, y: number): Unit {
    const fs = this.state.factions[faction];
    if (fs.baseId) throw new Error(`faction ${faction} already has a base`);
    if (!this.free(x, y)) throw new Error(`cell (${x},${y}) is not free`);
    const base: Unit = {
      id: this.newId(), faction, kind: 'base', x, y, hp: this.rules.base.hp,
      fuel: this.rules.base.startFuel, ore: this.rules.base.startOre, cargoFuel: 0,
      facing: 0, cooldown: 0, tuned: 0, towing: 0, energy: 0,
      partsDesign: -1, programDesign: -1, believed: -1, firmware: -1, did: 0, flashTarget: 0, flashCount: 0, cost: 0, reflashUntil: 0, linked: true, lastLinked: null,
    };
    fs.baseId = base.id;
    this.addUnit(base);
    this.look(base);
    return base;
  }

  /** Asked of every transmission and touch packet a unit sends, at the tick the record shows it (`state.tick`), with
   *  its sender and its channel (radio) or receiver (touch). True: nobody receives it. The sender has still paid and
   *  the tick record still shows it sent. Never set in play: only the analyst's counterfactual re-runs set it
   *  (src/commentary/analyst.ts). Not part of a snapshot or of the state hash. */
  drop: ((kind: 'tx' | 'touch', from: number, channelOrTo: number) => boolean) | null = null;
  /** A transmission from no unit, heard next tick. Only the test bench uses this. */
  injectTx(tx: Tx): void { this.injected.push(tx); }
  /** Hand a unit a touch packet as if unit `from` had sent it, wherever that stands: read the next time the
   *  receiver's program runs. False if either is not there. Outside the simulator only the test bench uses this. */
  handTouch(to: number, from: number, bytes: ArrayLike<number>): boolean {
    const v = this.byId.get(to), u = this.byId.get(from);
    if (!v || !u) return false;
    let box = this.orders.get(to);
    if (!box) this.orders.set(to, (box = []));
    box.push({ from: u.id, faction: u.faction, bytes: Uint8Array.from(bytes) });
    return true;
  }

  // ---------- setup ----------

  registerDesign(d: Design): number {
    this.designs.push(d);
    return this.designs.length - 1;
  }

  unit(id: number): Unit | undefined { return this.byId.get(id); }
  /** The cells whose terrain a faction knows (1) or not (0), row by row: what its base has seen, what its bots
   *  saw while linked, and what bots brought back into contact. */
  knownTo(faction: number): Uint8Array { return this.factionMaps[faction]; }
  /** The same for one bot: what it has seen itself, plus what its faction knew when it was last at the base. */
  knownBy(id: number): Uint8Array | undefined { return this.maps.get(id); }
  /** Give a bot the whole map. Only the test bench uses this. */
  teach(id: number): void { this.maps.get(id)?.fill(1); }
  memoryOf(id: number): Uint8Array | undefined { return this.instances.get(id)?.memory().slice(); }
  /** A unit's program's module-level variables, by name. */
  globalsOf(id: number): [string, string][] { return this.instances.get(id)?.globals() ?? []; }
  statsOf(u: Unit): Stats { return this.stats.get(u.partsDesign)!; }

  /** Put a bot on the map directly. Used by the factory, the test bench and tests. */
  spawn(faction: number, designId: number, x: number, y: number, fuel?: number, firmware?: number): Unit {
    const d = this.designs[designId];
    if (!d || d.kind !== 'bot' || !d.parts) throw new Error(`design ${designId} is not a bot design`);
    if (!this.free(x, y)) throw new Error(`cell (${x},${y}) is not free`);
    if (!this.stats.has(designId)) this.stats.set(designId, designStats(d.parts));
    const st = this.stats.get(designId)!;
    const u: Unit = {
      id: this.newId(), faction, kind: 'bot', x, y, hp: st.hp, fuel: fuel ?? st.tank, ore: 0, cargoFuel: 0,
      facing: 0, cooldown: 0, tuned: 0, towing: 0, energy: 0,
      partsDesign: designId, programDesign: designId, believed: designId, did: 0, flashTarget: 0, flashCount: 0,
      firmware: firmware ?? designId, cost: designCost(d.parts), reflashUntil: 0, linked: false, lastLinked: null,
    };
    this.addUnit(u);
    this.maps.set(u.id, new Uint8Array(this.map.width * this.map.height)); this.fresh.set(u.id, []);
    this.look(u);
    // If its start-up code fails here, the bot is still built; it just never runs.
    this.instances.set(u.id, this.start(d, u));
    return u;
  }

  apply(commands: Command[]): CommandResult[] {
    return commands.map((c) => {
      const f = this.state.factions[c.faction];
      if (!f || !f.alive) return { ok: false, error: 'faction is not in the match' };
      const base = this.byId.get(f.baseId);
      if (!base) return { ok: false, error: 'faction has no base' };
      const tooLong = `a touch packet is limited to ${this.rules.touchBytes} bytes`;
      const own = (id: number, kind: 'bot' | 'base'): Design | string => {
        const d = this.designs[id];
        if (!d || d.faction !== c.faction) return `no such design`;
        if (d.kind !== kind) return `design "${d.name}" is a ${d.kind} design, not a ${kind} design`;
        return d;
      };
      // What a build or a reflash asks for besides its design: a message from the base, and the firmware the bot
      // will carry, a bot design of one's own. Nothing asked, nothing set.
      const extras = (x: { message?: number[]; firmware?: number }): { message?: number[]; firmware?: number } | string => {
        if ((x.message?.length ?? 0) > this.rules.touchBytes) return tooLong;
        if (x.firmware !== undefined) { const fd = own(x.firmware, 'bot'); if (typeof fd === 'string') return fd; }
        return { ...(x.message ? { message: x.message.map((b) => b & 255) } : {}), ...(x.firmware === undefined ? {} : { firmware: x.firmware }) };
      };
      if (c.t === 'build') {
        const d = own(c.designId, 'bot');
        if (typeof d === 'string') return { ok: false, error: d };
        const x = extras(c);
        if (typeof x === 'string') return { ok: false, error: x };
        f.queue.push({ designId: c.designId, progress: 0, cost: designCost(d.parts!), started: false, ...x });
        return { ok: true };
      }
      if (c.t === 'cancel') {
        const item = f.queue[c.index];
        if (!item) return { ok: false, error: `no build at position ${c.index}` };
        if (item.started) base.ore += item.cost;
        f.queue.splice(c.index, 1);
        return { ok: true };
      }
      if (c.t === 'baseProgram') {
        const d = own(c.designId, 'base');
        if (typeof d === 'string') return { ok: false, error: d };
        if (c.blueprints) {
          if (c.blueprints.length > this.rules.blueprintMax) return { ok: false, error: `a base holds at most ${this.rules.blueprintMax} blueprints` };
          for (const id of c.blueprints) { const bd = own(id, 'bot'); if (typeof bd === 'string') return { ok: false, error: `blueprints: ${bd}` }; }
        }
        const inst = this.start(d, base);
        if (inst.dead) return { ok: false, error: `the program was not installed: its ${inst.dead}` };
        base.programDesign = base.believed = c.designId;
        this.instances.set(base.id, inst);
        if (c.blueprints) f.blueprints = [...c.blueprints];
        return { ok: true };
      }
      const u = this.byId.get(c.unitId);
      if (!u || u.faction !== c.faction || u.kind !== 'bot') return { ok: false, error: 'no such bot of yours' };
      if (!this.adjacent(u, base)) return { ok: false, error: 'the bot is not docked at your base' };
      if (c.t === 'scrap') { this.scrapAtDock(u, base, this.pendingEv); return { ok: true }; }
      if (c.t === 'touch') {
        if (c.message.length > this.rules.touchBytes) return { ok: false, error: tooLong };
        this.handTouch(u.id, base.id, c.message);
        return { ok: true };
      }
      const d = own(c.designId, 'bot');
      if (typeof d === 'string') return { ok: false, error: d };
      const x = extras(c);
      if (typeof x === 'string') return { ok: false, error: x };
      const bad = this.reflashAtDock(u, base, c.designId, d, x);
      return bad ? { ok: false, error: bad } : { ok: true };
    });
  }

  /** Break a docked bot up: part of its cost comes back as ore, with whatever it held. No wreck is left. */
  private scrapAtDock(u: Unit, base: Unit, ev: SimEvent[]): void {
    if (u.towing) { const w = this.wreck(u.towing); if (w) w.carriedBy = 0; }
    const ore = Math.floor((u.cost * this.rules.scrapPct) / 100) + u.ore, fuel = u.fuel + u.cargoFuel;
    base.ore += ore; base.fuel += fuel;
    this.state.factions[u.faction].events.push({ tick: this.state.tick, type: 'scrapped', id: u.id, x: u.x, y: u.y, amount: ore });
    ev.push({ type: 'scrapped', id: u.id, faction: u.faction, x: u.x, y: u.y });
    this.removeUnit(u);
  }

  /** Start a design's program on a docked bot. Returns why not, if its start-up code fails. */
  private reflashAtDock(u: Unit, base: Unit, designId: number, d: Design, x: { message?: ArrayLike<number>; firmware?: number }): string | null {
    const inst = this.start(d, u);
    if (inst.dead) return `the bot was not reflashed: the program's ${inst.dead}`;
    u.programDesign = u.believed = designId;
    u.firmware = x.firmware ?? designId;
    u.reflashUntil = this.state.tick + this.rules.reflashTicks;
    this.instances.set(u.id, inst);
    if (x.message) this.handTouch(u.id, base.id, x.message);
    return null;
  }

  /**
   * What base programs asked for this tick: scrap, reflash, cancel, then build, each base in turn. The same things
   * an agent orders by command, under the same rules, but from the base's blueprints. Done before anything else
   * acts, so a bot scrapped or reflashed this tick does nothing more in it.
   */
  private baseOrders(rec: TickRecord): void {
    const s = this.state, R = this.rules;
    for (const base of [...s.units]) {
      const x = base.kind === 'base' ? this.acts.get(base.id) : undefined;
      if (!x) continue;
      const f = s.factions[base.faction];
      const docked = (id: number): Unit | undefined => {
        const u = this.byId.get(id);
        return u && u.kind === 'bot' && u.faction === base.faction && this.adjacent(u, base) ? u : undefined;
      };
      const firmware = (slot: number): { firmware?: number } | null => (slot < 0 ? {} : f.blueprints[slot] === undefined ? null : { firmware: f.blueprints[slot] });
      if (x.scrap !== undefined) {
        const u = docked(x.scrap);
        if (u) { this.acts.delete(u.id); this.scrapAtDock(u, base, rec.ev); }
      }
      if (x.reflash) {
        const [id, slot, fw, message] = x.reflash;
        const u = docked(id), designId = f.blueprints[slot], fx = firmware(fw);
        if (u && designId !== undefined && fx && !this.reflashAtDock(u, base, designId, this.designs[designId], { ...fx, ...(message.length ? { message } : {}) })) this.acts.delete(u.id);
      }
      if (x.cancel !== undefined) {
        const item = f.queue[x.cancel];
        if (item) { if (item.started) base.ore += item.cost; f.queue.splice(x.cancel, 1); }
      }
      if (x.build && f.queue.length < R.baseQueueMax) {
        const [slot, fw, message] = x.build;
        const designId = f.blueprints[slot], fx = firmware(fw);
        if (designId !== undefined && fx) f.queue.push({ designId, progress: 0, cost: designCost(this.designs[designId].parts!), started: false, ...(message.length ? { message: [...message] } : {}), ...fx });
      }
    }
  }

  // ---------- the tick ----------

  tick(): TickRecord {
    const s = this.state, R = this.rules, t = s.tick;
    const rec: TickRecord = { t, units: [], wrecks: [], deposits: [], tx: [], rx: [], touch: [], shots: [], ev: this.pendingEv.splice(0), logs: [], traps: [], steps: [] };
    this.logs = rec.logs;
    this.acts.clear();

    for (const u of s.units) if (u.cooldown > 0) u.cooldown--;
    this.runFactories(rec);
    // Solar: a fixed wattage into the bot's own capacitor, and never into a tank.
    for (const u of s.units) {
      const watts = u.kind === 'bot' ? this.statsOf(u).solar : 0;
      if (watts > 0) u.energy = Math.max(u.energy, Math.min(this.perWt(R.capacitor), u.energy + this.perWt(watts)));
    }

    // Programs. Actions are only queued here, so every program sees the same world.
    for (const u of [...s.units]) {
      const inst = this.instances.get(u.id);
      if (!inst || u.reflashUntil > t) continue;
      const ordered = this.orders.get(u.id);
      if (ordered) {
        const box = this.touchIn.get(u.id);
        const kept = this.drop ? ordered.filter((p) => !this.drop!('touch', p.from, u.id)) : ordered;
        if (box) box.push(...kept); else if (kept.length) this.touchIn.set(u.id, kept);
        for (const p of ordered) rec.touch.push([p.from, u.id, p.bytes.length]);
        this.orders.delete(u.id);
      }
      const full = u.kind === 'base' ? R.base.steps : this.statsOf(u).steps;
      // With an empty tank a bot thinks at the dry rate, or as fast as its capacitor can pay for if that is faster.
      const budget = u.kind === 'bot' && u.fuel <= 0 ? Math.max(Math.floor((full * R.dryStepsPct) / 100), Math.min(full, u.energy)) : full;
      const r = inst.runTick(budget);
      rec.steps.push([u.id, r.steps]);
      if (r.trap) rec.traps.push([u.id, r.trap]);
      this.draw(u, r.steps);
    }
    this.radioIn = new Map();
    this.touchIn = new Map();

    this.baseOrders(rec);
    const acting = s.units.filter((u) => this.acts.has(u.id));
    const act = (u: Unit) => this.acts.get(u.id)!;

    for (const u of acting) u.did = 0;
    // A bot under tow does not move itself: it follows its tug into the cell the tug left.
    this.resolveMoves(acting.filter((u) => act(u).move !== undefined && !this.towerOf(u.id)));
    // Mining.
    for (const u of acting) {
      const d = act(u).mine;
      if (d === undefined || u.kind !== 'bot') continue;
      const dep = s.deposits.find((p) => p.x === u.x + DIRS[d][0] && p.y === u.y + DIRS[d][1]);
      if (!dep) continue;
      const amt = Math.min(R.mineRate, dep.amount, this.cargoFree(u));
      if (amt <= 0) continue;
      dep.amount -= amt;
      if (dep.kind === 'ore') u.ore += amt; else u.cargoFuel += amt;
      rec.deposits.push([dep.x, dep.y, dep.amount]);
      if (dep.amount <= 0 && dep.kind === 'ore') s.deposits.splice(s.deposits.indexOf(dep), 1);
    }
    // Fuel wells refill, slowly, up to their cap. Worked out from the tick alone, so nothing is carried between ticks.
    for (const dep of s.deposits) {
      if (!dep.regen || dep.amount >= dep.cap!) continue;
      const gain = Math.floor(((t + 1) * dep.regen) / 100) - Math.floor((t * dep.regen) / 100);
      if (gain <= 0) continue;
      dep.amount = Math.min(dep.cap!, dep.amount + gain);
      const last = rec.deposits.findIndex((r) => r[0] === dep.x && r[1] === dep.y);
      if (last >= 0) rec.deposits.splice(last, 1);
      rec.deposits.push([dep.x, dep.y, dep.amount]);
    }
    // Refuelling and transfers.
    for (const u of acting) {
      const want = act(u).refuel;
      if (want === undefined || u.kind !== 'bot' || want <= 0) continue;
      const room = this.statsOf(u).tank - u.fuel;
      const base = this.byId.get(s.factions[u.faction].baseId);
      if (base && this.adjacent(u, base)) { const a = Math.min(want, room, base.fuel); base.fuel -= a; u.fuel += a; }
      else { const a = Math.min(want, room, u.cargoFuel); u.cargoFuel -= a; u.fuel += a; }
    }
    for (const u of acting) {
      const tr = act(u).transfer;
      if (!tr) continue;
      const [targetId, kind, want] = tr;
      const v = this.byId.get(targetId);
      if (!v || v === u || !this.adjacent(u, v) || want <= 0) continue;
      if (kind === ORE) {
        const a = Math.min(want, u.ore, v.kind === 'bot' ? this.cargoFree(v) : Infinity);
        u.ore -= a; v.ore += a;
      } else if (kind === FUEL) {
        const have = u.kind === 'base' ? u.fuel : u.cargoFuel;
        const a = Math.min(want, have, v.kind === 'bot' ? this.cargoFree(v) : Infinity);
        if (u.kind === 'base') u.fuel -= a; else u.cargoFuel -= a;
        if (v.kind === 'base') v.fuel += a; else v.cargoFuel += a;
      } else if (kind === TANK) {
        const a = Math.min(want, u.fuel, v.kind === 'bot' ? this.statsOf(v).tank - v.fuel : Infinity);
        u.fuel -= a; v.fuel += a;
      }
    }
    // Towing: a wreck, or a bot out of fuel (and with no solar panel) in one of the 8 cells around. No chains: a bot under tow hitches
    // nothing, and a bot that is towing something cannot itself be hitched.
    for (const u of acting) {
      const id = act(u).tow;
      if (id === undefined || u.kind !== 'bot' || u.towing || !this.statsOf(u).hitch || this.towerOf(u.id)) continue;
      const v = this.byId.get(id);
      if (v) {
        if (v === u || v.kind !== 'bot' || v.fuel > 0 || this.statsOf(v).solar > 0 || v.towing || this.towerOf(v.id) || !this.adjacent(u, v)) continue;
        u.towing = v.id;
        continue;
      }
      const w = this.wreck(id);
      if (!w || w.carriedBy || Math.max(Math.abs(w.x - u.x), Math.abs(w.y - u.y)) > 1) continue;
      w.carriedBy = u.id; w.x = u.x; w.y = u.y; u.towing = w.id;
    }
    for (const u of acting) {
      if (!act(u).release || !u.towing || !this.here(u)) continue;
      const id = u.towing, v = this.byId.get(id);
      u.towing = 0;
      if (v) {
        // A bot let go beside a base of another faction than its own is taken in by it (the tug's own base
        // first). Anywhere else, its own base included, it is simply left where it is.
        const near = s.units.filter((b) => b.kind === 'base' && b.faction !== v.faction && (this.adjacent(u, b) || this.adjacent(v, b)));
        const base = near.find((b) => b.faction === u.faction) ?? near[0];
        if (base) this.consume(v, base, rec);
        continue;
      }
      const w = this.wreck(id);
      if (!w) continue;
      w.carriedBy = 0; w.x = u.x; w.y = u.y;
      const bases = s.units.filter((b) => b.kind === 'base' && this.adjacent(u, b));
      const base = bases.find((b) => b.faction === u.faction) ?? bases[0];
      if (base) this.deliver(w, base, rec);
    }
    // Shooting: all shots land together.
    const damage = new Map<number, number>();
    for (const u of acting) {
      const id = act(u).fire;
      if (id === undefined || u.kind !== 'bot' || !this.here(u)) continue;
      const st = this.statsOf(u);
      const v = this.byId.get(id);
      if (!v || v === u || st.weaponRange === 0 || !this.canPay(u, st.weaponFuel)) continue;
      if (dist2(u.x, u.y, v.x, v.y) > st.weaponRange * st.weaponRange) continue;
      if (!lineOfSight(this.notWall, u.x, u.y, v.x, v.y)) continue;
      this.draw(u, st.weaponFuel * R.stepsPerFuel);
      damage.set(v.id, (damage.get(v.id) ?? 0) + st.weaponDamage);
      if (v.kind === 'base' && v.faction !== u.faction) s.factions[u.faction].baseDamage += st.weaponDamage;
      rec.shots.push([u.id, v.id, st.weaponDamage]);
      u.did |= 2;
    }
    for (const [id, dmg] of damage) {
      const v = this.byId.get(id)!;
      v.hp -= dmg;
      if (v.kind === 'base') s.factions[v.faction].events.push({ tick: t, type: 'base_hit', amount: dmg });
    }
    // The collapse: late in a match every base wears away, except that of the faction holding the middle of the map.
    const col = collapseOf(R);
    if (col && t >= col.start && (t - col.start) % col.every === 0) {
      const holder = this.centreHolder();
      s.factions.forEach((f, fi) => {
        const base = this.byId.get(f.baseId);
        if (f.alive && base && fi !== holder) base.hp -= 1;
      });
    }
    // Radio and touch, sent now, delivered next tick.
    const txs: Tx[] = this.injected;
    this.injected = [];
    for (const u of acting) {
      const x = act(u).tx;
      if (!x || !this.here(u)) continue;
      const range = u.kind === 'base' ? R.base.radioRange : this.statsOf(u).txRange;
      if (range <= 0) continue;
      const power = Math.max(1, Math.min(x[2], range));
      const cost = txFuelCost(power, R);
      if (!this.canPay(u, cost)) continue;
      this.draw(u, cost * R.stepsPerFuel);
      if (!this.drop?.('tx', u.id, x[0])) txs.push({ from: u.id, x: u.x, y: u.y, ch: x[0], word: x[1], power });
      rec.tx.push([u.id, x[0], x[1], power]);
    }
    for (const u of acting) {
      const p = act(u).touch;
      if (!p || !this.here(u)) continue;
      const v = this.byId.get(p[0]);
      if (!v || v === u || !this.adjacent(u, v)) continue;
      rec.touch.push([u.id, v.id, p[1].length]);
      if (this.drop?.('touch', u.id, v.id)) continue;
      let box = this.touchIn.get(v.id);
      if (!box) this.touchIn.set(v.id, (box = []));
      box.push({ from: u.id, faction: u.faction, bytes: p[1] });
    }
    // Deaths.
    for (const u of [...s.units]) {
      if (u.hp > 0) continue;
      const f = s.factions[u.faction];
      if (u.kind === 'bot') {
        if (u.towing) { const w = this.wreck(u.towing); if (w) w.carriedBy = 0; }
        // A bot destroyed under tow stays hitched, as a wreck, unless its tug went too.
        const tug = this.towerOf(u.id);
        const held = tug && tug.hp > 0 ? tug : undefined;
        s.wrecks.push({
          id: u.id, faction: u.faction, designId: u.programDesign, x: held ? held.x : u.x, y: held ? held.y : u.y, ore: u.ore, cargoFuel: u.cargoFuel,
          cost: u.cost, memory: this.instances.get(u.id)?.memory().slice() ?? new Uint8Array(MEM), carriedBy: held ? held.id : 0,
          partsDesign: u.partsDesign, globals: this.instances.get(u.id)?.globals() ?? [], firmware: u.firmware,
        });
        rec.ev.push({ type: 'died', id: u.id, faction: u.faction, x: u.x, y: u.y });
        if (u.linked && f.alive) f.events.push({ tick: t, type: 'lost', id: u.id, x: u.x, y: u.y });
      } else {
        f.alive = false; f.eliminatedAt = t; f.queue = [];
        rec.ev.push({ type: 'eliminated', faction: u.faction, id: u.id });
      }
      this.removeUnit(u);
    }
    // Flashing. A bot that has kept at it beside the same bot for long enough overwrites that bot's program with
    // the firmware it carries, and a bot of another faction changes sides with it. Parts, fuel and cargo stay.
    const flashed: { target: Unit; by: Unit; byLinked: boolean; faction: number; designId: number }[] = [];
    for (const u of s.units) {
      if (u.kind !== 'bot') continue;
      const id = this.acts.get(u.id)?.flash;
      const v = id === undefined ? undefined : this.byId.get(id);
      if (!v || v === u || v.kind !== 'bot' || !this.adjacent(u, v) || !this.canPay(u, R.flashFuel)) { u.flashTarget = 0; u.flashCount = 0; continue; }
      this.draw(u, R.flashFuel * R.stepsPerFuel);
      u.flashCount = u.flashTarget === v.id ? u.flashCount + 1 : 1;
      u.flashTarget = v.id;
      if (u.flashCount < R.flashTicks) continue;
      // Taken as they stand now, so that two bots finishing on each other in the same tick change places.
      flashed.push({ target: v, by: u, byLinked: u.linked, faction: u.faction, designId: u.firmware });
      u.flashTarget = 0; u.flashCount = 0;
    }
    for (const x of flashed) {
      const v = x.target, from = v.faction;
      if (from !== x.faction) {
        // To its old owner this is a death: said if the bot was in contact, and not otherwise. The new owner
        // hears of it only through a bot of its own that was in contact, and sees the bot once it is linked.
        const was = s.factions[from], now = s.factions[x.faction];
        if (v.linked && was.alive) was.events.push({ tick: t, type: 'lost', id: v.id, x: v.x, y: v.y });
        if (x.byLinked && now.alive) now.events.push({ tick: t, type: 'seized', id: v.id, x: v.x, y: v.y, fromFaction: from, by: x.by.id });
        v.faction = x.faction; v.believed = x.designId; v.linked = false; v.lastLinked = null;
        const known = this.maps.get(v.id)!, news: number[] = [];
        for (let i = 0; i < known.length; i++) if (known[i]) news.push(i);
        this.fresh.set(v.id, news); this.taken.delete(v.id);
      }
      // What was written is also what the bot will write in its turn.
      v.programDesign = v.firmware = x.designId; v.reflashUntil = t + 1 + R.reflashTicks;
      v.flashTarget = 0; v.flashCount = 0;
      this.instances.set(v.id, this.start(this.designs[x.designId], v));
      rec.ev.push({ type: 'flashed', id: v.id, faction: x.faction, from, designId: x.designId, x: v.x, y: v.y });
    }
    // Who hears what next tick.
    if (txs.length) {
      for (const u of s.units) {
        const got = receive(txs, u, u.kind === 'base' ? null : [u.tuned], R.mixThresholdPct);
        if (!got.length) continue;
        this.radioIn.set(u.id, got);
        for (const g of got) {
          rec.rx.push([u.id, g.ch, g.word, g.bearing, g.strength]);
          if (u.kind === 'base') s.factions[u.faction].heard.push({ tick: t + 1, ...g });
        }
      }
    }
    // Links.
    for (let fi = 0; fi < s.factions.length; fi++) {
      const base = this.byId.get(s.factions[fi].baseId);
      const linked = base ? linkedIds(base, R.base.radioRange, s.units, (u) => (u.kind === 'base' ? R.base.radioRange : this.statsOf(u).txRange)) : new Set<number>();
      for (const u of s.units) {
        if (u.faction !== fi || u.kind === 'base') continue;
        u.linked = linked.has(u.id);
        if (u.linked) u.lastLinked = { tick: t, x: u.x, y: u.y };
      }
    }
    this.firstSightings(t);
    // Maps. A bot in contact, or beside its base, passes on what it has learnt; a bot beside its base also takes
    // in what the faction knows. Nothing comes back down the radio link: a bot in the field knows what it has seen.
    const docked: Unit[] = [];
    for (const u of s.units) {
      if (u.kind !== 'bot') continue;
      const base = this.byId.get(s.factions[u.faction].baseId);
      const home = !!base && this.adjacent(u, base);
      if (home) docked.push(u);
      const news = this.fresh.get(u.id)!;
      if (!news.length || !(home || u.linked)) continue;
      const fm = this.factionMaps[u.faction];
      for (const c of news) if (!fm[c]) { fm[c] = 1; this.factionMapVersion[u.faction]++; }
      news.length = 0;
    }
    for (const u of docked) {
      const v = this.factionMapVersion[u.faction];
      if (this.taken.get(u.id) === v) continue;
      const fm = this.factionMaps[u.faction], own = this.maps.get(u.id)!;
      for (let c = 0; c < fm.length; c++) if (fm[c]) own[c] = 1;
      this.taken.set(u.id, v);
    }

    for (const u of s.units)
      rec.units.push([u.id, u.kind === 'base' ? 1 : 0, u.faction, u.x, u.y, u.hp, u.fuel, u.ore, u.cargoFuel, u.facing, u.towing, u.linked ? 1 : 0, u.programDesign, u.partsDesign, u.firmware]);
    for (const w of s.wrecks) rec.wrecks.push([w.id, w.x, w.y, w.faction, w.carriedBy]);
    s.tick = t + 1;
    for (let fi = 0; fi < s.factions.length; fi++) this.remember(fi);
    return rec;
  }

  /** What a faction's side remembers. Its agent's report is drawn from this, and its base's program can ask for it. */
  recall(faction: number): FactionMemory { return this.memory[faction]; }

  /** Everything in sight of a faction's base or of one of its bots in radio contact, right now. Nothing if its base is gone. */
  sightOf(faction: number): Seen[] {
    const s = this.state, f = s.factions[faction];
    const base = this.byId.get(f.baseId);
    if (!f.alive || !base) return [];
    const out = new Map<string, Seen>();
    for (const u of s.units) {
      if (u.faction !== faction || (u.kind === 'bot' && !u.linked)) continue;
      const radius = u.kind === 'base' ? this.rules.base.sight : this.statsOf(u).sight;
      for (const v of visibleFrom(s, this.notWall, u.x, u.y, radius, u.id, this.map)) out.set(`${v.kind}:${v.id}:${v.x}:${v.y}`, v);
    }
    return [...out.values()];
  }

  /** Is a cell in plain view of a faction's base or of one of its bots in contact? */
  cellSeenBy(faction: number, x: number, y: number): boolean {
    for (const u of this.state.units) {
      if (u.faction !== faction || (u.kind === 'bot' && !u.linked)) continue;
      const r = u.kind === 'base' ? this.rules.base.sight : this.statsOf(u).sight;
      if (dist2(u.x, u.y, x, y) <= r * r && lineOfSight(this.notWall, u.x, u.y, x, y)) return true;
    }
    return false;
  }

  /** The name a faction reads for one of its bots: its parts, and the program its base last gave it if that is another's. */
  private designName(u: Unit): string {
    const parts = this.designs[u.partsDesign]?.name ?? '?', prog = this.designs[u.believed]?.name ?? '?';
    return parts === prog ? parts : `${parts}>${prog}`;
  }

  /** Bring one faction's memory up to date with the tick just played. */
  private remember(fi: number): void {
    const s = this.state, f = s.factions[fi], mem = this.memory[fi];
    for (; mem.eventsRead < f.events.length; mem.eventsRead++) {
      const e = f.events[mem.eventsRead];
      const base = this.byId.get(f.baseId);
      if (e.type === 'built' && e.id !== undefined && base)
        mem.own.set(e.id, { id: e.id, design: this.designs[e.designId!]?.name ?? '?', linked: false, x: base.x, y: base.y, tick: e.tick, believed: e.designId });
      if ((e.type === 'lost' || e.type === 'scrapped') && e.id !== undefined) mem.own.delete(e.id);
      // A bot one of ours took over: known from that moment, at the place it happened.
      if (e.type === 'seized' && e.id !== undefined) { const u = this.byId.get(e.id); mem.own.set(e.id, { id: e.id, design: u ? this.designName(u) : '?', linked: false, x: e.x!, y: e.y!, tick: e.tick, believed: u?.believed }); }
    }
    const linkedNow = new Set<number>();
    for (const u of s.units) {
      if (u.faction !== fi || !u.linked) continue;
      linkedNow.add(u.id);
      if (u.kind === 'bot') mem.own.set(u.id, { id: u.id, design: this.designName(u), linked: true, x: u.x, y: u.y, tick: s.tick, believed: u.believed });
    }
    for (const row of mem.own.values()) if (!linkedNow.has(row.id)) row.linked = false;

    const seen = this.sightOf(fi);
    // An own bot with no radio link is still seen, like anyone else's, while it is in view.
    for (const v of seen) {
      const row = v.kind === KIND.BOT && v.faction === fi ? mem.own.get(v.id) : undefined;
      if (row && !row.linked) { row.x = v.x; row.y = v.y; row.tick = s.tick; }
    }
    const inView = new Set<number>();
    for (const v of seen) {
      if (v.kind !== KIND.ORE && v.kind !== KIND.FUEL) continue;
      const key = this.cell(v.x, v.y);
      inView.add(key);
      mem.deposits.set(key, { x: v.x, y: v.y, kind: v.kind === KIND.ORE ? 'ore' : 'fuel', amount: v.hp, tick: s.tick });
    }
    // A remembered deposit whose cell is in plain view and empty has been mined out.
    for (const [key, d] of mem.deposits) if (!inView.has(key) && d.tick < s.tick && this.cellSeenBy(fi, d.x, d.y)) mem.deposits.delete(key);
  }

  /** The tick from which bases wear away, or -1 when the collapse is off. */
  collapseStart(): number {
    return collapseOf(this.rules)?.start ?? -1;
  }

  /** The faction holding the middle of the map: the one with more bots than any other within `collapse.radius` cells
   *  (straight-line) of the map's centre point. -1 when nobody is there or the most numerous are level. */
  centreHolder(): number {
    const { width, height } = this.map, r2 = 4 * this.rules.collapse.radius ** 2;
    const n = this.state.factions.map(() => 0);
    // doubled coordinates, so the centre of an even-sided map (between four cells) needs no fractions
    for (const u of this.state.units)
      if (u.kind === 'bot' && (2 * u.x - (width - 1)) ** 2 + (2 * u.y - (height - 1)) ** 2 <= r2) n[u.faction]++;
    const most = Math.max(0, ...n);
    return most > 0 && n.filter((c) => c === most).length === 1 ? n.indexOf(most) : -1;
  }

  finished(): boolean {
    const withBase = this.state.factions.filter((f) => f.baseId !== 0);
    return this.state.tick >= this.rules.tickCap || (withBase.length > 1 && withBase.filter((f) => f.alive).length <= 1);
  }

  /** Each faction's place, 0 best, ties sharing a place: a place is the number of factions strictly ahead.
   *  Survivors come first, by base hit points, then by the damage their shots did to other factions' bases; nothing they
   *  own counts, and survivors equal on both draw.
   *  The eliminated follow, by how long they lasted; those eliminated on the same tick draw. */
  placings(): number[] {
    const fs = this.state.factions;
    const hp = (i: number) => Math.max(0, this.byId.get(fs[i].baseId)?.hp ?? 0);
    /** Above zero when faction a did strictly better than faction b. */
    const better = (a: number, b: number): number => {
      const fa = fs[a], fb = fs[b];
      if (fa.alive !== fb.alive) return fa.alive ? 1 : -1;
      return fa.alive ? hp(a) - hp(b) || fa.baseDamage - fb.baseDamage : fa.eliminatedAt - fb.eliminatedAt;
    };
    return fs.map((_f, i) => fs.filter((_g, j) => better(j, i) > 0).length);
  }

  /** Faction numbers, best first, as placings() orders them; factions that draw are listed in faction order. */
  ranking(): number[] {
    const p = this.placings();
    return p.map((_p, i) => i).sort((a, b) => p[a] - p[b] || a - b);
  }

  /** Everything that must match for two runs to count as the same. */
  fingerprintParts(): unknown[] {
    const s = this.state;
    return [
      s.tick, this.rng.state, s.units, s.deposits,
      s.wrecks.map((w) => ({ ...w, memory: sum(w.memory) })),
      s.factions.map((f) => ({ ...f, captures: f.captures.map((c) => ({ ...c, memory: sum(c.memory) })), heard: f.heard.length, events: f.events.length, logs: undefined })),
      [...this.instances].sort((a, b) => a[0] - b[0]).map(([id, inst]) => [id, sum(inst.memory()), inst.allGlobals(), inst.dead]),
      [...this.maps].sort((a, b) => a[0] - b[0]).map(([id, m]) => [id, sum(m), this.fresh.get(id)!.length]), this.factionMaps.map((m) => sum(m)),
      // what each unit will hear and be handed next tick, or when its program next runs
      [...this.radioIn].sort((a, b) => a[0] - b[0]),
      ...[this.touchIn, this.orders].map((x) => [...x].sort((a, b) => a[0] - b[0]).map(([id, ps]) => [id, ps.map((p) => [p.from, p.faction, sum(p.bytes)])])),
    ];
  }

  /** Everything needed to come back to this exact state later with `restore`. Take it between ticks. */
  snapshot(): MatchSnapshot {
    const s = this.state;
    let bytes = 0;
    const instances = [...this.instances].map(([id, inst]) => {
      const { memory, ...rest } = inst.save();
      const packed = pack(memory);
      bytes += packed.chunks.length * CHUNK;
      return { id, wasm: inst.wasm, save: { ...rest, memory: packed }, seen: (this.scans.get(inst)?.seen ?? []).map((x) => ({ ...x })) };
    });
    const maps = [...this.maps].map(([id, m]) => [id, m.slice()] as [number, Uint8Array]);
    bytes += (maps.length + this.factionMaps.length) * this.map.width * this.map.height;
    const data: SnapshotData = {
      designs: this.designs.length, tick: s.tick, rng: this.rng.state,
      units: s.units.map(cloneUnit), wrecks: s.wrecks.map(cloneWreck), deposits: s.deposits.map((d) => ({ ...d })), factions: s.factions.map(cloneFaction),
      occ: [...this.occ], instances,
      radioIn: [...this.radioIn].map(([id, l]) => [id, l.map((r) => ({ ...r }))]),
      touchIn: [...this.touchIn].map(([id, l]) => [id, [...l]]), orders: [...this.orders].map(([id, l]) => [id, [...l]]),
      injected: this.injected.map((t) => ({ ...t })), pendingEv: this.pendingEv.map((e) => ({ ...e })),
      maps, fresh: [...this.fresh].map(([id, l]) => [id, [...l]]),
      factionMaps: this.factionMaps.map((m) => m.slice()), factionMapVersion: [...this.factionMapVersion],
      taken: [...this.taken], sighted: this.sighted.map((x) => [...x]),
      memory: this.memory.map((m) => ({ own: [...m.own.values()].map((r) => ({ ...r })), deposits: [...m.deposits].map(([k, d]) => [k, { ...d }] as [number, Remembered]), eventsRead: m.eventsRead })),
    };
    return { tick: s.tick, bytes, data };
  }

  /** Go back (or forward) to the state a `snapshot` of this match recorded. Programs are started again from their
   *  binaries and given back their memory and variables; their start-up code runs again but changes nothing that
   *  counts. Throws if a program cannot be brought back, which leaves the match unusable. */
  restore(snap: MatchSnapshot): void {
    const d = snap.data as SnapshotData, s = this.state;
    if (d.designs !== this.designs.length) throw new Error(`the snapshot was taken with ${d.designs} designs and this match has ${this.designs.length}`);
    s.tick = d.tick; this.rng.state = d.rng;
    s.units = d.units.map(cloneUnit); s.wrecks = d.wrecks.map(cloneWreck); s.deposits = d.deposits.map((x) => ({ ...x })); s.factions = d.factions.map(cloneFaction);
    this.byId = new Map(s.units.map((u) => [u.id, u]));
    for (const u of s.units) if (u.kind === 'bot' && !this.stats.has(u.partsDesign)) this.stats.set(u.partsDesign, designStats(this.designs[u.partsDesign].parts!));
    this.occ = new Map(d.occ);
    this.radioIn = new Map(d.radioIn.map(([id, l]) => [id, l.map((r) => ({ ...r }))]));
    this.touchIn = new Map(d.touchIn.map(([id, l]) => [id, [...l]])); this.orders = new Map(d.orders.map(([id, l]) => [id, [...l]]));
    this.injected = d.injected.map((t) => ({ ...t })); this.pendingEv = d.pendingEv.map((e) => ({ ...e }));
    this.maps = new Map(d.maps.map(([id, m]) => [id, m.slice()]));
    this.fresh = new Map(d.fresh.map(([id, l]) => [id, [...l]]));
    this.factionMaps = d.factionMaps.map((m) => m.slice()); this.factionMapVersion = [...d.factionMapVersion];
    this.taken = new Map(d.taken); this.sighted = d.sighted.map((x) => new Set(x));
    this.memory = d.memory.map((m) => ({ own: new Map(m.own.map((r) => [r.id, { ...r }])), deposits: new Map(m.deposits.map(([k, x]) => [k, { ...x }])), eventsRead: m.eventsRead }));
    this.instances = new Map();
    for (const x of d.instances) {
      const u = this.byId.get(x.id);
      if (!u) throw new Error(`the snapshot has a program for unit ${x.id}, which it does not have`);
      // Start-up code may call the host: undo what that can change (the random source, the channel tuned, logs).
      const rng = this.rng.state, tuned = u.tuned;
      const inst = new BotInstance(x.wasm, (i) => this.hostFor(u, i), 'tick', { runawaySteps: this.rules.runawaySteps });
      this.rng.state = rng; u.tuned = tuned; this.logs = [];
      if (!inst.load({ ...x.save, memory: unpack(x.save.memory) })) throw new Error(`the program of unit ${x.id} could not be brought back`);
      this.scans.get(inst)!.seen = x.seen.map((v) => ({ ...v }));
      this.instances.set(x.id, inst);
    }
    this.acts.clear();
  }

  /** Why a unit's program will never run again, or null if it still runs (undefined: it has no program). */
  programStopped(id: number): string | null | undefined { return this.instances.get(id)?.dead; }

  // ---------- internals ----------

  private runFactories(rec: TickRecord): void {
    const s = this.state, R = this.rules;
    s.factions.forEach((f, fi) => {
      const base = this.byId.get(f.baseId);
      const item = f.queue[0];
      if (!f.alive || !base || !item) return;
      if (!item.started) {
        if (base.ore < item.cost) return;
        base.ore -= item.cost; item.started = true;
      }
      item.progress += R.buildRate;
      if (item.progress < item.cost) return;
      const spot = this.spawnCells(base).find(([x, y]) => this.free(x, y));
      if (!spot) return;
      const tank = designStats(this.designs[item.designId].parts!).tank;
      const fuel = Math.min(tank, base.fuel);
      base.fuel -= fuel;
      const u = this.spawn(fi, item.designId, spot[0], spot[1], fuel, item.firmware);
      if (item.message) this.handTouch(u.id, base.id, item.message);
      f.queue.shift();
      f.events.push({ tick: s.tick, type: 'built', id: u.id, designId: item.designId });
      rec.ev.push({ type: 'built', id: u.id, faction: fi, designId: item.designId });
    });
  }

  /**
   * Moves happen all at once. Every bot that asked to move and can (no cooldown, fuel for a step) aims at the
   * next cell its way. It gets there if that cell is open land with no deposit, and is empty or being left by a
   * bot that itself gets where it is going: so a queue moves up as one, and a ring of four bots turns round.
   * Two bots of one faction meeting head-on pass each other; bots of different factions block each other.
   * When two or more aim at the same cell, the match's random source picks which of them may have it, so that no
   * compass side and no unit id is favoured. Only moves that happen cost fuel and start a cooldown.
   */
  private resolveMoves(movers: Unit[]): void {
    const R = this.rules;
    const target = new Map<number, number>(); // bot id -> cell it aims at
    for (const u of movers) {
      if (u.kind !== 'bot' || u.cooldown > 0 || !this.canPay(u, R.fuelPerMove)) continue;
      const d = this.acts.get(u.id)!.move!;
      const nx = u.x + DIRS[d][0], ny = u.y + DIRS[d][1];
      if (!this.land(nx, ny) || this.hasDeposit(nx, ny)) continue;
      target.set(u.id, this.cell(nx, ny));
    }
    // A dry bot under tow goes where its tug was, and nobody else may take that cell from it.
    const hauled: Unit[] = [];
    for (const u of movers) {
      const v = target.has(u.id) && u.towing ? this.byId.get(u.towing) : undefined;
      if (v) { hauled.push(v); target.set(v.id, this.cell(u.x, u.y)); }
    }
    if (hauled.length) {
      const reserved = new Set(hauled.map((v) => target.get(v.id)!));
      for (const u of movers) if (reserved.has(target.get(u.id)!)) target.delete(u.id);
      movers = [...movers, ...hauled].sort((a, b) => a.id - b.id);
    }
    // Contests. Decided in order of the lowest id among the bots in each one, and that order is the same whichever
    // way the map is turned; within a contest, every bot is as likely as the others to win.
    const byCell = new Map<number, Unit[]>();
    for (const u of movers) { const c = target.get(u.id); if (c !== undefined) { const l = byCell.get(c); if (l) l.push(u); else byCell.set(c, [u]); } }
    for (const l of [...byCell.values()].filter((l) => l.length > 1).sort((a, b) => a[0].id - b[0].id)) {
      const keep = l[this.rng.below(l.length)];
      for (const u of l) if (u !== keep) target.delete(u.id);
    }
    // Head-on meetings between factions, and moves into a cell that a unit staying put holds.
    const into = (u: Unit): Unit | undefined => { const id = this.occ.get(target.get(u.id)!); return id === undefined ? undefined : this.byId.get(id); };
    for (const u of movers) {
      if (!target.has(u.id)) continue;
      const v = into(u);
      if (v && target.get(v.id) === this.cell(u.x, u.y) && v.faction !== u.faction) { target.delete(u.id); target.delete(v.id); }
    }
    // A bot whose way is held by a bot that is not moving is not moving either, and so on back down the queue.
    for (let changed = true; changed;) {
      changed = false;
      for (const u of movers) {
        if (!target.has(u.id)) continue;
        const v = into(u);
        if (v && !target.has(v.id)) { target.delete(u.id); changed = true; }
      }
    }
    // What is left moves: queues ending at an empty cell, friendly pairs passing, and rings.
    const going = movers.filter((u) => target.has(u.id));
    for (const u of going) this.occ.delete(this.cell(u.x, u.y));
    for (const u of going) {
      const c = target.get(u.id)!;
      u.x = c % this.map.width; u.y = (c - u.x) / this.map.width;
      this.occ.set(c, u.id);
      if (hauled.includes(u)) continue; // pulled, not driven: no fuel, no cooldown, same facing
      u.facing = this.acts.get(u.id)!.move!;
      u.did |= 1;
      this.draw(u, R.fuelPerMove * R.stepsPerFuel);
      u.cooldown = this.statsOf(u).moveEvery * (u.towing ? R.towSlowdown : 1);
      if (u.towing) { const w = this.wreck(u.towing); if (w) { w.x = u.x; w.y = u.y; } }
    }
    for (const u of going) this.look(u);
  }

  private deliver(w: Wreck, base: Unit, rec: TickRecord): void {
    const s = this.state;
    const f = s.factions[base.faction];
    base.ore += Math.floor((w.cost * this.rules.scrapPct) / 100) + w.ore;
    base.fuel += w.cargoFuel;
    f.captures.push({ id: w.id, fromFaction: w.faction, designId: w.designId, partsDesign: w.partsDesign, firmware: w.firmware, memory: w.memory, globals: w.globals, tick: s.tick });
    // Only the receiving side hears about this. The wreck's original owner is told nothing.
    f.events.push({ tick: s.tick, type: 'captured', id: w.id, designId: w.designId, fromFaction: w.faction });
    rec.ev.push({ type: 'delivered', id: w.id, faction: base.faction });
    s.wrecks.splice(s.wrecks.indexOf(w), 1);
  }

  /** A dry bot towed to another faction's base is taken in as a wreck would be: scrap ore, its cargo and fuel, and
   *  a capture of its program, memory and variables. Its owner is told just what a death would tell it. */
  private consume(v: Unit, base: Unit, rec: TickRecord): void {
    const s = this.state, inst = this.instances.get(v.id);
    const f = s.factions[base.faction], owner = s.factions[v.faction];
    base.ore += Math.floor((v.cost * this.rules.scrapPct) / 100) + v.ore;
    base.fuel += v.fuel + v.cargoFuel;
    f.captures.push({
      id: v.id, fromFaction: v.faction, designId: v.programDesign, partsDesign: v.partsDesign, firmware: v.firmware,
      memory: inst?.memory().slice() ?? new Uint8Array(MEM), globals: inst?.globals() ?? [], tick: s.tick,
    });
    f.events.push({ tick: s.tick, type: 'captured', id: v.id, designId: v.programDesign, fromFaction: v.faction });
    if (v.linked && owner.alive) owner.events.push({ tick: s.tick, type: 'lost', id: v.id, x: v.x, y: v.y });
    rec.ev.push({ type: 'consumed', id: v.id, faction: base.faction, from: v.faction, x: v.x, y: v.y });
    this.removeUnit(v);
  }

  private start(d: Design, u: Unit): BotInstance {
    return new BotInstance(d.wasm, (inst) => this.hostFor(u, inst), 'tick', { runawaySteps: this.rules.runawaySteps });
  }
  private newId(): number {
    for (;;) { const id = 1000 + this.rng.below(64000); if (!this.byId.has(id) && !this.state.wrecks.some((w) => w.id === id)) return id; }
  }
  private addUnit(u: Unit): void {
    const us = this.state.units;
    let i = us.length;
    while (i > 0 && us[i - 1].id > u.id) i--;
    us.splice(i, 0, u);
    this.byId.set(u.id, u);
    this.occ.set(this.cell(u.x, u.y), u.id);
  }
  private removeUnit(u: Unit): void {
    this.state.units.splice(this.state.units.indexOf(u), 1);
    this.byId.delete(u.id);
    this.instances.delete(u.id); this.orders.delete(u.id);
    this.maps.delete(u.id); this.fresh.delete(u.id); this.taken.delete(u.id);
    if (this.occ.get(this.cell(u.x, u.y)) === u.id) this.occ.delete(this.cell(u.x, u.y));
    // A tug whose bot is gone without leaving a wreck (taken in, scrapped) is towing nothing.
    if (!this.wreck(u.id)) for (const t of this.state.units) if (t.towing === u.id) t.towing = 0;
  }
  /** The bot towing this unit, if any. */
  private towerOf(id: number): Unit | undefined { return this.state.units.find((t) => t.towing === id && t.kind === 'bot'); }
  /** Still on the map: not taken in or destroyed earlier in this tick. */
  private here(u: Unit): boolean { return this.byId.get(u.id) === u; }
  private wreck(id: number): Wreck | undefined { return this.state.wrecks.find((w) => w.id === id); }
  private cell(x: number, y: number): number { return y * this.map.width + x; }
  private inside(x: number, y: number): boolean { return x >= 0 && y >= 0 && x < this.map.width && y < this.map.height; }
  /** Sight and shots pass: anything but mountain. */
  private notWall = (x: number, y: number): boolean => this.inside(x, y) && !this.map.walls[this.cell(x, y)];
  /** A bot could stand here: neither mountain nor water. */
  private land = (x: number, y: number): boolean => this.notWall(x, y) && !this.map.water[this.cell(x, y)];
  /** Add the cells a unit can see from where it stands to what it knows: every cell within its sight that no
   *  mountain hides. A mountain's own face is seen. A base's knowledge is its faction's. */
  private look(u: Unit): void {
    const r = u.kind === 'base' ? this.rules.base.sight : this.statsOf(u).sight;
    const own = u.kind === 'base' ? this.factionMaps[u.faction] : this.maps.get(u.id)!;
    const news = u.kind === 'base' ? null : this.fresh.get(u.id)!;
    for (let y = Math.max(0, u.y - r); y <= Math.min(this.map.height - 1, u.y + r); y++)
      for (let x = Math.max(0, u.x - r); x <= Math.min(this.map.width - 1, u.x + r); x++) {
        const c = this.cell(x, y);
        if (own[c] || dist2(u.x, u.y, x, y) > r * r || !lineOfSight(this.notWall, u.x, u.y, x, y)) continue;
        own[c] = 1;
        if (news) news.push(c); else this.factionMapVersion[u.faction]++;
      }
  }
  /** A faction is told the first time its base or a bot in contact sees each unit of another faction, where it
   *  was and which of its units saw it (the lowest id, if several did). Seen only by bots out of contact, it is not
   *  told. Units already sighted are skipped before any line of sight is worked out, so this stays cheap. */
  private firstSightings(t: number): void {
    const s = this.state;
    s.factions.forEach((f, fi) => {
      if (!f.alive) return;
      const known = this.sighted[fi];
      let eyes: { u: Unit; r2: number }[] | null = null;
      for (const v of s.units) {
        if (v.faction === fi || known.has(v.id)) continue;
        eyes ??= s.units.filter((u) => u.faction === fi && (u.kind === 'base' || u.linked)).map((u) => {
          const r = u.kind === 'base' ? this.rules.base.sight : this.statsOf(u).sight;
          return { u, r2: r * r };
        });
        const by = eyes.find(({ u, r2 }) => dist2(u.x, u.y, v.x, v.y) <= r2 && lineOfSight(this.notWall, u.x, u.y, v.x, v.y));
        if (!by) continue;
        known.add(v.id);
        f.events.push({ tick: t, type: 'sighted', id: v.id, faction: v.faction, kind: v.kind, x: v.x, y: v.y, by: by.u.id });
      }
    });
  }
  private hasDeposit(x: number, y: number): boolean { return this.state.deposits.some((d) => d.x === x && d.y === y); }
  /** The cells a new bot may appear on, best first: the four beside the base and then the four
   *  corners, each group starting with the side that faces the middle of the map. No compass
   *  direction is preferred, so a map turned a quarter turn plays the same game. */
  private spawnCells(base: Unit): number[][] {
    const cx = this.map.width - 1 - 2 * base.x, cy = this.map.height - 1 - 2 * base.y;
    const rank = ([dx, dy]: readonly [number, number]) => [Math.abs(dx) + Math.abs(dy), -(dx * cx + dy * cy), -(dx * cy - dy * cx)];
    return [...SPAWN_CELLS].sort((a, b) => { const p = rank(a), q = rank(b); return p[0] - q[0] || p[1] - q[1] || p[2] - q[2]; })
      .map(([dx, dy]) => [base.x + dx, base.y + dy]);
  }

  private free(x: number, y: number): boolean { return this.land(x, y) && !this.occ.has(this.cell(x, y)) && !this.hasDeposit(x, y); }
  private adjacent(a: { x: number; y: number }, b: { x: number; y: number }): boolean { return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= 1; }
  // ---------- energy ----------
  // Every use of energy is priced in fuel (one fuel is R.fuelEnergy watt-ticks) and kept in program steps' worth, so
  // that thinking is counted exactly. A solar panel's watts go into `energy` first; fuel is burnt, a whole unit at a
  // time, only for what that does not cover.

  /** Watt-ticks, in the units `energy` is kept in. */
  private perWt(wt: number): number { return Math.floor((wt * this.rules.stepsPerFuel) / this.rules.fuelEnergy); }
  /** Charge in the capacitor, in watt-ticks. */
  chargeOf(u: Unit): number { return Math.floor((Math.max(0, u.energy) * this.rules.fuelEnergy) / this.rules.stepsPerFuel); }
  /** Can it pay for something costing this much fuel, from its capacitor or, failing that, its tank? */
  private canPay(u: Unit, fuel: number): boolean {
    const cost = fuel * this.rules.stepsPerFuel;
    return cost <= u.energy || (u.fuel > 0 && u.fuel >= Math.floor((cost - u.energy) / this.rules.stepsPerFuel));
  }
  /** Take energy. What the capacitor does not hold is burnt from the tank; with the tank empty too, the rest is let go. */
  private draw(u: Unit, cost: number): void {
    u.energy -= cost;
    if (u.energy >= 0) return;
    const burn = Math.min(u.fuel, Math.floor(-u.energy / this.rules.stepsPerFuel));
    u.fuel -= burn; u.energy += burn * this.rules.stepsPerFuel;
    if (u.fuel <= 0) u.energy = 0;
  }

  private cargoFree(u: Unit): number { return u.kind === 'bot' ? this.statsOf(u).cargo - u.ore - u.cargoFuel : 0; }

  /** The host functions one unit's program can call. Reads see the live state; actions are queued. */
  private hostFor(u: Unit, inst: BotInstance): HostCalls {
    const R = this.rules, s = this.state;
    // What the program's last scan saw; it can still read it in later ticks, until it scans again.
    const box: { seen: Seen[] } = { seen: [] };
    this.scans.set(inst, box);
    // A base's lists of its faction's bots and known deposits, as last asked for.
    let fleet: OwnRow[] = [], known: Seen[] = [];
    const mem = (): FactionMemory => this.memory[u.faction];
    const live = (i: number): Unit | undefined => (fleet[i]?.linked ? this.byId.get(fleet[i].id) : undefined);
    const say = (text: string): void => {
      if (this.logs.filter((l) => l[0] === u.id).length >= 16) return;
      this.logs.push([u.id, text]);
      if (!isBot || u.linked) s.factions[u.faction].logs.push({ tick: s.tick, id: u.id, text });
    };
    const a = (): Acts => { let x = this.acts.get(u.id); if (!x) this.acts.set(u.id, (x = {})); return x; };
    const once = <K extends keyof Acts>(k: K, v: Acts[K]): number => { const x = a(); if (x[k] !== undefined) return 0; x[k] = v; return 1; };
    const radio = (i: number): Rx | undefined => this.radioIn.get(u.id)?.[i];
    const touch = (i: number): TouchPacket | undefined => this.touchIn.get(u.id)?.[i];
    const isBot = u.kind === 'bot';
    const dir = (d: number) => Number.isInteger(d) && d >= 0 && d < 4;
    const slotOk = (slot: number): boolean => s.factions[u.faction].blueprints[slot] !== undefined;
    const fwOk = (slot: number): boolean => slot < 0 || slotOk(slot);
    const dockedBot = (id: number): boolean => { const v = this.byId.get(id); return !!v && v.kind === 'bot' && v.faction === u.faction && this.adjacent(u, v); };
    const knows = (c: number): boolean => (isBot ? this.maps.get(u.id)! : this.factionMaps[u.faction])[c] === 1;
    return {
      selfId: () => u.id, faction: () => u.faction, isBase: () => (isBot ? 0 : 1),
      posX: () => u.x, posY: () => u.y, hp: () => u.hp, fuel: () => u.fuel, charge: () => this.chargeOf(u),
      cargoOre: () => u.ore, cargoFuel: () => u.cargoFuel, cargoFree: () => this.cargoFree(u),
      now: () => s.tick, collapseAt: () => this.collapseStart(), stepsLeft: () => inst.stepsLeft(), towing: () => u.towing,
      random: () => this.rng.next() >>> 1,
      mapW: () => this.map.width, mapH: () => this.map.height,
      terrain: (x, y) => (!this.inside(x, y) ? 2 : !knows(this.cell(x, y)) ? 4 : this.map.walls[this.cell(x, y)] ? 1 : this.map.water[this.cell(x, y)] ? 3 : 0),
      baseX: () => this.byId.get(s.factions[u.faction].baseId)?.x ?? -1,
      baseY: () => this.byId.get(s.factions[u.faction].baseId)?.y ?? -1,
      pathDir: (x, y) => {
        inst.charge(R.pathDirCost);
        const blocked = new Set<number>();
        for (const d of s.deposits) blocked.add(this.cell(d.x, d.y));
        for (const b of s.units) if (b.kind === 'base') blocked.add(this.cell(b.x, b.y));
        // Ground it has not seen is taken to be open, so it finds out by going there.
        const open = (px: number, py: number) => !knows(this.cell(px, py)) || (this.land(px, py) && !blocked.has(this.cell(px, py)));
        const W = this.map.width, H = this.map.height, tx = x | 0, ty = y | 0;
        const plain = pathStep(open, W, H, u.x, u.y, tx, ty);
        // A unit in one of the four cells beside it is in the way, and the bot goes round it if that costs no more than
        // R.pathDetour extra steps; otherwise it keeps to the plain way and waits for the cell to clear (or, if it is a
        // friend coming the other way, passes it). Only the four cells: it plans around what touches it, not traffic.
        const near = new Set<number>();
        for (const [dx, dy] of DIRS) { const nx = u.x + dx, ny = u.y + dy; if (this.inside(nx, ny) && this.occ.has(this.cell(nx, ny))) near.add(this.cell(nx, ny)); }
        if (plain.dir < 0) return u.x === tx && u.y === ty ? -1 : -2;
        if (!near.size) return plain.dir;
        const round = pathStep((px, py) => open(px, py) && !near.has(this.cell(px, py)), W, H, u.x, u.y, tx, ty);
        return round.dir >= 0 && round.dist <= plain.dist + R.pathDetour ? round.dir : plain.dir;
      },
      scan: () => { box.seen = visibleFrom(s, this.notWall, u.x, u.y, isBot ? this.statsOf(u).sight : R.base.sight, u.id, this.map); return box.seen.length; },
      seenKind: (i) => box.seen[i]?.kind ?? 0, seenId: (i) => box.seen[i]?.id ?? 0, seenFaction: (i) => box.seen[i]?.faction ?? -1,
      seenX: (i) => box.seen[i]?.x ?? -1, seenY: (i) => box.seen[i]?.y ?? -1, seenHp: (i) => box.seen[i]?.hp ?? 0,
      listen: (ch) => { if (Number.isInteger(ch) && ch >= 0 && ch < R.channels) u.tuned = ch; },
      radioCount: () => this.radioIn.get(u.id)?.length ?? 0,
      radioChannel: (i) => radio(i)?.ch ?? -1, radioWord: (i) => radio(i)?.word ?? 0,
      radioBearing: (i) => radio(i)?.bearing ?? -1, radioStrength: (i) => radio(i)?.strength ?? 0,
      transmit: (ch, word, power) => (Number.isInteger(ch) && ch >= 0 && ch < R.channels && power >= 1 ? once('tx', [ch, word | 0, power | 0]) : 0),
      touchCount: () => this.touchIn.get(u.id)?.length ?? 0,
      touchFrom: (i) => touch(i)?.from ?? 0, touchFaction: (i) => touch(i)?.faction ?? -1,
      touchLen: (i) => touch(i)?.bytes.length ?? 0, touchByte: (i, j) => touch(i)?.bytes[j] ?? 0,
      touchSend: (target, ptr, len) => (len < 0 || len > R.touchBytes ? 0 : once('touch', [target, inst.readBytes(ptr, len)])),
      moved: () => u.did & 1, fired: () => (u.did >> 1) & 1,
      move: (d) => (isBot && dir(d) ? once('move', d) : 0),
      fire: (id) => (isBot && this.statsOf(u).weaponRange > 0 ? once('fire', id) : 0),
      mine: (d) => (isBot && dir(d) ? once('mine', d) : 0),
      transfer: (id, kind, amount) => (kind === ORE || kind === FUEL || kind === TANK ? once('transfer', [id, kind, amount]) : 0),
      refuel: (amount) => (isBot ? once('refuel', amount) : 0),
      tow: (id) => (isBot && this.statsOf(u).hitch ? once('tow', id) : 0),
      release: () => (isBot && u.towing ? once('release', true) : 0),
      flash: (id) => {
        const v = this.byId.get(id);
        if (!isBot || !v || v === u || v.kind !== 'bot' || !this.adjacent(u, v) || !this.canPay(u, R.flashFuel) || !once('flash', id)) return -1;
        return R.flashTicks - 1 - (u.flashTarget === id ? u.flashCount : 0);
      },
      // A base's own orders, from its blueprints.
      blueprints: () => (isBot ? 0 : s.factions[u.faction].blueprints.length),
      blueprintCost: (slot) => { const id = isBot ? undefined : s.factions[u.faction].blueprints[slot]; return id === undefined ? -1 : designCost(this.designs[id].parts!); },
      queueLen: () => (isBot ? 0 : s.factions[u.faction].queue.length),
      seenSlot: (i) => {
        const x = box.seen[i], v = x && x.kind === KIND.BOT && x.faction === u.faction ? this.byId.get(x.id) : undefined;
        return isBot || !v ? -1 : s.factions[u.faction].blueprints.indexOf(v.believed);
      },
      build: (slot, fw, ptr, len) => (isBot || !slotOk(slot) || !fwOk(fw) || len < 0 || len > R.touchBytes || s.factions[u.faction].queue.length >= R.baseQueueMax ? 0 : once('build', [slot, fw, inst.readBytes(ptr, len)])),
      cancelBuild: (index) => (isBot || !s.factions[u.faction].queue[index] ? 0 : once('cancel', index)),
      reflash: (id, slot, fw, ptr, len) => (isBot || !slotOk(slot) || !fwOk(fw) || len < 0 || len > R.touchBytes || !dockedBot(id) ? 0 : once('reflash', [id, slot, fw, inst.readBytes(ptr, len)])),
      scrap: (id) => (isBot || !dockedBot(id) ? 0 : once('scrap', id)),
      // A base's view of the map: what its agent's report would show.
      survey: () => {
        if (isBot) return 0;
        box.seen = this.sightOf(u.faction).filter((v) => v.id !== u.id).map((v) => ({ ...v, d2: dist2(u.x, u.y, v.x, v.y) })).sort(nearestFirst(u.x, u.y, this.map));
        return box.seen.length;
      },
      fleet: () => { fleet = isBot ? [] : [...mem().own.values()].sort((p, q) => p.id - q.id); return fleet.length; },
      fleetId: (i) => fleet[i]?.id ?? 0,
      fleetSlot: (i) => (fleet[i]?.believed === undefined ? -1 : s.factions[u.faction].blueprints.indexOf(fleet[i].believed!)),
      fleetLinked: (i) => (fleet[i]?.linked ? 1 : 0),
      fleetX: (i) => live(i)?.x ?? fleet[i]?.x ?? -1, fleetY: (i) => live(i)?.y ?? fleet[i]?.y ?? -1,
      fleetTick: (i) => fleet[i]?.tick ?? -1,
      fleetHp: (i) => live(i)?.hp ?? -1, fleetFuel: (i) => live(i)?.fuel ?? -1,
      fleetOre: (i) => live(i)?.ore ?? -1, fleetCargoFuel: (i) => live(i)?.cargoFuel ?? -1,
      deposits: () => {
        known = isBot ? [] : [...mem().deposits.values()].map((d) => ({ kind: d.kind === 'ore' ? KIND.ORE : KIND.FUEL, id: d.tick, faction: -1, x: d.x, y: d.y, hp: d.amount, d2: dist2(u.x, u.y, d.x, d.y) }));
        // Nearest first, like scan; when it was seen plays no part in the order.
        const order = nearestFirst(u.x, u.y, this.map);
        known.sort((p, q) => order({ ...p, id: 0 }, { ...q, id: 0 }));
        return known.length;
      },
      depositKind: (i) => known[i]?.kind ?? 0, depositX: (i) => known[i]?.x ?? -1, depositY: (i) => known[i]?.y ?? -1,
      depositAmount: (i) => known[i]?.hp ?? -1, depositTick: (i) => known[i]?.id ?? -1,
      log: (ptr) => say(inst.readString(ptr).slice(0, 200)),
      logi: (tag, value) => say(`${tag}: ${value}`),
    };
  }
}

function sum(bytes: Uint8Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

export { KIND };
