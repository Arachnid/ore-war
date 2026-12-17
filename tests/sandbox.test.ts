// Things a bot program must not be able to do to the host or the match. From the final review.
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BOT_TARGET, compileProgram, warmCompiler } from '../src/bot/compile';
import { precompileExamples } from '../src/server/precompile';
import { BotInstance } from '../src/bot/runtime';
import { addDesign, open, world } from './helpers';

async function build(source: string): Promise<Uint8Array> {
  const r = await compileProgram(source);
  if (!r.ok) throw new Error(r.errors);
  return r.wasm;
}
const stub = (over: Record<string, (...a: number[]) => number | void> = {}) => () =>
  new Proxy(over, { get: (t, k: string) => t[k] ?? (() => 0), has: () => true });

// Overwrites the memory manager's bookkeeping, so the collector never finishes.
const CORRUPT = `export function tick(): void {
  const o = new StaticArray<i32>(4);
  const hdr = changetype<usize>(o) - 16;
  if ((load<usize>(hdr) & 3) == 0) store<usize>(hdr, 0);
}`;

describe('sandbox: runaway library code', () => {
  it('a program that corrupts its own heap is stopped for good, and the host carries on', async () => {
    const bot = new BotInstance(await build(CORRUPT), stub(), 'tick', { runawaySteps: 200_000 });
    const results = [bot.runTick(2000), bot.runTick(2000), bot.runTick(2000), bot.runTick(2000)];
    expect(bot.dead).toMatch(/runaway/);
    expect(results.some((r) => /runaway/.test(r.trap ?? ''))).toBe(true);
    expect(bot.runTick(2000)).toEqual({ steps: 0 }); // reported once, then silent
    expect(bot.memory().length).toBe(65536);
  });

  it('in a match, only that bot stops', async () => {
    const m = world(open(16, 16), { rules: { runawaySteps: 200_000 } });
    const bad = await addDesign(m, 0, CORRUPT);
    const good = await addDesign(m, 0, `let n: i32 = 0; export function tick(): void { n++; logi(1, n); }`);
    const a = m.spawn(0, bad, 5, 5), b = m.spawn(0, good, 7, 7);
    const traps: string[] = [];
    let lastLog = '';
    for (let i = 0; i < 12; i++) {
      const rec = m.tick();
      for (const [id, t] of rec.traps) if (id === a.id) traps.push(t);
      for (const [id, text] of rec.logs) if (id === b.id) lastLog = text;
    }
    expect(traps.filter((t) => /runaway/.test(t)).length).toBe(1);
    expect(lastLog).toBe('1: 12');
    expect(m.unit(a.id)).toBeDefined();
  });
});

describe('sandbox: start-up code that only fails in a real match', () => {
  // Fine when checked at save time (host calls answer 0), too big on a real map.
  const TABLE = `const cells = mapW() * mapH();
const seen = new StaticArray<i32>(cells * 8);
export function tick(): void { seen[0] = 1; }`;
  const SPIN = `let n = mapW();
while (n > 0) { n = mapW(); }
export function tick(): void {}`;

  it('the bot is built but does not run; the match goes on', async () => {
    const m = world(open(100, 100));
    for (const src of [TABLE, SPIN]) {
      const id = await addDesign(m, 0, src);
      expect(m.apply([{ t: 'build', faction: 0, designId: id }])[0].ok).toBe(true);
    }
    const traps: string[] = [];
    for (let i = 0; i < 60; i++) for (const [, t] of m.tick().traps) traps.push(t);
    expect(m.state.units.filter((u) => u.kind === 'bot').length).toBe(2);
    expect(traps.filter((t) => /start-up/.test(t)).length).toBe(2);
    expect(m.state.factions[0].queue.length).toBe(0);
  });

  it('as a base program it is refused with a reason and the old program keeps running', async () => {
    const m = world(open(16, 16));
    const ok = await addDesign(m, 0, `export function tick(): void { logi(7, 7); }`, {}, 'base');
    const bad = await addDesign(m, 0, SPIN, {}, 'base');
    expect(m.apply([{ t: 'baseProgram', faction: 0, designId: ok }])[0].ok).toBe(true);
    const r = m.apply([{ t: 'baseProgram', faction: 0, designId: bad }])[0];
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/start-up/);
    const base = m.unit(m.state.factions[0].baseId)!;
    expect(base.programDesign).toBe(ok);
    expect(m.tick().logs).toContainEqual([base.id, '7: 7']);
  });

  it('a reflash with such a program is refused and the bot keeps its program', async () => {
    const m = world(open(16, 16));
    const ok = await addDesign(m, 0, `export function tick(): void {}`);
    const bad = await addDesign(m, 0, SPIN);
    const base = m.unit(m.state.factions[0].baseId)!;
    const bot = m.spawn(0, ok, base.x + 1, base.y);
    const r = m.apply([{ t: 'reflash', faction: 0, unitId: bot.id, designId: bad }])[0];
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/start-up/);
    expect(bot.programDesign).toBe(ok);
  });
});

