import asc from 'assemblyscript/asc';
import { instrument } from './meter';
import { BotInstance } from './runtime';
import { BOT_PRELUDE, BOT_IMPORTS } from './prelude';
import { RULES } from '../config';

export type CompileResult = { ok: true; wasm: Uint8Array } | { ok: false; errors: string };

export interface CompileTarget { prelude: string; imports: Set<string>; entry: string; entrySignature: string }
export const BOT_TARGET: CompileTarget = { prelude: BOT_PRELUDE, imports: BOT_IMPORTS, entry: 'tick', entrySignature: 'export function tick(): void' };

let queue: Promise<unknown> = Promise.resolve();

/** Compile agent-written AssemblyScript to a metered WASM program, or explain why not. */
export function compileProgram(source: string, target: CompileTarget = BOT_TARGET): Promise<CompileResult> {
  const key = target.entry + '\0' + source;
  const hit = cache.get(key);
  if (hit) return hit;
  const job = queue.then(() => compileNow(source, target));
  queue = job.catch(() => undefined);
  // Compiling is deterministic, so the same text need only be compiled once per process.
  if (cache.size >= 256) cache.delete(cache.keys().next().value!);
  cache.set(key, job);
  return job;
}
const cache = new Map<string, Promise<CompileResult>>();

async function compileNow(source: string, target: CompileTarget): Promise<CompileResult> {
  if (typeof source !== 'string' || !source.trim()) return { ok: false, errors: 'source is empty' };
  if (source.length > 200_000) return { ok: false, errors: 'source is too long' };
  let wasm: Uint8Array | undefined;
  let stderr = '';
  const { error } = await asc.main(
    ['bot.ts', '--runtime', 'minimal', '--exportRuntime', '-O1', '--debug', '--initialMemory', '1', '--maximumMemory', '1', '--disable', 'bulk-memory', '--outFile', 'bot.wasm'],
    {
      readFile: (name: string) => (name === 'bot.ts' ? target.prelude + '\n' + source : null),
      writeFile: (name: string, contents: string | Uint8Array) => { if (name === 'bot.wasm' && typeof contents !== 'string') wasm = contents; },
      listFiles: () => [],
      stdout: { write: () => true } as any,
      stderr: { write: (s: string | Uint8Array) => { stderr += typeof s === 'string' ? s : new TextDecoder().decode(s); return true; } } as any,
    },
  );
  if (error || !wasm) return { ok: false, errors: fixLines(stderr || String(error?.message ?? 'compile failed')) };

  let metered: Uint8Array;
  try { metered = instrument(wasm); } catch (e) { return { ok: false, errors: `program uses something the arena does not allow: ${(e as Error).message}` }; }
  if (metered.length > RULES.programBytes) return { ok: false, errors: `compiled program is ${metered.length} bytes; the limit is ${RULES.programBytes}` };

  const module = new WebAssembly.Module(metered as BufferSource);
  const bad = WebAssembly.Module.imports(module).filter((i) => i.module !== 'env' || !target.imports.has(i.name));
  if (bad.length) {
    return { ok: false, errors: `program needs host functions the arena does not provide: ${bad.map((i) => `${i.module}.${i.name}`).join(', ')}. ` +
      'There is no clock, no Math.random (use random()), no console and no I/O.' };
  }
  if (!WebAssembly.Module.exports(module).some((e) => e.name === target.entry && e.kind === 'function'))
    return { ok: false, errors: `program must contain "${target.entrySignature}"` };
  // Start-up (top-level initialisers) must finish within the start-up budget.
  try {
    new BotInstance(metered, () => new Proxy({}, { get: () => () => 0 }) as any, target.entry);
  } catch (e) {
    return { ok: false, errors: `program fails during start-up (top-level code): ${(e as Error).message || 'ran past the start-up step budget'}` };
  }
  return { ok: true, wasm: metered };
}

/** The prelude occupies line 1, so shift reported line numbers back by one. */
function fixLines(text: string): string {
  return text
    .replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/in bot\.ts\((\d+),/g, (_m, l) => `in bot.ts(${Number(l) - 1},`)
    .replace(/^(\s*)(\d+)( │)/gm, (_m, sp, l, bar) => `${sp}${Number(l) - 1}${bar}`);
}
