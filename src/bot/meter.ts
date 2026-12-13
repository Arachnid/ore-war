// Step metering: rewrite a WASM binary so every straight-line run of instructions
// calls a host "meter" function with its length before it executes. One step = one instruction.
// Library code (names starting with "~") calls the soft meter, which never interrupts.
//
// Two more things are added. Every function is entered through a small wrapper that keeps a
// running total of call-stack use in a new global and stops the program past a fixed limit, so
// deep recursion ends at the same point on every machine. And every global is exported (as
// "g:<name>"), so the host can read a program's module-level variables.

class Reader {
  pos = 0;
  constructor(public buf: Uint8Array) {}
  byte(): number { return this.buf[this.pos++]; }
  uleb(): number {
    let r = 0, shift = 0, b: number;
    do { b = this.buf[this.pos++]; r += (b & 0x7f) * 2 ** shift; shift += 7; } while (b & 0x80);
    return r;
  }
  skipLeb(): void { while (this.buf[this.pos++] & 0x80); }
  bytes(n: number): Uint8Array { const s = this.buf.subarray(this.pos, this.pos + n); this.pos += n; return s; }
  name(): string { return new TextDecoder().decode(this.bytes(this.uleb())); }
}

function uleb(n: number): number[] {
  const out: number[] = [];
  do { let b = n & 0x7f; n = Math.floor(n / 128); if (n) b |= 0x80; out.push(b); } while (n);
  return out;
}
function sleb(n: number): number[] {
  const out: number[] = [];
  for (;;) {
    const b = n & 0x7f; n >>= 7;
    if ((n === 0 && !(b & 0x40)) || (n === -1 && b & 0x40)) { out.push(b); return out; }
    out.push(b | 0x80);
  }
}

/** Advance the reader past one instruction's immediates. Throws on opcodes we do not allow. */
function skipImmediates(r: Reader, op: number): void {
  if (op === 0x02 || op === 0x03 || op === 0x04) { r.skipLeb(); return; } // block type
  if (op === 0x0c || op === 0x0d || op === 0x10 || op === 0x12 || (op >= 0x20 && op <= 0x26) || op === 0xd2) { r.skipLeb(); return; }
  if (op === 0x0e) { const n = r.uleb(); for (let i = 0; i <= n; i++) r.skipLeb(); return; }
  if (op === 0x11 || op === 0x13) { r.skipLeb(); r.skipLeb(); return; }
  if (op === 0x1c) { const n = r.uleb(); r.pos += n; return; }
  if (op >= 0x28 && op <= 0x3e) { r.skipLeb(); r.skipLeb(); return; }
  if (op === 0x3f || op === 0x40 || op === 0xd0) { r.skipLeb(); return; }
  if (op === 0x41 || op === 0x42) { r.skipLeb(); return; }
  if (op === 0x43) { r.pos += 4; return; }
  if (op === 0x44) { r.pos += 8; return; }
  if (op === 0xfc) {
    const sub = r.uleb();
    if (sub <= 7) return;
    if (sub === 8 || sub === 10 || sub === 12 || sub === 14) { r.skipLeb(); r.skipLeb(); return; }
    if (sub === 9 || sub === 11 || sub === 13 || sub === 15 || sub === 16 || sub === 17) { r.skipLeb(); return; }
    throw new Error(`unsupported instruction 0xfc ${sub}`);
  }
  if (op <= 0x01 || op === 0x05 || op === 0x0b || op === 0x0f || op === 0x1a || op === 0x1b || (op >= 0x45 && op <= 0xc4) || op === 0xd1) return;
  throw new Error(`unsupported instruction 0x${op.toString(16)}`);
}

