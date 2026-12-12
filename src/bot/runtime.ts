export type HostFn = (...args: number[]) => number | void;
export type HostCalls = Record<string, HostFn>;

class BudgetExceeded extends Error {}

const moduleCache = new WeakMap<Uint8Array, WebAssembly.Module>();
export function moduleFor(wasm: Uint8Array): WebAssembly.Module {
  let m = moduleCache.get(wasm);
  if (!m) { m = new WebAssembly.Module(wasm as BufferSource); moduleCache.set(wasm, m); }
  return m;
}

export const START_BUDGET = 1_000_000;

/** One running program with its own 64 KB memory. */
export class BotInstance {
  private steps = 0;
  private limit = 0;
  private debt = 0;
  private counting = true;
  private exports: Record<string, any>;

  constructor(wasm: Uint8Array, makeHost: (inst: BotInstance) => HostCalls, private entry = 'tick') {
    const host = makeHost(this);
    const env = new Proxy({} as Record<string, unknown>, {
      get: (_t, k: string) => {
        if (k === '__meter') return (n: number) => {
          if (!this.counting) return;
          this.steps += n > 0 ? n : 1;
          if (this.steps > this.limit) throw new BudgetExceeded();
        };
        if (k === '__meterSoft') return (n: number) => { if (this.counting) this.steps += n > 0 ? n : 1; };
        if (k === 'abort') return () => { throw new WebAssembly.RuntimeError('abort'); };
        return host[k];
      },
      has: () => true,
    });
    this.limit = START_BUDGET;
    const instance = new WebAssembly.Instance(moduleFor(wasm), { env } as WebAssembly.Imports);
    this.exports = instance.exports as Record<string, any>;
    // Set the heap up now, so the first allocation in a tick is not charged for it.
    this.counting = false;
    try { this.exports.__new?.(1, 1); this.exports.__collect?.(); } catch { /* shows up as traps later */ }
    this.counting = true;
    this.steps = 0;
  }

  /** Charge extra steps from a host call (for example path-finding). */
  charge(n: number): void { this.steps += n; }
  stepsLeft(): number { return Math.max(0, this.limit - this.steps); }

  runTick(budget: number, ...args: number[]): { steps: number; trap?: string } {
    if (this.debt >= budget) { this.debt -= budget; return { steps: 0, trap: 'budget' }; }
    this.limit = budget - this.debt;
    this.steps = 0;
    let trap: string | undefined;
    try {
      this.exports[this.entry](...args);
    } catch (e) {
      if (e instanceof BudgetExceeded) trap = 'budget';
      else if (e instanceof RangeError) trap = 'trap: call stack exhausted';
      else trap = 'trap: ' + ((e as Error)?.message ?? String(e));
    }
    const used = this.steps;
    this.debt = Math.max(0, used - this.limit);
    // Free what the tick left unreachable. Not charged.
    this.counting = false;
    try { this.exports.__collect?.(); } catch { /* a broken heap shows up as traps on later ticks */ }
    this.counting = true;
    return trap ? { steps: used, trap } : { steps: used };
  }

  memory(): Uint8Array { return new Uint8Array((this.exports.memory as WebAssembly.Memory).buffer); }

  readBytes(ptr: number, len: number): Uint8Array {
    const m = this.memory();
    ptr >>>= 0; len >>>= 0;
    if (ptr + len > m.length) return new Uint8Array(0);
    return m.slice(ptr, ptr + len);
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
