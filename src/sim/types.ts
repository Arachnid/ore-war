import type { Parts } from '../config';

export interface MapFile {
  name: string; width: number; height: number;
  rows: string[]; // '.' open, '#' mountain (stops movement and sight), '~' water (stops movement only)
  /** A fuel deposit is a well: it refills by `regen` per 100 ticks up to `cap` and is never used up.
   *  Left out, `regen` is the rules' `fuelRegen` and `cap` the starting amount. `regen: 0` makes a well that runs dry. Ore never refills. */
  deposits: { x: number; y: number; kind: 'ore' | 'fuel'; amount: number; regen?: number; cap?: number }[];
  sites: { x: number; y: number }[];
}
export interface GameMap {
  name: string; width: number; height: number;
  /** Mountain: nothing passes and nothing sees through. */
  walls: Uint8Array;
  /** Water: nothing passes, but sight and shots cross it. */
  water: Uint8Array;
  deposits: Deposit[];
  sites: { x: number; y: number }[];
}

export interface Design {
  faction: number; name: string; kind: 'bot' | 'base';
  parts: Parts | null; source: string; wasm: Uint8Array;
}

export interface Unit {
  id: number; faction: number; kind: 'bot' | 'base';
  x: number; y: number; hp: number;
  fuel: number;       // tank for a bot, fuel store for a base
  ore: number;        // cargo ore for a bot, ore store for a base
  cargoFuel: number;  // bots only
  facing: number; cooldown: number; tuned: number; towing: number;
  /** Energy in hand, counted in program steps' worth (one fuel is `stepsPerFuel` of them). Above zero it is charge in a
   *  solar bot's capacitor; below zero it is use not yet paid for, settled in whole units of fuel. */
  energy: number;
  initData: number[];
  /** The program, and its build data, that this bot writes when it flashes another. Loaded by its base; its own unless told otherwise. */
  firmware: number; firmwareData: number[];
  partsDesign: number;   // design whose parts this bot was built from (-1 for a base)
  programDesign: number; // design whose program it runs (-1 for none)
  believed: number;      // the program its own base last gave it; all that its owner is told
  flashTarget: number; flashCount: number; // the bot it is flashing and for how many ticks in a row
  cost: number;
  reflashUntil: number;
  linked: boolean;
  lastLinked: { tick: number; x: number; y: number } | null;
}
export interface Wreck {
  id: number; faction: number; designId: number; x: number; y: number;
  ore: number; cargoFuel: number; cost: number; memory: Uint8Array; carriedBy: number;
  /** The design it was built as, its program's module-level variables when it died, and the data it was built with. */
  partsDesign: number; globals: [string, string][]; initData: number[];
  /** The firmware it carried to write to others. */
  firmware: number; firmwareData: number[];
}
/** `regen` and `cap` are set on fuel wells only. */
export interface Deposit { x: number; y: number; kind: 'ore' | 'fuel'; amount: number; regen?: number; cap?: number }
export interface QueueItem { designId: number; initData: number[]; progress: number; cost: number; started: boolean; firmware?: number; firmwareData?: number[] }
export interface Capture { id: number; fromFaction: number; designId: number; partsDesign: number; firmware: number; firmwareData: number[]; memory: Uint8Array; globals: [string, string][]; initData: number[]; tick: number }
export interface Heard { tick: number; ch: number; word: number; bearing: number; strength: number }
/** Something a faction's own side knows happened. Shown to its agent. */
export interface FactionEvent {
  tick: number; type: string; id?: number; x?: number; y?: number; amount?: number; designId?: number; fromFaction?: number;
  /** the own unit that did it (for 'sighted': that saw it) */
  by?: number;
  /** 'sighted': the faction and kind of the unit seen */
  faction?: number; kind?: 'bot' | 'base';
}
export interface FactionState {
  name: string; site: number | null; alive: boolean; baseId: number; eliminatedAt: number;
  queue: QueueItem[]; captures: Capture[]; heard: Heard[]; events: FactionEvent[];
}
/** Something that truly happened. Goes in the replay, never to an agent. */
export interface SimEvent { type: string; id?: number; faction?: number; /** for 'flashed' and 'consumed': the faction the bot belonged to before */ from?: number; designId?: number; x?: number; y?: number }
export interface State { tick: number; units: Unit[]; wrecks: Wreck[]; deposits: Deposit[]; factions: FactionState[] }

export interface TickRecord {
  t: number;
  units: number[][];   // [id, kind(0 bot,1 base), faction, x, y, hp, fuel, ore, cargoFuel, facing, towing, linked, programDesign, partsDesign, firmware]
  wrecks: number[][];  // [id, x, y, faction, carriedBy]
  deposits: number[][]; // [x, y, amount] for deposits that changed this tick
  tx: number[][];      // [fromId, channel, word, power]
  rx: number[][];      // [toId, channel, wordReceived, bearing, strength] (arrives next tick)
  touch: number[][];   // [fromId, toId, length]
  shots: number[][];   // [fromId, toId, damage]
  ev: SimEvent[];
  logs: [number, string][];
  traps: [number, string][];
  steps: number[][];   // [id, steps]
}

export type Command =
  | { t: 'build'; faction: number; designId: number; initData: number[]; firmware?: number; firmwareData?: number[] }
  | { t: 'cancel'; faction: number; index: number }
  | { t: 'baseProgram'; faction: number; designId: number }
  /** initData: new per-bot data; left out, the bot keeps the data it has. */
  | { t: 'reflash'; faction: number; unitId: number; designId: number; initData?: number[]; firmware?: number; firmwareData?: number[] }
  /** New per-bot data for a docked bot, without touching its program or memory. */
  | { t: 'setData'; faction: number; unitId: number; initData: number[] }
  | { t: 'scrap'; faction: number; unitId: number };
export interface CommandResult { ok: boolean; error?: string }
