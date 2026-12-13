import { describe, expect, it } from 'vitest';
import { PARTS, designCost, designStats, peakWatts, validateParts } from '../src/config';
import { FIGHTER, partDuel, partDuels } from '../scripts/part-duel';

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

describe('armour levels', () => {
  // Small fights (2 to 5 bots a side), the size fights in real matches are. Before the curve was flattened the
  // higher level won all 20 of every pairing.
  it('levels 1, 2 and 3 are each worth their ore on a fighter: none is beaten outright by another', async () => {
    for (const [lo, hi] of [[1, 2], [2, 3], [1, 3]]) {
      const r = await partDuels({ ...FIGHTER, armour: lo }, { ...FIGHTER, armour: hi }, 450, 20);
      expect(Math.min(...r.wins), `armour ${lo} v ${hi}: ${r.wins}`).toBeGreaterThanOrEqual(4);
    }
  }, 240_000);

  it('a bot with no armour is fragile but not made of paper, and each level adds less than the one before', () => {
    const hp = PARTS.armour.hp, cost = PARTS.armour.cost;
    expect(hp[0]).toBe(20);
    for (let l = 2; l < hp.length; l++) expect((hp[l] - hp[l - 1]) / (cost[l] - cost[l - 1])).toBeLessThan((hp[l - 1] - hp[l - 2]) / (cost[l - 1] - cost[l - 2]));
  });
});

describe('weapon levels', () => {
  const w = (level: number) => ({ ...FIGHTER, weapon: level });
  // Before, weapon 2 won all 20 at either size: more damage, more range and less fuel a point of damage for 30 ore more.
  it('weapon 1 holds its own against weapon 2 at equal ore in a small fight', async () => {
    const r = await partDuels(w(1), w(2), 450, 20);
    expect(Math.min(...r.wins), `weapon 1 v 2: ${r.wins}`).toBeGreaterThanOrEqual(6);
  }, 120_000);

  it('weapon 2 is worth its price when bots are massed: its reach lets a second rank fire', async () => {
    const r = await partDuels(w(1), w(2), 1500, 10);
    expect(r.wins[1]).toBeGreaterThanOrEqual(8);
  }, 120_000);

  it('the two hit as hard: level 2 buys reach, nothing else', () => {
    expect(PARTS.weapon.damage[1]).toBe(PARTS.weapon.damage[2]);
    expect(PARTS.weapon.range[1]).toBeLessThan(PARTS.weapon.range[2]);
    expect(PARTS.weapon.cost[1]).toBeLessThan(PARTS.weapon.cost[2] / 2);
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
