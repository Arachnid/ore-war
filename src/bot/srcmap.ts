// Which line of an agent's source a place in its metered program comes from.
//
// Since release 20 a tick that runs out of steps stops where it is, and agents were told that a design ran out but
// never where: MiniMax M4 spent a 20-call wake-up guessing, and a MiMo army never reached fire() for 1,200 ticks. So
// a trap or an out-of-steps stop names the source line it happened on.
//
// The compiler writes a source map beside the program (compile.ts). The meter moves every function and puts calls
// into it (meter.ts, CodeMove), so the map is read once, at compile time, into a LineTable over the metered
// program's offsets. The table is kept beside the program, never in it (a replay's programs must stay what their
// source compiles to) and never shown to an agent. At a stop, the places on the call stack (V8's stack trace, or
// the interpreter's own frames) are looked up, innermost first, and the first in the agent's own code names the
// line. Nothing here runs unless a program stops, and nothing it finds changes how a match plays: it is reporting
// only, so a program whose table is not to hand (a replay's program read back on Cloudflare Workers, where nothing
// is compiled) stops exactly as it would have, unnamed.
//
// Layer F (the per-line profiler) reuses lineAt and the table: any offset in a metered program to a line.
import { movedOffset, type CodeMove } from './meter';

/** Lines by offset in a metered program: `lines[i]` from `offsets[i]` up to the next offset. Lines count from 1 in
 *  the agent's own source, as their editor shows it. 0: code that is not the agent's (the library, the arena's own
 *  definitions, the meter's wrappers). Negative: library code the optimiser inlined into the agent's own function
 *  (string concatenation, toString), counted to the agent's line before it, as -line. */
export interface LineTable { offsets: Int32Array; lines: Int32Array }

/** Where a program's run stopped. `inCall`: the steps ran out inside a call made on that line (a library function,
 *  or a host call such as pathDir that charges steps), and the run stopped at the next step after it. */
export interface StopAt { line: number; inCall?: boolean }

/** The file the compiler is given: the arena's definitions on its first line, the agent's source after them. */
export const SOURCE_FILE = 'bot.ts';

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_VALUE = new Int8Array(128).fill(-1);
for (let i = 0; i < B64.length; i++) B64_VALUE[B64.charCodeAt(i)] = i;

/** A source map's segments on its first generated line (a wasm map has only that one: the column is the offset in
 *  the module), as [offset, source index, source line from 0]; -1 and -1 for a segment that names no source. */
export function mapSegments(mappings: string): [number, number, number][] {
  const out: [number, number, number][] = [];
  let col = 0, src = 0, line = 0;
  for (const seg of mappings.split(';')[0].split(',')) {
    if (!seg) continue;
    const f: number[] = [];
    let v = 0, shift = 0;
    for (let i = 0; i < seg.length; i++) {
      const d = B64_VALUE[seg.charCodeAt(i)] ?? -1;
      if (d < 0) return out; // not a map we can read: what came before stands
      v += (d & 31) << shift;
      if (d & 32) { shift += 5; continue; }
      f.push(v & 1 ? -(v >>> 1) : v >>> 1);
      v = 0; shift = 0;
    }
    col += f[0] ?? 0;
    if (f.length < 4) { out.push([col, -1, -1]); continue; }
    src += f[1]; line += f[2];
    out.push([col, src, line]);
  }
  return out;
}

/**
 * The line table of a metered program, from the compiler's source map (its JSON text) and where the meter moved
 * each function. Null when the map cannot be read.
 */
export function lineTable(mapText: string, moves: readonly CodeMove[]): LineTable | null {
  let map: { sources?: unknown; mappings?: unknown };
  try { map = JSON.parse(mapText); } catch { return null; }
  if (!Array.isArray(map.sources) || typeof map.mappings !== 'string') return null;
  const mine = map.sources.indexOf(SOURCE_FILE);
  // [offset, line, whether a function starts there]
  const at: [number, number, boolean][] = [];
  // Every function starts with no line, so that one without a mapping (the meter's wrappers, a library function)
  // does not take the last line of the one before it.
  for (const m of moves) at.push([m.to, 0, true]);
  for (const [offset, src, line] of mapSegments(map.mappings)) {
    const to = movedOffset(moves, offset);
    // Source line 0 of bot.ts is the arena's definitions; line n after it is the agent's line n.
    if (to >= 0) at.push([to, src === mine && mine >= 0 && line > 0 ? line : 0, false]);
  }
  at.sort((a, b) => a[0] - b[0]); // stable: at one offset the mapping, pushed after the function's start, wins
  const offsets: number[] = [], lines: number[] = [];
  let last = 0; // the agent's last line in this function
  for (const [o, l, start] of at) {
    if (start) last = 0;
    else if (l) last = l;
    // `s += 'abc' + i.toString()` inlines the library's code into the agent's function: at -O1 its steps ran out
    // there, mapped to ~lib, and no line was found (seen in this module's tests).
    const v = l || -last;
    if (offsets.length && offsets[offsets.length - 1] === o) { lines[lines.length - 1] = v; continue; }
    offsets.push(o); lines.push(v);
  }
  return { offsets: Int32Array.from(offsets), lines: Int32Array.from(lines) };
}

