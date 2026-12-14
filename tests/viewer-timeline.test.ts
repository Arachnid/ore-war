// The timeline model: which events it finds in a replay, how it groups them per pixel, and how it filters.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { PARTS, RULES, type Parts } from '../src/config';
import type { Replay, TickLine } from '../src/replay/format';
import type { SimEvent } from '../src/sim/types';
import { parseReplay } from '../src/replay/reader';
import { Controller } from '../viewer/src/controller';
import { ReplayModel } from '../viewer/src/model';
import { BURST_GAP, bucket, eventsNear, filterEvents, firstContacts, frameOfTick, frameToX, LANES, matches, timelineEvents, xToFrame, type TimelineEvent } from '../viewer/src/timeline';

const parts = (sensor: number): Parts => ({ drive: 1, plant: 1, battery: 1, armour: 1, weapon: 0, cargo: 0, hitch: 0, antenna: 1, sensor, cpu: 1 });
/** A unit row as the tick record holds it. */
const row = (id: number, kind: 0 | 1, faction: number, x: number, y: number, partsDesign = kind ? -1 : 10 + faction) =>
  [id, kind, faction, x, y, 10, 10, 0, 0, 0, 0, 1, partsDesign, partsDesign, partsDesign];
const tick = (t: number, units: number[][], more: Partial<TickLine> = {}): TickLine =>
  ({ k: 'tick', t, units, wrecks: [], deposits: [], tx: [], rx: [], touch: [], shots: [], ev: [], logs: [], traps: [], steps: [], ...more });

/** A tiny three-faction replay on an open 40 by 10 map with a mountain wall at x = 20, rows 0..8. */
function tiny(ticks: TickLine[], wakes: Replay['wakes'] = []): Replay {
  const rows = Array.from({ length: 10 }, (_, y) => Array.from({ length: 40 }, (_, x) => (x === 20 && y < 9 ? '#' : '.')).join(''));
  return {
    header: { k: 'header', version: 1, map: { name: 'tiny', width: 40, height: 10, rows, deposits: [], sites: [] }, seed: 1, rules: RULES, parts: PARTS,
      factions: [{ name: 'red', site: 0, model: 'm' }, { name: 'blue', site: 1, model: 'm' }, { name: 'amber', site: 2, model: 'm' }] },
    designs: [10, 11, 12].map((id) => ({ k: 'design' as const, id, faction: id - 10, name: `scout${id - 10}`, kind: 'bot' as const, parts: parts(2), source: '', wasm: '' })),
    cmds: [], wakes, ticks, mems: [], hashes: [], styles: [],
  };
}

describe('timeline: first contact', () => {
  it('is the first tick a unit of one faction is within sight of a unit of another, mountains blocking', () => {
    // Red at (18,4) and blue at (22,4): 4 apart, within a sensor-2 radius of 5, but the wall at x = 20 is between.
    const blocked = [row(1, 0, 0, 18, 4), row(2, 0, 1, 22, 4), row(3, 1, 2, 2, 2)];
    // Then both step down to row 9, under the end of the wall: now in sight.
    const clear = [row(1, 0, 0, 18, 9), row(2, 0, 1, 22, 9), row(3, 1, 2, 2, 2)];
    const m = new ReplayModel(tiny([tick(0, blocked), tick(1, blocked), tick(2, clear), tick(3, clear)]));
    const c = firstContacts(m);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ kind: 'contact', frame: 2, faction: 0, other: [1], id: 2, x: 22, y: 9 });
    expect(c[0].text).toBe('First contact between red and blue: red scout0 #1 at 18, 9 had blue scout1 #2 at 22, 9 within sight');
  });

  it('uses each unit\'s own sight radius, and a base\'s sight for a base', () => {
    // Amber base at (2,2) with sight 7; red scout 6 away sees nothing at radius 5, but the base sees it.
    const units = [row(1, 0, 0, 8, 2), row(3, 1, 2, 2, 2), row(2, 0, 1, 38, 9)];
    const c = firstContacts(new ReplayModel(tiny([tick(0, units)])));
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ faction: 2, other: [0], id: 1 });
    expect(c[0].text).toContain('amber base #3');
  });

  it('gives each pair of factions one contact, and stops looking once every pair has met', () => {
    const near = [row(1, 0, 0, 5, 5), row(2, 0, 1, 6, 5), row(3, 0, 2, 7, 5)];
    const m = new ReplayModel(tiny([tick(0, near), tick(1, near)]));
    const c = firstContacts(m);
    expect(c.map((e) => [e.frame, e.faction, e.other![0]])).toEqual([[0, 0, 1], [0, 0, 2], [0, 1, 2]]);
  });
});

