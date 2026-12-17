// A program that traps or runs out of steps is named with the line of its source it stopped on (src/bot/srcmap.ts).
// Since release 20 a tick that ran out of steps stopped silently: MiniMax M4 spent a 20-call wake-up guessing where,
// and a MiMo army never reached fire() for 1,200 ticks. Both engines must name the same line.
import asc from 'assemblyscript/asc';
import { describe, expect, it } from 'vitest';
import { compileProgram } from '../src/bot/compile';
import { instrument, movedOffset, type CodeMove } from '../src/bot/meter';
import { BOT_PRELUDE } from '../src/bot/prelude';
import { BotInstance, type HostCalls } from '../src/bot/runtime';
import { errorOffsets, firstLine, lineAt, lineTable, linesOf, mapSegments, stackOffsets, stopFromKey, stopKey, stopText, trapText } from '../src/bot/srcmap';
import { EXAMPLES } from '../src/harness/examples';

/** Every host call answers 0; pathDir charges `charge` steps, as path-finding does. */
const host = (charge: number) => (inst: BotInstance): HostCalls =>
  new Proxy({}, { get: (_t, k) => (k === 'pathDir' ? () => { inst.charge(charge); return 0; } : () => 0) }) as HostCalls;

async function wasm(source: string): Promise<Uint8Array> {
  const c = await compileProgram(source);
  if (!c.ok) throw new Error(c.errors);
  expect(c.lines).not.toBeNull();
  return c.wasm;
}
async function stop(source: string, engine: 'native' | 'interp', budget = 2000, charge = 0) {
  return new BotInstance(await wasm(source), host(charge), 'tick', { engine }).runTick(budget);
}

const SPIN = `let x = 0;\nexport function tick(): void {\n  move(E);\n  while (true) {\n    x++;\n  }\n}`;
const PATHS = `export function tick(): void {\n  let n = 0;\n  for (let i = 0; i < 3; i++) {\n    n += pathDir(1, 1);\n  }\n  move(n);\n}`;
const STRINGS = `export function tick(): void {\n  let s = '';\n  for (let i = 0; i < 1000; i++) {\n    s += 'abc' + i.toString();\n  }\n  move(s.length);\n}`;
const OUT_OF_RANGE = `const a = new StaticArray<i32>(2);\nexport function tick(): void {\n  let i = now() + 5;\n  move(a[i]);\n}`;
const DEEP = `function f(n: i32): i32 {\n  return n == 0 ? 0 : 1 + f(n - 1);\n}\nexport function tick(): void {\n  move(f(100000));\n}`;

describe('the line a run stopped on', () => {
  for (const engine of ['native', 'interp'] as const) {
    it(`on the ${engine} engine: out of steps in its own code, in a call, in inlined library code; a trap; too deep`, async () => {
      expect(await stop(SPIN, engine)).toMatchObject({ trap: 'budget', at: { line: 5 } });
      // pathDir's steps are charged inside the call: the run stops after it, so the call's line is named.
      expect(await stop(PATHS, engine, 2000, 1500)).toMatchObject({ trap: 'budget', at: { line: 4, inCall: true } });
      // String building is library code the optimiser puts into tick() itself: counted to the line it is on.
      expect(await stop(STRINGS, engine, 20000)).toMatchObject({ trap: 'budget', at: { line: 4, inCall: true } });
      // The trap is thrown in library code; the agent's line that called it is named.
      expect(await stop(OUT_OF_RANGE, engine)).toMatchObject({ trap: expect.stringMatching(/^trap: /), at: { line: 4 } });
      expect(await stop(DEEP, engine, 1e9)).toMatchObject({ trap: 'trap: call depth', at: { line: 2 } });
      // A run that does not stop names nothing.
      expect(await stop(PATHS, engine, 2000, 1)).toEqual({ steps: expect.any(Number) });
    });
  }

  it('is the same on both engines, and changes no step count', async () => {
    for (const src of [SPIN, PATHS, STRINGS, OUT_OF_RANGE]) expect(await stop(src, 'interp', 3000, 900)).toEqual(await stop(src, 'native', 3000, 900));
  });

  it('is named for a copy of the program, and not for a program compiled elsewhere', async () => {
    const w = await wasm(SPIN + '\n// copied');
    const copy = Uint8Array.from(w);
    expect(linesOf(copy)).toBe(linesOf(w));
    expect(new BotInstance(copy, host(0), 'tick', { engine: 'native' }).runTick(500).at).toEqual({ line: 5 });
    const changed = Uint8Array.from(w);
    changed[9]++; // other bytes: unknown (never run: only looked up)
    expect(linesOf(changed)).toBeNull();
  });

  it('names start-up code that fails, when the program is compiled', async () => {
    const r = await compileProgram(`const a = new StaticArray<i32>(4);\nconst x: i32 =\n  a[mapW() + 9];\nexport function tick(): void {}`);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toMatch(/^program fails during start-up \(top-level code, at line 3\): start-up code failed: /);
  });

  it('comes from a source map that changes nothing in the program', async () => {
    // A replay's programs must be what their source compiles to (src/replay/verify.ts), with or without the map.
    for (const e of EXAMPLES.slice(0, 3)) {
      const out: Uint8Array[] = [];
      for (const extra of [[], ['--sourceMap']]) {
        let w: Uint8Array | undefined;
        await asc.main(['bot.ts', '--runtime', 'minimal', '--exportRuntime', '-O1', '--debug', '--initialMemory', '1', '--maximumMemory', '1', '--disable', 'bulk-memory', '--outFile', 'bot.wasm', ...extra], {
          readFile: (n: string) => (n === 'bot.ts' ? BOT_PRELUDE + '\n' + e.source : null),
          writeFile: (n: string, c: Uint8Array | string) => { if (n === 'bot.wasm') w = c as Uint8Array; },
          listFiles: () => [],
        } as never);
        out.push(instrument(w!));
      }
      expect(Buffer.from(out[1]).equals(Buffer.from(out[0]))).toBe(true);
    }
  }, 60_000);
});

