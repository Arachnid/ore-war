// A WebAssembly interpreter in plain TypeScript, for places that cannot compile WebAssembly at run time.
//
// Cloudflare Workers refuse `new WebAssembly.Module(bytes)` for bytes that were not bundled at deploy time, so a
// Worker cannot run a replay's bot programs on the built-in engine. This interpreter runs them anywhere JavaScript
// runs, and gives the same answers as the built-in engine: the programs it runs are already metered (src/bot/meter.ts
// puts the step counting into the bytecode as calls to `__meter`), so step counts are equal by construction, and
// traps carry V8's messages, which the replay records.
//
// `interpret(wasm, env)` returns what `new WebAssembly.Instance(module, { env }).exports` would: functions, globals
// with a `value` (immutable ones refuse writes), and the memory with its `buffer`.
//
// Scope: the instruction set the meter accepts (MVP, sign extension, non-trapping float-to-int, multi-value blocks,
// reference-type basics, memory.copy/fill/init and data.drop). Imports must be functions from `env`. Not
// supported, and refused when the module is loaded: imported memories, tables and globals, table.init/copy/grow/
// size/fill, elem.drop, SIMD and threads. Bot programs never use them (the compiler is run with bulk memory off).
//
// How it runs. Each function body is decoded once into an Int32Array of operations with immediates already
// decoded and branch targets resolved. Blocks and loops cost nothing at run time; a branch carries the absolute
// target, the operand height to cut back to and how many values to keep. One value stack holds every frame's
// locals and operands (i32, f32 and f64 as numbers, i64 as BigInt, references as a function index or null).
// Calls do not recurse in JavaScript: frames are kept on an explicit stack, so a deep wasm call chain is bounded by
// MAX_FRAMES, past which it fails as the built-in engine does, with a RangeError.

const RuntimeErr: new (m: string) => Error = (globalThis as any).WebAssembly?.RuntimeError ?? Error;
const LinkErr: new (m: string) => Error = (globalThis as any).WebAssembly?.LinkError ?? Error;
const CompileErr: new (m: string) => Error = (globalThis as any).WebAssembly?.CompileError ?? Error;

/** Frames (wasm calls in progress) one entry may stack before it fails with a RangeError, as a too-deep native call does. */
export const MAX_FRAMES = 12_000;
const STACK_SLOTS = 1 << 20;

const trap = (m: string): never => { throw new RuntimeErr(m); };

/** The exports of an interpreted module hold, under this key, a function that answers where the program is (on a
 *  host call, or where it threw the error it is given): the places on its call stack, innermost first, as offsets
 *  in the module, as V8 gives them in a stack trace. For naming the line a program stopped on (srcmap.ts). */
export const PLACES = Symbol.for('ore-war.places');
const OOB = 'memory access out of bounds';
const UNREPRESENTABLE = 'float unrepresentable in integer range';

const I32 = 0x7f, I64 = 0x7e, F32 = 0x7d, F64 = 0x7c, V128 = 0x7b, FUNCREF = 0x70, EXTERNREF = 0x6f;
const zeroOf = (t: number): unknown => (t === I64 ? 0n : t === FUNCREF || t === EXTERNREF ? null : 0);

interface FuncType { params: number[]; results: number[]; key: string }
interface Func {
  type: FuncType;
  /** Set for an imported function. */
  host?: (...a: any[]) => unknown;
  /** Locals after the parameters, by type. */
  locals: number[];
  code?: Int32Array;
  body?: Uint8Array;
  /** Where the body's code starts in the module. */
  at?: number;
  /** For each operation that starts in `code`, in order: its index there and its offset in the body. Made when a
   *  place in the function is first asked for. */
  starts?: Int32Array;
}

// Operations that are not single-byte wasm opcodes. 0xfc n is (0xe0 + n).
const OP_JMP = 0xf8; // pc
const OP_BR = 0xf9; // pc, height, arity
const OP_BR_IF = 0xfa; // pc, height, arity
const OP_BR_TABLE = 0xfb; // n, then (pc, height, arity) for each of n + 1 targets
const OP_IF = 0xfd; // pc of the else branch (or of the end)
const OP_RETURN = 0xfe;
const FC = 0xe0;

class Reader {
  pos = 0;
  constructor(public buf: Uint8Array) {}
  byte(): number { if (this.pos >= this.buf.length) throw new CompileErr('unexpected end'); return this.buf[this.pos++]; }
  u32(): number {
    let r = 0, shift = 0, b: number;
    do { b = this.byte(); r += (b & 0x7f) * 2 ** shift; shift += 7; } while (b & 0x80);
    return r;
  }
  s32(): number {
    let r = 0, shift = 0, b: number;
    do { b = this.byte(); r |= (b & 0x7f) << shift; shift += 7; } while (b & 0x80);
    if (shift < 32 && b & 0x40) r |= -1 << shift;
    return r | 0;
  }
  s33(): number {
    let r = 0, mul = 1, b: number;
    do { b = this.byte(); r += (b & 0x7f) * mul; mul *= 128; } while (b & 0x80);
    if (b & 0x40) r -= mul;
    return r;
  }
  s64(): bigint {
    let r = 0n, shift = 0n, b: number;
    do { b = this.byte(); r |= BigInt(b & 0x7f) << shift; shift += 7n; } while (b & 0x80);
    if (b & 0x40) r -= 1n << shift;
    return BigInt.asIntN(64, r);
  }
  bytes(n: number): Uint8Array { if (this.pos + n > this.buf.length) throw new CompileErr('unexpected end'); const s = this.buf.subarray(this.pos, this.pos + n); this.pos += n; return s; }
  name(): string { return new TextDecoder().decode(this.bytes(this.u32())); }
}

