// The viewer's tone mapping, moving water and screen-space shade (viewer/src/effects.ts): what turns each on, and
// the water's clock, which must never make a frame of its own and must follow the video render's clock exactly.
import { NeutralToneMapping, NoToneMapping } from 'three';
import { describe, expect, it } from 'vitest';
import { AO, TONE, WaterClock, aoAtStart, aoMode, toneOf, waterMaterial } from '../viewer/src/effects';

describe('tone mapping', () => {
  it('is Neutral unless the page refuses it', () => {
    expect(TONE.mapping).toBe(NeutralToneMapping);
    expect(toneOf(null)).toBe(NeutralToneMapping);
    expect(toneOf('1')).toBe(NeutralToneMapping);
    expect(toneOf('0')).toBe(NoToneMapping);
    expect(toneOf('off')).toBe(NoToneMapping);
  });
});

describe('the water\'s clock', () => {
  it('moves by the time between drawn frames, and by one frame at most after a pause', () => {
    const c = new WaterClock();
    expect(c.frame(16)).toBeCloseTo(0.016);
    expect(c.frame(16)).toBeCloseTo(0.032);
    expect(c.frame(60_000)).toBeCloseTo(0.132); // a minute paused, or in the background: no jump
    expect(c.frame(-5)).toBeCloseTo(0.132);
  });
  it('follows the match exactly under a clock held by hand, so a video frame is the same each time it is drawn', () => {
    const a = new WaterClock(), b = new WaterClock();
    a.frame(500);
    expect(a.frame(16, 61.5)).toBe(61.5);
    expect(b.frame(9999, 61.5)).toBe(61.5);
  });
  it('stands still when asked (?water=0, or a reader who wants less motion)', () => {
    const c = new WaterClock(true);
    expect(c.frame(16)).toBe(0);
    expect(c.frame(16, 30)).toBe(0);
  });
  it('is a uniform of the water\'s own material, which the ground\'s does not share', () => {
    const m = waterMaterial(4);
    expect(m.time.value).toBe(0);
    expect(m.vertexColors).toBe(true);
    expect(m.customProgramCacheKey()).toBe('water:4');
  });
});

describe('the shade in screen space', () => {
  it('is on when asked, never when refused, and otherwise only with the glow and never in software', () => {
    expect(aoMode('1')).toBe('on');
    expect(aoMode('0')).toBe('off');
    expect(aoMode(null)).toBe('auto');
    expect(aoAtStart('on', false, true)).toBe(true);
    expect(aoAtStart('off', true, false)).toBe(false);
    expect(aoAtStart('auto', true, false)).toBe(true);
    expect(aoAtStart('auto', false, false)).toBe(false);
    expect(aoAtStart('auto', true, true)).toBe(false);
  });
  it('is kept cheap: few samples, and a radius of about a cell', () => {
    expect(AO.samples).toBeLessThanOrEqual(8);
    expect(AO.denoiseSamples).toBeLessThanOrEqual(4);
    expect(AO.radius).toBeLessThan(2);
  });
});
