// Fire, smoke, sparks and chips: what the fighting and the work on the map throw into the air, made of small cubes
// so that it belongs to the voxel world. Like motion.ts, every cube is worked out from what happened and how many
// ticks ago, never from what was drawn last, so a match looks the same played, scrubbed, stepped backwards or
// rendered frame by frame for a video. The engine-free parts (where each cube is) are here as plain functions;
// `Fx` puts them on the screen.
import { BoxGeometry, Color, InstancedMesh, Matrix4, MeshBasicMaterial, MeshLambertMaterial, Quaternion, Vector3, type Object3D } from 'three';

/** A cube in the air: where its middle is (x east, y up, z south, in cells), how wide it is, its colour, how far it has turned. */
export interface Cube { x: number; y: number; z: number; size: number; colour: number; spin: number }

/** How long, in ticks: a blast's fire burns, its smoke climbs, its burnt ground lasts, a shot's bolt flies, its sparks fly, and chips fly. */
export const FIRE_TICKS = 10, SMOKE_TICKS = 40, SMOKE_START = 6, SCORCH_TICKS = 400, BOLT_TICKS = 0.6, SPARK_TICKS = 4, CHIP_TICKS = 6;
/** How many cubes of fire and smoke a blast makes, and how many sparks a hit. */
export const FIRE_CUBES = 20, SMOKE_CUBES = 10, SPARKS = 7;
/** For how many ticks a blast shakes the camera, and by how much at most, in cells. */
export const SHAKE_TICKS = 2.5, SHAKE_MAX = 0.12;