// Scratch space for reinterpretations and float bit tricks.
const scratch = new DataView(new ArrayBuffer(8));
function f32bits(x: number): number { scratch.setFloat32(0, x, true); return scratch.getInt32(0, true); }
function bitsF32(x: number): number { scratch.setInt32(0, x, true); return scratch.getFloat32(0, true); }
function f64bits(x: number): bigint { scratch.setFloat64(0, x, true); return scratch.getBigInt64(0, true); }
function bitsF64(x: bigint): number { scratch.setBigInt64(0, x, true); return scratch.getFloat64(0, true); }
function copysign(a: number, b: number): number {
  scratch.setFloat64(0, b, true);
  const neg = scratch.getUint8(7) & 0x80;
  scratch.setFloat64(0, a, true);
  scratch.setUint8(7, (scratch.getUint8(7) & 0x7f) | neg);
  return scratch.getFloat64(0, true);
}
function nearest(x: number): number {
  if (!isFinite(x) || x === 0) return x;
  const r = Math.round(x);
  // Math.round rounds halves up; wasm rounds them to even.
  const v = Math.abs(x - Math.trunc(x)) === 0.5 && r % 2 !== 0 ? r - 1 : r;
  return v === 0 ? copysign(0, x) : v;
}
const TWO31 = 2147483648, TWO32 = 4294967296, TWO63 = 9223372036854775808, TWO64 = 18446744073709551616;
function truncS32(x: number): number { if (x !== x) trap(UNREPRESENTABLE); const t = Math.trunc(x); if (t < -TWO31 || t >= TWO31) trap(UNREPRESENTABLE); return t | 0; }
function truncU32(x: number): number { if (x !== x) trap(UNREPRESENTABLE); const t = Math.trunc(x); if (t < 0 && t !== 0 || t >= TWO32) trap(UNREPRESENTABLE); return t | 0; }
function truncS64(x: number): bigint { if (x !== x) trap(UNREPRESENTABLE); const t = Math.trunc(x); if (t < -TWO63 || t >= TWO63) trap(UNREPRESENTABLE); return BigInt(t); }
function truncU64(x: number): bigint { if (x !== x) trap(UNREPRESENTABLE); const t = Math.trunc(x); if (t < 0 && t !== 0 || t >= TWO64) trap(UNREPRESENTABLE); return BigInt.asIntN(64, BigInt(t)); }
function satS32(x: number): number { if (x !== x) return 0; const t = Math.trunc(x); return t < -TWO31 ? -TWO31 : t >= TWO31 ? TWO31 - 1 : t | 0; }
function satU32(x: number): number { if (x !== x) return 0; const t = Math.trunc(x); return t <= 0 ? 0 : t >= TWO32 ? -1 : t | 0; }
function satS64(x: number): bigint { if (x !== x) return 0n; const t = Math.trunc(x); return t < -TWO63 ? -(2n ** 63n) : t >= TWO63 ? 2n ** 63n - 1n : BigInt(t); }
function satU64(x: number): bigint { if (x !== x) return 0n; const t = Math.trunc(x); return t <= 0 ? 0n : t >= TWO64 ? -1n : BigInt.asIntN(64, BigInt(t)); }
/** A 64-bit integer as the nearest f32, rounding once (going through f64 first could round twice). */
function i64ToF32(x: bigint): number {
  const neg = x < 0n;
  let m = neg ? -x : x;
  if (m >= 1n << 53n) {
    let shift = 0n;
    while (m >> shift >= 1n << 53n) shift++;
    const sticky = (m & ((1n << shift) - 1n)) !== 0n ? 1n : 0n;
    m = ((m >> shift) | sticky) << shift;
  }
  const v = Math.fround(Number(m));
  return neg ? -v : v;
}
function clz64(x: bigint): bigint {
  const hi = Number(BigInt.asUintN(32, x >> 32n)), lo = Number(BigInt.asUintN(32, x));
  return BigInt(hi ? Math.clz32(hi) : 32 + Math.clz32(lo));
}
function ctz32(x: number): number { return x === 0 ? 32 : 31 - Math.clz32(x & -x); }
function ctz64(x: bigint): bigint {
  const hi = Number(BigInt.asUintN(32, x >> 32n)) | 0, lo = Number(BigInt.asUintN(32, x)) | 0;
  return BigInt(lo ? ctz32(lo) : 32 + ctz32(hi));
}
function popcnt32(x: number): number { x = x - ((x >>> 1) & 0x55555555); x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); return (Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24); }
function popcnt64(x: bigint): bigint { return BigInt(popcnt32(Number(BigInt.asUintN(32, x)) | 0) + popcnt32(Number(BigInt.asUintN(32, x >> 32n)) | 0)); }
const u64 = (x: bigint) => BigInt.asUintN(64, x);
const s64 = (x: bigint) => BigInt.asIntN(64, x);

/** JavaScript value to wasm value, as the JS API converts host results and export arguments. */
function toWasm(t: number, v: unknown): unknown {
  if (t === I32) return Number(v) | 0;
  if (t === F32) return Math.fround(Number(v));
  if (t === F64) return Number(v);
  if (t === I64) { if (typeof v !== 'bigint') throw new TypeError('Cannot convert ' + String(v) + ' to a BigInt'); return s64(v); }
  return v ?? null;
}

class Global {
  constructor(private store: unknown[], private i: number, private type: number, private mutable: boolean) {}
  get value(): unknown { return this.store[this.i]; }
  set value(v: unknown) {
    if (!this.mutable) throw new TypeError("set WebAssembly.Global.value: Can't set the value of an immutable global.");
    this.store[this.i] = toWasm(this.type, v);
  }
  valueOf(): unknown { return this.value; }
}

class Memory {
  constructor(private inst: Machine) {}
  get buffer(): ArrayBuffer { return this.inst.buf; }
  grow(pages: number): number { const r = this.inst.grow(pages); if (r < 0) throw new RangeError('WebAssembly.Memory.grow(): Maximum memory size exceeded'); return r; }
}

interface Label { loop: boolean; height: number; params: number; results: number; start: number; patches: number[]; elsePatch: number; func: boolean }

class Machine {
  types: FuncType[] = [];
  funcs: Func[] = [];
  imports = 0;
  globals: unknown[] = [];
  globalTypes: { type: number; mutable: boolean }[] = [];
  table: (number | null)[] = [];
  buf = new ArrayBuffer(0);
  bytes = new Uint8Array(0);
  view = new DataView(this.buf);
  maxPages = 65536;
  hasMemory = false;
  data: (Uint8Array | null)[] = [];
  consts: unknown[] = [];
  exports: Record<string, unknown> = {};
  stack: any[] = new Array(1024).fill(0);
  top = 0; // where the next entry from outside starts on the stack

  grow(pages: number): number {
    const old = this.buf.byteLength / 65536;
    if (pages < 0 || old + pages > this.maxPages) return -1;
    if (pages === 0) return old;
    const next = new ArrayBuffer((old + pages) * 65536);
    new Uint8Array(next).set(this.bytes);
    this.setBuffer(next);
    return old;
  }
  setBuffer(b: ArrayBuffer): void { this.buf = b; this.bytes = new Uint8Array(b); this.view = new DataView(b); }

  // ---- loading ----------------------------------------------------------------------------------------------

  constExpr(r: Reader): unknown {
    const op = r.byte();
    let v: unknown;
    if (op === 0x41) v = r.s32();
    else if (op === 0x42) v = r.s64();
    else if (op === 0x43) { v = r.bytes(4); v = new DataView((v as Uint8Array).slice().buffer).getFloat32(0, true); }
    else if (op === 0x44) { v = r.bytes(8); v = new DataView((v as Uint8Array).slice().buffer).getFloat64(0, true); }
    else if (op === 0x23) v = this.globals[r.u32()];
    else if (op === 0xd0) { r.byte(); v = null; }
    else if (op === 0xd2) v = r.u32();
    else throw new CompileErr(`unsupported constant expression 0x${op.toString(16)}`);
    if (r.byte() !== 0x0b) throw new CompileErr('unsupported constant expression');
    return v;
  }

