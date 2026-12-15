import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { PARTS, RULES, designCost } from '../src/config';
import { parseReplay } from '../src/replay/reader';
import type { Replay, TickLine } from '../src/replay/format';
import { Controller, TICKS_PER_SECOND } from '../viewer/src/controller';
import { ReplayModel } from '../viewer/src/model';
import { LocalResim } from '../viewer/src/resim-client';
import { learnModelNames } from '../viewer/src/app/names';
import { PAGE, autoPage, pageSummary, showValue } from '../viewer/src/inspector';

let replay: Replay;
beforeAll(async () => {
  const out = mkdtempSync(join(tmpdir(), 'arena-viewer-'));
  const code = await main(['run', join(__dirname, '../examples/scripted.json'), '--out', out, '--ticks', '400'], () => {});
  expect(code).toBe(0);
  replay = parseReplay(readFileSync(join(out, 'match-1.replay.gz')));
});

describe('replay model', () => {
  it('names a side by its model\'s player label where the name typed for it says nothing more, as the pages do', () => {
    learnModelNames([{ model: 'anthropic/claude-haiku-5.5', label: 'Claude Haiku 5.5' }]);
    const sides = (factions: { name: string; model: string }[]) => new ReplayModel({ ...replay, header: { ...replay.header, factions: factions.map((f, i) => ({ ...replay.header.factions[i], ...f })) } }).factions.map((f) => f.name);
    expect(sides([{ name: 'Claude Haiku 5-5', model: 'anthropic/claude-haiku-5.5' }, { name: 'The Swarm', model: 'google/gemini-3.5-flash' }])).toEqual(['Claude Haiku 5.5', 'The Swarm']);
    // No label known: a tidied id. Two scripted sides keep their own names.
    expect(sides([{ name: 'red', model: 'google/gemini-3.5-flash' }, { name: 'blue', model: 'scripted' }])).toEqual(['Gemini 3.5 Flash', 'Scripted']);
    expect(sides([{ name: 'red', model: 'scripted' }, { name: 'blue', model: 'scripted' }])).toEqual(['red', 'blue']);
  });

  it('has one frame per recorded tick', () => {
    const m = new ReplayModel(replay);
    expect(m.length).toBe(400);
    expect(m.tickOf(399)).toBe(399);
  });

  it('gives each unit its design name, faction and full hit points', () => {
    const m = new ReplayModel(replay);
    const units = m.units(399);
    const base = units.find((u) => u.kind === 'base' && u.faction === 0)!;
    expect(base.maxHp).toBe(RULES.base.hp);
    expect(base.program).toBe('base');
    const miner = units.find((u) => u.kind === 'bot' && u.design === 'miner')!;
    expect(miner.maxHp).toBe(20);
    expect(miner.battery).toBe(600);
    expect(miner.parts!.cargo).toBe(2);
    expect(m.unit(399, miner.id)).toEqual(miner);
    expect(m.unit(0, 99999)).toBeUndefined();
  });

  it('tracks what is left in a deposit at any frame, forwards and backwards', () => {
    const m = new ReplayModel(replay);
    const first = m.deposits(0), last = m.deposits(399);
    expect(first.length).toBe(replay.header.map.deposits.length);
    const mined = last.findIndex((d, i) => d.amount < first[i].amount);
    expect(mined).toBeGreaterThanOrEqual(0);
    expect(last[mined].initial).toBe(replay.header.map.deposits[mined].amount);
    // going back in time gives the earlier amount again
    expect(m.deposits(0)[mined].amount).toBe(first[mined].amount);
    const total = (i: number) => m.deposits(i).filter((d) => d.kind === 'ore').reduce((a, d) => a + d.amount, 0);
    for (let i = 1; i < 400; i += 37) expect(total(i)).toBeLessThanOrEqual(total(i - 1));
  });

  it('summarises each faction at a frame', () => {
    const m = new ReplayModel(replay);
    const s = m.standing(399);
    expect(s.length).toBe(4);
    expect(s[0]).toMatchObject({ name: 'red', alive: true, baseHp: RULES.base.hp });
    expect(s[0].bots).toBe(m.units(399).filter((u) => u.kind === 'bot' && u.faction === 0).length);
  });

  it('prices a design by the parts table the match was played with', () => {
    const m = new ReplayModel(replay);
    const miner = m.units(399).find((u) => u.kind === 'bot' && u.design === 'miner')!;
    expect(m.costOf(miner.partsDesign)).toBe(designCost(miner.parts!));
    const base = m.units(399).find((u) => u.kind === 'base')!;
    expect(m.costOf(base.partsDesign)).toBe(0); // a base has no parts
    expect(m.costOf(99999)).toBe(0);
    const dear = new ReplayModel({ ...replay, header: { ...replay.header, parts: { ...PARTS, drive: { ...PARTS.drive, cost: PARTS.drive.cost.map((c) => c + 100) } } } });
    expect(dear.costOf(miner.partsDesign)).toBe(designCost(miner.parts!) + 100);
    expect(new ReplayModel({ ...replay, header: { ...replay.header, parts: undefined } }).costOf(miner.partsDesign)).toBe(0);
    expect(new ReplayModel({ ...replay, header: { ...replay.header, parts: { cpu: {} } } }).costOf(miner.partsDesign)).toBe(0);
  });

  it('credits each enemy bot shot down to every other faction that hit it, as the match grows', () => {
    const design = replay.designs.find((d) => d.kind === 'bot' && d.parts)!, cost = designCost(design.parts!);
    const bot = (id: number, faction: number) => [id, 0, faction, 1, 1, 10, 0, 0, 0, 0, 0, 1, design.id, design.id];
    const base = (id: number, faction: number) => [id, 1, faction, 5, 5, 900, 0, 0, 0, 0, 0, 1, 0, 0];
    const tick = (t: number, units: number[][], shots: number[][] = [], ev: TickLine['ev'] = []): TickLine =>
      ({ k: 'tick', t, units, wrecks: [], deposits: [], tx: [], rx: [], touch: [], shots, ev, logs: [], traps: [], steps: [] });
    const all = [bot(10, 0), bot(11, 0), bot(20, 1), bot(21, 1), base(1, 0), base(2, 1)];
    const m = new ReplayModel({ ...replay, ticks: [tick(0, all)], wakes: [], mems: [], hashes: [], end: undefined });
    expect(m.tally(0)).toEqual({ kills: [0, 0, 0, 0], destroyed: [0, 0, 0, 0] });
    expect(m.standing(0)[0]).toMatchObject({ kills: 0, destroyed: 0 });
    // Bot 20 (blue) dies, hit by red bots 10 and 11, by blue 21 and by a unit never seen: red is credited once.
    // Bot 11 dies the same tick, shot by 21: it is gone from this frame, but known by its last.
    m.append([tick(1, [bot(10, 0), bot(21, 1), base(1, 0), base(2, 1)], [[10, 20, 5], [11, 20, 5], [21, 20, 5], [77, 20, 5], [21, 11, 5]],
      [{ type: 'died', id: 20, faction: 1, x: 1, y: 1 }, { type: 'died', id: 11, faction: 0, x: 1, y: 1 }])]);
    expect(m.kills).toEqual([{ frame: 1, faction: 1, cost, by: [0] }, { frame: 1, faction: 0, cost, by: [1] }]);
    expect(m.tally(1)).toEqual({ kills: [1, 1, 0, 0], destroyed: [cost, cost, 0, 0] });
    // Nobody shot it, a base, an id never seen: none is credited.
    m.append([tick(2, [bot(10, 0), base(1, 0)], [[10, 2, 5]], [{ type: 'died', id: 21, faction: 1, x: 1, y: 1 }, { type: 'died', id: 2, faction: 1, x: 5, y: 5 }, { type: 'died', id: 99, faction: 1, x: 5, y: 5 }])]);
    expect(m.kills).toHaveLength(2);
    expect(m.standing(2).map((f) => [f.kills, f.destroyed])).toEqual([[1, cost], [1, cost], [0, 0], [0, 0]]);
    expect(m.tally(0).kills).toEqual([0, 0, 0, 0]); // going back in time
    // Red takes over blue's bot by flashing it; reflashing its own counts for nothing.
    m.append([tick(3, [bot(10, 0), bot(30, 0), base(1, 0)], [], [{ type: 'flashed', id: 30, faction: 0, from: 1 }, { type: 'flashed', id: 10, faction: 0, from: 0 }])]);
    expect(m.standing(3).map((f) => f.taken)).toEqual([1, 0, 0, 0]);
    expect(m.standing(2)[0].taken).toBe(0);
  });

  it('lists built and died events with the frame they happened in', () => {
    const m = new ReplayModel(replay);
    const built = m.events.filter((e) => e.type === 'built');
    expect(built.length).toBeGreaterThan(4);
    for (const e of built) expect(m.unit(e.frame, e.id!)).toBeDefined();
  });

  it('says when a base scraps one of its own bots', () => {
    const miner = new ReplayModel(replay).units(399).find((u) => u.kind === 'bot' && u.faction === 0)!;
    const edited = { ...replay, ticks: replay.ticks.map((t, i) => i !== 399 ? t : { ...t, ev: [{ type: 'scrapped', id: miner.id, faction: 0, x: miner.x, y: miner.y }] }) };
    const m = new ReplayModel(edited);
    expect(m.eventText(m.events.find((e) => e.type === 'scrapped')!)).toBe(`red scrapped its ${m.botName(miner.id)}`);
  });

  it('names the firmware a bot carries, when the replay records it', () => {
    const m0 = new ReplayModel(replay);
    const miner = m0.units(399).find((u) => u.kind === 'bot' && u.design === 'miner')!;
    expect(miner.firmware).toBe('miner');
    const relay = replay.designs.find((d) => d.name === 'relay' && d.faction === miner.faction)!;
    const edited = { ...replay, ticks: replay.ticks.map((t, i) => i !== 399 ? t : { ...t, units: t.units.map((u) => u[0] === miner.id ? [...u.slice(0, 14), relay.id] : u) }) };
    expect(new ReplayModel(edited).unit(399, miner.id)!.firmware).toBe('relay');
    // A replay from before the slot existed has no such column: the bot is taken to carry what it runs.
    const old = { ...replay, ticks: replay.ticks.map((t) => ({ ...t, units: t.units.map((u) => u.slice(0, 14)) })) };
    expect(new ReplayModel(old).unit(399, miner.id)!.firmware).toBe('miner');
  });

  it('says in words when a bot is taken over by another faction, and when one is flashed by its own side', () => {
    const blue = new ReplayModel(replay).units(399).find((u) => u.kind === 'bot' && u.faction === 1)!;
    const edited = { ...replay, ticks: replay.ticks.map((t, i) => i !== 399 ? t : { ...t, ev: [
      { type: 'flashed', id: blue.id, faction: 0, from: 1, designId: 0, x: blue.x, y: blue.y },
      { type: 'flashed', id: blue.id, faction: 1, from: 1, designId: 0, x: blue.x, y: blue.y },
    ] }) };
    const m = new ReplayModel(edited);
    const [taken, patched] = m.events.filter((e) => e.type === 'flashed');
    expect(m.eventText(taken)).toBe(`red took over blue's ${m.botName(blue.id)}`);
    expect(m.eventText(patched)).toBe(`blue reflashed its ${m.botName(blue.id)} in the field`);
  });


  it('collects the most recent log and trap lines of a unit', () => {
    const m = new ReplayModel(replay);
    const withTrap = replay.ticks.find((t) => t.traps.length);
    if (!withTrap) return; // nothing trapped in this short match
    const [id, text] = withTrap.traps[0];
    expect(m.recentLines(id, withTrap.t, 5).some((l) => l.text === text && l.kind === 'trap')).toBe(true);
  });
});

