// Steps by source line (src/bot/profile.ts, `orewar profile`). Agents guessed their code's cost by hand (MiniMax M4,
// match v75r); a profile measures it. A profiled build must charge exactly what the normal one charges, where it
// charges it: a profile that changed the steps would lie, and a profiled match must play as the real one would.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileProgram } from '../src/bot/compile';
import { instrument } from '../src/bot/meter';
import { PROFILE_KEY, prepareProfiling, profiledBuild, profileJson, profileText, startProfiling, type DesignProfile } from '../src/bot/profile';
import { BotInstance, setProfiler, type HostCalls } from '../src/bot/runtime';
import { orewar } from '../src/devbox/orewar';
import { PROFILE_HELP, profileHere } from '../src/devbox/profile';
import { simulateHere } from '../src/devbox/simulate';
import { EXAMPLES } from '../src/harness/examples';
import { repoFiles, starterSetup } from '../src/harness/repo';

prepareProfiling();

/** Every host call answers 0; pathDir charges `charge` steps; now() is the tick; faction() is `faction`. */
let tick = 0;
const host = (charge: number, faction = 0) => (inst: BotInstance): HostCalls =>
  new Proxy({}, { get: (_t, k) => (k === 'pathDir' ? () => { inst.charge(charge); return 0; } : k === 'now' ? () => tick : k === 'faction' ? () => faction : () => 0) }) as HostCalls;

async function wasm(source: string): Promise<Uint8Array> {
  const c = await compileProgram(source);
  if (!c.ok) throw new Error(c.errors);
  return c.wasm;
}
/** `ticks` runs of a program, budgets varying so that some run out of steps. */
function runs(w: Uint8Array, ticks: number, charge: number, engine: 'native' | 'interp' = 'native', faction = 0) {
  const inst = new BotInstance(w, host(charge, faction), 'tick', { engine });
  const out = [];
  for (tick = 0; tick < ticks; tick++) out.push(inst.runTick(tick % 5 === 0 ? 300 : 20_000));
  return out;
}

const PROGRAM = `function sum(n: i32): i32 {
  let s = 0;
  for (let i = 0; i < n; i++) s += i * i;
  return s;
}
export function tick(): void {
  let str = '';
  for (let i = 0; i < 3; i++) {
    str += 'ab' + i.toString();
  }
  const d = pathDir(3, 4);
  move(sum(now() % 50) + d + str.length);
}`;
const SPIN = `let x = 0;\nexport function tick(): void {\n  move(E);\n  while (true) {\n    x++;\n  }\n}`;
const DEEP = `function f(n: i32): i32 {\n  return n == 0 ? 0 : 1 + f(n - 1);\n}\nexport function tick(): void {\n  move(f(now() * 20000));\n}`;

async function profiled(source: string, ticks: number, charge: number, faction?: number): Promise<{ plain: unknown[]; prof: unknown[]; p: DesignProfile }> {
  const w = await wasm(source);
  const plain = runs(w, ticks, charge);
  const session = await startProfiling([{ name: 'x', source, file: 'bots/x.ts', wasm: w }], faction);
  expect(session.missing).toEqual([]);
  const prof = runs(Uint8Array.from(w), ticks, charge); // a copy of the program is profiled too
  const [p] = session.stop();
  return { plain, prof, p };
}

