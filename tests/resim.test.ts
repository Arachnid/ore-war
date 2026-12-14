import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { PARTS, RULES } from '../src/config';
import { b64decode, type Replay } from '../src/replay/format';
import { parseReplay } from '../src/replay/reader';
import { Resim } from '../src/replay/resim';
import { stateHash } from '../src/sim/hash';
import type { Match } from '../src/sim/sim';
import { addDesign, open, tell, world } from './helpers';

describe('match snapshots', () => {
  // Busy programs: random walks, scans, radio, touch, shooting, flashing, start-up code that calls the host,
  // module-level state and heap use, so that a restore has everything to get right.
  const WANDER = `let r: i32 = random(); listen(3); let count: i32 = 0; const buf = new StaticArray<u8>(64);
    export function tick(): void {
      count++; buf[count & 63] = <u8>(count + r);
      if (touchCount() > 0) r += touchByte(0, 0) + touchFrom(0);
      const n = scan();
      for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) != faction()) { fire(seenId(i)); touchSendBytes(seenId(i), buf); }
      if (radioCount() > 0) logi(9, radioWord(0));
      if ((random() & 7) == 0) transmit(3, count, 6);
      move(random() & 3);
      const a = new Array<i32>(count & 15); a.push(count); logi(1, a.length);
    }`;
  const VIRUS = `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) != faction()) { logi(2, flash(seenId(i))); return; } }`;
  // Reads what its last scan saw without scanning again, every other tick.
  const STALE = `let k: i32 = 0; export function tick(): void { k++; if ((k & 1) == 0) scan(); else logi(3, seenId(0) + seenX(0)); }`;

  async function scene(): Promise<Match> {
    const m = world(open(16, 12), { seed: 5 });
    const wander = await addDesign(m, 0, WANDER, { weapon: 1 }), stale = await addDesign(m, 0, STALE);
    const virus = await addDesign(m, 1, VIRUS), idle = await addDesign(m, 1, STALE, { armour: 2 });
    for (let i = 0; i < 4; i++) tell(m, m.spawn(0, wander, 4 + i, 5), [i]);
    m.spawn(0, stale, 2, 3);
    m.spawn(1, virus, 8, 6); m.spawn(1, idle, 9, 6); m.spawn(1, idle, 7, 7);
    return m;
  }
  const record = (m: Match, n: number, at?: (m: Match) => void) => {
    const out: string[] = [];
    for (let i = 0; i < n; i++) { at?.(m); out.push(JSON.stringify(m.tick()) + stateHash(m)); }
    return out;
  };

  it('restoring a snapshot gives the same ticks again, in any order', async () => {
    const m = await scene();
    const reflash = (x: Match) => {
      if (x.state.tick !== 50) return;
      // a command between ticks, as the harness gives them
      const bot = x.state.units.find((u) => u.kind === 'bot' && u.faction === 1);
      if (bot) x.apply([{ t: 'build', faction: 1, designId: 2, message: [1, 2] }]);
    };
    const snaps = new Map<number, ReturnType<Match['snapshot']>>();
    const truth: string[] = [];
    for (let t = 0; t < 160; t++) {
      if (t % 40 === 0) snaps.set(t, m.snapshot());
      truth.push(...record(m, 1, reflash));
    }
    expect(m.state.wrecks.length + m.state.units.filter((u) => u.faction === 1).length).toBeGreaterThan(0);
    for (const t of [120, 0, 80, 40, 120]) {
      m.restore(snaps.get(t)!);
      expect(m.state.tick).toBe(t);
      expect(record(m, 160 - t, reflash)).toEqual(truth.slice(t));
    }
    expect(snaps.get(40)!.bytes).toBeGreaterThan(0);
  });

  it('refuses a snapshot from a match with other designs', async () => {
    const m = await scene();
    const s = m.snapshot();
    await addDesign(m, 0, `export function tick(): void { logi(7, 7); }`);
    expect(() => m.restore(s)).toThrow(/designs/);
  });
});