describe('sandbox: call depth', () => {
  const at = (depth: number, fn: () => unknown): unknown => (depth === 0 ? fn() : at(depth - 1, fn));

  it('endless recursion stops at the same step whatever the host stack looks like', async () => {
    const wasm = await build(`function f(): void { f(); }\nexport function tick(): void { f(); }`);
    const outcomes = [0, 1000, 3000].map((depth) => JSON.stringify(at(depth, () => new BotInstance(wasm, stub()).runTick(20000))));
    expect(new Set(outcomes).size).toBe(1);
    expect(JSON.parse(outcomes[0]).trap).toBe('trap: call depth');
  });

  it('ordinary recursion still works, tick after tick', async () => {
    const wasm = await build(`function fib(n: i32): i32 { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
function deep(n: i32): i32 { return n == 0 ? 0 : 1 + deep(n - 1); }
export function tick(): void { logi(fib(12), deep(500)); }`);
    const out: number[][] = [];
    const bot = new BotInstance(wasm, stub({ logi: (a, b) => { out.push([a, b]); } }));
    expect(bot.runTick(20000).trap).toBeUndefined();
    expect(bot.runTick(20000).trap).toBeUndefined();
    expect(out).toEqual([[144, 500], [144, 500]]);
  });

  it('a trap deep in recursion does not leave the next tick short of depth', async () => {
    const wasm = await build(`let n: i32 = 0;
function down(k: i32): i32 { if (k == 0) { if (n == 1) unreachable(); return 0; } return 1 + down(k - 1); }
export function tick(): void { n++; logi(n, down(1500)); }`);
    const out: number[][] = [];
    const bot = new BotInstance(wasm, stub({ logi: (a, b) => { out.push([a, b]); } }));
    expect(bot.runTick(20000).trap).toMatch(/unreachable/);
    expect(bot.runTick(20000).trap).toBeUndefined();
    expect(out).toEqual([[2, 1500]]);
  });
});

describe('module-level variables can be read from outside', () => {
  it('lists the program\'s own variables by name with their current values', async () => {
    const wasm = await build(`let nonce: i32 = 7; let big: i64 = 5000000000; let ratio: f64 = 0.5; const KEY: u32 = 0xdeadbeef;
export function tick(): void { nonce += 1; big += 1; ratio += 0.25; logi(KEY, 0); }`);
    const bot = new BotInstance(wasm, stub());
    bot.runTick(2000);
    const g = new Map(bot.globals());
    expect(g.get('nonce')).toBe('8');
    expect(g.get('big')).toBe('5000000001');
    expect(g.get("ratio")).toBe("0.75");
    expect([...g.keys()].some((k) => k.startsWith('~'))).toBe(false);
  });
});

