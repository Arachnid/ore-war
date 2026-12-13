import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RULES } from '../src/config';
import { mergeRules, playGame, summarize, type GameOutcome } from '../scripts/outcomes';
import type { MapFile } from '../src/sim/types';

describe('scripts/outcomes', () => {
  it('merges nested rule overrides with the defaults', () => {
    const r = mergeRules({ base: { hp: 123 }, tickCap: 50 });
    expect(r.base).toEqual({ ...RULES.base, hp: 123 });
    expect(r.tickCap).toBe(50);
  });

  it('summarizes eliminations, cap results and crystal', () => {
    const g = (o: Partial<GameOutcome>): GameOutcome => ({ seed: 1, ticks: 6000, cap: 6000, players: ['rush', 'foreman'], end: 'hp', baseHp: [100, 50], shotsAtBases: 10, damageToBases: 50, crystal: [[0, 10]], dryShare: 0.5, wallMs: 1000, ...o });
    const text = summarize([g({ end: 'elimination', ticks: 3000, baseHp: [0, 200] }), g({}), g({ end: 'draw', baseHp: [80, 80] })]);
    expect(text).toContain('base destroyed: 1/3 (33%), median tick 3000');
    expect(text).toContain('wins: rush 1, foreman 1, level 1');
    expect(text).toContain('decided on hp 1, draws 1');
    expect(text).toContain('mean base hp at cap 78, lowest 50');
    expect(text).toContain('500:0') // the lower median of 0,10,0,10,0,10;
    expect(text).toContain('50.0% of 100-tick samples');
  });

  it('plays a short scripted game on faultline', async () => {
    const map: MapFile = JSON.parse(readFileSync(new URL('../maps/faultline.json', import.meta.url), 'utf8'));
    const o = await playGame(map, 1, 600, {});
    expect(o.ticks).toBe(600);
    expect(o.end).not.toBe('elimination');
    expect(o.crystal).toHaveLength(1);
    expect(o.crystal[0].every((v) => v >= 0)).toBe(true);
  }, 60_000);
});
