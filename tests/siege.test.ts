import { describe, expect, it } from 'vitest';
import { RULES, siegePct, siegeStart, type Rules } from '../src/config';
import { outcomeRules } from '../src/harness/prompt';
import { IDLE, addDesign, logsOf, open, run, world } from './helpers';

const rules = (o: Partial<Rules['siege']> = {}, tickCap = 30): Partial<Rules> => ({ tickCap, siege: { start: 10, maxPct: 300, ...o } });
// Shoots the first base of another faction it sees, every tenth tick (so its battery keeps up).
const SHOOT = `export function tick(): void { if (now() % 10 != 0) return; const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BASE && seenFaction(i) != faction()) { fire(seenId(i)); break; } }`;

describe('the percentage', () => {
  it('is 100 until the start, then rises evenly to the most at the cap', () => {
    const R = { ...RULES, tickCap: 4000, siege: { start: 2400, maxPct: 400 } };
    expect(siegeStart(R)).toBe(2400);
    expect([0, 2400, 2401, 3200, 3999, 4000, 5000].map((t) => siegePct(R, t))).toEqual([100, 100, 100, 250, 399, 400, 400]);
  });
  it('is off when the match ends by the start, or the most is no more than 100', () => {
    for (const R of [{ ...RULES, tickCap: RULES.siege.start }, { ...RULES, siege: { ...RULES.siege, maxPct: 100 } }]) {
      expect(siegeStart(R)).toBe(-1);
      expect(siegePct(R, R.tickCap - 1)).toBe(100);
    }
  });
});

describe('shots at a base late in a match', () => {
  it('do the weapon\'s damage before the start and more after it; shots at bots never change', async () => {
    const m = world(open(20, 10), { rules: rules() });
    const gun = await addDesign(m, 0, SHOOT, { weapon: 2 });
    const dmg = m.statsOf(m.spawn(0, gun, 16, 8)).weaponDamage;   // beside faction 1's base at (18,8)
    const base = m.unit(m.state.factions[1].baseId)!;
    const hit = () => { const before = base.hp; const rec = m.tick(); return [before - base.hp, rec.shots[0]?.[2]]; };
    expect(hit()).toEqual([dmg, dmg]);
    run(m, 9);
    expect(m.state.tick).toBe(10);
    expect(hit()).toEqual([dmg, dmg]);                       // tick 10: still 100%
    run(m, 9);
    const pct = siegePct(m.rules, 20);
    expect(pct).toBe(200);
    expect(hit()).toEqual([dmg * 2, dmg * 2]);               // tick 20: halfway to 300%
    // the damage a faction is credited with for the tiebreak is what the base lost
    expect(m.state.factions[0].baseDamage).toBe(m.rules.base.hp - base.hp);

    const duel = world(open(20, 10), { rules: rules({ start: 2 }) });   // well into the siege by tick 6
    const AT_BOT = SHOOT.replace('seenKind(i) == BASE', 'seenKind(i) == BOT').replace('now() % 10 != 0', 'now() != 6');
    duel.spawn(0, await addDesign(duel, 0, AT_BOT, { weapon: 2 }), 9, 5);
    const target = duel.spawn(1, await addDesign(duel, 1, IDLE, { armour: 3 }), 11, 5);
    run(duel, 6);
    expect(siegePct(duel.rules, duel.state.tick)).toBeGreaterThan(100);
    const before = target.hp;
    duel.tick();
    expect(before - target.hp).toBe(dmg);
  });

  it('programs read the start with siegeAt() and the percentage with siegePct()', async () => {
    const SRC = `export function tick(): void { if (now() == 0 || now() == 20) { logi(1, siegeAt()); logi(2, siegePct()); } }`;
    const on = world(open(20, 10), { rules: rules() });
    const a = on.spawn(0, await addDesign(on, 0, SRC), 5, 5);
    expect(logsOf(run(on, 21), a.id)).toEqual(['1: 10', '2: 100', '1: 10', '2: 200']);
    const off = world(open(20, 10), { rules: rules({ maxPct: 100 }) });
    const b = off.spawn(0, await addDesign(off, 0, SRC), 5, 5);
    expect(logsOf(run(off, 21), b.id)).toEqual(['1: -1', '2: 100', '1: -1', '2: 100']);
  });

  it('nothing happens to a base nobody shoots', () => {
    const m = world(open(20, 10), { rules: rules() });
    run(m, 30);
    expect(m.finished()).toBe(true);
    expect(m.state.factions.map((f) => m.unit(f.baseId)!.hp)).toEqual([m.rules.base.hp, m.rules.base.hp]);
    expect(m.placings()).toEqual([0, 0]);
  });
});

describe('what players are told', () => {
  it('gives the start and how the damage rises', () => {
    const text = outcomeRules({ ...RULES, tickCap: 4000, siege: { start: 2400, maxPct: 400 } });
    expect(text).toContain('rising evenly from 100% at tick 2400 to 250% at tick 3200 and 400% at the end');
    expect(text).not.toContain('centre of the map');
  });
  it('says nothing of it when it is off', () => {
    expect(outcomeRules({ ...RULES, tickCap: 2000 })).not.toContain('easier to destroy');
  });
});