describe('the pieces', () => {
  it('reads source map segments', () => {
    // Offset 0 in source 0 line 0; offset +2 with no source; offset +3 in source 1 line 2; then a bad character.
    expect(mapSegments('AAAA,E,GCEA;ignored')).toEqual([[0, 0, 0], [2, -1, -1], [5, 1, 2]]);
    expect(mapSegments('AAAA,G!AA')).toEqual([[0, 0, 0]]);
    expect(mapSegments('gBAAA')).toEqual([[16, 0, 0]]); // a value over two digits
    expect(mapSegments('')).toEqual([]);
  });

  it('builds a table over the metered offsets, each function starting with no line', () => {
    const moves: CodeMove[] = [{ from: 100, size: 20, to: 200, ins: { at: [0, 10], len: [4, 5] } }, { from: 120, size: 10, to: 240, ins: { at: [], len: [] } }];
    expect(movedOffset(moves, 99)).toBe(-1);
    expect(movedOffset(moves, 100)).toBe(200); // at the meter's call put before it
    expect(movedOffset(moves, 105)).toBe(209);
    expect(movedOffset(moves, 110)).toBe(214);
    expect(movedOffset(moves, 111)).toBe(220);
    expect(movedOffset(moves, 125)).toBe(245);
    expect(movedOffset(moves, 130)).toBe(-1);
    // bot.ts line 3 at 105, library code at 111, bot.ts's line 0 (the arena's own) at 125.
    const map = JSON.stringify({ sources: ['~lib/x.ts', 'bot.ts'], mappings: 'yGCGA,MDHA,cCAA' });
    const t = lineTable(map, moves)!;
    expect([lineAt(t, 0), lineAt(t, 200), lineAt(t, 209), lineAt(t, 215), lineAt(t, 220), lineAt(t, 239), lineAt(t, 240), lineAt(t, 245)]).toEqual([0, 0, 3, 3, 3, 3, 0, 0]);
    expect(t.lines[t.offsets.indexOf(220)]).toBe(-3); // library code after line 3: counted to it
    expect(firstLine(t, [240, 209])).toBe(3);
    expect(firstLine(t, [240])).toBe(0);
    expect(lineTable('not json', moves)).toBeNull();
    expect(lineTable('{}', moves)).toBeNull();
    expect(lineAt(lineTable(JSON.stringify({ sources: ['~lib/x.ts'], mappings: 'yGAGA' }), moves)!, 209)).toBe(0); // no bot.ts
  });

  it('reads places from a V8 stack trace', () => {
    expect(stackOffsets('Error\n    at x (a.js:1:2)\n    at wasm://wasm/1a:wasm-function[40]:0xa32\n    at wasm://wasm/1a:wasm-function[3]:0x1e')).toEqual([0xa32, 0x1e]);
    expect(stackOffsets(undefined)).toEqual([]);
  });

  it('reads places from an error, by its call sites or, once its stack is text, by the text', async () => {
    const w = await wasm(SPIN + '\n// thrown');
    const boom = () => { throw new Error('boom'); };
    const exports = new WebAssembly.Instance(new WebAssembly.Module(w as BufferSource), { env: new Proxy({}, { get: (_t, k) => (k === 'move' ? boom : () => 0) }) } as WebAssembly.Imports).exports as Record<string, () => void>;
    const thrown = (): Error => { try { exports.tick(); } catch (e) { return e as Error; } throw new Error('did not throw'); };
    const fresh = errorOffsets(thrown());
    expect(fresh.length).toBeGreaterThan(0);
    expect(firstLine(linesOf(w)!, fresh)).toBe(3); // move(E)
    const read = thrown();
    void read.stack; // formatted already: read as text
    expect(errorOffsets(read)).toEqual(fresh);
    expect(errorOffsets('not an error')).toEqual([]);
  });

  it('says where, plainly', () => {
    expect(stopText({ line: 84 }, 'bots/tug.ts')).toBe('at bots/tug.ts:84');
    expect(stopText({ line: 84, inCall: true })).toBe('in a call at line 84');
    expect(stopFromKey(stopKey({ line: 7, inCall: true }))).toEqual({ line: 7, inCall: true });
    expect(stopFromKey(stopKey({ line: 7 }))).toEqual({ line: 7 });
    expect(trapText('budget', { line: 84 }, 'bots/tug.ts')).toBe('ran out of steps at bots/tug.ts:84');
    expect(trapText('budget')).toBe('ran out of steps');
    expect(trapText('trap: abort', { line: 3 })).toBe('trapped at line 3: abort');
    expect(trapText('stopped for good: call depth')).toBe('stopped for good: call depth');
    expect(trapText('odd')).toBe('odd');
  });
});
