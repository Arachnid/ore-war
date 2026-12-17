import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { instrument, type CodeMove } from './meter';
import { lineTable, rememberLines, stopText, type LineTable } from './srcmap';
import { BotInstance, moduleFor } from './runtime';
import { BOT_PRELUDE, BOT_IMPORTS } from './prelude';
import { HARNESS, RULES } from '../config';

/** `lines`: which source line each place in the program comes from (srcmap.ts), null if the compiler's source map
 *  could not be read. It is also kept for linesOf(wasm), so that a stop can be named wherever the program runs. */
export type CompileResult = { ok: true; wasm: Uint8Array; lines: LineTable | null } | { ok: false; errors: string };

export interface CompileTarget { prelude: string; imports: Set<string>; entry: string; entrySignature: string }
export const BOT_TARGET: CompileTarget = { prelude: BOT_PRELUDE, imports: BOT_IMPORTS, entry: 'tick', entrySignature: 'export function tick(): void' };

let queue: Promise<unknown> = Promise.resolve();

export interface CompileOptions { /** How long the compiler may take before the source is rejected. */ timeoutMs?: number }

/** Compile agent-written AssemblyScript to a metered WASM program, or explain why not. */
export function compileProgram(source: string, target: CompileTarget = BOT_TARGET, opts: CompileOptions = {}): Promise<CompileResult> {
  const key = target.entry + '\0' + source;
  const hit = cache.get(key);
  if (hit) return hit;
  const job = queue.then(() => compileNow(source, target, opts.timeoutMs ?? HARNESS.compileTimeoutMs));
  queue = job.catch(() => undefined);
  // Compiling is deterministic, so the same text need only be compiled once per process.
  if (cache.size >= 256) cache.delete(cache.keys().next().value!);
  cache.set(key, job);
  return job;
}
const cache = new Map<string, Promise<CompileResult>>();

const FLAGS = ['bot.ts', '--runtime', 'minimal', '--exportRuntime', '-O1', '--debug', '--initialMemory', '1', '--maximumMemory', '1', '--disable', 'bulk-memory', '--outFile', 'bot.wasm', '--sourceMap'];

/**
 * Compiler output kept on disk, so that a process need not load the compiler for text it has compiled before.
 * `ORE_WAR_COMPILE_CACHE` names the directory; without it nothing is read or written. The runner's image is built
 * with the example programs in it (src/server/precompile.ts), which is what every match starts with. What is kept
 * is the compiler's own output for exactly this text, compiler version and flags; it then goes through the same
 * metering and checks as fresh output. Only a process with `ORE_WAR_COMPILE_CACHE_WRITE=1` adds to it. The source
 * map is kept beside it (.map), for naming the lines programs stop on; a program kept without one runs the same.
 */
let compilerVersion: string | undefined;
function storedPath(text: string): string | null {
  const dir = process.env.ORE_WAR_COMPILE_CACHE;
  if (!dir) return null;
  compilerVersion ??= String((createRequire(import.meta.url)('assemblyscript/package.json') as { version: string }).version);
  return join(dir, createHash('sha256').update(JSON.stringify([compilerVersion, FLAGS, text])).digest('hex') + '.wasm');
}
function readStored(text: string): { wasm: Uint8Array; map?: string } | null {
  const path = storedPath(text);
  if (!path) return null;
  let wasm: Uint8Array;
  try { wasm = new Uint8Array(readFileSync(path)); } catch { return null; }
  try { return { wasm, map: readFileSync(path.replace(/\.wasm$/, '.map'), 'utf8') }; } catch { return { wasm }; }
}
function writeStored(text: string, wasm: Uint8Array, map: string | undefined): void {
  const path = storedPath(text);
  if (!path || process.env.ORE_WAR_COMPILE_CACHE_WRITE !== '1') return;
  try {
    mkdirSync(process.env.ORE_WAR_COMPILE_CACHE!, { recursive: true });
    // The map first: a program found in the cache is taken with whatever map is beside it.
    const files: [string, Uint8Array | string][] = [...(map ? [[path.replace(/\.wasm$/, '.map'), map] as [string, string]] : []), [path, wasm]];
    for (const [file, data] of files) {
      writeFileSync(file + '.part', data);
      renameSync(file + '.part', file); // whole or not there: another process may be reading
    }
  } catch { /* a cache that cannot be written is only slower */ }
}

