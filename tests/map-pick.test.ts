import { describe, expect, it } from 'vitest';
import { MAX_MAP_SEED, freshMap } from '../src/server/map-pick';
import { parseRandomMapName } from '../src/sim/mapgen';

describe('freshMap', () => {
  it('gives a random map without a seed a new one, and leaves every other name alone', () => {
    expect(freshMap('random-2p', () => 17)).toBe('random-2p-17');
    expect(freshMap('random-4p-frost', () => 9)).toBe('random-4p-9-frost');
    expect(freshMap('random-2p-mesa-mirror', () => 8)).toBe('random-2p-8-mesa-mirror');
    expect(freshMap('random-2p-5')).toBe('random-2p-5');
    expect(freshMap('faultline')).toBe('faultline');
    expect(freshMap('random-3p-mirror', () => 3)).toBe('random-3p-mirror'); // no such map: left for the checks to refuse
    expect(freshMap('random-2p-nosuchbiome', () => 3)).toBe('random-2p-nosuchbiome');
    const picked = freshMap('random-2p');
    const seed = parseRandomMapName(picked)!.seed;
    expect(seed).toBeGreaterThanOrEqual(1);
    expect(seed).toBeLessThanOrEqual(MAX_MAP_SEED);
  });
});
