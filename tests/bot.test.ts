import { describe, it, expect } from 'vitest';
import { compileProgram } from '../src/bot/compile';
import { BotInstance } from '../src/bot/runtime';

async function build(source: string): Promise<Uint8Array> {
  const r = await compileProgram(source);
  if (!r.ok) throw new Error(r.errors);
  return r.wasm;
}
const stub = (over: Record<string, (...a: number[]) => number | void> = {}) => () =>
  new Proxy(over, { get: (t, k: string) => t[k] ?? (() => 0), has: () => true });

describe('bot toolchain', () => {
  it('calls host functions with the program\'s arguments', async () => {
    const wasm = await build(`export function tick(): void { move(E); }`);
    const calls: number[] = [];
    const bot = new BotInstance(wasm, stub({ move: (d) => { calls.push(d); return 1; } }));
    const r = bot.runTick(1000);
    expect(r.trap).toBeUndefined();
    expect(calls).toEqual([1]);
    expect(r.steps).toBeGreaterThan(0);
  });

  it('keeps globals between ticks', async () => {
    const wasm = await build(`let n: i32 = 0; export function tick(): void { n++; listen(n); }`);
    const seen: number[] = [];
    const bot = new BotInstance(wasm, stub({ listen: (c) => { seen.push(c); } }));
    bot.runTick(1000); bot.runTick(1000); bot.runTick(1000);
    expect(seen).toEqual([1, 2, 3]);
  });

  it('cuts off an endless loop at the budget and runs again next tick', async () => {
    const wasm = await build(`let n: i32 = 0; export function tick(): void { n++; listen(n); if (n == 1) { while (true) {} } }`);
    const seen: number[] = [];
    const bot = new BotInstance(wasm, stub({ listen: (c) => { seen.push(c); } }));
    const r1 = bot.runTick(500);
    expect(r1.trap).toBe('budget');
    expect(r1.steps).toBeGreaterThanOrEqual(500);
    expect(r1.steps).toBeLessThan(600);
    const r2 = bot.runTick(500);
    expect(r2.trap).toBeUndefined();
    expect(seen).toEqual([1, 2]);
  });

  it('cuts off endless recursion', async () => {
    const wasm = await build(`function f(n: i32): i32 { return f(n + 1) + 1; } export function tick(): void { listen(f(0)); }`);
    const bot = new BotInstance(wasm, stub());
    expect(bot.runTick(2000).trap).toBe('budget');
    expect(bot.runTick(2000).trap).toBe('budget');
  });

  it('survives a program that allocates every tick', async () => {
    const wasm = await build(`export function tick(): void { const a = new Array<i32>(200); a[3] = now(); listen(a[3]); }`);
    const bot = new BotInstance(wasm, stub({ now: () => 7 }));
    for (let i = 0; i < 1000; i++) {
      const r = bot.runTick(5000);
      if (r.trap) throw new Error(`tick ${i}: ${r.trap}`);
    }
  });

  it('traps on allocating past 64 KB and still runs the next tick', async () => {
    const wasm = await build(`let n: i32 = 0; export function tick(): void { n++; if (n == 1) { const a = new StaticArray<u8>(100000); a[0] = 1; } listen(n); }`);
    const seen: number[] = [];
    const bot = new BotInstance(wasm, stub({ listen: (c) => { seen.push(c); } }));
    expect(bot.runTick(100000).trap).toMatch(/^trap/);
    expect(bot.runTick(100000).trap).toBeUndefined();
    expect(seen).toEqual([2]);
    expect(bot.memory().length).toBe(65536);
  });

  it('charges library work it cannot interrupt, cuts the program off after it, and carries the overspend as debt', async () => {
    // fill() is library code: charged by length, never interrupted. 20000 bytes far exceeds a 300-step budget.
    const wasm = await build(`const a = new StaticArray<u8>(20000); let n: i32 = 0; export function tick(): void { n++; if (n == 1) a.fill(1); listen(n); }`);
    const seen: number[] = [];
    const bot = new BotInstance(wasm, stub({ listen: (c) => { seen.push(c); } }));
    const r1 = bot.runTick(300);
    expect(r1.trap).toBe('budget');
    expect(r1.steps).toBeGreaterThan(1000);
    expect(bot.memory().filter((b) => b === 1).length).toBeGreaterThanOrEqual(20000); // the fill itself completed
    const r2 = bot.runTick(300);
    expect(r2).toEqual({ steps: 0, trap: 'budget' }); // still paying off the debt
    let ticks = 2;
    while (seen.length === 0 && ticks < 200) { bot.runTick(300); ticks++; }
    expect(seen).toEqual([2]);
    expect(ticks).toBeGreaterThan(Math.floor(r1.steps / 300));
  });

  it('gives the same step count for the same program and inputs', async () => {
    const src = `export function tick(): void { let s = 0; for (let i = 0; i < 37; i++) s += i * now(); listen(s); }`;
    const a = new BotInstance(await build(src), stub({ now: () => 3 }));
    const b = new BotInstance(await build(src), stub({ now: () => 3 }));
    expect(a.runTick(5000).steps).toBe(b.runTick(5000).steps);
  });

  it('charges more steps for more work', async () => {
    const mk = (n: number) => `export function tick(): void { let s = 0; for (let i = 0; i < ${n}; i++) s += i; listen(s); }`;
    const a = new BotInstance(await build(mk(10)), stub()).runTick(100000).steps;
    const b = new BotInstance(await build(mk(1000)), stub()).runTick(100000).steps;
    expect(b).toBeGreaterThan(a * 20);
  });

  it('reads strings and bytes out of bot memory', async () => {
    const wasm = await build(`export function tick(): void { log("héllo " + now().toString()); }`);
    let got = '';
    const bot: BotInstance = new BotInstance(wasm, (inst) => ({ now: () => 42, log: (p: number) => { got = inst.readString(p); } }) as any);
    bot.runTick(5000);
    expect(got).toBe('héllo 42');
  });

  it('rejects source with no tick export', async () => {
    const r = await compileProgram(`export function go(): void {}`);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toMatch(/export function tick\(\): void/);
  });

  it('rejects source that needs an unsupported import, naming it', async () => {
    const r = await compileProgram(`export function tick(): void { listen(<i32>(Math.random() * 8)); }`);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toMatch(/seed|random/i);
    const d = await compileProgram(`export function tick(): void { listen(<i32>Date.now()); }`);
    expect(d.ok).toBe(false);
    if (!d.ok) expect(d.errors).toMatch(/Date\.now/);
  });

  it('reports compile errors with the agent\'s own line numbers', async () => {
    const r = await compileProgram(`export function tick(): void {\n  const x: i32 = 1;\n  nosuch(x);\n}`);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toMatch(/nosuch/);
      expect(r.errors).toMatch(/bot\.ts\(3,/);
    }
  });

  it('rejects a program whose start-up never finishes', async () => {
    const r = await compileProgram(`function spin(): i32 { while (true) {} return 1; } const x: i32 = spin(); export function tick(): void { listen(x); }`);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toMatch(/start-up/);
  });
});
