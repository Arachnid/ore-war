// Re-simulation: rebuild the exact state of a recorded match at any tick from the replay's inputs.
//
// A replay holds the map, the seed, the rules, every design's compiled program and every command, which is
// everything the simulator needs to run the match again. The recorded binaries are used as they are (no
// compiler is needed, so this runs in a browser), and the replay's state hashes are checked on the way.
//
// ## API
//
//   const r = new Resim(replay, { snapshotEvery: 100 });
//
// Ticks and frames. `tick` counts the ticks run so far, as `Match.state.tick` does: tick t is the state at the
// start of tick t, before that tick's commands are applied; tick 0 is the match as set up. The viewer's frame f
// shows the record of tick f, which is the state after tick f ran, so frame f is tick f + 1.
// `r.length` is the number of frames; ticks run from 0 to `r.length`.
//
//   r.seekTick(t): Match     the match at tick t (0 ≤ t ≤ length)
//   r.seekFrame(f): Match    the match as frame f shows it (0 ≤ f < length), i.e. seekTick(f + 1)
//   r.match: Match           the match where the engine stands now; read it, never drive it
//   r.tick                   where the engine stands now
//   r.inspect(frame, id): Inspection | null
//                            one unit or wreck at a frame: its program and source, firmware, module-level
//                            variables and 64 KB memory, with what changed since the frame before
//   r.factionView(frame, faction): FactionSight
//                            what one faction knew and could see at a frame (see faction.ts): cells known and in
//                            sight, the units and wrecks in sight, its own bots out of contact where it last knew
//                            them, deposits with the amounts it last saw
//   r.status(): ResimStatus  hash checks so far (and any mismatch), snapshots kept
//   r.verifyAll(): ResimStatus  run to the end, checking every hash
//   r.append(part)           a match in progress: more designs, commands, hashes and ticks (see `resimPart`);
//                            `length` grows, and everything above works on what has arrived so far
//
// The Match returned by a seek is live: the next seek changes it. Read what is needed straight away. A view of
// the match as one faction knew it is built from the Match: `match.knownTo(faction)` (cells it knows),
// `match.state.units` with each bot's `linked` flag and `lastLinked` ({tick, x, y} of its last contact), and
// what a unit sees from `visibleFrom` in src/sim/vision.ts (as `scan` gives its program).
//
// Seeking forwards runs the match on from where it stands. Seeking backwards restores the nearest snapshot at or
// before the target (one is kept every `snapshotEvery` ticks, the first time the run passes that tick) and runs
// on from there. A snapshot is a `Match.snapshot()`: the whole state, with each program's memory and variables;
// restoring one starts the programs again from their binaries and puts their state back. If a snapshot ever
// cannot be restored, snapshots are turned off and backward seeks run from tick 0 (see `status().snapshotProblem`).
//
// Hashes. Each of the replay's hash lines is compared the first time the run reaches its tick. A mismatch does not
// stop anything: it is kept in `status().mismatches`, and everything after it should be taken as unreliable.
import { loadMap } from '../sim/map';
import { Match, type MatchSnapshot } from '../sim/sim';
import { stateHash } from '../sim/hash';
import type { Command, Unit } from '../sim/types';
import { FactionView } from '../harness/observe';
import { factionSight, restoreView, snapshotView, type FactionSight, type ViewSnapshot } from './faction';
import { b64decode, type CmdLine, type DesignLine, type HashLine, type Replay, type ReplayLine } from './format';

export type { FactionSight };

export interface ResimOptions {
  /** Ticks between snapshots; 0 keeps none (every backward seek runs from tick 0). Default 100. */
  snapshotEvery?: number;
  /** Keep each faction's view (what its agent could be told) in step with the match, for `factionView`. Default true. */
  views?: boolean;
}
/** What a re-simulation needs of the lines that follow those it has: the inputs, the hashes to check, and how many
 *  more ticks were recorded. Small beside the lines themselves (no tick records, no wake-ups), so it is cheap to
 *  send to a worker. */
