// Bots with no drive, and towing a bot of your own faction (Nick, 2026-12-16): a tug pulls one bot behind it, a step
// costs it RULES.towBotEnergy more, and a bot in tow can neither tow nor be towed by a second tug.
import { describe, it, expect } from 'vitest';
import { world, open, addDesign, run, tell, IDLE } from './helpers';
import { RULES, PARTS, designStats } from '../src/config';
import { checkHeader } from '../src/replay/reader';
import { REPLAY_VERSION } from '../src/replay/format';
import { botChecks } from '../src/harness/lint';
import type { HeaderLine } from '../src/replay/format';

const E = 1;
// Told an id by touch, hitches it, then steps east every tick it can.
const TUG = `let t: i32 = 0; export function tick(): void { if (touchCount() > 0) t = touchByte(0, 0) | (touchByte(0, 1) << 8) | (touchByte(0, 2) << 16); if (t > 0 && towing() == 0) tow(t); if (towing() != 0) move(${E}); }`;
const WALK = `export function tick(): void { move(${E}); }`;
const idBytes = (id: number) => [id & 255, (id >> 8) & 255, (id >> 16) & 255];
const TUG_PARTS = { drive: 3, hitch: 1, plant: 3, battery: 3 };

describe('bots with no drive', () => {
  it('a drive 0 design is legal, costs nothing for its drive and never moves by itself', async () => {
    expect(PARTS.drive.min).toBe(0);
    expect(PARTS.drive.cost[0]).toBe(0);
    const m = world(open(20, 12));
    const u = m.spawn(0, await addDesign(m, 0, WALK, { drive: 0 }), 5, 5);
    run(m, 10);
    expect([u.x, u.y]).toEqual([5, 5]);
  });

  it('design checks say a program that moves without a drive goes nowhere', () => {
    const s = designStats({ drive: 0, plant: 1, battery: 1, armour: 1, weapon: 0, cargo: 0, hitch: 0, antenna: 0, sensor: 1, cpu: 1 });
    expect(botChecks(s, WALK).join('\n')).toMatch(/no drive \(drive 0\)/);
  });
});

describe('towing a bot of your own faction', () => {
  async function pair(o: { trailerFaction?: number; rules?: object } = {}) {
    const m = world(open(24, 12), { rules: o.rules });
    const tug = m.spawn(0, await addDesign(m, 0, TUG, TUG_PARTS), 6, 5);
    const trailer = m.spawn(o.trailerFaction ?? 0, await addDesign(m, o.trailerFaction ?? 0, IDLE, { drive: 0 }), 5, 5);
    tell(m, tug, idBytes(trailer.id));
    return { m, tug, trailer };
  }

  it('the towed bot follows into the cell the tug left, at tow speed', async () => {
    const { m, tug, trailer } = await pair();
    run(m, 1);
    expect(tug.towing).toBe(trailer.id);
    run(m, 1);
    expect([tug.x, trailer.x]).toEqual([7, 6]);
    expect(tug.cooldown).toBe(PARTS.drive.moveEvery[3] * RULES.towSlowdown);
    run(m, 8);
    expect(trailer.x).toBe(tug.x - 1);
    expect(trailer.y).toBe(5);
  });

  it('each step costs the tug the extra tow energy', async () => {
    const paid = await pair(), free = await pair({ rules: { towBotEnergy: 0 } });
    run(paid.m, 2); run(free.m, 2);
    expect(paid.tug.x).toBe(7); expect(free.tug.x).toBe(7);
    expect(free.tug.energy - paid.tug.energy).toBe(RULES.towBotEnergy * RULES.stepsPerWt);
  });

  it('a tug without the energy for a towed step waits', async () => {
    const { m, tug } = await pair();
    run(m, 1);
    tug.energy = (RULES.moveEnergy + RULES.towBotEnergy - 1 - PARTS.plant.watts[3]) * RULES.stepsPerWt;
    run(m, 1);
    expect(tug.x).toBe(6);
  });

  it('will not hitch an enemy bot, and not when towBots is off (replays recorded before)', async () => {
    const enemy = await pair({ trailerFaction: 1 });
    run(enemy.m, 3);
    expect(enemy.tug.towing).toBe(0);
    const off = await pair({ rules: { towBots: false } });
    run(off.m, 3);
    expect(off.tug.towing).toBe(0);
    expect([off.trailer.x, off.trailer.y]).toEqual([5, 5]);
  });

  it('a bot in tow cannot be hitched by a second tug, and cannot tow', async () => {
    const { m, tug, trailer } = await pair();
    run(m, 1);
    const second = m.spawn(0, await addDesign(m, 0, TUG, TUG_PARTS), 5, 6);
    tell(m, second, idBytes(trailer.id));
    run(m, 1);
    expect(second.towing).toBe(0);
    expect(tug.towing).toBe(trailer.id);
  });

  it('the tow breaks when another bot takes the cell the tug left', async () => {
    const { m, tug, trailer } = await pair();
    run(m, 1);
    // A walker steps north from (6,6) into (6,5) in the same tick as the tug leaves it.
    const cut = m.spawn(0, await addDesign(m, 0, `export function tick(): void { move(0); }`, { drive: 3 }), 6, 6);
    run(m, 1);
    expect([cut.x, cut.y]).toEqual([6, 5]);
    expect(tug.towing).toBe(0);
    expect([trailer.x, trailer.y]).toEqual([5, 5]);
  });

  it('a towed bot that is destroyed leaves its wreck, and the tug lets go', async () => {
    const { m, tug, trailer } = await pair();
    run(m, 2);
    trailer.hp = 0;
    run(m, 1);
    expect(tug.towing).toBe(0);
    expect(m.state.wrecks.some((w) => w.id === trailer.id && !w.carriedBy)).toBe(true);
  });

  it('old replays without towBots play with wrecks only', () => {
    const h = checkHeader({ k: 'header', version: REPLAY_VERSION, rules: { towSlowdown: 2 } } as unknown as HeaderLine);
    expect((h.rules as { towBots: boolean }).towBots).toBe(false);
    expect(RULES.towBots).toBe(true);
  });
});
