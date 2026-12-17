import type { Parts } from '../config';

/** How a map looks: its ground, rock, water and scenery. Looks only; no rule depends on it. */
export const BIOMES = ['meadow', 'mesa', 'frost'] as const;
export type Biome = typeof BIOMES[number];

export interface MapFile {
  name: string; width: number; height: number;
  /** How the map is drawn; drawn as meadow when left out. */
  biome?: Biome;
  rows: string[]; // '.' open, '#' mountain (stops movement and sight), '~' water (stops movement only), '^' forest (a mountain that can be shot down)
  /** Ore and crystal deposits: both are finite and are gone when mined out. */
  deposits: { x: number; y: number; kind: 'ore' | 'crystal'; amount: number }[];
  sites: { x: number; y: number }[];
  /** Random maps: candidate sites no base took, each with a stash. Nothing in the game reads them; they are where a
   *  base could have been, for anyone drawing the map. */
  outposts?: { x: number; y: number }[];
}
export interface GameMap {
  name: string; width: number; height: number;
  /** Mountain: nothing passes and nothing sees through. */
  walls: Uint8Array;
  /** Water: nothing passes, but sight and shots cross it. */
  water: Uint8Array;
  /** Forest: a tree's hit points, 0 where there is none. While standing it stops movement, sight and shots like a
   *  mountain; at 0 the cell is open ground. A match keeps its own copy, which changes as trees are shot. */
  forest: Uint8Array;
  deposits: Deposit[];
  sites: { x: number; y: number }[];
}

/** A program run that stopped early: the unit, why ('budget': out of steps; 'trap: …'; 'stopped for good: …'), and,
 *  when it is known, the line of the agent's source it stopped on and 1 if the steps ran out inside a call made on
 *  that line (srcmap.ts StopAt). The line is reporting only: a re-run without the program's line table has none. */
export type TrapRow = [id: number, why: string, line?: number, inCall?: 1];

export interface Design {
  faction: number; name: string; kind: 'bot' | 'base';
  parts: Parts | null; source: string; wasm: Uint8Array;
  /** The path of the file the source was read from, when it came from a repository (bots/tug.ts): what reports name
   *  the lines its program stops on by. Reporting only. */
  file?: string;
}

export interface Unit {
  id: number; faction: number; kind: 'bot' | 'base';
  x: number; y: number; hp: number;
  crystal: number;    // a base's crystal store; 0 for a bot
  ore: number;        // cargo ore for a bot, ore store for a base
  cargoCrystal: number;  // bots only
  facing: number; cooldown: number; tuned: number; towing: number;
  /** Diagonal moves: hundredths of a tick carried from one diagonal step's wait to the next. Absent until a diagonal. */
  lag?: number;
  /** A bot's battery charge, counted in program steps' worth (one watt-tick is `stepsPerWt` of them). Unused by a base. */
  energy: number;
  /** The design whose program this bot writes when it flashes another. Loaded by its base; its own unless told otherwise. */
  firmware: number;
  partsDesign: number;   // design whose parts this bot was built from (-1 for a base)
  programDesign: number; // design whose program it runs (-1 for none)
  believed: number;      // the program its own base last gave it; all that its owner is told
  /** What it did in the last tick it acted: 1 a move carried out, 2 a shot that landed. Programs read it with moved() and fired(). */
  did: number;
  /** Why the shot it asked for in the last tick it acted did not land: MISS_* in src/sim/sim.ts, read by fireMiss().
   *  Undefined when it landed or none was asked for. Not part of the state hash. */
  miss?: number;
  /** For how many ticks in a row its program has run out of steps (0 or undefined once a run finishes within its
   *  budget). Read by a base with fleetOutOfSteps(). Not part of the state hash. */
  outOfSteps?: number;
  flashTarget: number; flashCount: number; // the bot it is flashing and for how many ticks in a row
  cost: number;
  reflashUntil: number;
  /** Ticks until this bot blows up (rules.blast), 0 when it is not armed. Absent in older states. */
  arming?: number;
  /** A number the unit's own program chose with setTag(), readable only by its own faction (seenTag, seenTagged).
   *  Absent while 0, so states from before tags hash as they did; cleared when the unit gets a new program. */
  tag?: number;
  linked: boolean;
  lastLinked: { tick: number; x: number; y: number } | null;
}
export interface Wreck {
  id: number; faction: number; designId: number; x: number; y: number;
  ore: number; cargoCrystal: number; cost: number; memory: Uint8Array; carriedBy: number;
  /** The design it was built as, and its program's module-level variables when it died. */
  partsDesign: number; globals: [string, string][];
  /** The firmware it carried to write to others. */
  firmware: number;
}
export interface Deposit { x: number; y: number; kind: 'ore' | 'crystal'; amount: number }
/** `message`: bytes the base touch-sends the new bot, there on the first tick its program runs. */
export interface QueueItem { designId: number; message?: number[]; progress: number; cost: number; /** crystal taken with the ore when the build starts */ crystal: number; started: boolean; firmware?: number }
export interface Capture { id: number; fromFaction: number; designId: number; partsDesign: number; firmware: number; memory: Uint8Array; globals: [string, string][]; tick: number }
export interface Heard { tick: number; ch: number; word: number; bearing: number; strength: number }
/** Something a faction's own side knows happened. Shown to its agent. */
export interface FactionEvent {
  tick: number; type: string; id?: number; x?: number; y?: number; amount?: number; designId?: number; fromFaction?: number;
  /** 'captured': the ore and crystal the wreck brought the base */
  ore?: number; crystal?: number;
  /** the own unit that did it (for 'sighted': that saw it) */
  by?: number;
  /** 'sighted': the faction and kind of the unit seen; 'lost' with `flashed`: the faction that flashed it, when its
   *  side could see the flasher */
  faction?: number; kind?: 'bot' | 'base';
  /** 'lost': the bot was taken over by another faction's flashing, not destroyed */
  flashed?: boolean;
}
/** A line a unit's program logged while its faction could hear it: the base's always, a bot's while it was in radio contact. */
export interface FactionLog { tick: number; id: number; text: string }
/** One of a faction's own bots as its side last knew it: where and when it was last in contact or in sight. `design` is
 *  the name its agent reads; `believed` the program its base last gave it. */
