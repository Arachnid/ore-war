// Shots files: the validator, the timing rule, the camera, and the director as a clock, all without a page.
import { createHash } from 'node:crypto';
import { gzipSync, strToU8 } from 'fflate';
import { describe, expect, it, vi } from 'vitest';
import { replayDigest } from '../src/commentary/digest';
import { CameraSpring, Director, FINALE_CAMERA, FINALE_MS, FOLLOW_JUMP_MS, FOLLOW_LAG_MS, LINE_TIMING, lineMs, lineStarts, spoken, talkMs, MS_PER_CHARACTER, SHOT_ANGLE, SHOT_LIMITS, UPRIGHT_KEEP, SHOT_MIN_MS, SLOW_MAX, cutMs, playMs, playSpeed, resolveCamera, uprightTurn, shotAtTick, shotMs, shotStarts, titleMs, validateShots, finaleOf, withFinale, type Shot, type ShotsFile } from '../src/commentary/shots';

const SHA = 'ab'.repeat(32);
const shot = (over: Partial<Shot> = {}): Shot => ({ from: 0, to: 99, speed: 50, camera: { fit: 'map' }, narration: 'Red opens with two miners.', ...over });
const file = (shots: unknown[] = [shot()], over: Record<string, unknown> = {}) => ({ version: 1, replay: SHA, author: 'hand', title: 'A short match', shots, ...over });
const errorsOf = (input: unknown, replay?: { length: number; factions: number }): string[] => {
  const r = validateShots(input, replay);
  if (r.ok) throw new Error('expected the file to be refused');
  return r.errors;
};
const good = (input: unknown, replay?: { length: number; factions: number }) => {
  const r = validateShots(input, replay);
  if (!r.ok) throw new Error(`expected the file to pass: ${r.errors.join('; ')}`);
  return r;
};

describe('timing', () => {
  it('a shot lasts its ticks at its speed plus its hold', () => {
    expect(playMs(shot({ from: 10, to: 109, speed: 20 }))).toBe(5000);
    expect(shotMs(shot({ from: 10, to: 109, speed: 20, narration: '' }))).toBe(5000);
    expect(shotMs(shot({ from: 10, to: 109, speed: 20, holdMs: 1500, narration: '' }))).toBe(6500);
  });
  it('a still lasts its hold', () => {
    expect(playMs(shot({ from: 40, to: 40, speed: 0 }))).toBe(0);
    expect(shotMs(shot({ from: 40, to: 40, speed: 0, holdMs: 7000, narration: '' }))).toBe(7000);
  });
  it('is never shorter than it takes to read the narration, or than two seconds', () => {
    expect(shotMs(shot({ from: 0, to: 0, speed: 400, narration: '' }))).toBe(SHOT_MIN_MS);
    expect(shotMs(shot({ from: 0, to: 0, speed: 0, narration: 'x'.repeat(39) }))).toBe(2000);
    expect(shotMs(shot({ from: 0, to: 0, speed: 0, holdMs: 100, narration: 'x'.repeat(100) }))).toBe(100 * MS_PER_CHARACTER);
    expect(shotMs(shot({ from: 0, to: 399, speed: 40, narration: 'x'.repeat(100) }))).toBe(10_000);
  });
  it('the cut is the title card and then every shot', () => {
    const f = good(file([shot({ to: 99, speed: 50 }), shot({ from: 5, to: 5, speed: 0, holdMs: 3000 }), shot({ from: 0, to: 199, speed: 400, narration: 'x'.repeat(80) })])).file;
    expect(titleMs(f)).toBe(2000);
    expect(shotStarts(f)).toEqual([2000, 4000, 7000]);
    expect(cutMs(f)).toBe(11_000);
    expect(titleMs({ ...f, title: 'T'.repeat(100) })).toBe(5000);
    // no title, no card
    expect(titleMs({ ...f, title: '  ' })).toBe(0);
    expect(shotStarts({ ...f, title: '' })).toEqual([0, 2000, 5000]);
    expect(cutMs({ ...f, title: '' })).toBe(9000);
  });
});

