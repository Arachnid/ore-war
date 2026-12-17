// Live mode without a browser: a model, timeline, agent feed and re-simulation grown batch by batch must be what
// reading the whole replay gives, however the lines were cut up; the sources deliver each line once; and the
// controller follows the newest tick until told otherwise.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { main } from '../src/cli';
import { PARTS, RULES } from '../src/config';
import { REPLAY_VERSION, type HeaderLine, type ReplayLine, type TickLine, type WakeLine } from '../src/replay/format';
import { addLine, emptyReplay, parseReplayLines, replayFromLines } from '../src/replay/reader';
import { Resim, resimPart } from '../src/replay/resim';
import { AFTERMATH_MS, Controller, TICKS_PER_SECOND } from '../viewer/src/controller';
import { AgentFeed } from '../viewer/src/feed';
import { DevSource, LiveSession, SocketSource, replayEvents, type RunnerEvent, type SocketLike } from '../viewer/src/live';
import { liveText } from '../viewer/src/live-view';
import { ReplayModel } from '../viewer/src/model';
import { LocalResim } from '../viewer/src/resim-client';
import { handle } from '../viewer/src/resim-protocol';
import { TimelineBuilder, timelineEvents } from '../viewer/src/timeline';
import { agentMatch } from './fixtures/agent-match';

let scripted: ReplayLine[], agents: ReplayLine[], lateDesign: ReplayLine[];
beforeAll(async () => {
  const out = mkdtempSync(join(tmpdir(), 'arena-live-'));
  // Long enough for first contacts, bots destroyed and a burst of shots at a base.
  expect(await main(['run', join(__dirname, '../examples/scripted.json'), '--out', out, '--ticks', '2200', '--seed', '3'], () => {})).toBe(0);
  scripted = parseReplayLines(readFileSync(join(out, 'match-1.replay.gz')));
  agents = parseReplayLines(await agentMatch(400)); // wake-ups with transcripts, notes, direct messages and a failed call
  lateDesign = parseReplayLines(await agentMatch(400, 3)); // and a design first saved and built at tick 300
});

const header = (lines: readonly ReplayLine[]) => lines.find((l): l is HeaderLine => l.k === 'header')!;
/** Cut lines into batches of `size` lines (the header stays out: it starts the model). */
function batches(lines: readonly ReplayLine[], size: number | (() => number)): ReplayLine[][] {
  const rest = lines.filter((l) => l.k !== 'header'), out: ReplayLine[][] = [];
  for (let i = 0; i < rest.length;) { const n = Math.max(1, typeof size === 'number' ? size : size()); out.push(rest.slice(i, i + n)); i += n; }
  return out;
}
function rng(seed: number): () => number { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32); }

/** Everything the viewer asks of a model, its timeline and its feed, as plain data. */
function picture(model: ReplayModel, timeline: readonly unknown[], feed: AgentFeed) {
  const n = model.length, frames = [...new Set([0, 1, Math.floor(n / 7), Math.floor(n / 3), Math.floor(n / 2), n - 2, n - 1].filter((f) => f >= 0 && f < n))];
  const ids = [...new Set(model.replay.ticks.flatMap((t) => t.units.map((r) => r[0])))].sort((a, b) => a - b);
  return JSON.parse(JSON.stringify({
    length: n, end: model.replay.end ?? null, events: model.events, texts: model.events.map((e) => model.eventText(e)),
    frames: frames.map((f) => ({
      f, tick: model.tickOf(f), units: model.units(f), wrecks: model.wrecks(f), deposits: model.deposits(f), standing: model.standing(f), at: model.eventsAt(f),
      radio: model.radioLog(f, 20), lines: ids.slice(0, 12).map((id) => model.recentLines(id, f, 7)),
    })),
    known: ids.map((id) => model.known(id)), designs: model.replay.designs.map((d) => model.design(d.id)?.name),
    timeline,
    feed: Array.from({ length: feed.factions }, (_x, f) => feed.wakes(f).map((w) => ({ ...w, items: w.items, notesDiff: w.notesDiff }))),
    dms: feed.dms, counts: frames.map((f) => Array.from({ length: feed.factions }, (_x, k) => feed.countUpTo(k, model.tickOf(f)))),
    dmsUpTo: frames.map((f) => feed.dmsUpTo(model.tickOf(f)).length),
  }));
}
function whole(lines: readonly ReplayLine[]) {
  const model = new ReplayModel(replayFromLines(lines));
  return picture(model, timelineEvents(model), new AgentFeed(model.replay));
}
function grown(lines: readonly ReplayLine[], cut: ReplayLine[][], check?: (done: number, pic: () => ReturnType<typeof picture>) => void) {
  const model = new ReplayModel(emptyReplay(header(lines))), timeline = new TimelineBuilder(model), feed = new AgentFeed(model.replay);
  let done = 1;
  for (const b of cut) {
    model.append(b); timeline.update(); feed.update();
    done += b.length;
    check?.(done, () => picture(model, timeline.events(), feed));
  }
  return picture(model, timeline.events(), feed);
}

