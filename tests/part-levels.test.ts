import { describe, expect, it } from 'vitest';
import { PARTS, designCost } from '../src/config';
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
