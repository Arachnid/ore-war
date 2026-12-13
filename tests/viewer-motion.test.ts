import { describe, expect, it } from 'vitest';
import { AIM_HOLD, AIM_RETURN, RECOIL_BLOCKS, RECOIL_TICKS, aimWeight, bearing, recoil, turnBetween, turretBearing } from '../viewer/src/motion';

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