  load(wasm: Uint8Array, env: Record<string, unknown>): void {
    const r = new Reader(wasm);
    if (wasm.length < 8 || r.u32() === -1 || wasm[0] !== 0 || wasm[1] !== 0x61 || wasm[2] !== 0x73 || wasm[3] !== 0x6d || wasm[4] !== 1) throw new CompileErr('not a WebAssembly module');
    r.pos = 8;
    const funcTypeIdx: number[] = [];
    const exportsList: { name: string; kind: number; idx: number }[] = [];
    const elems: { offset: number | null; funcs: (number | null)[] }[] = [];
    const datas: { offset: number | null; bytes: Uint8Array }[] = [];
    let start = -1;
    const bodies: Uint8Array[] = [];
    while (r.pos < wasm.length) {
      const id = r.byte(), size = r.u32(), end = r.pos + size;
      const s = new Reader(r.bytes(size));
      if (id === 1) {
        for (let n = s.u32(); n > 0; n--) {
          if (s.byte() !== 0x60) throw new CompileErr('unsupported type');
          const params = [...s.bytes(s.u32())], results = [...s.bytes(s.u32())];
          this.types.push({ params, results, key: params.join(',') + '>' + results.join(',') });
        }
      } else if (id === 2) {
        for (let n = s.u32(); n > 0; n--) {
          const mod = s.name(), field = s.name(), kind = s.byte();
          if (kind !== 0) throw new LinkErr(`import ${mod}.${field}: only function imports are supported`);
          const type = this.types[s.u32()];
          const f = mod === 'env' ? env[field] : undefined;
          if (typeof f !== 'function') throw new LinkErr(`WebAssembly.Instance(): Import #${this.imports} module="${mod}" function="${field}": function import requires a callable`);
          this.funcs.push({ type, host: f as Func['host'], locals: [] });
          this.imports++;
        }
      } else if (id === 3) {
        for (let n = s.u32(); n > 0; n--) funcTypeIdx.push(s.u32());
      } else if (id === 4) {
        for (let n = s.u32(); n > 0; n--) {
          s.byte(); const fl = s.byte(); const min = s.u32(); if (fl & 1) s.u32();
          if (this.table.length) throw new CompileErr('only one table is supported');
          this.table = new Array(min).fill(null);
        }
      } else if (id === 5) {
        for (let n = s.u32(); n > 0; n--) {
          const fl = s.byte(); const min = s.u32(); if (fl & 1) this.maxPages = Math.min(65536, s.u32());
          if (this.hasMemory) throw new CompileErr('only one memory is supported');
          this.hasMemory = true;
          this.setBuffer(new ArrayBuffer(min * 65536));
        }
      } else if (id === 6) {
        for (let n = s.u32(); n > 0; n--) {
          const type = s.byte(), mutable = s.byte() === 1;
          this.globalTypes.push({ type, mutable });
          this.globals.push(this.constExpr(s));
        }
      } else if (id === 7) {
        for (let n = s.u32(); n > 0; n--) exportsList.push({ name: s.name(), kind: s.byte(), idx: s.u32() });
      } else if (id === 8) {
        start = s.u32();
      } else if (id === 9) {
        for (let n = s.u32(); n > 0; n--) {
          const fl = s.u32();
          if (fl & 2 && !(fl & 1)) s.u32(); // explicit table index
          const offset = fl & 1 ? null : (this.constExpr(s) as number);
          if (fl & 3) s.byte(); // element kind or reference type
          const items: (number | null)[] = [];
          for (let k = s.u32(); k > 0; k--) items.push(fl & 4 ? (this.constExpr(s) as number | null) : s.u32());
          elems.push({ offset: fl & 2 && fl & 1 ? null : offset, funcs: items });
        }
      } else if (id === 10) {
        for (let n = s.u32(); n > 0; n--) bodies.push(s.bytes(s.u32()));
      } else if (id === 11) {
        for (let n = s.u32(); n > 0; n--) {
          const fl = s.u32();
          if (fl === 2) s.u32();
          const offset = fl === 1 ? null : (this.constExpr(s) as number);
          datas.push({ offset, bytes: s.bytes(s.u32()) });
        }
      } else if (id !== 0 && id !== 12) throw new CompileErr(`unsupported section ${id}`);
      r.pos = end;
    }
    if (bodies.length !== funcTypeIdx.length) throw new CompileErr('function and code section counts differ');
    for (let i = 0; i < bodies.length; i++) {
      const b = new Reader(bodies[i]);
      const locals: number[] = [];
      for (let g = b.u32(); g > 0; g--) { const count = b.u32(), t = b.byte(); for (let k = 0; k < count; k++) locals.push(t); }
      const body = bodies[i].subarray(b.pos);
      this.funcs.push({ type: this.types[funcTypeIdx[i]], locals, body, at: body.byteOffset - wasm.byteOffset });
    }
    for (const f of this.funcs) if (f.body) f.code = this.compile(f);
    // Instantiation: element and data segments, in order, then the start function.
    for (const e of elems) {
      if (e.offset === null) continue;
      if ((e.offset >>> 0) + e.funcs.length > this.table.length) throw new RuntimeErr('table index is out of bounds');
      e.funcs.forEach((f, k) => { this.table[(e.offset! >>> 0) + k] = f; });
    }
    for (const d of datas) {
      if (d.offset === null) { this.data.push(d.bytes); continue; }
      if ((d.offset >>> 0) + d.bytes.length > this.bytes.length) throw new RuntimeErr('data segment is out of bounds');
      this.bytes.set(d.bytes, d.offset >>> 0);
      this.data.push(null); // active segments are dropped once applied
    }
    const out: Record<string, unknown> = {};
    for (const e of exportsList) {
      if (e.kind === 0) out[e.name] = this.exportFunc(e.idx);
      else if (e.kind === 2) out[e.name] = new Memory(this);
      else if (e.kind === 3) out[e.name] = new Global(this.globals, e.idx, this.globalTypes[e.idx].type, this.globalTypes[e.idx].mutable);
      else if (e.kind === 1) { const t = this.table; out[e.name] = { get length() { return t.length; } }; }
    }
    Object.defineProperty(out, PLACES, { value: (e?: unknown) => this.places(e) });
    this.exports = Object.freeze(out);
    if (start >= 0) this.invoke(start, []);
  }

  exportFunc(fi: number): (...args: unknown[]) => unknown {
    const f = this.funcs[fi];
    if (f.host) return f.host;
    return (...args: unknown[]) => {
      const vals = f.type.params.map((t, i) => toWasm(t, args[i]));
      const res = this.invoke(fi, vals);
      return f.type.results.length === 0 ? undefined : f.type.results.length === 1 ? res[0] : res;
    };
  }