function chance(a: number, b: number): number {
  let h = (a * 374761393 + b * 668265263) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const FIRE = [0xfff6c2, 0xffd25a, 0xff8a2a, 0xe0461e, 0x7a2a18];
const mix = (a: number, b: number, t: number) => {
  const ch = (s: number) => Math.round(lerp((a >> s) & 255, (b >> s) & 255, t));
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
};
/** The colour of fire as it cools: 0 white-hot, through yellow and orange, to 1 a dull red. */
export function fireColour(t: number): number {
  const k = Math.max(0, Math.min(FIRE.length - 1.0001, t * (FIRE.length - 1))), i = Math.floor(k);
  return mix(FIRE[i], FIRE[i + 1], k - i);
}

/**
 * A unit blown up at (x, z), `age` ticks ago: a flash, a ball of fire whose cubes cool as they fly out and up, then
 * smoke that climbs, spreads and drifts east. `hot` is what shines by its own light; `smoke` is lit by the sun.
 */
export function blast(id: number, x: number, z: number, age: number, scale = 1): { hot: Cube[]; smoke: Cube[] } {
  const hot: Cube[] = [], smoke: Cube[] = [];
  if (age < 0) return { hot, smoke };
  if (age < SHAKE_TICKS) {
    const f = 1 - age / SHAKE_TICKS;
    hot.push({ x, y: 0.5 * scale, z, size: (0.35 + 0.5 * (1 - f)) * scale, colour: fireColour(0.1 * (1 - f)), spin: id });
  }
  for (let k = 0; k < FIRE_CUBES * scale; k++) {
    const life = FIRE_TICKS * (0.5 + 0.5 * chance(id, k + 3)) * (scale > 1 ? 1.15 : 1);
    if (age >= life) continue;
    const way = chance(id, k) * Math.PI * 2, up = 0.2 + 0.8 * chance(id, k + 99), speed = 0.12 + 0.18 * chance(id, k + 7);
    const p = age / life, out = speed * age * (1 - age / (2.4 * life)) * 2.2 * (scale > 1 ? Math.sqrt(scale) * 1.1 : 1);
    hot.push({ x: x + Math.sin(way) * out * (1 - up * 0.5), y: 0.25 + up * out * 1.3 + 0.03 * age, z: z + Math.cos(way) * out * (1 - up * 0.5),
      size: (0.2 * (1 - p * 0.75) + 0.07 * chance(id, k + 5)) * Math.sqrt(scale), colour: fireColour(p), spin: age * 0.4 + k });
  }
  for (let k = 0; k < SMOKE_CUBES * scale; k++) {
    const t = age - 2 - (SMOKE_START - 2) * chance(id, k + 300), life = SMOKE_TICKS * (0.6 + 0.4 * chance(id, k + 301));
    if (t < 0 || t >= life) continue;
    const p = t / life, way = chance(id, k + 302) * Math.PI * 2, r = (0.2 + 0.5 * chance(id, k + 303)) * (0.5 + p) * scale;
    const g = Math.round(255 * lerp(0.18, 0.55, Math.min(1, p * 2.5)));
    smoke.push({ x: x + Math.sin(way) * r + p * 0.8, y: 0.4 + p * 2.6, z: z + Math.cos(way) * r - p * 0.3,
      size: (0.12 + 0.26 * Math.sin(Math.PI * Math.min(1, p * 1.15))) * Math.sqrt(scale), colour: (g << 16) | (g << 8) | Math.min(255, Math.round(g * 1.04)), spin: t * 0.05 + k });
  }
  return { hot, smoke };
}

/** How far the camera is thrown by the blasts of these ages, in cells: the nearest blast to its start counts. */
export function shake(ages: readonly number[], big: readonly number[] = []): number {
  let s = 0;
  for (const a of ages) if (a >= 0 && a < SHAKE_TICKS) s = Math.max(s, (1 - a / SHAKE_TICKS) * SHAKE_MAX);
  for (const a of big) if (a >= 0 && a < SHAKE_TICKS * 2) s = Math.max(s, (1 - a / (SHAKE_TICKS * 2)) * SHAKE_MAX * 3);
  return s;
}

/** How big a self-destruct's fireball is next to an ordinary death's, and how long its shock ring takes to spread. */
export const DETONATION_SCALE = 2.4, SHOCK_TICKS = 3, SHOCK_CUBES = 28;

/**
 * A bomber's self-destruct at (x, z), `age` ticks ago: the death's fireball made much bigger, and a ring of fire that
 * runs out along the ground to the edge of what it hit (`reach` cells from the middle).
 */
export function detonation(id: number, x: number, z: number, age: number, reach: number): { hot: Cube[]; smoke: Cube[] } {
  const b = blast(id, x, z, age, DETONATION_SCALE);
  if (age >= 0 && age < SHOCK_TICKS) {
    const p = age / SHOCK_TICKS, r = (reach + 0.5) * Math.sqrt(p);
    for (let k = 0; k < SHOCK_CUBES; k++) {
      const a = (k / SHOCK_CUBES) * Math.PI * 2 + chance(id, k + 500) * 0.2;
      b.hot.push({ x: x + Math.sin(a) * r, y: 0.12 + 0.1 * chance(id, k + 501), z: z + Math.cos(a) * r, size: 0.22 * (1 - p * 0.6), colour: fireColour(0.15 + p * 0.7), spin: age + k });
    }
  }
  return b;
}

/** A base blowing up, in its own ticks: FALL_RATE of them a second while the cut or the player stands on the
 *  match's last tick (Controller.aftermath), so it plays at one pace however fast the match was played up to it. */
export const FALL_RATE = 20;
/** How long the base's fall lasts, in its ticks: the blasts, the fireball and the fires on the ruin (smoke lasts to FALL_SMOKE). */
export const FALL_TICKS = 80, FALL_SMOKE = 150;
/** The blasts that go off round the base before and after the big one: when (its ticks), and where (cells from the middle). */
const FALL_POPS: readonly [number, number, number][] = [[0, -0.5, 0.35], [2, 0.55, -0.4], [9, 0.1, 0.6], [14, -0.7, -0.3], [58, 0.6, 0.5], [64, -0.4, -0.6]];
/** When the big one goes off, its ticks after the base falls: the sound's boom (sounds/explode_base.mp3) comes at once. */
const FALL_BOOM = 4;
/** How many cubes: steel and faction-coloured pieces of the base thrown out (that stay as its ruin), and fires on the ruin. */
export const FALL_CHUNKS = 46, FALL_FIRES = 14;

/**
 * A base destroyed at (x, z), `age` of its ticks ago (FALL_RATE a second), in its faction's `colour`: blasts round it,
 * then a white flash and a great fireball that rises into a mushroom of fire and smoke, a ring of fire and a ring of
 * dust that run out along the ground, pieces of the base thrown high that fall back and lie as its ruin, small
 * fires burning on the ruin, and a column of smoke that climbs and drifts. `hot` shines by its own light; `lit`
 * (smoke, dust, the pieces) is lit by the sun.
 */
export function baseFall(id: number, x: number, z: number, age: number, colour: number): { hot: Cube[]; lit: Cube[] } {
  const hot: Cube[] = [], lit: Cube[] = [];
  if (age < 0) return { hot, lit };
  for (const [at, dx, dz] of FALL_POPS) {
    const b = blast(id * 31 + at, x + dx, z + dz, age - at, 1.3);
    hot.push(...b.hot); lit.push(...b.smoke);
  }
  const t = age - FALL_BOOM;
  if (t >= 0) {
    // The flash: a white-hot ball, the size of the base and more, gone in a moment.
    if (t < 5) { const f = t / 5; hot.push({ x, y: 0.9, z, size: 1.2 + 1.8 * f, colour: fireColour(0.05 + 0.4 * f), spin: id + t * 0.2 }); }
    // The fireball: cubes of fire flung out and up that cool as they go, then the mushroom that rises from it.
    for (let k = 0; k < 90; k++) {
      const life = 16 + 14 * chance(id, k + 700);
      if (t >= life) continue;
      const p = t / life, way = chance(id, k + 701) * Math.PI * 2, up = chance(id, k + 702), speed = 0.18 + 0.22 * chance(id, k + 703);
      const out = speed * t * (1 - p * 0.55) * (1 - up * 0.6), rise = 0.3 + up * 2.6 * Math.sqrt(p) + 1.4 * p * p;
      hot.push({ x: x + Math.sin(way) * out, y: rise, z: z + Math.cos(way) * out, size: (0.5 - 0.32 * p) * (0.7 + 0.6 * chance(id, k + 704)), colour: fireColour(0.1 + p * 0.85), spin: t * 0.15 + k });
    }
    // The cap of the mushroom: fire at the top of the column that spreads and darkens into smoke.
    for (let k = 0; k < 26; k++) {
      const s0 = 6 + 6 * chance(id, k + 760), life = 24;
      const u = t - s0;
      if (u < 0 || u >= life) continue;
      const p = u / life, way = (k / 26) * Math.PI * 2 + chance(id, k + 761), r = 0.4 + 1.6 * Math.sqrt(p);
      hot.push({ x: x + Math.sin(way) * r, y: 2.6 + 1.3 * Math.sqrt(p), z: z + Math.cos(way) * r, size: 0.5 * (1 - p * 0.7), colour: fireColour(0.35 + 0.6 * p), spin: u * 0.1 + k });
    }
    // A ring of fire racing out along the ground, and a ring of dust behind it that rolls further and settles.
    if (t < 8) {
      const p = t / 8, r = 0.8 + 4.2 * Math.sqrt(p);
      for (let k = 0; k < 48; k++) {
        const a = (k / 48) * Math.PI * 2 + chance(id, k + 800) * 0.12;
        hot.push({ x: x + Math.sin(a) * r, y: 0.15 + 0.15 * chance(id, k + 801), z: z + Math.cos(a) * r, size: 0.3 * (1 - p * 0.65), colour: fireColour(0.12 + p * 0.75), spin: t + k });
      }
    }
    if (t < 34) {
      const p = t / 34, r = 0.8 + 5.4 * Math.sqrt(p);
      for (let k = 0; k < 40; k++) {
        const a = (k / 40) * Math.PI * 2 + chance(id, k + 820) * 0.15, g = Math.round(255 * lerp(0.42, 0.62, p));
        lit.push({ x: x + Math.sin(a) * r, y: 0.2 + 0.35 * Math.sin(Math.PI * p), z: z + Math.cos(a) * r, size: (0.32 + 0.2 * chance(id, k + 821)) * (1 - p * 0.8), colour: (g << 16) | (Math.round(g * 0.9) << 8) | Math.round(g * 0.78), spin: t * 0.05 + k });
      }
    }
    // Pieces of the base, its colour and its steel, thrown high; they land and lie where they fell.
    for (let k = 0; k < FALL_CHUNKS; k++) {
      const way = chance(id, k + 900) * Math.PI * 2, reach = 0.6 + 3.4 * chance(id, k + 901) ** 1.5, lift = 0.35 + 0.35 * chance(id, k + 902);
      const flight = 8 + 12 * chance(id, k + 903), q = Math.min(1, t / flight), size = 0.14 + 0.2 * chance(id, k + 904);
      const h = q < 1 ? 4 * lift * flight * 0.12 * q * (1 - q) : 0;
      lit.push({ x: x + Math.sin(way) * reach * q, y: size / 2 + h, z: z + Math.cos(way) * reach * q, size,
        colour: k % 3 === 0 ? colour : k % 3 === 1 ? 0x2c3036 : 0x6c727a, spin: q < 1 ? t * (0.3 + chance(id, k + 905)) : flight * 0.4 + k });
    }
    // Fires on the ruin, flickering lower as they burn out.
    for (let k = 0; k < FALL_FIRES; k++) {
      const start = 6 + 10 * chance(id, k + 950), u = t - start, life = FALL_TICKS - start - 10 * chance(id, k + 951);
      if (u < 0 || u >= life) continue;
      const way = chance(id, k + 952) * Math.PI * 2, r = 0.2 + 1.3 * chance(id, k + 953), p = u / life, flick = 0.75 + 0.25 * Math.sin(u * 1.7 + k);
      hot.push({ x: x + Math.sin(way) * r, y: 0.12 + 0.08 * flick, z: z + Math.cos(way) * r, size: (0.26 * (1 - p) + 0.05) * flick, colour: fireColour(0.25 + 0.5 * p), spin: u * 0.2 + k });
      if (k % 2 === 0) hot.push({ x: x + Math.sin(way) * r, y: 0.3 + 0.25 * ((u * 0.15 + chance(id, k)) % 1), z: z + Math.cos(way) * r, size: 0.1 * (1 - p) + 0.03, colour: fireColour(0.4 + 0.4 * p), spin: u * 0.3 })
    }
    // The column of smoke: it climbs from the ruin, swells and leans east on the wind.
    for (let k = 0; k < 60; k++) {
      const s0 = 4 + (FALL_SMOKE - 50) * (k / 60), life = 40 + 14 * chance(id, k + 980), u = t - s0;
      if (u < 0 || u >= life || s0 > FALL_TICKS) continue;
      const p = u / life, way = chance(id, k + 981) * Math.PI * 2, r = (0.2 + 0.6 * chance(id, k + 982)) * (0.6 + 1.4 * p);
      const g = Math.round(255 * lerp(0.12, 0.42, Math.min(1, p * 1.6)));
      lit.push({ x: x + Math.sin(way) * r + p * 1.6, y: 0.6 + p * 5.2, z: z + Math.cos(way) * r - p * 0.5,
        size: (0.3 + 0.5 * Math.sin(Math.PI * Math.min(1, p * 1.1))) * (0.8 + 0.4 * chance(id, k + 983)), colour: (g << 16) | (g << 8) | Math.min(255, Math.round(g * 1.05)), spin: u * 0.04 + k });
    }
  }
  return { hot, lit };
}
/** How much light a base's fall casts on the ground round it, 0 to 1, `age` of its ticks after it fell. */
export function fallLight(age: number): number {
  if (age < 0) return 0;
  const t = age - FALL_BOOM, pops = Math.max(0, 1 - age / 6) * 0.5;
  if (t < 0) return pops;
  return Math.max(pops, t < 3 ? 1 : Math.max(0.12 * Math.max(0, 1 - t / (FALL_TICKS - FALL_BOOM)), 1 - (t - 3) / 24));
}
/** How far a base's fall throws the camera, in cells, `age` of its ticks after it fell: hard at the big one, then rumbling. */
export function fallShake(age: number): number {
  const t = age - FALL_BOOM;
  if (age < 0) return 0;
  if (t < 0) return SHAKE_MAX * 1.5 * (1 - age / FALL_BOOM);
  return t < 20 ? SHAKE_MAX * 5 * (1 - t / 20) ** 1.5 + SHAKE_MAX * 0.4 : t < 70 ? SHAKE_MAX * 0.4 * (1 - (t - 20) / 50) : 0;
}

/** An armed bomber, `age` ticks after it armed: a warning light over it that blinks faster as the blast nears. */
export function armingLight(x: number, z: number, age: number, ticks: number): Cube[] {
  if (age < 0 || age >= ticks) return [];
  const rate = 2 + 4 * (age / ticks), on = Math.sin(age * rate * Math.PI * 2) > -0.2;
  return on ? [{ x, y: 1.05, z, size: 0.22, colour: 0xff2a1a, spin: age * 3 }] : [];
}

/**
 * A shot from a gun at (ax, ay, az) to (bx, bz) on the ground, `age` ticks ago: light at the muzzle, a bolt with a
 * white head and a tail in the shooter's colour that reaches the target in BOLT_TICKS, then sparks where it hits.
 * `muzzle` false leaves out the gun's end (the shooter is not in the view shown) but keeps the hit.
 */
export function shot(seed: number, ax: number, ay: number, az: number, bx: number, bz: number, age: number, colour: number, muzzle = true): Cube[] {
  const out: Cube[] = [];
  if (age < 0) return out;
  const len = Math.hypot(bx - ax, bz - az) || 1, dx = (bx - ax) / len, dz = (bz - az) / len;
  if (muzzle && age < 1) {
    const f = 1 - age;
    for (let k = 0; k < 4; k++) {
      const d = 0.25 + 0.18 * k * f;
      out.push({ x: ax + dx * d, y: ay, z: az + dz * d, size: (0.22 - 0.04 * k) * f + 0.03, colour: k === 0 ? 0xfffbe0 : 0xffd27a, spin: seed + k });
    }
  }
  if (muzzle && age < BOLT_TICKS + 0.25) {
    const head = Math.min(1, age / BOLT_TICKS), tail = age > BOLT_TICKS ? (BOLT_TICKS + 0.25 - age) * 20 : 5;
    for (let k = 0; k < 5 && k < tail; k++) {
      const t = head - k * 0.05;
      if (t < 0) continue;
      out.push({ x: lerp(ax, bx, t), y: lerp(ay, 0.45, t), z: lerp(az, bz, t), size: k === 0 ? 0.16 : 0.12 - k * 0.015, colour: k === 0 ? 0xffffff : colour, spin: 0 });
    }
  }
  const hit = age - BOLT_TICKS;
  if (hit >= 0 && hit < SPARK_TICKS) {
    const p = hit / SPARK_TICKS;
    for (let k = 0; k < SPARKS; k++) {
      const way = chance(seed, k) * Math.PI * 2, up = 0.3 + chance(seed, k + 9) * 0.7, s = 0.25 * hit;
      out.push({ x: bx - dx * 0.25 + Math.sin(way) * s, y: Math.max(0.02, 0.45 + up * s * 2 - 0.08 * hit * hit), z: bz - dz * 0.25 + Math.cos(way) * s,
        size: 0.07 * (1 - p), colour: fireColour(p * 0.8), spin: k });
    }
  }
  return out;
}

/** Bits knocked off something at (x, z), `age` ticks ago: wood and leaves off a tree, ore or crystal off a deposit. */
export function chips(seed: number, x: number, z: number, age: number, colours: readonly number[], n: number): Cube[] {
  const out: Cube[] = [];
  if (age < 0 || age >= CHIP_TICKS) return out;
  for (let k = 0; k < n; k++) {
    const way = chance(seed, k) * Math.PI * 2, out1 = 0.06 + 0.06 * chance(seed, k + 5), lift = 0.15 + 0.15 * chance(seed, k + 6);
    out.push({ x: x + Math.sin(way) * out1 * age, y: Math.max(0, 0.3 + lift * age - 0.06 * age * age), z: z + Math.cos(way) * out1 * age,
      size: 0.09 * (1 - age / CHIP_TICKS) + 0.02, colour: colours[k % colours.length], spin: age + k });
  }
  return out;
}

/** The ground burnt by a blast at cell (cx, cy), `age` ticks ago: quarter cells of soot, darkest in the middle, fading. */
export function scorch(id: number, cx: number, cy: number, age: number): { x: number; y: number; size: number; colour: number; alpha: number }[] {
  if (age < 0 || age >= SCORCH_TICKS) return [];
  const fade = 1 - age / SCORCH_TICKS, out: { x: number; y: number; size: number; colour: number; alpha: number }[] = [];
  for (let i = -4; i < 4; i++) for (let j = -4; j < 4; j++) {
    const d = Math.hypot(i + 0.5, j + 0.5) / 4;
    if (d + chance(cx * 8 + i + 1000, cy * 8 + j + id) * 0.45 > 1.05) continue;
    out.push({ x: cx + 0.5 + i * 0.22, y: cy + 0.5 + j * 0.22, size: 0.22, colour: d < 0.45 ? 0x0e0b09 : 0x2a2018, alpha: (0.75 - 0.3 * d) * fade });
  }
  return out;
}

/** Puts cubes on the screen: those that shine (fire, sparks, bolts) unlit, smoke and chips lit by the sun. */
export class Fx {
  readonly hot = new InstancedMesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial({ toneMapped: false }), 2048);
  readonly lit = new InstancedMesh(new BoxGeometry(1, 1, 1), new MeshLambertMaterial({ transparent: true, opacity: 0.82 }), 2048);
  private m4 = new Matrix4(); private q = new Quaternion(); private axis = new Vector3(0.5, 0.7, 0.3).normalize();
  private c = new Color(); private v = new Vector3(); private s = new Vector3();
  private n = { hot: 0, lit: 0 };

  constructor(parent: Object3D) {
    for (const m of [this.hot, this.lit]) { m.frustumCulled = false; m.count = 0; m.setColorAt(0, new Color(1, 1, 1)); }
    this.lit.castShadow = true;
    parent.add(this.hot, this.lit);
  }
  /** How many cubes of each kind the last frame drew: for tests. */
  get counts(): { hot: number; lit: number } { return { ...this.n }; }
  begin(): void { this.n = { hot: 0, lit: 0 }; }
  add(cubes: readonly Cube[], shines: boolean): void {
    const mesh = shines ? this.hot : this.lit, key = shines ? 'hot' : 'lit';
    for (const c of cubes) {
      if (this.n[key] >= mesh.instanceMatrix.count) return;
      this.m4.compose(this.v.set(c.x, c.y, c.z), this.q.setFromAxisAngle(this.axis, c.spin), this.s.setScalar(c.size));
      mesh.setMatrixAt(this.n[key], this.m4);
      mesh.setColorAt(this.n[key]++, this.c.setHex(c.colour));
    }
  }
  end(): void {
    for (const [m, n] of [[this.hot, this.n.hot], [this.lit, this.n.lit]] as const) {
      m.count = n;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }
}
