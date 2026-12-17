// Steps by source line: what `orewar profile` prints (src/devbox/profile.ts).
//
// Agents guessed what their code cost by hand. MiniMax M4 (match v75r) spent four long reasoning blocks estimating
// the steps per item of its scan loops and pathDir ("~15-25 wasm instructions per item … ~500-600 steps. Then why
// trap?"); M3.1 planned `logi(8, 2000 - stepsLeft())` lines, then saw that a tick which runs out never reaches them.
//
// A profiled build of a design is metered as the game meters it (meter.ts ProfileBuild), and its steps are counted
// to the lines they were spent on. It charges exactly the same steps at exactly the same places as the program the
// game runs, so a profiled match or test plays exactly as an unprofiled one does (tests/profile.test.ts): a profile
// that changed what it measures would lie. Only the built-in engine profiles; the interpreter runs the program as
// it is. Nothing here runs unless a profile is asked for: matches, tests and simulations run the normal build.
import { compilerOutput, keepCompilerOutput } from './compile';
import { instrument, type CodeMove, type ProfileBuild } from './meter';
import { setProfiler, type HostCalls, type ProfiledRun } from './runtime';
import { contentKey, lineAt, lineTable, rememberLines } from './srcmap';

/** A design to profile: its name, its source and the file it is in, and the program compiled from it. */
export interface ProfileTarget { name: string; source: string; file?: string; wasm: Uint8Array }

/** One line's steps: in all runs, and in the one run that spent most on it. `runs`: the runs that reached it. */
export interface LineSteps { line: number; total: number; runs: number; max: number; maxTick: number }

export interface DesignProfile {
  name: string; file?: string;
  /** Each run's steps (a run: one unit's program, one tick). */
  steps: number[];
  /** The most steps a run could spend (its cpu's budget; less when the battery was low). */
  budget: number;
  /** Runs that ran out of steps. */
  outOfSteps: number;
  /** The run that spent most: its steps and tick (-1: no tick known). */
  worst: { steps: number; tick: number };
  /** By total, most first. */
  lines: LineSteps[];
  /** Steps by function, most first. Library code counts to the function that called it. */
  functions: { name: string; total: number }[];
  /** The source's lines, from 1. */
  text: string[];
}

/** A design's profiled build: the program to run instead, and what its meter calls are for. */
export interface Built { wasm: Uint8Array; build: ProfileBuild }

/**
 * The profiled build of a program compiled from `source`, made from the compiler's own output as the game's
 * compiler made `wasm`. Null if that output cannot be had (it does not compile, or has no source map), or if it is not
 * what `wasm` was made from.
 */
export async function profiledBuild(source: string, wasm: Uint8Array): Promise<Built | null> {
  const out = await compilerOutput(source);
  if (!out?.map) return null;
  const moves: CodeMove[] = [];
  const normal = instrument(out.wasm, moves);
  if (normal.length !== wasm.length || normal.some((b, i) => b !== wasm[i])) return null;
  // Lines by offset in the compiler's output itself: every function where it was, nothing put in.
  const own = lineTable(out.map, moves.map((m) => ({ from: m.from, size: m.size, to: m.from, ins: { at: [], len: [] } })));
  if (!own) return null;
  const build: ProfileBuild = { lineOf: (o) => lineAt(own, o), blocks: [], sites: [], blockFn: [], siteFn: [], fns: [] };
  const pmoves: CodeMove[] = [];
  const p = instrument(out.wasm, pmoves, build);
  // A stop in a profiled run names its line as in a normal one.
  const t = lineTable(out.map, pmoves);
  if (t) rememberLines(p, t);
  return { wasm: p, build };
}

/** Counts for one design, kept across every instance of it. */
class Counter {
  readonly lines: number;
  readonly total: Float64Array; readonly runs: Float64Array; readonly max: Float64Array; readonly maxTick: Float64Array;
  readonly fnTotal: Float64Array;
  /** Steps in the run in hand: by block, by site, then folded into lines at its end. */
  private hits: Float64Array; private dyn: Float64Array; private run: Float64Array;
  private blocksHit: number[] = []; private sitesHit: number[] = []; private linesHit: number[] = [];
  private blockSteps: Float64Array;
  steps: number[] = [];
  budget = 0; outOfSteps = 0;
  worst = { steps: -1, tick: -1 };