describe('sandbox: the compiler', () => {
  const FINE = `export function tick(): void { move(N); }`;

  it('source that crashes the compiler is rejected, and the next compile works', async () => {
    const r = await compileProgram(`class Box<T> { v: T; }
function g<T>(d: i32): i32 { return d > 100000 ? 0 : g<Box<T>>(d + 1); }
export function tick(): void { move(g<i32>(0)); }`);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toMatch(/compiler/i);
    expect((await compileProgram(FINE + ' // after a crash')).ok).toBe(true);
  }, 60_000);

  it('the compiler can be loaded ahead of the first compile, and again after it was stopped', async () => {
    expect(await warmCompiler()).toBe(true);
    expect(await warmCompiler()).toBe(true);
    expect((await compileProgram(FINE + ' // after warming')).ok).toBe(true);
    // A timeout stops the worker. Loading its replacement is not counted against the next program's time:
    // warming and compiling at once both wait for the one load.
    let src = '@inline function b0(x: i32): i32 { return x + 1; }\n';
    for (let i = 1; i <= 18; i++) src += `@inline function b${i}(x: i32): i32 { return b${i - 1}(b${i - 1}(x)); }\n`;
    expect((await compileProgram(src + 'export function tick(): void { move(b18(posX())); }', undefined, { timeoutMs: 1000 })).ok).toBe(false);
    const [warm, r] = await Promise.all([warmCompiler(), compileProgram(FINE + ' // while warming')]);
    expect(warm).toBe(true);
    expect(r.ok).toBe(true);
  }, 60_000);

  it('compiler output kept on disk is used in place of the compiler, and is only written when asked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ore-war-compile-'));
    const before = { dir: process.env.ORE_WAR_COMPILE_CACHE, write: process.env.ORE_WAR_COMPILE_CACHE_WRITE };
    const wasmOf = async (source: string, target = BOT_TARGET) => { const r = await compileProgram(source, target); if (!r.ok) throw new Error(r.errors); return [...r.wasm]; };
    try {
      process.env.ORE_WAR_COMPILE_CACHE = dir;
      delete process.env.ORE_WAR_COMPILE_CACHE_WRITE;
      const one = await wasmOf('// disk one\nexport function tick(): void { move(N); }');
      expect(readdirSync(dir)).toEqual([]); // read-only without the write switch

      process.env.ORE_WAR_COMPILE_CACHE_WRITE = '1';
      const two = await wasmOf('// disk two\nexport function tick(): void { move(E); move(S); }');
      // The program, and its source map beside it.
      expect(readdirSync(dir)).toEqual([expect.stringMatching(/^[0-9a-f]{64}\.map$/), expect.stringMatching(/^[0-9a-f]{64}\.wasm$/)]);
      const file = readdirSync(dir)[1];
      expect(two).not.toEqual(one);

      // The same text to compile, reached by another route (its first line moved into the prelude), so that this
      // process's own memory of it is not what answers: the file is.
      const moved = { ...BOT_TARGET, prelude: BOT_TARGET.prelude + '\n// disk two' };
      expect(await wasmOf('export function tick(): void { move(E); move(S); }', moved)).toEqual(two);
      // Proof it was read, not compiled again: put other output under that name, and that is what comes back,
      // metered and checked like any other.
      const moved3 = { ...BOT_TARGET, prelude: BOT_TARGET.prelude + '\n// disk three' };
      await wasmOf('export function tick(): void {\n move(W); }', moved3);
      const other = readdirSync(dir).find((f) => f !== file && f.endsWith('.wasm'))!;
      copyFileSync(join(dir, file), join(dir, other));
      const moved3b = { ...BOT_TARGET, prelude: BOT_TARGET.prelude + '\n// disk three\nexport function tick(): void {' };
      expect(await wasmOf(' move(W); }', moved3b)).toEqual(two);

      // Lines come from the source map kept beside the program; without it the program is the same, its lines
      // unknown. The same text each time, split elsewhere, so that the file answers.
      const lines = async (source: string, prelude = '') => { const r = await compileProgram(source, { ...BOT_TARGET, prelude: BOT_TARGET.prelude + prelude }); return r.ok ? r.lines : 'failed'; };
      expect(await lines('export function tick(): void {\n move(N);\n move(N); }')).not.toBeNull();
      expect(await lines(' move(N);\n move(N); }', '\nexport function tick(): void {')).not.toBeNull();
      for (const f of readdirSync(dir)) if (f.endsWith('.map')) rmSync(join(dir, f));
      expect(await lines(' move(N); }', '\nexport function tick(): void {\n move(N);')).toBeNull();

      // The examples, as the runner's image is built with them.
      const n = await precompileExamples();
      expect(n).toBeGreaterThanOrEqual(2 + 5);
      await expect(precompileExamples({})).rejects.toThrow(/ORE_WAR_COMPILE_CACHE/);
    } finally {
      for (const [k, v] of [['ORE_WAR_COMPILE_CACHE', before.dir], ['ORE_WAR_COMPILE_CACHE_WRITE', before.write]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('source that keeps the compiler busy too long is rejected, and the next compile works', async () => {
    let src = '@inline function a0(x: i32): i32 { return x + 1; }\n';
    for (let i = 1; i <= 18; i++) src += `@inline function a${i}(x: i32): i32 { return a${i - 1}(a${i - 1}(x)); }\n`;
    src += `export function tick(): void { move(a18(posX())); }`;
    const started = Date.now();
    const r = await compileProgram(src, undefined, { timeoutMs: 3000 });
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toMatch(/took longer than 3 s/);
    expect((await compileProgram(FINE + ' // after a timeout')).ok).toBe(true);
  }, 60_000);
});

describe('compile errors an agent can act on', () => {
  it('a name the arena already uses is explained briefly', async () => {
    const r = await compileProgram(`const W = mapW();\nexport function tick(): void { move(W); }`);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toMatch(/Duplicate identifier 'W'/);
    expect(r.errors).toMatch(/already defines/);
    expect(r.errors.length).toBeLessThan(900);
  });
});
