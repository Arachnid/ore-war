import { PARTS, RULES, designCost, designCrystal, designStats, siegePct, siegeStart, txCost, type PartTable, type Rules, type Stats } from '../config';
import { BotInstance, type HostCalls, type InstanceSave } from '../bot/runtime';
import { stopKey } from '../bot/srcmap';
import { Rng } from './rng';
import { DIRS, DIRS8, dist2, lineOfSight, pathStep } from './geometry';
import { receive, receiveOpen, type Tx, type Rx } from './radio';
import { A } from './acts';
import { visibleFrom, linkedIds, nearestFirst, KIND, type Seen } from './vision';
import type {
  GameMap, Design, State, Unit, Wreck, FactionState, TickRecord, Command, CommandResult, SimEvent, Deposit, FactionMemory, OwnRow, Remembered, RememberedWreck, EnemyRow,
  Combat,
  FactoryTicks,
  OreFlow,
  Hurt,
  RadioHealth,
} from './types';

const ORE = 4, CRYSTAL = 5;
const MEM = 65536;
const SPAWN_CELLS: readonly (readonly [number, number])[] = [[0, -1], [1, 0], [0, 1], [-1, 0], [1, -1], [1, 1], [-1, 1], [-1, -1]];

interface Acts {
  move?: number; fire?: number; /** a shot at a forest cell: fire and fireAt share the one shot a tick */ fireAt?: [x: number, y: number]; mine?: number; tow?: number; release?: boolean; flash?: number; detonate?: boolean;
  transfer?: [number, number, number]; tx?: [number, number, number]; touch?: [number, Uint8Array];
  // A base program's orders. Slots are positions in its faction's blueprints; a firmware slot of -1 is "its own".
  build?: [slot: number, firmware: number, message: Uint8Array]; cancel?: number;
  reflash?: [unit: number, slot: number, firmware: number, message: Uint8Array]; scrap?: number;
  /** wake(code): the base program asks for its agent */
  wake?: number;
}
interface TouchPacket { from: number; faction: number; bytes: Uint8Array }

/** A match's whole state at the start of a tick, from `Match.snapshot`. Opaque: hand it back to `Match.restore`.
 *  It shares unchanging data (programs, wreck memories) with the match it came from, so it is only good for a
 *  match with the same designs, in the same process. */
/** A faction's linked bots' program runs of one design: how many ran, how many ran out of steps, and those by the
 *  line they ran out on (stopKey) where it is known. */
export interface Thinking { runs: number; out: number; at: Record<string, number> }

export interface MatchSnapshot { readonly tick: number; readonly bytes: number; readonly data: unknown }
interface SnapshotData {
  designs: number; tick: number; rng: number;
  units: Unit[]; wrecks: Wreck[]; deposits: Deposit[]; factions: FactionState[];
  occ: [number, number][];
  instances: { id: number; wasm: Uint8Array; save: Omit<InstanceSave, 'memory'> & { memory: Packed }; seen: Seen[] }[];
  radioIn: [number, Rx[]][]; touchIn: [number, TouchPacket[]][]; orders: [number, TouchPacket[]][]; injected: Tx[]; pendingEv: SimEvent[];
  maps: [number, Uint8Array][]; fresh: [number, number[]][]; factionMaps: Uint8Array[]; factionMapVersion: number[];
  taken: [number, number][]; sighted: number[][];
  memory: { own: OwnRow[]; deposits: [number, Remembered][]; eventsRead: number; enemies?: EnemyRow[]; wrecks?: RememberedWreck[] }[];
  forest: Uint8Array;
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

/** fireMiss() answers: why the last shot asked for did not land. 0 when it landed or none was asked for. */
export const MISS_RANGE = 1, MISS_SIGHT = 2, MISS_CHARGE = 3, MISS_GONE = 4;

export interface MatchOptions {
  map: GameMap; seed: number;
  factions: { name: string; site: number | null }[];
  rules?: Partial<Rules>;
  /** The part levels to play by (a replay header's `parts`); left out, today's PARTS. */
  parts?: unknown;
}

/** One match. Deterministic: the same options, designs and commands always give the same ticks. */
export class Match {
  readonly state: State;
  readonly rules: Rules;
  /** The part levels this match plays by: prices, crystal and stats. */
  readonly parts: PartTable;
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
  // its base; each faction has the map its base and its agent go by. 0 = unknown, KNOWN (1) = known, and not forest;
  // FOREST (2) = known, and a standing tree when last seen. Mountains and water never change, so a known cell's
  // terrain is read from the map; only a tree's standing has to be remembered. See `learn`.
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
  /** Whether the map had any forest at the start: only then is the forest part of the state hash, so that a match
   *  without forest hashes as it did before there were forests (and older replays still verify). */
  private forested: boolean;
  /** Keep what each unit asked for and what came of it, in TickRecord.acts (src/sim/acts.ts): for tests and practice
   *  matches played to be studied, never live matches. It changes nothing in the match. */
  recordActions = false;
  /** This tick's rows while recordActions is on. */
  private noted: number[][] | null = null;

