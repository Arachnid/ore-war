import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RULES, collapseOf, designCost, designCrystal } from '../src/config';
import { EXAMPLES } from '../src/harness/examples';
import { Library } from '../src/harness/library';
import { ToolExecutor } from '../src/harness/tools';
import { POLICIES, playGame } from '../scripts/outcomes';
import type { MapFile } from '../src/sim/types';
import { addDesign, open, run, world } from './helpers';

const ex = (name: string) => EXAMPLES.find((e) => e.name === name)!;
const faultline = (): MapFile => JSON.parse(readFileSync(new URL('../maps/faultline.json', import.meta.url), 'utf8'));

describe('the mirror-rush example', () => {
  it('is a heavily armoured fighter and a base program, listed after the examples the foreman counts on', () => {
    expect(ex('fighter').parts).toMatchObject({ armour: 3, weapon: 2 });
    expect(ex('rusher').kind).toBe('base');
    expect(EXAMPLES.filter((e) => e.kind === 'bot').map((e) => e.name)).toEqual(['miner', 'relay', 'raider', 'fighter']);
  });

  it('the fighter drives to the point opposite its own base and shoots the base it finds there', async () => {
    const m = world(open(24, 14), { sites: [{ x: 2, y: 3 }, { x: 21, y: 10 }] });
    const f = m.spawn(0, await addDesign(m, 0, ex('fighter').source, ex('fighter').parts!), 3, 3);
    const recs = run(m, 200);
    const enemy = m.state.factions[1].baseId;
    expect(recs.flatMap((r) => r.shots).filter((s) => s[0] === f.id && s[1] === enemy).length).toBeGreaterThan(5);
    expect(Math.max(Math.abs(f.x - 21), Math.abs(f.y - 10))).toBeLessThanOrEqual(3);
  });

  it('the fighter shoots an enemy bot in its way, then carries on to the base', async () => {
    const m = world(open(24, 14), { sites: [{ x: 2, y: 3 }, { x: 21, y: 10 }] });
    const f = m.spawn(0, await addDesign(m, 0, ex('fighter').source, ex('fighter').parts!), 3, 3);
    const idle = m.spawn(1, await addDesign(m, 1, 'export function tick(): void {}'), 8, 5);
    const recs = run(m, 200);
    expect(m.unit(idle.id)).toBeUndefined();
    expect(recs.flatMap((r) => r.shots).some((s) => s[0] === f.id && s[1] === m.state.factions[1].baseId)).toBe(true);
  });

  it('a fighter sets out at once, and a rusher short of crystal calls for it and builds no fighter', async () => {
    const m = world(open(24, 14), { sites: [{ x: 2, y: 3 }, { x: 21, y: 10 }] });
    const f = m.spawn(0, await addDesign(m, 0, ex('fighter').source, ex('fighter').parts!), 3, 3);
    run(m, 20);
    expect([f.x, f.y]).not.toEqual([3, 3]);
    const m2 = world(open(32, 14), { sites: [{ x: 2, y: 2 }, { x: 29, y: 11 }] });
    const ids = [await addDesign(m2, 0, ex('miner').source, ex('miner').parts!), await addDesign(m2, 0, ex('fighter').source, ex('fighter').parts!)];
    m2.apply([{ t: 'baseProgram', faction: 0, designId: await addDesign(m2, 0, ex('rusher').source, {}, 'base'), blueprints: ids }]);
    const base = m2.unit(m2.state.factions[0].baseId)!;
    base.ore = 5000; base.crystal = designCrystal(ex('fighter').parts!) - 1;
    const recs = run(m2, 400);
    expect(m2.state.units.filter((u) => u.kind === 'bot' && u.faction === 0 && u.programDesign === ids[1])).toHaveLength(0);
    expect(recs.flatMap((r) => r.tx).length).toBeGreaterThan(0);
    base.crystal = 500;
    run(m2, 300);
    expect(m2.state.units.some((u) => u.kind === 'bot' && u.faction === 0 && u.programDesign === ids[1])).toBe(true);
  });

  it('the rusher builds two miners, then nothing but fighters', async () => {
    const m = world(open(32, 14), { sites: [{ x: 2, y: 2 }, { x: 29, y: 11 }], deposits: [{ x: 7, y: 4, kind: 'ore', amount: 3000 }] });
    const ids = [await addDesign(m, 0, ex('miner').source, ex('miner').parts!), await addDesign(m, 0, ex('fighter').source, ex('fighter').parts!)];
    m.apply([{ t: 'baseProgram', faction: 0, designId: await addDesign(m, 0, ex('rusher').source, {}, 'base'), blueprints: ids }]);
    m.unit(m.state.factions[0].baseId)!.ore = 2 * designCost(ex('miner').parts!) + 3 * designCost(ex('fighter').parts!);
    m.unit(m.state.factions[0].baseId)!.crystal = 3 * designCrystal(ex('fighter').parts!);
    const built = run(m, 400).flatMap((r) => r.ev.filter((e) => e.type === 'built').map((e) => ids.indexOf(e.designId!)));
    expect(built.slice(0, 5)).toEqual([0, 0, 1, 1, 1]);
    expect(built.slice(5).every((b) => b === 1)).toBe(true);
  });

  it('the rusher with no fighter blueprint builds nothing', async () => {
    const m = world(open(32, 14), { sites: [{ x: 2, y: 2 }, { x: 29, y: 11 }] });
    m.apply([{ t: 'baseProgram', faction: 0, designId: await addDesign(m, 0, ex('rusher').source, {}, 'base'), blueprints: [await addDesign(m, 0, ex('miner').source, ex('miner').parts!)] }]);
    expect(run(m, 60).flatMap((r) => r.ev).filter((e) => e.type === 'built')).toEqual([]);
  });

  // With fuel the rush beat the foreman in most games. With power the foreman's raiders are never short and never go
  // home, and the two are level (rush 7, foreman 9 over 16 games): what holds in every game is that a base comes down,
  // and soon, and that the rush can still win from either site.
  it('against the foreman on faultline a base comes down well before the cap, and the rush wins its share', async () => {
    let wins = 0;
    for (const seed of [1, 2, 3, 4]) {                   // odd seeds start from one site, even from the other
      const o = await playGame(faultline(), seed, 3000, {}, ['rush', 'foreman']);
      expect(o.end, `seed ${seed}`).toBe('elimination');
      expect(o.ticks, `seed ${seed}`).toBeLessThan(2000);
      if (o.baseHp[1] === 0 && o.baseHp[0] > 0) wins++;
    }
    expect(wins).toBeGreaterThanOrEqual(1);
  }, 240_000);

  it('a base has 1,000 hit points: with power and crystal attackers never run dry, so only hit points slow a rush', () => {
    // At 600 an unanswered rush ended games at a median of tick 751 (earliest 596); at 1,000, 915 (earliest 689).
    expect(RULES.base.hp).toBe(1000);
  });

  it('the collapse can still take 80% of a base: one hit point at a time from tick 2,400 fits 800 into the 1,600 ticks left', () => {
    expect(collapseOf(RULES)).toEqual({ start: 2400, every: 2, total: 800 });
    expect(collapseOf(RULES)!.total).toBe(RULES.base.hp * RULES.collapse.lossPct / 100);
  });

  it('outcomes knows the three scripted policies by name and refuses another', async () => {
    expect(Object.keys(POLICIES).sort()).toEqual(['default', 'foreman', 'rush']);
    await expect(playGame(faultline(), 1, 100, {}, ['rush', 'nope'])).rejects.toThrow(/no scripted policy "nope"/);
  });
});

describe('simulate_match against the rush', () => {
  it('plays the rusher example with its miner and fighter', async () => {
    const tools = new ToolExecutor(await Library.withExamples());
    await tools.call('set_base_program', { design: 'foreman', blueprints: ['miner', 'relay', 'raider'] });
    const r = await tools.call('simulate_match', { opponent: 'rush', ticks: 300 });
    expect(r.isError).toBeUndefined();
    expect(r.text).toMatch(/^Practice match 1 against rush example,/);
    expect((await tools.call('simulate_match', { opponent: 'nope' })).text).toBe('opponent must be "examples", "rush" or "mirror"');
  }, 120_000);
});
