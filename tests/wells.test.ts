import { describe, it, expect } from 'vitest';
import { world, open, addDesign, run } from './helpers';
import { loadMap } from '../src/sim/map';
import { RULES } from '../src/config';

describe('fuel wells', () => {
  it('refill by their rate per 100 ticks, up to their cap, and are never used up', async () => {
    const m = world(open(14, 10), { deposits: [{ x: 8, y: 5, kind: 'fuel', amount: 10, regen: 40, cap: 30 }] });
    const miner = m.spawn(0, await addDesign(m, 0, `export function tick(): void { mine(E); }`, { cargo: 3 }), 7, 5);
    run(m, 2);
    const well = () => m.state.deposits.find((d) => d.x === 8 && d.y === 5);
    expect(miner.cargoFuel).toBe(10);
    expect(well()).toBeDefined();
    expect(well()!.amount).toBe(0);
    // The miner takes everything as it comes; over 100 ticks the well gives 40 in total.
    run(m, 98);
    expect(miner.cargoFuel + well()!.amount).toBe(10 + 40);
  });
  it('stop at the cap when nobody mines them, and say so in the tick record', () => {
    const m = world(open(14, 10), { deposits: [{ x: 8, y: 5, kind: 'fuel', amount: 0, regen: 50, cap: 20 }] });
    const recs = run(m, 100);
    expect(m.state.deposits[0].amount).toBe(20);
    expect(recs.some((r) => r.deposits.some((d) => d[0] === 8 && d[2] === 20))).toBe(true);
    expect(recs.slice(41).every((r) => r.deposits.length === 0)).toBe(true);
  });
  it('take the rules\' rate and their starting amount as cap when the map does not say', () => {
    const m = world(open(14, 10), { deposits: [{ x: 8, y: 5, kind: 'fuel', amount: 100 }, { x: 8, y: 7, kind: 'ore', amount: 100 }] });
    expect(m.state.deposits[0]).toMatchObject({ regen: RULES.fuelRegen, cap: 100 });
    expect(m.state.deposits[1].regen).toBeUndefined();
  });
  it('with regen 0 run dry but stay where they are', async () => {
    const m = world(open(14, 10), { deposits: [{ x: 8, y: 5, kind: 'fuel', amount: 5, regen: 0 }] });
    m.spawn(0, await addDesign(m, 0, `export function tick(): void { mine(E); }`), 7, 5);
    run(m, 50);
    expect(m.state.deposits[0].amount).toBe(0);
  });
  it('are checked when the map is loaded', () => {
    const f = (d: object) => () => loadMap({ name: 'x', width: 8, height: 8, rows: open(8, 8), sites: [{ x: 0, y: 0 }], deposits: [{ x: 3, y: 3, ...d } as never] }, 1);
    expect(f({ kind: 'ore', amount: 5, regen: 3 })).toThrow(/only fuel wells refill/);
    expect(f({ kind: 'fuel', amount: 50, cap: 10 })).toThrow(/cap/);
    expect(f({ kind: 'fuel', amount: 0, regen: 10, cap: 50 })).not.toThrow();
  });
});