  constructor(opts: MatchOptions) {
    this.rules = { ...RULES, ...opts.rules, base: { ...RULES.base, ...(opts.rules?.base ?? {}) } };
    this.parts = (opts.parts as PartTable | undefined) ?? PARTS;
    // Trees take this match's hit points (a map file's carry the default rules'). The match shoots its own copy.
    const hp = Math.min(255, Math.max(1, this.rules.forestHp));
    this.map = { ...opts.map, forest: opts.map.forest.map((v) => (v ? hp : 0)), deposits: opts.map.deposits.map((d) => ({ ...d })) };
    this.forested = this.map.forest.some((v) => v > 0);
    this.rng = new Rng(opts.seed);
    this.state = { tick: 0, units: [], wrecks: [], deposits: this.map.deposits, factions: [] };
    opts.factions.forEach((f, i) => {
      this.factionMaps.push(new Uint8Array(this.map.width * this.map.height)); this.factionMapVersion.push(0); this.sighted.push(new Set());
      this.memory.push({ own: new Map(), deposits: new Map(), eventsRead: 0, enemies: new Map(), wrecks: new Map() });
      const fs: FactionState = { name: f.name, site: f.site, alive: true, baseId: 0, eliminatedAt: -1, baseDamage: 0, botValueDestroyed: 0, blueprints: [], queue: [], captures: [], heard: [], events: [], logs: [] };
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
      crystal: this.rules.base.startCrystal, ore: this.rules.base.startOre, cargoCrystal: 0,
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
  /** Told of every shot a bot ordered that did not go off for want of range or line of sight (the order is quietly
   *  dropped in play). Set only by practice runs, to tell the agent; not part of a snapshot or of the state hash. */
  missed: ((unit: number, why: 'range' | 'sight') => void) | null = null;
  /** Each faction's linked bots' shots at units, by design, running counts for the whole match (a report tells what was
   *  added since the last one). Shots by bots out of contact are not counted: their owner could not know of them. Not
   *  part of a snapshot or of the state hash. */
  combat: Map<string, Combat>[] = [];
  /** Each faction's linked bots' last landed shot at a unit, by program (design id): the tick. Kept for the whole match
   *  (the wake report flags an armed design that has gone a long time without one). Harness-only, like `combat`. */
  landedAt: Map<number, number>[] = [];
  /** Each faction's hits taken, on its base and its linked bots, by attacking unit: running counts, like `combat`. */
  hurt: Map<number, Hurt>[] = [];
  /** What destroyed each linked bot that was lost: the units whose shots hit it on its last tick. Harness-only. */
  lostTo = new Map<number, { id: number; faction: number; damage: number }[]>();
  /** Each faction's factory, tick by tick: running counts, like `combat`. */
  factory: FactoryTicks[] = [];
  /** Each faction's base store of ore, where it came from and went: running counts, like `factory`. Agents worked out
   *  their income by subtracting one report's store from the next (review of 2026-12-15). */
  oreFlow: OreFlow[] = [];
  /** Each faction's radio reception: running counts, like `combat`. */
  radioHealth: RadioHealth[] = [];
  /** Each faction's linked bots' program runs, by program name: how many ran, and how many of them ran out of steps.
   *  Running counts, like `combat`. Match jvy5527rkpzdigur: MiMo's army stood at GLM's base for 1,200 ticks without
   *  firing, every fighter out of steps each tick before its fire(), and nothing told the agent. */
  thinking: Map<string, Thinking>[] = [];
  private tally(u: Unit, f: (c: Combat) => void): void {
    if (!u.linked) return;
    const by = (this.combat[u.faction] ??= new Map()), name = this.designs[u.programDesign]?.name ?? '?';
    let c = by.get(name);
    if (!c) by.set(name, (c = { ordered: 0, landed: 0, damage: 0, range: 0, sight: 0, charge: 0, gone: 0 }));
    f(c);
  }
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
  /** The cells whose terrain a faction knows or not (0), row by row: what its base has seen, what its bots
   *  saw while linked, and what bots brought back into contact. A known cell is 2 where the faction last saw a
   *  standing tree, else 1 (and then the map's walls and water say what it is). */
  knownTo(faction: number): Uint8Array { return this.factionMaps[faction]; }
  /** The same for one bot: what it has seen itself, plus what its faction knew when it was last at the base. */
  knownBy(id: number): Uint8Array | undefined { return this.maps.get(id); }
  /** Give a bot the whole map, trees as they stand now. Only the test bench uses this. */
  teach(id: number): void { const k = this.maps.get(id); if (k) for (let c = 0; c < k.length; c++) k[c] = this.map.forest[c] ? FOREST : KNOWN; }
  memoryOf(id: number): Uint8Array | undefined { return this.instances.get(id)?.memory().slice(); }
  /** A unit's program's module-level variables, by name. */
  globalsOf(id: number): [string, string][] { return this.instances.get(id)?.globals() ?? []; }
  statsOf(u: Unit): Stats { return this.stats.get(u.partsDesign)!; }

  /** Put a bot on the map directly. Used by the factory, the test bench and tests. */
  spawn(faction: number, designId: number, x: number, y: number, charge?: number, firmware?: number): Unit {
    const d = this.designs[designId];
    if (!d || d.kind !== 'bot' || !d.parts) throw new Error(`design ${designId} is not a bot design`);
    if (!this.free(x, y)) throw new Error(`cell (${x},${y}) is not free`);
    if (!this.stats.has(designId)) this.stats.set(designId, designStats(d.parts, this.parts));
    const st = this.stats.get(designId)!;
    const u: Unit = {
      id: this.newId(), faction, kind: 'bot', x, y, hp: st.hp, crystal: 0, ore: 0, cargoCrystal: 0,
      facing: 0, cooldown: 0, tuned: 0, towing: 0, energy: this.perWt(charge ?? st.battery),
      partsDesign: designId, programDesign: designId, believed: designId, did: 0, flashTarget: 0, flashCount: 0,
      firmware: firmware ?? designId, cost: designCost(d.parts, this.parts), reflashUntil: 0, linked: false, lastLinked: null,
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
      // A resignation: the base is at 0 hit points, and the tick's deaths take it like any other fallen base.
      if (c.t === 'concede') {
        base.hp = 0;
        this.pendingEv.push({ type: 'conceded', faction: c.faction, id: base.id });
        return { ok: true };
      }
      if (c.t === 'build') {
        const d = own(c.designId, 'bot');
        if (typeof d === 'string') return { ok: false, error: d };
        const x = extras(c);
        if (typeof x === 'string') return { ok: false, error: x };
        f.queue.push({ designId: c.designId, progress: 0, cost: designCost(d.parts!, this.parts), crystal: designCrystal(d.parts!, this.parts), started: false, ...x });
        return { ok: true };
      }
      if (c.t === 'cancel') {
        const item = f.queue[c.index];
        if (!item) return { ok: false, error: `no build at position ${c.index}` };
        if (item.started) { base.ore += item.cost; base.crystal += item.crystal; this.flow(base.faction).refunded += item.cost; }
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
    const tug = this.towedBy(u); if (tug) tug.towing = 0;
    const ore = Math.floor((u.cost * this.rules.scrapPct) / 100) + u.ore, crystal = u.cargoCrystal;
    base.ore += ore; base.crystal += crystal; this.flow(base.faction).salvaged += ore;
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
    u.tag = undefined;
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
      // Noted for the harness, which wakes the agent (src/harness/wakes.ts); nothing in the game changes.
      if (x.wake !== undefined && f.alive) f.events.push({ tick: s.tick, type: 'wake', amount: x.wake });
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
        if (item) { if (item.started) { base.ore += item.cost; base.crystal += item.crystal; this.flow(base.faction).refunded += item.cost; } f.queue.splice(x.cancel, 1); }
      }
      if (x.build && f.queue.length < R.baseQueueMax) {
        const [slot, fw, message] = x.build;
        const designId = f.blueprints[slot], fx = firmware(fw);
        if (designId !== undefined && fx) f.queue.push({ designId, progress: 0, cost: designCost(this.designs[designId].parts!, this.parts), crystal: designCrystal(this.designs[designId].parts!, this.parts), started: false, ...(message.length ? { message: [...message] } : {}), ...fx });
      }
    }
  }

  // ---------- the tick ----------

  tick(): TickRecord {
    const s = this.state, R = this.rules, t = s.tick;
    const rec: TickRecord = { t, units: [], wrecks: [], deposits: [], tx: [], rx: [], touch: [], shots: [], ev: this.pendingEv.splice(0), logs: [], traps: [], steps: [] };
    this.logs = rec.logs;
    this.acts.clear();
    const noted = (this.noted = this.recordActions ? [] : null);

    for (const u of s.units) if (u.cooldown > 0) u.cooldown--;
    this.runFactories(rec);
    // The plant: a fixed wattage into the bot's own battery, up to what it holds.
    for (const u of s.units) {
      if (u.kind !== 'bot') continue;
      const st = this.statsOf(u);
      u.energy = Math.min(this.perWt(st.battery), u.energy + this.perWt(st.plant));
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
      // A bot thinks only as far as its battery pays for: with nothing in it, not at all.
      const budget = u.kind === 'bot' ? Math.min(full, u.energy) : full;
      if (budget <= 0) { if (u.outOfSteps) u.outOfSteps = 0; this.note(u, A.noCharge); continue; }
      const r = inst.runTick(budget);
      rec.steps.push([u.id, r.steps]);
      if (r.trap) { rec.traps.push(!r.at ? [u.id, r.trap] : r.at.inCall ? [u.id, r.trap, r.at.line, 1] : [u.id, r.trap, r.at.line]); this.note(u, r.trap === 'budget' ? A.outOfSteps : A.trapped); }
      if (r.trap === 'budget') u.outOfSteps = (u.outOfSteps ?? 0) + 1; else if (u.outOfSteps) u.outOfSteps = 0;
      if (u.kind === 'bot' && u.linked) {
        const by = (this.thinking[u.faction] ??= new Map()), name = this.designs[u.programDesign]?.name ?? '?';
        const c = by.get(name) ?? { runs: 0, out: 0, at: {} };
        c.runs++;
        if (r.trap === 'budget') { c.out++; if (r.at) { const k = stopKey(r.at); c.at[k] = (c.at[k] ?? 0) + 1; } }
        by.set(name, c);
      }
      this.draw(u, r.steps);
    }
    this.radioIn = new Map();
    this.touchIn = new Map();

    this.baseOrders(rec);
    const acting = s.units.filter((u) => this.acts.has(u.id));
    const act = (u: Unit) => this.acts.get(u.id)!;

    for (const u of acting) { u.did = 0; u.miss = undefined; }
    this.resolveMoves(acting.filter((u) => act(u).move !== undefined));
    // Mining.
    for (const u of acting) {
      const d = act(u).mine;
      if (d === undefined || u.kind !== 'bot') continue;
      const dep = s.deposits.find((p) => p.x === u.x + DIRS8[d][0] && p.y === u.y + DIRS8[d][1]);
      if (!dep) { this.note(u, A.mineNothing, d); continue; }
      const amt = Math.min(R.mineRate, dep.amount, this.cargoFree(u));
      if (amt <= 0) { this.note(u, A.mineFull, d); continue; }
      this.note(u, A.mined, d, amt);
      dep.amount -= amt;
      if (dep.kind === 'ore') u.ore += amt; else u.cargoCrystal += amt;
      rec.deposits.push([dep.x, dep.y, dep.amount]);
      if (dep.amount <= 0) s.deposits.splice(s.deposits.indexOf(dep), 1);
    }
    // Transfers.
    for (const u of acting) {
      const tr = act(u).transfer;
      if (!tr) continue;
      const [targetId, kind, want] = tr;
      const v = this.byId.get(targetId);
      if (!v || v === u || !this.adjacent(u, v) || want <= 0) { this.note(u, want <= 0 && v && v !== u ? A.transferNone : A.transferAway, targetId); continue; }
      if (kind === ORE) {
        const a = Math.min(want, u.ore, v.kind === 'bot' ? this.cargoFree(v) : Infinity);
        this.note(u, a > 0 ? A.transferred : A.transferNone, targetId, a);
        u.ore -= a; v.ore += a;
        if (a > 0 && v.kind === 'base') this.flow(v.faction).unloaded += a;
        if (a > 0 && u.kind === 'base') this.flow(u.faction).loaded += a;
      } else if (kind === CRYSTAL) {
        const have = u.kind === 'base' ? u.crystal : u.cargoCrystal;
        const a = Math.min(want, have, v.kind === 'bot' ? this.cargoFree(v) : Infinity);
        this.note(u, a > 0 ? A.transferred : A.transferNone, targetId, a);
        if (u.kind === 'base') u.crystal -= a; else u.cargoCrystal -= a;
        if (v.kind === 'base') v.crystal += a; else v.cargoCrystal += a;
      } else this.note(u, A.transferNone, targetId);
    }
    // Towing a wreck in the bot's cell or one of the 8 around.
    for (const u of acting) {
      const id = act(u).tow;
      if (id === undefined) continue;
      if (u.kind !== 'bot' || u.towing || !this.statsOf(u).hitch || !this.here(u)) { this.note(u, A.towFailed, id); continue; }
      const w = this.wreck(id);
      if (!w) {
        // A bot of its own faction beside it, that is not towing and not already in tow; a bot in tow cannot tow.
        const v = R.towBots ? this.byId.get(id) : undefined;
        if (!v || v === u || v.kind !== 'bot' || v.faction !== u.faction || !this.adjacent(u, v) || v.towing || this.towedBy(v) || this.towedBy(u)) { this.note(u, A.towFailed, id); continue; }
        u.towing = v.id;
        this.note(u, A.towed, id);
        continue;
      }
      if (w.carriedBy || Math.max(Math.abs(w.x - u.x), Math.abs(w.y - u.y)) > 1) { this.note(u, A.towFailed, id); continue; }
      w.carriedBy = u.id; w.x = u.x; w.y = u.y; u.towing = w.id;
      this.note(u, A.towed, id);
    }
    for (const u of acting) {
      if (!act(u).release) continue;
      if (!u.towing || !this.here(u)) { this.note(u, A.releaseNone); continue; }
      this.note(u, A.released);
      const id = u.towing;
      u.towing = 0;
      const w = this.wreck(id);
      if (!w) continue; // a bot in tow is simply let go where it stands
      w.carriedBy = 0; w.x = u.x; w.y = u.y;
      const bases = s.units.filter((b) => b.kind === 'base' && this.adjacent(u, b));
      const base = bases.find((b) => b.faction === u.faction) ?? bases[0];
      if (base) this.deliver(w, base, rec);
    }
    // Shooting: all shots land together.
    const damage = new Map<number, number>(), chopped = new Map<number, number>();
    /** The factions whose shots hit each bot this tick: those a bot that dies of it counts as destroyed by. */
    const hitBy = new Map<number, Set<number>>();
    // Shots by other factions that hit a linked bot this tick: what destroyed it, if it dies.
    const shotAt = new Map<number, { id: number; faction: number; damage: number }[]>();
    for (const u of acting) {
      const at = act(u).fireAt;
      if (!at || u.kind !== 'bot' || !this.here(u)) continue;
      // A shot at a forest cell: the same range, line, energy and damage as at a unit. The tree's own cell does not
      // block the line. At anything but a standing tree it is not fired, and costs nothing.
      const st = this.statsOf(u), [x, y] = at, c = this.cell(x, y);
      if (st.weaponRange === 0) { this.note(u, A.fireCannot, -1); continue; }
      if (!this.inside(x, y) || !this.map.forest[c]) { this.note(u, A.fireGone, -1); continue; }
      if (dist2(u.x, u.y, x, y) > st.weaponRange * st.weaponRange) { this.note(u, A.fireRange, -1); continue; }
      if (!lineOfSight(this.notWall, u.x, u.y, x, y)) { this.note(u, A.fireLine, -1); continue; }
      if (!this.canPay(u, st.weaponEnergy)) { this.note(u, A.fireCharge, -1); continue; }
      this.note(u, A.hit, -1, st.weaponDamage);
      this.draw(u, this.perWt(st.weaponEnergy));
      chopped.set(c, (chopped.get(c) ?? 0) + st.weaponDamage);
      (rec.chops ??= []).push([u.id, x, y, st.weaponDamage]);
      u.did |= 2;
    }
    // Self-destruct: arming starts now; a bot already armed counts down, and at 0 blows up with the shots.
    const blasts: Unit[] = [];
    if (R.blast) {
      for (const u of acting) if (act(u).detonate && u.kind === 'bot' && this.here(u) && !u.arming) { u.arming = R.blast.armTicks + 1; rec.ev.push({ type: 'arming', id: u.id, faction: u.faction, x: u.x, y: u.y }); }
      for (const u of s.units) if (u.kind === 'bot' && u.arming && --u.arming === 0) blasts.push(u);
    }
    for (const u of blasts) {
      const B = R.blast!, wt = u.energy / R.stepsPerWt, dmg = Math.floor(wt * B.dmgPerWt);
      u.energy = 0; damage.set(u.id, (damage.get(u.id) ?? 0) + u.hp);
      rec.ev.push({ type: 'blast', id: u.id, faction: u.faction, x: u.x, y: u.y });
      for (const v of s.units) {
        if (v === u || Math.max(Math.abs(v.x - u.x), Math.abs(v.y - u.y)) > B.radius) continue;
        // At a base: baseFactor of the blast, and the siege's late bonus as for a shot.
        const d = v.kind === 'base' ? Math.floor(dmg * B.baseFactor * siegePct(R, t) / 100) : dmg;
        if (d <= 0) continue;
        damage.set(v.id, (damage.get(v.id) ?? 0) + d);
        if (v.faction !== u.faction) {
          if (v.kind === 'base') s.factions[u.faction].baseDamage += d;
          if (v.kind === 'bot' || v.hp > 0) { let f = hitBy.get(v.id); if (!f) hitBy.set(v.id, (f = new Set())); f.add(u.faction); }
        }
        rec.shots.push([u.id, v.id, d]);
      }
    }
    for (const u of acting) {
      const id = act(u).fire;
      if (id === undefined || !this.here(u)) continue;
      // A base fires its gun only when its program asks: rules.turret's range and damage, no power, then a reload
      // (the base's cooldown, which nothing else of a base uses).
      const isBase = u.kind === 'base';
      const st = isBase ? { weaponRange: R.turret.range, weaponDamage: R.turret.damage, weaponEnergy: 0 } : this.statsOf(u);
      const v = this.byId.get(id);
      if (st.weaponRange === 0 || (isBase && u.cooldown > 0)) { this.note(u, A.fireCannot, id); continue; }
      this.tally(u, (c) => c.ordered++);
      // MISS_* are 1..4, as fireRange..fireGone are 21..24.
      const miss = (why: number, k: 'range' | 'sight' | 'charge' | 'gone') => { u.miss = why; this.note(u, A.hit + why, id); this.tally(u, (c) => c[k]++); if (k === 'range' || k === 'sight') this.missed?.(u.id, k); };
      if (!v || v === u) { miss(MISS_GONE, 'gone'); continue; }
      if (dist2(u.x, u.y, v.x, v.y) > st.weaponRange * st.weaponRange) { miss(MISS_RANGE, 'range'); continue; }
      if (!lineOfSight(this.notWall, u.x, u.y, v.x, v.y)) { miss(MISS_SIGHT, 'sight'); continue; }
      if (!this.canPay(u, st.weaponEnergy)) { miss(MISS_CHARGE, 'charge'); continue; }
      if (isBase) u.cooldown = R.turret.every; else this.draw(u, this.perWt(st.weaponEnergy));
      // The siege: late in a match a shot at a base does more than the weapon's damage, and more as the cap nears.
      const dmg = v.kind === 'base' ? Math.floor(st.weaponDamage * siegePct(R, t) / 100) : st.weaponDamage;
      this.note(u, A.hit, id, dmg);
      damage.set(v.id, (damage.get(v.id) ?? 0) + dmg);
      if (v.kind === 'base' && v.faction !== u.faction) {
        s.factions[u.faction].baseDamage += dmg;
        if (v.hp > 0) { let f = hitBy.get(v.id); if (!f) hitBy.set(v.id, (f = new Set())); f.add(u.faction); }
      } else if (v.kind === 'bot' && v.faction !== u.faction) { let f = hitBy.get(v.id); if (!f) hitBy.set(v.id, (f = new Set())); f.add(u.faction); }
      this.tally(u, (c) => { c.landed++; c.damage += dmg; });
      if (u.linked) (this.landedAt[u.faction] ??= new Map()).set(u.programDesign, t);
      if (v.faction !== u.faction && (v.kind === 'base' || v.linked)) {
        const by = (this.hurt[v.faction] ??= new Map());
        const h = by.get(u.id) ?? { faction: u.faction, hits: 0, damage: 0, perHit: 0, kills: 0, partsDesign: u.partsDesign };
        h.hits++; h.damage += dmg; h.perHit = dmg; by.set(u.id, h);
        if (v.kind === 'bot') { let l = shotAt.get(v.id); if (!l) shotAt.set(v.id, (l = [])); l.push({ id: u.id, faction: u.faction, damage: dmg }); }
      }
      rec.shots.push([u.id, v.id, dmg]);
      u.did |= 2;
    }
    for (const [id, dmg] of damage) {
      const v = this.byId.get(id)!;
      v.hp -= dmg;
      if (v.kind === 'base') s.factions[v.faction].events.push({ tick: t, type: 'base_hit', amount: dmg });
    }
    // Trees, one record each however many shots hit them. One brought to 0 is open ground from here on: nothing later
    // in the tick reads the ground, so it is open "at the end of the tick", for sight and memory below and for
    // moves from the next tick on.
    const felled: number[] = [];
    if (chopped.size) {
      rec.trees = [];
      for (const [c, dmg] of [...chopped].sort((a, b) => a[0] - b[0])) {
        const hp = Math.max(0, this.map.forest[c] - dmg);
        this.map.forest[c] = hp;
        rec.trees.push([c % this.map.width, Math.floor(c / this.map.width), hp]);
        if (!hp) felled.push(c);
      }
    }
    // Radio and touch, sent now, delivered next tick.
    const txs: Tx[] = this.injected;
    const open = R.radio === 'open';
    this.injected = [];
    for (const u of acting) {
      const x = act(u).tx;
      if (!x || !this.here(u)) continue;
      const range = u.kind === 'base' ? R.base.radioRange : this.statsOf(u).txRange;
      if (range <= 0) { this.note(u, A.sendCannot, x[0]); continue; }
      // Open radio: no power, a flat cost, the whole map. A base needs no power, so canPay and draw cost it nothing.
      const power = open ? 0 : Math.max(1, Math.min(x[2], range));
      const cost = open ? R.txFlat : txCost(power, R);
      if (!this.canPay(u, cost)) { this.note(u, A.sendCharge, x[0]); continue; }
      // On open radio a base pays in ore (rules.base.txOre; older replays have none): no ore, no word.
      const txOre = open && u.kind === 'base' ? (R.base.txOre ?? 0) : 0;
      if (txOre > 0) { if (u.ore < txOre) { this.note(u, A.sendCharge, x[0]); continue; } u.ore -= txOre; this.flow(u.faction).radio += txOre; }
      this.note(u, A.sent, x[0]);
      this.draw(u, this.perWt(cost));
      if (u.kind === 'base') (this.radioHealth[u.faction] ??= { heard: 0, garbled: 0, ownTx: 0, baseSent: 0 }).baseSent++;
      if (!this.drop?.('tx', u.id, x[0])) txs.push({ from: u.id, x: u.x, y: u.y, ch: x[0], word: x[1], power });
      rec.tx.push([u.id, x[0], x[1], power]);
    }
    for (const u of acting) {
      const p = act(u).touch;
      if (!p || !this.here(u)) continue;
      const v = this.byId.get(p[0]);
      if (!v || v === u || !this.adjacent(u, v)) { this.note(u, A.touchAway, p[0]); continue; }
      this.note(u, A.touched, p[0]);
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
        // A bot in tow that dies leaves its wreck where it stands, and its tug lets go.
        const tug = this.towedBy(u); if (tug) tug.towing = 0;
        s.wrecks.push({
          id: u.id, faction: u.faction, designId: u.programDesign, x: u.x, y: u.y, ore: u.ore, cargoCrystal: u.cargoCrystal,
          cost: u.cost, memory: this.instances.get(u.id)?.memory().slice() ?? new Uint8Array(MEM), carriedBy: 0,
          partsDesign: u.partsDesign, globals: this.instances.get(u.id)?.globals() ?? [], firmware: u.firmware,
        });
        rec.ev.push({ type: 'died', id: u.id, faction: u.faction, x: u.x, y: u.y });
        for (const by of hitBy.get(u.id) ?? []) if (by !== u.faction) s.factions[by].botValueDestroyed = (s.factions[by].botValueDestroyed ?? 0) + u.cost;
        if (u.linked && f.alive) {
          f.events.push({ tick: t, type: 'lost', id: u.id, x: u.x, y: u.y });
          const by = shotAt.get(u.id);
          if (by) {
            this.lostTo.set(u.id, by);
            for (const id of new Set(by.map((b) => b.id))) { const h = this.hurt[u.faction]?.get(id); if (h) h.kills++; }
          }
        }
      } else {
        f.alive = false; f.eliminatedAt = t; f.queue = [];
        f.fell = { tick: t, designId: u.programDesign, by: [...(hitBy.get(u.id) ?? [])].filter((x) => x !== u.faction).sort((a, b) => a - b) };
        rec.ev.push({ type: 'eliminated', faction: u.faction, id: u.id });
      }
      this.removeUnit(u);
    }
    // Flashing. A bot that has kept at it beside the same bot for long enough overwrites that bot's program with
    // the firmware it carries, and a bot of another faction changes sides with it. Parts, charge and cargo stay.
    const flashed: { target: Unit; by: Unit; byLinked: boolean; faction: number; designId: number }[] = [];
    for (const u of s.units) {
      if (u.kind !== 'bot') continue;
      const id = this.acts.get(u.id)?.flash;
      const v = id === undefined ? undefined : this.byId.get(id);
      if (!v || v === u || v.kind !== 'bot' || !this.adjacent(u, v) || !this.canPay(u, R.flashPower) || !this.flashable(v, u.faction)) { if (id !== undefined) this.note(u, A.flashFailed, id); u.flashTarget = 0; u.flashCount = 0; continue; }
      this.draw(u, this.perWt(R.flashPower));
      u.flashCount = u.flashTarget === v.id ? u.flashCount + 1 : 1;
      u.flashTarget = v.id;
      if (u.flashCount < R.flashTicks) { this.note(u, A.flashing, id, u.flashCount); continue; }
      this.note(u, A.flashDone, id);
      // Taken as they stand now, so that two bots finishing on each other in the same tick change places.
      flashed.push({ target: v, by: u, byLinked: u.linked, faction: u.faction, designId: u.firmware });
      u.flashTarget = 0; u.flashCount = 0;
    }
    for (const x of flashed) {
      const v = x.target, from = v.faction;
      if (from !== x.faction) {
        // To its old owner this is a loss: said if the bot was in contact, and not otherwise, with how it went (its
        // link carried the overwrite) and by whom when the flasher stood where the old owner could see it. The new
        // owner hears of it only through a bot of its own that was in contact, and sees the bot once it is linked.
        const was = s.factions[from], now = s.factions[x.faction];
        if (v.linked && was.alive) {
          const seen = this.cellSeenBy(from, x.by.x, x.by.y);
          was.events.push({ tick: t, type: 'lost', id: v.id, x: v.x, y: v.y, flashed: true, ...(seen ? { faction: x.faction } : {}) });
        }
        if (x.byLinked && now.alive) now.events.push({ tick: t, type: 'seized', id: v.id, x: v.x, y: v.y, fromFaction: from, by: x.by.id });
        v.faction = x.faction; v.believed = x.designId; v.linked = false; v.lastLinked = null;
        const known = this.maps.get(v.id)!, news: number[] = [];
        for (let i = 0; i < known.length; i++) if (known[i]) news.push(i);
        this.fresh.set(v.id, news); this.taken.delete(v.id);
      }
      // What was written is also what the bot will write in its turn.
      v.programDesign = v.firmware = x.designId; v.reflashUntil = t + 1 + R.reflashTicks; v.arming = 0; v.tag = undefined;
      v.flashTarget = 0; v.flashCount = 0;
      this.instances.set(v.id, this.start(this.designs[x.designId], v));
      rec.ev.push({ type: 'flashed', id: v.id, faction: x.faction, from, designId: x.designId, x: v.x, y: v.y });
    }
    // Who hears what next tick.
    if (txs.length) {
      for (const u of s.units) {
        const channels = u.kind === 'base' ? null : [u.tuned];
        // Open radio is heard only through an antenna; with range radio every bot heard what reached it.
        if (open && u.kind === 'bot' && this.statsOf(u).txRange <= 0) continue;
        const got = open ? receiveOpen(txs, u, channels) : receive(txs, u, channels, R.mixThresholdPct);
        if (!got.length) continue;
        this.radioIn.set(u.id, got);
        if (u.kind === 'base' || u.linked) {
          const rh = (this.radioHealth[u.faction] ??= { heard: 0, garbled: 0, ownTx: 0, baseSent: 0 });
          for (const g of got) {
            rh.heard++;
            const on = txs.filter((x) => x.ch === g.ch);
            if (on.length < 2) continue;
            rh.garbled++;
            if (on.some((x) => this.byId.get(x.from)?.faction === u.faction)) rh.ownTx++;
          }
        }
        for (const g of got) {
          rec.rx.push([u.id, g.ch, g.word, g.bearing, g.strength]);
          if (u.kind === 'base') s.factions[u.faction].heard.push({ tick: t + 1, ...g });
        }
      }
    }
    // Whoever has a felled tree's cell within sight looks again: at the open cell, and at whatever it hid.
    if (felled.length)
      for (const u of s.units) {
        const r = u.kind === 'base' ? R.base.sight : this.statsOf(u).sight;
        if (felled.some((c) => dist2(u.x, u.y, c % this.map.width, Math.floor(c / this.map.width)) <= r * r)) this.look(u);
      }
    // Links.
    for (let fi = 0; fi < s.factions.length; fi++) {
      const base = this.byId.get(s.factions[fi].baseId);
      // Open radio links every bot of the faction with an antenna, wherever it is; range radio needs a chain of hops.
      const linked = !base ? new Set<number>()
        : open ? new Set(s.units.filter((u) => u.faction === fi && u.kind === 'bot' && this.statsOf(u).txRange > 0).map((u) => u.id))
        : linkedIds(base, R.base.radioRange, s.units, (u) => (u.kind === 'base' ? R.base.radioRange : this.statsOf(u).txRange));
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
      const fm = this.factionMaps[u.faction], own = this.maps.get(u.id)!;
      for (const c of news) if (learn(fm, c, own[c])) this.factionMapVersion[u.faction]++;
      news.length = 0;
    }
    for (const u of docked) {
      const v = this.factionMapVersion[u.faction];
      if (this.taken.get(u.id) === v) continue;
      const fm = this.factionMaps[u.faction], own = this.maps.get(u.id)!;
      for (let c = 0; c < fm.length; c++) learn(own, c, fm[c]);
      this.taken.set(u.id, v);
    }

    for (const u of s.units)
      rec.units.push([u.id, u.kind === 'base' ? 1 : 0, u.faction, u.x, u.y, u.hp, u.kind === 'base' ? u.crystal : this.chargeOf(u), u.ore, u.cargoCrystal, u.facing, u.towing, u.linked ? 1 : 0, u.programDesign, u.partsDesign, u.firmware]);
    for (const w of s.wrecks) rec.wrecks.push([w.id, w.x, w.y, w.faction, w.carriedBy]);
    s.tick = t + 1;
    for (let fi = 0; fi < s.factions.length; fi++) this.remember(fi);
    if (noted?.length) rec.acts = noted;
    this.noted = null;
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
      if (v.kind !== KIND.ORE && v.kind !== KIND.CRYSTAL) continue;
      const key = this.cell(v.x, v.y);
      inView.add(key);
      mem.deposits.set(key, { x: v.x, y: v.y, kind: v.kind === KIND.ORE ? 'ore' : 'crystal', amount: v.hp, tick: s.tick });
    }
    // A remembered deposit whose cell is in plain view and empty has been mined out.
    for (const [key, d] of mem.deposits) if (!inView.has(key) && d.tick < s.tick && this.cellSeenBy(fi, d.x, d.y)) mem.deposits.delete(key);
    // Other factions' units: where each was last seen, kept until the side learns it is gone. A wreck (it keeps the
    // bot's id) or the unit in its own colours says so for a bot; a base's empty site in plain view, for a base.
    for (const v of seen) {
      if (v.kind === KIND.WRECK || ((v.kind === KIND.BOT || v.kind === KIND.BASE) && v.faction === fi)) { mem.enemies.delete(v.id); continue; }
      if (v.kind !== KIND.BOT && v.kind !== KIND.BASE) continue;
      mem.enemies.set(v.id, { id: v.id, faction: v.faction, kind: v.kind === KIND.BASE ? 'base' : 'bot', x: v.x, y: v.y, hp: v.hp, tick: s.tick });
    }
    for (const [id, e] of mem.enemies) if (e.kind === 'base' && e.tick < s.tick && this.cellSeenBy(fi, e.x, e.y)) mem.enemies.delete(id);
    // Wrecks: where each was last seen, until its cell is in plain view without it (towed away or delivered). The
    // report listed only those in sight, so one out of sight was forgotten (review of 2026-12-15).
    for (const v of seen) {
      if (v.kind !== KIND.WRECK) continue;
      const w = s.wrecks.find((x) => x.id === v.id);
      mem.wrecks.set(v.id, { id: v.id, faction: v.faction, x: v.x, y: v.y, ore: w ? this.wreckValue(w) : 0, crystal: w?.cargoCrystal ?? 0, tick: s.tick });
    }
    for (const [id, w] of mem.wrecks) if (w.tick < s.tick && this.cellSeenBy(fi, w.x, w.y)) mem.wrecks.delete(id);
  }

  finished(): boolean {
    const withBase = this.state.factions.filter((f) => f.baseId !== 0);
    return this.state.tick >= this.rules.tickCap || (withBase.length > 1 && withBase.filter((f) => f.alive).length <= 1);
  }

  /** Each faction's place, 0 best, ties sharing a place: a place is the number of factions strictly ahead.
   *  Survivors come first, by base hit points, then by the build cost of other factions' bots their shots destroyed, then
   *  by the damage their shots did to other factions' bases (Nick, 2026-12-14); nothing they own counts, and survivors
   *  equal on all three draw.
   *  The eliminated follow, by how long they lasted; those eliminated on the same tick draw. */
  placings(): number[] {
    const fs = this.state.factions;
    const hp = (i: number) => Math.max(0, this.byId.get(fs[i].baseId)?.hp ?? 0);
    /** Above zero when faction a did strictly better than faction b. */
    const better = (a: number, b: number): number => {
      const fa = fs[a], fb = fs[b];
      if (fa.alive !== fb.alive) return fa.alive ? 1 : -1;
      return fa.alive ? hp(a) - hp(b) || (fa.botValueDestroyed ?? 0) - (fb.botValueDestroyed ?? 0) || fa.baseDamage - fb.baseDamage : fa.eliminatedAt - fb.eliminatedAt;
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
      s.tick, this.rng.state, s.units.map(({ miss: _miss, outOfSteps: _out, ...u }) => u), s.deposits,
      s.wrecks.map((w) => ({ ...w, memory: sum(w.memory) })),
      s.factions.map((f) => ({ ...f, captures: f.captures.map((c) => ({ ...c, memory: sum(c.memory) })), heard: f.heard.length, events: f.events.length, logs: undefined, botValueDestroyed: undefined, fell: undefined })),
      [...this.instances].sort((a, b) => a[0] - b[0]).map(([id, inst]) => [id, sum(inst.memory()), inst.allGlobals(), inst.dead]),
      [...this.maps].sort((a, b) => a[0] - b[0]).map(([id, m]) => [id, sum(m), this.fresh.get(id)!.length]), this.factionMaps.map((m) => sum(m)),
      // what each unit will hear and be handed next tick, or when its program next runs
      [...this.radioIn].sort((a, b) => a[0] - b[0]),
      ...[this.touchIn, this.orders].map((x) => [...x].sort((a, b) => a[0] - b[0]).map(([id, ps]) => [id, ps.map((p) => [p.from, p.faction, sum(p.bytes)])])),
      ...(this.forested ? [sum(this.map.forest)] : []),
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
    bytes += (maps.length + this.factionMaps.length + 1) * this.map.width * this.map.height;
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
      memory: this.memory.map((m) => ({ own: [...m.own.values()].map((r) => ({ ...r })), deposits: [...m.deposits].map(([k, d]) => [k, { ...d }] as [number, Remembered]), eventsRead: m.eventsRead, enemies: [...m.enemies.values()].map((e) => ({ ...e })), wrecks: [...m.wrecks.values()].map((w) => ({ ...w })) })),
      forest: this.map.forest.slice(),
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
    for (const u of s.units) if (u.kind === 'bot' && !this.stats.has(u.partsDesign)) this.stats.set(u.partsDesign, designStats(this.designs[u.partsDesign].parts!, this.parts));
    this.occ = new Map(d.occ);
    this.radioIn = new Map(d.radioIn.map(([id, l]) => [id, l.map((r) => ({ ...r }))]));
    this.touchIn = new Map(d.touchIn.map(([id, l]) => [id, [...l]])); this.orders = new Map(d.orders.map(([id, l]) => [id, [...l]]));
    this.injected = d.injected.map((t) => ({ ...t })); this.pendingEv = d.pendingEv.map((e) => ({ ...e }));
    this.maps = new Map(d.maps.map(([id, m]) => [id, m.slice()]));
    this.fresh = new Map(d.fresh.map(([id, l]) => [id, [...l]]));
    this.factionMaps = d.factionMaps.map((m) => m.slice()); this.factionMapVersion = [...d.factionMapVersion];
    this.taken = new Map(d.taken); this.sighted = d.sighted.map((x) => new Set(x));
    this.map.forest.set(d.forest);
    this.memory = d.memory.map((m) => ({ own: new Map(m.own.map((r) => [r.id, { ...r }])), deposits: new Map(m.deposits.map(([k, x]) => [k, { ...x }])), eventsRead: m.eventsRead, enemies: new Map((m.enemies ?? []).map((e) => [e.id, { ...e }])), wrecks: new Map((m.wrecks ?? []).map((w) => [w.id, { ...w }])) }));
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

  private flow(fi: number): OreFlow { return (this.oreFlow[fi] ??= { unloaded: 0, salvaged: 0, refunded: 0, builds: 0, radio: 0, loaded: 0 }); }

  private runFactories(rec: TickRecord): void {
    const s = this.state, R = this.rules;
    // The enemy bots as they stood before this tick's builds, so that a factory never dodges a bot another base built
    // this same tick: every base places its bot by the same picture, whatever the faction order.
    const bots = R.spawn === 'safe' ? s.units.filter((u) => u.kind === 'bot') : [];
    s.factions.forEach((f, fi) => {
      const base = this.byId.get(f.baseId);
      const item = f.queue[0];
      if (!f.alive || !base) return;
      const ft = (this.factory[fi] ??= { building: 0, empty: 0, ore: 0, crystal: 0, blocked: 0 });
      if (!item) { ft.empty++; return; }
      if (!item.started) {
        if (base.ore < item.cost) { ft.ore++; return; }
        if (base.crystal < item.crystal) { ft.crystal++; return; }
        base.ore -= item.cost; base.crystal -= item.crystal; item.started = true; this.flow(fi).builds += item.cost;
      }
      const done = item.progress >= item.cost;
      item.progress += R.buildRate;
      if (item.progress < item.cost) { ft.building++; return; }
      const spot = this.spawnSpot(base, bots);
      if (!spot) { if (done) ft.blocked++; else ft.building++; return; }
      ft.building++;
      const u = this.spawn(fi, item.designId, spot[0], spot[1], undefined, item.firmware);
      if (item.message) this.handTouch(u.id, base.id, item.message);
      f.queue.shift();
      f.events.push({ tick: s.tick, type: 'built', id: u.id, designId: item.designId });
      rec.ev.push({ type: 'built', id: u.id, faction: fi, designId: item.designId });
    });
  }

  /**
   * Moves happen all at once. Every bot that asked to move and can (no cooldown, charge for a step) aims at the
   * next cell its way. It gets there if that cell is open land with no deposit, and is empty or being left by a
   * bot that itself gets where it is going: so a queue moves up as one, and a ring of four bots turns round.
   * Two bots of one faction meeting head-on pass each other; bots of different factions block each other.
   * When two or more aim at the same cell, the match's random source picks which of them may have it, so that no
   * compass side and no unit id is favoured. Only moves that happen cost energy and start a cooldown.
   */
  private resolveMoves(movers: Unit[]): void {
    const R = this.rules;
    const target = new Map<number, number>(); // bot id -> cell it aims at
    /** Why a bot that asked to move did not, while recordActions is on: [code, the unit in the way]. */
    const why = this.noted ? new Map<number, [number, number]>() : null;
    const stop = (u: Unit, code: number, by = 0) => { target.delete(u.id); if (why && !why.has(u.id)) why.set(u.id, [code, by]); };
    for (const u of movers) {
      // No drive, or in tow: it does not move itself. Towing a bot costs more a step.
      const d = this.acts.get(u.id)!.move!;
      if (u.kind !== 'bot' || !this.statsOf(u).moveEvery || this.towedBy(u)) { stop(u, A.moveCannot); continue; }
      if (u.cooldown > 0) { stop(u, A.moveWait); continue; }
      if (!this.canPay(u, this.stepEnergy(u, d))) { stop(u, A.moveCharge); continue; }
      const [dx, dy] = DIRS8[d];
      const nx = u.x + dx, ny = u.y + dy;
      if (!this.land(nx, ny) || this.hasDeposit(nx, ny)) { stop(u, A.moveTerrain); continue; }
      // A diagonal step does not cut past a corner of mountain, forest or water.
      if (d >= 4 && (!this.land(u.x + dx, u.y) || !this.land(u.x, u.y + dy))) { stop(u, A.moveTerrain); continue; }
      target.set(u.id, this.cell(nx, ny));
    }
    // Contests. Decided in order of the lowest id among the bots in each one, and that order is the same whichever
    // way the map is turned; within a contest, every bot is as likely as the others to win.
    const byCell = new Map<number, Unit[]>();
    for (const u of movers) { const c = target.get(u.id); if (c !== undefined) { const l = byCell.get(c); if (l) l.push(u); else byCell.set(c, [u]); } }
    for (const l of [...byCell.values()].filter((l) => l.length > 1).sort((a, b) => a[0].id - b[0].id)) {
      const keep = l[this.rng.below(l.length)];
      for (const u of l) if (u !== keep) stop(u, A.moveUnit, keep.id);
    }
    // Head-on meetings between factions, and moves into a cell that a unit staying put holds.
    const into = (u: Unit): Unit | undefined => { const id = this.occ.get(target.get(u.id)!); return id === undefined ? undefined : this.byId.get(id); };
    for (const u of movers) {
      if (!target.has(u.id)) continue;
      const v = into(u);
      if (v && target.get(v.id) === this.cell(u.x, u.y) && v.faction !== u.faction) { stop(u, A.moveUnit, v.id); stop(v, A.moveUnit, u.id); }
    }
    // Two bots of different factions stepping diagonally across each other (an X in one square of four cells) block
    // each other, as they would head-on.
    if (R.diagonal) {
      for (const u of movers) {
        const c = target.get(u.id);
        if (c === undefined) continue;
        const tx = c % this.map.width, ty = (c - tx) / this.map.width;
        if (tx === u.x || ty === u.y) continue;
        const a = this.occ.get(this.cell(tx, u.y)), b = this.occ.get(this.cell(u.x, ty));
        for (const id of [a, b]) {
          const v = id === undefined ? undefined : this.byId.get(id);
          if (!v || v.faction === u.faction || !target.has(v.id)) continue;
          const vc = target.get(v.id)!, vx = vc % this.map.width, vy = (vc - vx) / this.map.width;
          if (vx + v.x === tx + u.x && vy + v.y === ty + u.y && vx !== v.x && vy !== v.y) { stop(u, A.moveUnit, v.id); stop(v, A.moveUnit, u.id); break; }
        }
      }
    }
    // A bot whose way is held by a bot that is not moving is not moving either, and so on back down the queue.
    for (let changed = true; changed;) {
      changed = false;
      for (const u of movers) {
        if (!target.has(u.id)) continue;
        const v = into(u);
        if (v && !target.has(v.id)) { stop(u, A.moveUnit, v.id); changed = true; }
      }
    }
    // What is left moves: queues ending at an empty cell, friendly pairs passing, and rings.
    const going = movers.filter((u) => target.has(u.id));
    if (why) for (const u of movers) { const w = why.get(u.id); this.note(u, w ? w[0] : A.moved, this.acts.get(u.id)!.move!, w ? w[1] : 0); }
    const left = new Map(going.map((u) => [u.id, this.cell(u.x, u.y)]));
    for (const u of going) this.occ.delete(this.cell(u.x, u.y));
    for (const u of going) {
      const c = target.get(u.id)!;
      u.x = c % this.map.width; u.y = (c - u.x) / this.map.width;
      this.occ.set(c, u.id);
      const d = this.acts.get(u.id)!.move!;
      u.facing = d;
      u.did |= 1;
      this.draw(u, this.perWt(this.stepEnergy(u, d)));
      const wait = this.statsOf(u).moveEvery * (u.towing ? R.towSlowdown : 1);
      if (d < 4) u.cooldown = wait;
      else {
        // A diagonal takes diagonalPct% as long; the part of a tick left over is carried to the next diagonal (lag, in
        // hundredths of a tick), so that one drive-3 bot steps 1, 2, 1, 2 ticks apart.
        const t = wait * R.diagonalPct + (u.lag ?? 0);
        u.cooldown = Math.floor(t / 100);
        u.lag = t % 100;
      }
      if (u.towing) { const w = this.wreck(u.towing); if (w) { w.x = u.x; w.y = u.y; } }
    }
    // A bot in tow follows its tug into the cell the tug left; if another bot took that cell, the tow breaks.
    const trailers: Unit[] = [];
    for (const u of going) {
      const v = u.towing ? this.byId.get(u.towing) : undefined;
      if (!v || v.kind !== 'bot') continue;
      const c = left.get(u.id)!;
      // Flashed by another faction since it was hitched, or its cell taken: the tow breaks.
      if (v.faction !== u.faction || this.occ.has(c)) { u.towing = 0; continue; }
      this.occ.delete(this.cell(v.x, v.y));
      v.x = c % this.map.width; v.y = (c - v.x) / this.map.width;
      this.occ.set(c, v.id);
      trailers.push(v);
    }
    for (const u of going) this.look(u);
    for (const v of trailers) this.look(v);
  }

  /** The ore a wreck gives the base it is delivered to: scrapPct% of its build cost, plus the ore in its cargo. */
  wreckValue(w: Pick<Wreck, 'cost' | 'ore'>): number { return Math.floor((w.cost * this.rules.scrapPct) / 100) + w.ore; }

  private deliver(w: Wreck, base: Unit, rec: TickRecord): void {
    const s = this.state;
    const f = s.factions[base.faction];
    const ore = this.wreckValue(w);
    base.ore += ore; this.flow(base.faction).salvaged += ore;
    base.crystal += w.cargoCrystal;
    f.captures.push({ id: w.id, fromFaction: w.faction, designId: w.designId, partsDesign: w.partsDesign, firmware: w.firmware, memory: w.memory, globals: w.globals, tick: s.tick });
    // Only the receiving side hears about this. The wreck's original owner is told nothing.
    f.events.push({ tick: s.tick, type: 'captured', id: w.id, designId: w.designId, fromFaction: w.faction, ore, crystal: w.cargoCrystal });
    rec.ev.push({ type: 'delivered', id: w.id, faction: base.faction });
    s.wrecks.splice(s.wrecks.indexOf(w), 1);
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
  towedBy(v: Unit): Unit | undefined {
    if (v.kind !== 'bot') return undefined;
    for (const t of this.state.units) if (t.towing === v.id && t !== v) return t;
    return undefined;
  }
  /** Watt-ticks a step costs this bot: more when it has a bot in tow. */
  private stepEnergy(u: Unit, d = 0): number {
    const v = u.towing ? this.byId.get(u.towing) : undefined;
    const e = this.rules.moveEnergy + (v && v.kind === 'bot' ? this.rules.towBotEnergy : 0);
    return d >= 4 ? Math.ceil(e * this.rules.diagonalPct / 100) : e;
  }
  /** Still on the map: not taken in or destroyed earlier in this tick. */
  /** A row of this tick's action record, while it is kept (recordActions). */
  private note(u: Unit, code: number, arg = 0, detail = 0): void { this.noted?.push([u.id, code, arg, detail]); }
  private here(u: Unit): boolean { return this.byId.get(u.id) === u; }
  private wreck(id: number): Wreck | undefined { return this.state.wrecks.find((w) => w.id === id); }
  private cell(x: number, y: number): number { return y * this.map.width + x; }
  private inside(x: number, y: number): boolean { return x >= 0 && y >= 0 && x < this.map.width && y < this.map.height; }
  /** Sight and shots pass: anything but mountain and standing forest. */
  private notWall = (x: number, y: number): boolean => this.inside(x, y) && !this.map.walls[this.cell(x, y)] && !this.map.forest[this.cell(x, y)];
  /** A bot could stand here: neither mountain, standing tree nor water. */
  private land = (x: number, y: number): boolean => this.notWall(x, y) && !this.map.water[this.cell(x, y)];
  /** Add the cells a unit can see from where it stands to what it knows: every cell within its sight that no
   *  mountain or tree hides. A mountain's own face is seen, and so is a tree. A base's knowledge is its faction's.
   *  A cell remembered as forest is looked at again, since the tree may have been felled. */
  private look(u: Unit): void {
    const r = u.kind === 'base' ? this.rules.base.sight : this.statsOf(u).sight;
    const own = u.kind === 'base' ? this.factionMaps[u.faction] : this.maps.get(u.id)!;
    const news = u.kind === 'base' ? null : this.fresh.get(u.id)!;
    for (let y = Math.max(0, u.y - r); y <= Math.min(this.map.height - 1, u.y + r); y++)
      for (let x = Math.max(0, u.x - r); x <= Math.min(this.map.width - 1, u.x + r); x++) {
        const c = this.cell(x, y);
        if (own[c] === KNOWN || dist2(u.x, u.y, x, y) > r * r || !lineOfSight(this.notWall, u.x, u.y, x, y)) continue;
        if (!learn(own, c, this.map.forest[c] ? FOREST : KNOWN)) continue;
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
   *  corners, each group starting with the side that faces the middle of the map, or with rules.spawn
   *  'safe' the side facing away from it. No compass direction is preferred, so a map turned a
   *  quarter turn plays the same game. */
  private spawnCells(base: Unit): number[][] {
    const away = this.rules.spawn === 'safe' ? -1 : 1;
    const cx = away * (this.map.width - 1 - 2 * base.x), cy = away * (this.map.height - 1 - 2 * base.y);
    const rank = ([dx, dy]: readonly [number, number]) => [Math.abs(dx) + Math.abs(dy), -(dx * cx + dy * cy), -(dx * cy - dy * cx)];
    return [...SPAWN_CELLS].sort((a, b) => { const p = rank(a), q = rank(b); return p[0] - q[0] || p[1] - q[1] || p[2] - q[2]; })
      .map(([dx, dy]) => [base.x + dx, base.y + dy]);
  }

  /** The free cell beside a base where a new bot appears: with rules.spawn 'safe', the one farthest from the nearest enemy
   *  bot the base sees among `bots` (ties in spawnCells order, the side away from the middle first); otherwise, or when it
   *  sees none, the first of spawnCells. */
  private spawnSpot(base: Unit, bots: readonly Unit[]): number[] | undefined {
    const cells = this.spawnCells(base).filter(([x, y]) => this.free(x, y));
    if (this.rules.spawn !== 'safe' || cells.length < 2) return cells[0];
    const r = this.rules.base.sight;
    const foes = bots.filter((v) => v.faction !== base.faction && dist2(base.x, base.y, v.x, v.y) <= r * r
      && lineOfSight(this.notWall, base.x, base.y, v.x, v.y));
    if (!foes.length) return cells[0];
    let best = cells[0], bd = -1;
    for (const c of cells) {
      const d = Math.min(...foes.map((v) => dist2(c[0], c[1], v.x, v.y)));
      if (d > bd) { best = c; bd = d; }
    }
    return best;
  }

  /** Cells pathDir() never plans through: deposits and bases. Worked out again only when the tick or the number of
   *  deposits or units has changed (nothing moves a deposit or a base). */
  private blockedCells(): Uint8Array {
    const at = `${this.state.tick}/${this.state.deposits.length}/${this.state.units.length}`;
    if (this.blocked && this.blockedAt === at) return this.blocked;
    const b = (this.blocked ??= new Uint8Array(this.map.width * this.map.height));
    b.fill(0);
    for (const d of this.state.deposits) b[this.cell(d.x, d.y)] = 1;
    for (const u of this.state.units) if (u.kind === 'base') b[this.cell(u.x, u.y)] = 1;
    this.blockedAt = at;
    return b;
  }
  private blocked?: Uint8Array;
  private blockedAt = '';
  private free(x: number, y: number): boolean { return this.land(x, y) && !this.occ.has(this.cell(x, y)) && !this.hasDeposit(x, y); }
  private adjacent(a: { x: number; y: number }, b: { x: number; y: number }): boolean { return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= 1; }
  // ---------- energy ----------
  // A bot's battery is kept in program steps' worth (one watt-tick is R.stepsPerWt of them), so that thinking is
  // counted exactly. A base needs no power: it thinks, transmits and builds for nothing.

  /** Watt-ticks, in the units `energy` is kept in. */
  private perWt(wt: number): number { return wt * this.rules.stepsPerWt; }
  /** Charge in the battery, in watt-ticks. */
  /** Set a bot's charge, in watt-ticks, to at most what its battery holds. */
  setCharge(u: Unit, wt: number): void { u.energy = this.perWt(Math.max(0, Math.min(wt, this.statsOf(u).battery))); }
  /** How full a bot's battery is, as a whole percentage of what it holds, rounded up so that "at most flashMaxCharge" matches flashable(). */
  chargePct(u: Unit): number { return Math.ceil(this.chargeOf(u) * 100 / this.statsOf(u).battery); }
  /** Whether a bot can be flashed by a bot of faction `by`: its own side's always (rules.flashOwnAnyCharge), another's
   * only when its battery is low enough (rules.flashMaxCharge percent of what it holds). */
  flashable(v: Unit, by: number): boolean { return this.rules.flashMaxCharge >= 100 || (v.faction === by && this.rules.flashOwnAnyCharge) || this.chargeOf(v) * 100 <= this.statsOf(v).battery * this.rules.flashMaxCharge; }
  chargeOf(u: Unit): number { return Math.floor(Math.max(0, u.energy) / this.rules.stepsPerWt); }
  /** Does its battery hold this many watt-ticks? */
  private canPay(u: Unit, wt: number): boolean { return u.kind === 'base' || this.perWt(wt) <= u.energy; }
  /** Take energy, in steps' worth. A program that ran past what the battery held leaves it empty. */
  private draw(u: Unit, cost: number): void { if (u.kind === 'bot') u.energy = Math.max(0, u.energy - cost); }

  private cargoFree(u: Unit): number { return u.kind === 'bot' ? this.statsOf(u).cargo - u.ore - u.cargoCrystal : 0; }

  /** The host functions one unit's program can call. Reads see the live state; actions are queued. */
  private hostFor(u: Unit, inst: BotInstance): HostCalls {
    const R = this.rules, s = this.state;
    // What the program's last scan saw; it can still read it in later ticks, until it scans again.
    const box: { seen: Seen[] } = { seen: [] };
    this.scans.set(inst, box);
    // A base's lists of its faction's bots and known deposits, as last asked for.
    let fleet: OwnRow[] = [], known: Seen[] = [], foes: (Seen & { tick: number })[] = [];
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
    const queryMatch = (x: Seen, kinds: number, who: number, maxD2: number): boolean =>
      (!kinds || ((kinds >> x.kind) & 1) === 1) && (who === 0 || (who === 1 ? x.faction === u.faction : who === 2 && x.faction >= 0 && x.faction !== u.faction)) && (maxD2 <= 0 || x.d2 <= maxD2);
    const isBot = u.kind === 'bot';
    // A direction: 0-3 N E S W, and with diagonal moves 4-7 NE SE SW NW.
    const ways = R.diagonal ? 8 : 4;
    const dir = (d: number) => Number.isInteger(d) && d >= 0 && d < ways;
    const slotOk = (slot: number): boolean => s.factions[u.faction].blueprints[slot] !== undefined;
    const fwOk = (slot: number): boolean => slot < 0 || slotOk(slot);
    const dockedBot = (id: number): boolean => { const v = this.byId.get(id); return !!v && v.kind === 'bot' && v.faction === u.faction && this.adjacent(u, v); };
    /** What this unit's map says of a cell: 0 unknown, KNOWN or FOREST. */
    const knows = (c: number): number => (isBot ? this.maps.get(u.id)! : this.factionMaps[u.faction])[c];
    /** Fire and fireAt share one shot a tick. */
    const shoot = <K extends 'fire' | 'fireAt'>(k: K, v: Acts[K]): number => (a().fire === undefined && a().fireAt === undefined
      && (isBot ? this.statsOf(u).weaponRange > 0 : k === 'fire' && R.turret.range > 0 && u.cooldown === 0) ? once(k, v) : 0);
    return {
      selfId: () => u.id, faction: () => u.faction, isBase: () => (isBot ? 0 : 1),
      posX: () => u.x, posY: () => u.y, hp: () => u.hp, charge: () => this.chargeOf(u), crystal: () => u.crystal,
      cargoOre: () => u.ore, cargoCrystal: () => u.cargoCrystal, cargoFree: () => this.cargoFree(u),
      now: () => s.tick, siegeAt: () => siegeStart(R), siegePct: () => siegePct(R, s.tick), weaponRange: () => (isBot ? this.statsOf(u).weaponRange : R.turret.range), stepsLeft: () => inst.stepsLeft(), towing: () => u.towing,
      random: () => this.rng.next() >>> 1,
      mapW: () => this.map.width, mapH: () => this.map.height,
      terrain: (x, y) => {
        if (!this.inside(x, y)) return 2;
        const c = this.cell(x, y), k = knows(c);
        return !k ? 4 : k === FOREST ? 5 : this.map.walls[c] ? 1 : this.map.water[c] ? 3 : 0;
      },
      baseX: () => this.byId.get(s.factions[u.faction].baseId)?.x ?? -1,
      baseY: () => this.byId.get(s.factions[u.faction].baseId)?.y ?? -1,
      pathDir: (x, y) => {
        inst.charge(R.pathDirCost);
        const blocked = this.blockedCells();
        // Ground it has not seen is taken to be open, so it finds out by going there. A tree is in the way as long as
        // it is remembered standing; a cell known as anything else is as the map has it (it cannot be a tree now).
        const open = (px: number, py: number) => { const k = knows(this.cell(px, py)); return !k || (k === KNOWN && this.land(px, py) && !blocked[this.cell(px, py)]); };
        const W = this.map.width, H = this.map.height, tx = x | 0, ty = y | 0;
        // With diagonal moves: a corner it cuts past must be land as far as it knows (unknown ground counts as open).
        const corner = (px: number, py: number) => { if (!this.inside(px, py)) return false; const k = knows(this.cell(px, py)); return !k || (k === KNOWN && this.land(px, py)); };
        const diag = R.diagonal ? { corner } : undefined;
        const plain = pathStep(open, W, H, u.x, u.y, tx, ty, diag);
        // A unit in one of the cells beside it (four, or eight with diagonal moves) is in the way, and the bot goes round
        // it if that costs no more than R.pathDetour extra steps; otherwise it keeps to the plain way and waits for the
        // cell to clear (or, if it is a friend coming the other way, passes it). Only those cells: it plans around what
        // touches it, not traffic.
        const near = new Set<number>();
        for (const [dx, dy] of R.diagonal ? DIRS8 : DIRS) { const nx = u.x + dx, ny = u.y + dy; if (this.inside(nx, ny) && this.occ.has(this.cell(nx, ny))) near.add(this.cell(nx, ny)); }
        if (plain.dir < 0) return u.x === tx && u.y === ty ? -1 : -2;
        if (!near.size) return plain.dir;
        const round = pathStep((px, py) => open(px, py) && !near.has(this.cell(px, py)), W, H, u.x, u.y, tx, ty, diag);
        return round.dir >= 0 && round.dist <= plain.dist + R.pathDetour * (diag ? 2 : 1) ? round.dir : plain.dir;
      },
      scan: () => { box.seen = visibleFrom(s, this.notWall, u.x, u.y, isBot ? this.statsOf(u).sight : R.base.sight, u.id, this.map); return box.seen.length; },
      seenKind: (i) => box.seen[i]?.kind ?? 0, seenId: (i) => box.seen[i]?.id ?? 0, seenFaction: (i) => box.seen[i]?.faction ?? -1,
      seenX: (i) => box.seen[i]?.x ?? -1, seenY: (i) => box.seen[i]?.y ?? -1, seenHp: (i) => box.seen[i]?.hp ?? 0,
      // Queries: one call for what a bot would otherwise loop over its scan for, at rules.queryCost steps each.
      // kinds: a mask of 1 << kind (BOT, BASE, WRECK, ORE, CRYSTAL); 0 means any. who: 0 any, 1 own faction, 2 other
      // factions (deposits have none and match only 0). maxD2: squared distance limit, 0 or less for none.
      seenNearest: (kinds, who, maxD2) => { inst.charge(R.queryCost ?? 15); return box.seen.findIndex((x) => queryMatch(x, kinds, who, maxD2)); },
      seenBest: (kinds, who, maxD2, key) => {
        inst.charge(R.queryCost ?? 15);
        let best = -1, bv = Infinity;
        box.seen.forEach((x, i) => {
          if (!queryMatch(x, kinds, who, maxD2)) return;
          let v: number;
          if (key === 1) { const b = x.kind === KIND.BOT ? this.byId.get(x.id) : undefined; if (!b || b.kind !== 'bot') return; v = this.chargePct(b); } else v = x.hp;
          if (v < bv) { bv = v; best = i; }
        });
        return best;
      },
      // Tags: a number a program sets on its own unit; only units of the same faction can read it (0 for anyone else's).
      setTag: (v) => { u.tag = v | 0 || undefined; return 1; },
      myTag: () => u.tag ?? 0,
      seenTag: (i) => { const x = box.seen[i]; const v = x && x.faction === u.faction ? this.byId.get(x.id) : undefined; return v?.tag ?? 0; },
      seenTagged: (mask, lo, hi, maxD2) => {
        inst.charge(R.queryCost ?? 15);
        return box.seen.findIndex((x) => {
          if ((x.kind !== KIND.BOT && x.kind !== KIND.BASE) || x.faction !== u.faction || (maxD2 > 0 && x.d2 > maxD2)) return false;
          const t = (this.byId.get(x.id)?.tag ?? 0) & mask;
          return t >= lo && t <= hi;
        });
      },
      seenIndex: (id) => { inst.charge(R.queryCost ?? 15); return id ? box.seen.findIndex((x) => x.id === id) : -1; },
      touchRead: (i, ptr, max) => {
        inst.charge(R.queryCost ?? 15);
        const p = touch(i);
        if (!p || max <= 0) return 0;
        const bytes = p.bytes.subarray(0, Math.min(max, p.bytes.length));
        return inst.writeBytes(ptr, bytes) ? bytes.length : 0;
      },
      terrainRect: (x0, y0, w, h, ptr) => {
        inst.charge(R.queryCost ?? 15);
        if (w <= 0 || h <= 0 || w * h > 4096) return 0;
        const out = new Uint8Array(w * h);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          const cx = x0 + x, cy = y0 + y;
          let v = 2;
          if (this.inside(cx, cy)) { const c = this.cell(cx, cy), k = knows(c); v = !k ? 4 : k === FOREST ? 5 : this.map.walls[c] ? 1 : this.map.water[c] ? 3 : 0; }
          out[y * w + x] = v;
        }
        return inst.writeBytes(ptr, out) ? out.length : 0;
      },
      baseId: () => { inst.charge(R.queryCost ?? 15); return this.byId.get(s.factions[u.faction].baseId) ? s.factions[u.faction].baseId : -1; },
      // How full a seen bot's battery is now, as a percentage: what decides whether it can be flashed. -1 for anything
      // that is not a bot.
      seenCharge: (i) => { const x = box.seen[i], v = x && x.kind === KIND.BOT ? this.byId.get(x.id) : undefined; return v && v.kind === 'bot' ? this.chargePct(v) : -1; },
      listen: (ch) => { if (Number.isInteger(ch) && ch >= 0 && ch < R.channels) u.tuned = ch; },
      radioCount: () => this.radioIn.get(u.id)?.length ?? 0,
      radioChannel: (i) => radio(i)?.ch ?? -1, radioWord: (i) => radio(i)?.word ?? 0,
      radioBearing: (i) => radio(i)?.bearing ?? -1, radioStrength: (i) => radio(i)?.strength ?? 0,
      transmit: (ch, word, power) => (Number.isInteger(ch) && ch >= 0 && ch < R.channels && (R.radio === 'open' || power >= 1) ? once('tx', [ch, word | 0, (power ?? 0) | 0]) : 0),
      touchCount: () => this.touchIn.get(u.id)?.length ?? 0,
      touchFrom: (i) => touch(i)?.from ?? 0, touchFaction: (i) => touch(i)?.faction ?? -1,
      touchLen: (i) => touch(i)?.bytes.length ?? 0, touchByte: (i, j) => touch(i)?.bytes[j] ?? 0,
      touchSend: (target, ptr, len) => (len < 0 || len > R.touchBytes ? 0 : once('touch', [target, inst.readBytes(ptr, len)])),
      moved: () => u.did & 1, fired: () => (u.did >> 1) & 1, fireMiss: () => u.miss ?? 0,
      move: (d) => (isBot && dir(d) ? once('move', d) : 0),
      fire: (id) => shoot('fire', id),
      fireAt: (x, y) => shoot('fireAt', [x | 0, y | 0]),
      mine: (d) => (isBot && dir(d) ? once('mine', d) : 0),
      transfer: (id, kind, amount) => (kind === ORE || kind === CRYSTAL ? once('transfer', [id, kind, amount]) : 0),
      tow: (id) => (isBot && this.statsOf(u).hitch ? once('tow', id) : 0),
      release: () => (isBot && u.towing ? once('release', true) : 0),
      detonate: () => (isBot && R.blast && !u.arming ? once('detonate', true) : 0),
      arming: () => u.arming ?? 0,
      armedNear: () => {
        // One call a tick instead of a check per seen bot: the nearest armed bot within 2 cells that this bot can see.
        if (!R.blast) return -1;
        let best = -1, bd = 99;
        for (const v of this.state.units) {
          if (v === u || v.kind !== 'bot' || !v.arming) continue;
          const c = Math.max(Math.abs(v.x - u.x), Math.abs(v.y - u.y));
          if (c <= 2 && c < bd && lineOfSight(this.notWall, u.x, u.y, v.x, v.y)) { bd = c; best = v.id; }
        }
        return best;
      },
      flash: (id) => {
        const v = this.byId.get(id);
        if (!R.flashing || !isBot || !v || v === u || v.kind !== 'bot' || !this.adjacent(u, v) || !this.canPay(u, R.flashPower)) return -1;
        if (!this.flashable(v, u.faction)) return -2;
        if (!once('flash', id)) return -1;
        return R.flashTicks - 1 - (u.flashTarget === id ? u.flashCount : 0);
      },
      // A base's own orders, from its blueprints.
      blueprints: () => (isBot ? 0 : s.factions[u.faction].blueprints.length),
      blueprintCrystal: (slot) => { const id = isBot ? undefined : s.factions[u.faction].blueprints[slot]; return id === undefined ? -1 : designCrystal(this.designs[id].parts!, this.parts); },
      blueprintCost: (slot) => { const id = isBot ? undefined : s.factions[u.faction].blueprints[slot]; return id === undefined ? -1 : designCost(this.designs[id].parts!, this.parts); },
      queueLen: () => (isBot ? 0 : s.factions[u.faction].queue.length),
      wake: (code) => (isBot ? 0 : once('wake', code | 0)),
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
      fleetHp: (i) => live(i)?.hp ?? -1, fleetCharge: (i) => { const b = live(i); return b ? this.chargeOf(b) : -1; },
      fleetOre: (i) => live(i)?.ore ?? -1, fleetCargoCrystal: (i) => live(i)?.cargoCrystal ?? -1,
      fleetOutOfSteps: (i) => { const b = live(i); return b ? b.outOfSteps ?? 0 : -1; },
      deposits: () => {
        known = isBot ? [] : [...mem().deposits.values()].map((d) => ({ kind: d.kind === 'ore' ? KIND.ORE : KIND.CRYSTAL, id: d.tick, faction: -1, x: d.x, y: d.y, hp: d.amount, d2: dist2(u.x, u.y, d.x, d.y) }));
        // Nearest first, like scan; when it was seen plays no part in the order.
        const order = nearestFirst(u.x, u.y, this.map);
        known.sort((p, q) => order({ ...p, id: 0 }, { ...q, id: 0 }));
        return known.length;
      },
      depositKind: (i) => known[i]?.kind ?? 0, depositX: (i) => known[i]?.x ?? -1, depositY: (i) => known[i]?.y ?? -1,
      depositAmount: (i) => known[i]?.hp ?? -1, depositTick: (i) => known[i]?.id ?? -1,
      enemies: () => {
        foes = isBot ? [] : [...mem().enemies.values()].map((e) => ({ kind: e.kind === 'base' ? KIND.BASE : KIND.BOT, id: e.id, faction: e.faction, x: e.x, y: e.y, hp: e.hp, tick: e.tick, d2: dist2(u.x, u.y, e.x, e.y) }));
        // Bases first, then nearest first, like deposits(): the ids play no part, so mirror-image sides see mirror-image lists.
        const order = nearestFirst(u.x, u.y, this.map);
        foes.sort((p, q) => (q.kind - p.kind) || order({ ...p, id: 0 }, { ...q, id: 0 }) || p.id - q.id);
        return foes.length;
      },
      enemyId: (i) => foes[i]?.id ?? 0, enemyFaction: (i) => foes[i]?.faction ?? -1, enemyKind: (i) => foes[i]?.kind ?? 0,
      enemyX: (i) => foes[i]?.x ?? -1, enemyY: (i) => foes[i]?.y ?? -1, enemyHp: (i) => foes[i]?.hp ?? -1, enemyTick: (i) => foes[i]?.tick ?? -1,
      log: (ptr) => say(inst.readString(ptr).slice(0, 200)),
      logi: (tag, value) => say(`${tag}: ${value}`),
    };
  }
}

/** What a unit's or a faction's map holds of a cell: see `Match.maps`. */
const KNOWN = 1, FOREST = 2;
/** Put what is now known of cell `c` into a map: `v` is KNOWN, FOREST or 0 (nothing). Trees fall and never grow, so
 *  KNOWN is always the later news: it replaces FOREST, and nothing replaces it. That way news brought home late (a
 *  bot that saw a tree standing, back after another saw it fall) cannot undo what is known. True if the map changed. */
function learn(map: Uint8Array, c: number, v: number): boolean {
  if (!v || map[c] === KNOWN || map[c] === v) return false;
  map[c] = v;
  return true;
}

function sum(bytes: Uint8Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

export { KIND };