describe('validateShots', () => {
  it('passes a good file and gives back a clean copy', () => {
    const input = file([
      shot({ holdMs: 500, view: 1, select: 12, notes: [1, 4] }),
      shot({ from: 50, to: 50, speed: 0, camera: { follow: 12, zoom: 2 }, view: 'truth' }),
      shot({ from: 20, to: 30, speed: 1.5, camera: { x: 4, y: 7.5, zoom: 0.5 } }),
      shot({ camera: { fit: { x: 2, y: 3, width: 10, height: 6 } } }),
    ], { replay: SHA.toUpperCase() });
    const r = good(input, { length: 100, factions: 2 });
    expect(r.warnings).toEqual([]);
    expect(r.file).toEqual({ ...input, replay: SHA });
    expect(r.file.shots[0]).not.toBe(input.shots[0]);
    expect(r.file.shots[0].notes).not.toBe((input.shots[0] as Shot).notes);
    expect(Object.keys(r.file.shots[1])).toEqual(['from', 'to', 'speed', 'camera', 'view', 'narration']);
  });

  it('drops fields that are not in the format, with a warning each', () => {
    const r = good({ ...file([{ ...shot({ camera: { follow: 3, zoom: 1, x: 9 } as never }), sound: 'boom' }, { ...shot({ camera: { fit: 'map', zoom: 2 } as never }) },
      shot({ camera: { fit: { x: 0, y: 0, width: 4, height: 4, pad: 1 } } as never }), shot({ camera: { x: 1, y: 1, zoom: 1, tilt: 3 } as never })]), music: 'march' });
    expect(r.warnings).toEqual([
      'file: unknown field "music" dropped', 'shots[0]: unknown field "sound" dropped', 'shots[0].camera: unknown field "x" dropped',
      'shots[1].camera: unknown field "zoom" dropped', 'shots[2].camera.fit: unknown field "pad" dropped', 'shots[3].camera: unknown field "tilt" dropped',
    ]);
    expect(r.file).not.toHaveProperty('music');
    expect(r.file.shots[0]).not.toHaveProperty('sound');
    expect(r.file.shots.map((s) => s.camera)).toEqual([{ follow: 3, zoom: 1 }, { fit: 'map' }, { fit: { x: 0, y: 0, width: 4, height: 4 } }, { x: 1, y: 1, zoom: 1 }]);
  });

  it('warns of a still whose `to` is not its `from`', () => {
    expect(good(file([shot({ from: 3, to: 9, speed: 0 })])).warnings).toEqual(['shots[0]: speed 0 is a still on from (3); to (9) is not shown']);
  });

  it('refuses what is not a shots file at all', () => {
    for (const bad of [null, 7, 'shots', [], undefined]) expect(errorsOf(bad)).toEqual(['a shots file must be a JSON object']);
    expect(errorsOf({})).toEqual([
      'version: must be 1', 'replay: must be the SHA-256 of the replay, as 64 hex digits', 'author: must be a string', 'title: must be a string', 'shots: must be a list',
    ]);
  });

  it('says what is wrong with the head of the file', () => {
    expect(errorsOf(file(undefined, { version: 2 }))).toEqual(['version: must be 1']);
    expect(errorsOf(file(undefined, { replay: 'abc' }))).toEqual(['replay: must be the SHA-256 of the replay, as 64 hex digits']);
    expect(errorsOf(file(undefined, { replay: 'g'.repeat(64) }))).toHaveLength(1);
    expect(errorsOf(file(undefined, { replay: 5 }))).toHaveLength(1);
    expect(errorsOf(file(undefined, { title: 'T'.repeat(101) }))).toEqual(['title: 101 characters; at most 100']);
    expect(errorsOf(file(undefined, { author: 'a'.repeat(101) }))).toEqual(['author: 101 characters; at most 100']);
    expect(errorsOf(file(undefined, { author: ' ' }))).toEqual(['author: must not be empty (a model name, or "hand")']);
    expect(errorsOf(file([]))).toEqual(['shots: must have at least one shot']);
    expect(errorsOf(file(Array.from({ length: 451 }, () => shot())))).toEqual(['shots: 451 shots; at most 450']);
    expect(good(file(undefined, { title: '' })).file.title).toBe('');
  });

  it('gives a message for each fault in a shot, saying which shot', () => {
    expect(errorsOf(file([shot(), 'a shot', null]))).toEqual(['shots[1]: must be an object', 'shots[2]: must be an object']);
    const one = (over: Record<string, unknown>) => errorsOf(file([shot(), { ...shot(), ...over }]));
    expect(one({ from: -1 })).toEqual(['shots[1].from: must be a tick (a whole number, 0 or more)']);
    expect(one({ from: 1.5 })).toHaveLength(1);
    expect(one({ from: '3' })).toHaveLength(1);
    expect(one({ to: null })).toEqual(['shots[1].to: must be a tick (a whole number, 0 or more)']);
    expect(one({ from: 50, to: 49 })).toEqual(['shots[1].to: tick 49 is before from (50); to replay a moment, add another shot']);
    for (const speed of [-1, 0.5, 401, NaN, Infinity, '10', undefined]) expect(one({ speed })).toEqual(['shots[1].speed: must be 0 (a still) or from 1 to 400 ticks a second']);
    for (const holdMs of [-1, 20_001, '100', NaN]) expect(one({ holdMs })).toEqual(['shots[1].holdMs: must be from 0 to 20000']);
    for (const view of ['red', -1, 0.5, null]) expect(one({ view })).toEqual(['shots[1].view: must be "truth" or a faction\'s number']);
    for (const select of [-1, 2.5, '7', null]) expect(one({ select })).toEqual(['shots[1].select: must be a unit\'s id']);
    expect(one({ narration: 'x'.repeat(401) })).toEqual(['shots[1].narration: 401 characters; at most 400']);
    expect(one({ narration: 12 })).toEqual(['shots[1].narration: must be a string']);
    for (const notes of [3, [0], [1, 'two'], [1.5]]) expect(one({ notes })).toEqual(['shots[1].notes: must be a list of note ids (whole numbers from 1)']);
    expect(one({ notes: Array.from({ length: 33 }, (_x, i) => i + 1) })).toEqual(['shots[1].notes: 33 notes; at most 32']);
    // every fault at once, each with its own message
    expect(one({ from: -1, to: 'x', speed: 900, holdMs: -5, camera: 4, view: 'me', select: -2, narration: 0, notes: 'all' })).toHaveLength(9);
    // bounds that just pass
    expect(good(file([shot({ from: 7, to: 7, speed: 400, holdMs: 20_000, narration: 'x'.repeat(400), notes: Array.from({ length: 32 }, (_x, i) => i + 1) }), shot({ speed: 1, holdMs: 0 })])).file.shots).toHaveLength(2);
  });

  it('checks the camera', () => {
    const cam = (camera: unknown) => errorsOf(file([{ ...shot(), camera }]));
    const shape = 'shots[0].camera: must be {x, y, zoom}, {follow, zoom}, {fit: "map"} or {fit: {x, y, width, height}}';
    for (const c of [undefined, null, 'map', 3, []]) expect(cam(c)).toEqual([shape]);
    expect(cam({})).toEqual(['shots[0].camera: x and y must be numbers (a map cell)', 'shots[0].camera.zoom: must be from 0.1 to 8']);
    expect(cam({ x: 1, y: '2', zoom: 1 })).toEqual(['shots[0].camera: x and y must be numbers (a map cell)']);
    expect(cam({ x: NaN, y: 2, zoom: 1 })).toHaveLength(1);
    for (const zoom of [0, 0.05, 8.5, '2', undefined]) expect(cam({ x: 1, y: 2, zoom })).toEqual(['shots[0].camera.zoom: must be from 0.1 to 8']);
    expect(cam({ follow: -1, zoom: 2 })).toEqual(['shots[0].camera.follow: must be a unit\'s id']);
    expect(cam({ follow: 1.5, zoom: 99 })).toEqual(['shots[0].camera.follow: must be a unit\'s id', 'shots[0].camera.zoom: must be from 0.1 to 8']);
    for (const fit of ['all', 3, null, []]) expect(cam({ fit })).toEqual(['shots[0].camera.fit: must be "map" or {x, y, width, height}']);
    expect(cam({ fit: { x: 1, width: 3, height: 3 } })).toEqual(['shots[0].camera.fit: x and y must be numbers (a map cell)']);
    expect(cam({ fit: { x: 1, y: 1, width: 0, height: 3 } })).toEqual(['shots[0].camera.fit: width and height must be more than 0 (in cells)']);
    expect(cam({ fit: { x: 1, y: 1, width: 3, height: -3 } })).toHaveLength(1);
    expect(cam({ fit: { x: 'a', y: 1, width: 3 } })).toHaveLength(2);
  });

  it('with the replay to hand, refuses ticks and factions it does not have', () => {
    const replay = { length: 100, factions: 2 };
    expect(good(file([shot({ from: 99, to: 99, view: 1 })]), replay).file.shots).toHaveLength(1);
    expect(errorsOf(file([shot({ from: 100, to: 100 })]), replay)).toEqual([
      'shots[0].from: tick 100 is past the end of the replay (its last tick is 99)', 'shots[0].to: tick 100 is past the end of the replay (its last tick is 99)',
    ]);
    expect(errorsOf(file([shot({ view: 2 })]), replay)).toEqual(['shots[0].view: there is no faction 2 (the replay has 2)']);
    // without it, the same file passes
    expect(good(file([shot({ from: 100, to: 100, view: 2 })])).file.shots).toHaveLength(1);
  });

  it('keeps a closing card, one takeaway a side, each held to its limit', () => {
    const replay = { length: 100, factions: 2 };
    const outro = { takeaways: [{ faction: 0, text: 'Keep the miners busy.' }, { faction: 1, text: 'Wake more often.' }] };
    expect(good(file([shot({ outro })]), replay).file.shots[0].outro).toEqual(outro);
    expect(good(file([shot({ outro: { takeaways: [] } })]), replay).file.shots[0].outro).toEqual({ takeaways: [] });
    expect(errorsOf(file([shot({ outro: { takeaways: [{ faction: 2, text: 'x' }, { faction: 0, text: '' }, { faction: 0, text: 'y'.repeat(201) }] } })]), replay)).toEqual([
      'shots[0].outro.takeaways[0].faction: there is no faction 2 (the replay has 2)',
      'shots[0].outro.takeaways[1].text: must not be empty',
      'shots[0].outro.takeaways[2].faction: faction 0 has a takeaway already',
      'shots[0].outro.takeaways[2].text: 201 characters; at most 200',
    ]);
    expect(errorsOf(file([shot({ outro: 'the end' as never })]), replay)).toEqual(['shots[0].outro: must be {takeaways: [{faction, text}]}, one for each side at most']);
  });

  it('refuses a cut longer than fifteen minutes', () => {
    const long = (n: number, title = '') => file(Array.from({ length: n }, () => shot({ from: 0, to: 0, speed: 0, holdMs: 20_000, narration: '' })), { title });
    expect(cutMs(good(long(45)).file)).toBe(SHOT_LIMITS.cutMs);
    expect(errorsOf(long(46))).toEqual(['the cut is 15 min 20 s long; at most 15 min 0 s']);
    // the title card counts
    expect(errorsOf(long(45, 'Late'))).toEqual(['the cut is 15 min 2 s long; at most 15 min 0 s']);
  });
});

