// How units move beyond going from cell to cell: where a turret points and how it kicks. All of it is worked out
// from the tick shown and the ticks just before, never from what was drawn last, so that a match looks the same
// played, scrubbed or stepped backwards. Angles are bearings in radians: 0 north, a quarter turn east.

/** For how many ticks after a shot the turret stays on its target, and then how many it takes to come back to the front. */
export const AIM_HOLD = 6, AIM_RETURN = 5;
/** How long the kick of a shot lasts, in ticks, and how far back it throws the turret, in blocks of the model. */
export const RECOIL_TICKS = 1.5, RECOIL_BLOCKS = 1.4;

/** The bearing from one point of the map to another (x east, y south). */
export function bearing(from: { x: number; y: number }, to: { x: number; y: number }): number {
  return Math.atan2(to.x - from.x, from.y - to.y);
}
/** The difference from bearing `a` to bearing `b`, the short way round: -pi to pi. */
export function turnBetween(a: number, b: number): number {
  const d = (b - a) % (Math.PI * 2);
  return d > Math.PI ? d - Math.PI * 2 : d < -Math.PI ? d + Math.PI * 2 : d;
}
/** How much a turret is on its target `age` ticks after it fired: 1 while it holds, easing to 0 as it comes back. */
export function aimWeight(age: number): number {
  if (age < 0) return 0;
  if (age <= AIM_HOLD) return 1;
  const t = Math.min(1, (age - AIM_HOLD) / AIM_RETURN);
  return 1 - t * t * (3 - 2 * t);
}
/** Where a turret points: `front` is the way its hull faces, `target` the bearing of what it last fired at (null: nothing lately). */
export function turretBearing(front: number, target: number | null, age: number): number {
  return target === null ? front : front + turnBetween(front, target) * aimWeight(age);
}
/** How far back the turret is thrown `age` ticks after a shot, in blocks: all at once, then easing home. */
export function recoil(age: number): number {
  if (age < 0 || age >= RECOIL_TICKS) return 0;
  const t = 1 - age / RECOIL_TICKS;
  return RECOIL_BLOCKS * t * t;
}

/** For how many ticks a new bot rises out of the ground beside its base. */
export const BUILD_TICKS = 5;
/** How much of its height a bot has `age` ticks after it was built: a tenth at once, all of it by BUILD_TICKS, easing in. */
export function buildIn(age: number): number {
  if (age < 0) return 0.1;
  const t = Math.min(1, age / BUILD_TICKS);
  return 0.1 + 0.9 * (1 - (1 - t) * (1 - t));
}

/** How many pieces a unit breaks into, and for how many ticks they fly. */
export const DEBRIS_PIECES = 12, DEBRIS_TICKS = 8;
function chance(a: number, b: number): number {
  let h = (a * 374761393 + b * 668265263) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
/**
 * Where piece `k` of unit `id` is `age` ticks after the unit was destroyed, from where it stood: `x` east, `y` south
 * and `up`, in cells; its `size` in cells and how far it has tumbled (`spin`, radians). The same every time for the
 * same unit. Null before the unit dies and once the piece has come to rest and gone.
 */
export function debris(id: number, k: number, age: number): { x: number; y: number; up: number; size: number; spin: number } | null {
  if (age < 0 || age >= DEBRIS_TICKS || k < 0 || k >= DEBRIS_PIECES) return null;
  const way = chance(id, k * 3 + 1) * Math.PI * 2, out = 0.08 + 0.14 * chance(id, k * 3 + 2), lift = 0.25 + 0.3 * chance(id, k * 3 + 3);
  const fall = 0.2; // cells a tick, each tick: thrown up at `lift` it lands after 2 * lift / fall ticks, under 6, so every piece is down before it goes
  const flight = (2 * lift) / fall, t = Math.min(age, flight);
  return {
    x: Math.sin(way) * out * t, y: -Math.cos(way) * out * t, up: Math.max(0, lift * t - (fall * t * t) / 2),
    size: 0.16 * (1 - 0.6 * (age / DEBRIS_TICKS)) * (0.6 + 0.8 * chance(id, k + 77)), spin: t * (1 + 2 * chance(id, k + 31)),
  };
}

/** How bright the glowing blocks (lamps, engines) are at a moment of the match, in ticks: a slow pulse, 0.75 to 1. */
export function glow(time: number): number { return 0.875 + 0.125 * Math.sin(time * 0.9); }
