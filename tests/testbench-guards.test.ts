import { describe, it, expect } from 'vitest';
import { runTest, type BenchDesign } from '../src/bench/testbench';
import { HARNESS } from '../src/config';
import { wasmOf, BASIC, IDLE } from './helpers';

async function lib(): Promise<BenchDesign[]> {
  return [
    { name: 'idle', kind: 'bot', parts: { ...BASIC }, source: IDLE, wasm: await wasmOf(IDLE) },
    { name: 'home', kind: 'base', parts: null, source: IDLE, wasm: await wasmOf(IDLE) },
  ];
}
const test = async (body: string) => runTest(`export function run(): void { ${body} }`, await lib());

describe('test bench: misuse is reported, not crashed on', () => {
  it('reports a test that does not compile without running it', async () => {
    const r = await runTest(`export function run(): void { nosuch(); }`, await lib());
    expect(r.passed).toBe(false);
    expect(r.error).toMatch(/nosuch/);
    expect(r.output).toEqual([]);
  });

  it('every world call before world() fails with one clear message each, and returns harmless values', async () => {
    const r = await test(`
      wall(1, 1); water(1, 1); deposit(1, 1, ORE, 5);
      check(base(0, 2, 2) == 0, "base gives 0");
      check(spawn("idle", 0, 1, 1) == 0, "spawn gives 0");
      setBaseProgram(0, "home"); step(1); teach(1);
      check(tickNow() == 0, "tick 0");
      check(alive(1) == 0, "nothing alive");
      check(unitX(1) == -1 && unitY(1) == -1, "no position");`);
    expect(r.failures.filter((f) => f === 'call world() before anything else')).toHaveLength(8);
    expect(r.failures.length).toBe(8);
    expect(r.passed).toBe(false);
  });

  it('allows world() once, and only at sizes 8..64', async () => {
    expect((await test(`world(7, 10);`)).failures).toEqual(['world size must be 8..64']);
    expect((await test(`world(10, 65);`)).failures).toEqual(['world size must be 8..64']);
    expect((await test(`world(64, 8);`)).passed).toBe(true);
    expect((await test(`world(10, 10); world(10, 10);`)).failures).toEqual(['world() may only be called once']);
  });

  it('refuses unknown designs, designs of the wrong kind, and bad factions', async () => {
    const r = await test(`
      world(10, 10);
      check(spawn("ghost", 0, 1, 1) == 0, "ghost not placed");
      check(spawn("home", 0, 1, 1) == 0, "base design not placed as a bot");
      check(spawn("idle", 4, 1, 1) == 0, "faction 4 refused");
      check(spawn("idle", -1, 1, 1) == 0, "faction -1 refused");
      setBaseProgram(0, "idle");`);
    expect(r.failures).toEqual([
      'no design named "ghost" in your library',
      'design "home" is a base design',
      'faction must be 0..3, got 4',
      'faction must be 0..3, got -1',
      'design "idle" is a bot design',
    ]);
  });

  it('reports placing a unit on an occupied cell or a second base, and keeps going', async () => {
    const r = await test(`
      world(10, 10);
      const a = spawn("idle", 0, 3, 3);
      check(spawn("idle", 0, 3, 3) == 0, "second bot on the same cell refused");
      check(base(0, 6, 6) > 0, "first base");
      check(base(0, 1, 8) == 0, "second base refused");
      wall(5, 1);
      check(spawn("idle", 1, 5, 1) == 0, "no bot in a mountain");
      check(alive(a) == 1, "the first bot is fine");`);
    expect(r.failures).toHaveLength(3);
    expect(r.failures[0]).toMatch(/not free/);
    expect(r.failures[1]).toMatch(/already has a base/);
    expect(r.failures[2]).toMatch(/not free/);
  });

  it('a base program can be installed on a base', async () => {
    const r = await test(`world(10, 10); base(2, 4, 4); setBaseProgram(2, "home"); step(2);`);
    expect(r.failures).toEqual([]);
    expect(r.passed).toBe(true);
  });

  it('a base program for a faction with no base is refused by the game', async () => {
    const r = await test(`world(10, 10); setBaseProgram(1, "home");`);
    expect(r.failures).toEqual(['faction has no base']);
  });

  it('ignores walls, water and deposits off the map; deposits need a positive amount', async () => {
    const r = await test(`
      world(10, 10);
      wall(-1, 0); wall(10, 0); water(0, 10); water(-3, -3);
      deposit(3, 3, CRYSTAL, 0);
      deposit(30, 3, ORE, 10);
      deposit(3, 3, CRYSTAL, 10);`);
    expect(r.failures).toEqual([
      'deposit must be inside the world with a positive amount',
      'deposit must be inside the world with a positive amount',
    ]);
  });

  it('setters clamp what cannot be negative and leave unknown units alone', async () => {
    const r = await test(`
      world(10, 10);
      const b = spawn("idle", 0, 3, 3);
      setCharge(b, -5); check(unitCharge(b) == 0, "charge clamps at 0"); setCharge(b, 99999); check(unitCharge(b) == 600, "charge clamps at what the battery holds");
      setCargo(b, -1, 7); check(unitCargoOre(b) == 0, "ore clamps at 0"); check(unitCargoCrystal(b) == 7, "cargo crystal set");
      setHp(b, 3); check(unitHp(b) == 3, "hp set");
      setCharge(9999, 5); setCrystal(9999, 5); setHp(9999, 5); setCargo(9999, 1, 1);
      check(unitHp(9999) == 0 && unitCharge(9999) == 0 && unitCrystal(9999) == 0 && unitCargoOre(9999) == 0 && unitCargoCrystal(9999) == 0, "unknown units read as 0");
      check(unitLinked(9999) == 0, "unknown unit is not linked");
      check(sentCount(9999) == 0 && sentWord(9999, 0) == 0 && sentChannel(9999, 0) == -1 && sentPower(9999, 0) == 0, "nothing sent");
      const h = base(0, 7, 7);
      setCargo(h, 50, 50);
      check(unitCargoOre(h) != 50, "setCargo is for bots only");
      setFirmware(h, "idle");
      setFirmware(9999, "idle");`);
    expect(r.failures).toEqual([]);
    expect(r.passed).toBe(true);
  });

  it('a bot set to 0 hit points is gone after the next tick', async () => {
    const r = await test(`
      world(10, 10);
      const b = spawn("idle", 0, 3, 3);
      setHp(b, 0);
      step(1);
      check(alive(b) == 0, "dead");`);
    expect(r.failures).toEqual([]);
  });

  it('inject ignores channels out of range and powers below 1', async () => {
    const echo = `export function tick(): void { listen(3); if (radioCount() > 0) transmit(4, radioWord(0), 5); }`;
    const designs = [...await lib(), { name: 'echo', kind: 'bot' as const, parts: { ...BASIC }, source: echo, wasm: await wasmOf(echo) }];
    const r = await runTest(`export function run(): void {
      world(12, 12);
      const b = spawn("echo", 0, 5, 5);
      step(1);
      inject(-1, 1, 6, 5, 5); inject(999, 1, 6, 5, 5); inject(3, 1, 6, 5, 0);
      step(2);
      check(sentCount(b) == 0, "nothing heard");
    }`, designs);
    expect(r.failures).toEqual([]);
  });

  it('caps the number of units a test may place', async () => {
    const r = await test(`
      world(64, 64);
      let placed = 0;
      for (let i = 0; i < ${HARNESS.test.units + 5}; i++) if (spawn("idle", 0, i % 60 + 1, i / 60 + 1) > 0) placed++;
      printi(1, placed);`);
    expect(r.output).toContain(`1: ${HARNESS.test.units}`);
    expect(r.failures[0]).toMatch(new RegExp(`at most ${HARNESS.test.units} units`));
  });

  it('keeps at most 50 failures and 200 output lines', async () => {
    const r = await test(`world(10, 10); for (let i = 0; i < 300; i++) { check(false, "no"); print("line"); }`);
    expect(r.failures).toHaveLength(50);
    expect(r.output).toHaveLength(200);
  });

  it('a check with an empty message still says something', async () => {
    const r = await test(`world(10, 10); check(false, "");`);
    expect(r.failures).toEqual(['check failed']);
  });

  it('reports a test that traps, and keeps the output it wrote first', async () => {
    const r = await test(`world(10, 10); print("before"); const a = new StaticArray<i32>(1); a[tickNow() + 5] = 1;`);
    expect(r.passed).toBe(false);
    expect(r.error).toMatch(/^the test stopped at line 1: /);
    expect(r.output).toEqual(['before']);
  });
});