describe('replay model: radio', () => {
  it('logs every word sent, newest first, with its true sender and who heard it', () => {
    const m = new ReplayModel(replay);
    const f = replay.ticks.findIndex((t) => t.tx.length && t.rx.length);
    expect(f).toBeGreaterThanOrEqual(0);
    const sent = replay.ticks[f], [from, ch, word] = sent.tx[sent.tx.length - 1];
    const owner = sent.units.find((r) => r[0] === from)![2];
    const got = m.radioLog(f, 200).find((r) => r.frame === f && r.sender === from && r.ch === ch)!;
    expect(got).toMatchObject({ tick: sent.t, sender: from, faction: owner, ch, word: word >>> 0, clash: sent.tx.filter((t) => t[1] === ch).length - 1 });
    // Listeners on that channel, counted by side; the sender is not one of them.
    const factionOf = new Map(sent.units.map((r) => [r[0], r[2]]));
    const want = m.factions.map(() => 0);
    for (const [by, c] of sent.rx) if (c === ch && by !== from && factionOf.has(by)) want[factionOf.get(by)!]++;
    expect(got.heard).toEqual(want);
    // Newest first, and nothing after the frame asked for.
    const log = m.radioLog(f + 5, 200);
    expect(log.every((r, k) => k === 0 || r.frame <= log[k - 1].frame)).toBe(true);
    expect(m.radioLog(f - 1, 200).every((r) => r.frame < f)).toBe(true);
    expect(m.radioLog(f, 1)).toHaveLength(1);
  });

  it('knows how far a unit can transmit: nowhere in particular with open radio, its antenna\'s range with range radio', () => {
    const m = new ReplayModel(replay);
    const units = m.units(399), base = units.find((u) => u.kind === 'base')!, relay = units.find((u) => u.design === 'relay')!;
    expect(m.openRadio()).toBe(true);
    expect([m.radioRange(base), m.radioRange(relay)]).toEqual([0, 0]);
    const old = new ReplayModel({ ...replay, header: { ...replay.header, rules: { ...replay.header.rules, radio: 'range' } } });
    expect(old.radioRange(base)).toBe(RULES.base.radioRange);
    expect(old.radioRange(relay)).toBe(PARTS.antenna.range[1]);
  });
});