export interface ResimPart { designs: DesignLine[]; cmds: CmdLine[]; hashes: HashLine[]; ticks: number }
/** The part of a batch of replay lines (in file order) that a re-simulation needs. */
export function resimPart(lines: readonly ReplayLine[]): ResimPart {
  const out: ResimPart = { designs: [], cmds: [], hashes: [], ticks: 0 };
  for (const l of lines) {
    if (l.k === 'design') out.designs.push(l);
    else if (l.k === 'cmd') out.cmds.push(l);
    else if (l.k === 'hash') out.hashes.push(l);
    else if (l.k === 'tick') out.ticks++;
  }
  return out;
}

export interface HashMismatch { tick: number; want: string; got: string }
export interface ResimStatus {
  tick: number; length: number;
  /** Hash lines compared so far, and how many the replay has. */
  checked: number; hashes: number;
  mismatches: HashMismatch[];
  snapshots: number; snapshotBytes: number;
  snapshotProblem: string | null;
}
export interface ProgramRef { id: number; name: string; faction: number; kind: 'bot' | 'base'; source: string }
export interface Variable { name: string; value: string; /** differs from the frame before (or is new) */ changed: boolean }
/** One unit, or the wreck it left, at one frame. Plain data, so it can cross to and from a worker. */
export interface Inspection {
  frame: number; tick: number; id: number;
  /** 'unit': on the map; 'wreck': destroyed, and this is what it died with. */
  state: 'unit' | 'wreck';
  kind: 'bot' | 'base'; faction: number;
  /** The program it runs (or ran), and the design it was built as. */
  program: ProgramRef | null; built: ProgramRef | null;
  /** The program it would write to a bot it flashed. Null for a base. */
  firmware: ProgramRef | null;
  /** Why its program will never run again; null if it runs (always null for a wreck or a unit without a program). */
  stopped: string | null;
  globals: Variable[];
  /** Its 64 KB memory; null for a unit with no program (a base before its program is installed). */
  memory: Uint8Array | null;
  /** 1 for each byte that differs from the frame before; null when there is nothing to compare with. */
  changed: Uint8Array | null;
  changedCount: number;
}

interface Look { state: 'unit' | 'wreck'; unit?: Unit; memory: Uint8Array | null; globals: [string, string][]; stopped: string | null }

export class Resim {
  /** Frames: one per recorded tick so far (`append` adds to it). Ticks run from 0 to `length`. */
  length = 0;
  match!: Match;
  private every: number;
  private cmds = new Map<number, Command[][]>();
  private hashes = new Map<number, string>();
  /** Hashes that arrived after the run had passed their tick: checked the next time it stands there. */
  private late = new Set<number>();
  private designs: DesignLine[] = [];
  private wasm: Uint8Array[] = [];
  private snaps: MatchSnapshot[] = []; // by tick, ascending
  private checkedTo = 0;
  private checked = 0;
  private mismatches: HashMismatch[] = [];
  private snapshotProblem: string | null = null;
  private cache = new Map<string, Look | null>();
  /** One per faction, tracked after every tick as the harness does; empty when views are off. */
  private views: FactionView[] = [];
  private viewSnaps = new Map<number, ViewSnapshot[]>(); // by tick, beside `snaps`
  private tracking: boolean;

  /** `replay` is read once, here. For a match in progress give what there is so far (a header is enough) and
   *  `append` the rest as it comes; `replay` itself is not added to. */
  constructor(readonly replay: Replay, opts: ResimOptions = {}) {
    this.tracking = opts.views ?? true;
    this.every = Math.max(0, Math.floor(opts.snapshotEvery ?? 100));
    const designs = [...replay.designs].sort((a, b) => a.id - b.id);
    designs.forEach((d, i) => { if (d.id !== i) throw new Error(`the replay's designs are not numbered 0 to ${designs.length - 1}`); });
    this.fresh();
    this.append({ designs, cmds: replay.cmds, hashes: replay.hashes, ticks: replay.ticks.length });
    if (this.every) { this.snaps.push(this.match.snapshot()); this.viewSnaps.set(0, this.views.map(snapshotView)); }
  }

