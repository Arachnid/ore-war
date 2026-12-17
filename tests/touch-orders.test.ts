// A base's agent tells its bots things by the touch link: a packet from the base to a docked bot (touch_send), to a
// bot as it leaves the factory (queue_build message), or to a bot as it restarts (reflash message). There is no other
// per-bot data.
import { describe, expect, it } from 'vitest';
import { runTest, type BenchDesign } from '../src/bench/testbench';
import { RULES } from '../src/config';
import { Library } from '../src/harness/library';
import { ToolExecutor } from '../src/harness/tools';
import { REPLAY_VERSION } from '../src/replay/format';
import { parseReplay } from '../src/replay/reader';
import { MatchRecorder } from '../src/replay/record';
import { Resim } from '../src/replay/resim';
import { verifyReplay } from '../src/replay/verify';
import { ReplayWriter } from '../src/replay/writer';
import { stateHash } from '../src/sim/hash';
import { loadMap } from '../src/sim/map';
import { Match } from '../src/sim/sim';
import type { Command, MapFile } from '../src/sim/types';
import { BASIC, addDesign, logsOf, open, run, wasmOf, world } from './helpers';

// Logs every packet it is handed, as "from: faction length first-byte" in decimal digits, and "0: 0" on a tick with none.
const RECV = `export function tick(): void {
  if (touchCount() == 0) logi(0, 0);
  for (let i = 0; i < touchCount(); i++) logi(touchFrom(i), touchFaction(i) * 1000000 + touchLen(i) * 1000 + touchByte(i, 0));
}`;
const NONE = '0: 0';
const got = (from: number, faction: number, len: number, first: number) => `${from}: ${faction * 1000000 + len * 1000 + first}`;
// A base program that touches the first bot it sees, every tick.
const BASE_SENDS = `const data: StaticArray<u8> = [42]; export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT) { touchSendBytes(seenId(i), data); return; } }`;

async function linked() {
  const m = world(open(30, 12), { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] });
  const lib = await Library.withExamples();
  await lib.save('recv', 'bot', BASIC, RECV);
  return { m, lib, tools: new ToolExecutor(lib, { match: m, faction: 0 }), base: m.unit(m.state.factions[0].baseId)! };
}