describe('a model grown by appending', () => {
  it('is the model read from the whole file, for batches of any size', () => {
    for (const lines of [scripted, agents]) {
      const want = whole(lines);
      expect(want.timeline.length).toBeGreaterThan(10);
      const random = rng(7);
      for (const size of [1, 2, 7, 100, 1000, () => 1 + Math.floor(random() * 40)]) expect(grown(lines, batches(lines, size))).toEqual(want);
    }
  });

  it('has what the scripted match should show: contacts, bots destroyed, a base hit, messages read', () => {
    const kinds = new Set(whole(scripted).timeline.map((e: { kind: string }) => e.kind));
    for (const k of ['wake', 'contact', 'destroyed', 'baseHit']) expect(kinds, k).toContain(k);
    const a = whole(agents);
    expect(a.dms.length).toBeGreaterThan(0);
    expect(a.dms.some((d: { read?: number }) => d.read !== undefined)).toBe(true);
    expect(a.feed.flat().some((w: { skipped?: string }) => w.skipped)).toBe(true);
  });

  it('splits a wake-up from the commands and ticks that follow it, and one faction\'s wake-up from the next', () => {
    // Cut straight after every wake line: between the factions woken at one tick, and before that tick's commands.
    for (const lines of [scripted, agents]) {
      const rest = lines.filter((l) => l.k !== 'header'), cut: ReplayLine[][] = [[]];
      for (const l of rest) { cut[cut.length - 1].push(l); if (l.k === 'wake' || l.k === 'design') cut.push([]); }
      expect(cut.length).toBeGreaterThan(10);
      expect(grown(lines, cut.filter((b) => b.length))).toEqual(whole(lines));
    }
  });

  it('at every point on the way is the model of the lines so far', () => {
    // A wake-up whose tick has not been recorded yet, and a burst of shots that may go on, are placed as a reading
    // of the lines so far would place them.
    for (const [lines, size, every] of [[agents, 3, 10], [scripted, 61, 5]] as const) {
      let checked = 0, n = 0;
      grown(lines, batches(lines, size), (done, pic) => {
        if (n++ % every) return;
        const prefix = lines.slice(0, done);
        if (!prefix.some((l) => l.k === 'tick')) return;
        expect(pic(), `after ${done} lines`).toEqual(whole(prefix));
        checked++;
      });
      expect(checked).toBeGreaterThan(5);
    }
  });

  it('takes a batch in a time that does not grow with the match', () => {
    const model = new ReplayModel(emptyReplay(header(scripted))), timeline = new TimelineBuilder(model), feed = new AgentFeed(model.replay);
    const times: number[] = [];
    for (const e of replayEvents(scripted, 100)) {
      if (e.type !== 'lines') continue;
      const t0 = performance.now();
      model.append(e.lines.filter((l) => l.k !== 'header')); timeline.update(); feed.update();
      times.push(performance.now() - t0);
    }
    const t0 = performance.now();
    whole(scripted);
    const rebuild = performance.now() - t0;
    const late = times.slice(-8).sort((a, b) => a - b);
    // Measured: about half a millisecond for 100 ticks, against a rebuild of tens. The bounds are loose for slow machines.
    expect(late[late.length >> 1]).toBeLessThan(20);
    expect(late[late.length >> 1]).toBeLessThan(rebuild);
  });
});

// Hand-made lines, for the events the scripted match does not have.
const row = (id: number, kind: 0 | 1, faction: number, x: number, y: number) => [id, kind, faction, x, y, 10, 10, 0, 0, 0, 0, 1, kind ? -1 : faction, kind ? -1 : faction, kind ? -1 : faction];
const tickLine = (t: number, units: number[][], more: Partial<TickLine> = {}): TickLine =>
  ({ k: 'tick', t, units, wrecks: [], deposits: [], tx: [], rx: [], touch: [], shots: [], ev: [], logs: [], traps: [], steps: [], ...more });
const tinyHeader: HeaderLine = {
  k: 'header', version: REPLAY_VERSION, seed: 1, rules: RULES, parts: PARTS,
  map: { name: 'tiny', width: 40, height: 10, rows: Array.from({ length: 10 }, () => '.'.repeat(40)), deposits: [{ x: 5, y: 5, kind: 'ore', amount: 50 }], sites: [] },
  factions: [{ name: 'red', site: 0, model: 'm' }, { name: 'blue', site: 1, model: 'm' }, { name: 'amber', site: 2, model: 'm' }],
};
const wakeLine = (tick: number, faction: number, more: Partial<WakeLine> = {}): WakeLine =>
  ({ k: 'wake', tick, faction, observation: { text: '' }, transcript: [], commands: [], dms: [], notes: '', ...more });

