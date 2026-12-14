import { describe, it, expect } from 'vitest';
import { practiceMapFor } from '../src/harness/practice';
import { generateMap } from '../src/sim/mapgen';

describe('practice maps', () => {
  it('are random two-faction maps drawn from the seed, the same seed the same map', () => {
    const a = practiceMapFor(3);
    expect(a).toEqual(generateMap({ seed: 3, factions: 2 }));
    expect(practiceMapFor(3)).toBe(a); // kept, not made again
    expect(a.sites).toHaveLength(2);
    expect(practiceMapFor(4).rows).not.toEqual(a.rows);
  });

  it('forget old maps once many seeds have been played', () => {
    const first = practiceMapFor(100, 2);
    practiceMapFor(101, 2);
    practiceMapFor(102, 2);
    expect(practiceMapFor(100, 2)).not.toBe(first);
    expect(practiceMapFor(100, 2)).toEqual(first);
  });
});