  constructor(readonly t: ProfileTarget, readonly b: Built) {
    const { blocks, sites, fns } = b.build;
    let top = 0;
    for (const bl of blocks) for (let i = 0; i < bl.length; i += 2) top = Math.max(top, bl[i]);
    for (const l of sites) top = Math.max(top, l);
    this.lines = top + 1;
    this.total = new Float64Array(this.lines); this.runs = new Float64Array(this.lines);
    this.max = new Float64Array(this.lines); this.maxTick = new Float64Array(this.lines).fill(-1);
    this.run = new Float64Array(this.lines);
    this.hits = new Float64Array(blocks.length); this.dyn = new Float64Array(sites.length);
    this.blockSteps = Float64Array.from(blocks, (bl) => bl.reduce((a, v, i) => (i % 2 ? a + v : a), 0));
    this.fnTotal = new Float64Array(fns.length);
  }

  /** One instance's run of the program: counts go to this design's Counter. `side`: count only runs of units of
   *  this faction. */
  instance(host: HostCalls, side?: number): ProfiledRun {
    let site: WebAssembly.Global | undefined, on = false;
    const self = this;
    return {
      wasm: this.b.wasm,
      attach(exports) { site = exports.__site as WebAssembly.Global | undefined; },
      count(n, id) {
        if (!on) return;
        if (id > 0) { if (self.hits[id]++ === 0) self.blocksHit.push(id); }
        else { if (self.dyn[-id] === 0) self.sitesHit.push(-id); self.dyn[-id] += n; }
      },
      charge(n) { if (on) this.count(n, site ? (site.value as number) : 0); },
      begin() {
        try { on = side === undefined || host.faction?.() === side; } catch { on = false; }
        if (on && site) site.value = 0;
      },
      end(steps, budget, trap) {
        if (!on) return;
        on = false;
        let tick = -1;
        try { const t = host.now?.(); if (typeof t === 'number') tick = t; } catch { /* no clock: no tick */ }
        self.fold(steps, budget, trap, tick);
      },
    };
  }

  private add(line: number, v: number): void {
    if (this.run[line] === 0) this.linesHit.push(line);
    this.run[line] += v;
  }

  /** The run in hand is over: its counts go to the lines. */
  private fold(steps: number, budget: number, trap: string | undefined, tick: number): void {
    const { blocks, sites, blockFn, siteFn } = this.b.build;
    for (const id of this.blocksHit) {
      const h = this.hits[id], bl = blocks[id];
      for (let i = 0; i < bl.length; i += 2) this.add(bl[i], h * bl[i + 1]);
      this.fnTotal[blockFn[id]] += h * this.blockSteps[id];
      this.hits[id] = 0;
    }
    for (const s of this.sitesHit) {
      this.add(sites[s], this.dyn[s]);
      if (siteFn[s] >= 0) this.fnTotal[siteFn[s]] += this.dyn[s];
      this.dyn[s] = 0;
    }
    for (const l of this.linesHit) {
      const v = this.run[l];
      this.total[l] += v; this.runs[l]++;
      if (v > this.max[l]) { this.max[l] = v; this.maxTick[l] = tick; }
      this.run[l] = 0;
    }
    this.blocksHit.length = 0; this.sitesHit.length = 0; this.linesHit.length = 0;
    this.steps.push(steps);
    if (budget > this.budget) this.budget = budget;
    if (trap === 'budget') this.outOfSteps++;
    if (steps > this.worst.steps) this.worst = { steps, tick };
  }