describe('events that are not settled while a match runs', () => {
  const parts = { drive: 1, plant: 1, battery: 1, armour: 1, weapon: 1, cargo: 0, hitch: 0, antenna: 1, sensor: 1, cpu: 1 };
  const design = (id: number): ReplayLine => ({ k: 'design', id, faction: id, name: `gun${id}`, kind: 'bot', parts, source: '', wasm: '' });
  // Red's base 1 at (2,2), blue's base 2 at (37,7), amber's base 3 at (20,8). Blue's bot 5 shoots red's base in two
  // bursts, flashes red's bot 4 over to its side, hauls in a wreck; red's base is destroyed at the end.
  const units = [row(1, 1, 0, 2, 2), row(2, 1, 1, 37, 7), row(3, 1, 2, 20, 8), row(4, 0, 0, 30, 1), row(5, 0, 1, 3, 2), row(6, 0, 2, 20, 2)];
  const turned = units.map((r) => (r[0] === 4 ? row(4, 0, 1, 30, 1) : r));
  const lines: ReplayLine[] = [tinyHeader, design(0), design(1), design(2), wakeLine(0, 0), wakeLine(0, 1, { dms: [{ to: 0, text: 'hello' }, { to: 2, text: 'and you' }] }), wakeLine(0, 2)];
  for (let t = 0; t < 260; t++) {
    if (t === 100) lines.push(wakeLine(100, 0, { skipped: 'no answer' }), wakeLine(100, 1, { commands: [{ t: 'scrap', faction: 1, unitId: 5 }] }), wakeLine(100, 2), { k: 'cmd', tick: 100, commands: [] });
    if (t === 200) lines.push(wakeLine(200, 0, { notes: 'a\nb' }), wakeLine(200, 2, { dms: [{ to: 0, text: 'late' }] }));
    const more: Partial<TickLine> = {};
    if ((t >= 10 && t < 14) || t === 60 || t === 230 || t === 259) more.shots = [[5, 1, 3]];
    if (t === 20) more.ev = [{ type: 'flashed', faction: 1, from: 0, id: 4, x: 30, y: 1 }, { type: 'flashed', faction: 2, from: 2, id: 6, x: 20, y: 2 }];
    if (t === 30) more.ev = [{ type: 'died', faction: 2, id: 6, x: 20, y: 2 }];
    if (t === 40) more.ev = [{ type: 'delivered', faction: 1, id: 6, x: 37, y: 7 }];
    if (t === 259) more.ev = [{ type: 'died', faction: 0, id: 1, x: 2, y: 2 }, { type: 'eliminated', faction: 0, id: 1 }];
    if (t === 50) more.deposits = [[5, 5, 40]];
    let u = t < 20 ? units : turned;
    if (t >= 30) u = u.filter((r) => r[0] !== 6);
    if (t >= 40) u = u.filter((r) => r[0] !== 4);
    if (t >= 259) u = u.filter((r) => r[0] !== 1);
    lines.push(tickLine(t, u, more));
    if (t % 50 === 49) lines.push({ k: 'hash', t: t + 1, h: 'x' });
  }
  lines.push({ k: 'end', tick: 260, ranking: [1, 2, 0], places: [2, 0, 0] });

  it('are placed line by line as a reading of the lines so far would place them', () => {
    const kinds = new Set(whole(lines).timeline.map((e: { kind: string }) => e.kind));
    for (const k of ['wake', 'contact', 'baseHit', 'seized', 'reflashed', 'destroyed', 'delivered', 'eliminated']) expect(kinds, k).toContain(k);
    let checked = 0;
    const end = grown(lines, batches(lines, 1), (done, pic) => {
      const prefix = lines.slice(0, done);
      if (!prefix.some((l) => l.k === 'tick')) return;
      expect(pic(), `after ${done} lines`).toEqual(whole(prefix));
      checked++;
    });
    expect(checked).toBeGreaterThan(250);
    expect(end).toEqual(whole(lines));
  });

  it('a burst still going on is one event that grows, and is filed at its first shot when it ends', () => {
    const model = new ReplayModel(emptyReplay(tinyHeader)), timeline = new TimelineBuilder(model);
    const upTo = (t: number) => { const rest = lines.slice(1), i = rest.findIndex((l) => l.k === 'tick' && l.t === t); model.append(rest.slice(model.replay.designs.length + model.replay.wakes.length + model.replay.cmds.length + model.replay.ticks.length + model.replay.hashes.length, i + 1)); return timeline.update(); };
    const hits = () => timeline.events().filter((e) => e.kind === 'baseHit').map((e) => [e.frame, e.endFrame, e.shots]);
    expect(upTo(11)).toBe(true);
    expect(hits()).toEqual([[10, 11, 2]]);
    upTo(13);
    expect(hits()).toEqual([[10, 13, 4]]);
    upTo(60); // within BURST_GAP of the last shot: the same burst
    expect(hits()).toEqual([[10, 60, 5]]);
    upTo(200); // long quiet: it ended, and a later shot starts another
    expect(hits()).toEqual([[10, 60, 5]]);
    upTo(230);
    expect(hits()).toEqual([[10, 60, 5], [230, 230, 1]]);
    expect(timeline.update()).toBe(false);
    expect(timeline.events().map((e) => e.index)).toEqual(timeline.events().map((_e, i) => i));
  });

  it('a wake-up waits at the last frame until its tick is recorded', () => {
    const model = new ReplayModel(emptyReplay(tinyHeader)), timeline = new TimelineBuilder(model);
    const rest = lines.slice(1), at = rest.findIndex((l) => l.k === 'wake' && l.tick === 100);
    model.append(rest.slice(0, at + 2)); // two of the three factions' wake-ups at tick 100; tick 100 itself not yet
    timeline.update();
    const wakes = () => timeline.events().filter((e) => e.kind === 'wake').map((e) => [e.frame, e.faction]);
    expect(wakes().slice(-2)).toEqual([[99, 0], [99, 1]]);
    model.append(rest.slice(at + 2, at + 5)); // the third, the commands, and tick 100
    timeline.update();
    expect(wakes().slice(-3)).toEqual([[100, 0], [100, 1], [100, 2]]);
  });

  it('a feed whose wake-ups arrive out of tick order is read again as a whole', () => {
    const replay = emptyReplay(tinyHeader), feed = new AgentFeed(replay);
    expect(feed.update()).toBe(false);
    addLine(replay, wakeLine(100, 0)); addLine(replay, wakeLine(100, 1, { dms: [{ to: 0, text: 'x' }] }));
    expect(feed.update()).toBe(true);
    addLine(replay, wakeLine(0, 1, { dms: [{ to: 0, text: 'first' }] })); addLine(replay, wakeLine(200, 0));
    feed.update();
    const sorted = new AgentFeed(replayFromLines([tinyHeader, wakeLine(0, 1, { dms: [{ to: 0, text: 'first' }] }), wakeLine(100, 0), wakeLine(100, 1, { dms: [{ to: 0, text: 'x' }] }), wakeLine(200, 0)]));
    expect(JSON.parse(JSON.stringify([feed.wakes(0), feed.wakes(1), feed.dms]))).toEqual(JSON.parse(JSON.stringify([sorted.wakes(0), sorted.wakes(1), sorted.dms])));
    expect(feed.wakes(0)[0].dmsReceived.map((d) => d.text)).toEqual(['first']);
    expect(feed.wakes(0)[1].dmsReceived.map((d) => d.text)).toEqual(['x']);
  });
});

describe('reading lines', () => {
  it('refuses a second header, an unknown line and a version it does not read', () => {
    const r = emptyReplay(tinyHeader);
    expect(() => addLine(r, tinyHeader)).toThrow(/second header/);
    expect(() => addLine(r, { k: 'mystery' } as unknown as ReplayLine)).toThrow(/unknown line kind/);
    expect(() => addLine(r, null as unknown as ReplayLine)).toThrow(/unknown line kind/);
    expect(() => emptyReplay({ ...tinyHeader, version: REPLAY_VERSION + 1 })).toThrow(/reads versions \d+ to \d+$/);
    expect(() => replayFromLines([])).toThrow(/no header/);
    expect(replayFromLines([tickLine(0, []), tinyHeader]).ticks).toHaveLength(1);
  });
});

