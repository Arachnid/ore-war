import { describe, expect, it } from 'vitest';
import { PART_NAMES, designCost, designCrystal, type Parts } from '../src/config';
import { EXAMPLES } from '../src/harness/examples';
import { partsTable } from '../src/harness/prompt';

// Prices a design the way an agent reads the rules: find each part's line, find its level in the "level a/b/c" header,
// and take the number in the same place from the ore (and crystal) column. The table used to print every column from
// level 0 under "levels 1..3", and models priced the 70-ore miner at 40 or 60 (trace review, 2026-12-15).
function priceFromTable(table: string, parts: Parts): { ore: number; crystal: number } {
  let ore = 0, crystal = 0;
  for (const n of PART_NAMES) {
    const line = table.split('\n').find((l) => l.startsWith(`- ${n}: `));
    expect(line, n).toBeDefined();
    const levels = line!.match(/: level ([\d/]+)/)![1].split('/').map(Number);
    const col = (name: string) => line!.match(new RegExp(`[:;] ${name} ([\\d/]+)`))?.[1].split('/').map(Number);
    const at = levels.indexOf(parts[n]);
    expect(at, `${n} level ${parts[n]} is listed`).toBeGreaterThanOrEqual(0);
    const o = col('ore')!, c = col('crystal');
    expect(o.length, `${n}: one ore price per level`).toBe(levels.length);
    if (c) expect(c.length, `${n}: one crystal price per level`).toBe(levels.length);
    ore += o[at];
    crystal += c ? c[at] : 0;
  }
  return { ore, crystal };
}

describe('the parts table in the rules', () => {
  const table = partsTable();

  it('lists only the levels a design can choose, every column one entry per level', () => {
    expect(table).toContain('- drive: level 0/1/2/3 (level 0: none): ore 0/10/25/45; crystal 0/0/0/20; moveEvery 0/3/2/1');
    expect(table).toContain('- weapon: level 0/1/2/3 (level 0: none): ore 0/35/60/70');
    expect(table).toContain('- antenna: level 0/1 (level 0: none): ore 0/10');
    for (const line of table.split('\n')) {
      const levels = line.match(/: level ([\d/]+)/)![1].split('/').length;
      for (const m of line.matchAll(/[:;] [a-zA-Z]+ ([\d/]+)/g)) expect(m[1].split('/').length, line).toBe(levels);
    }
  });

  it('prices every example design, summed from the table, as the game does', () => {
    const bots = EXAMPLES.filter((d) => d.parts);
    expect(bots.length).toBeGreaterThan(2);
    for (const d of bots) expect(priceFromTable(table, d.parts!), d.name).toEqual({ ore: designCost(d.parts!), crystal: designCrystal(d.parts!) });
    const miner = bots.find((d) => d.name === 'miner')!;
    expect(priceFromTable(table, miner.parts!).ore).toBe(70);
  });
});