/** The agent's line an offset in the metered program counts towards (library code inlined after a line counts to
 *  it), or 0 if it is not the agent's code. */
export function lineAt(t: LineTable, offset: number): number {
  let lo = 0, hi = t.offsets.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (t.offsets[mid] <= offset) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found < 0 ? 0 : Math.abs(t.lines[found]);
}

/** The first of these places (innermost first) that is in the agent's own code, as a line; 0 if none is. */
export function firstLine(t: LineTable, offsets: readonly number[]): number {
  for (const o of offsets) { const l = lineAt(t, o); if (l) return l; }
  return 0;
}

/** The places in a metered program on a V8 stack trace, innermost first, as offsets in the module. */
export function stackOffsets(stack: string | undefined): number[] {
  const out: number[] = [];
  if (stack) for (const m of stack.matchAll(/wasm-function\[\d+\]:0x([0-9a-f]+)/g)) out.push(parseInt(m[1], 16));
  return out;
}

type Site = { getFileName(): string | null | undefined; getPosition?(): number; toString(): string };
/**
 * The places in a metered program on the stack where an error was thrown, innermost first, read from V8's call
 * sites. Formatting the stack as text cost about 18 µs a stop, and an army out of steps stops every tick; the call
 * sites cost almost nothing. Where they cannot be read (an error whose stack was already formatted, an engine
 * without positions), the text is read instead.
 */
export function errorOffsets(e: unknown): number[] {
  if (!(e instanceof Error)) return [];
  const E = Error as unknown as { prepareStackTrace?: (e: Error, sites: Site[]) => unknown };
  const keep = E.prepareStackTrace;
  let found: number[] | null = null;
  E.prepareStackTrace = (err, sites) => {
    const wasm = sites.filter((s) => s.getFileName()?.startsWith('wasm://'));
    if (wasm.every((s) => typeof s.getPosition === 'function')) { found = wasm.map((s) => s.getPosition!()); return `${err}`; }
    return `${err}${sites.map((s) => `\n    at ${s}`).join('')}`;
  };
  let text: unknown;
  try { text = e.stack; } finally { E.prepareStackTrace = keep; }
  return found ?? stackOffsets(typeof text === 'string' ? text : undefined);
}

// Tables are kept by the program they belong to: by the very bytes first, and by their content for a copy of them
// (a design read back from a saved match, a program carried to another instance), until the process ends.
const byBytes = new WeakMap<Uint8Array, LineTable | null>();
const byContent = new Map<string, LineTable>();
const KEPT = 1024;

/** A short key for a program's bytes, the same for a copy of them. */
export function contentKey(wasm: Uint8Array): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ wasm.length;
  for (let i = 0; i < wasm.length; i++) { a = Math.imul(a ^ wasm[i], 0x01000193); b = Math.imul(b + wasm[i], 0x5bd1e995) ^ (b >>> 15); }
  return `${wasm.length}:${(a >>> 0).toString(36)}:${(b >>> 0).toString(36)}`;
}

/** Keep the line table of a metered program, for linesOf. */
export function rememberLines(wasm: Uint8Array, t: LineTable): void {
  byBytes.set(wasm, t);
  const key = contentKey(wasm);
  byContent.delete(key);
  if (byContent.size >= KEPT) byContent.delete(byContent.keys().next().value!);
  byContent.set(key, t);
}

/** The line table of a metered program compiled in this process, or null. */
export function linesOf(wasm: Uint8Array): LineTable | null {
  const hit = byBytes.get(wasm);
  if (hit !== undefined) return hit;
  const t = byContent.get(contentKey(wasm)) ?? null;
  byBytes.set(wasm, t);
  return t;
}

/** How a report names where a run stopped: "at bots/tug.ts:84", or "at line 84" when the source has no file name,
 *  and "in a call at …" when the steps ran out inside a call made there. */
export function stopText(at: StopAt, file?: string): string {
  return `${at.inCall ? 'in a call at' : 'at'} ${file ? `${file}:${at.line}` : `line ${at.line}`}`;
}

/** A StopAt as a short text key, for counting stops by where they happened; stopFromKey reads it back. */
export function stopKey(at: StopAt): string { return at.inCall ? `${at.line}c` : `${at.line}`; }
export function stopFromKey(key: string): StopAt { const line = parseInt(key, 10); return key.endsWith('c') ? { line, inCall: true } : { line }; }

/** A stopped run as a report says it, from BotInstance.runTick's `trap` and `at`: "ran out of steps at
 *  bots/tug.ts:84", "trapped at bots/tug.ts:12: abort", "stopped for good: call depth". */
export function trapText(why: string, at?: StopAt, file?: string): string {
  const where = at ? ` ${stopText(at, file)}` : '';
  if (why === 'budget') return `ran out of steps${where}`;
  const cut = why.indexOf(': ');
  const head = cut < 0 ? why : why.slice(0, cut), rest = cut < 0 ? '' : why.slice(cut + 2);
  return `${head === 'trap' ? 'trapped' : head}${where}${rest ? `: ${rest}` : ''}`;
}