  /** Decode one function body into operations. Heights are counted from the frame's first operand slot. `starts`,
   *  when given, gets the index and body offset of each operation. */
  compile(f: Func, starts?: number[]): Int32Array {
    const r = new Reader(f.body!);
    const out: number[] = [];
    const ctl: Label[] = [];
    let h = 0; // operand height
    let dead = false; // after an unconditional branch, until the block ends
    const blockType = (): { params: number; results: number } => {
      const bt = r.s33();
      if (bt === -64) return { params: 0, results: 0 };
      if (bt < 0) return { params: 0, results: 1 };
      const t = this.types[bt];
      return { params: t.params.length, results: t.results.length };
    };
    const push = (n: number) => { h += n; };
    const pop = (n: number) => { h -= n; }; // in dead code the count is meaningless, and never used
    ctl.push({ loop: false, height: 0, params: 0, results: f.type.results.length, start: 0, patches: [], elsePatch: -1, func: true });
    const emitBranch = (op: number, depth: number) => {
      const l = ctl[ctl.length - 1 - depth];
      if (!l) throw new CompileErr('branch depth out of range');
      out.push(op, l.loop ? l.start : -1, l.height, l.loop ? l.params : l.results);
      if (!l.loop) l.patches.push(out.length - 3);
    };
    // Operand effects of the plain numeric opcodes: [pops, pushes].
    const effect = (op: number): [number, number] => {
      if (op === 0x45 || op === 0x50 || (op >= 0x67 && op <= 0x69) || (op >= 0x79 && op <= 0x7b) || (op >= 0x8b && op <= 0x91) || (op >= 0x99 && op <= 0x9f) || (op >= 0xa7 && op <= 0xc4)) return [1, 1];
      return [2, 1];
    };
    while (r.pos < r.buf.length) {
      starts?.push(out.length, r.pos);
      const op = r.byte();
      switch (op) {
        case 0x00: out.push(op); dead = true; break;
        case 0x01: break;
        case 0x02: case 0x03: {
          const bt = blockType();
          pop(bt.params);
          ctl.push({ loop: op === 0x03, height: h, params: bt.params, results: bt.results, start: out.length, patches: [], elsePatch: -1, func: false });
          push(bt.params);
          break;
        }
        case 0x04: {
          const bt = blockType();
          pop(1); pop(bt.params);
          out.push(OP_IF, -1);
          ctl.push({ loop: false, height: h, params: bt.params, results: bt.results, start: out.length, patches: [], elsePatch: out.length - 1, func: false });
          push(bt.params);
          break;
        }
        case 0x05: {
          const l = ctl[ctl.length - 1];
          out.push(OP_JMP, -1);
          l.patches.push(out.length - 1);
          out[l.elsePatch] = out.length;
          l.elsePatch = -1;
          h = l.height + l.params; dead = false;
          break;
        }
        case 0x0b: {
          const l = ctl.pop()!;
          if (l.func) {
            for (const p of l.patches) out[p] = out.length; // a branch to the function's own label returns
            out.push(OP_RETURN);
            if (r.pos !== r.buf.length) throw new CompileErr('code after the function end');
            break;
          }
          const endPc = out.length;
          for (const p of l.patches) out[p] = endPc;
          if (l.elsePatch >= 0) out[l.elsePatch] = endPc;
          h = l.height + l.results; dead = false;
          break;
        }
        case 0x0c: emitBranch(OP_BR, r.u32()); dead = true; break;
        case 0x0d: pop(1); emitBranch(OP_BR_IF, r.u32()); break;
        case 0x0e: {
          pop(1);
          const n = r.u32();
          out.push(OP_BR_TABLE, n);
          for (let k = 0; k <= n; k++) {
            const l = ctl[ctl.length - 1 - r.u32()];
            if (!l) throw new CompileErr('branch depth out of range');
            out.push(l.loop ? l.start : -1, l.height, l.loop ? l.params : l.results);
            if (!l.loop) l.patches.push(out.length - 3);
          }
          dead = true;
          break;
        }
        case 0x0f: out.push(OP_RETURN); dead = true; break;
        case 0x10: case 0x12: {
          const fi = r.u32();
          const t = this.funcs[fi]?.type;
          if (!t) throw new CompileErr('call to an unknown function');
          out.push(0x10, fi);
          pop(t.params.length); push(t.results.length);
          if (op === 0x12) { out.push(OP_RETURN); dead = true; }
          break;
        }
        case 0x11: case 0x13: {
          const ti = r.u32(); r.u32();
          const t = this.types[ti];
          out.push(0x11, ti);
          pop(1); pop(t.params.length); push(t.results.length);
          if (op === 0x13) { out.push(OP_RETURN); dead = true; }
          break;
        }
        case 0x1a: out.push(op); pop(1); break;
        case 0x1b: out.push(op); pop(3); push(1); break;
        case 0x1c: for (let k = r.u32(); k > 0; k--) r.byte(); out.push(0x1b); pop(3); push(1); break;
        case 0x20: out.push(op, r.u32()); push(1); break;
        case 0x21: out.push(op, r.u32()); pop(1); break;
        case 0x22: out.push(op, r.u32()); break;
        case 0x23: out.push(op, r.u32()); push(1); break;
        case 0x24: out.push(op, r.u32()); pop(1); break;
        case 0x25: r.u32(); out.push(op); break;
        case 0x26: r.u32(); out.push(op); pop(2); break;
        case 0x3f: r.byte(); out.push(op); push(1); break;
        case 0x40: r.byte(); out.push(op); break;
        case 0x41: out.push(op, r.s32()); push(1); break;
        case 0x42: out.push(op, this.consts.push(r.s64()) - 1); push(1); break;
        case 0x43: { const b = r.bytes(4); out.push(op, this.consts.push(new DataView(b.slice().buffer).getFloat32(0, true)) - 1); push(1); break; }
        case 0x44: { const b = r.bytes(8); out.push(op, this.consts.push(new DataView(b.slice().buffer).getFloat64(0, true)) - 1); push(1); break; }
        case 0xd0: r.byte(); out.push(op); push(1); break;
        case 0xd1: out.push(op); break;
        case 0xd2: out.push(op, r.u32()); push(1); break;
        case 0xfc: {
          const sub = r.u32();
          if (sub <= 7) { out.push(FC + sub); break; }
          if (sub === 8) { out.push(FC + sub, r.u32()); r.byte(); pop(3); break; }
          if (sub === 9) { out.push(FC + sub, r.u32()); break; }
          if (sub === 10) { r.byte(); r.byte(); out.push(FC + sub); pop(3); break; }
          if (sub === 11) { r.byte(); out.push(FC + sub); pop(3); break; }
          throw new CompileErr(`unsupported instruction 0xfc ${sub}`);
        }
        default:
          if (op >= 0x28 && op <= 0x3e) {
            r.u32(); // alignment: a hint only
            out.push(op, r.u32());
            if (op >= 0x36) pop(2);
            break;
          }
          if (op >= 0x45 && op <= 0xc4) { out.push(op); const [a, b] = effect(op); pop(a); push(b); break; }
          throw new CompileErr(`unsupported instruction 0x${op.toString(16)}`);
      }
    }
    if (ctl.length) throw new CompileErr('function body does not end');
    return Int32Array.from(out);
  }

  // ---- where it is -----------------------------------------------------------------------------------------

  /** The function and position of the last host call, and the frames under it. */
  atFi = 0; atPc = 0; atFrames: number[] = [];
  /** The last error thrown out of run(), and the function, position and frames it was thrown at. */
  thrown: { e: unknown; fi: number; pc: number; frames: number[] } | null = null;

