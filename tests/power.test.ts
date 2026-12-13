// The power budget: energy in watts, solar as a fixed supply to its own bot, fuel for the shortfall.
import { describe, it, expect } from 'vitest';
import { world, open, addDesign, run, logsOf, IDLE } from './helpers';
import { PARTS, RULES, designStats, peakWatts, txFuelCost } from '../src/config';
import { systemPrompt } from '../src/harness/prompt';
import { HARNESS } from '../src/config';
import { BOT_API } from '../src/bot/prelude';

const EAST = `export function tick(): void { move(E); }`;
const WATTS = PARTS.solar.watts[1];
// Spins for about `n` steps a tick, then walks east.
const THINK = (n: number) => `export function tick(): void { let s = 0; for (let i = 0; i < ${Math.floor(n / 9)}; i++) s += i; listen(s & 7); move(E); }`;
const stepsOf = (recs: ReturnType<typeof run>, id: number) => recs.reduce((a, r) => a + (r.steps.find((s) => s[0] === id)?.[1] ?? 0), 0);

describe('the numbers', () => {
  it('a panel gives less than any one part can draw flat out', () => {
    const w = peakWatts();
    expect(w.drive.slice(1)).toEqual([33.3, 50, 100]);
    expect(w.cpu.slice(1)).toEqual([12.5, 37.5, 125]);
    expect(w.weapon.slice(1)).toEqual([200, 300]);
    expect(WATTS).toBeLessThan(w.drive[1]);                 // not even the slowest drive at full speed
    expect(WATTS).toBeLessThan(w.cpu[2]);
    expect(WATTS).toBeGreaterThan(w.cpu[1]);                // but the smallest cpu alone, yes
    expect(w.drive[1] + w.cpu[1]).toBeGreaterThan(WATTS);
    expect(designStats({ drive: 1, tank: 1, solar: 1, armour: 0, weapon: 0, cargo: 0, hitch: 0, antenna: 0, sensor: 1, cpu: 1 }).solar).toBe(WATTS);
    expect(designStats({ drive: 1, tank: 1, solar: 0, armour: 0, weapon: 0, cargo: 0, hitch: 0, antenna: 0, sensor: 1, cpu: 1 }).solar).toBe(0);
  });
  it('the prompt states the rule in watts and offers charge()', () => {
    const p = systemPrompt({ mode: 'prep', budgets: HARNESS });
    expect(p).toContain(`A solar panel supplies a steady ${WATTS} W to the bot it is on, and to nothing else`);
    expect(p).toContain(`one unit of fuel holds ${RULES.fuelEnergy} watt-ticks`);
    expect(p).toContain('It never becomes fuel');
    expect(p).toContain('watts 0/20');
    expect(p).not.toMatch(/Solar gives \d+ fuel/);
    expect(BOT_API.some((f) => f.name === 'charge')).toBe(true);
  });
});

describe('solar charges a capacitor, not a tank', () => {
  it('fills to the cap and stops; the tank never gains', async () => {
    const m = world(open(20, 12));
    const sun = m.spawn(0, await addDesign(m, 0, IDLE, { solar: 1 }), 3, 6);
    const none = m.spawn(0, await addDesign(m, 0, IDLE), 3, 8);
    sun.fuel = 10; none.fuel = 10;
    run(m, 5);
    expect(m.chargeOf(sun)).toBeGreaterThan(5 * WATTS - 5);
    expect(m.chargeOf(sun)).toBeLessThanOrEqual(5 * WATTS);
    run(m, 200);
    expect(m.chargeOf(sun)).toBeGreaterThan(RULES.capacitor - 5);
    expect(m.chargeOf(sun)).toBeLessThanOrEqual(RULES.capacitor);
    expect(sun.fuel).toBe(10);
    expect(m.chargeOf(none)).toBe(0);
    expect(none.fuel).toBe(10);
  });
  it('gives nothing to a base or another bot: a parked solar bot has only its tank to hand over', async () => {
    const m = world(open(20, 12));
    const base = m.unit(m.state.factions[0].baseId)!;
    const give = `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) { if (seenKind(i) == BASE || seenKind(i) == BOT) { transfer(seenId(i), TANK, 1000); transfer(seenId(i), FUEL, 1000); return; } } }`;
    const gen = m.spawn(0, await addDesign(m, 0, give, { solar: 1, tank: 3 }), base.x + 1, base.y);
    gen.fuel = 7;
    const f0 = base.fuel;
    run(m, 600);
    expect(gen.fuel).toBe(0);
    expect(base.fuel - f0).toBe(7);          // what was in the tank at the start, and not one unit more
    expect(m.chargeOf(gen)).toBeGreaterThan(0);
  });
  it('a program can read its charge', async () => {
    const m = world(open(20, 12));
    const src = `export function tick(): void { logi(1, charge()); }`;
    const sun = m.spawn(0, await addDesign(m, 0, src, { solar: 1 }), 3, 6);
    const none = m.spawn(0, await addDesign(m, 0, src), 3, 8);
    const recs = run(m, 4);
    const seen = logsOf(recs, sun.id).map((l) => Number(l.split(': ')[1]));
    expect(seen[0]).toBe(WATTS);            // this tick's sunlight is in before the program runs
    expect(seen[3]).toBeGreaterThan(seen[0]);
    expect(logsOf(recs, none.id)).toEqual(['1: 0', '1: 0', '1: 0', '1: 0']);
  });
});

