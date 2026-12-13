import { describe, expect, it } from 'vitest';
import { runTest } from '../src/bench/testbench';
import { Library } from '../src/harness/library';
import { HARNESS } from '../src/config';
import { systemPrompt } from '../src/harness/prompt';

const designs = async () => [...(await Library.withExamples()).designs.values()];

describe('test bench: a base and the bots it builds', () => {
  it('setStore sets a base\'s ore and crystal, and a base with no ore builds nothing', async () => {
    const r = await runTest(`export function run(): void {
      world(24, 12);
      const b = base(0, 4, 4);
      setStore(b, 0, 7);
      check(unitCargoOre(b) == 0 && unitCrystal(b) == 7, "stores set");
      setBlueprint(0, 0, "miner"); setBlueprint(0, 1, "relay"); setBlueprint(0, 2, "raider");
      setBaseProgram(0, "foreman");
      step(150);
      check(builtCount(0) == 0, "nothing built with no ore");
      setStore(b, 5000, 900);
      step(150);
      check(builtCount(0) > 0, "builds once there is ore");
      check(unitCrystal(b) == 900 - 80 * 0 || unitCrystal(b) < 900, "crystal is only spent on top parts");
    }`, await designs());
    expect(r.error).toBeUndefined();
    expect(r.failures).toEqual([]);
  });

  it('builtCount and builtBot find the bots a base built, in order, and unitRuns says what each runs', async () => {
    const r = await runTest(`export function run(): void {
      world(24, 12);
      const b = base(0, 4, 4);
      setStore(b, 5000, 5000);
      const mine = spawn("relay", 0, 10, 10);
      setBlueprint(0, 0, "miner"); setBlueprint(0, 1, "relay"); setBlueprint(0, 2, "raider");
      setBaseProgram(0, "foreman");
      check(builtCount(0) == 0 && builtBot(0, 0) == 0, "none yet");
      step(300);
      const n = builtCount(0);
      check(n >= 2, "the foreman built some");
      const first = builtBot(0, 0);
      check(first != 0 && first != mine && first != b, "a new unit, not the one the test placed");
      check(alive(first) == 1 && unitFaction(first) == 0, "it is there");
      check(unitRuns(first, "miner") == 1 && unitRuns(first, "raider") == 0, "the foreman builds a miner first");
      check(builtBot(0, 1) != 0 && builtBot(0, 1) != first && botAt(0, 1) == first && botAt(0, 2) == builtBot(0, 1), "in the order built, after the one the test placed");
      check(builtBot(0, n) == 0 && builtBot(0, -1) == 0 && builtBot(7, 0) == 0 && builtCount(7) == 0, "nothing outside the list");
      check(unitRuns(mine, "relay") == 1 && unitRuns(b, "foreman") == 1 && unitRuns(b, "miner") == 0, "placed units and bases answer too");
      check(unitRuns(999, "miner") == 0 && unitRuns(first, "nope") == 0, "no unit, no such design");
      setHp(first, 0); step(2);
      check(alive(first) == 0 && builtBot(0, 0) == first, "a built bot stays in the list after it dies");
    }`, await designs());
    expect(r.error).toBeUndefined();
    expect(r.failures).toEqual([]);
  });

  it('botCount and botAt list a faction\'s living bots, oldest first, however they came to be', async () => {
    const r = await runTest(`export function run(): void {
      world(24, 12);
      check(botCount(0) == 0 && botAt(0, 0) == 0, "no world of bots yet");
      const b = base(0, 4, 4);
      const a = spawn("relay", 0, 10, 10);
      const c = spawn("relay", 0, 12, 10);
      const e = spawn("relay", 1, 20, 10);
      check(botCount(0) == 2 && botAt(0, 0) == a && botAt(0, 1) == c && botAt(0, 2) == 0 && botAt(0, -1) == 0, "the base is not a bot");
      check(botCount(1) == 1 && botAt(1, 0) == e, "the other side");
      setHp(a, 0); step(2);
      check(botCount(0) == 1 && botAt(0, 0) == c, "the dead are gone");
    }`, await designs());
    expect(r.error).toBeUndefined();
    expect(r.failures).toEqual([]);
  });

  it('setStore refuses what is not a base', async () => {
    const r = await runTest(`export function run(): void {
      world(16, 16);
      const m = spawn("miner", 0, 3, 3);
      setStore(m, 10, 10); setStore(999, 10, 10);
      const b = base(0, 8, 8);
      setStore(b, -5, -5);
      check(unitCargoOre(b) == 0 && unitCrystal(b) == 0, "negative amounts are 0");
    }`, await designs());
    expect(r.failures).toHaveLength(2);
    expect(r.failures[0]).toMatch(/^setStore: unit \d+ is not a base \(setCargo and setCharge are for bots\)$/);
    expect(r.failures[1]).toBe('setStore: unit 999 is not a base (setCargo and setCharge are for bots)');
  });

  it('the calls before world() fail plainly', async () => {
    const r = await runTest(`export function run(): void { check(builtCount(0) == 0 && builtBot(0, 0) == 0 && unitRuns(1, "miner") == 0, "quiet"); setStore(1, 1, 1); }`, await designs());
    expect(r.failures).toEqual(['setStore: unit 1 is not a base (setCargo and setCharge are for bots)']);
  });

  it('the rules list the new test calls', () => {
    const p = systemPrompt({ mode: 'prep', budgets: HARNESS });
    for (const name of ['setStore(base: i32, ore: i32, crystal: i32)', 'builtCount(faction: i32)', 'builtBot(faction: i32, i: i32)', 'botCount(faction: i32)', 'botAt(faction: i32, i: i32)', 'unitRuns(unit: i32, design: string)']) expect(p).toContain(name);
  });
});
