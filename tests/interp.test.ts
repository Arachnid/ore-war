// The WebAssembly interpreter (src/bot/interp.ts) must behave exactly as the built-in engine does: the same
// values, the same traps with the same messages, the same step counts, and the same matches. Every test here runs
// the same thing on both engines and compares.
import binaryen from 'binaryen';
import { describe, expect, it } from 'vitest';
import { compileProgram } from '../src/bot/compile';
import { interpret, MAX_FRAMES } from '../src/bot/interp';
import { BotInstance, canCompileWasm, setWasmEngine, wasmEngine } from '../src/bot/runtime';
import { runMatch } from '../src/harness/match';
import { ScriptedAgent } from '../src/harness/scripted';
import { b64decode, type Replay } from '../src/replay/format';
import { parseReplay } from '../src/replay/reader';
import { Resim } from '../src/replay/resim';
import { loadMap } from '../src/sim/map';
import { Match } from '../src/sim/sim';
import { stateHash } from '../src/sim/hash';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MapFile } from '../src/sim/types';

function wat(text: string): Uint8Array {
  const m = binaryen.parseText(text);
  m.setFeatures(binaryen.Features.All);
  const bin = m.emitBinary();
  m.dispose();
  return bin;
}
const native = (bin: Uint8Array, env: Record<string, unknown> = {}) =>
  new WebAssembly.Instance(new WebAssembly.Module(bin as BufferSource), { env } as WebAssembly.Imports).exports as Record<string, any>;
const interp = (bin: Uint8Array, env: Record<string, unknown> = {}) => interpret(bin, env) as Record<string, any>;

/** What calling f gives: its value, or the kind and message of what it threw. */
function outcome(f: () => unknown): unknown {
  try {
    const v = f();
    if (typeof v === 'number' && Number.isNaN(v)) return 'NaN';
    if (Object.is(v, -0)) return '-0';
    return v;
  } catch (e) {
    return `${(e as Error).constructor.name}: ${(e as Error).message}`;
  }
}

const I32 = [0, 1, -1, 2, -2, 7, 31, 32, 33, 0x7fffffff, -0x80000000, 12345, -98765, 0x55555555, 0x0f0f0000];
const I64 = [0n, 1n, -1n, 2n, 7n, 63n, 64n, 65n, 2n ** 63n - 1n, -(2n ** 63n), 123456789012345n, -5n, 0x80000000n, 2n ** 53n + 1n, -(2n ** 60n) - 3n];
const F = [0, -0, 1, -1, 0.5, 1.5, 2.5, -2.5, 3.7, -3.7, NaN, Infinity, -Infinity, 3.4e38, 1e-45, 2147483647.5, 2147483648, -2147483648.9, -2147483649,
  4294967295.5, 4294967296, 1e10, 16777217, 9007199254740993, 9.223372036854776e18, -9.223372036854776e18, 1.8446744073709552e19, -0.9];
const VALUES: Record<string, unknown[]> = { i32: I32, i64: I64, f32: F, f64: F };

const BIN_INT = ['add', 'sub', 'mul', 'div_s', 'div_u', 'rem_s', 'rem_u', 'and', 'or', 'xor', 'shl', 'shr_s', 'shr_u', 'rotl', 'rotr'];
const CMP_INT = ['eq', 'ne', 'lt_s', 'lt_u', 'gt_s', 'gt_u', 'le_s', 'le_u', 'ge_s', 'ge_u'];
const BIN_F = ['add', 'sub', 'mul', 'div', 'min', 'max', 'copysign'];
const CMP_F = ['eq', 'ne', 'lt', 'gt', 'le', 'ge'];
const UN_F = ['abs', 'neg', 'ceil', 'floor', 'trunc', 'nearest', 'sqrt'];

