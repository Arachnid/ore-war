import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { generateMap, parseRandomMapName, randomMapName, surveyMap, BIOME_PROFILE } from '../src/sim/mapgen';
import { loadMap } from '../src/sim/map';
import type { MapFile } from '../src/sim/types';

const SEEDS = Array.from({ length: 30 }, (_v, i) => i + 1);

describe('generateMap, mirror style', () => {
  it('gives the same map for the same seed and a different one for another', () => {
    expect(generateMap({ style: 'mirror', seed: 7 })).toEqual(generateMap({ style: 'mirror', seed: 7 }));
    expect(generateMap({ style: 'mirror', seed: 7 }).rows).not.toEqual(generateMap({ style: 'mirror', seed: 8 }).rows);
    expect(generateMap({ style: 'mirror', seed: 7, factions: 4 })).toEqual(generateMap({ style: 'mirror', seed: 7, factions: 4 }));
  });

  it.each([2, 4] as const)('makes %i-faction maps that are symmetric, fair and reachable without felling trees', (factions) => {
    for (const seed of SEEDS) {
      const map = generateMap({ style: 'mirror', seed, factions });
      expect(() => loadMap(map, factions)).not.toThrow();
      expect(map.sites).toHaveLength(factions);
      const s = surveyMap(map);
      const where = `${map.name}`;
      expect(s.symmetric, where).toBe(true);
      expect(s.fair, where).toBe(true);
      expect(s.unreachableSites, where).toBe(0);
      expect(s.unreachableDeposits, where).toBe(0);
      expect(s.cutOffOpen, where).toBe(0); // no open ground is walled off for good
      expect(s.cutOffByTrees, where).toBeLessThanOrEqual(12); // at most a small glade behind trees
      expect(s.nearestKept, where).toBe(true); // a base's three nearest deposits are never behind trees
      expect(s.siteProfiles[0].nearestOre, where).toBeLessThanOrEqual(7);
      expect(s.siteProfiles[0].nearestCrystal, where).toBeGreaterThan(13); // no crystal at home: it is between the bases
      // Every base sits in a clearing.
      for (const site of map.sites) for (let dy = -1; dy <= 1; dy++) expect(map.rows[site.y + dy].slice(site.x - 1, site.x + 2), where).toBe('...');
    }
  });

  it.each([2, 4] as const)('on %i-faction maps, felling trees often opens a shorter way, as on the sample maps', (factions) => {
    const surveys = SEEDS.map((seed) => surveyMap(generateMap({ style: 'mirror', seed, factions })));
    // Gates add at most 60% to a way and groves only go where they cut nothing off, so going round stays reasonable.
    for (const s of surveys) expect(s.siteToSite).toBeLessThanOrEqual(s.siteToSiteFelled * 2);
    expect(surveys.filter((s) => s.siteToSite - s.siteToSiteFelled >= 6).length).toBeGreaterThanOrEqual(8);
    expect(surveys.filter((s) => s.nearerFelled > 0).length).toBeGreaterThanOrEqual(15);
  });

  it('keeps each biome near its terrain mix', () => {
    for (const biome of ['meadow', 'mesa', 'frost'] as const) {
      const shares = SEEDS.slice(0, 12).map((seed) => surveyMap(generateMap({ style: 'mirror', seed, biome })).share);
      const mean = (k: 'rock' | 'forest') => shares.reduce((a, s) => a + s[k], 0) / shares.length;
      expect(mean('rock')).toBeGreaterThan(BIOME_PROFILE[biome].rock * 0.5);
      expect(mean('rock')).toBeLessThan(BIOME_PROFILE[biome].rock * 1.6);
      expect(mean('forest')).toBeGreaterThan(0.01);
      expect(generateMap({ style: 'mirror', seed: 1, biome }).biome).toBe(biome);
    }
  });

  it('honours a chosen size and refuses impossible ones', () => {
    const m = generateMap({ style: 'mirror', seed: 3, width: 40, height: 32 });
    expect([m.width, m.height]).toEqual([40, 32]);
    expect(generateMap({ style: 'mirror', seed: 3, factions: 4, width: 50 }).height).toBe(50);
    expect(() => generateMap({ style: 'mirror', seed: 1, width: 41, height: 40 })).toThrow(/even/);
    expect(() => generateMap({ style: 'mirror', seed: 1, width: 200, height: 40 })).toThrow(/even, from 32 to 128/);
    expect(() => generateMap({ style: 'mirror', seed: 1, factions: 4, width: 48, height: 64 })).toThrow(/square/);
    expect(() => generateMap({ style: 'mirror', seed: 1, factions: 3 as 2 })).toThrow(/2 or 4/);
  });

  it('spreads seeds over every biome and gives some maps rivers', () => {
    const maps = SEEDS.map((seed) => generateMap({ style: 'mirror', seed }));
    expect(new Set(maps.map((m) => m.biome)).size).toBe(3);
    expect(maps.some((m) => surveyMap(m).share.water > 0.03)).toBe(true);
  });
});