  /** More of a match in progress, in file order. Designs are registered with the match where it stands (a design
   *  is recorded before the first command that names it, so nothing already run could have used it); snapshots
   *  taken before stay good. A hash for a tick the run has already passed is checked when it next stands there. */
  append(part: ResimPart): void {
    for (const d of part.designs) {
      if (d.id !== this.designs.length) throw new Error(`design ${d.id} arrived when design ${this.designs.length} was expected`);
      const wasm = b64decode(d.wasm);
      this.designs.push(d); this.wasm.push(wasm);
      this.match.registerDesign({ faction: d.faction, name: d.name, kind: d.kind, parts: d.parts, source: d.source, wasm });
      // A snapshot remembers how many designs its match had, and is refused by a match with more. Designs are only
      // ever added, and a snapshot holds nothing that depends on how many there are, so the count is brought up to date.
      for (const s of this.snaps) (s.data as { designs: number }).designs = this.designs.length;
    }
    for (const c of part.cmds) {
      if (c.tick < this.tick) throw new Error(`commands for tick ${c.tick} arrived after it was run`);
      const l = this.cmds.get(c.tick) ?? []; l.push(c.commands); this.cmds.set(c.tick, l);
    }
    for (const x of part.hashes) {
      if (!this.hashes.has(x.t) && x.t <= this.checkedTo) { if (x.t === this.tick) { this.hashes.set(x.t, x.h); this.check(x.t); continue; } this.late.add(x.t); }
      this.hashes.set(x.t, x.h);
    }
    this.length += part.ticks;
  }

  private check(t: number): void {
    const want = this.hashes.get(t);
    if (want === undefined) return;
    this.late.delete(t);
    this.checked++;
    const got = stateHash(this.match);
    if (got !== want) this.mismatches.push({ tick: t, want, got });
  }

  get tick(): number { return this.match.state.tick; }

  /** A new match as the replay's header sets it up, with every design registered. Designs are registered up front;
   *  the harness registers each before the first command that names it, so this changes nothing. */
  private fresh(): void {
    const h = this.replay.header;
    this.match = new Match({ map: loadMap(h.map, h.factions.length), seed: h.seed, factions: h.factions.map((f) => ({ name: f.name, site: f.site })), rules: h.rules, parts: h.parts });
    this.designs.forEach((d, i) => this.match.registerDesign({ faction: d.faction, name: d.name, kind: d.kind, parts: d.parts, source: d.source, wasm: this.wasm[i] }));
    this.views = this.tracking ? h.factions.map((_f, i) => new FactionView(i)) : [];
  }

  /** Run one tick: its recorded commands, in order, then the tick itself. */
  private step(): void {
    const m = this.match;
    for (const c of this.cmds.get(m.state.tick) ?? []) m.apply(c);
    m.tick();
    for (const v of this.views) v.track(m);
    const t = m.state.tick;
    if (t > this.checkedTo) { this.checkedTo = t; this.check(t); }
    else if (this.late.has(t)) this.check(t);
    if (this.every && t % this.every === 0 && !this.snaps.some((s) => s.tick === t)) {
      const s = m.snapshot();
      let i = this.snaps.length;
      while (i > 0 && this.snaps[i - 1].tick > t) i--;
      this.snaps.splice(i, 0, s);
      this.viewSnaps.set(t, this.views.map(snapshotView));
    }
  }

  /** The match at the start of tick `t` (before its commands), clamped to 0..length. */
  seekTick(t: number): Match {
    if (Number.isNaN(t)) throw new Error('a tick must be a number');
    const target = Math.max(0, Math.min(this.length, Math.floor(t)));
    if (target !== this.tick) {
      let from: MatchSnapshot | undefined;
      for (const s of this.snaps) if (s.tick <= target) from = s; else break;
      if (target < this.tick || (from && from.tick > this.tick)) {
        try {
          if (!from) throw new Error('no snapshot');
          this.match.restore(from);
          this.views = this.viewSnaps.get(from.tick)!.map((v, i) => restoreView(i, v));
          if (this.late.has(this.tick)) this.check(this.tick);
        } catch (e) {
          if (from) { this.snapshotProblem = `a snapshot could not be restored (${(e as Error).message}); seeking back now runs from the start`; this.snaps = []; this.viewSnaps.clear(); this.every = 0; }
          this.fresh();
        }
      }
    }
    while (this.tick < target) this.step();
    return this.match;
  }

