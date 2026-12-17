export type HostFn = (...args: number[]) => number | void;
export type HostCalls = Record<string, HostFn>;

import { DEPTH_SIGNAL } from './meter';
import { interpret, PLACES } from './interp';
import { errorOffsets, firstLine, linesOf, type StopAt } from './srcmap';
import { RULES } from '../config';

class BudgetExceeded extends Error {}
class DepthExceeded extends Error {}
class Runaway extends Error {}

function why(e: unknown): string {
  if (e instanceof BudgetExceeded) return 'ran past the step budget';
  if (e instanceof DepthExceeded) return 'call depth';
  if (e instanceof Runaway) return 'runaway library code (its memory is probably corrupted)';
  if (e instanceof RangeError) return 'call stack exhausted';
  return (e as Error)?.message || String(e);
}

/** Everything about a running program that is not in its code: enough to carry it over to a new instance. */
export interface InstanceSave {
  memory: Uint8Array;
  /** Every exported global's raw value (a bigint for 64-bit integers), by export name. */
  globals: [string, number | bigint][];
  dead: string | null; reported: boolean; debt: number;
}

// Typed as a constructor here: the Workers type definitions declare it abstract, as Workers refuse to compile.
const WasmModule = WebAssembly.Module as unknown as new (bytes: BufferSource) => WebAssembly.Module;
const moduleCache = new WeakMap<Uint8Array, WebAssembly.Module>();
export function moduleFor(wasm: Uint8Array): WebAssembly.Module {
  let m = moduleCache.get(wasm);
  if (!m) { m = new WasmModule(wasm as BufferSource); moduleCache.set(wasm, m); }
  return m;
}

export const START_BUDGET = 1_000_000;

/**
 * Which engine runs bot programs. `native` is the WebAssembly engine built into Node and browsers; `interp` is the
 * TypeScript interpreter in interp.ts, which runs where WebAssembly cannot be compiled at run time (Cloudflare
 * Workers) and gives the same results step for step. `auto` (the default) uses the native engine where it can
 * compile and the interpreter where it cannot. The environment variable ORE_WAR_WASM_ENGINE sets the default in Node.
 */
export type WasmEngine = 'native' | 'interp' | 'auto';
const envEngine = (globalThis as any).process?.env?.ORE_WAR_WASM_ENGINE as WasmEngine | undefined;
let defaultEngine: WasmEngine = envEngine === 'native' || envEngine === 'interp' ? envEngine : 'auto';
let nativeWorks: boolean | undefined;
/** Set the engine for programs started from now on; returns the one it replaces. */
export function setWasmEngine(e: WasmEngine): WasmEngine { const old = defaultEngine; defaultEngine = e; return old; }
export function wasmEngine(): WasmEngine { return defaultEngine; }
/** Whether this runtime may compile WebAssembly from bytes it was handed (Workers refuse). */
export function canCompileWasm(): boolean {
  if (nativeWorks === undefined) {
    // The smallest module: magic and version only.
    try { new WasmModule(Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0])); nativeWorks = true; } catch { nativeWorks = false; }
  }
  return nativeWorks;
}
function instantiate(wasm: Uint8Array, env: Record<string, unknown>, engine: WasmEngine): Record<string, any> {
  const useNative = engine === 'native' || (engine === 'auto' && canCompileWasm());
  if (useNative) return new WebAssembly.Instance(moduleFor(wasm), { env } as WebAssembly.Imports).exports as Record<string, any>;
  return interpret(wasm, env);
}

/**
 * A program run with a profiled build of it (src/bot/profile.ts), which charges the same steps at the same places and
 * also says what they are for, so that steps can be counted by source line. Only the built-in engine runs one.
 */
export interface ProfiledRun {
  /** The profiled build, run in place of the program. */
  wasm: Uint8Array;
  /** Its exports, once it has started. */
  attach(exports: Record<string, unknown>): void;
  /** `n` steps for what `id` says (meter.ts ProfileBuild), in a run. */
  count(n: number, id: number): void;
  /** `n` steps charged by a host call, in a run. */
  charge(n: number): void;
  begin(): void;
  end(steps: number, budget: number, trap?: string): void;
}
/** Gives the profiled run of a program, or null to run it as it is. */
export type Profiler = (wasm: Uint8Array, host: HostCalls) => ProfiledRun | null;
let profiler: Profiler | null = null;
/** Profile programs started from now on, as `p` says (null: none); returns the profiler it replaces. */
export function setProfiler(p: Profiler | null): Profiler | null { const old = profiler; profiler = p; return old; }

export interface InstanceOptions {
  /** Steps one call into the program may spend, counting library code, before it is stopped for good. */
  runawaySteps?: number;
  /** The engine to run it on; by default the one `setWasmEngine` chose. */
  engine?: WasmEngine;
}

/**
 * One running program with its own 64 KB memory. Nothing the program does throws out of this
 * class: a program that fails while starting, or that runs away inside library code (which
 * cannot be interrupted safely), is marked dead and never runs again.
 */