describe('re-simulation of a match in progress', () => {
  it('checks every hash and answers as a whole-file engine does, when the lines come one at a time', () => {
    for (const lines of [agents, lateDesign, scripted.slice(0, scripted.findIndex((l) => l.k === 'tick' && l.t === 700))]) {
      const full = new Resim(replayFromLines(lines));
      const live = new Resim(emptyReplay(header(lines)));
      expect(live.length).toBe(0);
      for (const b of batches(lines, 1)) {
        live.append(resimPart(b));
        live.seekTick(live.length); // as the background check does: always up with the newest tick, so every hash arrives late
      }
      const want = full.verifyAll(), got = live.status();
      expect(got.length).toBe(want.length);
      expect(got.hashes).toBe(want.hashes);
      expect(got.checked).toBe(want.checked);
      expect(got.checked).toBeGreaterThan(2);
      expect(got.mismatches).toEqual([]);
      // Snapshots taken before a later design arrived are still good: going back uses them.
      if (lines === lateDesign) expect(lines.findIndex((l) => l.k === 'design' && l.name === 'digger')).toBeGreaterThan(lines.findIndex((x) => x.k === 'tick' && x.t === 250));
      const unit = full.seekTick(150).state.units.find((u) => u.kind === 'bot')!.id;
      for (const frame of [149, 5, full.length - 1, 320]) {
        expect(live.inspect(frame, unit)).toEqual(full.inspect(frame, unit));
        expect(live.factionView(frame, 1)).toEqual(full.factionView(frame, 1));
      }
      expect(live.status().snapshotProblem).toBeNull();
      expect(live.status().snapshots).toBeGreaterThan(2);
    }
  });

  it('checks a hash that arrives after the run has passed its tick, the next time it stands there', () => {
    const lines = agents, live = new Resim(emptyReplay(header(lines)));
    const first = lines.find((l) => l.k === 'hash')! as Extract<ReplayLine, { k: 'hash' }>;
    const rest = lines.filter((l) => l.k !== 'header' && l !== first);
    live.append(resimPart(rest));
    live.seekTick(live.length);
    const before = live.status();
    live.append(resimPart([{ ...first, h: 'not the hash' }]));
    live.append(resimPart([{ ...first, h: 'said twice' }])); // a line that comes twice counts once
    expect(live.status().checked).toBe(before.checked);
    live.seekTick(0);
    live.seekTick(first.t + 3);
    expect(live.status().checked).toBe(before.checked + 1);
    expect(live.status().mismatches).toEqual([expect.objectContaining({ tick: first.t, want: 'said twice' })]);
  });

  it('refuses lines that could not have come in file order', () => {
    const lines = agents, live = new Resim(emptyReplay(header(lines)));
    const designs = lines.filter((l) => l.k === 'design');
    expect(() => live.append(resimPart([designs[1]]))).toThrow(/design 1 arrived when design 0 was expected/);
    live.append(resimPart(lines.filter((l) => l.k !== 'header')));
    live.seekTick(50);
    expect(() => live.append({ designs: [], hashes: [], ticks: 0, cmds: [{ k: 'cmd', tick: 10, commands: [] }] })).toThrow(/after it was run/);
  });

  it('is fed through the viewer\'s protocol, in the page or in a worker', async () => {
    const lines = agents, cut = batches(lines, 50);
    const model = new ReplayModel(emptyReplay(header(lines)));
    model.append(cut[0]);
    const local = new LocalResim(model.replay);
    const reports: number[] = [];
    local.onStatus((s) => reports.push(s.length));
    for (const b of cut.slice(1)) { model.append(b); local.append(resimPart(b)); }
    expect(local.status()!.length).toBe(model.length);
    expect(reports[reports.length - 1]).toBe(model.length);
    expect((await local.factionView(model.length - 1, 0)).frame).toBe(model.length - 1);
    // The worker's side of the same: an append request is answered with the status.
    const engine = new Resim(emptyReplay(header(lines)));
    const r = handle(engine, { id: 4, op: 'append', part: resimPart(lines) });
    expect(r).toMatchObject({ kind: 'result', id: 4, ok: true, value: { length: model.length } });
    expect(handle(engine, { id: 5, op: 'append', part: resimPart([lines.find((l) => l.k === 'design')!]) })).toMatchObject({ ok: false });
  });
});