describe('controller', () => {
  const make = () => new Controller(400, { x: 24, y: 24, zoom: 1 });

  it('goTo clamps to the replay and tells listeners', () => {
    const c = make();
    const seen: number[] = [];
    c.onChange((s) => seen.push(s.tick));
    c.goTo(200); c.goTo(-5); c.goTo(1e9);
    expect(seen).toEqual([200, 0, 399]);
  });

  it('can zoom out far enough to show the largest map whole in a small window', () => {
    const c = make();
    c.setCamera(64, 64, 0.12); // 128 cells in about 600 pixels
    expect(c.state.camera.zoom).toBe(0.12);
    c.setCamera(64, 64, 0.001);
    expect(c.state.camera.zoom).toBe(0.1);
  });

  it('plays at ten ticks a second times the speed, and stops at the end', () => {
    const c = make();
    expect(TICKS_PER_SECOND).toBe(10);
    c.advance(1000);
    expect(c.state.tick).toBe(0); // paused
    c.play();
    c.advance(1000);
    expect(c.state.tick).toBe(10);
    c.setSpeed(4);
    c.advance(500);
    expect(c.state.tick).toBe(30);
    c.advance(60_000);
    expect(c.state.tick).toBe(399);
    expect(c.state.playing).toBe(false);
  });

  it('play from the last frame starts again from the beginning', () => {
    const c = make();
    c.goTo(399); c.play();
    expect(c.state.tick).toBe(0);
    expect(c.state.playing).toBe(true);
  });

  it('reports the fraction of the way to the next tick while playing', () => {
    const c = make();
    c.play(); c.advance(150);
    expect(c.state.tick).toBe(1);
    expect(c.time).toBeCloseTo(1.5);
    c.pause(); 
    expect(c.time).toBe(1);
  });

  it('keeps selection and camera, with zoom held within limits', () => {
    const c = make();
    c.select(7);
    expect(c.state.selected).toBe(7);
    c.select(null);
    expect(c.state.selected).toBeNull();
    c.setCamera(3, 4, 1000);
    expect(c.state.camera).toEqual({ x: 3, y: 4, zoom: 8, yaw: 0, tilt: 58 });
    c.setCamera(3, 4, 0);
    expect(c.state.camera.zoom).toBe(0.1);
  });

  it('turns and tilts the camera: the angle wraps round, the tilt is held within limits, and moving keeps both', () => {
    const c = make();
    let changes = 0;
    c.onChange(() => changes++);
    c.setAngle(45, 30);
    expect(c.state.camera).toEqual({ x: 24, y: 24, zoom: 1, yaw: 45, tilt: 30 });
    expect(changes).toBe(1);
    c.setCamera(5, 6, 2);
    expect(c.state.camera).toEqual({ x: 5, y: 6, zoom: 2, yaw: 45, tilt: 30 });
    c.setAngle(190);
    expect(c.state.camera).toMatchObject({ yaw: -170, tilt: 30 });
    c.setAngle(-190, 500);
    expect(c.state.camera).toMatchObject({ yaw: 170, tilt: 89 });
    c.setAngle(720, -5);
    expect(c.state.camera).toMatchObject({ yaw: 0, tilt: 20 });
    expect(new Controller(10, { x: 0, y: 0, zoom: 1, yaw: 90 }).state.camera).toEqual({ x: 0, y: 0, zoom: 1, yaw: 90, tilt: 58 });
  });

  it('a listener can stop listening', () => {
    const c = make();
    let n = 0;
    const off = c.onChange(() => n++);
    c.goTo(5); off(); c.goTo(6);
    expect(n).toBe(1);
  });
});

