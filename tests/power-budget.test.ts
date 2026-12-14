import { describe, expect, it } from 'vitest';
import { RULES, designStats, powerBudget } from '../src/config';
import { powerLine } from '../src/harness/tools';
import { gameRules } from '../src/harness/prompt';

const RAIDER = { drive: 2, plant: 2, battery: 2, armour: 2, weapon: 2, cargo: 0, hitch: 0, antenna: 1, sensor: 2, cpu: 1 };
const MINER = { drive: 1, plant: 1, battery: 1, armour: 0, weapon: 0, cargo: 2, hitch: 0, antenna: 1, sensor: 2, cpu: 1 };

describe('power budget', () => {
  it('says what the drive leaves of the plant, and how often the gun fires standing and moving', () => {
    // plant 2 makes 60 W, drive 2 takes 100 Wt a step every 2 ticks, weapon 2 takes 375 Wt a shot, battery 2 holds 1500.
    expect(powerBudget(designStats(RAIDER))).toEqual({ drive: 50, spare: 10, shotEvery: 7, shotEveryMoving: 38, batteryShots: 4 });
  });

  it('never fires on the move when the drive takes all the plant makes, and has no gun figures without a weapon', () => {
    expect(powerBudget(designStats({ ...RAIDER, drive: 3 })).shotEveryMoving).toBe(0);
    expect(powerBudget(designStats(MINER))).toMatchObject({ shotEvery: 0, shotEveryMoving: 0, batteryShots: 0 });
    expect(powerBudget(designStats(RAIDER), { ...RULES, moveEnergy: 70 }).drive).toBe(35);
  });

  it('is told with every bot design saved', () => {
    expect(powerLine(designStats(RAIDER))).toBe('Power: plant 60 W. At full speed its drive takes 50 W of that, leaving 10 W. A full battery holds 4 shot(s); after that it fires once every 7 ticks standing still, once every 38 while moving at full speed. Its program takes up to 13 W more if it uses every step. ');
    expect(powerLine(designStats(MINER))).toMatch(/drive takes 33 W, more than the plant makes: the battery pays the difference/);
    expect(powerLine(designStats({ ...RAIDER, drive: 3 }))).toMatch(/and not at all while moving at full speed/);
  });

  it('and the rulebook works the trade through for a typical fighter, and says what crystal is worth', () => {
    const text = gameRules(RULES);
    expect(text).toContain('once every 7 ticks standing still but only once every 38 while it keeps moving');
    expect(text).toContain('crystal armour has 70 hit points against 50');
    expect(text).toContain('worth one and a half to two ordinary fighters');
  });
});