  /** The offset in the module of the operation before position pc of function fi (pc is past what is running). */
  offsetOf(fi: number, pc: number): number {
    const f = this.funcs[fi];
    if (!f?.body || f.at === undefined) return -1;
    if (!f.starts) { const st: number[] = []; this.compile(f, st); f.starts = Int32Array.from(st); }
    const st = f.starts;
    let lo = 0, hi = st.length / 2 - 1, found = 0;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (st[2 * mid] <= pc - 1) { found = mid; lo = mid + 1; } else hi = mid - 1; }
    return f.at + st[2 * found + 1];
  }
  /** See PLACES. */
  places(e?: unknown): number[] {
    const w = e !== undefined && this.thrown?.e === e ? this.thrown : e === undefined ? { fi: this.atFi, pc: this.atPc, frames: this.atFrames } : null;
    if (!w) return [];
    const out = [this.offsetOf(w.fi, w.pc)];
    for (let k = w.frames.length - 3; k >= 0; k -= 3) out.push(this.offsetOf(w.frames[k], w.frames[k + 1]));
    return out.filter((o) => o >= 0);
  }

  // ---- running ----------------------------------------------------------------------------------------------

  invoke(fi: number, args: unknown[]): unknown[] {
    const f = this.funcs[fi];
    if (f.host) { const v = f.host(...args); return f.type.results.length ? [toWasm(f.type.results[0], v)] : []; }
    const base = this.top;
    const S = this.stack;
    for (let i = 0; i < args.length; i++) S[base + i] = args[i];
    try {
      this.run(fi, base);
    } finally {
      this.top = base;
    }
    return S.slice(base, base + f.type.results.length);
  }

  private ensure(n: number): void {
    if (n <= this.stack.length) return;
    if (n > STACK_SLOTS) throw new RangeError('Maximum call stack size exceeded');
    let len = this.stack.length;
    while (len < n) len *= 2;
    const s = this.stack;
    for (let i = s.length; i < len; i++) s.push(0);
  }

  /** Run function fi, whose arguments are on the stack at fp. Its results are left at fp. */
  private run(fi: number, fp: number): void {
    const funcs = this.funcs, consts = this.consts, G = this.globals;
    let S = this.stack;
    let f = funcs[fi];
    // Frames: [function, pc, fp] for every caller.
    const frames: number[] = [];
    let code: Int32Array = f.code!, pc = 0, ob = 0, sp = 0;
    let mem = this.view, memLen = this.bytes.length;
    // Everything below is inlined into one loop, with no closures over sp, pc and the rest: V8 keeps them in
    // registers that way, which is several times faster.
    let entering = true;
    let a: any, b: any, callee = 0, ea = 0;
    try {
      for (;;) {
        if (entering) {
          // Start the function f, whose arguments are on the stack at fp.
          entering = false;
          const nl = f.locals.length, np = f.type.params.length;
          if (fp + np + nl + 1024 > S.length) { this.ensure(fp + np + nl + 1024); S = this.stack; }
          for (let i = 0; i < nl; i++) S[fp + np + i] = zeroOf(f.locals[i]);
          ob = fp + np + nl;
          sp = ob;
          code = f.code!;
          pc = 0;
        }
        const op = code[pc++];
        switch (op) {
          case 0x00: trap('unreachable');
          case 0x11: {
            const t = this.types[code[pc++]];
            const idx = S[--sp] as number;
            if (idx >>> 0 >= this.table.length) trap('table index is out of bounds');
            const c = this.table[idx >>> 0];
            if (c === null || c === undefined || funcs[c].type.key !== t.key) trap('null function or function signature mismatch');
            callee = c!;
          }
          // falls through
          case 0x10: {
            if (op === 0x10) callee = code[pc++];
            const g = funcs[callee];
            if (g.host) {
              const n = g.type.params.length, fn = g.host;
              let v: unknown;
              this.top = sp + 1024; // a host call that calls back in starts above this frame
              this.atFi = fi; this.atPc = pc; this.atFrames = frames;
              if (n === 0) v = fn();
              else if (n === 1) v = fn(S[sp - 1]);
              else if (n === 2) v = fn(S[sp - 2], S[sp - 1]);
              else if (n === 3) v = fn(S[sp - 3], S[sp - 2], S[sp - 1]);
              else v = fn(...S.slice(sp - n, sp));
              sp -= n;
              if (g.type.results.length) S[sp++] = toWasm(g.type.results[0], v);
              S = this.stack;
              if (this.view !== mem) { mem = this.view; memLen = this.bytes.length; }
              break;
            }
            if (frames.length >= MAX_FRAMES * 3) throw new RangeError('Maximum call stack size exceeded');
            frames.push(fi, pc, fp);
            fi = callee; f = g;
            fp = sp - g.type.params.length;
            entering = true;
            break;
          }
          case OP_RETURN: {
            const n = f.type.results.length;
            for (let k = 0; k < n; k++) S[fp + k] = S[sp - n + k];
            if (frames.length === 0) return;
            sp = fp + n;
            fp = frames.pop()!; pc = frames.pop()!; fi = frames.pop()!;
            f = funcs[fi]; code = f.code!;
            ob = fp + f.type.params.length + f.locals.length;
            break;
          }
          case OP_JMP: pc = code[pc]; break;
          case OP_BR: { const to = ob + code[pc + 1], ar = code[pc + 2]; if (to + ar !== sp) for (let k = 0; k < ar; k++) S[to + k] = S[sp - ar + k]; sp = to + ar; pc = code[pc]; } break;
          case OP_BR_IF:
            if (S[--sp] as number) { const to = ob + code[pc + 1], ar = code[pc + 2]; if (to + ar !== sp) for (let k = 0; k < ar; k++) S[to + k] = S[sp - ar + k]; sp = to + ar; pc = code[pc]; }
            else pc += 3;
            break;
          case OP_BR_TABLE: {
            const n = code[pc];
            let i = (S[--sp] as number) >>> 0;
            if (i > n) i = n;
            const at = pc + 1 + i * 3;
            { const to = ob + code[at + 1], ar = code[at + 2]; if (to + ar !== sp) for (let k = 0; k < ar; k++) S[to + k] = S[sp - ar + k]; sp = to + ar; pc = code[at]; }
            break;
          }
          case OP_IF: if (S[--sp] as number) pc++; else pc = code[pc]; break;
          case 0x1a: sp--; break;
          case 0x1b: { const c = S[--sp]; sp--; if (!c) S[sp - 1] = S[sp]; break; }
          case 0x20: S[sp++] = S[fp + code[pc++]]; break;
          case 0x21: S[fp + code[pc++]] = S[--sp]; break;
          case 0x22: S[fp + code[pc++]] = S[sp - 1]; break;
          case 0x23: S[sp++] = G[code[pc++]]; break;
          case 0x24: G[code[pc++]] = S[--sp]; break;
          case 0x25: { const i = S[sp - 1] as number; if (i >>> 0 >= this.table.length) trap('table index is out of bounds'); S[sp - 1] = this.table[i >>> 0]; break; }
          case 0x26: { const v = S[--sp] as number | null, i = S[--sp] as number; if (i >>> 0 >= this.table.length) trap('table index is out of bounds'); this.table[i >>> 0] = v; break; }
          // loads
          case 0x28: S[sp - 1] = mem.getInt32((ea = (S[sp - 1] >>> 0) + code[pc++], ea + 4 > memLen ? trap(OOB) : ea), true); break;
          case 0x29: S[sp - 1] = mem.getBigInt64((ea = (S[sp - 1] >>> 0) + code[pc++], ea + 8 > memLen ? trap(OOB) : ea), true); break;
          case 0x2a: S[sp - 1] = mem.getFloat32((ea = (S[sp - 1] >>> 0) + code[pc++], ea + 4 > memLen ? trap(OOB) : ea), true); break;
          case 0x2b: S[sp - 1] = mem.getFloat64((ea = (S[sp - 1] >>> 0) + code[pc++], ea + 8 > memLen ? trap(OOB) : ea), true); break;
          case 0x2c: S[sp - 1] = mem.getInt8((ea = (S[sp - 1] >>> 0) + code[pc++], ea + 1 > memLen ? trap(OOB) : ea)); break;
          case 0x2d: S[sp - 1] = mem.getUint8((ea = (S[sp - 1] >>> 0) + code[pc++], ea + 1 > memLen ? trap(OOB) : ea)); break;
          case 0x2e: S[sp - 1] = mem.getInt16((ea = (S[sp - 1] >>> 0) + code[pc++], ea + 2 > memLen ? trap(OOB) : ea), true); break;
          case 0x2f: S[sp - 1] = mem.getUint16((ea = (S[sp - 1] >>> 0) + code[pc++], ea + 2 > memLen ? trap(OOB) : ea), true); break;
          case 0x30: S[sp - 1] = BigInt(mem.getInt8((ea = (S[sp - 1] >>> 0) + code[pc++], ea + 1 > memLen ? trap(OOB) : ea))); break;
          case 0x31: S[sp - 1] = BigInt(mem.getUint8((ea = (S[sp - 1] >>> 0) + code[pc++], ea + 1 > memLen ? trap(OOB) : ea))); break;
          case 0x32: S[sp - 1] = BigInt(mem.getInt16((ea = (S[sp - 1] >>> 0) + code[pc++], ea + 2 > memLen ? trap(OOB) : ea), true)); break;
          case 0x33: S[sp - 1] = BigInt(mem.getUint16((ea = (S[sp - 1] >>> 0) + code[pc++], ea + 2 > memLen ? trap(OOB) : ea), true)); break;
          case 0x34: S[sp - 1] = BigInt(mem.getInt32((ea = (S[sp - 1] >>> 0) + code[pc++], ea + 4 > memLen ? trap(OOB) : ea), true)); break;
          case 0x35: S[sp - 1] = BigInt(mem.getUint32((ea = (S[sp - 1] >>> 0) + code[pc++], ea + 4 > memLen ? trap(OOB) : ea), true)); break;
          // stores
          case 0x36: b = S[--sp]; a = S[--sp]; mem.setInt32((ea = (a >>> 0) + code[pc++], ea + 4 > memLen ? trap(OOB) : ea), b, true); break;
          case 0x37: b = S[--sp]; a = S[--sp]; mem.setBigInt64((ea = (a >>> 0) + code[pc++], ea + 8 > memLen ? trap(OOB) : ea), b, true); break;
          case 0x38: b = S[--sp]; a = S[--sp]; mem.setFloat32((ea = (a >>> 0) + code[pc++], ea + 4 > memLen ? trap(OOB) : ea), b, true); break;
          case 0x39: b = S[--sp]; a = S[--sp]; mem.setFloat64((ea = (a >>> 0) + code[pc++], ea + 8 > memLen ? trap(OOB) : ea), b, true); break;
          case 0x3a: b = S[--sp]; a = S[--sp]; mem.setInt8((ea = (a >>> 0) + code[pc++], ea + 1 > memLen ? trap(OOB) : ea), b); break;
          case 0x3b: b = S[--sp]; a = S[--sp]; mem.setInt16((ea = (a >>> 0) + code[pc++], ea + 2 > memLen ? trap(OOB) : ea), b, true); break;
          case 0x3c: b = S[--sp]; a = S[--sp]; mem.setInt8((ea = (a >>> 0) + code[pc++], ea + 1 > memLen ? trap(OOB) : ea), Number(BigInt.asIntN(8, b))); break;
          case 0x3d: b = S[--sp]; a = S[--sp]; mem.setInt16((ea = (a >>> 0) + code[pc++], ea + 2 > memLen ? trap(OOB) : ea), Number(BigInt.asIntN(16, b)), true); break;
          case 0x3e: b = S[--sp]; a = S[--sp]; mem.setInt32((ea = (a >>> 0) + code[pc++], ea + 4 > memLen ? trap(OOB) : ea), Number(BigInt.asIntN(32, b)), true); break;
          case 0x3f: S[sp++] = memLen / 65536; break;
          case 0x40: S[sp - 1] = this.grow(S[sp - 1] as number); mem = this.view; memLen = this.bytes.length; break;
          // constants
          case 0x41: S[sp++] = code[pc++]; break;
          case 0x42: case 0x43: case 0x44: S[sp++] = consts[code[pc++]]; break;
          // i32 comparisons
          case 0x45: S[sp - 1] = S[sp - 1] === 0 ? 1 : 0; break;
          case 0x46: b = S[--sp]; S[sp - 1] = S[sp - 1] === b ? 1 : 0; break;
          case 0x47: b = S[--sp]; S[sp - 1] = S[sp - 1] !== b ? 1 : 0; break;
          case 0x48: b = S[--sp]; S[sp - 1] = (S[sp - 1] as number) < b ? 1 : 0; break;
          case 0x49: b = S[--sp]; S[sp - 1] = (S[sp - 1] as number) >>> 0 < b >>> 0 ? 1 : 0; break;
          case 0x4a: b = S[--sp]; S[sp - 1] = (S[sp - 1] as number) > b ? 1 : 0; break;
          case 0x4b: b = S[--sp]; S[sp - 1] = (S[sp - 1] as number) >>> 0 > b >>> 0 ? 1 : 0; break;
          case 0x4c: b = S[--sp]; S[sp - 1] = (S[sp - 1] as number) <= b ? 1 : 0; break;
          case 0x4d: b = S[--sp]; S[sp - 1] = (S[sp - 1] as number) >>> 0 <= b >>> 0 ? 1 : 0; break;
          case 0x4e: b = S[--sp]; S[sp - 1] = (S[sp - 1] as number) >= b ? 1 : 0; break;
          case 0x4f: b = S[--sp]; S[sp - 1] = (S[sp - 1] as number) >>> 0 >= b >>> 0 ? 1 : 0; break;
          // i64 comparisons
          case 0x50: S[sp - 1] = S[sp - 1] === 0n ? 1 : 0; break;
          case 0x51: b = S[--sp]; S[sp - 1] = S[sp - 1] === b ? 1 : 0; break;
          case 0x52: b = S[--sp]; S[sp - 1] = S[sp - 1] !== b ? 1 : 0; break;
          case 0x53: b = S[--sp]; S[sp - 1] = (S[sp - 1] as bigint) < b ? 1 : 0; break;
          case 0x54: b = S[--sp]; S[sp - 1] = u64(S[sp - 1] as bigint) < u64(b) ? 1 : 0; break;
          case 0x55: b = S[--sp]; S[sp - 1] = (S[sp - 1] as bigint) > b ? 1 : 0; break;
          case 0x56: b = S[--sp]; S[sp - 1] = u64(S[sp - 1] as bigint) > u64(b) ? 1 : 0; break;
          case 0x57: b = S[--sp]; S[sp - 1] = (S[sp - 1] as bigint) <= b ? 1 : 0; break;
          case 0x58: b = S[--sp]; S[sp - 1] = u64(S[sp - 1] as bigint) <= u64(b) ? 1 : 0; break;
          case 0x59: b = S[--sp]; S[sp - 1] = (S[sp - 1] as bigint) >= b ? 1 : 0; break;
          case 0x5a: b = S[--sp]; S[sp - 1] = u64(S[sp - 1] as bigint) >= u64(b) ? 1 : 0; break;
          // float comparisons
          case 0x5b: case 0x61: b = S[--sp]; S[sp - 1] = S[sp - 1] === b ? 1 : 0; break;
          case 0x5c: case 0x62: b = S[--sp]; S[sp - 1] = S[sp - 1] !== b ? 1 : 0; break;
          case 0x5d: case 0x63: b = S[--sp]; S[sp - 1] = (S[sp - 1] as number) < b ? 1 : 0; break;
          case 0x5e: case 0x64: b = S[--sp]; S[sp - 1] = (S[sp - 1] as number) > b ? 1 : 0; break;
          case 0x5f: case 0x65: b = S[--sp]; S[sp - 1] = (S[sp - 1] as number) <= b ? 1 : 0; break;
          case 0x60: case 0x66: b = S[--sp]; S[sp - 1] = (S[sp - 1] as number) >= b ? 1 : 0; break;
          // i32 arithmetic
          case 0x67: S[sp - 1] = Math.clz32(S[sp - 1] as number); break;
          case 0x68: S[sp - 1] = ctz32(S[sp - 1] as number); break;
          case 0x69: S[sp - 1] = popcnt32(S[sp - 1] as number); break;
          case 0x6a: b = S[--sp]; S[sp - 1] = ((S[sp - 1] as number) + b) | 0; break;
          case 0x6b: b = S[--sp]; S[sp - 1] = ((S[sp - 1] as number) - b) | 0; break;
          case 0x6c: b = S[--sp]; S[sp - 1] = Math.imul(S[sp - 1] as number, b); break;
          case 0x6d: b = S[--sp]; a = S[sp - 1];
            if (b === 0) trap('divide by zero');
            if (a === -2147483648 && b === -1) trap('divide result unrepresentable');
            S[sp - 1] = (a / b) | 0; break;
          case 0x6e: b = S[--sp]; a = S[sp - 1]; if (b === 0) trap('divide by zero'); S[sp - 1] = Math.floor((a >>> 0) / (b >>> 0)) | 0; break;
          case 0x6f: b = S[--sp]; a = S[sp - 1]; if (b === 0) trap('remainder by zero'); S[sp - 1] = (a % b) | 0; break;
          case 0x70: b = S[--sp]; a = S[sp - 1]; if (b === 0) trap('remainder by zero'); S[sp - 1] = ((a >>> 0) % (b >>> 0)) | 0; break;
          case 0x71: b = S[--sp]; S[sp - 1] = (S[sp - 1] as number) & b; break;
          case 0x72: b = S[--sp]; S[sp - 1] = (S[sp - 1] as number) | b; break;
          case 0x73: b = S[--sp]; S[sp - 1] = (S[sp - 1] as number) ^ b; break;
          case 0x74: b = S[--sp]; S[sp - 1] = (S[sp - 1] as number) << b; break;
          case 0x75: b = S[--sp]; S[sp - 1] = (S[sp - 1] as number) >> b; break;
          case 0x76: b = S[--sp]; S[sp - 1] = ((S[sp - 1] as number) >>> b) | 0; break;
          case 0x77: b = S[--sp] & 31; a = S[sp - 1]; S[sp - 1] = (a << b) | (a >>> (32 - b)); break;
          case 0x78: b = S[--sp] & 31; a = S[sp - 1]; S[sp - 1] = (a >>> b) | (a << (32 - b)); break;
          // i64 arithmetic
          case 0x79: S[sp - 1] = clz64(S[sp - 1] as bigint); break;
          case 0x7a: S[sp - 1] = ctz64(S[sp - 1] as bigint); break;
          case 0x7b: S[sp - 1] = popcnt64(S[sp - 1] as bigint); break;
          case 0x7c: b = S[--sp]; S[sp - 1] = s64((S[sp - 1] as bigint) + b); break;
          case 0x7d: b = S[--sp]; S[sp - 1] = s64((S[sp - 1] as bigint) - b); break;
          case 0x7e: b = S[--sp]; S[sp - 1] = s64((S[sp - 1] as bigint) * b); break;
          case 0x7f: b = S[--sp]; a = S[sp - 1];
            if (b === 0n) trap('divide by zero');
            if (a === -(2n ** 63n) && b === -1n) trap('divide result unrepresentable');
            S[sp - 1] = s64((a as bigint) / (b as bigint)); break;
          case 0x80: b = S[--sp]; a = S[sp - 1]; if (b === 0n) trap('divide by zero'); S[sp - 1] = s64(u64(a as bigint) / u64(b as bigint)); break;
          case 0x81: b = S[--sp]; a = S[sp - 1]; if (b === 0n) trap('remainder by zero'); S[sp - 1] = s64((a as bigint) % (b as bigint)); break;
          case 0x82: b = S[--sp]; a = S[sp - 1]; if (b === 0n) trap('remainder by zero'); S[sp - 1] = s64(u64(a as bigint) % u64(b as bigint)); break;
          case 0x83: b = S[--sp]; S[sp - 1] = (S[sp - 1] as bigint) & b; break;
          case 0x84: b = S[--sp]; S[sp - 1] = (S[sp - 1] as bigint) | b; break;
          case 0x85: b = S[--sp]; S[sp - 1] = (S[sp - 1] as bigint) ^ b; break;
          case 0x86: b = S[--sp]; S[sp - 1] = s64((S[sp - 1] as bigint) << (b & 63n)); break;
          case 0x87: b = S[--sp]; S[sp - 1] = (S[sp - 1] as bigint) >> (b & 63n); break;
          case 0x88: b = S[--sp]; S[sp - 1] = s64(u64(S[sp - 1] as bigint) >> (b & 63n)); break;
          case 0x89: { b = (S[--sp] as bigint) & 63n; const x = u64(S[sp - 1] as bigint); S[sp - 1] = s64((x << b) | (x >> ((64n - b) & 63n))); break; }
          case 0x8a: { b = (S[--sp] as bigint) & 63n; const x = u64(S[sp - 1] as bigint); S[sp - 1] = s64((x >> b) | (x << ((64n - b) & 63n))); break; }
          // f32 arithmetic
          case 0x8b: case 0x99: S[sp - 1] = Math.abs(S[sp - 1] as number); break;
          case 0x8c: case 0x9a: S[sp - 1] = -(S[sp - 1] as number); break;
          case 0x8d: case 0x9b: S[sp - 1] = Math.ceil(S[sp - 1] as number); break;
          case 0x8e: case 0x9c: S[sp - 1] = Math.floor(S[sp - 1] as number); break;
          case 0x8f: case 0x9d: S[sp - 1] = Math.trunc(S[sp - 1] as number); break;
          case 0x90: case 0x9e: S[sp - 1] = nearest(S[sp - 1] as number); break;
          case 0x91: S[sp - 1] = Math.fround(Math.sqrt(S[sp - 1] as number)); break;
          case 0x92: b = S[--sp]; S[sp - 1] = Math.fround((S[sp - 1] as number) + b); break;
          case 0x93: b = S[--sp]; S[sp - 1] = Math.fround((S[sp - 1] as number) - b); break;
          case 0x94: b = S[--sp]; S[sp - 1] = Math.fround((S[sp - 1] as number) * b); break;
          case 0x95: b = S[--sp]; S[sp - 1] = Math.fround((S[sp - 1] as number) / b); break;
          case 0x96: case 0xa4: b = S[--sp]; S[sp - 1] = Math.min(S[sp - 1] as number, b); break;
          case 0x97: case 0xa5: b = S[--sp]; S[sp - 1] = Math.max(S[sp - 1] as number, b); break;
          case 0x98: case 0xa6: b = S[--sp]; S[sp - 1] = copysign(S[sp - 1] as number, b); break;
          // f64 arithmetic
          case 0x9f: S[sp - 1] = Math.sqrt(S[sp - 1] as number); break;
          case 0xa0: b = S[--sp]; S[sp - 1] = (S[sp - 1] as number) + b; break;
          case 0xa1: b = S[--sp]; S[sp - 1] = (S[sp - 1] as number) - b; break;
          case 0xa2: b = S[--sp]; S[sp - 1] = (S[sp - 1] as number) * b; break;
          case 0xa3: b = S[--sp]; S[sp - 1] = (S[sp - 1] as number) / b; break;
          // conversions
          case 0xa7: S[sp - 1] = Number(BigInt.asIntN(32, S[sp - 1] as bigint)); break;
          case 0xa8: case 0xaa: S[sp - 1] = truncS32(S[sp - 1] as number); break;
          case 0xa9: case 0xab: S[sp - 1] = truncU32(S[sp - 1] as number); break;
          case 0xac: S[sp - 1] = BigInt(S[sp - 1] as number); break;
          case 0xad: S[sp - 1] = BigInt((S[sp - 1] as number) >>> 0); break;
          case 0xae: case 0xb0: S[sp - 1] = truncS64(S[sp - 1] as number); break;
          case 0xaf: case 0xb1: S[sp - 1] = truncU64(S[sp - 1] as number); break;
          case 0xb2: S[sp - 1] = Math.fround(S[sp - 1] as number); break;
          case 0xb3: S[sp - 1] = Math.fround((S[sp - 1] as number) >>> 0); break;
          case 0xb4: S[sp - 1] = i64ToF32(S[sp - 1] as bigint); break;
          case 0xb5: S[sp - 1] = i64ToF32(u64(S[sp - 1] as bigint)); break;
          case 0xb6: S[sp - 1] = Math.fround(S[sp - 1] as number); break;
          case 0xb7: break; // f64.convert_i32_s: the number is already exact
          case 0xb8: S[sp - 1] = (S[sp - 1] as number) >>> 0; break;
          case 0xb9: S[sp - 1] = Number(S[sp - 1] as bigint); break;
          case 0xba: S[sp - 1] = Number(u64(S[sp - 1] as bigint)); break;
          case 0xbb: break; // f64.promote_f32
          case 0xbc: S[sp - 1] = f32bits(S[sp - 1] as number); break;
          case 0xbd: S[sp - 1] = f64bits(S[sp - 1] as number); break;
          case 0xbe: S[sp - 1] = bitsF32(S[sp - 1] as number); break;
          case 0xbf: S[sp - 1] = bitsF64(S[sp - 1] as bigint); break;
          // sign extension
          case 0xc0: S[sp - 1] = ((S[sp - 1] as number) << 24) >> 24; break;
          case 0xc1: S[sp - 1] = ((S[sp - 1] as number) << 16) >> 16; break;
          case 0xc2: S[sp - 1] = BigInt.asIntN(8, S[sp - 1] as bigint); break;
          case 0xc3: S[sp - 1] = BigInt.asIntN(16, S[sp - 1] as bigint); break;
          case 0xc4: S[sp - 1] = BigInt.asIntN(32, S[sp - 1] as bigint); break;
          // references
          case 0xd0: S[sp++] = null; break;
          case 0xd1: S[sp - 1] = S[sp - 1] === null ? 1 : 0; break;
          case 0xd2: S[sp++] = code[pc++]; break;
          // non-trapping float to int
          case FC + 0: case FC + 2: S[sp - 1] = satS32(S[sp - 1] as number); break;
          case FC + 1: case FC + 3: S[sp - 1] = satU32(S[sp - 1] as number); break;
          case FC + 4: case FC + 6: S[sp - 1] = satS64(S[sp - 1] as number); break;
          case FC + 5: case FC + 7: S[sp - 1] = satU64(S[sp - 1] as number); break;
          // bulk memory
          case FC + 8: { // memory.init
            const seg = this.data[code[pc++]] ?? new Uint8Array(0);
            const n = (S[--sp] as number) >>> 0, src = (S[--sp] as number) >>> 0, dst = (S[--sp] as number) >>> 0;
            if (src + n > seg.length || dst + n > memLen) trap(OOB);
            this.bytes.set(seg.subarray(src, src + n), dst);
            break;
          }
          case FC + 9: this.data[code[pc++]] = null; break;
          case FC + 10: { // memory.copy
            const n = (S[--sp] as number) >>> 0, src = (S[--sp] as number) >>> 0, dst = (S[--sp] as number) >>> 0;
            if (src + n > memLen || dst + n > memLen) trap(OOB);
            this.bytes.copyWithin(dst, src, src + n);
            break;
          }
          case FC + 11: { // memory.fill
            const n = (S[--sp] as number) >>> 0, v = S[--sp] as number, dst = (S[--sp] as number) >>> 0;
            if (dst + n > memLen) trap(OOB);
            this.bytes.fill(v & 0xff, dst, dst + n);
            break;
          }
          default: throw new CompileErr(`bad operation ${op}`);
        }
      }
    } catch (e) {
      // Kept for PLACES: the innermost run that saw the error knows best where it was thrown.
      if (this.thrown?.e !== e) this.thrown = { e, fi, pc, frames: frames.slice() };
      throw e;
    }
  }

}

/** Instantiate a module, as `new WebAssembly.Instance(new WebAssembly.Module(wasm), { env }).exports` does. */
export function interpret(wasm: Uint8Array, env: Record<string, unknown>): Record<string, unknown> {
  const m = new Machine();
  m.load(wasm, env);
  return m.exports;
}