describe('fuel makes up the difference', () => {
  it('a fuelled solar bot moves at its drive\'s full speed and burns less fuel than one without a panel', async () => {
    const m = world(open(120, 12));
    const sun = m.spawn(0, await addDesign(m, 0, EAST, { solar: 1, drive: 3, tank: 3 }), 2, 4);
    const plain = m.spawn(0, await addDesign(m, 0, EAST, { drive: 3, tank: 3 }), 2, 8);
    const f0 = plain.fuel;
    run(m, 100);
    expect(sun.x).toBe(plain.x);
    expect(plain.x - 2).toBe(100);
    expect(f0 - plain.fuel).toBe(100);
    // 100 W of drive, 20 W of it from the panel.
    expect(f0 - sun.fuel).toBeGreaterThanOrEqual(78);
    expect(f0 - sun.fuel).toBeLessThanOrEqual(81);
  });
  it('when the tank runs out the bot drops to what the panel can carry', async () => {
    const m = world(open(120, 8));
    const b = m.spawn(0, await addDesign(m, 0, EAST, { solar: 1, drive: 3 }), 2, 4);
    b.fuel = 20;
    run(m, 25);
    expect(b.fuel).toBe(0);
    expect(b.x - 2).toBe(25);               // full speed while fuel lasted
    const x = b.x;
    run(m, 80);
    expect(b.x - x).toBeGreaterThanOrEqual(15);
    expect(b.x - x).toBeLessThanOrEqual(17); // 20 W: a step every 5 ticks, whatever the drive
  });
});

