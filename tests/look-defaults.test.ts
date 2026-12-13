import { describe, expect, it } from 'vitest';
import { defaultLook, defaultTurret } from '../src/look/defaults';
import { repairLook } from '../src/look/repair';
import { isValid } from './look-helpers';
import { BASIC } from './helpers';

const gun = { ...BASIC, weapon: 1, cargo: 0 }, hauler = { ...BASIC, weapon: 0, cargo: 1 }, light = { ...BASIC, weapon: 0, cargo: 0 };

describe('default looks', () => {
  it.each([['gun', gun, true], ['hauler', hauler, false], ['light', light, false]] as const)('%s bot: valid as it stands', (_n, parts, armed) => {
    const look = defaultLook(parts);
    expect(isValid(look, 'bot')).toBe(true);
    expect(repairLook(look, 'bot', armed)).toEqual({ look, warnings: [] });
    expect(!!look.turret).toBe(armed);
  });
  it('the base: valid as it stands', () => {
    const look = defaultLook(null);
    expect(isValid(look, 'base')).toBe(true);
    expect(repairLook(look, 'base', false)).toEqual({ look, warnings: [] });
  });
  it('the three classes look different, and a gun that also carries is still a gun', () => {
    const [a, b, c] = [gun, hauler, light].map((p) => defaultLook(p).colour.join('\n'));
    expect(a).not.toBe(b); expect(b).not.toBe(c); expect(a).not.toBe(c);
    expect(defaultLook({ ...gun, cargo: 2 }).turret).toEqual(defaultTurret());
  });
  it('hands out copies: changing one does not change the next', () => {
    const one = defaultLook(light); one.colour[5] = 'PPPPPPPP';
    expect(defaultLook(light).colour[5]).not.toBe('PPPPPPPP');
    defaultTurret().colour[0] = 'LLLL';
    expect(defaultTurret().colour[0]).toBe('...L');
  });
});