describe('the recorded-replay source', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('turns a replay into the events a runner would send: prep, batches that end on a tick, done', () => {
    const events = replayEvents(agents, 25);
    expect(events.map((e) => e.seq)).toEqual(events.map((_e, i) => i + 1)); // counted from 1, as the runner counts
    expect(events[0]).toMatchObject({ type: 'status', phase: 'prep', tick: 0, tickCap: header(agents).rules.tickCap });
    expect(events[events.length - 1]).toMatchObject({ type: 'status', phase: 'done', tick: 400 });
    const sent = events.flatMap((e) => (e.type === 'lines' ? e.lines : []));
    expect(sent).toEqual(agents);
    const lineEvents = events.filter((e) => e.type === 'lines') as Extract<RunnerEvent, { type: 'lines' }>[];
    expect(lineEvents.length).toBe(16);
    for (const e of lineEvents) expect(e.lines.filter((l) => l.k === 'tick')).toHaveLength(25);
    for (const e of lineEvents.slice(1)) expect(['tick', 'wake', 'cmd', 'design']).toContain(e.lines[0].k);
    const statuses = events.filter((e) => e.type === 'status') as Extract<RunnerEvent, { type: 'status' }>[];
    expect(statuses.map((s) => s.tick)).toEqual([0, ...lineEvents.map((_e, i) => (i + 1) * 25), 400]);
    expect(statuses[statuses.length - 1].spend.map((s) => s.name)).toEqual(header(agents).factions.map((f) => f.name));
  });

  it('feeds a session at the chosen rate; the session ends as the file read whole', () => {
    vi.useFakeTimers();
    const source = new DevSource(agents, { rate: 100, batch: 20, prepMs: 500, holdAt: 200 });
    const ready: number[] = [];
    let changes = 0;
    const session = new LiveSession(source, { onReady: (s) => ready.push(s.model!.length), onChange: () => changes++ });
    expect(session.state.phase).toBe('connecting');
    vi.advanceTimersByTime(1);
    expect(session.state).toMatchObject({ phase: 'prep', connected: true });
    expect(session.model).toBeNull();
    vi.advanceTimersByTime(499);
    expect(ready).toEqual([20]);
    expect(session.state).toMatchObject({ phase: 'running', tick: 20 });
    vi.advanceTimersByTime(200); // a batch of 20 ticks every 200 ms
    expect(session.model!.length).toBe(40);
    vi.advanceTimersByTime(5000);
    expect(session.model!.length).toBe(200); // held
    expect(source.held).toBe(true);
    source.resume(); source.resume();
    expect(session.model!.length).toBe(220);
    source.pause();
    vi.advanceTimersByTime(5000);
    expect(session.model!.length).toBe(220);
    source.resume();
    vi.advanceTimersByTime(5000);
    expect(source.finished).toBe(true);
    expect(session.state).toMatchObject({ phase: 'done', tick: 400, error: null });
    expect(changes).toBeGreaterThan(20);
    expect(session.lastAppend.lines).toBeGreaterThan(0);
    expect(picture(session.model!, session.timeline!.events(), session.feed!)).toEqual(whole(agents));
    expect(ready).toEqual([20]);
    session.close();
  });

  it('by hand: says prep and then sends only what it is told to, with no timers', () => {
    vi.useFakeTimers();
    const source = new DevSource(agents, { rate: 100, batch: 20, byHand: true });
    const phases: string[] = [];
    source.onStatus((s) => phases.push(s.phase));
    const session = new LiveSession(source);
    vi.advanceTimersByTime(60_000);
    expect(phases).toEqual(['prep']);
    expect(session.model).toBeNull();
    expect(source.send()).toBe(1);
    expect(session.model!.length).toBe(20);
    expect(source.send(4)).toBe(4);
    vi.advanceTimersByTime(60_000);
    expect(session.model!.length).toBe(100);
    expect(session.state.phase).toBe('running');
    // Asked for more than there is: the rest, and the word that the match is over.
    const left = Math.ceil((whole(agents).length - 100) / 20);
    expect(source.send(1000)).toBe(left);
    expect(source.finished).toBe(true);
    expect(session.state.phase).toBe('done');
    expect(phases[phases.length - 1]).toBe('done');
    expect(source.send()).toBe(0);
    expect(picture(session.model!, session.timeline!.events(), session.feed!)).toEqual(whole(agents));
    session.close();
  });

  it('joined late: catching up while the history arrives, at the live edge once its lines reach the runner\'s tick', () => {
    vi.useFakeTimers();
    const source = new DevSource(agents, { rate: 100, batch: 20, byHand: true, join: 200 });
    const session = new LiveSession(source);
    vi.advanceTimersByTime(0);
    expect(session.model!.length).toBe(20); // the first of the history, sent at once; no prep
    expect(session.state).toMatchObject({ phase: 'connecting', catchingUp: true });
    const c = new Controller(session.model!.length, { x: 0, y: 0, zoom: 1 }, 2);
    c.handClock = true;
    session.attach(c);
    c.follow(true);
    expect(source.send(4)).toBe(4);
    c.pass(16);
    expect([c.state.tick, c.live!.catchingUp]).toEqual([99, true]); // waits at the newest tick, not playing through
    expect(source.send(5)).toBe(5); // the rest of the history and the status after it
    expect(c.live).toMatchObject({ phase: 'running', tick: 200, catchingUp: false, following: true });
    expect(c.state.tick).toBe(199);
    expect(liveText(c.live!).detail).toMatch(/^running · tick 200/);
    // A status that leaves the lines well behind (a reconnection that has yet to fill a gap) is catching up again.
    expect(liveText({ ...c.live!, catchingUp: true })).toEqual({ head: 'LIVE', detail: 'catching up…' });
    session.close();
  });

  it('stops when closed', () => {
    vi.useFakeTimers();
    const source = new DevSource(agents, { prepMs: 0 });
    const session = new LiveSession(source);
    vi.advanceTimersByTime(250);
    const n = session.model!.length;
    expect(n).toBeGreaterThan(0);
    session.close();
    vi.advanceTimersByTime(5000);
    expect(session.model!.length).toBe(n);
  });
});

/** A stand-in for the browser's WebSocket that the test drives by hand. */
class FakeSocket implements SocketLike {
  static made: FakeSocket[] = [];
  onopen: ((e: unknown) => void) | null = null; onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null; onerror: ((e: unknown) => void) | null = null;
  closed = false;
  constructor(readonly url: string) { FakeSocket.made.push(this); }
  open(): void { this.onopen?.({}); }
  send(e: unknown): void { this.onmessage?.({ data: typeof e === 'string' ? e : JSON.stringify(e) }); }
  drop(): void { this.onerror?.({}); this.onclose?.({}); }
  close(): void { this.closed = true; }
}