function instrumentBody(body: Uint8Array, meterIdx: number): Uint8Array {
  const r = new Reader(body);
  const localGroups = r.uleb();
  for (let i = 0; i < localGroups; i++) { r.skipLeb(); r.byte(); }
  const codeStart = r.pos;
  // Split the code into straight-line segments. A segment starts at the function entry and after
  // every block/loop/if opener, else, end and br_if, so its instructions always run together.
  // Each segment is charged once, at its start, for the instructions it holds.
  const segments: { at: number; count: number }[] = [];
  let seg = { at: codeStart, count: 0 };
  while (r.pos < body.length) {
    const op = r.byte();
    skipImmediates(r, op);
    const structural = op === 0x02 || op === 0x03 || op === 0x05 || op === 0x0b || op === 0x01;
    if (!structural) seg.count++;
    if (op === 0x02 || op === 0x03 || op === 0x04 || op === 0x05 || op === 0x0b || op === 0x0d) {
      if (seg.count > 0) segments.push(seg);
      seg = { at: r.pos, count: 0 };
    }
  }
  if (seg.count > 0) segments.push(seg);
  const out: number[] = [];
  let last = 0;
  for (const sg of segments) {
    for (let i = last; i < sg.at; i++) out.push(body[i]);
    out.push(0x41, ...sleb(sg.count), 0x10, ...uleb(meterIdx));
    last = sg.at;
  }
  for (let i = last; i < body.length; i++) out.push(body[i]);
  return Uint8Array.from(out);
}

/** Call-stack allowance, in units: a call uses 8 plus one per parameter and local. */
export const STACK_UNITS = 16384;
/** What the hard meter is called with when the call stack allowance is used up. */
export const DEPTH_SIGNAL = -1;
const ORDER = [1, 2, 3, 4, 5, 13, 6, 7, 8, 9, 12, 10, 11]; // the order sections must appear in

function vec(items: number[][]): number[] { return [...uleb(items.length), ...items.flat()]; }
function nameBytes(text: string): number[] { const b = [...new TextEncoder().encode(text)]; return [...uleb(b.length), ...b]; }

