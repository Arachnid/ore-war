// How CI's shards are dealt: every file to exactly one shard, the work spread evenly, the same way every time.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { deal, weights } from './shard-sequencer';

const table: Record<string, number> = JSON.parse(readFileSync(join(__dirname, 'durations.json'), 'utf8'));
const self = (s: string) => s;

describe('dealing test files to shards', () => {
  it('gives every file to exactly one shard', () => {
    const files = Array.from({ length: 23 }, (_x, i) => `f${i}`);
    const shards = deal(files, 4, (f) => 1 + (Number(f.slice(1)) * 7) % 5, self);
    expect(shards).toHaveLength(4);
    expect(shards.flat().sort()).toEqual([...files].sort());
  });

  it('spreads the weight: no shard is more than the heaviest file above another', () => {
    const weight = weights(table), files = Object.keys(table);
    const sums = deal(files, 4, weight, self).map((s) => s.reduce((n, f) => n + weight(f), 0));
    expect(Math.max(...sums) - Math.min(...sums)).toBeLessThanOrEqual(Math.max(...Object.values(table)));
    // The slowest files, which a hash of their names once put together, are apart.
    const slowest = [...files].sort((a, b) => table[b] - table[a]).slice(0, 4);
    expect(new Set(slowest.map((f) => deal(files, 4, weight, self).findIndex((s) => s.includes(f)))).size).toBe(4);
  });

  it('deals the same shards whatever order the files come in', () => {
    const weight = weights(table), files = Object.keys(table);
    expect(deal([...files].reverse(), 4, weight, self)).toEqual(deal(files, 4, weight, self));
  });

  it('counts a file the table does not have as a middling one', () => {
    const weight = weights({ a: 1, b: 10, c: 100 });
    expect(weight('b')).toBe(10);
    expect(weight('new')).toBe(10);
    expect(weights({})('new')).toBe(1);
  });
});
