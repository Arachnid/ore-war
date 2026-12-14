import { describe, expect, it } from 'vitest';
import { BOLT_TICKS, CHIP_TICKS, FIRE_CUBES, FIRE_TICKS, SCORCH_TICKS, SHAKE_MAX, SHAKE_TICKS, SMOKE_CUBES, SMOKE_START, SMOKE_TICKS, SPARKS, SPARK_TICKS, blast, chips, fireColour, scorch, shake, shot } from '../viewer/src/fx';

describe('blasts', () => {
  it('flash and burn at once, smoke after, and are gone once the smoke has climbed away', () => {
    const now = blast(7, 10.5, 4.5, 0);
    expect(now.hot.length).toBe(FIRE_CUBES + 1); // every cube of fire, and the flash
    expect(now.smoke).toEqual([]);
    const later = blast(7, 10.5, 4.5, FIRE_TICKS + 2);
    expect(later.hot).toEqual([]);
    expect(later.smoke.length).toBeGreaterThan(0);
    expect(later.smoke.length).toBeLessThanOrEqual(SMOKE_CUBES);
    const gone = blast(7, 10.5, 4.5, SMOKE_START + SMOKE_TICKS);
    expect(gone).toEqual({ hot: [], smoke: [] });
    expect(blast(7, 10.5, 4.5, -1)).toEqual({ hot: [], smoke: [] });
  });

  it('is the same every time for the same unit, and different for another', () => {
    expect(blast(7, 3.5, 3.5, 2.25)).toEqual(blast(7, 3.5, 3.5, 2.25));
    expect(blast(8, 3.5, 3.5, 2.25)).not.toEqual(blast(7, 3.5, 3.5, 2.25));
  });

  it('keeps its fire near where the unit stood and above the ground, and its smoke rising', () => {
    for (let age = 0; age < FIRE_TICKS; age += 0.5) for (const c of blast(3, 20.5, 9.5, age).hot) {
      expect(Math.hypot(c.x - 20.5, c.z - 9.5)).toBeLessThan(2.5);
      expect(c.y).toBeGreaterThan(0);
      expect(c.size).toBeGreaterThan(0);
    }
    const height = (age: number) => { const s = blast(3, 0, 0, age).smoke; return s.reduce((a, c) => a + c.y, 0) / s.length; };
    expect(height(30)).toBeGreaterThan(height(10));
  });

  it('cools its fire from white through yellow and orange to red', () => {
    const r = (c: number) => (c >> 16) & 255, g = (c: number) => (c >> 8) & 255, b = (c: number) => c & 255;
    expect(b(fireColour(0))).toBeGreaterThan(150);
    expect(g(fireColour(1))).toBeLessThan(g(fireColour(0.5)));
    expect(r(fireColour(0.5))).toBe(255);
    expect(fireColour(-1)).toBe(fireColour(0));
    expect(fireColour(2)).toBe(fireColour(1));
  });

  it('shakes the camera hardest at once, less as it fades, and not at all after', () => {
    expect(shake([])).toBe(0);
    expect(shake([0])).toBeCloseTo(SHAKE_MAX);
    expect(shake([SHAKE_TICKS / 2])).toBeCloseTo(SHAKE_MAX / 2);
    expect(shake([SHAKE_TICKS, -1, 40])).toBe(0);
    expect(shake([2, 0.5])).toBeCloseTo(shake([0.5]));
  });

  it('leaves burnt ground that fades and is gone after a while', () => {
    const fresh = scorch(5, 12, 7, 0), old = scorch(5, 12, 7, SCORCH_TICKS / 2);
    expect(fresh.length).toBeGreaterThan(20);
    expect(old.length).toBe(fresh.length);
    for (const [k, q] of fresh.entries()) {
      expect(Math.abs(q.x - 12.5)).toBeLessThan(1);
      expect(old[k].alpha).toBeCloseTo(q.alpha / 2);
    }
    expect(scorch(5, 12, 7, SCORCH_TICKS)).toEqual([]);
    expect(scorch(5, 12, 7, -1)).toEqual([]);
  });
});

describe('shots', () => {
  const from = { x: 2.5, y: 0.6, z: 2.5 }, to = { x: 8.5, z: 2.5 };
  const fire = (age: number, muzzle = true) => shot(11, from.x, from.y, from.z, to.x, to.z, age, 0x3366ff, muzzle);

  it('flash at the muzzle and fly a bolt to the target, head first, in the shooter\'s colour behind', () => {
    const start = fire(0.1), xs = start.map((c) => c.x);
    expect(Math.min(...xs)).toBeLessThan(3.5); // light at the gun
    expect(start.some((c) => c.colour === 0x3366ff)).toBe(true);
    const mid = fire(BOLT_TICKS / 2).filter((c) => c.colour === 0xffffff);
    expect(mid).toHaveLength(1);
    expect(mid[0].x).toBeCloseTo(5.5, 1); // halfway there
  });

  it('throw sparks where they hit, then nothing', () => {
    const hit = fire(BOLT_TICKS + 1);
    expect(hit).toHaveLength(SPARKS);
    for (const c of hit) { expect(Math.abs(c.x - to.x)).toBeLessThan(1.5); expect(c.y).toBeGreaterThan(0); }
    expect(fire(BOLT_TICKS + SPARK_TICKS + 0.01)).toEqual([]);
    expect(fire(-0.5)).toEqual([]);
  });

  it('from a shooter not in the view, show only the hit', () => {
    expect(fire(0.1, false)).toEqual([]);
    expect(fire(BOLT_TICKS + 1, false)).toEqual(fire(BOLT_TICKS + 1));
  });
});

describe('chips', () => {
  it('fly off in the colours given for a few ticks, then are gone', () => {
    const c = chips(4, 6.5, 6.5, 1, [0x111111, 0x222222], 5);
    expect(c).toHaveLength(5);
    expect(new Set(c.map((q) => q.colour))).toEqual(new Set([0x111111, 0x222222]));
    for (const q of c) expect(q.y).toBeGreaterThanOrEqual(0);
    expect(chips(4, 6.5, 6.5, CHIP_TICKS, [0x111111], 5)).toEqual([]);
    expect(chips(4, 6.5, 6.5, -0.1, [0x111111], 5)).toEqual([]);
    expect(chips(4, 6.5, 6.5, 2, [1], 3)).toEqual(chips(4, 6.5, 6.5, 2, [1], 3));
  });
});