describe('a shot\'s angle', () => {
  it('is kept as written, each part optional, and left off a shot that gives none', () => {
    const r = good(file([shot({ angle: { yaw: 90, tilt: 30, turn: -45 } }), shot({ angle: { tilt: 80 } }), shot({ angle: {} }), shot()]));
    expect(r.file.shots.map((s) => s.angle)).toEqual([{ yaw: 90, tilt: 30, turn: -45 }, { tilt: 80 }, {}, undefined]);
    expect(r.warnings).toEqual([]);
    const extra = good(file([{ ...shot(), angle: { yaw: 10, roll: 5 } }]));
    expect(extra.file.shots[0].angle).toEqual({ yaw: 10 });
    expect(extra.warnings).toEqual(['shots[0].angle: unknown field "roll" dropped']);
    for (const ok of [{ yaw: -180 }, { yaw: 180 }, { tilt: 20 }, { tilt: 89 }, { turn: 360 }, { turn: -360 }]) good(file([shot({ angle: ok })]));
  });

  it('is held to its limits, with a message that says what they are', () => {
    const angle = (a: unknown) => errorsOf(file([{ ...shot(), angle: a }]));
    for (const a of [null, 45, 'low', []]) expect(angle(a)).toEqual(['shots[0].angle: must be {yaw, tilt, turn}, each optional, in degrees']);
    for (const yaw of [181, -200, '90', NaN]) expect(angle({ yaw })).toEqual(['shots[0].angle.yaw: must be from -180 to 180 degrees (0 looks north, 90 looks east)']);
    for (const tilt of [19, 90, 0, '45']) expect(angle({ tilt })).toEqual(['shots[0].angle.tilt: must be from 20 (low over the ground) to 89 (straight down) degrees']);
    for (const turn of [361, -400, 'round']) expect(angle({ turn })).toEqual(['shots[0].angle.turn: must be from -360 to 360 degrees over the shot']);
    expect(angle({ yaw: 999, tilt: 5, turn: 999 })).toHaveLength(3);
  });

  it('the director says where the camera stands at each moment: a turn goes round evenly over the whole shot', () => {
    const d = new Director({ version: 1, replay: SHA, author: 'hand', title: '', shots: [
      shot({ narration: '' }),                                                                  // 2 s, no angle
      shot({ narration: '', from: 5, to: 5, speed: 0, holdMs: 4000, angle: { yaw: 150, tilt: 30, turn: 60 } }), // a 4 s still that turns
      shot({ narration: '', angle: { tilt: 80, turn: -90 } }),
    ] });
    expect(d.at(0)).toMatchObject({ yaw: SHOT_ANGLE.yaw, tilt: SHOT_ANGLE.tilt });
    expect(d.at(1999)).toMatchObject({ yaw: 0, tilt: 58 });
    expect(d.at(2000)).toMatchObject({ shot: 1, yaw: 150, tilt: 30 });
    expect(d.at(3000).yaw).toBeCloseTo(165);
    expect(d.at(4500).yaw).toBeCloseTo(-172.5); // past 180, it comes round to the other side
    expect(d.at(5999.999).yaw).toBeCloseTo(-150, 3);
    expect(d.at(6000)).toMatchObject({ shot: 2, yaw: 0, tilt: 80 });
    expect(d.at(7000).yaw).toBeCloseTo(-45);
    expect(d.at(8000)).toMatchObject({ phase: 'done', yaw: -90, tilt: 80 }); // it ends where the turn ends
    // on a title card the first shot's angle is already up, not yet turning
    const titled = new Director({ version: 1, replay: SHA, author: 'hand', title: 'T', shots: [shot({ angle: { yaw: 20, turn: 40 } })] });
    expect(titled.at(0)).toMatchObject({ phase: 'title', yaw: 20, tilt: 58 });
  });
});

describe('uprightTurn', () => {
  it('turns a wide map a quarter for an upright view, and nothing else', () => {
    expect(uprightTurn({ width: 720, height: 1280 }, { width: 64, height: 40 })).toBe(90);
    expect(uprightTurn({ width: 1280, height: 720 }, { width: 64, height: 40 })).toBe(0);
    expect(uprightTurn({ width: 720, height: 1280 }, { width: 40, height: 64 })).toBe(0); // already tall
    expect(uprightTurn({ width: 700, height: 760 }, { width: 64, height: 40 })).toBe(0); // near square
  });
});

