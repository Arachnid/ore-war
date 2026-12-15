import { describe, it, expect } from 'vitest';
import { gunzipSync } from 'fflate';
import { ReplayWriter } from '../src/replay/writer';
import { parseReplay, parseReplaySkipping } from '../src/replay/reader';
import { MatchRecorder } from '../src/replay/record';
import { verifyReplay } from '../src/replay/verify';
import { REPLAY_VERSION, type ReplayLine } from '../src/replay/format';
import { stateHash } from '../src/sim/hash';
import { loadMap } from '../src/sim/map';
import { Match } from '../src/sim/sim';
import { wasmOf, open, BASIC } from './helpers';
import type { MapFile, Command } from '../src/sim/types';
import { RULES, PARTS } from '../src/config';

const MAP: MapFile = {
  name: 'duel', width: 24, height: 16, rows: open(24, 16),
  deposits: [{ x: 6, y: 3, kind: 'ore', amount: 200 }, { x: 17, y: 12, kind: 'crystal', amount: 200 }],
  sites: [{ x: 2, y: 3 }, { x: 21, y: 12 }],
};
const ROAMER = `export function tick(): void {
  const n = scan();
  for (let i = 0; i < n; i++) { if (seenKind(i) == BOT && seenFaction(i) != faction()) { fire(seenId(i)); break; } }
  if (now() % 7 == 0) transmit(random() & 7, random(), 5);
  listen(now() & 7);
  move(random() & 3);
}`;

async function record(mutate?: (cmds: Command[]) => void): Promise<Uint8Array> {
  const m = new Match({ map: loadMap(MAP, 2), seed: 42, factions: [{ name: 'a', site: 0 }, { name: 'b', site: 1 }], rules: { memKeyframe: 100 } });
  const w = new ReplayWriter();
  const r = new MatchRecorder(w, m);
  r.header(MAP, 42, [{ name: 'a', site: 0, model: 'scripted' }, { name: 'b', site: 1, model: 'scripted' }]);
  const wasm = await wasmOf(ROAMER);
  for (const f of [0, 1]) r.design(m.registerDesign({ faction: f, name: 'roamer', kind: 'bot', parts: { ...BASIC, weapon: 1, sensor: 2 }, source: ROAMER, wasm }));
  const cmds: Command[] = [0, 1].flatMap((f) => [1, 2, 3].map((): Command => ({ t: 'build', faction: f, designId: f, message: [f] })));
  r.commands(cmds);
  m.apply(cmds);
  for (let i = 0; i < 300; i++) r.tick(m.tick());
  r.end();
  const lines = w.lines();
  if (mutate) for (const l of lines) if (l.k === 'cmd') mutate(l.commands);
  return w.bytes();
}

describe('replay file', () => {
  it('round-trips every kind of line through gzip', () => {
    const w = new ReplayWriter();
    const lines: ReplayLine[] = [
      { k: 'header', version: REPLAY_VERSION, map: MAP, seed: 1, rules: RULES, parts: PARTS as any, factions: [{ name: 'a', site: 0, model: 'm' }] },
      { k: 'design', id: 0, faction: 0, name: 'd', kind: 'bot', parts: BASIC, source: 'x', wasm: 'AAEC' },
      { k: 'cmd', tick: 0, commands: [{ t: 'build', faction: 0, designId: 0, message: [1] }, { t: 'touch', faction: 0, unitId: 7, message: [2, 3] }] },
      { k: 'wake', tick: 0, faction: 0, observation: { text: 'o' }, transcript: [{ role: 'user' }], commands: [], dms: [{ to: 1, text: 'hi' }], notes: 'n' },
      { k: 'tick', t: 0, units: [[1, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 1, 0, 0]], wrecks: [], deposits: [], tx: [[1, 2, -5, 3]], rx: [], touch: [], shots: [], ev: [{ type: 'built', id: 1 }], logs: [[1, 'héllo']], traps: [], steps: [] },
      { k: 'mem', t: 0, id: 1, data: 'AAEC' },
      { k: 'hash', t: 1, h: 'abcd' },
      { k: 'end', tick: 1, ranking: [0] },
    ];
    lines.forEach((l) => w.push(l));
    const bytes = w.bytes();
    expect(bytes[0]).toBe(0x1f); expect(bytes[1]).toBe(0x8b);
    const r = parseReplay(bytes);
    expect(r.header).toEqual(lines[0]);
    expect(r.designs).toEqual([lines[1]]);
    expect(r.cmds).toEqual([lines[2]]);
    expect(r.wakes).toEqual([lines[3]]);
    expect(r.ticks).toEqual([lines[4]]);
    expect(r.mems).toEqual([lines[5]]);
    expect(r.hashes).toEqual([lines[6]]);
    expect(r.end).toEqual(lines[7]);
  });
  it('refuses a replay written by a newer version', () => {
    const w = new ReplayWriter();
    w.push({ k: 'header', version: REPLAY_VERSION + 1, map: MAP, seed: 1, rules: RULES, parts: PARTS as any, factions: [] });
    expect(() => parseReplay(w.bytes())).toThrow(/version/);
  });
  it('refuses a file that is not a replay', () => {
    expect(() => parseReplay(new TextEncoder().encode('hello'))).toThrow(/not a replay/);
  });
});