describe('the WebSocket source', () => {
  afterEach(() => { vi.useRealTimers(); FakeSocket.made = []; });
  const connect = (url: string) => new FakeSocket(url);
  const last = () => FakeSocket.made[FakeSocket.made.length - 1];

  it('delivers each line once across a dropped connection, resuming from the last sequence number', () => {
    vi.useFakeTimers();
    const events = replayEvents(agents, 100);
    const source = new SocketSource('ws://host/api/matches/abc/live', { connect, retryMs: 100 });
    const got: ReplayLine[] = [], errors: string[] = [], ups: boolean[] = [];
    source.onLines((l) => got.push(...l));
    source.onError((m, fatal) => errors.push(`${m}${fatal ? ' (fatal)' : ''}`));
    source.onConnection((up) => ups.push(up));
    const session = new LiveSession(source);
    expect(FakeSocket.made).toHaveLength(0);
    vi.advanceTimersByTime(0);
    expect(last().url).toBe('ws://host/api/matches/abc/live');
    last().open();
    expect(session.state.connected).toBe(true);
    for (const e of events.slice(0, 4)) last().send(e);
    last().send('not json'); last().send('null'); last().send({ seq: 3, type: 'lines', lines: [{ k: 'tick' }] }); // noise and a repeat
    expect(source.seq).toBe(4);
    last().drop();
    expect(session.state).toMatchObject({ connected: false, error: 'the connection was lost; trying again', phase: 'running' });
    vi.advanceTimersByTime(99);
    expect(FakeSocket.made).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(last().url).toBe('ws://host/api/matches/abc/live?from=5'); // the first one wanted, as the server reads it
    last().drop(); // never opened: wait twice as long
    vi.advanceTimersByTime(199);
    expect(FakeSocket.made).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.made).toHaveLength(3);
    last().open();
    expect(session.state).toMatchObject({ connected: true, error: null });
    // A server that starts again from the beginning, or from the number asked for, or after it: all the same here.
    for (const e of events) last().send(e);
    expect(got).toEqual(agents);
    expect(session.state.phase).toBe('done');
    expect(last().closed).toBe(true); // done: no more is wanted
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.made).toHaveLength(3);
    expect(errors).toEqual(['the connection was lost; trying again', 'could not connect; trying again']);
    expect(ups).toEqual([true, false, true]);
    expect(picture(session.model!, session.timeline!.events(), session.feed!)).toEqual(whole(agents));
  });

  it('fills a gap from the replay so far, then carries on with the stream, each line once', async () => {
    const events = replayEvents(agents, 100);
    const lineEvents = events.filter((e) => e.type === 'lines');
    // The server has let go of everything before the third batch of lines.
    const from = lineEvents[2].seq, line = lineEvents[0].lines.length + lineEvents[1].lines.length;
    const asked: string[] = [];
    let give!: (bytes: Uint8Array) => void;
    const fetchReplay = (url: string) => { asked.push(url); return new Promise<Uint8Array>((ok) => { give = ok; }); };
    const source = new SocketSource('ws://host/api/matches/abc/live', { connect, retryMs: 100, fetchReplay });
    const got: ReplayLine[] = [];
    source.onLines((l) => got.push(...l));
    const session = new LiveSession(source);
    await new Promise((ok) => setTimeout(ok, 5));
    last().open();
    last().send({ type: 'gap', from, line, replayUrl: '/api/matches/abc/replay' });
    const rest = events.filter((e) => e.seq >= from);
    for (const e of rest.slice(0, 3)) last().send(e); // these arrive while the replay is being fetched
    expect(asked).toEqual(['/api/matches/abc/replay']);
    expect(got).toEqual([]);
    // The replay so far has more than the gap needs (the runner is ahead of the stream): only the missing lines are used.
    give(new TextEncoder().encode(agents.slice(0, line + 40).map((l) => JSON.stringify(l)).join('\n')));
    await new Promise((ok) => setTimeout(ok, 5));
    expect(got).toEqual(agents.slice(0, line + rest.slice(0, 3).flatMap((e) => (e.type === 'lines' ? e.lines : [])).length));
    for (const e of rest.slice(3)) last().send(e);
    expect(got).toEqual(agents);
    expect(session.state.phase).toBe('done');
    expect(picture(session.model!, session.timeline!.events(), session.feed!)).toEqual(whole(agents));

    // A replay that cannot be had: said plainly, and nothing more comes.
    const errors: string[] = [];
    const broken = new SocketSource('ws://host/live', { connect, fetchReplay: async () => { throw new Error('503'); } });
    broken.onError((m, fatal) => errors.push(`${m}${fatal ? ' (fatal)' : ''}`));
    await new Promise((ok) => setTimeout(ok, 5));
    last().open();
    last().send({ type: 'gap', from: 9, line: 500, replayUrl: '/r' });
    await new Promise((ok) => setTimeout(ok, 5));
    expect(errors).toEqual(['the earlier part of this match could not be loaded; reload the page to try again (fatal)']);
    expect(last().closed).toBe(true);
  });

  it('a late joiner to a match that is waiting on a model learns its phase from a status older than the lines kept', async () => {
    const events = replayEvents(agents, 100);
    const lineEvents = events.filter((e) => e.type === 'lines');
    // The runner's last word was a status; since then it has sent three batches of lines and is waiting on a model.
    // The server keeps the latest status and the last two batches.
    const status = { ...events.find((e) => e.type === 'status' && e.phase === 'running')!, seq: lineEvents[0].seq - 1 };
    const kept = lineEvents.slice(1, 3), line = lineEvents[0].lines.length;
    const source = new SocketSource('ws://host/live', { connect, fetchReplay: async () => new TextEncoder().encode(agents.slice(0, line).map((l) => JSON.stringify(l)).join('\n')) });
    const session = new LiveSession(source);
    await new Promise((ok) => setTimeout(ok, 5));
    last().open();
    last().send({ type: 'gap', from: kept[0].seq, line, replayUrl: '/r' });
    for (const e of [status, ...kept]) last().send(e);
    await new Promise((ok) => setTimeout(ok, 5));
    expect(session.model!.replay.ticks.length).toBe(300);
    expect(session.state).toMatchObject({ phase: 'running', connected: true });
    // The same status again, or an older one, changes nothing; nor is a line taken twice.
    last().send({ ...status, phase: 'prep', seq: status.seq - 1 });
    last().send(kept[1]);
    expect(session.state.phase).toBe('running');
    expect(session.model!.replay.ticks.length).toBe(300);
    source.close();
  });

  it('passes on the runner\'s error and its failed status, and gives up when told to', () => {
    vi.useFakeTimers();
    const source = new SocketSource('ws://host/live?x=1', { connect, retryMs: 10, giveUpAfter: 2 });
    const session = new LiveSession(source);
    vi.advanceTimersByTime(0);
    last().open();
    const usage = { calls: 1, input: 1, cacheRead: 0, cacheWrite: 0, output: 1 };
    last().send({ seq: 1, type: 'status', phase: 'prep', tick: 0, tickCap: 900, spend: [{ name: 'red', model: 'm', usage, usd: 0.5 }, { name: 'blue', model: 'x', usage, usd: null }], spendUsd: 0.5 });
    expect(session.state).toMatchObject({ phase: 'prep', tickCap: 900, spend: [0.5, null] });
    last().send({ seq: 2, type: 'error', message: 'a warning', fatal: false });
    last().send({ seq: 3, type: 'status', phase: 'failed', tick: 0, tickCap: 900, spend: [], spendUsd: 0, message: 'the model endpoint refused the key' });
    expect(session.state).toMatchObject({ phase: 'failed', error: 'the model endpoint refused the key' });
    expect(last().closed).toBe(true);
    expect(liveText(session.state)).toEqual({ head: 'FAILED', detail: 'the model endpoint refused the key' });

    const fatal: boolean[] = [];
    const never = new SocketSource('ws://host/live?x=1', { connect: (u) => { if (fatal.length) throw new Error('refused'); return connect(u); }, retryMs: 10, giveUpAfter: 2 });
    never.onError((_m, f) => fatal.push(f));
    vi.advanceTimersByTime(0);
    last().send({ seq: 7, type: 'status', phase: 'running', tick: 1, tickCap: 2, spend: [], spendUsd: 0 });
    last().drop();
    vi.advanceTimersByTime(10);
    expect(fatal).toEqual([false, true]);
    vi.advanceTimersByTime(10_000);
    expect(fatal).toHaveLength(2);
    never.close();
  });

  it('says how a live match stands in words', () => {
    const base = { tick: 120, tickCap: 6000, spend: [0.25, null, 12.5], following: true, error: null, connected: true };
    expect(liveText({ ...base, phase: 'connecting' })).toEqual({ head: 'LIVE', detail: 'connecting…' });
    expect(liveText({ ...base, phase: 'prep' }).detail).toMatch(/^prep: .* · spent \$13$/);
    expect(liveText({ ...base, phase: 'running' })).toEqual({ head: 'LIVE', detail: 'running · tick 120 / 6000 · spent $13' });
    expect(liveText({ ...base, phase: 'running', connected: false, spend: [] }).detail).toBe('reconnecting… · tick 120 / 6000');
    expect(liveText({ ...base, phase: 'done', spend: [0.1], tickCap: 0 })).toEqual({ head: 'ENDED', detail: 'tick 120 · spent $0.10' });
    expect(liveText({ ...base, phase: 'failed' }).detail).toBe('the match failed');
  });

  it('says how the commentary of a match that is over stands', () => {
    const base = { tick: 120, tickCap: 120, spend: [0], following: false, error: null, connected: true };
    const c = { state: 'running' as const, model: 'm', round: 0, toolCalls: 0, outputTokens: 0, notes: 0, shots: 0, usd: 0 };
    expect(liveText({ ...base, phase: 'commentary', commentary: c })).toEqual({ head: 'COMMENTARY', detail: 'the match is over; the commentator is studying it · 0 notes, 0 shots' });
    expect(liveText({ ...base, phase: 'commentary', commentary: { ...c, round: 2, notes: 1, shots: 3, usd: 0.5 } }).detail).toBe('the match is over; the commentator is studying it · 1 note, 3 shots · spent $0.50');
    expect(liveText({ ...base, phase: 'commentary', connected: false, commentary: null }).detail).toBe('reconnecting… · starting');
    expect(liveText({ ...base, phase: 'done', commentary: { ...c, state: 'done', notes: 2, shots: 1, finished: true } }).detail).toBe('tick 120 / 120 · commentary: 2 notes, 1 shot');
    expect(liveText({ ...base, phase: 'done', commentary: { ...c, state: 'done', notes: 2, shots: 0, finished: false } }).detail).toBe('tick 120 / 120 · commentary: 2 notes, 0 shots (cut short)');
    expect(liveText({ ...base, phase: 'done', commentary: { ...c, state: 'failed', message: 'the spending limit was reached, before a note or a shot was written' } }).detail).toBe('tick 120 / 120 · no commentary: the spending limit was reached, before a note or a shot was written');
    expect(liveText({ ...base, phase: 'done', commentary: { ...c, state: 'failed' } }).detail).toBe('tick 120 / 120 · no commentary: it failed');
  });

  it('once the commentary has begun no more ticks are waited for, and the source hands its state on', () => {
    const ctl = new Controller(100, { x: 0, y: 0, zoom: 1 }, 2);
    ctl.setLive({ phase: 'running', tick: 99, tickCap: 100, connected: true });
    ctl.follow(true);
    expect(ctl.live!.following).toBe(true);
    ctl.setLive({ phase: 'commentary' });
    ctl.follow(false);
    ctl.follow(true); // no more than going to the last tick now
    expect([ctl.live!.following, ctl.state.tick, ctl.state.playing]).toEqual([false, 99, false]);
  });
});

