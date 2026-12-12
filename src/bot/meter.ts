// Step metering: rewrite a WASM binary so every function entry and every loop iteration
// calls a host "meter" function with the number of instructions in that region.
// Library code (names starting with "~") calls the soft meter, which never interrupts.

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
  // Pass 1: count instructions per region. Region 0 is the function; each loop opens a new one.
  const counts: number[] = [0];
  const blockStack: number[] = []; // region id owned by each open block, or -1
  const regionStack: number[] = [0];
  const loopRegionAt = new Map<number, number>(); // byte offset just after a loop's block type -> region
  while (r.pos < body.length) {
    const op = r.byte();
    counts[regionStack[regionStack.length - 1]]++;
    skipImmediates(r, op);
    if (op === 0x03) {
      const id = counts.length; counts.push(0);
      loopRegionAt.set(r.pos, id);
      blockStack.push(id); regionStack.push(id);
    } else if (op === 0x02 || op === 0x04) {
      blockStack.push(-1);
    } else if (op === 0x0b) {
      const b = blockStack.pop();
      if (b !== undefined && b !== -1) regionStack.pop();
    }
  }
  // Pass 2: copy, inserting meter calls.
  const call = (n: number) => [0x41, ...sleb(n), 0x10, ...uleb(meterIdx)];
  const out: number[] = [];
  for (let i = 0; i < codeStart; i++) out.push(body[i]);
  out.push(...call(counts[0]));
  let last = codeStart;
  for (const [off, id] of [...loopRegionAt].sort((a, b) => a[0] - b[0])) {
    for (let i = last; i < off; i++) out.push(body[i]);
    out.push(...call(counts[id]));
    last = off;
  }
  for (let i = last; i < body.length; i++) out.push(body[i]);
  return Uint8Array.from(out);
}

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
  let hard = -1, soft = -1, importedFuncs = 0;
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
      else if (kind === 3) { ir.byte(); ir.byte(); }
      else throw new Error(`unsupported import kind ${kind}`);
    }
  }
  if (hard < 0 || soft < 0) throw new Error('meter imports missing');
  // Function names, to tell library code from the agent's.
  const names = new Map<number, string>();
  for (const s of sections) {
    if (s.id !== 0) continue;
    const nr = new Reader(s.payload);
    if (nr.name() !== 'name') continue;
    while (nr.pos < s.payload.length) {
      const sub = nr.byte(), size = nr.uleb(), end = nr.pos + size;
      if (sub === 1) { const n = nr.uleb(); for (let i = 0; i < n; i++) { const idx = nr.uleb(); names.set(idx, nr.name()); } }
      nr.pos = end;
    }
  }
  const code = sections.find((s) => s.id === 10);
  if (code) {
    const cr = new Reader(code.payload);
    const n = cr.uleb();
    const out: number[] = [...uleb(n)];
    for (let i = 0; i < n; i++) {
      const size = cr.uleb();
      const body = cr.bytes(size);
      const name = names.get(importedFuncs + i) ?? '~unnamed';
      // Top-level initialisers compile into ~start, and the optimiser inlines agent code there,
      // so it must be interruptible. Aborting it only ever discards a program that is being checked.
      const isLibrary = name.startsWith('~') && name !== '~start';
      const nb = instrumentBody(body, isLibrary ? soft : hard);
      out.push(...uleb(nb.length));
      for (let k = 0; k < nb.length; k++) out.push(nb[k]);
    }
    code.payload = Uint8Array.from(out);
  }
  const parts: number[] = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
  for (const s of sections) {
    if (s.id === 0) continue; // drop names and other custom sections: smaller programs
    parts.push(s.id, ...uleb(s.payload.length));
    for (let k = 0; k < s.payload.length; k++) parts.push(s.payload[k]);
  }
  return Uint8Array.from(parts);
}