export function instrument(wasm: Uint8Array): Uint8Array {
  const r = new Reader(wasm);
  r.pos = 8;
  const sections: { id: number; payload: Uint8Array }[] = [];
  while (r.pos < wasm.length) {
    const id = r.byte();
    const size = r.uleb();
    sections.push({ id, payload: r.bytes(size) });
  }
  // Imports: find the two meter functions and count imported functions.
  let hard = -1, soft = -1, importedFuncs = 0, importedGlobals = 0;
  const imp = sections.find((s) => s.id === 2);
  if (imp) {
    const ir = new Reader(imp.payload);
    const n = ir.uleb();
    for (let i = 0; i < n; i++) {
      const mod = ir.name(), field = ir.name(), kind = ir.byte();
      if (kind === 0) {
        ir.skipLeb();
        if (mod === 'env' && field === '__meter') hard = importedFuncs;
        if (mod === 'env' && field === '__meterSoft') soft = importedFuncs;
        importedFuncs++;
      } else if (kind === 1) { ir.byte(); const fl = ir.byte(); ir.skipLeb(); if (fl & 1) ir.skipLeb(); }
      else if (kind === 2) { const fl = ir.byte(); ir.skipLeb(); if (fl & 1) ir.skipLeb(); }
      else if (kind === 3) { ir.byte(); ir.byte(); importedGlobals++; }
      else throw new Error(`unsupported import kind ${kind}`);
    }
  }
  if (hard < 0 || soft < 0) throw new Error('meter imports missing');
  // Function names, to tell library code from the agent's.
  const names = new Map<number, string>(), globalNames = new Map<number, string>();
  for (const s of sections) {
    if (s.id !== 0) continue;
    const nr = new Reader(s.payload);
    if (nr.name() !== 'name') continue;
    while (nr.pos < s.payload.length) {
      const sub = nr.byte(), size = nr.uleb(), end = nr.pos + size;
      if (sub === 1 || sub === 7) { const n = nr.uleb(); for (let i = 0; i < n; i++) { const idx = nr.uleb(); (sub === 1 ? names : globalNames).set(idx, nr.name()); } }
      nr.pos = end;
    }
  }
  // How many parameters each function type takes, and the type of each function defined here.
  const paramCount: number[] = [];
  const types = sections.find((s) => s.id === 1);
  if (types) {
    const tr = new Reader(types.payload);
    const n = tr.uleb();
    for (let i = 0; i < n; i++) {
      if (tr.byte() !== 0x60) throw new Error('unsupported type');
      const p = tr.uleb(); tr.pos += p;
      const res = tr.uleb(); tr.pos += res;
      paramCount.push(p);
    }
  }
  const funcTypes: number[] = [];
  const funcs = sections.find((s) => s.id === 3);
  if (funcs) { const fr = new Reader(funcs.payload); const n = fr.uleb(); for (let i = 0; i < n; i++) funcTypes.push(fr.uleb()); }

  // A new global holds the call-stack use. Every global, old and new, is exported.
  let globals = sections.find((s) => s.id === 6);
  if (!globals) { globals = { id: 6, payload: Uint8Array.from([0]) }; sections.push(globals); }
  const gr = new Reader(globals.payload);
  const definedGlobals = gr.uleb();
  const sp = importedGlobals + definedGlobals;
  globals.payload = Uint8Array.from([...uleb(definedGlobals + 1), ...globals.payload.subarray(gr.pos), 0x7f, 0x01, 0x41, 0x00, 0x0b]);
  let exportsSec = sections.find((s) => s.id === 7);
  if (!exportsSec) { exportsSec = { id: 7, payload: Uint8Array.from([0]) }; sections.push(exportsSec); }
  const er = new Reader(exportsSec.payload);
  const exportCount = er.uleb();
  const extra: number[][] = [[...nameBytes('__sp'), 0x03, ...uleb(sp)]];
  const used = new Set<string>();
  for (let g = 0; g < sp; g++) {
    let name = 'g:' + (globalNames.get(g) ?? `~global${g}`);
    if (used.has(name)) name += '#' + g;
    used.add(name);
    extra.push([...nameBytes(name), 0x03, ...uleb(g)]);
  }
  exportsSec.payload = Uint8Array.from([...uleb(exportCount + extra.length), ...exportsSec.payload.subarray(er.pos), ...extra.flat()]);

  const code = sections.find((s) => s.id === 10);
  if (code && funcs) {
    const cr = new Reader(code.payload);
    const n = cr.uleb();
    const wrappers: number[][] = [], inners: number[][] = [];
    for (let i = 0; i < n; i++) {
      const size = cr.uleb();
      const body = cr.bytes(size);
      const name = names.get(importedFuncs + i) ?? '~unnamed';
      // Top-level initialisers compile into ~start, and the optimiser inlines agent code there,
      // so it must be interruptible. Aborting it only ever discards a program that is being checked.
      const isLibrary = name.startsWith('~') && name !== '~start';
      const nb = instrumentBody(body, isLibrary ? soft : hard);
      inners.push([...uleb(nb.length), ...nb]);

      const lr = new Reader(body);
      let locals = 0;
      for (let k = lr.uleb(); k > 0; k--) { locals += lr.uleb(); lr.byte(); }
      const params = paramCount[funcTypes[i]] ?? 0, cost = sleb(8 + params + locals);
      const w = [
        0x00, // no locals
        0x23, ...uleb(sp), 0x41, ...cost, 0x6a, 0x24, ...uleb(sp),
        0x23, ...uleb(sp), 0x41, ...sleb(STACK_UNITS), 0x4b, 0x04, 0x40, 0x41, ...sleb(DEPTH_SIGNAL), 0x10, ...uleb(hard), 0x0b,
      ];
      for (let k = 0; k < params; k++) w.push(0x20, ...uleb(k));
      w.push(0x10, ...uleb(importedFuncs + n + i));
      w.push(0x23, ...uleb(sp), 0x41, ...cost, 0x6b, 0x24, ...uleb(sp), 0x0b);
      wrappers.push([...uleb(w.length), ...w]);
    }
    code.payload = Uint8Array.from([...uleb(2 * n), ...wrappers.flat(), ...inners.flat()]);
    funcs.payload = Uint8Array.from(vec([...funcTypes, ...funcTypes].map((t) => uleb(t))));
  }
  sections.sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
  const parts: number[] = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
  for (const s of sections) {
    if (s.id === 0) continue; // drop names and other custom sections: smaller programs
    parts.push(s.id, ...uleb(s.payload.length));
    for (let k = 0; k < s.payload.length; k++) parts.push(s.payload[k]);
  }
  return Uint8Array.from(parts);
}