describe('CameraSpring', () => {
  const at = (x: number, y: number, zoom = 2) => ({ x, y, zoom });
  /** Follow a point at `speed` cells a second along x for `ms`, in frames of `frame` ms; give each frame's place. */
  const chase = (speed: number, ms: number, frame: number, spring = new CameraSpring()) => {
    const out: number[] = [];
    spring.snap(at(0, 0));
    for (let t = frame; t <= ms + 1e-9; t += frame) out.push(spring.step(at((speed * t) / 1000, 0), frame).x);
    return out;
  };
  it('snaps to a place at rest, and goes straight to it when there is nothing to follow from', () => {
    const s = new CameraSpring();
    expect(s.step(at(5, 6, 3), 16)).toEqual(at(5, 6, 3)); // first frame: no place yet
    expect(s.step(at(5, 6, 3), 16)).toEqual(at(5, 6, 3)); // holding still at rest stays put
    expect(s.snap(at(1, 1))).toEqual(at(1, 1));
  });
  it('closes on a point that jumps without overshooting it, settling within about three lags', () => {
    const s = new CameraSpring();
    s.snap(at(0, 0));
    const xs: number[] = [];
    for (let t = 0; t < 1500; t += 1000 / 60) xs.push(s.step(at(10, -4), 1000 / 60).x);
    for (let i = 1; i < xs.length; i++) { expect(xs[i]).toBeGreaterThanOrEqual(xs[i - 1]!); expect(xs[i]).toBeLessThanOrEqual(10); }
    expect(xs[Math.round((3 * FOLLOW_LAG_MS) / (1000 / 60))]!).toBeGreaterThan(9.5);
    expect(s.step(at(10, -4), 16).y).toBeCloseTo(-4, 2);
  });
  it('runs the lag behind a point at a steady pace, and smooths a stop-start one', () => {
    const steady = chase(6, 3000, 1000 / 60);
    expect(Math.abs(3 * 6 - steady.at(-1)! - (6 * FOLLOW_LAG_MS) / 1000)).toBeLessThan(0.06); // less half a frame: the point is taken where the frame ends
    // A unit that moves a whole cell every 250 ms: the target jumps, the camera's frame-to-frame steps barely vary.
    const s = new CameraSpring(), frame = 1000 / 30, steps: number[] = [];
    s.snap(at(0, 0));
    let last = 0;
    for (let t = frame; t <= 4000; t += frame) { const x = s.step(at(Math.floor(t / 250), 0), frame).x; steps.push(x - last); last = x; }
    const later = steps.slice(60); // once up to speed: about 4 cells a second, 0.13 a frame
    expect(Math.max(...later) - Math.min(...later)).toBeLessThan(0.1);
  });
  it('comes out the same however the time is cut into frames, and the same every time', () => {
    const one = new CameraSpring(), two = new CameraSpring();
    one.snap(at(0, 0)); two.snap(at(0, 0));
    const a = one.step(at(8, 3), 40), b = (two.step(at(8, 3), 10), two.step(at(8, 3), 30));
    expect(a.x).toBeCloseTo(b.x, 12); expect(a.y).toBeCloseTo(b.y, 12);
    expect(chase(5, 2000, 1000 / 60)).toEqual(chase(5, 2000, 1000 / 60));
  });
  it('takes a jump in the clock, or time going back, as a seek: straight to the place', () => {
    const s = new CameraSpring();
    s.snap(at(0, 0));
    expect(s.step(at(9, 9), FOLLOW_JUMP_MS + 1)).toEqual(at(9, 9));
    expect(s.step(at(2, 2), -16)).toEqual(at(2, 2));
    expect(new CameraSpring(0).step(at(3, 3), 16)).toEqual(at(3, 3)); // no lag: no spring
    s.snap(at(0, 0));
    expect(s.step(at(4, 0, 5), 16).zoom).toBe(5); // the zoom is the shot's
  });
});

describe('resolveCamera', () => {
  const view = { width: 960, height: 480, cell: 24 }, map = { width: 40, height: 20 };
  it('puts a fixed camera on the middle of its cell', () => {
    expect(resolveCamera({ x: 14, y: 7, zoom: 2 }, view, map)).toEqual({ x: 14.5, y: 7.5, zoom: 2 });
  });
  it('keeps the view on the map, moving it in from an edge', () => {
    // at zoom 2 the narrower side of the view is 480 / 48 = 10 cells, and a quarter of it may be past the edge
    expect(resolveCamera({ x: 0, y: 19, zoom: 2 }, view, map)).toEqual({ x: 2.5, y: 17.5, zoom: 2 });
    expect(resolveCamera({ follow: 9, zoom: 2 }, view, map, { x: 39, y: 0 })).toEqual({ x: 37.5, y: 2.5, zoom: 2 });
    expect(resolveCamera({ fit: { x: 0, y: 0, width: 4, height: 2 } }, view, map)).toEqual({ x: 2, y: 1, zoom: 8 }); // a region stays as asked
    // a view wider than the map has void beside it anyway: it stays where it was asked
    expect(resolveCamera({ x: 0, y: 0, zoom: 0.5 }, view, map)).toEqual({ x: 0.5, y: 0.5, zoom: 0.5 });
    // a viewport that knows what fits says how much ground the view takes in: here 20 cells at zoom 1, 10 at zoom 2
    const r = resolveCamera({ x: 0, y: 30, zoom: 2 }, { ...view, fit: (cols: number) => 20 / cols }, map);
    expect(r.x).toBeCloseTo(2.5); expect(r.y).toBeCloseTo(17.5);
  });
  it('fits the whole map, or a rectangle of it, to the view', () => {
    expect(resolveCamera({ fit: 'map' }, view, map)).toEqual({ x: 20, y: 10, zoom: 0.96 });
    // a tall view: the width decides, less a sliver off each side so the map fills more of the height (UPRIGHT_KEEP)
    expect(resolveCamera({ fit: 'map' }, { width: 480, height: 960, cell: 24 }, map).zoom).toBeCloseTo((480 / (40 * UPRIGHT_KEEP * 24)) * 0.96);
    // but never so far that the height runs off: a map as tall as the view is fitted whole
    expect(resolveCamera({ fit: 'map' }, { width: 480, height: 960, cell: 24 }, { width: 20, height: 40 }).zoom).toBeCloseTo(0.96);
    // a viewport with its own rule for what fits (the viewer's map is seen at a tilt) is asked, and held to the limits
    const asked: number[][] = [], own = { ...view, fit: (cols: number, rows: number) => { asked.push([cols, rows]); return 0.7; } };
    expect(resolveCamera({ fit: 'map' }, own, map)).toEqual({ x: 20, y: 10, zoom: 0.7 });
    expect(resolveCamera({ fit: { x: 17, y: 8, width: 6, height: 4 } }, own, map)).toEqual({ x: 20, y: 10, zoom: 0.7 });
    expect(asked.slice(0, 2)).toEqual([[40, 20], [6, 4]]); // and then what fits at that zoom, to keep it on the map
    expect(resolveCamera({ fit: 'map' }, { ...view, fit: () => 1000 }, map).zoom).toBe(SHOT_LIMITS.zoomMax);
    expect(resolveCamera({ fit: 'map' }, { width: 0, height: 0, cell: 24, fit: () => 3 }, map).zoom).toBe(1);
    const r = resolveCamera({ fit: { x: 10, y: 4, width: 10, height: 4 } }, view, map);
    expect(r).toMatchObject({ x: 15, y: 6 });
    expect(r.zoom).toBeCloseTo(3.84);
    // never closer or further than the viewer goes
    expect(resolveCamera({ fit: { x: 0, y: 0, width: 1, height: 1 } }, view, map).zoom).toBe(8);
    expect(resolveCamera({ fit: { x: 0, y: 0, width: 4000, height: 4000 } }, view, map).zoom).toBe(0.1);
    // a view with no size yet
    expect(resolveCamera({ fit: 'map' }, { width: 0, height: 0, cell: 24 }, map).zoom).toBe(1);
    expect(resolveCamera({ fit: 'map' }, { width: 100, height: 0, cell: 24 }, map).zoom).toBe(1);
  });
  it('centres on the followed unit, or on the map when there is none', () => {
    expect(resolveCamera({ follow: 9, zoom: 3 }, view, map, { x: 12.25, y: 3 })).toEqual({ x: 12.75, y: 3.5, zoom: 3 });
    expect(resolveCamera({ follow: 9, zoom: 3 }, view, map, null)).toEqual({ x: 20, y: 10, zoom: 3 });
    expect(resolveCamera({ follow: 9, zoom: 30 }, view, map).zoom).toBe(8);
  });
});