describe('following', () => {
  const live = (length: number) => { const c = new Controller(length, { x: 0, y: 0, zoom: 1 }, 2); c.setLive({ phase: 'running', connected: true }); return c; };

  it('with the clock in hand, drawn frames move nothing and `pass` does', () => {
    const c = live(101);
    c.handClock = true;
    c.follow(true);
    for (let i = 0; i < 100; i++) c.advance(16);
    expect([c.state.tick, c.time]).toEqual([0, 0]);
    c.pass(100); // 100 ticks behind: catching up at 50 ticks a second
    expect(c.state.tick).toBe(5);
  });

  it('plays through each batch to the newest tick and waits there', () => {
    const c = live(1);
    c.follow(true);
    expect(c.live).toMatchObject({ following: true, phase: 'running' });
    expect(c.state.playing).toBe(true);
    c.advance(1000);
    expect(c.state.tick).toBe(0); // nothing newer yet: it waits, still following
    expect(c.state.playing).toBe(true);
    c.setLength(101);
    const seen: number[] = [];
    for (let i = 0; i < 400 && c.state.tick < 100; i++) { c.advance(16); seen.push(c.state.tick); }
    // Smoothly: never a jump of more than a few ticks a frame, and there within a few seconds.
    expect(Math.max(...seen.map((t, i) => t - (seen[i - 1] ?? 0)))).toBeLessThanOrEqual(2);
    expect(seen.length).toBeGreaterThan(60);
    expect(seen.length * 16).toBeLessThan(8000);
    expect(c.state.tick).toBe(100);
    expect(c.live!.following).toBe(true);
    // Never slower than normal speed: ten ticks behind takes at most a second.
    c.setLength(111);
    for (let i = 0; i < 63; i++) c.advance(16);
    expect(c.state.tick).toBe(110);
  });

  it('stops when the user goes somewhere else, and starts again on request', () => {
    const c = live(500);
    c.follow(true);
    c.goTo(100); // the scrub bar
    expect(c.live!.following).toBe(false);
    expect(c.state.playing).toBe(false);
    c.setLength(600);
    c.advance(1000);
    expect(c.state.tick).toBe(100);
    c.follow(true);
    expect(c.live!.following).toBe(true);
    c.step(-1);
    expect(c.live!.following).toBe(false);
    c.follow(true); c.pause();
    expect(c.live!.following).toBe(false);
    c.follow(true); c.jumpToEvent({ index: 0, kind: 'wake', frame: 5, faction: 0, text: '' });
    expect(c.live!.following).toBe(false);
    c.follow(true); c.showAgent(0, 7);
    expect(c.live!.following).toBe(false);
    c.follow(true); c.follow(false);
    expect(c.state).toMatchObject({ playing: false });
    expect(c.time).toBe(c.state.tick);
    c.follow(false);
    expect(c.live!.following).toBe(false);
  });

  it('ordinary playback that reaches the newest tick turns into following; play at the newest tick follows', () => {
    const c = live(50);
    c.goTo(40);
    c.setSpeed(4);
    c.play();
    expect(c.live!.following).toBe(false);
    c.advance(1000);
    expect(c.state.tick).toBe(49);
    expect(c.live!.following).toBe(true);
    expect(c.state.playing).toBe(true);
    c.pause();
    c.play(); // at the newest tick: follow, not back to the start
    expect(c.state.tick).toBe(49);
    expect(c.live!.following).toBe(true);
  });

  it('once the match is done it plays to the end and is the plain explorer', () => {
    const c = live(100);
    c.follow(true);
    c.setLength(200);
    c.setLive({ phase: 'done' });
    expect(c.live!.following).toBe(true); // still playing through the last batch
    for (let i = 0; i < 2000 && c.state.playing; i++) c.advance(16);
    expect(c.state).toMatchObject({ tick: 199, playing: false });
    expect(c.live).toMatchObject({ phase: 'done', following: false });
    c.goTo(10);
    c.follow(true); // now only "go to the end"
    expect(c.state).toMatchObject({ tick: 199, playing: false });
    expect(c.live!.following).toBe(false);
    c.play(); // and play starts again from the beginning, as for any replay
    expect(c.state.tick).toBe(0);
    c.advance(TICKS_PER_SECOND * 100 * 20);
    expect(c.state).toMatchObject({ tick: 199, playing: false });
    // A replay from a file has no live state; follow is "go to the end" there too.
    const file = new Controller(30, { x: 0, y: 0, zoom: 1 });
    file.follow(true);
    expect(file.live).toBeNull();
    expect(file.state.tick).toBe(29);
    file.follow(false);
    file.setLength(30);
  });

  it('a session keeps an attached controller and re-simulation in step, so the inspector works mid-match', async () => {
    vi.useFakeTimers();
    const source = new DevSource(agents, { rate: 100, batch: 10, prepMs: 0, holdAt: 180 });
    let ctl: Controller | undefined, resim: LocalResim | undefined;
    const session = new LiveSession(source, { onReady: (s) => {
      ctl = new Controller(s.model!.length, { x: 0, y: 0, zoom: 1 }, s.model!.factions.length);
      resim = new LocalResim(s.model!.replay);
      ctl.attachResim(resim);
      s.attach(ctl, resim);
      ctl.follow(true);
    } });
    vi.advanceTimersByTime(60_000);
    vi.useRealTimers();
    expect(ctl!.length).toBe(180);
    expect(ctl!.live).toMatchObject({ phase: 'running', tick: 180, following: true, connected: true });
    expect(session.state).toEqual(ctl!.live);
    expect(ctl!.events().length).toBe(session.timeline!.events().length);
    ctl!.advance(60_000);
    expect(ctl!.state.tick).toBe(179);
    const unit = session.model!.units(179).find((u) => u.kind === 'bot')!;
    const seen = await ctl!.inspect(unit.id);
    expect(seen).toMatchObject({ frame: 179, id: unit.id, state: 'unit' });
    expect((await ctl!.factionView(0))!.frame).toBe(179);
    source.resume();
    vi.useFakeTimers();
    source.pause(); source.resume();
    vi.advanceTimersByTime(60_000);
    expect(ctl!.length).toBe(400);
    expect(ctl!.live).toMatchObject({ phase: 'done', following: true });
    expect(resim!.status()!.length).toBe(400);
    expect((await ctl!.inspect(unit.id, 399))!.frame).toBe(399);
    expect(resim!.engine.verifyAll()).toMatchObject({ mismatches: [], checked: resim!.status()!.hashes });
  });
});

