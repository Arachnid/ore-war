// How units move beyond going from cell to cell: where a turret points and how it kicks, and how bright its lamps are. All of it is worked out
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

/** How bright glowing blocks (engines, lamps) are on a bot standing still, moving, and with its battery flat; 1 is their full colour. */
export const GLOW_IDLE = 0.5, GLOW_MOVING = 1.35, GLOW_FLAT = 0.12;
/**
 * How bright a bot's glowing blocks are `frac` of the way through a tick: `was` whether it moved into the tick shown,
 * `goes` whether it moves on out of it. It brightens or fades over the first half of the tick, so a bot that keeps
 * moving stays lit and one that stops winds down as it arrives.
 */
export function glowLevel(was: boolean, goes: boolean, frac: number, charged = true): number {
  if (!charged) return GLOW_FLAT;
  const from = was ? GLOW_MOVING : GLOW_IDLE, to = goes ? GLOW_MOVING : GLOW_IDLE, t = Math.max(0, Math.min(1, frac * 2));
  return from + (to - from) * t * t * (3 - 2 * t);
}