interface AscReply { wasm?: Uint8Array; map?: string; stderr: string; error: string | null; gaveUp?: string }
/** The compiler's worker thread, and whether it has loaded the compiler yet. */
interface Compiler { w: Worker; ready: Promise<boolean> }
let compiler: Compiler | null = null;
let jobs = 0;
let busy = 0; // compiles in hand: the worker keeps the process alive while there is one

function startCompiler(): Compiler {
  // `execArgv: []`: the worker is plain JavaScript and must not inherit this process's loaders. Under tsx (how the
  // runner is started) the inherited loader put the whole compiler through a transform on every start: 30 s on half
  // a vCPU, against 3 s without it.
  const w = new Worker(new URL('./asc-worker.mjs', import.meta.url) as unknown as import('node:url').URL, { execArgv: [], stdout: true, stderr: true, resourceLimits: { maxOldGenerationSizeMb: HARNESS.compileMemoryMb } });
  w.stdout.resume(); w.stderr.resume(); // the compiler's crash banner is not ours to print
  const ready = new Promise<boolean>((done) => {
    const settle = (ok: boolean) => { clearTimeout(timer); w.off('message', onMessage); w.off('exit', onGone); w.off('error', onGone); done(ok); };
    const onMessage = (m: { ready?: boolean }) => { if (m.ready) settle(true); };
    const onGone = () => settle(false);
    const timer = setTimeout(() => settle(false), HARNESS.compilerStartMs);
    w.on('message', onMessage); w.once('exit', onGone); w.once('error', onGone);
  });
  w.once('error', () => undefined); // a worker that dies idle must not take the process with it
  return { w, ready };
}

/**
 * Load the compiler now, so that the first compile does not wait for it. Loading takes seconds on a fast machine
 * and half a minute on half a vCPU; it is never counted against a program's compile time.
 */
export async function warmCompiler(): Promise<boolean> {
  const c = compiler ?? (compiler = startCompiler());
  c.w.ref();
  const ok = await c.ready;
  if (!ok) { if (compiler === c) compiler = null; void c.w.terminate(); }
  else if (!busy) c.w.unref();
  return ok;
}

/** Run the compiler in a worker thread that can be stopped. One job at a time (callers queue). */
async function runCompiler(text: string, timeoutMs: number): Promise<AscReply> {
  const c = compiler ?? (compiler = startCompiler());
  const w = c.w;
  w.ref();
  busy++;
  if (!(await c.ready)) {
    busy--;
    if (compiler === c) compiler = null;
    void w.terminate();
    return { stderr: '', error: 'crashed', gaveUp: 'the compiler could not be started' };
  }
  return new Promise((done) => {
    const id = ++jobs;
    const finish = (reply: AscReply, keep: boolean) => {
      clearTimeout(timer);
      busy--;
      w.off('message', onMessage); w.off('exit', onExit); w.off('error', onError);
      if (keep) { if (!busy) w.unref(); } else { if (compiler === c) compiler = null; void w.terminate(); }
      done(reply);
    };
    const onMessage = (m: AscReply & { id: number }) => { if (m.id === id) finish(m, true); };
    const onExit = () => finish({ stderr: '', error: 'crashed', gaveUp: 'the compiler crashed on this source' }, false);
    const onError = () => finish({ stderr: '', error: 'crashed', gaveUp: 'the compiler crashed or ran out of memory on this source' }, false);
    const timer = setTimeout(() => finish({ stderr: '', error: 'timeout', gaveUp: `the compiler took longer than ${Math.round(timeoutMs / 1000)} s on this source` }, false), timeoutMs);
    w.on('message', onMessage); w.once('exit', onExit); w.once('error', onError);
    w.postMessage({ id, text, flags: FLAGS });
  });
}