/** [name, params, result, body] for every numeric instruction. */
function numericOps(): [string, string[], string, string][] {
  const ops: [string, string[], string, string][] = [];
  for (const t of ['i32', 'i64']) {
    for (const o of BIN_INT) ops.push([`${t}.${o}`, [t, t], t, `(${t}.${o} (local.get 0) (local.get 1))`]);
    for (const o of CMP_INT) ops.push([`${t}.${o}`, [t, t], 'i32', `(${t}.${o} (local.get 0) (local.get 1))`]);
    for (const o of ['clz', 'ctz', 'popcnt', 'extend8_s', 'extend16_s']) ops.push([`${t}.${o}`, [t], t, `(${t}.${o} (local.get 0))`]);
    ops.push([`${t}.eqz`, [t], 'i32', `(${t}.eqz (local.get 0))`]);
  }
  ops.push(['i64.extend32_s', ['i64'], 'i64', '(i64.extend32_s (local.get 0))']);
  for (const t of ['f32', 'f64']) {
    for (const o of BIN_F) ops.push([`${t}.${o}`, [t, t], t, `(${t}.${o} (local.get 0) (local.get 1))`]);
    for (const o of CMP_F) ops.push([`${t}.${o}`, [t, t], 'i32', `(${t}.${o} (local.get 0) (local.get 1))`]);
    for (const o of UN_F) ops.push([`${t}.${o}`, [t], t, `(${t}.${o} (local.get 0))`]);
  }
  const conv: [string, string, string][] = [
    ['i32.wrap_i64', 'i64', 'i32'], ['i64.extend_i32_s', 'i32', 'i64'], ['i64.extend_i32_u', 'i32', 'i64'],
    ['f32.demote_f64', 'f64', 'f32'], ['f64.promote_f32', 'f32', 'f64'],
    ['i32.reinterpret_f32', 'f32', 'i32'], ['f32.reinterpret_i32', 'i32', 'f32'], ['i64.reinterpret_f64', 'f64', 'i64'], ['f64.reinterpret_i64', 'i64', 'f64'],
  ];
  for (const it of ['i32', 'i64']) for (const ft of ['f32', 'f64']) for (const s of ['s', 'u']) {
    conv.push([`${it}.trunc_${ft}_${s}`, ft, it], [`${it}.trunc_sat_${ft}_${s}`, ft, it], [`${ft}.convert_${it}_${s}`, it, ft]);
  }
  for (const [name, from, to] of conv) ops.push([name, [from], to, `(${name} (local.get 0))`]);
  return ops;
}

