// Power: every bot has a plant (watts) and a battery (watt-ticks). There is no fuel, and a bot with nothing in its
// battery does not think.
import { describe, it, expect } from 'vitest';
import { world, open, addDesign, run, IDLE } from './helpers';
import { HARNESS, PARTS, RULES, designStats, peakWatts, txCost } from '../src/config';
import { systemPrompt } from '../src/harness/prompt';
import { BOT_API } from '../src/bot/prelude';

const EAST = `export function tick(): void { move(E); }`;
// Spins for about `n` steps a tick, then walks east.
const THINK = (n: number) => `export function tick(): void { let s = 0; for (let i = 0; i < ${Math.floor(n / 9)}; i++) s += i; listen(s & 7); move(E); }`;
const SHOOT = `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) != faction()) { fire(seenId(i)); return; } }`;
const stepsOf = (recs: ReturnType<typeof run>, id: number) => recs.map((r) => r.steps.find((s) => s[0] === id)?.[1] ?? 0);
const PLANT = PARTS.plant.watts, BATTERY = PARTS.battery.capacity;

describe('the numbers', () => {
  it('the smallest plant makes less than the slowest drive draws flat out, and the largest more than the fastest', () => {
    const w = peakWatts();
    expect(w.drive.slice(1)).toEqual([33.3, 50, 100]);
    expect(w.cpu.slice(1)).toEqual([12.5, 37.5]);
    expect(w.weapon.slice(1)).toEqual([450, 375, 300]);   // each level fires faster on the same plant than the one below
    expect(PLANT[1]).toBeLessThan(w.drive[1]);
    expect(PLANT[3]).toBeGreaterThan(w.drive[3]);
    expect(PLANT[3]).toBeLessThan(w.drive[3] + w.cpu[2]); // but not a fast drive and a big cpu together
    const st = designStats({ drive: 1, plant: 2, battery: 3, armour: 0, weapon: 0, cargo: 0, hitch: 0, antenna: 0, sensor: 1, cpu: 1 });
    expect([st.plant, st.battery]).toEqual([PLANT[2], BATTERY[3]]);
    expect(txCost(5)).toBe(25);
    expect(txCost(24)).toBe(300);
    expect(txCost(40)).toBeLessThan(BATTERY[2]);          // the longest call fits a middling battery
  });
  it('the rulebook states it in watts and watt-ticks, and nothing in it or the API speaks of fuel', () => {
    const p = systemPrompt({ mode: 'prep', budgets: HARNESS });
    expect(p).toContain('Every bot has a power plant and a battery, and nothing else powers it: there is no fuel');
    expect(p).toContain(`watts ${PLANT.slice(PARTS.plant.min).join('/')}`);       // the table lists only the levels a design can choose
    expect(p).toContain(`capacity ${BATTERY.slice(PARTS.battery.min).join('/')}`);
    expect(p).toContain('With nothing in the battery a bot does not think at all');
    expect(p.replace('there is no fuel', '')).not.toMatch(/fuel|refuel|solar|\btank\b|dry bot/i);
    const names = BOT_API.map((f) => f.name);
    expect(names).toContain('charge');
    expect(names).not.toContain('fuel');
    expect(names).not.toContain('refuel');
    expect(BOT_API.map((f) => f.doc).join(' ')).not.toMatch(/fuel|tank/i);
  });
});

describe('plant and battery', () => {
  it('a bot starts with a full battery, and the plant never fills it past what it holds', async () => {
    const m = world(open(20, 12));
    const u = m.spawn(0, await addDesign(m, 0, IDLE, { battery: 2 }), 3, 6);
    expect(m.chargeOf(u)).toBe(BATTERY[2]);
    run(m, 50);
    expect(m.chargeOf(u)).toBeLessThanOrEqual(BATTERY[2]);
    expect(m.chargeOf(u)).toBeGreaterThan(BATTERY[2] - 2);
  });
  it('a drained bot left alone recharges at its plant\'s watts', async () => {
    const m = world(open(20, 12));
    const small = m.spawn(0, await addDesign(m, 0, IDLE), 3, 6);
    const big = m.spawn(0, await addDesign(m, 0, IDLE, { plant: 3 }), 3, 8);
    m.setCharge(small, 0); m.setCharge(big, 0);
    run(m, 4);
    expect(m.chargeOf(big)).toBeGreaterThan(m.chargeOf(small) * 3);
    run(m, 6);
    expect(m.chargeOf(small)).toBeGreaterThan(10 * PLANT[1] - 5);
    expect(m.chargeOf(small)).toBeLessThanOrEqual(10 * PLANT[1]);
    run(m, 200);
    expect(m.chargeOf(small)).toBeLessThanOrEqual(BATTERY[1]);
    expect(m.chargeOf(small)).toBeGreaterThan(BATTERY[1] - 2);
  });
  it('setCharge cannot put in more than the battery holds', async () => {
    const m = world(open(20, 12));
    const u = m.spawn(0, await addDesign(m, 0, IDLE), 3, 6);
    m.setCharge(u, 1_000_000);
    expect(m.chargeOf(u)).toBe(BATTERY[1]);
  });
});