describe('Director', () => {
  // title 2 s; then 0..99 at 50 a second (2 s) with a 1 s hold; a still on 250 for 4 s; then back to 40..59 at 10 a second (2 s)
  const cut: ShotsFile = {
    version: 1, replay: SHA, author: 'hand', title: 'The ridge',
    shots: [
      { from: 0, to: 99, speed: 50, holdMs: 1000, camera: { fit: 'map' }, narration: 'Both sides build.', notes: [1, 2] },
      { from: 250, to: 250, speed: 0, holdMs: 4000, camera: { follow: 12, zoom: 2 }, view: 1, select: 12, narration: 'Blue sees none of this.' },
      { from: 40, to: 59, speed: 10, camera: { x: 5, y: 6, zoom: 1.5 }, narration: 'Again, slowly.', notes: [3] },
    ],
  };

  it('knows when each shot starts and how long the cut is', () => {
    const d = new Director(cut);
    expect(d.starts).toEqual([2000, 5000, 9000]);
    expect(d.total).toBe(11_000);
    expect(d.file).toBe(cut);
  });

  it('starts paused on the title card, looking at the first shot\'s first frame', () => {
    const d = new Director(cut);
    expect(d.playing).toBe(false);
    expect(d.state).toEqual({
      phase: 'title', shot: 0, ms: 0, total: 11_000, shotMs: 0, shotLength: 3000, tick: 0, time: 0, after: 0, moving: false, speed: 50,
      camera: { fit: 'map' }, yaw: 0, tilt: 58, view: 'truth', select: null, title: 'The ridge', caption: '', line: null, notes: [1, 2], card: null, quote: null, callouts: [], hud: false, outro: null, playing: false, done: false,
    });
    // paused, time does not pass
    expect(d.advance(5000).ms).toBe(0);
  });

  it('says what is on screen at any moment', () => {
    const d = new Director(cut);
    expect(d.at(1999)).toMatchObject({ phase: 'title', shot: 0, tick: 0, title: 'The ridge', caption: '' });
    expect(d.at(2000)).toMatchObject({ phase: 'shot', shot: 0, tick: 0, time: 0, moving: true, title: '', caption: 'Both sides build.', shotMs: 0, shotLength: 3000 });
    expect(d.at(2010)).toMatchObject({ tick: 0, time: 0.5, moving: true });
    expect(d.at(3000)).toMatchObject({ shot: 0, tick: 50, time: 50, moving: true, speed: 50, view: 'truth', select: null, notes: [1, 2] });
    expect(d.at(3970)).toMatchObject({ tick: 98, moving: true });
    // the last tick stays through the end of the play time and the hold
    expect(d.at(3980)).toMatchObject({ tick: 99, time: 99, moving: false });
    expect(d.at(4999)).toMatchObject({ shot: 0, tick: 99, moving: false, caption: 'Both sides build.', shotMs: 2999 });
    // a still
    expect(d.at(5000)).toMatchObject({ phase: 'shot', shot: 1, tick: 250, time: 250, moving: false, speed: 0, camera: { follow: 12, zoom: 2 }, view: 1, select: 12, caption: 'Blue sees none of this.', notes: [] });
    expect(d.at(8999)).toMatchObject({ shot: 1, tick: 250, shotMs: 3999, shotLength: 4000 });
    // ticks may go backwards
    expect(d.at(9000)).toMatchObject({ shot: 2, tick: 40, moving: true, camera: { x: 5, y: 6, zoom: 1.5 }, view: 'truth', select: null, notes: [3] });
    expect(d.at(9950)).toMatchObject({ tick: 49, time: 49.5 });
    expect(d.at(10_999)).toMatchObject({ phase: 'shot', shot: 2, tick: 59, moving: false, done: false });
    // the end: the last frame stays
    expect(d.at(11_000)).toMatchObject({ phase: 'done', shot: 2, tick: 59, moving: false, done: true, ms: 11_000, caption: 'Again, slowly.', shotMs: 2000 });
    // out of range is the nearest end
    expect(d.at(99_999)).toEqual(d.at(11_000));
    expect(d.at(-5)).toEqual(d.at(0));
    // the notes are a copy
    expect(d.at(3000).notes).not.toBe(cut.shots[0].notes);
    // asking does not move the director
    expect(d.state.ms).toBe(0);
  });

  it('plays through to the end and stops there', () => {
    const d = new Director(cut);
    d.play();
    expect(d.state).toMatchObject({ playing: true, phase: 'title' });
    const seen: number[] = [];
    let frames = 0;
    for (; d.playing && frames < 10_000; frames++) {
      const s = d.advance(16);
      if (seen[seen.length - 1] !== s.shot || s.phase === 'title') seen.push(s.shot);
      expect(s.ms).toBeLessThanOrEqual(11_000);
    }
    expect(frames).toBe(Math.ceil(11_000 / 16));
    expect([...new Set(seen)]).toEqual([0, 1, 2]);
    expect(d.state).toMatchObject({ phase: 'done', done: true, playing: false, ms: 11_000, tick: 59 });
    // at the end, more time changes nothing; play starts over
    expect(d.advance(1000).ms).toBe(11_000);
    d.play();
    expect(d.state).toMatchObject({ phase: 'title', ms: 0, playing: true, done: false });
  });

  it('keeps the closing card up from its shot to the end', () => {
    const outro = { takeaways: [{ faction: 0, text: 'Keep the miners busy.' }] };
    const d = new Director({ ...cut, shots: [...cut.shots.slice(0, -1), { ...cut.shots[cut.shots.length - 1], outro }] });
    expect(d.state.outro).toBeNull(); // on the title card
    d.seek(cut.shots.length - 2);
    expect(d.state.outro).toBeNull();
    d.seek(cut.shots.length - 1);
    expect(d.state.outro).toEqual(outro);
    d.seekMs(d.total);
    expect([d.state.done, d.state.outro]).toEqual([true, outro]);
  });

  it('pauses, toggles and restarts', () => {
    const d = new Director(cut);
    d.play();
    d.advance(2500);
    expect(d.state).toMatchObject({ shot: 0, tick: 25, playing: true });
    d.pause();
    expect(d.advance(1000)).toMatchObject({ tick: 25, playing: false, ms: 2500 });
    d.toggle();
    expect(d.playing).toBe(true);
    expect(d.advance(-50).ms).toBe(2500);
    expect(d.advance(500)).toMatchObject({ tick: 50, ms: 3000 });
    d.toggle();
    expect(d.playing).toBe(false);
    // play goes on from where it stood
    d.play();
    expect(d.state.ms).toBe(3000);
    d.pause();
    d.restart();
    expect(d.state).toMatchObject({ phase: 'title', ms: 0, playing: true });
  });

  it('seeks to a shot, playing or paused', () => {
    const d = new Director(cut);
    d.seek(1);
    expect(d.state).toMatchObject({ phase: 'shot', shot: 1, ms: 5000, shotMs: 0, tick: 250, playing: false });
    d.play();
    d.advance(100);
    d.seek(2);
    expect(d.state).toMatchObject({ shot: 2, ms: 9000, tick: 40, playing: true });
    d.seek(0);
    expect(d.state).toMatchObject({ phase: 'shot', shot: 0, ms: 2000, caption: 'Both sides build.' });
    // out of range, or not a number: the nearest shot
    d.seek(99); expect(d.state.shot).toBe(2);
    d.seek(-3); expect(d.state.shot).toBe(0);
    d.seek(NaN); expect(d.state.shot).toBe(0);
    d.seek(1.4); expect(d.state.shot).toBe(1);
    d.seekMs(4999.5); expect(d.state).toMatchObject({ shot: 0, tick: 99 });
    d.seekMs(1e9); expect(d.state).toMatchObject({ done: true, ms: 11_000 });
    d.seekMs(-1); expect(d.state.ms).toBe(0);
    d.seekMs(NaN); expect(d.state.ms).toBe(0);
    // seeking back from the end, the cut can be played on
    d.seekMs(1e9); d.seek(2); d.play();
    expect(d.state).toMatchObject({ shot: 2, ms: 9000, playing: true });
  });

  it('a cut without a title has no card', () => {
    const d = new Director({ ...cut, title: '' });
    expect(d.starts[0]).toBe(0);
    expect(d.state).toMatchObject({ phase: 'shot', shot: 0, title: '', caption: 'Both sides build.', moving: true });
    expect(d.total).toBe(9000);
  });
});