describe('the touch command', () => {
  it('hands a docked bot a packet from its base on the bot\'s next tick, and only that tick', async () => {
    const m = world(open(12, 8));
    const base = m.unit(m.state.factions[0].baseId)!;
    const b = m.spawn(0, await addDesign(m, 0, RECV), base.x + 1, base.y);
    expect(logsOf(run(m, 1), b.id)).toEqual([NONE]);
    expect(m.apply([{ t: 'touch', faction: 0, unitId: b.id, message: [7, 300] }])[0]).toEqual({ ok: true });
    const recs = run(m, 2);
    expect(logsOf([recs[0]], b.id)).toEqual([got(base.id, 0, 2, 7)]);
    expect(recs[0].touch).toEqual([[base.id, b.id, 2]]);
    expect(logsOf([recs[1]], b.id)).toEqual([NONE]);
  });

  it('is refused for a bot that is not docked, not one\'s own, or over the touch limit', async () => {
    const m = world(open(20, 8));
    const base = m.unit(m.state.factions[0].baseId)!;
    const d = await addDesign(m, 0, RECV);
    const far = m.spawn(0, d, 9, 4), near = m.spawn(0, d, base.x + 1, base.y), theirs = m.spawn(1, await addDesign(m, 1, RECV), base.x, base.y + 1);
    expect(m.apply([{ t: 'touch', faction: 0, unitId: far.id, message: [1] }])[0].error).toMatch(/not docked/);
    expect(m.apply([{ t: 'touch', faction: 0, unitId: theirs.id, message: [1] }])[0].error).toMatch(/no such bot of yours/);
    expect(m.apply([{ t: 'touch', faction: 0, unitId: near.id, message: Array(RULES.touchBytes + 1).fill(0) }])[0].error).toMatch(/256 bytes/);
    expect(m.apply([{ t: 'touch', faction: 0, unitId: near.id, message: Array(RULES.touchBytes).fill(0) }])[0].ok).toBe(true);
  });

  it('adds to what the base program sends: both packets arrive, the program\'s first, and several orders arrive in order', async () => {
    const m = world(open(12, 8));
    const base = m.unit(m.state.factions[0].baseId)!;
    m.apply([{ t: 'baseProgram', faction: 0, designId: await addDesign(m, 0, BASE_SENDS, {}, 'base') }]);
    const b = m.spawn(0, await addDesign(m, 0, RECV), base.x + 1, base.y);
    run(m, 1);
    m.apply([{ t: 'touch', faction: 0, unitId: b.id, message: [1] }, { t: 'touch', faction: 0, unitId: b.id, message: [2] }]);
    expect(logsOf(run(m, 1), b.id)).toEqual([got(base.id, 0, 1, 42), got(base.id, 0, 1, 1), got(base.id, 0, 1, 2)]);
  });

  it('lets a program tell its base from an enemy standing next to it', async () => {
    const m = world(open(12, 8));
    const base = m.unit(m.state.factions[0].baseId)!;
    const TRUSTING = `let order: i32 = -1; export function tick(): void {
      for (let i = 0; i < touchCount(); i++) if (touchFaction(i) == faction() && touchLen(i) > 0) order = touchByte(i, 0);
      logi(1, order);
    }`;
    const b = m.spawn(0, await addDesign(m, 0, TRUSTING), base.x + 1, base.y);
    const enemy = m.spawn(1, await addDesign(m, 1, `const data: StaticArray<u8> = [66]; export function tick(): void { touchSendBytes(${b.id}, data); }`), base.x + 2, base.y);
    expect(logsOf(run(m, 3), b.id)).toEqual(['1: -1', '1: -1', '1: -1']);   // the enemy's packets arrive and are not believed
    expect(m.state.units).toContain(enemy);
    m.apply([{ t: 'touch', faction: 0, unitId: b.id, message: [5] }]);
    expect(logsOf(run(m, 2), b.id)).toEqual(['1: 5', '1: 5']);              // kept in a variable after the tick it came
  });
});