describe('timeline: events from the simulator', () => {
  const units = [row(1, 1, 0, 2, 2), row(2, 1, 1, 37, 8), row(5, 0, 1, 30, 8), row(6, 0, 0, 30, 1), row(7, 0, 2, 10, 1)];
  function withEvents(at: Record<number, Partial<TickLine>>, n = 400, wakes: Replay['wakes'] = []) {
    const ticks = Array.from({ length: n }, (_, t) => tick(t, units, at[t]));
    return new ReplayModel(tiny(ticks, wakes));
  }
  const ev = (e: SimEvent): Partial<TickLine> => ({ ev: [e] });

  it('marks bots destroyed with the factions that shot them', () => {
    const m = withEvents({ 50: { shots: [[6, 5, 5]], ev: [{ type: 'died', id: 5, faction: 1, x: 30, y: 8 }] } });
    const d = timelineEvents(m).find((e) => e.kind === 'destroyed')!;
    expect(d).toMatchObject({ frame: 50, faction: 1, other: [0], id: 5, x: 30, y: 8 });
    expect(d.text).toBe('blue lost Scout Alpha (shot by red)');
  });

  it('gathers shots at a base into bursts, split by a quiet spell longer than the burst gap', () => {
    const at: Record<number, Partial<TickLine>> = {};
    for (const t of [100, 101, 103]) at[t] = { shots: [[5, 1, 5], [7, 1, 5]] };
    at[103 + BURST_GAP] = { shots: [[5, 1, 5]] }; // still the same burst
    at[104 + 2 * BURST_GAP + 1] = { shots: [[5, 1, 5]] }; // a new one
    const hits = timelineEvents(withEvents(at)).filter((e) => e.kind === 'baseHit');
    expect(hits).toHaveLength(2);
    expect(hits[0]).toMatchObject({ frame: 100, endFrame: 103 + BURST_GAP, faction: 0, other: [1, 2], shots: 7, damage: 35, id: 1, x: 2, y: 2 });
    expect(hits[0].text).toBe(`red's base hit 7 times for 35 damage by blue and amber (ticks 100–${103 + BURST_GAP})`);
    expect(hits[1]).toMatchObject({ frame: 104 + 2 * BURST_GAP + 1, endFrame: 104 + 2 * BURST_GAP + 1, shots: 1 });
    expect(hits[1].text).toMatch(/hit 1 time for 5 damage by blue \(tick \d+\)$/);
  });

  it('ends a burst when the base is destroyed, and marks the elimination', () => {
    const m = withEvents({ 10: { shots: [[6, 2, 5]] }, 12: { shots: [[6, 2, 400]], ev: [{ type: 'eliminated', faction: 1, id: 2 }] } });
    const list = timelineEvents(m);
    expect(list.find((e) => e.kind === 'baseHit')).toMatchObject({ frame: 10, endFrame: 12, shots: 2, faction: 1, other: [0] });
    expect(list.find((e) => e.kind === 'eliminated')).toMatchObject({ frame: 12, faction: 1, x: 37, y: 8, text: "blue's base was destroyed: blue is eliminated" });
  });

  it('tells a bot seized from one reflashed by its own side', () => {
    const m = withEvents({ 20: { ev: [{ type: 'flashed', id: 5, faction: 0, from: 1, designId: 10 }, { type: 'flashed', id: 6, faction: 0, from: 0, designId: 10 }] } });
    const [seized, own] = timelineEvents(m).filter((e) => e.frame === 20);
    expect(seized).toMatchObject({ kind: 'seized', faction: 0, other: [1], text: "red flashed blue's Scout Alpha, which changed side" });
    expect(own).toMatchObject({ kind: 'reflashed', faction: 0, text: 'red reflashed its own Scout Alpha in the field' });
  });

  it('marks wrecks hauled in, with whose they were', () => {
    const m = withEvents({ 30: ev({ type: 'delivered', id: 5, faction: 0 }), 32: ev({ type: 'built', id: 9, faction: 0 }) });
    const list = timelineEvents(m);
    expect(list.find((e) => e.kind === 'delivered')).toMatchObject({ frame: 30, faction: 0, other: [1], text: "red hauled in the wreck of blue's Scout Alpha" });
    expect(list.some((e) => e.frame === 32)).toBe(false); // builds are not marked
  });

  it('marks agent wake-ups with what they did, at the frame of their tick', () => {
    const wake = (tick: number, faction: number, more: object) => ({ k: 'wake' as const, tick, faction, observation: { text: '' }, transcript: [], commands: [], dms: [], notes: '', ...more });
    const m = withEvents({}, 400, [wake(0, 0, { commands: [{ t: 'cancel', faction: 0, index: 0 }] }), wake(100, 1, { dms: [{ to: 0, text: 'hi' }] }), wake(200, 2, { skipped: 'out of budget' })]);
    const w = timelineEvents(m).filter((e) => e.kind === 'wake');
    expect(w.map((e) => [e.frame, e.faction, e.text])).toEqual([
      [0, 0, "red's agent woke (1 command)"],
      [100, 1, "blue's agent woke (0 commands, 1 message sent)"],
      [200, 2, "amber's agent woke (skipped: out of budget)"],
    ]);
  });

  it('marks each captured enemy wreck an agent read, after its wake-up, in the hauling lane, also while the match runs', () => {
    const wake = (tick: number, faction: number, more: object) => ({ k: 'wake' as const, tick, faction, observation: { text: '' }, transcript: [], commands: [], dms: [], notes: '', ...more });
    const studied = [{ id: 77, from: 1, design: 'raider' }, { id: 78, from: 2, design: 'tug' }];
    const m = withEvents({}, 400, [wake(100, 0, { studied }), wake(900, 0, { studied: [studied[0]] })]); // the second is not recorded yet
    const list = timelineEvents(m), read = list.filter((e) => e.kind === 'studied');
    expect(read.map((e) => [e.frame, e.faction, e.other, e.id, e.text])).toEqual([
      [100, 0, [1], 77, "red's agent read the captured wreck of blue's raider #77: its memory, variables and program"],
      [100, 0, [2], 78, "red's agent read the captured wreck of amber's tug #78: its memory, variables and program"],
      [399, 0, [1], 77, "red's agent read the captured wreck of blue's raider #77: its memory, variables and program"],
    ]);
    expect(list.indexOf(read[0]) - 1).toBe(list.findIndex((e) => e.kind === 'wake'));
    expect(LANES.find((l) => l.kinds.includes('studied'))?.name).toBe('hauling');
  });

  it('lists everything in frame order with a stable index', () => {
    const m = withEvents({ 50: { shots: [[6, 5, 5]], ev: [{ type: 'died', id: 5, faction: 1 }] }, 10: ev({ type: 'delivered', id: 5, faction: 0 }) });
    const list = timelineEvents(m);
    expect(list.map((e) => e.index)).toEqual(list.map((_e, i) => i));
    for (let i = 1; i < list.length; i++) expect(list[i].frame).toBeGreaterThanOrEqual(list[i - 1].frame);
  });

  it('finds the frame of a tick in a replay that starts later', () => {
    const m = new ReplayModel(tiny([tick(5, units), tick(6, units), tick(7, units)]));
    expect([frameOfTick(m, 0), frameOfTick(m, 6), frameOfTick(m, 99)]).toEqual([0, 1, 2]);
  });
});