describe('shotAtTick', () => {
  const cut = file([shot({ from: 100, to: 199 }), shot({ from: 0, to: 49 }), shot({ from: 400, to: 499 }), shot({ from: 300, to: 350 })]) as ShotsFile;
  it('is the first shot that shows the tick', () => {
    expect(shotAtTick(cut, 150)).toBe(0);
    expect(shotAtTick(cut, 0)).toBe(1);
    expect(shotAtTick(cut, 499)).toBe(2);
  });
  it('else the one that starts soonest after it, else the last', () => {
    expect(shotAtTick(cut, 60)).toBe(0);
    expect(shotAtTick(cut, 250)).toBe(3);
    expect(shotAtTick(cut, 360)).toBe(2);
    expect(shotAtTick(cut, 900)).toBe(3);
    expect(shotAtTick({ ...cut, shots: [] }, 5)).toBe(0);
  });
});

describe('replayDigest', () => {
  const text = '{"k":"header"}\n{"k":"tick","t":0}\n', sha = createHash('sha256').update(text).digest('hex');
  it('is the SHA-256 of the uncompressed bytes, packed or not', async () => {
    expect(await replayDigest(strToU8(text))).toBe(sha);
    expect(await replayDigest(gzipSync(strToU8(text)))).toBe(sha);
    expect(await replayDigest(new Uint8Array())).toBe(createHash('sha256').update('').digest('hex'));
  });
  it('says so where there is no WebCrypto', async () => {
    vi.stubGlobal('crypto', undefined);
    try { await expect(replayDigest(strToU8(text))).rejects.toThrow(/SHA-256 is not available/); } finally { vi.unstubAllGlobals(); }
  });
});

describe('spoken lines', () => {
  const cast = [{ name: 'Jax', colour: '#FFD23F', voice: 'v-1' }, { name: 'Ada', role: 'analyst' }];
  const said = (over: Partial<Shot> = {}): Shot => shot({ narration: '', lines: [{ speaker: 0, text: '[excited] And they are off!', ms: 2000 }, { speaker: 1, text: 'Too early.', notes: [3] }], ...over });

  it('keeps the cast and the lines, and drops what is not in the format', () => {
    const r = good(file([{ ...said(), lines: [{ speaker: 0, text: 'Go!', ms: 800, audio: 's01-l01.mp3', mood: 'x' }] }], { cast: [...cast, { name: 'Bo', hat: 1 }] }));
    expect(r.file.cast).toEqual([{ name: 'Jax', colour: '#ffd23f', voice: 'v-1' }, { name: 'Ada', role: 'analyst' }, { name: 'Bo' }]);
    expect(r.file.shots[0].lines).toEqual([{ speaker: 0, text: 'Go!', ms: 800, audio: 's01-l01.mp3' }]);
    expect(r.warnings).toEqual(['cast[2]: unknown field "hat" dropped', 'shots[0].lines[0]: unknown field "mood" dropped']);
    expect(good(file([shot()])).file).not.toHaveProperty('cast');
  });

  it('refuses lines with no one to say them, and a bad cast', () => {
    expect(errorsOf(file([said()]))).toContain('shots[0].lines[0].speaker: the file has no cast, so no one can speak');
    expect(errorsOf(file([said({ lines: [{ speaker: 2, text: 'Hi' }] })], { cast }))).toEqual(['shots[0].lines[0].speaker: there is no commentator 2 (the cast has 2)']);
    expect(errorsOf(file([said({ lines: [{ speaker: 0, text: ' [sighs] ' }] })], { cast }))).toEqual(['shots[0].lines[0].text: has nothing to say']);
    expect(errorsOf(file([said({ lines: [{ speaker: 0, text: 'x'.repeat(301) }] })], { cast }))).toEqual(['shots[0].lines[0].text: 301 characters; at most 300']);
    expect(errorsOf(file([said({ lines: [{ speaker: 0, text: 'Hi', audio: '../x.mp3' }] })], { cast }))).toEqual(['shots[0].lines[0].audio: must be a plain file name ending .mp3, .wav, .ogg or .opus']);
    expect(errorsOf(file([said({ lines: [{ speaker: 0, text: 'Hi', ms: 0 }] })], { cast }))).toEqual([`shots[0].lines[0].ms: must be more than 0 and at most ${SHOT_LIMITS.lineMs}`]);
    expect(errorsOf(file([said({ lines: 'hi' as never })], { cast }))).toEqual([`shots[0].lines: must be a list of at most ${SHOT_LIMITS.lines} lines`]);
    expect(errorsOf(file([shot()], { cast: [] }))).toEqual([`cast: must be a list of 1 to ${SHOT_LIMITS.cast} commentators`]);
    expect(errorsOf(file([shot()], { cast: [{ name: ' ', colour: 'red', voice: 'a b' }] }))).toEqual(['cast[0].name: must not be empty', 'cast[0].colour: must be a colour as "#rrggbb"', 'cast[0].voice: must be a voice id (letters, digits, "-" and "_")']);
  });

  it('times a shot by its lines when they take longer than its ticks', () => {
    const s = said();
    expect(spoken('[excited]  And  they [laughs] are off! ')).toBe('And they are off!');
    // Voiced: its audio's length. Not yet: 65 ms a character of what is said, at least 900 ms.
    expect(lineMs(s.lines![0])).toBe(2000);
    expect(lineMs(s.lines![1])).toBe(Math.max(LINE_TIMING.minMs, 'Too early.'.length * LINE_TIMING.msPerChar));
    expect(lineStarts(s)).toEqual([300, 300 + 2000 + 250]);
    expect(talkMs(s)).toBe(300 + 2000 + 250 + 900 + 400);
    expect(shotMs(s)).toBe(talkMs(s)); // 100 ticks at 50 a second is 2 s: the lines are longer
    expect(shotMs({ ...s, speed: 10 })).toBe(10_000);
    expect(talkMs(shot())).toBe(0);
  });

  it('shows the line being said, with its speaker, and nothing before the first', () => {
    const d = new Director(good(file([said()], { title: '', cast })).file);
    expect(d.at(100)).toMatchObject({ caption: '', line: null });
    expect(d.at(300)).toMatchObject({ caption: 'And they are off!', line: { index: 0, speaker: 0, name: 'Jax', colour: '#ffd23f' } });
    // Between two lines the first stays up, so the caption does not blink.
    expect(d.at(2400)).toMatchObject({ caption: 'And they are off!' });
    expect(d.at(2550)).toMatchObject({ caption: 'Too early.', line: { index: 1, speaker: 1, name: 'Ada', colour: null } });
  });
  it('shows only the script in a scripted cut: no narration on a silent shot, no note cards', () => {
    const d = new Director(good(file([said({ notes: [1] }), shot({ narration: 'Words on screen.', notes: [1] })], { title: '', cast })).file);
    expect(d.scripted).toBe(true);
    expect(d.at(d.starts[1] + 10)).toMatchObject({ caption: '', line: null, notes: [] });
    expect(d.at(400).notes).toEqual([]);
    const plain = new Director(good(file([shot({ narration: 'Words on screen.', notes: [1] })], { title: '' })).file);
    expect(plain.at(plain.starts[0] + 10)).toMatchObject({ caption: 'Words on screen.', notes: [1] });
  });
});