describe('random map names', () => {
  it('round-trips', () => {
    for (const o of [{ seed: 17, factions: 2 as const }, { seed: 9, factions: 4 as const, biome: 'frost' as const },
      { seed: 3, factions: 3 as const, style: 'caves' as const }, { seed: 4, factions: 2 as const, biome: 'mesa' as const, style: 'mirror' as const }]) {
      expect(parseRandomMapName(randomMapName(o))).toEqual(o);
    }
    expect(randomMapName({ seed: 5 })).toBe('random-2p-5');
    expect(generateMap({ seed: 9, factions: 4, biome: 'frost' }).name).toBe('random-4p-9-frost');
    expect(generateMap({ seed: 9, factions: 2, biome: 'mesa', style: 'mirror' }).name).toBe('random-2p-9-mesa-mirror');
  }, 120_000); // generates 4-player maps: a few seconds here, but near a minute on a busy CI runner
  it('rejects names that are not random maps', () => {
    for (const n of ['faultline', 'random-5p-1', 'random-2p-', 'random-2p-1-lava', 'random-2p-1234567890', 'random-2p-1-', 'random-3p-1-mirror', 'random-2p-1-mesa-lava', 'random-2p-1-caves-mesa'])
      expect(parseRandomMapName(n), n).toBeNull();
    expect(parseRandomMapName('random-3p-1-rivers')).toEqual({ factions: 3, seed: 1, style: 'rivers' });
  });
});

describe('surveyMap', () => {
  it('finds the shipped maps symmetric and fair', () => {
    for (const name of ['faultline', 'ridge-four', 'highlands']) {
      const s = surveyMap(JSON.parse(readFileSync(`maps/${name}.json`, 'utf8')));
      expect(s.symmetric, name).toBe(true);
      expect(s.unreachableDeposits, name).toBe(0);
    }
  });
  it('notices a lopsided map, a walled-in site and ground behind trees', () => {
    const map: MapFile = {
      name: 'lopsided', width: 8, height: 8, deposits: [{ x: 1, y: 6, kind: 'ore', amount: 100 }],
      rows: ['........', '........', '........', '#####^##', '........', '........', '........', '........'],
      sites: [{ x: 1, y: 1 }, { x: 6, y: 6 }],
    };
    const s = surveyMap(map);
    expect(s.symmetric).toBe(false);
    expect(s.fair).toBe(false);
    expect(s.unreachableSites).toBe(1);
    expect(s.unreachableDeposits).toBe(1);
    expect(s.cutOffByTrees).toBeGreaterThan(0);
    expect(s.siteToSiteFelled).toBe(9); // 4.5 to the gap's near side (one diagonal), 2 through it, 2.5 to the site
    expect(s.nearerFelled).toBe(0);
    expect(s.nearestKept).toBe(false); // the ore is nearer once the belt is down
  });
});