export class BotInstance {
  /** Why this program will never run again, if so. */
  dead: string | null = null;
  /** The agent's line its start-up code failed on, when that is why it is dead and the line is known (the built-in
   *  engine only: the interpreter's frames are gone with the instance it could not make). */
  deadAt?: StopAt;
  private reported = false;
  private steps = 0;
  private limit = 0;
  private debt = 0;
  private counting = true;
  private all = 0; // every step since the host last called in, library code included
  /** Where the program was when its steps first ran out in this run, if that was inside a call (library code or a
   *  host call that charges steps): the run stops only at its next step of its own, which may be on another line. */
  private over: Error | number[] | null = null;
  private cap: number;
  private exports: Record<string, any> = {};
  private prof: ProfiledRun | null = null;
  /** The engine this program runs on: `native` or `interp`. */
  readonly engine: 'native' | 'interp';

  constructor(readonly wasm: Uint8Array, makeHost: (inst: BotInstance) => HostCalls, private entry = 'tick', opts: InstanceOptions = {}) {
    this.cap = opts.runawaySteps ?? RULES.runawaySteps;
    const engine = opts.engine ?? defaultEngine;
    this.engine = engine === 'native' || (engine === 'auto' && canCompileWasm()) ? 'native' : 'interp';
    const host = makeHost(this);
    const prof = (this.prof = this.engine === 'native' && profiler ? profiler(wasm, host) : null);
    const count = (n: number): number => {
      const k = n > 0 ? n : 1;
      this.all += k;
      if (this.all > this.cap) throw new Runaway();
      return k;
    };
    const env = new Proxy({} as Record<string, unknown>, {
      get: (_t, k: string) => {
        // A profiled build's meters take what the steps are for; a normal run's are left as they were, as fast.
        if (k === '__meter' && prof) return (n: number, id: number) => {
          if (n === DEPTH_SIGNAL) throw new DepthExceeded();
          const c = count(n);
          if (!this.counting) return;
          this.steps += c;
          prof.count(c, id);
          if (this.steps > this.limit) throw new BudgetExceeded();
        };
        if (k === '__meterSoft' && prof) return (n: number, id: number) => {
          const c = count(n);
          if (!this.counting) return;
          this.steps += c;
          prof.count(c, id);
          if (this.steps > this.limit && !this.over) this.over = this.here();
        };
        if (k === '__meter') return (n: number) => {
          if (n === DEPTH_SIGNAL) throw new DepthExceeded();
          const c = count(n);
          if (!this.counting) return;
          this.steps += c;
          if (this.steps > this.limit) throw new BudgetExceeded();
        };
        if (k === '__meterSoft') return (n: number) => {
          const c = count(n);
          if (!this.counting) return;
          this.steps += c;
          if (this.steps > this.limit && !this.over) this.over = this.here();
        };
        if (k === 'abort') return () => { throw new WebAssembly.RuntimeError('abort'); };
        return host[k];
      },
      has: () => true,
    });
    this.limit = START_BUDGET;
    try {
      this.exports = instantiate(prof ? prof.wasm : wasm, env, this.engine);
      prof?.attach(this.exports);
    } catch (e) {
      this.dead = `start-up code failed: ${why(e)}`;
      this.deadAt = this.stopAt(e, null);
      return;
    }
    // Set the heap up now, so the first allocation in a tick is not charged for it.
    this.uncharged(() => { this.exports.__new?.(1, 1); this.exports.__collect?.(); });
    this.steps = 0;
  }

  /** Run library housekeeping without charging for it. Only running away is fatal; other failures show up as traps later. */
  private uncharged(fn: () => void): void {
    this.counting = false;
    this.enter();
    try { fn(); } catch (e) { if (e instanceof Runaway || e instanceof DepthExceeded) this.dead = why(e); }
    this.counting = true;
  }
  private enter(): void {
    this.all = 0;
    const sp = this.exports.__sp as WebAssembly.Global | undefined;
    if (sp) sp.value = 0;
  }

  /** Charge extra steps from a host call (for example path-finding). */
  charge(n: number): void {
    this.steps += n;
    if (this.prof && this.counting) this.prof.charge(n);
    if (this.steps > this.limit && this.counting && !this.over) this.over = this.here();
  }

  /** Where the program is now, to be named later: a stack trace, or the interpreter's frames. Only taken when the
   *  steps run out inside a call, at most once a run. */
  private here(): Error | number[] {
    if (this.engine === 'interp') return this.places();
    const keep = Error.stackTraceLimit;
    Error.stackTraceLimit = 64; // library code can be called deep below the agent's line
    try { return new Error(); } finally { Error.stackTraceLimit = keep; }
  }
  /** The places in the program on the stack (innermost first) where `e` was thrown, or now. */
  private places(e?: unknown): number[] {
    if (this.engine === 'interp') return (this.exports as Record<symbol, (e?: unknown) => number[]>)[PLACES]?.(e) ?? [];
    return errorOffsets(e);
  }
  /** The agent's line a run stopped on, from where it was when its steps ran out in a call (`over`) or where it
   *  threw; undefined if no line is known. */
  private stopAt(thrown: unknown, over: Error | number[] | null): StopAt | undefined {
    const t = linesOf(this.prof?.wasm ?? this.wasm);
    if (!t) return undefined;
    const line = firstLine(t, Array.isArray(over) ? over : this.places(over ?? thrown));
    return line ? (over ? { line, inCall: true } : { line }) : undefined;
  }
  stepsLeft(): number { return Math.max(0, this.limit - this.steps); }