describe('graphics on a shot', () => {
  const g = (over: Partial<Shot>) => shot({ card: { faction: 1 }, quote: { faction: 0, text: 'I will win.', source: 'wake-up at tick 5' }, callouts: [{ unit: 7, text: 'him' }, { cell: { x: 1, y: 2 }, text: 'here' }], hud: false, ...over });
  it('keeps a card, a quote, callouts and a hidden scoreboard', () => {
    const r = good(file([g({}), shot({ hud: true })]), { length: 100, factions: 2 });
    expect(r.file.shots[0]).toMatchObject({ card: { faction: 1 }, quote: { faction: 0, text: 'I will win.', source: 'wake-up at tick 5' }, callouts: [{ unit: 7, text: 'him' }, { cell: { x: 1, y: 2 }, text: 'here' }], hud: false });
    expect(r.file.shots[1]).not.toHaveProperty('hud'); // shown is the default
  });
  it('refuses what it cannot show', () => {
    expect(errorsOf(file([g({ card: { faction: 2 } })]), { length: 100, factions: 2 })).toEqual(['shots[0].card.faction: there is no faction 2 (the replay has 2)']);
    expect(errorsOf(file([g({ quote: { faction: 0, text: ' ', source: 'x'.repeat(61) } })]))).toEqual([`shots[0].quote.source: 61 characters; at most ${SHOT_LIMITS.source}`, 'shots[0].quote.text: must not be empty']);
    expect(errorsOf(file([g({ callouts: [{ unit: 1, cell: { x: 1, y: 1 }, text: 'both' }] })]))).toEqual(['shots[0].callouts[0]: give a unit or a cell, not both']);
    expect(errorsOf(file([g({ callouts: [{ cell: { x: -1, y: 1 }, text: 'x' }] })]))).toEqual(['shots[0].callouts[0].cell: must be {x, y}, a map cell']);
    expect(errorsOf(file([g({ callouts: Array.from({ length: 5 }, () => ({ unit: 1, text: 'x' })) })]))).toEqual([`shots[0].callouts: must be a list of at most ${SHOT_LIMITS.callouts}`]);
    expect(errorsOf(file([g({ hud: 'no' as never })]))).toEqual(['shots[0].hud: must be true or false']);
  });
  it('puts them up for their shot only, never on the title card', () => {
    const d = new Director(good(file([g({}), shot()], { title: 'T' })).file);
    expect(d.at(0)).toMatchObject({ phase: 'title', card: null, quote: null, callouts: [], hud: false });
    const on = d.at(d.starts[0] + 10);
    expect(on).toMatchObject({ card: { faction: 1 }, quote: { text: 'I will win.' }, hud: false });
    expect(on.callouts).toHaveLength(2);
    expect(d.at(d.starts[1] + 10)).toMatchObject({ card: null, quote: null, callouts: [], hud: true });
  });
});

describe('slowing a shot to fill its time', () => {
  const cast = [{ name: 'Jax' }];
  const talk = (ms: number, over: Partial<Shot> = {}): Shot => shot({ from: 0, to: 99, speed: 50, narration: 'x'.repeat(390), lines: [{ speaker: 0, text: 'Go!', ms }], ...over });
  // Talk is 300 + ms + 400; the ticks take 2 s at 50 a second.
  it('plays at its own speed when the ticks fill the shot', () => {
    expect(playSpeed(talk(1000))).toBe(50);
    expect(playSpeed(shot({ narration: '' }))).toBe(50);
    expect(playSpeed(shot({ speed: 0, holdMs: 3000 }))).toBe(0);
  });
  it('a shot with lines is timed by them, not by its narration, which it does not show', () => {
    expect(shotMs(talk(1000))).toBe(2000);
    expect(shotMs(shot({ narration: 'x'.repeat(100) }))).toBe(100 * MS_PER_CHARACTER);
  });
  it('slows a little to fill lines that run long, and no further than SLOW_MAX', () => {
    expect(playSpeed(talk(1800))).toBeCloseTo(40, 9); // 2.5 s of talk over 2 s of ticks
    expect(playSpeed(talk(5000))).toBeCloseTo(50 / SLOW_MAX, 9); // 5.7 s: as slow as it goes, then the last frame waits
    // A hold is kept: only the time beyond the ticks and the hold is filled.
    expect(playSpeed(talk(2300, { holdMs: 500 }))).toBeCloseTo(40, 9);
    // Narration on a shot without lines slows it too.
    expect(playSpeed(shot({ narration: 'x'.repeat(50) }))).toBeCloseTo(40, 9);
    expect(shotMs(talk(1800))).toBe(2500); // and the shot is no longer for it
  });
  it('the director plays the slowed shot to its last tick at the end of its time, or holds the rest', () => {
    const d = new Director(good(file([talk(1800)], { title: '', cast })).file);
    expect(d.at(0)).toMatchObject({ tick: 0, speed: 40, moving: true });
    expect(d.at(1250)).toMatchObject({ tick: 50, moving: true });
    expect(d.at(2499).tick).toBe(99);
    const long = new Director(good(file([talk(5000)], { title: '', cast })).file), slowest = 50 / SLOW_MAX;
    expect(long.at(0).speed).toBeCloseTo(slowest, 9);
    expect(long.at(2999)).toMatchObject({ tick: 99, moving: false }); // 3 s of ticks at two thirds speed
    expect(long.at(5000)).toMatchObject({ tick: 99, moving: false, shot: 0 });
  });
});

