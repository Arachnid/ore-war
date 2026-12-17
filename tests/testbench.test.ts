import { describe, it, expect } from 'vitest';
import { runTest, type BenchDesign } from '../src/bench/testbench';
import { wasmOf, BASIC } from './helpers';

async function lib(): Promise<BenchDesign[]> {
  const mk = async (name: string, source: string, parts = {}): Promise<BenchDesign> =>
    ({ name, kind: 'bot', parts: { ...BASIC, ...parts }, source, wasm: await wasmOf(source) });
  return [
    await mk('walker', `export function tick(): void { move(E); }`, { drive: 3, plant: 3 }),
    await mk('echo', `export function tick(): void { listen(3); if (radioCount() > 0) transmit(4, radioWord(0) + 1, 5); }`),
    await mk('talker', `export function tick(): void { logi(7, now()); }`),
    await mk('crasher', `export function tick(): void { const a = new StaticArray<i32>(2); a[now() + 9] = 1; }`),
  ];
}

describe('test bench', () => {
  it('passes a test whose checks hold', async () => {
    const r = await runTest(`export function run(): void {
      world(20, 10);
      const b = spawn("walker", 0, 2, 5);
      step(10);
      check(unitX(b) == 12, "walker should have moved 10 cells east");
      check(alive(b) == 1, "walker should be alive");
    }`, await lib());
    expect(r.error).toBeUndefined();
    expect(r.failures).toEqual([]);
    expect(r.passed).toBe(true);
  });
  it('reports the message of each failed check and keeps going', async () => {
    const r = await runTest(`export function run(): void {
      world(20, 10);
      const b = spawn("walker", 0, 2, 5);
      step(1);
      check(unitX(b) == 99, "first");
      check(unitY(b) == 99, "second");
    }`, await lib());
    expect(r.passed).toBe(false);
    expect(r.failures).toEqual(['first', 'second']);
  });
  it('delivers an injected radio word to a tuned bot and records what the bot sent', async () => {
    const r = await runTest(`export function run(): void {
      world(20, 10);
      const b = spawn("echo", 0, 5, 5);
      step(1);
      inject(3, 41, 6, 5, 5);
      step(2);
      check(sentCount(b) == 1, "echo should have answered once");
      check(sentWord(b, 0) == 42, "echo should answer word+1");
      check(sentChannel(b, 0) == 4, "echo answers on channel 4");
      inject(2, 41, 6, 5, 5);
      step(2);
      check(sentCount(b) == 1, "echo must ignore other channels");
    }`, await lib());
    expect(r.failures).toEqual([]);
    expect(r.passed).toBe(true);
  });
  it('cuts off a test that loops forever', async () => {
    const r = await runTest(`export function run(): void {\n  world(10, 10);\n  while (true) {}\n}`, await lib());
    expect(r.passed).toBe(false);
    expect(r.error).toMatch(/step budget of [\d,]+ at line 3 /);
  });
  it('names the file and line a bot ran out of steps on, by its design', async () => {
    const spin = `export function tick(): void {\n  let x = 0;\n  while (true) x++;\n}`;
    const designs: BenchDesign[] = [{ name: 'tug', kind: 'bot', parts: BASIC, source: spin, wasm: await wasmOf(spin), origin: { path: 'bots/tug.ts' } }];
    const r = await runTest(`export function run(): void { world(10, 10); spawn("tug", 0, 2, 2); step(2); }`, designs);
    expect(r.output).toContainEqual(expect.stringMatching(/^\[unit \d+ tug t0\] ran out of steps at bots\/tug\.ts:3$/));
  });
  it('refuses to simulate past the tick limit', async () => {
    const r = await runTest(`export function run(): void { world(10, 10); step(100000); }`, await lib());
    expect(r.passed).toBe(false);
    expect(r.error).toMatch(/ticks/);
  });
  it('shows bot log lines, bot traps and print output', async () => {
    const r = await runTest(`export function run(): void {
      world(12, 10);
      spawn("talker", 0, 2, 2);
      spawn("crasher", 0, 4, 4);
      step(2);
      print("done");
      printi(5, tickNow());
    }`, await lib());
    const text = r.output.join('\n');
    expect(text).toMatch(/7: 0/);
    expect(text).toMatch(/7: 1/);
    expect(text).toMatch(/^\[unit \d+ talker t0\] 7: 0$/m); // log lines and traps name the design
    expect(text).toMatch(/^\[unit \d+ crasher t\d\] trapped at line 1: /m);
    expect(text).toMatch(/done/);
    expect(text).toMatch(/5: 2/);
    expect(r.passed).toBe(true);
  });
  it('fails clearly on an unknown design or a call before world()', async () => {
    const a = await runTest(`export function run(): void { world(10, 10); spawn("nosuch", 0, 2, 2); }`, await lib());
    expect(a.passed).toBe(false);
    expect(a.failures.join(' ')).toMatch(/no design named "nosuch"/);
    const b = await runTest(`export function run(): void { step(1); }`, await lib());
    expect(b.passed).toBe(false);
    expect(b.failures.join(' ')).toMatch(/world\(\)/);
  });
  it('returns compile errors for a test that does not compile', async () => {
    const r = await runTest(`export function run(): void { nosuch(); }`, await lib());
    expect(r.passed).toBe(false);
    expect(r.error).toMatch(/nosuch/);
  });
  it('a test can put water in the world, and a bot cannot drive into it', async () => {
    const r = await runTest(`export function run(): void {
      world(20, 10);
      water(4, 5);
      const stuck = spawn("walker", 0, 3, 5);
      step(6);
      check(unitX(stuck) == 3, "water should block");
    }`, await lib());
    expect(r.failures).toEqual([]);
    expect(r.passed).toBe(true);
  });
  it('a test can watch a bot change sides when another faction flashes it', async () => {
    const boarder: BenchDesign = { name: 'boarder', kind: 'bot', parts: { ...BASIC }, source: '', wasm: new Uint8Array() };
    boarder.source = `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) != faction()) { flash(seenId(i)); return; } }`;
    boarder.wasm = await wasmOf(boarder.source);
    const r = await runTest(`export function run(): void {
      world(20, 10);
      const a = spawn("boarder", 0, 5, 5);
      const b = spawn("talker", 1, 6, 5);
      setCharge(b, 0);
      check(unitFaction(b) == 1, "starts as faction 1's");
      step(30);
      check(unitFaction(b) == 0, "boarded: now faction 0's");
      check(unitFaction(a) == 0, "the boarder is unchanged");
      check(unitFaction(99999) == -1, "no such unit");
    }`, [...await lib(), boarder]);
    expect(r.error).toBeUndefined();
    expect(r.failures).toEqual([]);
  });
  it('a bot in a test knows only the ground it has seen, unless the test hands it the map', async () => {
    const look: BenchDesign = { name: 'look', kind: 'bot', parts: { ...BASIC }, source: `export function tick(): void { logi(1, terrain(15, 5)); }`, wasm: new Uint8Array() };
    look.wasm = await wasmOf(look.source);
    const r = await runTest(`export function run(): void {
      world(20, 10);
      wall(15, 5);
      const a = spawn("look", 0, 2, 5);
      const b = spawn("look", 0, 2, 7);
      teach(b);
      step(1);
    }`, [...await lib(), look]);
    expect(r.error).toBeUndefined();
    expect(r.output.filter((l) => /1: /.test(l)).map((l) => l.replace(/^.*(1: \d)$/, '$1'))).toEqual(['1: 4', '1: 1']);
  });
  it('a test can load firmware into a bot and watch it written to another', async () => {
    const boarder: BenchDesign = { name: 'boarder', kind: 'bot', parts: { ...BASIC }, wasm: new Uint8Array(),
      source: `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) != faction()) { flash(seenId(i)); return; } }` };
    boarder.wasm = await wasmOf(boarder.source);
    const r = await runTest(`export function run(): void {
      world(20, 10);
      const a = spawn("boarder", 0, 5, 5);
      setFirmware(a, "walker");
      const b = spawn("talker", 1, 6, 5);
      setCharge(b, 0);
      step(40);
      check(unitFaction(b) == 0, "boarded");
      check(unitX(b) > 6, "and now it runs the walker it was given, not the boarder");
      setFirmware(a, "nosuch");
    }`, [...await lib(), boarder]);
    expect(r.failures).toEqual(['no design named "nosuch" in your library']);
  });
  it('supports walls, deposits, bases and setup helpers', async () => {

    const r = await runTest(`export function run(): void {
      world(20, 10);
      wall(4, 5);
      const stuck = spawn("walker", 0, 3, 5);
      const home = base(1, 10, 2);
      deposit(15, 8, ORE, 30);
      setCharge(stuck, 7);
      step(3);
      check(unitX(stuck) == 3, "wall should block");
      check(unitCharge(stuck) >= 7 + 3 * 30 - 2, "blocked moves cost nothing");
      check(unitHp(home) > 0, "base exists");
    }`, await lib());
    expect(r.failures).toEqual([]);
    expect(r.passed).toBe(true);
  });
  it('stops a test whose bots use too much computing in total', async () => {
    const designs = await lib();
    const src = `let n: i32 = 0; export function tick(): void { while (true) { n++; } }`;
    designs.push({ name: 'burner', kind: 'bot', parts: { ...BASIC, cpu: 2 }, source: src, wasm: await wasmOf(src) });
    const started = Date.now();
    const r = await runTest(`export function run(): void {
      world(30, 30);
      for (let i = 0; i < 20; i++) spawn("burner", 0, 2 + i, 5);
      step(2000);
    }`, designs);
    expect(r.passed).toBe(false);
    expect(r.error).toMatch(/steps in total/);
    expect(Date.now() - started).toBeLessThan(20_000);
  }, 60_000);

  it('limits how many units a test may place', async () => {
    const r = await runTest(`export function run(): void {
      world(64, 64);
      for (let i = 0; i < 40; i++) spawn("walker", 0, 2 + i, 5);
    }`, await lib());
    expect(r.passed).toBe(false);
    expect(r.failures.join(' ')).toMatch(/at most \d+ units/);
  });
  it('labels log and trap lines with the unit\'s design', async () => {
    const r = await runTest(`export function run(): void { world(12, 10); spawn("talker", 0, 2, 2); spawn("crasher", 0, 4, 4); step(1); }`, await lib());
    expect(r.output).toContainEqual(expect.stringMatching(/^\[unit \d+ talker t0\] 7: 0$/));
    expect(r.output).toContainEqual(expect.stringMatching(/^\[unit \d+ crasher t0\] trapped at line 1/));
  });
  it('tells what each unit asked for in its last tick and what came of it', async () => {
    const designs = await lib();
    const add = async (name: string, source: string, parts = {}) => designs.push({ name, kind: 'bot', parts: { ...BASIC, ...parts }, source, wasm: await wasmOf(source) });
    await add('digger', `export function tick(): void { mine(E); }`, { cargo: 1 });
    await add('shooter', `export function tick(): void { fire(seenId(0)); scan(); }`, { weapon: 1 });
    await add('idle', `export function tick(): void { }`);
    const r = await runTest(`export function run(): void {
      world(20, 10);
      wall(4, 5);
      const stuck = spawn("walker", 0, 3, 5);
      const a = spawn("walker", 0, 10, 2);
      const b = spawn("idle", 0, 11, 2);
      const d = spawn("digger", 0, 2, 8);
      deposit(3, 8, ORE, 50);
      const idle = spawn("idle", 0, 15, 8);
      step(1);
      expect(unitLastAction(stuck, ACT_MOVE), 11, "stuck at the wall");
      expect(unitLastAction(a, ACT_MOVE), 12, "a bot in the way");
      expect(unitLastAction(d, ACT_MINE), 30, "mined");
      expect(unitLastAction(idle, ACT_MOVE), 0, "asked for nothing");
      expect(unitLastAction(stuck, ACT_MOVE), 10, "a failing expect");
      expect(unitDesign(d), 4, "digger is fifth");
      expect(unitDesign(9999), -1, "no unit");
      printActions(a);
      printActions(idle);
      printUnit(d);
      printUnit(9999);
      printv("xy", [unitX(a), unitY(a), 7]);
      log("from log");
      logi(3, 4);
    }`, designs);
    expect(r.error).toBeUndefined();
    expect(r.failures).toEqual(['a failing expect: expected 10, got 11']);
    expect(r.output).toContainEqual(expect.stringMatching(/^\[unit (\d+) walker t1\] move E: blocked by a unit, \d+ \(12\)$/));
    expect(r.output).toContainEqual(expect.stringMatching(/^\[unit \d+ idle t1\] asked for nothing$/));
    expect(r.output).toContainEqual(expect.stringMatching(/^\[unit \d+ digger t1\] faction 0 at 2,8 hp \d+, charge \d+, cargo \d+ ore 0 crystal, not linked; last tick: mine E: mined \d+ \(30\)$/));
    expect(r.output).toContain('[unit 9999 t1] gone');
    expect(r.output).toContain('xy: 10 2 7');
    expect(r.output).toContain('from log');
    expect(r.output).toContain('3: 4');
  });
  it('plays by the rules it is given and prints as much as it is allowed', async () => {
    const src = `export function run(): void { world(20, 10); const b = spawn("walker", 0, 2, 5); step(1); expect(unitLastAction(b, ACT_MOVE), 13, "too dear a step"); for (let i = 0; i < 300; i++) printi(i, 0); }`;
    const r = await runTest(src, await lib(), { maxOutput: Infinity, rules: { moveEnergy: 100_000 } });
    expect(r.failures).toEqual([]);
    expect((await runTest(src, await lib())).failures).toEqual(['too dear a step: expected 13, got 10']);
    expect(r.output.length).toBe(300);
    expect((await runTest(src, await lib())).output.length).toBe(200);
  });
});