  /** `at`: the agent's line the run stopped on, when it trapped or ran out of steps and the line is known. */
  runTick(budget: number, ...args: number[]): { steps: number; trap?: string; at?: StopAt } {
    if (this.dead) {
      if (this.reported) return { steps: 0 };
      this.reported = true;
      return { steps: 0, trap: `stopped for good: ${this.dead}` };
    }
    if (this.debt >= budget) { this.debt -= budget; return { steps: 0, trap: 'budget' }; }
    this.limit = budget - this.debt;
    this.steps = 0;
    this.over = null;
    this.enter();
    this.prof?.begin();
    let trap: string | undefined, at: StopAt | undefined;
    try {
      this.exports[this.entry](...args);
    } catch (e) {
      if (e instanceof BudgetExceeded) trap = 'budget';
      else if (e instanceof Runaway) this.dead = why(e);
      else trap = 'trap: ' + why(e);
      // Out of steps: where they ran out, if that was in a call. Any other stop: where it was thrown.
      at = this.stopAt(e, e instanceof BudgetExceeded ? this.over : null);
    }
    const used = this.steps;
    this.prof?.end(used, budget, trap);
    this.debt = Math.max(0, used - this.limit);
    // Free what the tick left unreachable. Not charged.
    if (!this.dead) this.uncharged(() => { this.exports.__collect?.(); });
    if (this.dead) { this.reported = true; return { steps: used, trap: `stopped for good: ${this.dead}`, ...(at ? { at } : {}) }; }
    return trap ? { steps: used, trap, ...(at ? { at } : {}) } : { steps: used };
  }

  /** The program's own module-level variables, by name, as decimal text. */
  globals(): [string, string][] {
    return this.allGlobals().filter(([name]) => name.startsWith('bot/')).map(([name, v]) => [name.slice(4), v]);
  }
  /** Every global in the program, the library's included. */
  allGlobals(): [string, string][] {
    const out: [string, string][] = [];
    for (const [name, g] of Object.entries(this.exports)) if (name.startsWith('g:')) out.push([name.slice(2), String((g as WebAssembly.Global).value)]);
    return out;
  }

  /** A copy of this program's state, for `load` on another instance of the same program. */
  save(): InstanceSave {
    const globals: [string, number | bigint][] = [];
    for (const [name, g] of Object.entries(this.exports)) if (name.startsWith('g:')) globals.push([name, (g as WebAssembly.Global).value]);
    return { memory: this.memory().slice(), globals, dead: this.dead, reported: this.reported, debt: this.debt };
  }
  /** Take on the state `save` returned from another instance of the same program. False if this instance has no
   *  exports to write into (its own start-up failed) while the saved one had. */
  load(s: InstanceSave): boolean {
    if (this.exports.memory) (this.memory()).set(s.memory);
    else if (!s.dead) return false;
    for (const [name, v] of s.globals) {
      const g = this.exports[name] as WebAssembly.Global | undefined;
      if (!g) return false;
      if (g.value !== v) try { g.value = v; } catch { return false; } // an immutable global that differs: not the same program
    }
    this.dead = s.dead; this.reported = s.reported; this.debt = s.debt;
    return true;
  }

  memory(): Uint8Array { return this.exports.memory ? new Uint8Array((this.exports.memory as WebAssembly.Memory).buffer) : new Uint8Array(65536); }

  readBytes(ptr: number, len: number): Uint8Array {
    const m = this.memory();
    ptr >>>= 0; len >>>= 0;
    if (ptr + len > m.length) return new Uint8Array(0);
    return m.slice(ptr, ptr + len);
  }

  /** Copy bytes into the program's memory at ptr; false (nothing written) if they do not fit. */
  writeBytes(ptr: number, bytes: Uint8Array): boolean {
    const m = this.memory();
    ptr >>>= 0;
    if (ptr + bytes.length > m.length) return false;
    m.set(bytes, ptr);
    return true;
  }

  /** Read an AssemblyScript string (UTF-16, byte length stored just before the pointer). */
  readString(ptr: number): string {
    const m = this.memory();
    ptr >>>= 0;
    if (ptr < 4 || ptr > m.length) return '';
    const len = Math.min(new DataView(m.buffer).getUint32(ptr - 4, true), m.length - ptr, 2048);
    return new TextDecoder('utf-16le').decode(m.subarray(ptr, ptr + (len & ~1)));
  }
}