export interface OwnRow { id: number; design: string; linked: boolean; x: number; y: number; tick: number; believed?: number }
/** A deposit as a faction last saw it. */
export interface Remembered { x: number; y: number; kind: 'ore' | 'crystal'; amount: number; tick: number }
/** What a faction's side remembers of the match: what its agent's report is drawn from, and what its base's program can ask. */
/** A unit of another faction as one's own side last saw it. */
export interface EnemyRow { id: number; faction: number; kind: 'bot' | 'base'; x: number; y: number; hp: number; tick: number }
/** A wreck as one's own side last saw it: `ore` is what it would bring if delivered then, `crystal` its cargo. */
export interface RememberedWreck { id: number; faction: number; x: number; y: number; ore: number; crystal: number; tick: number }
export interface FactionMemory {
  own: Map<number, OwnRow>; deposits: Map<number, Remembered>; eventsRead: number;
  /** Wrecks: where and when the base or a linked bot last saw each, until its cell is seen without it. */
  wrecks: Map<number, RememberedWreck>;
  /** Other factions' units: where and when the base or a linked bot last saw each, until it is seen not to be there. */
  enemies: Map<number, EnemyRow>;
}
export interface FactionState {
  name: string; site: number | null; alive: boolean; baseId: number; eliminatedAt: number;
  /** Damage this faction's shots have done to other factions' bases: the tiebreak between survivors with equal base hit points. */
  baseDamage: number;
  /** The ore build cost of other factions' bots that this faction's shots destroyed (each shooter that hit a bot on the
   *  tick it died is credited with all of it): the next tiebreak, after `baseDamage`. Not part of the state hash. */
  botValueDestroyed: number;
  /** Bot designs the base holds for its own program to build and reflash from, by slot. Loaded with the base program. */
  blueprints: number[];
  queue: QueueItem[]; captures: Capture[]; heard: Heard[]; events: FactionEvent[];
  /** Log lines that reached the faction's side, oldest first. */
  logs: FactionLog[];
  /** How its base fell, once it has: the tick, the design of the base program it ran then (-1 for none), and the
   *  other factions whose shots hit it on that tick (none for a base that conceded). Not part of the state hash. */
  fell?: { tick: number; designId: number; by: number[] };
}
/** Something that truly happened. Goes in the replay, never to an agent. */
export interface SimEvent { type: string; id?: number; faction?: number; /** for 'flashed' and 'consumed': the faction the bot belonged to before */ from?: number; designId?: number; x?: number; y?: number }
export interface State { tick: number; units: Unit[]; wrecks: Wreck[]; deposits: Deposit[]; factions: FactionState[] }