describe('reading a replay piece by piece', () => {
  it('reads what parseReplay reads, less the kinds and tick fields left out, gzipped or plain', async () => {
    const bytes = await record();
    const whole = parseReplay(bytes);
    const lean = parseReplaySkipping(bytes, ['mem', 'hash']);
    expect(lean.mems).toEqual([]);
    expect(lean.hashes).toEqual([]);
    expect({ ...lean, mems: whole.mems, hashes: whole.hashes }).toEqual(whole);
    expect(parseReplaySkipping(gunzipSync(bytes), [])).toEqual(whole);
    const slim = parseReplaySkipping(bytes, ['mem'], ['t', 'units', 'ev', 'shots']);
    expect(slim.ticks).toEqual(whole.ticks.map((t) => ({ k: 'tick', t: t.t, units: t.units, ev: t.ev, shots: t.shots })));
  });
  it('refuses what parseReplay refuses', () => {
    expect(() => parseReplaySkipping(new TextEncoder().encode('hello'), [])).toThrow(/not a replay \(a line is not JSON\)/);
    expect(() => parseReplaySkipping(new Uint8Array([0x1f, 0x8b, 1, 2, 3]), [])).toThrow(/could not be unpacked/);
    expect(() => parseReplaySkipping(new TextEncoder().encode('{"k":"tick","t":0}\n'), [])).toThrow(/no header/);
  });
});

describe('recording and verifying', () => {
  it('records ticks, hashes and memory snapshots, and a recorded match verifies', async () => {
    const r = parseReplay(await record());
    expect(r.ticks.length).toBe(300);
    expect(r.hashes.length).toBe(3);
    expect(r.mems.some((m) => m.t === 100)).toBe(true);
    expect(r.end?.tick).toBe(300);
    expect(r.ticks.some((t) => t.tx.length > 0)).toBe(true);
    expect(r.ticks[299].units.length).toBeGreaterThan(2);
    const v = await verifyReplay(r);
    expect(v).toEqual({ ok: true, checked: 3 });
  });
  it('stores a memory snapshot for every bot that dies', async () => {
    const r = parseReplay(await record());
    const died = r.ticks.flatMap((t) => t.ev.filter((e) => e.type === 'died').map((e) => [t.t, e.id]));
    for (const [t, id] of died) expect(r.mems.some((m) => m.id === id && m.t === t)).toBe(true);
  });
  it('fails verification, naming the first bad tick, when a recorded command is changed', async () => {
    const r = parseReplay(await record((cmds) => { cmds.pop(); }));
    const v = await verifyReplay(r);
    expect(v.ok).toBe(false);
    expect(v.firstMismatchTick).toBe(100);
  });
  it('gives the same hash for the same state and a different one after a change', async () => {
    const mk = () => new Match({ map: loadMap(MAP, 2), seed: 42, factions: [{ name: 'a', site: 0 }, { name: 'b', site: 1 }] });
    const a = mk(), b = mk();
    expect(stateHash(a)).toBe(stateHash(b));
    a.tick(); b.tick();
    expect(stateHash(a)).toBe(stateHash(b));
    b.state.units[0].hp--;
    expect(stateHash(a)).not.toBe(stateHash(b));
  });
});