describe('the finale: time to watch the base fall', () => {
  const base = { tick: 300, x: 20, y: 10 };
  const near = { x: 20, y: 10, zoom: 2.5 };
  const tick = (units: number[][], ev: { type: string; id?: number; x?: number; y?: number }[] = []) => ({ units, ev });
  /** How long a cut stands on the last tick, close on the base, from when it gets there to the closing card. */
  const onBase = (shots: Shot[]) => {
    const f: ShotsFile = { version: 1, replay: SHA, author: 'hand', title: '', shots };
    const d = new Director(f, { end: base.tick }), out = shots.findIndex((s) => s.outro), stop = out < 0 ? d.total : d.starts[out];
    let ms = 0;
    for (let t = 0; t < stop; t += 10) { const s = d.at(t); if (s.tick === base.tick && s.after > 0 && !('fit' in s.camera && s.camera.fit === 'map')) ms += 10; }
    return ms;
  };

  it('finds the base that fell on the last tick, and nothing when a bot or nothing died then', () => {
    const ticks = [tick([[1, 1, 0, 20, 10], [2, 0, 1, 5, 5]]), tick([[2, 0, 1, 5, 5]], [{ type: 'died', id: 1, x: 20, y: 10 }])];
    expect(finaleOf(ticks)).toEqual({ tick: 1, x: 20, y: 10 });
    // As the game has it: the base falls with its faction, and the event says no more than which unit.
    expect(finaleOf([ticks[0], tick([[2, 0, 1, 5, 5]], [{ type: 'eliminated', id: 1 }])])).toEqual({ tick: 1, x: 20, y: 10 });
    expect(finaleOf([ticks[0], tick([[1, 1, 0, 20, 10]], [{ type: 'died', id: 2, x: 5, y: 5 }])])).toBeNull();
    expect(finaleOf([ticks[0], tick(ticks[0].units)])).toBeNull();
    expect(finaleOf([ticks[0]])).toBeNull();
  });

  it('puts a still on the base after a shot that plays into the fall and cuts straight to the closing card', () => {
    const shots = [shot({ from: 200, to: 300, speed: 20, camera: near, angle: { yaw: 10, tilt: 35, turn: 20 }, narration: '' }), shot({ from: 300, to: 300, speed: 0, holdMs: 4000, camera: { fit: 'map' }, narration: '', outro: { takeaways: [] } })];
    expect(onBase(shots)).toBeLessThan(100);
    const out = withFinale(shots, base);
    expect(out).toHaveLength(3);
    // It runs on from the shot before, in its camera and where its turn left it.
    expect(out[1]).toEqual({ from: 300, to: 300, speed: 0, holdMs: expect.any(Number), camera: near, angle: { yaw: 30, tilt: 35 }, narration: '' });
    expect(onBase(out)).toBeGreaterThanOrEqual(FINALE_MS - 20);
    expect(out[2]).toBe(shots[1]);
  });

  it('counts the time a shot already spends on the last tick, and leaves a cut that gives enough alone', () => {
    const long = [shot({ from: 250, to: 300, speed: 25, holdMs: 5000, camera: near, narration: '' })];
    expect(withFinale(long, base)).toEqual(long);
    const short = [shot({ from: 250, to: 300, speed: 25, holdMs: 1000, camera: near, narration: '' })];
    const out = withFinale(short, base);
    expect(out).toHaveLength(2);
    expect(out[1].holdMs).toBeCloseTo(FINALE_MS - (shotMs(short[0]) - 2000), -1);
  });

  it('goes close on the base when the cut was looking elsewhere, or never reached the end', () => {
    for (const shots of [
      [shot({ from: 250, to: 300, speed: 25, camera: { fit: 'map' }, narration: '' })],
      [shot({ from: 250, to: 300, speed: 25, camera: { x: 2, y: 30, zoom: 3 }, narration: '' })],
      [shot({ from: 0, to: 120, speed: 40, narration: '' })],
    ]) {
      const out = withFinale(shots, base);
      expect(out.at(-1)).toEqual({ from: 300, to: 300, speed: 0, holdMs: FINALE_MS, camera: { x: 20, y: 10, zoom: FINALE_CAMERA.zoom }, angle: { tilt: FINALE_CAMERA.tilt }, narration: '' });
    }
  });

  it('is given by validateShots when told the finale, and the cut grows by it', () => {
    const input = file([shot({ from: 250, to: 300, speed: 25, camera: near, narration: '' })]);
    const plain = good(input, { length: 301, factions: 2 }).file, given = (validateShots(input, { length: 301, factions: 2, finale: base }) as { file: ShotsFile }).file;
    expect(given.shots).toHaveLength(2);
    expect(cutMs(given)).toBeGreaterThan(cutMs(plain));
  });

  it('keeps the time on the last tick through the shots that stand on it, and none elsewhere', () => {
    const shots = [shot({ from: 0, to: 100, speed: 50, narration: '' }), shot({ from: 250, to: 300, speed: 25, camera: near, narration: '' }), shot({ from: 300, to: 300, speed: 0, holdMs: 3000, camera: { fit: 'map' }, narration: '' })];
    const d = new Director({ version: 1, replay: SHA, author: 'hand', title: '', shots }, { end: 300 });
    const reach = d.starts[1] + 2000; // 50 ticks at 25 a second
    expect(d.at(d.starts[0] + 500).after).toBe(0);
    expect(d.at(reach - 100).after).toBe(0);
    expect(d.at(reach + 400).after).toBeCloseTo(400);
    expect(d.at(d.starts[2] + 1000).after).toBeCloseTo(d.starts[2] + 1000 - reach);
    expect(d.at(d.total).after).toBeCloseTo(d.total - reach);
    // Without being told the end, there is no aftermath.
    expect(new Director(d.file).at(d.total).after).toBe(0);
  });
});
