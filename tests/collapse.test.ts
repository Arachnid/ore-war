import { describe, expect, it } from 'vitest';
import { RULES, collapseOf, type Rules } from '../src/config';
import { outcomeRules } from '../src/harness/prompt';
import { IDLE, addDesign, logsOf, open, run, world } from './helpers';

// a 21 by 11 map: its centre is the cell (10,5)
// Bases of 400 here, whatever the game's are: the numbers below are 5% of that.
const rules = (o: Partial<Rules['collapse']> = {}, tickCap = 40): Partial<Rules> => ({ tickCap, base: { ...RULES.base, hp: 400 }, collapse: { start: 10, lossPct: 5, radius: 2, ...o } });
const SITES3 = [{ x: 1, y: 1 }, { x: 19, y: 9 }, { x: 19, y: 1 }];
const hps = (m: ReturnType<typeof world>) => m.state.factions.map((f) => m.unit(f.baseId)?.hp ?? 0);

describe('the timetable', () => {
  it('spreads the loss evenly from the start to the cap and never passes its share', () => {
    expect(collapseOf(RULES)).toEqual({ start: 2400, every: 2, total: 800 });
    expect(collapseOf({ ...RULES, tickCap: 6000 })).toEqual({ start: 2400, every: 5, total: 720 });
    expect(collapseOf({ ...RULES, tickCap: 2500 })).toEqual({ start: 2400, every: 1, total: 100 });
  });
  it('is off when the match ends by the start, or the loss is nothing', () => {
    expect(collapseOf({ ...RULES, tickCap: 2400 })).toBeNull();
    expect(collapseOf({ ...RULES, collapse: { ...RULES.collapse, lossPct: 0 } })).toBeNull();
  });
});

describe('bases wear away late in a match', () => {
  it('nothing is lost before the start; then every base loses one hit point at each interval', () => {
    const m = world(open(21, 11), { rules: rules() });   // 20 hit points over 30 ticks: one every 2 ticks
    const full = m.rules.base.hp;
    run(m, 10);
    expect(hps(m)).toEqual([full, full]);
    run(m, 1);
    expect(hps(m)).toEqual([full - 1, full - 1]);
    run(m, 29);
    expect(m.finished()).toBe(true);
    expect(hps(m)).toEqual([full - 15, full - 15]);
    expect(m.placings()).toEqual([0, 0]);
    expect(m.state.factions.map((f) => f.baseDamage)).toEqual([0, 0]); // wear is nobody's damage dealt
  });

  it('spares the faction with the most bots near the centre, armed or not', async () => {
    const m = world(open(21, 11), { rules: rules(), sites: SITES3 });
    const full = m.rules.base.hp;
    const idle = [await addDesign(m, 0, IDLE), await addDesign(m, 1, IDLE), await addDesign(m, 2, IDLE)];
    m.spawn(1, idle[1], 10, 5); m.spawn(1, idle[1], 12, 5);   // two inside the radius of 2
    m.spawn(2, idle[2], 10, 4);                                // one inside
    m.spawn(0, idle[0], 13, 5); m.spawn(0, idle[0], 12, 7); m.spawn(0, idle[0], 7, 5); // three just outside
    expect(m.centreHolder()).toBe(1);
    run(m, 40);
    expect(hps(m)).toEqual([full - 15, full, full - 15]);
    expect(m.placings()).toEqual([1, 0, 1]);
  });

  it('spares nobody when the most numerous are level, or nobody is there', async () => {
    const m = world(open(21, 11), { rules: rules() });
    expect(m.centreHolder()).toBe(-1);
    m.spawn(0, await addDesign(m, 0, IDLE), 10, 5);
    m.spawn(1, await addDesign(m, 1, IDLE), 11, 5);
    expect(m.centreHolder()).toBe(-1);
    run(m, 11);
    expect(hps(m)).toEqual([m.rules.base.hp - 1, m.rules.base.hp - 1]);
  });

  it('on a map with even sides the centre lies between four cells', async () => {
    const m = world(open(20, 10), { rules: rules({ radius: 1 }) });
    const d = await addDesign(m, 0, IDLE);
    const u = m.spawn(0, d, 9, 4);     // half a cell each way from (9.5, 4.5)
    expect(m.centreHolder()).toBe(0);
    u.x = 8;   // a cell and a half out
    expect(m.centreHolder()).toBe(-1);
  });

  it('a base worn to nothing falls, and its faction places below the survivor', () => {
    const m = world(open(21, 11), { rules: rules() });
    m.unit(m.state.factions[0].baseId)!.hp = 3;
    run(m, 15);  // losses at ticks 10, 12, 14
    expect(m.finished()).toBe(true);
    expect(m.state.factions[0].alive).toBe(false);
    expect(m.state.factions[0].eliminatedAt).toBe(14);
    expect(m.placings()).toEqual([1, 0]);
  });

  it('two bases worn out on the same tick draw', () => {
    const m = world(open(21, 11), { rules: rules() });
    for (const f of m.state.factions) m.unit(f.baseId)!.hp = 2;
    run(m, 13);
    expect(m.finished()).toBe(true);
    expect(m.placings()).toEqual([0, 0]);
  });

  it('programs read the starting tick with collapseAt(), -1 when there is none', async () => {
    const SRC = `export function tick(): void { if (now() == 0) logi(1, collapseAt()); }`;
    const on = world(open(21, 11), { rules: rules() });
    const a = on.spawn(0, await addDesign(on, 0, SRC), 5, 5);
    expect(logsOf(run(on, 1), a.id).join()).toContain('10');
    const off = world(open(21, 11), { rules: rules({ lossPct: 0 }) });
    const b = off.spawn(0, await addDesign(off, 0, SRC), 5, 5);
    expect(logsOf(run(off, 1), b.id).join()).toContain('-1');
    expect(off.collapseStart()).toBe(-1);
  });
});

describe('what players are told', () => {
  it('gives the start, the interval, the total and where to stand', () => {
    const text = outcomeRules(RULES);
    expect(text).toContain('from tick 2400 every base loses 1 hit point every 2 ticks (800 of its 1000 by the end)');
    expect(text).toContain('within 4 cells');
    expect(outcomeRules({ ...RULES, tickCap: 2500 })).toContain('every 1 tick (');
  });
  it('says nothing of it when it is off', () => {
    expect(outcomeRules({ ...RULES, tickCap: 2000 })).not.toContain('Waiting does not hold');
  });
});