describe('a bot on solar alone has to choose', () => {
  it('thinking hard leaves nothing for the drive', async () => {
    const m = world(open(120, 12));
    const light = m.spawn(0, await addDesign(m, 0, EAST, { solar: 1, cpu: 2 }), 2, 4);
    const heavy = m.spawn(0, await addDesign(m, 0, THINK(5000), { solar: 1, cpu: 2 }), 2, 8);
    light.fuel = 0; heavy.fuel = 0;
    const recs = run(m, 300);
    expect(light.x - 2).toBeGreaterThanOrEqual(55);
    expect(heavy.x - 2).toBeLessThanOrEqual(2);
    // And the thinking itself is held to what 20 W pays for: 3,200 steps a tick, not the cpu's 6,000.
    expect(stepsOf(recs, heavy.id)).toBeLessThanOrEqual(300 * (WATTS * (RULES.stepsPerFuel / RULES.fuelEnergy) + 20)); // a tick may overrun by an instruction or two
    expect(stepsOf(recs, heavy.id)).toBeGreaterThan(300 * 3000);
  });
  it('some thinking and some moving share the 20 W between them', async () => {
    const m = world(open(120, 12));
    const b = m.spawn(0, await addDesign(m, 0, THINK(700), { solar: 1, cpu: 1 }), 2, 4);
    b.fuel = 0;
    const recs = run(m, 300);
    const thinkWatts = stepsOf(recs, b.id) / 300 / (RULES.stepsPerFuel / RULES.fuelEnergy);
    expect(thinkWatts).toBeGreaterThan(5);
    const expected = (300 * (WATTS - thinkWatts)) / RULES.fuelEnergy;
    expect(b.x - 2).toBeGreaterThanOrEqual(Math.floor(expected) - 2);
    expect(b.x - 2).toBeLessThanOrEqual(Math.ceil(expected) + 1);
    expect(b.x - 2).toBeLessThan(46);       // well short of the 60 a solar bot that barely thinks manages
  });
  it('with an empty capacitor it still thinks at the dry rate', async () => {
    const m = world(open(20, 12));
    const b = m.spawn(0, await addDesign(m, 0, THINK(100000), { solar: 1, cpu: 1 }), 3, 6);
    b.fuel = 0;
    const recs = run(m, 50).slice(10);
    const dry = Math.floor((PARTS.cpu.steps[1] * RULES.dryStepsPct) / 100);
    for (const r of recs) expect(r.steps.find((s) => s[0] === b.id)![1]).toBeGreaterThanOrEqual(dry);
    for (const r of recs) expect(r.steps.find((s) => s[0] === b.id)![1]).toBeLessThanOrEqual(PARTS.cpu.steps[1] + 20);
  });
  it('it saves up for each shot', async () => {
    const m = world(open(20, 12));
    const shoot = `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) { if (seenKind(i) == BOT && seenFaction(i) != faction()) { fire(seenId(i)); return; } } }`;
    const gun = m.spawn(0, await addDesign(m, 0, shoot, { solar: 1, weapon: 1, sensor: 2 }), 3, 6);
    const fed = m.spawn(0, await addDesign(m, 0, shoot, { weapon: 1, sensor: 2, tank: 3 }), 3, 2);
    m.spawn(1, await addDesign(m, 1, IDLE, { armour: 3 }), 5, 6);
    m.spawn(1, await addDesign(m, 1, IDLE, { armour: 3 }), 5, 2);
    gun.fuel = 0;
    const recs = run(m, 60);
    const shots = (id: number) => recs.reduce((a, r) => a + r.shots.filter((s) => s[0] === id).length, 0);
    // 200 Wt a shot at 20 W, less a little for thinking: about one every 10 to 11 ticks. With fuel, one a tick.
    expect(shots(gun.id)).toBeGreaterThanOrEqual(4);
    expect(shots(gun.id)).toBeLessThanOrEqual(6);
    expect(shots(fed.id)).toBe(12);                      // one a tick until its target (60 hit points, 5 a shot) is gone
  });
  it('it can whisper on the radio but cannot shout: a transmission dearer than the capacitor never goes out', async () => {
    const m = world(open(60, 12));
    const say = (p: number) => `export function tick(): void { transmit(1, 7, ${p}); }`;
    const quiet = m.spawn(0, await addDesign(m, 0, say(5), { solar: 1, antenna: 3 }), 3, 6);
    const loud = m.spawn(0, await addDesign(m, 0, say(30), { solar: 1, antenna: 3 }), 3, 8);
    const fed = m.spawn(0, await addDesign(m, 0, say(30), { solar: 1, antenna: 3, tank: 3 }), 3, 10);
    quiet.fuel = 0; loud.fuel = 0;
    expect(txFuelCost(30) * RULES.fuelEnergy).toBeGreaterThan(RULES.capacitor);
    const recs = run(m, 100);
    const sent = (id: number) => recs.reduce((a, r) => a + r.tx.filter((t) => t[0] === id).length, 0);
    expect(sent(quiet.id)).toBeGreaterThanOrEqual(17);   // 100 Wt each at 20 W
    expect(sent(quiet.id)).toBeLessThanOrEqual(20);
    expect(sent(loud.id)).toBe(0);
    expect(sent(fed.id)).toBeGreaterThan(5);             // the same shout with fuel behind it
    expect(m.chargeOf(loud)).toBeGreaterThan(RULES.capacitor - 20);
  });
});

describe('towing', () => {
  it('a bot with a panel cannot be hitched even with an empty tank; one without can', async () => {
    const m = world(open(20, 12));
    const TOW = `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) { if (seenKind(i) == BOT && seenFaction(i) != faction()) { tow(seenId(i)); return; } } }`;
    const tugA = m.spawn(0, await addDesign(m, 0, TOW, { hitch: 1 }), 3, 3);
    const tugB = m.spawn(0, await addDesign(m, 0, TOW, { hitch: 1 }), 3, 8);
    const sun = m.spawn(1, await addDesign(m, 1, IDLE, { solar: 1 }), 4, 3);
    const dry = m.spawn(1, await addDesign(m, 1, IDLE), 4, 8);
    sun.fuel = 0; dry.fuel = 0;
    run(m, 5);
    expect(tugA.towing).toBe(0);
    expect(tugB.towing).toBe(dry.id);
  });
});
