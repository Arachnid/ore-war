// The game's sound (viewer/src/sound.ts), the parts with no page in them: what is due when, how loud, and where.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { parseReplay } from '../src/replay/reader';
import { ReplayModel } from '../viewer/src/model';
import { BUSY_SPEED, CLIPS, CLIP_NAMES, GUNS, MOST_AT_ONCE, ambienceOf, choose, clipOf, cuesBetween, gunOf, placeCue, rateOf, type Cue } from '../viewer/src/sound';

let model: ReplayModel;
beforeAll(async () => {
  const out = mkdtempSync(join(tmpdir(), 'arena-sound-'));
  expect(await main(['run', join(__dirname, '../examples/duel.json'), '--out', out, '--ticks', '700'], () => {})).toBe(0);
  model = new ReplayModel(parseReplay(new Uint8Array(readFileSync(join(out, 'match-1.replay.gz')))));
}, 120_000);

const cue = (over: Partial<Cue>): Cue => ({ at: 0, kind: 'shot', x: 10, y: 10, faction: 0, seed: 1, ...over });

describe('what is heard', () => {
  it('has a clip for every sound, every faction\'s gun and every place, built into the viewer', () => {
    for (const k of Object.values(CLIPS)) expect(CLIP_NAMES).toContain(k.clip);
    for (const g of GUNS) expect(CLIP_NAMES).toContain(g);
    for (const b of ['meadow', 'frost', 'mesa', undefined, 'swamp']) expect(CLIP_NAMES).toContain(ambienceOf(b));
    expect(ambienceOf('swamp')).toBe('amb_meadow');
  });

  it('gives each faction its own guns, and a fifth the first one\'s', () => {
    expect(new Set([0, 1, 2, 3].map(gunOf)).size).toBe(4);
    expect(gunOf(4)).toBe(gunOf(0));
    expect(gunOf(-1)).toBe(gunOf(3));
    expect(clipOf(cue({ faction: 2 }))).toBe(GUNS[2]);
    expect(clipOf(cue({ kind: 'blast' }))).toBe('explode_bot');
  });

  it('varies the pitch of repeated sounds a little, the same way each time', () => {
    const r = rateOf(cue({ seed: 9 }));
    expect(r).toBeGreaterThanOrEqual(0.92);
    expect(r).toBeLessThanOrEqual(1.08);
    expect(rateOf(cue({ seed: 9 }))).toBe(r);
    expect(rateOf(cue({ kind: 'felled', seed: 9 }))).toBe(1);
  });

  it('is due as playback passes it: each shot once, its hit as the bolt lands, each death a blast', () => {
    const shots: number[] = [], deaths: number[] = [];
    for (let f = 0; f < model.length; f++) {
      if (model.frame(f).shots.length) shots.push(f);
      if (model.eventsAt(f).some((e) => e.type === 'died' && e.x !== undefined)) deaths.push(f);
    }
    expect(shots.length).toBeGreaterThan(0);
    expect(deaths.length).toBeGreaterThan(0);
    const f = shots[0], at = cuesBetween(model, f - 0.5, f + 0.5);
    expect(at.filter((c) => c.kind === 'shot').length).toBe(model.frame(f).shots.length + (model.frame(f).chops?.length ?? 0));   // a shot at a tree sounds too
    expect(at.every((c) => c.at > f - 0.5 && c.at <= f + 0.5)).toBe(true);
    expect(cuesBetween(model, f + 0.5, f + 1).some((c) => c.kind === 'hit' || c.kind === 'basehit')).toBe(true);
    // played in small steps or one big one, the same sounds come out
    const whole = cuesBetween(model, 0, model.length), steps: Cue[] = [];
    for (let t = 0; t < model.length; t += 0.37) steps.push(...cuesBetween(model, t, Math.min(model.length, t + 0.37)));
    expect(steps.length).toBe(whole.length);
    expect(whole.filter((c) => c.kind === 'blast' || c.kind === 'fall').length).toBe(deaths.reduce((n, d) => n + model.eventsAt(d).filter((e) => e.type === 'died' && e.x !== undefined).length, 0));
    expect(whole.some((c) => c.kind === 'built')).toBe(true);
    expect(whole.some((c) => c.kind === 'ore' || c.kind === 'crystal')).toBe(true);
    expect(cuesBetween(model, 5, 5)).toEqual([]);
    expect(cuesBetween(model, 0, model.length, () => false)).toEqual([]); // a view that hears nothing
  });

  it('is loudest in the middle of the screen, quieter off it and zoomed out, and on the side it happens', () => {
    const ear = { x: 20, y: 20, across: 14 };
    const middle = placeCue({ x: 19.5, y: 19.5 }, ear), right = placeCue({ x: 25.5, y: 19.5 }, ear), far = placeCue({ x: 60, y: 19.5 }, ear);
    expect(middle).toEqual({ gain: 1, pan: 0 });
    expect(right.gain).toBeLessThan(1);
    expect(right.pan).toBeGreaterThan(0.5);
    expect(placeCue({ x: 13.5, y: 19.5 }, ear).pan).toBeLessThan(-0.5);
    expect(far.gain).toBe(0);
    expect(far.pan).toBe(1);
    expect(placeCue({ x: 19.5, y: 19.5 }, { ...ear, across: 56 }).gain).toBeLessThan(0.6);
  });

  it('plays at most a handful at once, loudest first, and only blasts when played very fast', () => {
    const ear = { x: 10, y: 10, across: 14 };
    const many = Array.from({ length: 30 }, (_v, i) => cue({ seed: i, x: 10 + (i % 5) }));
    const picked = choose([...many, cue({ kind: 'blast', x: 9.5 })], ear, 1);
    expect(picked).toHaveLength(MOST_AT_ONCE);
    expect(picked[0].cue.kind).toBe('blast');
    for (let i = 1; i < picked.length; i++) expect(picked[i].gain).toBeLessThanOrEqual(picked[i - 1].gain);
    expect(choose([...many, cue({ kind: 'blast' })], ear, BUSY_SPEED * 2).map((p) => p.cue.kind)).toEqual(['blast']);
    expect(choose([cue({ x: 500 })], ear, 1)).toEqual([]);
  });
});

describe('a base falling', () => {
  let won: ReplayModel;
  beforeAll(async () => {
    const out = mkdtempSync(join(tmpdir(), 'arena-sound-won-'));
    expect(await main(['run', join(__dirname, '../examples/duel.json'), '--out', out, '--ticks', '1500'], () => {})).toBe(0);
    won = new ReplayModel(parseReplay(new Uint8Array(readFileSync(join(out, 'match-1.replay.gz')))));
  }, 120_000);

  it('is heard where the base stood, on the tick it fell (its faction eliminated)', () => {
    const end = won.length - 1, fell = won.eventsAt(end).find((e) => e.type === 'eliminated');
    expect(fell).toBeDefined();
    const base = won.unit(end - 1, fell!.id!)!;
    const falls = cuesBetween(won, end - 1, end).filter((c) => c.kind === 'fall');
    expect(falls).toEqual([{ at: end, kind: 'fall', x: base.x, y: base.y, faction: base.faction, seed: base.id }]);
    expect(clipOf(falls[0])).toBe('explode_base');
    // However fast it is played, the fall is heard.
    expect(choose(falls, { x: base.x, y: base.y, across: 30 }, 400).map((c) => c.cue.kind)).toEqual(['fall']);
  });
});