async function compileNow(source: string, target: CompileTarget, timeoutMs: number): Promise<CompileResult> {
  if (typeof source !== 'string' || !source.trim()) return { ok: false, errors: 'source is empty' };
  if (source.length > 200_000) return { ok: false, errors: 'source is too long' };
  const text = target.prelude + '\n' + source;
  const stored = readStored(text);
  const { wasm, map, stderr, error, gaveUp } = stored ? { ...stored, stderr: '', error: null, gaveUp: undefined } : await runCompiler(text, timeoutMs);
  if (!stored && wasm && !error && !gaveUp) writeStored(text, wasm, map);
  if (keepOutput && wasm && !error && !gaveUp) kept.set(text, { wasm, map });
  if (gaveUp) return { ok: false, errors: `${gaveUp}, so it was rejected. This usually means generics or @inline functions that expand without end. Simplify the program.` };
  if (error || !wasm) return { ok: false, errors: fixLines(stderr || error || 'compile failed') };

  let metered: Uint8Array;
  const moves: CodeMove[] = [];
  try { metered = instrument(wasm, moves); } catch (e) { return { ok: false, errors: `program uses something the arena does not allow: ${(e as Error).message}` }; }
  if (metered.length > RULES.programBytes) return { ok: false, errors: `compiled program is ${metered.length} bytes; the limit is ${RULES.programBytes}` };

  const module = moduleFor(metered);
  const bad = WebAssembly.Module.imports(module).filter((i) => i.module !== 'env' || !target.imports.has(i.name));
  if (bad.length) {
    return { ok: false, errors: `program needs host functions the arena does not provide: ${bad.map((i) => `${i.module}.${i.name}`).join(', ')}. ` +
      'There is no clock, no Math.random (use random()), no console and no I/O.' };
  }
  if (!WebAssembly.Module.exports(module).some((e) => e.name === target.entry && e.kind === 'function'))
    return { ok: false, errors: `program must contain "${target.entrySignature}"` };
  const lines = map ? lineTable(map, moves) : null;
  if (lines) rememberLines(metered, lines);
  // Start-up (top-level initialisers) must finish within the start-up budget.
  const probe = new BotInstance(metered, () => new Proxy({}, { get: () => () => 0 }) as any, target.entry);
  if (probe.dead) return { ok: false, errors: `program fails during start-up (top-level code${probe.deadAt ? `, ${stopText(probe.deadAt)}` : ''}): ${probe.dead}` };
  return { ok: true, wasm: metered, lines };
}

// The compiler's own output, kept by its text once keepCompilerOutput is called: a profiled build (profile.ts) is made
// from it. Only a process that profiles keeps it.
let keepOutput = false;
const kept = new Map<string, { wasm: Uint8Array; map?: string }>();
/** Keep the compiler's output of programs compiled from now on, for compilerOutput. */
export function keepCompilerOutput(): void { keepOutput = true; }

/** The compiler's own output for a source and its source map, as compileProgram had them, for a profiled build; it is
 *  compiled again if it was compiled before keepCompilerOutput. Null if it does not compile. */
export async function compilerOutput(source: string, target: CompileTarget = BOT_TARGET): Promise<{ wasm: Uint8Array; map?: string } | null> {
  const text = target.prelude + '\n' + source;
  const hit = kept.get(text) ?? readStored(text);
  if (hit) return hit;
  const job = queue.then(() => runCompiler(text, HARNESS.compileTimeoutMs));
  queue = job.catch(() => undefined);
  const r = await job;
  return r.wasm && !r.error && !r.gaveUp ? { wasm: r.wasm, map: r.map } : null;
}

/** The prelude occupies line 1, so shift reported line numbers back by one. */
function fixLines(text: string): string {
  const fixed = text
    .replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/in bot\.ts\((\d+),/g, (_m, l) => `in bot.ts(${Number(l) - 1},`)
    .replace(/^(\s*)(\d+)( │)/gm, (_m, sp, l, bar) => `${sp}${Number(l) - 1}${bar}`)
    // Line 0 is the arena's own definitions, all on one long line: no use to the reader.
    .split('\n').map((line) => (line.length > 200 ? line.slice(0, 80).trimEnd() + ' …' : line)).join('\n')
    .replace(/in bot\.ts\(0,\d+\)/g, "in the arena's own definitions");
  return /Duplicate identifier/.test(fixed)
    ? fixed + '\nThe arena already defines these names, so a program cannot reuse them: N, E, S, W, NE, SE, SW, NW, BOT, BASE, WRECK, ORE, CRYSTAL, and every host function. Pick another name.'
    : fixed;
}
