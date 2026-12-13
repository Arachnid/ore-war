import { describe, expect, it } from 'vitest';
import { AIM_HOLD, AIM_RETURN, BUILD_TICKS, DEBRIS_PIECES, DEBRIS_TICKS, RECOIL_BLOCKS, RECOIL_TICKS, aimWeight, bearing, buildIn, debris, glow, recoil, turnBetween, turretBearing } from '../viewer/src/motion';

const deg = (r: number) => (r * 180) / Math.PI, rad = (d: number) => (d * Math.PI) / 180;

describe('turret motion', () => {
  it('takes bearings on the map: north is up (y falls), east is to the right', () => {
    const at = { x: 5, y: 5 };
    expect(deg(bearing(at, { x: 5, y: 1 }))).toBeCloseTo(0);
    expect(deg(bearing(at, { x: 9, y: 5 }))).toBeCloseTo(90);
    expect(Math.abs(deg(bearing(at, { x: 5, y: 9 })))).toBeCloseTo(180);
    expect(deg(bearing(at, { x: 1, y: 5 }))).toBeCloseTo(-90);
    expect(deg(bearing(at, { x: 8, y: 2 }))).toBeCloseTo(45);
  });

  it('turns the short way round', () => {
    expect(deg(turnBetween(rad(10), rad(50)))).toBeCloseTo(40);
    expect(deg(turnBetween(rad(50), rad(10)))).toBeCloseTo(-40);
    expect(deg(turnBetween(rad(170), rad(-170)))).toBeCloseTo(20);
    expect(deg(turnBetween(rad(-170), rad(170)))).toBeCloseTo(-20);
    expect(deg(turnBetween(rad(0), rad(720 + 30)))).toBeCloseTo(30);
    expect(deg(turnBetween(rad(90), rad(90)))).toBeCloseTo(0);
  });

  it('holds on the target after a shot, then eases back to the front', () => {
    expect(aimWeight(-1)).toBe(0);
    expect(aimWeight(0)).toBe(1);
    expect(aimWeight(AIM_HOLD)).toBe(1);
    expect(aimWeight(AIM_HOLD + AIM_RETURN / 2)).toBeCloseTo(0.5);
    expect(aimWeight(AIM_HOLD + AIM_RETURN)).toBe(0);
    expect(aimWeight(1000)).toBe(0);
    let last = 1;
    for (let a = AIM_HOLD; a <= AIM_HOLD + AIM_RETURN; a += 0.25) { expect(aimWeight(a)).toBeLessThanOrEqual(last); last = aimWeight(a); }
  });

  it('points the turret at the target while it holds, part of the way as it returns, and ahead with nothing to aim at', () => {
    expect(turretBearing(rad(90), null, 0)).toBeCloseTo(rad(90));
    expect(deg(turretBearing(rad(90), rad(-45), 2))).toBeCloseTo(-45);
    expect(deg(turretBearing(rad(90), rad(130), AIM_HOLD + AIM_RETURN / 2))).toBeCloseTo(110);
    expect(deg(turretBearing(rad(170), rad(-170), AIM_HOLD + AIM_RETURN / 2))).toBeCloseTo(180); // through south, not all the way round
    expect(deg(turretBearing(rad(90), rad(130), AIM_HOLD + AIM_RETURN))).toBeCloseTo(90);
  });

  it('kicks back at the shot and eases home', () => {
    expect(recoil(0)).toBe(RECOIL_BLOCKS);
    expect(recoil(RECOIL_TICKS / 2)).toBeCloseTo(RECOIL_BLOCKS / 4);
    expect(recoil(RECOIL_TICKS)).toBe(0);
    expect(recoil(5)).toBe(0);
    expect(recoil(-0.1)).toBe(0);
  });
});

describe('building in, breaking up, glowing', () => {
  it('a new bot rises from a tenth of its height to all of it, never shrinking on the way', () => {
    expect(buildIn(-1)).toBeCloseTo(0.1);
    expect(buildIn(0)).toBeCloseTo(0.1);
    expect(buildIn(BUILD_TICKS)).toBe(1);
    expect(buildIn(BUILD_TICKS * 10)).toBe(1);
    let last = 0;
    for (let a = 0; a <= BUILD_TICKS; a += 0.25) { expect(buildIn(a)).toBeGreaterThanOrEqual(last); last = buildIn(a); }
  });

  it('pieces fly out from where the unit stood, come down, and are gone; the same every time for a unit', () => {
    expect(debris(7, 0, -0.1)).toBeNull();
    expect(debris(7, 0, DEBRIS_TICKS)).toBeNull();
    expect(debris(7, DEBRIS_PIECES, 1)).toBeNull();
    expect(debris(7, -1, 1)).toBeNull();
    for (let k = 0; k < DEBRIS_PIECES; k++) {
      const start = debris(7, k, 0)!;
      expect(start.up).toBe(0);
      expect(Math.hypot(start.x, start.y)).toBe(0);
      const mid = debris(7, k, 2)!, end = debris(7, k, DEBRIS_TICKS - 0.01)!;
      expect(mid.up).toBeGreaterThan(0);
      expect(end.up).toBeCloseTo(0, 9); // on the ground by the end
      expect(Math.hypot(end.x, end.y)).toBeGreaterThan(Math.hypot(mid.x, mid.y) - 1e-9);
      expect(Math.hypot(end.x, end.y)).toBeLessThan(1.5); // they land near where it stood
      expect(end.size).toBeLessThan(start.size);
      expect(debris(7, k, 2)).toEqual(mid);
    }
    // different units scatter differently
    expect(debris(8, 0, 3)).not.toEqual(debris(7, 0, 3));
    // and the pieces go all round, not one way
    const ways = new Set(Array.from({ length: DEBRIS_PIECES }, (_v, k) => { const p = debris(7, k, 3)!; return `${Math.sign(p.x)},${Math.sign(p.y)}`; }));
    expect(ways.size).toBeGreaterThanOrEqual(3);
  });

  it('glowing blocks pulse gently', () => {
    const seen = Array.from({ length: 200 }, (_v, i) => glow(i * 0.1));
    expect(Math.min(...seen)).toBeGreaterThanOrEqual(0.75);
    expect(Math.max(...seen)).toBeLessThanOrEqual(1);
    expect(Math.max(...seen) - Math.min(...seen)).toBeGreaterThan(0.2);
  });
});