describe('controller inspection', () => {
  it('inspects through the re-simulation it is given, the selected unit at the current frame by default', async () => {
    const c = new Controller(400, { x: 0, y: 0, zoom: 1 });
    await expect(c.inspect(1)).rejects.toThrow(/not available/);
    const resim = new LocalResim(replay);
    const seen: number[] = [];
    resim.onStatus((s) => seen.push(s.tick));
    c.attachResim(resim);
    expect(c.resimSource).toBe(resim);
    expect(await c.inspect()).toBeNull(); // nothing selected
    const id = replay.ticks[200].units.find((r) => r[1] === 0)![0];
    c.goTo(200); c.select(id);
    const v = (await c.inspect())!;
    expect([v.id, v.frame, v.memory!.length]).toEqual([id, 200, 65536]);
    expect((await c.inspect(id, 9999))!.frame).toBe(399);
    expect(seen.length).toBe(2);
    expect(resim.status()!.mismatches).toEqual([]);
    await expect(c.inspect(id, Number.NaN)).rejects.toThrow();
  });

  it('opens and closes the inspector and picks a memory page', () => {
    const c = new Controller(400, { x: 0, y: 0, zoom: 1 });
    expect([c.state.inspector, c.state.memoryPage]).toEqual([false, null]);
    c.openInspector(); c.setMemoryPage(70);
    expect([c.state.inspector, c.state.memoryPage]).toEqual([true, 63]);
    c.openInspector(false); c.setMemoryPage(null);
    expect([c.state.inspector, c.state.memoryPage]).toEqual([false, null]);
  });

  it('summarises memory pages and shows variables in hex', () => {
    const mem = new Uint8Array(65536), changed = new Uint8Array(65536);
    expect(autoPage(pageSummary(mem, null))).toBe(0);
    mem[PAGE * 3 + 5] = 1;
    expect(autoPage(pageSummary(mem, null))).toBe(3);
    changed[PAGE * 9] = 1;
    const pages = pageSummary(mem, changed);
    expect(pages[3]).toEqual({ used: true, changed: false });
    expect(pages[9]).toEqual({ used: false, changed: true });
    expect(autoPage(pages)).toBe(9);
    expect(showValue('26')).toBe('26  (0x1A)');
    expect(showValue('-1')).toBe('-1  (0xFFFFFFFF)');
    expect(showValue('-4294967296')).toBe('-4294967296  (0xFFFFFFFF00000000)');
    expect(showValue('1.5')).toBe('1.5');
  });
});