describe('a profiled build', () => {
  it('charges exactly the steps the program does, and stops where it does', async () => {
    for (const [src, charge] of [[PROGRAM, 300], [SPIN, 0], [DEEP, 0]] as const) {
      const { plain, prof, p } = await profiled(src, 12, charge);
      expect(prof).toEqual(plain);
      // Every step of every run is counted to some line.
      expect(p.lines.reduce((a, l) => a + l.total, 0)).toBe(p.steps.reduce((a, v) => a + v, 0));
    }
  });

  it('plays the examples step for step as they are', async () => {
    for (const e of EXAMPLES) {
      const w = await wasm(e.source);
      const plain = runs(w, 30, 50);
      const s = await startProfiling([{ name: e.name, source: e.source, wasm: w }]);
      const prof = runs(w, 30, 50);
      const [p] = s.stop();
      expect(prof).toEqual(plain);
      expect(p.steps.length).toBeGreaterThan(0);
    }
  }, 60_000);

  it('counts steps to the lines they were spent on: host calls and library code to the line that called them', async () => {
    const { p } = await profiled(PROGRAM, 12, 300);
    const line = (l: number) => p.lines.find((x) => x.line === l)!;
    expect(line(11).max).toBeGreaterThanOrEqual(300); // pathDir's charge
    expect(line(9).total).toBeGreaterThan(line(8).total); // string building, in the library
    expect(line(3).runs).toBeGreaterThan(0); // sum(), inlined into tick: its own line
    expect(p.outOfSteps).toBeGreaterThan(0);
    expect(p.budget).toBe(20_000);
    expect(p.worst.tick).toBeGreaterThanOrEqual(0);
    expect(p.functions[0].name).toBe('tick');
  });

  it('counts only the side asked for', async () => {
    const w = await wasm(PROGRAM);
    const s = await startProfiling([{ name: 'x', source: PROGRAM, wasm: w }], 1);
    runs(w, 5, 10, 'native', 0);
    runs(w, 4, 10, 'native', 1);
    expect(s.stop()[0].steps.length).toBe(4);
  });

  it('is not made for a program compiled from other source, and the interpreter runs the program as it is', async () => {
    const w = await wasm(PROGRAM);
    expect(await profiledBuild(SPIN, w)).toBeNull();
    const s = await startProfiling([{ name: 'x', source: SPIN, wasm: w }]);
    expect(s.missing).toEqual(['x']);
    s.stop();
    const plain = runs(w, 8, 300, 'interp');
    const s2 = await startProfiling([{ name: 'x', source: PROGRAM, wasm: w }]);
    expect(runs(w, 8, 300, 'interp')).toEqual(plain);
    expect(s2.stop()[0].steps).toEqual([]);
    expect(setProfiler(null)).toBeNull(); // stop put back what was there
  });

  it('is a valid module for every example, and a normal build is unchanged', async () => {
    for (const e of EXAMPLES) {
      const w = await wasm(e.source);
      const b = (await profiledBuild(e.source, w))!;
      expect(WebAssembly.validate(b.wasm as BufferSource)).toBe(true);
      expect(b.build.blocks.length).toBe(b.build.blockFn.length);
      expect(b.build.sites.length).toBe(b.build.siteFn.length);
    }
  }, 60_000);

  it('reads as a short text, and as JSON with every line', () => {
    const p: DesignProfile = {
      name: 'tug', file: 'bots/tug.ts', steps: [100, 300, 2000], budget: 2000, outOfSteps: 1, worst: { steps: 2000, tick: 812 },
      lines: [{ line: 2, total: 1800, runs: 3, max: 1630, maxTick: 812 }, { line: 1, total: 600, runs: 3, max: 370, maxTick: -1 }],
      functions: [{ name: 'tick', total: 2400 }], text: ['let a = 0;', '  for (let i = 0; i < n; i++) {'],
    };
    expect(profileText(p)).toBe([
      '"tug" (bots/tug.ts): 3 runs. Steps a run: mean 800, p95 2,000, max 2,000 at tick 812, budget 2,000; 1 runs ran out of steps.',
      'bots/tug.ts:2  75%  mean 600  max 1,630 (t812)  runs 3  for (let i = 0; i < n; i++) {',
      'bots/tug.ts:1  25%  mean 200  max 370  runs 3  let a = 0;',
      'By function: tick 100%',
    ].join('\n'));
    expect(profileText(p, 1).split('\n')[2]).toBe('(1 more lines, 25% of steps)');
    expect(profileText({ ...p, steps: [] })).toBe('"tug": never ran.');
    expect(profileJson(p)).toMatchObject({ name: 'tug', runs: 3, steps: { mean: 800, p95: 2000, max: 2000, maxTick: 812 }, lines: [{ line: 2, mean: 600, text: 'for (let i = 0; i < n; i++) {' }, { line: 1 }] });
  });
});

/** A working tree holding the starter setup and a test listed in orewar.json; not a git repository. */
function tree(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orewar-profile-'));
  for (const [path, body] of repoFiles(starterSetup())) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), body); }
  mkdirSync(join(dir, 'tests'), { recursive: true });
  writeFileSync(join(dir, 'tests/walk.ts'), 'export function run(): void {\n  world(20, 10);\n  spawn("miner", 0, 2, 5);\n  step(20);\n}\n');
  const m = JSON.parse(readFileSync(join(dir, 'orewar.json'), 'utf8'));
  writeFileSync(join(dir, 'orewar.json'), JSON.stringify({ ...m, tests: [{ name: 'walk', source: 'tests/walk.ts' }] }));
  return dir;
}

