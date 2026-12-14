import { describe, expect, it } from 'vitest';
import { PARTS, designCost, designCrystal, designStats, peakWatts, validateParts } from '../src/config';
import { FIGHTER, partDuel, partDuels, priceOf } from '../scripts/part-duel';

describe('scripts/part-duel', () => {
  it('buys as many of each design as the ore allows and fights until one side is gone', async () => {
    const bare = { ...FIGHTER, armour: 0 }, heavy = { ...FIGHTER, armour: 3 };
    const r = await partDuel(bare, heavy, 800, 1);
    expect(r.costs).toEqual([designCost(bare), designCost(heavy)]);
    expect(r.counts).toEqual(r.costs.map((c) => Math.floor(800 / c)));
    expect(r.left[1 - r.winner]).toBe(0);
    expect(r.left[r.winner]).toBeGreaterThan(0);
    expect(r.hpLeft[r.winner]).toBeGreaterThan(0);
  });

  it('swaps the sides every other fight and steps the budget up', async () => {
    const r = await partDuels(FIGHTER, FIGHTER, 450, 4);
    expect(r.results.map((x) => x.counts[0])).toEqual([450, 450, 500, 500].map((ore) => Math.floor(ore / designCost(FIGHTER))));
    expect(r.wins[0] + r.wins[1] + r.undecided).toBe(4);
  });
});

// With power, how often a bot fires is set by its plant, so the fights below use the plant and battery real fighters
// carry (level 2), and price each crystal as one ore: the same mining time, and the least crystal is worth.
const REAL = { ...FIGHTER, plant: 2, battery: 2 };
async function bothSizes(a: typeof FIGHTER, b: typeof FIGHTER, crystalOre = 1, fights = 20): Promise<{ small: number[]; massed: number[] }> {
  const small = (await partDuels(a, b, 450, fights, crystalOre)).wins, massed = (await partDuels(a, b, 1500, fights, crystalOre)).wins;
  return { small, massed };
}

describe('armour levels', () => {
  // When power came in, the cheapest level won massed fights 20 to 0, before crystal was even counted.
  it('the ore levels are both worth buying: over small and massed fights each side wins at least 8 of 40', async () => {
    const r = await bothSizes({ ...REAL, armour: 1 }, { ...REAL, armour: 2 });
    const wins = [r.small[0] + r.massed[0], r.small[1] + r.massed[1]];
    expect(Math.min(...wins), `armour 1 v 2: small ${r.small}, massed ${r.massed}`).toBeGreaterThanOrEqual(8);
  }, 600_000);

  it('the crystal level, priced at 2 ore a crystal, wins massed fights against level 2 and holds its own in small ones', async () => {
    const r = await bothSizes({ ...REAL, armour: 2 }, { ...REAL, armour: 3 }, 2, 10);
    expect(r.massed[1], `massed ${r.massed}`).toBeGreaterThanOrEqual(9);
    expect(r.small[1], `small ${r.small}`).toBeGreaterThanOrEqual(3);
  }, 600_000);

  it('each level adds hit points; only the top one takes crystal, and more than doubles level 2', () => {
    const { hp, crystal } = PARTS.armour;
    expect(hp[0]).toBe(20);
    for (let l = 1; l < hp.length; l++) expect(hp[l]).toBeGreaterThan(hp[l - 1]);
    expect(crystal.map((c) => c > 0)).toEqual([false, false, false, true]);
    expect(hp[3]).toBeGreaterThan(2 * hp[2]);
  });
});

describe('weapon levels', () => {
  const w = (level: number) => ({ ...REAL, weapon: level });
  it('weapon 1 is the better buy in a small fight, weapon 2 when bots are massed', async () => {
    const r = await bothSizes(w(1), w(2));
    expect(r.small[0], `small ${r.small}`).toBeGreaterThanOrEqual(12);
    expect(r.massed[1], `massed ${r.massed}`).toBeGreaterThanOrEqual(12);
  }, 300_000);

  it('levels 1 and 2 need no crystal and hit alike; level 2 buys reach and fires a fifth more often on the same power', () => {
    const { damage, range, energy, crystal } = PARTS.weapon;
    expect(damage[1]).toBe(damage[2]);
    expect(range[1]).toBeLessThan(range[2]);
    expect(energy[1] / energy[2]).toBe(1.2);
    expect(crystal.map((c) => c > 0)).toEqual([false, false, false, true]);
  });

  it('the crystal gun more than doubles damage per watt-tick, at level 2 reach (no more than the base gun)', () => {
    const { damage, range, energy } = PARTS.weapon;
    expect(damage[3] / energy[3]).toBeGreaterThan(2 * damage[2] / energy[2]);
    expect(range[3]).toBe(range[2]);
  });

  it('the crystal gun, priced at 2 ore a crystal, wins massed fights against level 2 and holds its own in small ones', async () => {
    const r = await bothSizes(w(2), w(3), 2, 10);
    expect(r.massed[1], `massed ${r.massed}`).toBeGreaterThanOrEqual(9);
    expect(r.small[1], `small ${r.small}`).toBeGreaterThanOrEqual(3);
  }, 600_000);
});

describe('pricing crystal in part-duel', () => {
  it('counts each crystal at the rate given, and leaves it out by default', () => {
    const top = { ...REAL, armour: 3, weapon: 3 };
    expect(priceOf(top)).toBe(designCost(top));
    expect(priceOf(top, 2)).toBe(designCost(top) + 2 * designCrystal(top));
  });
});

describe('cpu levels', () => {
  it('there are two: the third, which 19 of 20 agent designs never took, is gone', () => {
    expect(validateParts({ ...FIGHTER, cpu: 2 })).toBeNull();
    expect(validateParts({ ...FIGHTER, cpu: 3 })).toBe('parts.cpu must be 1..2, got 3');
    expect(designStats({ ...FIGHTER, cpu: 2 }).steps).toBe(6000);
    expect(peakWatts().cpu).toHaveLength(3);
  });
});

describe('the hitch', () => {
  it('is cheap enough to put on a miner on the chance of a wreck: 5 ore', () => {
    expect(designCost({ ...FIGHTER, hitch: 1 }) - designCost(FIGHTER)).toBe(5);
  });
});