describe('the aftermath of a finished match', () => {
  it('counts on from when playback reaches the end, and stops counting anywhere else', () => {
    const c = new Controller(50, { x: 0, y: 0, zoom: 1 }, 2);
    c.handClock = true;
    c.goTo(40); c.setSpeed(1); c.play();
    c.pass(500); // five ticks
    expect([c.state.tick, c.aftermath]).toEqual([45, 0]);
    c.pass(1000); // reaches tick 49 and stops there
    expect([c.state.tick, c.state.playing, c.aftermath]).toEqual([49, false, 0]);
    c.pass(300); c.pass(200);
    expect(c.aftermath).toBe(500);
    c.pass(AFTERMATH_MS * 2);
    expect(c.aftermath).toBe(AFTERMATH_MS);
    c.goTo(49);
    expect(c.aftermath).toBe(0);
    c.pass(300); // put at the end, not played into it: nothing to play on
    expect(c.aftermath).toBe(0);
  });

  it('is what a cut says it is, when a cut sets it', () => {
    const c = new Controller(50, { x: 0, y: 0, zoom: 1 }, 2);
    c.handClock = true;
    c.goTo(45); c.play(); c.pass(1000);
    c.pass(200);
    expect(c.aftermath).toBe(200);
    c.setAftermath(1234);
    c.pass(500);
    expect(c.aftermath).toBe(1234);
  });
});