describe('orewar profile', () => {
  const none = async () => undefined;

  it('profiles a practice match, which plays exactly as it does unprofiled', async () => {
    const dir = tree(), said: string[] = [];
    let plain = '';
    expect(await simulateHere({ ticks: 300, seed: 2 }, dir, (t) => { plain = t; }, undefined)).toBe(0);
    let report = '';
    const s = await startProfiling(await Promise.all(EXAMPLES.map(async (e) => ({ name: e.name, source: e.source, wasm: await wasm(e.source) }))));
    expect(await simulateHere({ ticks: 300, seed: 2 }, dir, (t) => { report = t; }, undefined)).toBe(0);
    expect(s.stop().filter((p) => p.steps.length).length).toBeGreaterThan(2);
    const strip = (t: string) => t.replace(/in [\d.]+ s/, '').replace(/Saved as sim [\w-]+/, 'Saved');
    expect(strip(report)).toBe(strip(plain));
    expect(await profileHere(['miner', '--ticks', '300', '--seed', '2'], dir, (t) => said.push(t), none)).toBe(0);
    const lines = said.join('\n').split('\n');
    expect(lines[0]).toBe(plain.split('\n')[0].replace(/in [\d.]+ s/, lines[0].match(/in [\d.]+ s/)![0]));
    expect(lines[1]).toBe(PROFILE_KEY);
    expect(lines[2]).toMatch(/^"miner" \(bots\/miner\.ts\): [\d,]+ runs\. Steps a run: mean \d+, p95 \d+, max [\d,]+ at tick \d+, budget 2,000\.$/);
    expect(lines[3]).toMatch(/^bots\/miner\.ts:\d+ +\d+%  mean \d+  max \d+ \(t\d+\)  runs [\d,]+  \S/);
    expect(lines.length).toBeLessThanOrEqual(26);
  }, 60_000);

  it('profiles a test, prints JSON, and says what is wrong', async () => {
    const dir = tree(), said: string[] = [];
    const say = (t: string) => said.push(t);
    expect(await profileHere(['--test', 'walk', '--json'], dir, say, none)).toBe(0);
    const j = JSON.parse(said.at(-1)!);
    expect(j.run).toMatch(/^PASSED\./);
    expect(j.designs.map((d: { name: string }) => d.name)).toEqual(['miner']);
    expect(j.designs[0].lines.map((l: { text: string }) => l.text)).toContain("if (bx < 0) return;"); // no base: it waits
    expect(j.neverRan).toContain('heavy');
    expect(await profileHere(['nosuch'], dir, say, none)).toBe(2);
    expect(said.at(-1)).toMatch(/^no design "nosuch" in orewar\.json\. Designs: /);
    expect(await profileHere(['--test', 'walk', '--seed', '3'], dir, say, none)).toBe(2);
    expect(await profileHere(['--nosuch', '1'], dir, say, none)).toBe(2);
    expect(await profileHere(['--test', 'nosuch'], dir, say, none)).toBe(1);
    expect(said.at(-1)).toMatch(/^not run: no test "nosuch"/);
    expect(await profileHere([], mkdtempSync(join(tmpdir(), 'orewar-empty-')), say, none)).toBe(1);
    expect(said.at(-1)).toMatch(/^not run: your setup cannot be used: /);
  }, 60_000);

  it('is an orewar command that needs no game, with its own help', async () => {
    const dir = tree(), said: string[] = [];
    const env = { OREWAR_GAME_URL: 'http://127.0.0.1:9' };
    expect(await orewar(['help', 'profile'], env, (t) => said.push(t), dir)).toBe(0);
    expect(await orewar(['profile', '--help'], env, (t) => said.push(t), dir)).toBe(0);
    expect(said).toEqual([PROFILE_HELP, PROFILE_HELP]);
    expect(await orewar(['profile', 'relay', '--test', 'walk'], env, (t) => said.push(t), dir)).toBe(0);
    expect(said.at(-1)).toMatch(/\nNever ran: relay\.$/);
    said.length = 0;
    expect(await orewar(['help'], env, (t) => said.push(t), dir)).toBe(2); // no game: the local commands only
    expect(said[0]).toMatch(/\n {2}profile \[design\] {3}steps per source line/);
  }, 60_000);
});