describe('timeline: filtering and drawing', () => {
  const e = (kind: TimelineEvent['kind'], frame: number, faction: number, other?: number[]): TimelineEvent => ({ index: 0, kind, frame, faction, other, text: '' });

  it('hides by kind and by faction; a contact shows while either side does', () => {
    expect(matches(e('destroyed', 0, 1, [0]), {})).toBe(true);
    expect(matches(e('destroyed', 0, 1, [0]), { hideKinds: ['destroyed'] })).toBe(false);
    expect(matches(e('destroyed', 0, 1, [0]), { hideFactions: [1] })).toBe(false);
    expect(matches(e('destroyed', 0, 1, [0]), { hideFactions: [0] })).toBe(true);
    expect(matches(e('contact', 0, 0, [1]), { hideFactions: [0] })).toBe(true);
    expect(matches(e('contact', 0, 0, [1]), { hideFactions: [0, 1] })).toBe(false);
    expect(filterEvents([e('wake', 1, 0), e('wake', 2, 1)], { hideFactions: [1] })).toHaveLength(1);
  });

  it('maps frames to pixels and back across the strip', () => {
    expect(frameToX(0, 6001, 616, 8)).toBe(8);
    expect(frameToX(6000, 6001, 616, 8)).toBe(608);
    expect(xToFrame(308, 6001, 616, 8)).toBe(3000);
    expect(xToFrame(-50, 6001, 616, 8)).toBe(0);
    expect(xToFrame(5000, 6001, 616, 8)).toBe(6000);
  });

  it('puts many events on a long match into one bucket per pixel per row, splitting colours by faction', () => {
    const many: TimelineEvent[] = [];
    for (let f = 0; f < 6000; f += 3) many.push(e('destroyed', f, f % 2));
    const b = bucket(many, 6000, 616, 8);
    expect(b.length).toBeLessThanOrEqual(601);
    expect(b.every((k) => k.lane === LANES.findIndex((l) => l.kinds.includes('destroyed')))).toBe(true);
    expect(b.reduce((n, k) => n + k.events.length, 0)).toBe(many.length);
    expect(b.some((k) => k.factions.length === 2)).toBe(true);
  });

  it('spreads a burst across the pixels it covers, and gives a destroyed base its own row', () => {
    const burst = { ...e('baseHit', 0, 0), endFrame: 99 };
    const b = bucket([burst, e('eliminated', 99, 0), e('contact', 50, 0, [2])], 100, 116, 8);
    expect(b.filter((k) => k.events.includes(burst)).length).toBe(101);
    expect(b.find((k) => k.lane === -1)!.px).toBe(108);
    expect(b.find((k) => k.events[0].kind === 'contact')!.factions).toEqual([0, 2]);
  });

  it('finds the events under the pointer, within a pixel or two, a destroyed base included', () => {
    const list = [e('destroyed', 10, 0), e('destroyed', 50, 1), e('eliminated', 50, 1)];
    const lane = LANES.findIndex((l) => l.kinds.includes('destroyed'));
    const b = bucket(list, 101, 116, 8);
    expect(eventsNear(b, lane, 19)).toEqual([list[0]]);
    expect(eventsNear(b, lane, 30)).toEqual([]);
    expect(eventsNear(b, 0, 58)).toEqual([list[2]]);
  });
});