describe('the interpreter matches the built-in engine', () => {
  const ops = numericOps();
  const text = '(module ' + ops.map(([name, params, result, body], i) =>
    `(func (export "f${i}") ${params.map((p) => `(param ${p})`).join(' ')} (result ${result}) ${body})`).join(' ') + ')';
  const bin = wat(text);
  const a = native(bin), b = interp(bin);

  it(`on every numeric instruction (${ops.length}) and awkward inputs`, () => {
    let compared = 0;
    const differ: string[] = [];
    ops.forEach(([name, params], i) => {
      const inputs = params.length === 1 ? VALUES[params[0]].map((x) => [x]) : VALUES[params[0]].flatMap((x) => VALUES[params[1]].map((y) => [x, y]));
      for (const args of inputs) {
        const want = outcome(() => a['f' + i](...args)), got = outcome(() => b['f' + i](...args));
        compared++;
        if (!Object.is(want, got) && JSON.stringify(want, (_k, v) => (typeof v === 'bigint' ? v + 'n' : v)) !== JSON.stringify(got, (_k, v) => (typeof v === 'bigint' ? v + 'n' : v)))
          differ.push(`${name}(${args.join(', ')}): native ${String(want)}, interpreter ${String(got)}`);
      }
    });
    expect(differ.slice(0, 20)).toEqual([]);
    expect(compared).toBeGreaterThan(5000);
  });

  it('on memory, globals, control flow, tables, calls and the host', () => {
    const src = `(module
      (import "env" "host" (func $host (param i32 i32) (result i32)))
      (import "env" "say" (func $say (param i32)))
      (memory (export "memory") 1 2)
      (data (i32.const 16) "hello\\01\\02\\03\\04\\05\\06\\07\\08")
      (global $g (export "g") (mut i32) (i32.const 5))
      (global $k (export "k") i64 (i64.const -7))
      (global $c (mut i32) (i32.const 0))
      (table 4 funcref)
      (elem (i32.const 1) $sq $neg)
      (type $un (func (param i32) (result i32)))
      (func $sq (param i32) (result i32) (i32.mul (local.get 0) (local.get 0)))
      (func $neg (param i32) (result i32) (i32.sub (i32.const 0) (local.get 0)))
      (start $init)
      (func $init (global.set $c (i32.const 100)))
      (func (export "c") (result i32) (global.get $c))
      (func (export "ld") (param i32) (result i64)
        (i64.add (i64.add (i64.load offset=1 (local.get 0)) (i64.load8_s (local.get 0)))
                 (i64.add (i64.load16_u offset=2 (local.get 0)) (i64.load32_s offset=3 (local.get 0)))))
      (func (export "ldf") (param i32) (result f64) (f64.add (f64.load (local.get 0)) (f64.promote_f32 (f32.load offset=8 (local.get 0)))))
      (func (export "st") (param i32 i32) (result i32)
        (i32.store8 (local.get 0) (local.get 1)) (i32.store16 offset=1 (local.get 0) (local.get 1))
        (i64.store32 offset=3 (local.get 0) (i64.extend_i32_s (local.get 1)))
        (i32.load (local.get 0)))
      (func (export "ld32") (param i32) (result i32) (i32.load (local.get 0)))
      (func (export "grow") (param i32) (result i32) (memory.grow (local.get 0)))
      (func (export "size") (result i32) (memory.size))
      (func (export "fill") (param i32 i32 i32) (memory.fill (local.get 0) (local.get 1) (local.get 2)))
      (func (export "copy") (param i32 i32 i32) (memory.copy (local.get 0) (local.get 1) (local.get 2)))
      (func (export "ind") (param i32 i32) (result i32) (call_indirect (type $un) (local.get 1) (local.get 0)))
      (func (export "tab") (param i32) (result i32)
        (block $d (block $c2 (block $b (block $a (br_table $a $b $c2 $d (local.get 0)))
          (return (i32.const 10))) (return (i32.const 20))) (return (i32.const 30))) (i32.const 40))
      (func (export "loop") (param i32) (result i32) (local $s i32)
        (block $out (loop $l
          (br_if $out (i32.eqz (local.get 0)))
          (local.set $s (i32.add (local.get $s) (local.get 0)))
          (local.set 0 (i32.sub (local.get 0) (i32.const 1)))
          (br $l)))
        (local.get $s))
      (func (export "ifs") (param i32) (result i32)
        (if (result i32) (local.get 0) (then (i32.const 1)) (else (if (result i32) (i32.const 0) (then (i32.const 2)) (else (i32.const 3))))))
      (func (export "sel") (param i32 i64 i64) (result i64) (select (local.get 1) (local.get 2) (local.get 0)))
      (func (export "mv") (param i32) (result i32)
        (i32.const 3) (local.get 0)
        (block (param i32 i32) (result i32) (i32.sub)))
      (func (export "brv") (param i32) (result i32)
        (block $b (result i32) (i32.const 7) (i32.const 9) (br_if $b (local.get 0)) (drop) (drop) (i32.const 11)))
      (func (export "early") (param i32) (result i32) (if (local.get 0) (then (br 1 (i32.const 5)))) (i32.const 6))
      (func $fact (export "fact") (param i64) (result i64)
        (if (result i64) (i64.le_s (local.get 0) (i64.const 1)) (then (i64.const 1))
          (else (i64.mul (local.get 0) (call $fact (i64.sub (local.get 0) (i64.const 1)))))))
      (func $deep (export "deep") (param i32) (result i32) (i32.add (i32.const 1) (call $deep (local.get 0))))
      (func (export "host") (param i32) (result i32) (call $say (local.get 0)) (call $host (local.get 0) (i32.const 3)))
      (func (export "setg") (param i32) (global.set $g (local.get 0)))
      (func (export "un") (unreachable))
    )`;
    const bin = wat(src);
    const runOn = (make: typeof native) => {
      const said: number[] = [];
      const x = make(bin, { host: (p: number, q: number) => p * 1000 + q, say: (n: number) => { said.push(n); } });
      const out: unknown[] = [];
      const r = (f: () => unknown) => out.push(outcome(f));
      r(() => x.c());
      for (const p of [0, 16, 17, 65535, 65530, 65528, -1]) { r(() => x.ld(p)); r(() => x.ldf(p)); r(() => x.ld32(p)); }
      for (const [p, v] of [[100, -12345], [65532, 1], [65529, 2]]) r(() => x.st(p, v));
      r(() => x.size()); r(() => x.grow(1)); r(() => x.size()); r(() => x.grow(1)); r(() => x.ld32(65536 + 4)); r(() => x.memory.buffer.byteLength);
      r(() => x.fill(200, 0xab, 50)); r(() => x.copy(300, 195, 60)); r(() => x.ld32(310)); r(() => x.copy(130000, 0, 2000)); r(() => x.fill(-1, 0, 1));
      for (const i of [0, 1, 2, 3, 4, -1]) r(() => x.ind(i, 9));
      for (const i of [0, 1, 2, 3, 4, 99, -1]) r(() => x.tab(i));
      r(() => x.loop(100)); r(() => x.ifs(0)); r(() => x.ifs(1));
      r(() => x.sel(0, 1n, 2n)); r(() => x.sel(1, 1n, 2n)); r(() => x.mv(10)); r(() => x.brv(0)); r(() => x.brv(1)); r(() => x.early(0)); r(() => x.early(1));
      r(() => x.fact(20n)); r(() => x.fact(25n));
      r(() => (x.deep(1), 'returned'));
      r(() => x.host(7)); r(() => said.join());
      r(() => x.g.value); r(() => x.setg(42)); r(() => x.g.value); r(() => { x.g.value = 9; return x.g.value; }); r(() => x.k.value); r(() => { x.k.value = 1n; });
      r(() => x.un());
      r(() => [...new Uint8Array(x.memory.buffer, 0, 400)].join());
      return out;
    };
    expect(runOn(interp)).toEqual(runOn(native));
  });

  it('on the rarer instructions: passive segments, references, tail calls, every load and store width', () => {
    const src = `(module
      (import "env" "four" (func $four (param i32 i32 i32 i32) (result i32)))
      (import "env" "wide" (func $wide (param i64) (result i64)))
      (import "env" "flt" (func $flt (param f32) (result f32)))
      (memory (export "memory") 1 1)
      (data $p "abcdefgh")
      (global $f (export "gf") f32 (f32.const 1.5))
      (global $d (export "gd") (mut f64) (f64.const -2.25))
      (table $t (export "table") 3 funcref)
      (elem declare func $one)
      (elem (table $t) (i32.const 0) func $one $two)
      (type $v (func (result i32)))
      (func $one (result i32) (i32.const 1))
      (func $two (result i32) (i32.const 2))
      (func (export "init") (param i32 i32 i32) (result i64) (memory.init $p (local.get 0) (local.get 1) (local.get 2)) (i64.load (local.get 0)))
      (func (export "drop") (data.drop $p))
      (func (export "refs") (result i32)
        (table.set $t (i32.const 2) (ref.func $one))
        (i32.add (i32.add (ref.is_null (ref.null func)) (ref.is_null (table.get $t (i32.const 2))))
                 (call_indirect $t (type $v) (i32.const 2))))
      (func (export "tget") (param i32) (result i32) (ref.is_null (table.get $t (local.get 0))))
      (func (export "tset") (param i32) (table.set $t (local.get 0) (ref.null func)))
      (func $tc (export "tc") (param i32) (result i32) (if (result i32) (local.get 0) (then (return_call $tc (i32.sub (local.get 0) (i32.const 1)))) (else (i32.const 77))))
      (func (export "tci") (param i32) (result i32) (return_call_indirect $t (type $v) (local.get 0)))
      (func (export "selt") (param i32 f64 f64) (result f64) (select (result f64) (local.get 1) (local.get 2) (local.get 0)))
      (func (export "two") (param i32) (result i32 i64) (local.get 0) (i64.extend_i32_s (local.get 0)))
      (func (export "host") (param i64 f32) (result i32)
        (drop (call $wide (local.get 0))) (drop (call $flt (local.get 1)))
        (call $four (i32.const 1) (i32.const 2) (i32.const 3) (i32.const 4)))
      (func (export "widths") (param i32 i64 f32) (result i64)
        (i32.store8 (i32.const 100) (local.get 0))
        (i64.store8 (i32.const 101) (local.get 1)) (i64.store16 (i32.const 102) (local.get 1))
        (f32.store (i32.const 104) (local.get 2))
        (i64.add (i64.add (i64.load8_u (i32.const 100)) (i64.load32_u (i32.const 100)))
                 (i64.add (i64.extend_i32_s (i32.add (i32.load8_s (i32.const 101)) (i32.load16_s (i32.const 102))))
                          (i64.extend_i32_u (i32.add (i32.load8_u (i32.const 103)) (i32.load16_u (i32.const 104)))))))
      (func (export "grow0") (result i32) (memory.grow (i32.const 0)))
      (func (export "bigarg") (param i64) (result i64) (i64.mul (local.get 0) (i64.const 3)))
    )`;
    const bin = wat(src);
    const runOn = (make: typeof native) => {
      const seen: unknown[] = [];
      const x = make(bin, { four: (...a: number[]) => a.reduce((p, q) => p * 10 + q, 0), wide: (v: bigint) => { seen.push(v); return v * 2n; }, flt: (v: number) => { seen.push(v); return v / 3; } });
      const out: unknown[] = [];
      const r = (f: () => unknown) => out.push(outcome(f));
      r(() => x.init(8, 0, 8)); r(() => x.init(8, 4, 8)); r(() => x.init(65530, 0, 8)); r(() => (x.drop(), x.init(8, 0, 0))); r(() => x.init(8, 0, 1));
      r(() => x.refs()); r(() => x.tget(0)); r(() => x.tget(9)); r(() => (x.tset(0), x.tget(0))); r(() => x.tset(5));
      r(() => x.tc(5000)); r(() => x.tci(1)); r(() => x.tci(0)); r(() => x.tci(7));
      r(() => x.selt(0, 1.5, 2.5)); r(() => x.selt(3, 1.5, 2.5)); r(() => x.two(-4));
      r(() => x.host(5n, 1.25)); r(() => x.host(5, 1.25)); r(() => seen.map(String).join());
      r(() => x.widths(-3, -300n, 3.5)); r(() => x.widths(0x1ff, 2n ** 40n + 7n, -0.1));
      r(() => x.grow0()); r(() => x.memory.grow(1)); r(() => x.memory.grow(0)); r(() => x.bigarg(2n ** 62n)); r(() => x.bigarg(1));
      r(() => x.gf.value); r(() => x.gd.value); r(() => { x.gd.value = 3; return x.gd.value; }); r(() => x.table.length > 0);
      return out;
    };
    expect(runOn(interp)).toEqual(runOn(native));
  });

  it('rejects malformed modules', () => {
    const ok = wat('(module (func (export "f")))');
    for (const cut of [9, 12, ok.length - 1]) expect(() => interp(ok.slice(0, cut), {})).toThrow();
    expect(() => interp(wat('(module (memory 1) (func (export "f") (result i32) (i32x4.extract_lane 0 (v128.const i32x4 1 2 3 4))))'), {})).toThrow(/unsupported instruction/);
    expect(() => interp(wat('(module (table 1 funcref) (func (export "f") (result i32) (table.size)))'), {})).toThrow(/unsupported instruction 0xfc 16/);
  });

  it('refuses a module that needs something it cannot give, as instantiation would', () => {
    const bin = wat('(module (import "env" "nothere" (func)) (func (export "f")))');
    expect(outcome(() => interp(bin, {}))).toBe(outcome(() => native(bin, {})));
    expect(() => interp(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]), {})).toThrow(/not a WebAssembly module/);
    expect(() => interp(wat('(module (import "env" "m" (memory 1)))'), {})).toThrow(/only function imports/);
  });

  it('stops endless recursion with a RangeError, as the built-in engine does', () => {
    const bin = wat('(module (func $f (export "f") (result i32) (call $f)))');
    expect(outcome(() => interp(bin).f())).toBe('RangeError: Maximum call stack size exceeded');
    expect(MAX_FRAMES).toBeGreaterThan(4096); // deeper than the step meter's own limit, which must stop a bot first
  });
});