export interface TickRecord {
  t: number;
  units: number[][];   // [id, kind(0 bot,1 base), faction, x, y, hp, charge in watt-ticks (a base: crystal in store), ore, cargoCrystal, facing, towing, linked, programDesign, partsDesign, firmware]
  wrecks: number[][];  // [id, x, y, faction, carriedBy]
  deposits: number[][]; // [x, y, amount] for deposits that changed this tick
  tx: number[][];      // [fromId, channel, word, power]
  rx: number[][];      // [toId, channel, wordReceived, bearing, strength] (arrives next tick)
  touch: number[][];   // [fromId, toId, length]: sent by a program this tick (it arrives next tick), or by a base on its agent's order (read this tick)
  shots: number[][];   // [fromId, toId, damage]
  /** Forest cells shot this tick, as they are after it: [x, y, hit points left], 0 for a tree felled. Left out when none. */
  trees?: number[][];
  /** Shots at forest cells this tick, one per shot that landed: [fromId, x, y, damage]. Left out when none. */
  chops?: number[][];
  ev: SimEvent[];
  logs: [number, string][];
  traps: TrapRow[];
  steps: number[][];   // [id, steps]
  /** What each unit asked for and what came of it: [id, code, arg, detail] (src/sim/acts.ts). Kept only when the
   *  match is told to (Match.recordActions): never in a live match. Left out when there are none. */
  acts?: number[][];
}

/** `message` (build, reflash): bytes the base touch-sends the bot, in its touch inbox on the first tick its
 *  program runs. `firmware`: the design the bot will write when it flashes another; left out, its own. */
export type Command =
  | { t: 'build'; faction: number; designId: number; message?: number[]; firmware?: number }
  | { t: 'cancel'; faction: number; index: number }
  /** `blueprints`: the bot designs the base's program can build and reflash, by slot. Left out, the base keeps those it has. */
  | { t: 'baseProgram'; faction: number; designId: number; blueprints?: number[] }
  | { t: 'reflash'; faction: number; unitId: number; designId: number; message?: number[]; firmware?: number }
  /** The base touch-sends a docked bot these bytes: read the next time the bot's program runs. */
  | { t: 'touch'; faction: number; unitId: number; message: number[] }
  | { t: 'scrap'; faction: number; unitId: number }
  /** The faction resigns: its base falls at the end of the next tick, as if destroyed. */
  | { t: 'concede'; faction: number };
export interface CommandResult { ok: boolean; error?: string }

/** What a faction's linked bots' shots at units came to, by design (see Match.combat). */
export interface Combat { ordered: number; landed: number; damage: number; range: number; sight: number; charge: number; gone: number }
/** Shots by one unit of another faction that hit a faction's base or its linked bots (see Match.hurt). `perHit`: the damage of its last hit; `partsDesign`: what it was built as, which the agent is
 *  shown only if it has studied a wreck built the same way. */
export interface Hurt { faction: number; hits: number; damage: number; perHit: number; kills: number; partsDesign: number }
/** A faction's factory, tick by tick (see Match.factory): building, or why not. */
export interface FactoryTicks { building: number; empty: number; ore: number; crystal: number; blocked: number }
/** Ore into and out of a faction's base store, by where it came from or went (see Match.oreFlow): unloaded by bots,
 *  from scrapped bots and delivered wrecks, given back by cancelled builds; paid for builds, for radio words, and
 *  handed to bots. */
export interface OreFlow { unloaded: number; salvaged: number; refunded: number; builds: number; radio: number; loaded: number }
/** Radio words a faction's base and linked bots heard (see Match.radioHealth): `garbled`
 *  were two or more words sent on one channel in one tick, heard XORed; `ownTx` of those were in a tick and on a
 *  channel its own side was sending on. `baseSent`: words the faction's base sent, which nobody on its side hears back
 *  (no unit hears its own transmissions). */
export interface RadioHealth { heard: number; garbled: number; ownTx: number; baseSent: number }