describe('a message with a build or a reflash', () => {
  it('is in a new bot\'s touch inbox on the first tick its program runs', async () => {
    const m = world(open(12, 8), { rules: { buildRate: 1000 } });
    const base = m.unit(m.state.factions[0].baseId)!;
    const d = await addDesign(m, 0, RECV);
    expect(m.apply([{ t: 'build', faction: 0, designId: d, message: [9, 8] }, { t: 'build', faction: 0, designId: d }])[0].ok).toBe(true);
    expect(m.state.factions[0].queue[0]).toMatchObject({ message: [9, 8] });
    const recs = run(m, 3);
    const [first, second] = m.state.units.filter((u) => u.kind === 'bot');
    const built = (id: number) => recs.findIndex((r) => r.ev.some((e) => e.type === 'built' && e.id === id));
    const a = [first, second].find((u) => built(u.id) === 0)!, b = [first, second].find((u) => u !== a)!;
    expect(logsOf(recs, a.id)).toEqual([got(base.id, 0, 2, 9), NONE, NONE]);
    expect(recs[0].touch).toEqual([[base.id, a.id, 2]]);
    expect(logsOf(recs, b.id).every((l) => l === NONE)).toBe(true);         // no message asked, none sent
    expect(m.apply([{ t: 'build', faction: 0, designId: d, message: Array(257).fill(0) }])[0].error).toMatch(/256 bytes/);
  });

  it('reaches a reflashed bot on the first tick its new program runs, after the idle ticks', async () => {
    const m = world(open(12, 8));
    const base = m.unit(m.state.factions[0].baseId)!;
    const b = m.spawn(0, await addDesign(m, 0, `export function tick(): void {}`), base.x + 1, base.y);
    run(m, 2);
    expect(m.apply([{ t: 'reflash', faction: 0, unitId: b.id, designId: await addDesign(m, 0, RECV), message: [4] }])[0].ok).toBe(true);
    const recs = run(m, RULES.reflashTicks + 2);
    expect(recs.slice(0, RULES.reflashTicks).every((r) => !r.steps.some((s) => s[0] === b.id))).toBe(true);
    expect(logsOf(recs, b.id)).toEqual([got(base.id, 0, 1, 4), NONE]);
    expect(recs[RULES.reflashTicks].touch).toEqual([[base.id, b.id, 1]]);
    expect(m.apply([{ t: 'reflash', faction: 0, unitId: b.id, designId: b.programDesign, message: Array(257).fill(0) }])[0].error).toMatch(/256 bytes/);
  });

  it('a packet ordered for a bot still idle from a reflash waits for it', async () => {
    const m = world(open(12, 8));
    const base = m.unit(m.state.factions[0].baseId)!;
    const b = m.spawn(0, await addDesign(m, 0, `export function tick(): void {}`), base.x + 1, base.y);
    m.apply([{ t: 'reflash', faction: 0, unitId: b.id, designId: await addDesign(m, 0, RECV) }, { t: 'touch', faction: 0, unitId: b.id, message: [3] }]);
    expect(logsOf(run(m, RULES.reflashTicks + 1), b.id)).toEqual([got(base.id, 0, 1, 3)]);
  });

  it('a flashed bot is given nothing by the flash: the flasher\'s program can touch it instead', async () => {
    const m = world(open(12, 8));
    const VIRUS = `const data: StaticArray<u8> = [77]; export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT) { if (seenFaction(i) != faction()) flash(seenId(i)); else touchSendBytes(seenId(i), data); return; } }`;
    const worker = await addDesign(m, 0, RECV);
    const a = m.spawn(0, await addDesign(m, 0, VIRUS), 5, 4, undefined, worker), b = m.spawn(1, await addDesign(m, 1, `export function tick(): void {}`), 6, 4, 0);
    const logs = logsOf(run(m, RULES.flashTicks + RULES.reflashTicks + 3), b.id);
    expect([b.faction, b.programDesign, b.firmware]).toEqual([0, worker, worker]);
    expect(logs.length).toBeGreaterThan(0);
    expect(new Set(logs)).toEqual(new Set([got(a.id, 0, 1, 77)]));
  });
});

describe('agent tools', () => {
  it('touch_send has the base send bytes to a docked bot, as a recorded command', async () => {
    const { m, tools, base } = await linked();
    const d = await addDesign(m, 0, RECV);
    const near = m.spawn(0, d, 3, 2), far = m.spawn(0, d, 9, 2);
    expect((await tools.call('touch_send', { unit: far.id, data: [1] })).text).toMatch(/not one of your bots docked/);
    expect((await tools.call('touch_send', { unit: 1.5, data: [1] })).text).toBe('unit must be a unit id');
    expect((await tools.call('touch_send', { unit: near.id, data: [256] })).text).toMatch(/at most 256 bytes/);
    expect((await tools.call('touch_send', { unit: near.id, data: 'x' })).isError).toBe(true);
    expect((await tools.call('touch_send', { unit: near.id })).text).toMatch(/missing argument "data"/);
    const r = await tools.call('touch_send', { unit: near.id, data: [6, 7] });
    expect(r.isError).toBeUndefined();
    expect(r.text).toMatch(/2 bytes/);
    expect(tools.commands).toEqual([{ t: 'touch', faction: 0, unitId: near.id, message: [6, 7] }]);
    expect(logsOf(run(m, 1), near.id)).toEqual([got(base.id, 0, 2, 6)]);
  });

  it('queue_build and reflash take a message; the old data arguments and set_data are gone', async () => {
    const { m, tools } = await linked();
    expect((await tools.call('queue_build', { design: 'recv', count: 2, message: [9, 4] })).isError).toBeUndefined();
    expect(m.state.factions[0].queue.map((q) => q.message)).toEqual([[9, 4], [9, 4]]);
    expect((await tools.call('queue_build', { design: 'recv', message: [300] })).text).toMatch(/message must be an array of at most 256 bytes/);
    expect((await tools.call('queue_build', { design: 'recv', data: [1] })).text).toMatch(/unknown argument "data"/);
    expect((await tools.call('queue_build', { design: 'recv', firmware: 'miner', firmware_data: [1] })).text).toMatch(/unknown argument "firmware_data"/);
    const near = m.spawn(0, await addDesign(m, 0, RECV), 3, 2);
    expect((await tools.call('reflash', { unit: near.id, design: 'recv', data: [1] })).text).toMatch(/unknown argument "data"/);
    expect((await tools.call('reflash', { unit: near.id, design: 'recv', message: [-1] })).text).toMatch(/message must be/);
    expect((await tools.call('reflash', { unit: near.id, design: 'recv', message: [7] })).text).toMatch(/1 bytes? .*first tick/);
    expect((await tools.call('set_data', { unit: near.id, data: [1] })).text).toMatch(/unknown tool/);
    expect(tools.defs().map((d) => d.name)).toContain('touch_send');
  });
});