  result(): DesignProfile {
    const lines: LineSteps[] = [];
    // Line 0: steps before the agent's code made any call (none in practice), not shown.
    for (let l = 1; l < this.lines; l++) if (this.runs[l]) lines.push({ line: l, total: this.total[l], runs: this.runs[l], max: this.max[l], maxTick: this.maxTick[l] });
    lines.sort((a, b) => b.total - a.total || a.line - b.line);
    const functions = this.b.build.fns.map((name, i) => ({ name: name.replace(/^bot\//, ''), total: this.fnTotal[i] })).filter((f) => f.total > 0).sort((a, b) => b.total - a.total);
    return {
      name: this.t.name, ...(this.t.file ? { file: this.t.file } : {}), steps: this.steps, budget: this.budget, outOfSteps: this.outOfSteps,
      worst: this.steps.length ? this.worst : { steps: 0, tick: -1 }, lines, functions, text: this.t.source.split('\n'),
    };
  }
}

/** A profile in progress: programs started while it is on run their profiled builds. */
export interface Profiling {
  /** Designs whose profiled build could not be made, by name. */
  missing: string[];
  /** Stop profiling and give what was counted, in the order the designs were given. */
  stop(): DesignProfile[];
}

/** Keep the compiler's output from now on, so that profiling need not compile designs again. Call before compiling. */
export const prepareProfiling = keepCompilerOutput;

/** Profile every program started from now on that is one of `targets` (by its bytes, or a copy of them), until stop.
 *  `side`: count only units of this faction (in a practice match, yours, when the opponent plays the same designs). */
export async function startProfiling(targets: ProfileTarget[], side?: number): Promise<Profiling> {
  const byKey = new Map<string, Counter>(), counters: Counter[] = [], missing: string[] = [];
  for (const t of targets) {
    const b = await profiledBuild(t.source, t.wasm);
    if (!b) { missing.push(t.name); continue; }
    const c = new Counter(t, b);
    counters.push(c);
    byKey.set(contentKey(t.wasm), c);
  }
  const keys = new WeakMap<Uint8Array, string>();
  const old = setProfiler((wasm, host) => {
    let k = keys.get(wasm);
    if (k === undefined) keys.set(wasm, (k = contentKey(wasm)));
    return byKey.get(k)?.instance(host, side) ?? null;
  });
  return { missing, stop: () => { setProfiler(old); return counters.map((c) => c.result()); } };
}

const n = (v: number): string => Math.round(v).toLocaleString('en-GB');

/** The p-th percentile (0..1) of `xs`, which it sorts. */
function percentile(xs: number[], p: number): number {
  if (!xs.length) return 0;
  xs.sort((a, b) => a - b);
  return xs[Math.min(xs.length - 1, Math.ceil(p * xs.length) - 1)];
}

/** A profile as `orewar profile` prints it: a few lines for each design, its busiest `top` lines. */
export function profileText(p: DesignProfile, top = 20): string {
  const where = (l: number) => (p.file ? `${p.file}:${l}` : `line ${l}`);
  if (!p.steps.length) return `"${p.name}": never ran.`;
  const all = p.steps.reduce((a, v) => a + v, 0);
  const mean = all / p.steps.length, p95 = percentile([...p.steps], 0.95);
  const head = [
    `"${p.name}"${p.file ? ` (${p.file})` : ''}: ${n(p.steps.length)} runs. Steps a run: mean ${n(mean)}, p95 ${n(p95)}, max ${n(p.worst.steps)}${p.worst.tick >= 0 ? ` at tick ${p.worst.tick}` : ''}, budget ${n(p.budget)}${p.outOfSteps ? `; ${n(p.outOfSteps)} runs ran out of steps` : ''}.`,
  ];
  const shown = p.lines.slice(0, top);
  const width = Math.max(...shown.map((l) => where(l.line).length));
  const rows = shown.map((l) => {
    const text = (p.text[l.line - 1] ?? '').trim();
    return `${where(l.line).padEnd(width)}  ${`${Math.round((100 * l.total) / all)}%`.padStart(3)}  mean ${n(l.total / l.runs)}  max ${n(l.max)}${l.maxTick >= 0 ? ` (t${l.maxTick})` : ''}  runs ${n(l.runs)}  ${text.length > 60 ? text.slice(0, 57) + '...' : text}`;
  });
  const more = p.lines.length > top ? [`(${p.lines.length - top} more lines, ${Math.round((100 * p.lines.slice(top).reduce((a, l) => a + l.total, 0)) / all)}% of steps)`] : [];
  const fns = p.functions.slice(0, 8).map((f) => `${f.name} ${Math.round((100 * f.total) / all)}%`);
  return [...head, ...rows, ...more, ...(fns.length ? [`By function: ${fns.join(', ')}`] : [])].join('\n');
}

/** How to read profileText, in one line. */
export const PROFILE_KEY = 'A run is one unit\'s tick. Lines by total steps: share of the design\'s steps, mean and max steps in a run that reached the line (and the tick of that max), runs that reached it. Library code and host calls (pathDir) count to the line that called them.';

/** A profile for scripts: every line, not only the busiest. */
export function profileJson(p: DesignProfile): unknown {
  const sorted = [...p.steps].sort((a, b) => a - b);
  const mean = p.steps.length ? p.steps.reduce((a, v) => a + v, 0) / p.steps.length : 0;
  return {
    name: p.name, file: p.file ?? null, runs: p.steps.length, budget: p.budget, outOfSteps: p.outOfSteps,
    steps: { mean: Math.round(mean), p95: percentile(sorted, 0.95), max: p.worst.steps, maxTick: p.worst.tick },
    lines: p.lines.map((l) => ({ line: l.line, total: l.total, mean: Math.round(l.total / l.runs), max: l.max, maxTick: l.maxTick, runs: l.runs, text: (p.text[l.line - 1] ?? '').trim() })),
    functions: p.functions,
  };
}