async function build(source: string): Promise<Uint8Array> {
  const r = await compileProgram(source);
  if (!r.ok) throw new Error(r.errors);
  return r.wasm;
}
const stub = (over: Record<string, (...a: number[]) => number | void> = {}) => () =>
  new Proxy(over, { get: (t, k: string) => t[k] ?? (() => 0), has: () => true });

describe('bot programs on the interpreter', () => {
  // Each program, run for a few ticks on each engine: every tick's steps and trap must agree, and so must memory.
  const PROGRAMS: Record<string, string> = {
    plain: `let n: i32 = 0; export function tick(): void { n++; listen(n & 7); move(n & 3); }`,
    loop: `let n: i32 = 0; export function tick(): void { n++; if (n == 2) { while (true) {} } listen(n); }`,
    alloc: `let keep = new Array<i32>(); export function tick(): void { const a = new Array<i32>(30); for (let i = 0; i < 30; i++) a[i] = i * now(); keep.push(a[7]); logi(1, keep.length); const s = 'x' + keep.length.toString(); log(s); }`,
    recurse: `function down(n: i32): i32 { return n == 0 ? 0 : 1 + down(n - 1); } export function tick(): void { logi(1, down(now() * 5000)); }`,
    divide: `export function tick(): void { const d = now() - 1; logi(1, 100 / d); }`,
    oob: `export function tick(): void { if (now() == 1) store<i32>(70000, 1); logi(1, load<i32>(8)); }`,
    abort: `export function tick(): void { const a = new Array<i32>(2); if (now() == 2) logi(1, a[5]); }`,
    floats: `let x: f64 = 0.1; export function tick(): void { x = Math.sqrt(x * 3.7 + <f64>now()) / 1.3; logi(1, <i32>(x * 1000)); logi(2, <i32>Mathf.floor(<f32>x * 7.5)); }`,
    i64s: `let h: u64 = 1469598103934665603; export function tick(): void { h = (h ^ <u64>now()) * 1099511628211; logi(1, <i32>(h >> 33)); logi(2, <i32>(h % 1000)); }`,
    startup: `const T = new StaticArray<i32>(64); for (let i = 0; i < 64; i++) T[i] = i * i; export function tick(): void { logi(1, T[now() & 63]); }`,
  };
  for (const [name, source] of Object.entries(PROGRAMS)) {
    it(`gives the same steps, traps, logs and memory: ${name}`, async () => {
      const wasm = await build(source);
      const go = (engine: 'native' | 'interp') => {
        const logs: number[] = [];
        let t = 0;
        const bot = new BotInstance(wasm, stub({ logi: (a, b) => { logs.push(a, b); }, now: () => t }), 'tick', { engine });
        expect(bot.engine).toBe(engine);
        const ticks = [];
        for (t = 0; t < 6; t++) ticks.push(bot.runTick(t === 3 ? 50 : 4000));
        return { ticks, logs, dead: bot.dead, globals: bot.allGlobals(), memory: Buffer.from(bot.memory()).toString('base64') };
      };
      expect(go('interp')).toEqual(go('native'));
    });
  }

  it('carries a saved state from one engine to the other', async () => {
    const wasm = await build(`let n: i32 = 0; let big: i64 = 5; export function tick(): void { n++; big *= 3; logi(n, <i32>big); }`);
    const logs: number[][] = [[], []];
    const a = new BotInstance(wasm, stub({ logi: (x, y) => { logs[0].push(x, y); } }), 'tick', { engine: 'native' });
    for (let i = 0; i < 4; i++) a.runTick(1000);
    const b = new BotInstance(wasm, stub({ logi: (x, y) => { logs[1].push(x, y); } }), 'tick', { engine: 'interp' });
    expect(b.load(a.save())).toBe(true);
    a.runTick(1000); b.runTick(1000);
    expect(logs[1]).toEqual(logs[0].slice(-2));
  });

  it('is chosen by setWasmEngine, and auto picks the built-in engine where it can compile', async () => {
    const wasm = await build(`export function tick(): void {}`);
    const was = setWasmEngine('interp');
    try {
      expect(wasmEngine()).toBe('interp');
      expect(new BotInstance(wasm, stub()).engine).toBe('interp');
      setWasmEngine('auto');
      expect(canCompileWasm()).toBe(true);
      expect(new BotInstance(wasm, stub()).engine).toBe('native');
    } finally { setWasmEngine(was); }
  });
});