describe('the test bench', () => {
  it('hands a unit a touch packet as if another unit had sent it', async () => {
    const lib: BenchDesign[] = [{ name: 'recv', kind: 'bot', parts: BASIC, source: RECV, wasm: await wasmOf(RECV) }];
    const r = await runTest(`const post: StaticArray<u8> = [5, 6];
      export function run(): void {
        world(16, 10);
        const home = base(0, 2, 2);
        const b = spawn("recv", 0, 3, 2), foe = spawn("recv", 1, 9, 9);
        sendTouch(home, b, post);
        step(1);
        sendTouch(foe, b, post);
        sendTouch(4242, b, post);
        step(2);
        printi(1, home); printi(2, foe);
      }`, lib);
    expect(r.failures).toEqual(['sendTouch: there is no unit 4242']);
    const id = (tag: number) => Number(r.output.find((l) => l.startsWith(`${tag}: `))!.slice(3));
    const heard = r.output.filter((l) => l.startsWith('[unit') && !l.endsWith(NONE)).map((l) => l.replace(/^\[unit \d+ recv /, ''));
    expect(heard).toEqual([`t0] ${got(id(1), 0, 2, 5)}`, `t1] ${got(id(2), 1, 2, 5)}`]);
  });
});

describe('replays', () => {
  const MAP: MapFile = { name: 'duel', width: 24, height: 16, rows: open(24, 16), deposits: [], sites: [{ x: 2, y: 3 }, { x: 21, y: 12 }] };
  // Its whole behaviour hangs on the packets it was handed: it walks the way the last one said.
  const OBEY = `let d: i32 = -1; export function tick(): void {
    for (let i = 0; i < touchCount(); i++) if (touchFaction(i) == faction()) d = touchByte(i, 0);
    if (d >= 0) move(d);
  }`;

  async function record(drop?: (c: Command) => boolean): Promise<Uint8Array> {
    const m = new Match({ map: loadMap(MAP, 2), seed: 9, factions: [{ name: 'a', site: 0 }, { name: 'b', site: 1 }], rules: { memKeyframe: 100, buildRate: 1000 } });
    const w = new ReplayWriter(), r = new MatchRecorder(w, m);
    r.header(MAP, 9, [{ name: 'a', site: 0, model: 'scripted' }, { name: 'b', site: 1, model: 'scripted' }]);
    const wasm = await wasmOf(OBEY);
    for (const f of [0, 1]) r.design(m.registerDesign({ faction: f, name: 'obey', kind: 'bot', parts: BASIC, source: OBEY, wasm }));
    const send = (cmds: Command[]) => { r.commands(cmds.filter((c) => !drop?.(c))); m.apply(cmds); };
    send([{ t: 'build', faction: 0, designId: 0, message: [1] }, { t: 'build', faction: 1, designId: 1 }, { t: 'build', faction: 1, designId: 1 }]);
    for (let i = 0; i < 60; i++) {
      if (i === 10) {
        // the second faction's bots were told nothing and have not moved: still docked, they are sent on their way now
        const [p, q] = m.state.units.filter((u) => u.kind === 'bot' && u.faction === 1);
        send([{ t: 'touch', faction: 1, unitId: p.id, message: [3] }, { t: 'reflash', faction: 1, unitId: q.id, designId: 1, message: [0] }]);
      }
      r.tick(m.tick());
    }
    r.end();
    return w.bytes();
  }

  it('re-run exactly with messages and touch commands, and fail without them', async () => {
    const good = parseReplay(await record());
    expect(good.header.version).toBe(REPLAY_VERSION);
    expect(good.cmds.flatMap((c) => c.commands).map((c) => c.t)).toEqual(['build', 'build', 'build', 'touch', 'reflash']);
    expect(await verifyReplay(good)).toMatchObject({ ok: true });
    expect((await verifyReplay(parseReplay(await record((c) => c.t === 'touch')))).ok).toBe(false);
    for (const t of ['build', 'reflash']) {
      const bare = parseReplay(await record());
      for (const c of bare.cmds.flatMap((x) => x.commands)) if (c.t === t) delete (c as { message?: number[] }).message;
      expect((await verifyReplay(bare)).ok).toBe(false);
    }
  });

  it('a snapshot taken while a message waits for an idle bot brings it back', async () => {
    const m = world(open(16, 8));
    const base = m.unit(m.state.factions[0].baseId)!;
    const b = m.spawn(0, await addDesign(m, 0, `export function tick(): void {}`), base.x + 1, base.y);
    m.apply([{ t: 'reflash', faction: 0, unitId: b.id, designId: await addDesign(m, 0, OBEY), message: [1] }]);
    run(m, 3);
    const snap = m.snapshot(), before = stateHash(m);
    const truth = run(m, 20).map((r) => JSON.stringify(r)), end = stateHash(m);
    expect(b.x).toBeGreaterThan(base.x + 1);                               // it got the message and walked east
    m.restore(snap);
    expect(stateHash(m)).toBe(before);
    expect(run(m, 20).map((r) => JSON.stringify(r))).toEqual(truth);
    expect(stateHash(m)).toBe(end);
    // The waiting message is part of the state: without it the fingerprint differs.
    m.restore(snap);
    const other = world(open(16, 8));
    const ob = other.spawn(0, await addDesign(other, 0, `export function tick(): void {}`), base.x + 1, base.y);
    other.apply([{ t: 'reflash', faction: 0, unitId: ob.id, designId: await addDesign(other, 0, OBEY) }]);
    run(other, 3);
    expect(stateHash(other)).not.toBe(before);
  });

  it('the viewer\'s re-simulation shows the same frames from its snapshots', async () => {
    const replay = parseReplay(await record());
    const sim = new Resim(replay, { snapshotEvery: 8 });
    const pos = (frame: number) => { const bot = replay.ticks[frame].units.filter((u) => u[1] === 0).map((u) => u[0]); return bot.map((id) => { const i = sim.inspect(frame, id)!; return [id, i.globals.find((g) => g.name === 'd')?.value]; }); };
    const forward = [5, 12, 30, 59].map(pos);
    expect([59, 30, 12, 5].map(pos).reverse()).toEqual(forward);
    expect(forward[3].map((x) => x[1]).sort()).toEqual(['0', '1', '3']);
    expect(sim.status().snapshotProblem).toBeNull();
  });

  it('refuses a replay written before messages replaced per-bot data', () => {
    const w = new ReplayWriter();
    w.push({ k: 'header', version: 1, map: MAP, seed: 1, rules: RULES, parts: {}, factions: [] });
    expect(() => parseReplay(w.bytes())).toThrow(/version 1.*reads versions 6 to 7 \(the rules have changed/);
  });
});