describe('what the battery pays for', () => {
  it('a step costs moveEnergy: a fast drive on a small plant sprints on its battery, then goes at the plant\'s pace', async () => {
    const m = world(open(60, 12));
    const u = m.spawn(0, await addDesign(m, 0, EAST, { drive: 3 }), 3, 6);
    run(m, 6);
    expect(u.x).toBe(3 + 6);                               // the battery covers the first steps at full speed
    run(m, 34);
    const most = Math.floor((BATTERY[1] + 40 * PLANT[1]) / RULES.moveEnergy);
    expect(u.x - 3).toBeLessThanOrEqual(most);
    expect(u.x - 3).toBeGreaterThan(most - 4);
    const before = u.x;
    run(m, 40);                                            // battery gone: about 30 W of a 100 W drive
    expect(u.x - before).toBeLessThanOrEqual(Math.ceil((40 * PLANT[1]) / RULES.moveEnergy) + 1);
    expect(u.x - before).toBeGreaterThan(8);
  });
  it('a bot that cannot pay for a step stays put and pays nothing for it', async () => {
    const m = world(open(20, 12));
    const u = m.spawn(0, await addDesign(m, 0, EAST), 3, 6);
    m.setCharge(u, 0);
    const recs = run(m, 2);                                // 60 Wt in: not yet a step
    expect(u.x).toBe(3);
    expect(m.chargeOf(u)).toBeGreaterThan(2 * PLANT[1] - 3);
    expect(stepsOf(recs, u.id).every((s) => s > 0)).toBe(true);
  });
  it('the program is paid first: a big cpu on a small plant thinks its charge away and never moves', async () => {
    const m = world(open(40, 12));
    const u = m.spawn(0, await addDesign(m, 0, THINK(5800), { cpu: 2 }), 3, 6);
    m.setCharge(u, 0);
    const steps = stepsOf(run(m, 60), u.id);
    expect(u.x).toBe(3);
    expect(Math.max(...steps)).toBeLessThanOrEqual(PLANT[1] * RULES.stepsPerWt + 50); // stopped at the first check past its budget
    expect(m.chargeOf(u)).toBe(0);
  });
  it('with nothing in the battery a program gets only the steps the tick\'s charge pays for', async () => {
    const m = world(open(40, 12));
    const full = m.spawn(0, await addDesign(m, 0, THINK(5800), { cpu: 2 }), 3, 4);
    const dry = m.spawn(0, await addDesign(m, 0, THINK(5800), { cpu: 2 }), 3, 8);
    m.setCharge(dry, 0);
    const recs = run(m, 1);
    expect(stepsOf(recs, full.id)[0]).toBeGreaterThan(5000);
    expect(stepsOf(recs, dry.id)[0]).toBeLessThanOrEqual(PLANT[1] * RULES.stepsPerWt + 50);
  });
  it('a shot costs the weapon\'s energy: from empty, a gun fires as often as the plant can pay for', async () => {
    const m = world(open(20, 12));
    const gun = m.spawn(0, await addDesign(m, 0, SHOOT, { weapon: 1 }), 5, 6);
    m.spawn(1, await addDesign(m, 1, IDLE, { armour: 3 }), 6, 6);
    m.setCharge(gun, 0);
    const shots = run(m, 70).reduce((a, r) => a + r.shots.length, 0);
    const most = Math.floor((70 * PLANT[1]) / PARTS.weapon.energy[1]);
    expect(shots).toBeLessThanOrEqual(most);
    expect(shots).toBeGreaterThanOrEqual(most - 2);
  });
  it('a full battery fires every tick until it is spent', async () => {
    const m = world(open(20, 12));
    const gun = m.spawn(0, await addDesign(m, 0, SHOOT, { weapon: 1, battery: 2 }), 5, 6);
    m.spawn(1, await addDesign(m, 1, IDLE, { armour: 3 }), 6, 6);
    const recs = run(m, 3);
    expect(recs.map((r) => r.shots.length)).toEqual([1, 1, 1]);
    expect(m.chargeOf(gun)).toBeLessThan(BATTERY[2] - 3 * PARTS.weapon.energy[1] + 3 * PLANT[1] + 1);
  });
});