describe('whole matches on the interpreter', () => {
  const map: MapFile = JSON.parse(readFileSync(join(__dirname, '../maps/ridge-four.json'), 'utf8'));
  let replay: Replay;
  /** Every tick's record, run from the replay's inputs on one engine. */
  function rerun(engine: 'native' | 'interp'): string[] {
    const was = setWasmEngine(engine);
    try {
      const h = replay.header;
      const m = new Match({ map: loadMap(h.map, h.factions.length), seed: h.seed, factions: h.factions.map((f) => ({ name: f.name, site: f.site })), rules: h.rules });
      for (const d of [...replay.designs].sort((x, y) => x.id - y.id)) m.registerDesign({ faction: d.faction, name: d.name, kind: d.kind, parts: d.parts, source: d.source, wasm: b64decode(d.wasm) });
      const out: string[] = [];
      while (m.state.tick < replay.ticks.length) {
        for (const c of replay.cmds) if (c.tick === m.state.tick) m.apply(c.commands);
        out.push(JSON.stringify(m.tick()) + stateHash(m));
      }
      return out;
    } finally { setWasmEngine(was); }
  }

  it('the example bots play the same match, tick for tick', async () => {
    const r = await runMatch({
      map, seed: 5, sites: [0, 1, 2, 3], rules: { tickCap: 700 },
      factions: [0, 1, 2, 3].map((i) => ({ name: 'f' + i, model: 'scripted', prep: null, examples: true, makeAgent: () => new ScriptedAgent() })),
    });
    replay = parseReplay(r.replay);
    expect(replay.designs.length).toBeGreaterThan(4);
    const a = rerun('native'), b = rerun('interp');
    expect(a.length).toBe(700);
    const first = a.findIndex((x, i) => x !== b[i]);
    expect(first).toBe(-1);
  }, 120_000);

  it('re-simulation on the interpreter checks every recorded hash', () => {
    const was = setWasmEngine('interp');
    try {
      const status = new Resim(replay, { snapshotEvery: 200 }).verifyAll();
      expect(status.mismatches).toEqual([]);
      expect(status.checked).toBeGreaterThan(0);
    } finally { setWasmEngine(was); }
  });
});