describe('timeline through the controller', () => {
  let replay: Replay;
  beforeAll(async () => {
    const out = mkdtempSync(join(tmpdir(), 'arena-timeline-'));
    // 600 ticks: the scripted raiders first meet a little after tick 400.
    expect(await main(['run', join(__dirname, '../examples/scripted.json'), '--out', out, '--ticks', '600'], () => {})).toBe(0);
    replay = parseReplay(readFileSync(join(out, 'match-1.replay.gz')));
  });

  it('lists events by the current filter, and jumps to one', () => {
    const m = new ReplayModel(replay), c = new Controller(m.length, { x: 0, y: 0, zoom: 1 });
    expect(c.events()).toEqual([]);
    const all = timelineEvents(m);
    c.useTimeline(all);
    expect(c.events()).toEqual(all);
    expect(all.some((e) => e.kind === 'wake')).toBe(true);
    expect(all.some((e) => e.kind === 'contact')).toBe(true);
    c.setTimelineFilter({ hideKinds: ['wake'] });
    expect(c.events().some((e) => e.kind === 'wake')).toBe(false);
    c.setTimelineFilter({ hideFactions: [0] });
    expect(c.state.timeline).toEqual({ hideKinds: ['wake'], hideFactions: [0] });
    expect(c.events({}).length).toBe(all.length);
    const contact = all.find((e) => e.kind === 'contact')!;
    c.play();
    c.jumpToEvent(contact.index);
    expect(c.state).toMatchObject({ tick: contact.frame, playing: false, selected: contact.id, camera: { x: contact.x! + 0.5, y: contact.y! + 0.5, zoom: 1.5 } });
    const wake = all.find((e) => e.kind === 'wake' && e.frame > 0)!;
    c.jumpToEvent(wake);
    expect(c.state.tick).toBe(wake.frame);
    expect(c.state.selected).toBe(contact.id); // a wake-up has no unit: the selection stays
    c.jumpToEvent(99999); // no such event: nothing happens
    expect(c.state.tick).toBe(wake.frame);
  });
});