  /** The match as the viewer's frame `f` shows it: after tick f has run. */
  seekFrame(f: number): Match { return this.seekTick(Math.max(0, Math.min(this.length - 1, Math.floor(f))) + 1); }

  /** What one faction knew and could see as frame `frame` shows it: its map, what is in sight of its base and linked
   *  bots, its own bots out of contact at their last known position, and deposits as it last saw them. Built by the
   *  harness's own FactionView, so it is what the agent's report at that tick would be drawn from. Moves the engine. */
  factionView(frame: number, faction: number): FactionSight {
    if (!this.tracking) throw new Error('this re-simulation was started without faction views');
    if (!Number.isInteger(faction) || faction < 0 || faction >= this.replay.header.factions.length) throw new Error(`there is no faction ${faction}`);
    const m = this.seekFrame(frame); // a seek back replaces the views, so they are read after it
    return factionSight(m, this.views[faction]);
  }

  /** Run to the end, checking every hash on the way. */
  verifyAll(): ResimStatus { this.seekTick(this.length); return this.status(); }

  status(): ResimStatus {
    return {
      tick: this.tick, length: this.length, checked: this.checked, hashes: this.hashes.size, mismatches: [...this.mismatches],
      snapshots: this.snaps.length, snapshotBytes: this.snaps.reduce((a, s) => a + s.bytes, 0), snapshotProblem: this.snapshotProblem,
    };
  }

  /** A unit or wreck at tick `t`. Cached, so going back and forth between two frames is cheap. */
  private lookAt(t: number, id: number): Look | null {
    const key = `${t}:${id}`;
    if (this.cache.has(key)) return this.cache.get(key)!;
    const m = this.seekTick(t), u = m.unit(id);
    let out: Look | null = null;
    if (u) out = { state: 'unit', unit: { ...u }, memory: m.memoryOf(id) ?? null, globals: m.globalsOf(id), stopped: m.programStopped(id) ?? null };
    else {
      const w = m.state.wrecks.find((x) => x.id === id);
      if (w) out = {
        state: 'wreck', memory: w.memory, globals: w.globals, stopped: null,
        unit: { id, faction: w.faction, kind: 'bot', programDesign: w.designId, partsDesign: w.partsDesign, firmware: w.firmware } as Unit,
      };
    }
    this.cache.set(key, out);
    if (this.cache.size > 64) this.cache.delete(this.cache.keys().next().value!);
    return out;
  }

  private ref(id: number): ProgramRef | null {
    const d = this.designs[id];
    return d ? { id, name: d.name, faction: d.faction, kind: d.kind, source: d.source } : null;
  }

  /** A unit, or the wreck it left, as frame `frame` shows it; null if neither is there. Moves the engine (to this frame or the one before). */
  inspect(frame: number, id: number): Inspection | null {
    const f = Math.max(0, Math.min(this.length - 1, Math.floor(frame)));
    // In the order that needs no extra seek: the frame before first, unless the engine already stands at this one.
    let prev: Look | null, cur: Look | null;
    if (this.tick === f + 1) { cur = this.lookAt(f + 1, id); prev = this.lookAt(f, id); }
    else { prev = this.lookAt(f, id); cur = this.lookAt(f + 1, id); }
    if (!cur) return null;
    const u = cur.unit!;
    let changed: Uint8Array | null = null, changedCount = 0;
    if (cur.memory && prev?.memory) {
      changed = new Uint8Array(cur.memory.length);
      for (let i = 0; i < cur.memory.length; i++) if (cur.memory[i] !== prev.memory[i]) { changed[i] = 1; changedCount++; }
    }
    const before = new Map(prev?.globals ?? []);
    return {
      frame: f, tick: f + 1, id, state: cur.state, kind: u.kind, faction: u.faction,
      program: this.ref(u.programDesign), built: u.kind === 'base' ? null : this.ref(u.partsDesign),
      firmware: u.kind === 'base' ? null : this.ref(u.firmware), stopped: cur.stopped,
      globals: cur.globals.map(([name, value]) => ({ name, value, changed: !prev || before.get(name) !== value })),
      memory: cur.memory && cur.memory.slice(), changed, changedCount,
    };
  }
}