let replay: Replay;
beforeAll(async () => {
  const out = mkdtempSync(join(tmpdir(), 'arena-resim-'));
  expect(await main(['run', join(__dirname, '../examples/scripted.json'), '--out', out, '--ticks', '1200'], () => {})).toBe(0);
  replay = parseReplay(readFileSync(join(out, 'match-1.replay.gz')));
}, 120_000);

describe('re-simulation', () => {
  it('reproduces every hash the replay recorded', () => {
    const r = new Resim(replay);
    expect(r.length).toBe(1200);
    const s = r.verifyAll();
    expect(s.hashes).toBe(replay.hashes.length);
    expect(s.checked).toBe(replay.hashes.length);
    expect(s.mismatches).toEqual([]);
    expect(s.snapshots).toBe(13); // ticks 0, 100, ..., 1200
    expect(s.snapshotProblem).toBeNull();
    // the units each frame shows are where the recording put them
    for (const f of [0, 333, 1199]) expect(r.seekFrame(f).state.units.map((u) => u.id)).toEqual(replay.ticks[f].units.map((row) => row[0]));
  });

  it('seeking forwards, backwards and at random gives the same state', () => {
    const ref = new Resim(replay, { snapshotEvery: 0 });
    const ticks = [0, 1, 99, 100, 101, 257, 640, 641, 1000, 1200];
    const want = new Map<number, string>();
    for (const t of ticks) want.set(t, stateHash(ref.seekTick(t)));
    const r = new Resim(replay, { snapshotEvery: 100 });
    const order = [1200, 0, 641, 640, 257, 1000, 1, 101, 100, 99, 1200, 257, 0];
    for (const t of order) expect([t, stateHash(r.seekTick(t))]).toEqual([t, want.get(t)]);
    // without snapshots, backwards means from the start
    for (const t of [640, 99, 1000]) expect(stateHash(ref.seekTick(t))).toBe(want.get(t));
    expect(r.seekTick(99999).state.tick).toBe(1200);
    expect(r.seekTick(-5).state.tick).toBe(0);
    expect(r.seekFrame(0).state.tick).toBe(1);
  });

  it('gives the memory and variables the replay recorded, for units and for wrecks', () => {
    const r = new Resim(replay);
    let units = 0, wrecks = 0;
    // A bot that dies in the tick that starts at a keyframe has two lines with the same t: the keyframe's, written
    // first (its memory alive, before the tick), and the wreck's (after it).
    const last = new Map(replay.mems.map((l, i) => [`${l.t}:${l.id}`, i]));
    for (const [i, line] of replay.mems.entries()) {
      const died = last.get(`${line.t}:${line.id}`) === i && replay.ticks[line.t]?.ev.some((e) => e.type === 'died' && e.id === line.id);
      if (died) {
        const ins = r.inspect(line.t, line.id)!;
        expect(ins.state).toBe('wreck');
        expect(Buffer.from(ins.memory!).equals(Buffer.from(b64decode(line.data)))).toBe(true);
        expect(ins.globals.map((g) => [g.name, g.value])).toEqual(line.globals);
        wrecks++;
      } else {
        const m = r.seekTick(line.t);
        expect(Buffer.from(m.memoryOf(line.id)!).equals(Buffer.from(b64decode(line.data)))).toBe(true);
        expect(m.globalsOf(line.id)).toEqual(line.globals);
        units++;
      }
    }
    expect(units).toBeGreaterThan(10);
    expect(wrecks).toBeGreaterThan(5);
  });

  it('inspects a unit: program, firmware, variables, memory and what changed since the frame before', () => {
    const r = new Resim(replay);
    const bot = replay.ticks[700].units.find((row) => row[1] === 0 && replay.ticks[699].units.some((p) => p[0] === row[0]))!;
    const ins = r.inspect(700, bot[0])!;
    expect(ins).toMatchObject({ frame: 700, tick: 701, id: bot[0], state: 'unit', kind: 'bot', faction: bot[2], stopped: null });
    expect(ins.program!.name).toBe(replay.designs[bot[12]].name);
    expect(ins.program!.source).toBe(replay.designs[bot[12]].source);
    expect(ins.built!.id).toBe(bot[13]);
    expect(ins.firmware!.id).toBe(bot[14]);
    expect(ins.memory!.length).toBe(RULES.programBytes);
    expect(ins.globals.length).toBeGreaterThan(0);
    // the changes are exactly the bytes that differ from the frame before
    const before = r.seekFrame(699).memoryOf(bot[0])!;
    let n = 0;
    for (let i = 0; i < before.length; i++) if (before[i] !== ins.memory![i]) { n++; expect(ins.changed![i]).toBe(1); }
    expect(ins.changedCount).toBe(n);
    const prevGlobals = new Map(r.seekFrame(699).globalsOf(bot[0]));
    for (const g of ins.globals) expect(g.changed).toBe(prevGlobals.get(g.name) !== g.value);
    // the same again, from either side, and the frame after
    expect(r.inspect(700, bot[0])).toEqual(ins);
    r.seekTick(0);
    expect(r.inspect(700, bot[0])).toEqual(ins);
    expect(r.inspect(701, bot[0])!.frame).toBe(701);
    expect(r.inspect(700, 424242)).toBeNull();
  });

  it('inspects a base, and a bot on its first frame', () => {
    const r = new Resim(replay);
    const base = r.inspect(0, replay.ticks[0].units.find((row) => row[1] === 1)![0])!;
    expect(base.kind).toBe('base');
    expect(base.program!.kind).toBe('base');
    expect(base.firmware).toBeNull();
    expect(base.built).toBeNull();
    const built = replay.ticks.findIndex((t) => t.ev.some((e) => e.type === 'built'));
    const id = replay.ticks[built].ev.find((e) => e.type === 'built')!.id!;
    const first = r.inspect(built, id)!;
    expect(first.changed).toBeNull(); // nothing to compare with
    expect(first.globals.every((g) => g.changed)).toBe(true);
  });

  it('says when the re-run differs from the recording', () => {
    const bad: Replay = { ...replay, hashes: replay.hashes.map((h, i) => (i === 3 ? { ...h, h: '0000000000000000' } : h)) };
    const s = new Resim(bad).verifyAll();
    expect(s.mismatches).toEqual([{ tick: replay.hashes[3].t, want: '0000000000000000', got: replay.hashes[3].h }]);
    expect(s.checked).toBe(replay.hashes.length);
  });

  it('plays by the part table in the replay header, not today\'s', () => {
    expect(replay.header.parts).toEqual(PARTS); // recorded from the match it played
    // The same match under other armour: every bot has other hit points, so the re-run no longer matches.
    const parts = { ...PARTS, armour: { ...PARTS.armour, hp: PARTS.armour.hp.map((h) => h + 7) } };
    const other: Replay = { ...replay, header: { ...replay.header, parts } };
    const r = new Resim(other);
    expect(r.match.parts.armour.hp).toEqual(parts.armour.hp);
    expect(r.verifyAll().mismatches.length).toBeGreaterThan(0);
  });

  it('falls back to running from the start if a snapshot cannot be restored', () => {
    const ref = new Resim(replay, { snapshotEvery: 0 });
    const want = stateHash(ref.seekTick(450));
    const r = new Resim(replay);
    r.seekTick(900);
    r.match.restore = () => { throw new Error('broken'); };
    expect(stateHash(r.seekTick(450))).toBe(want);
    const s = r.status();
    expect(s.snapshotProblem).toMatch(/broken/);
    expect(s.snapshots).toBe(0);
    expect(stateHash(r.seekTick(900))).toBe(stateHash(ref.seekTick(900)));
  });

  it('refuses a replay whose designs are not numbered in order', () => {
    expect(() => new Resim({ ...replay, designs: replay.designs.slice(1) })).toThrow(/numbered/);
  });
});
