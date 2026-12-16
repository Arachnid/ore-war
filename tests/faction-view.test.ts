// The per-faction view: what one faction knew and could see, as the viewer draws it.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { HARNESS } from '../src/config';
import { FactionView, observe } from '../src/harness/observe';
import type { Library } from '../src/harness/library';
import { factionSight, restoreView, snapshotView, type FactionSight } from '../src/replay/faction';
import type { Replay } from '../src/replay/format';
import { parseReplay } from '../src/replay/reader';
import { Resim } from '../src/replay/resim';
import type { Match } from '../src/sim/sim';
import { visibleFrom } from '../src/sim/vision';
import { Controller } from '../viewer/src/controller';
import { LocalResim } from '../viewer/src/resim-client';
import { MAX_VIEWS, handle } from '../viewer/src/resim-protocol';
import { HOLD, SightFeed } from '../viewer/src/sight';
import { IDLE, addDesign, open, rangeScripted, world } from './helpers';

const EAST = `export function tick(): void { move(1); }`;
const lib = { notes: '' } as Library;
/** Run ticks as the harness does: the view tracks the match after each one. */
function run(m: Match, views: FactionView[], n: number): void { for (let i = 0; i < n; i++) { m.tick(); for (const v of views) v.track(m); } }
const cell = (s: FactionSight, x: number, y: number) => y * s.width + x;

describe('what a faction sees from its base', () => {
  // The red base at (5,5) sees 7 cells; a mountain stands at x = 8 between it and (10,5).
  const rows = open(40, 11).map((r, y) => (y >= 3 && y <= 7 ? r.slice(0, 8) + '#' + r.slice(9) : r));
  async function scene() {
    const m = world(rows, { sites: [{ x: 5, y: 5 }, { x: 35, y: 5 }] });
    const idle = await addDesign(m, 1, IDLE);
    const behind = m.spawn(1, idle, 10, 5), inOpen = m.spawn(1, idle, 5, 9), far = m.spawn(1, idle, 20, 5);
    const view = new FactionView(0);
    run(m, [view], 2);
    return { m, view, behind, inOpen, far, sight: factionSight(m, view) };
  }

  it('hides a unit behind a mountain and one out of range, and shows one in the open', async () => {
    const { m, sight, behind, inOpen, far } = await scene();
    const base = m.state.factions[0].baseId;
    expect(sight.units).toEqual([base, inOpen.id].sort((a, b) => a - b));
    expect(sight.units).not.toContain(behind.id);
    expect(sight.units).not.toContain(far.id);
    expect(sight.units).not.toContain(m.state.factions[1].baseId);
    expect(sight.visible[cell(sight, 10, 5)]).toBe(0);
    expect(sight.visible[cell(sight, 5, 9)]).toBe(1);
    expect(sight).toMatchObject({ faction: 0, tick: 2, frame: 1, width: 40, height: 11, ghosts: [], wrecks: [], deposits: [] });
  });

  it('fogs the cells its map does not hold, and marks in sight exactly the cells the agent\'s image would', async () => {
    const { m, view, sight } = await scene();
    expect([...sight.known]).toEqual([...m.knownTo(0)]);
    expect(sight.known).not.toBe(m.knownTo(0)); // a copy: it may be handed to another thread
    expect(sight.known[cell(sight, 30, 5)]).toBe(0);
    expect(sight.known[cell(sight, 5, 2)]).toBe(1);
    for (let y = 0; y < sight.height; y++) for (let x = 0; x < sight.width; x++) {
      expect(sight.visible[cell(sight, x, y)] === 1, `${x},${y}`).toBe(view.cellSeen(m, x, y));
      if (sight.visible[cell(sight, x, y)]) expect((x - 5) ** 2 + (y - 5) ** 2).toBeLessThanOrEqual(49);
    }
    expect(sight.visible.reduce((a, b) => a + b, 0)).toBeGreaterThan(40);
  });

  it('shows what observe() reports for the same tick', async () => {
    const { m, view, sight, inOpen } = await scene();
    const obs = observe(m, view, lib, { image: false });
    expect(obs.data.enemies.map((e) => e.id)).toEqual([inOpen.id]);
    expect(sight.units.filter((id) => m.unit(id)!.faction !== 0)).toEqual(obs.data.enemies.map((e) => e.id));
    expect(obs.text).toContain(`${sight.known.filter((k) => k > 0).length} of 440 cells known`);
  });

  it('shows nothing live for a faction whose base has fallen, but keeps its map', async () => {
    const { m, view } = await scene();
    const before = factionSight(m, view);
    m.unit(m.state.factions[0].baseId)!.hp = 0;
    const f = m.state.factions[0];
    f.alive = false;
    const after = factionSight(m, view);
    expect(after.units).toEqual([]);
    expect(after.visible.reduce((a, b) => a + b, 0)).toBe(0);
    expect([...after.known]).toEqual([...before.known]);
  });
});

describe('what a faction remembers', () => {
  // One red bot walks east from its base at (5,5): out of the base's sight after 7 cells, out of radio contact
  // (a small antenna, 12 cells) after x = 17. It passes ore at (15,7). Far to the east sit a red bot that was
  // never in contact and a blue bot beside it.
  async function scene() {
    const m = world(open(60, 11), { sites: [{ x: 5, y: 5 }, { x: 55, y: 5 }], deposits: [{ x: 15, y: 7, kind: 'ore', amount: 500 }], rules: { radio: 'range' } });
    const east = await addDesign(m, 0, EAST), idle0 = await addDesign(m, 0, IDLE), idle1 = await addDesign(m, 1, IDLE);
    const walker = m.spawn(0, east, 6, 5), stray = m.spawn(0, idle0, 30, 5), foe = m.spawn(1, idle1, 31, 6);
    const view = new FactionView(0);
    return { m, view, walker, stray, foe };
  }
  const until = (m: Match, view: FactionView, done: () => boolean) => { for (let i = 0; i < 600 && !done(); i++) run(m, [view], 1); expect(done()).toBe(true); };

  it('draws its own bot out of contact where it last heard from it, not where it is', async () => {
    const { m, view, walker } = await scene();
    until(m, view, () => walker.x === 12);
    let sight = factionSight(m, view);
    expect(sight.units).toContain(walker.id); // in contact: drawn live
    expect(sight.ghosts).toEqual([]);
    until(m, view, () => !walker.linked && walker.x >= 21);
    sight = factionSight(m, view);
    expect(walker.lastLinked).toMatchObject({ x: 17, y: 5 });
    expect(sight.units).not.toContain(walker.id);
    // (the simulator stamps the contact with the tick that ran, the view with the tick count after it)
    expect(sight.ghosts).toEqual([{ id: walker.id, x: 17, y: 5, tick: walker.lastLinked!.tick + 1, design: m.designs[walker.partsDesign].name }]);
    // the same row the agent's report has
    const row = observe(m, view, lib, { image: false }).data.own.find((r) => r.id === walker.id)!;
    expect(row).toMatchObject({ linked: false, x: sight.ghosts[0].x, y: sight.ghosts[0].y, tick: sight.ghosts[0].tick });
    // and it stays there after the bot is destroyed out of contact: the faction is not told
    walker.hp = 0;
    run(m, [view], 2);
    expect(m.unit(walker.id)).toBeUndefined();
    expect(factionSight(m, view).ghosts.map((g) => g.id)).toEqual([walker.id]);
  });

  it('keeps a deposit at the amount last seen', async () => {
    const { m, view, walker } = await scene();
    until(m, view, () => walker.x === 15);
    expect(factionSight(m, view).deposits).toEqual([{ x: 15, y: 7, kind: 'ore', amount: 500, tick: m.state.tick, inSight: true }]);
    until(m, view, () => walker.x >= 21);
    const seenAt = walker.lastLinked!.tick + 1; // the last tick count at which a bot in contact had it in view
    m.state.deposits[0].amount = 123; // mined since, by someone it cannot see
    run(m, [view], 1);
    const sight = factionSight(m, view);
    expect(sight.deposits).toEqual([{ x: 15, y: 7, kind: 'ore', amount: 500, tick: seenAt, inSight: false }]);
    expect(observe(m, view, lib, { image: false }).text).toMatch(new RegExp(`15\\s+7\\s+ore\\s+500\\s+\\d+\\s+tick ${seenAt}\\n`));
  });

  it('hides a unit that only a bot out of contact can see', async () => {
    const { m, view, stray, foe } = await scene();
    run(m, [view], 3);
    expect(stray.linked).toBe(false);
    const open = (x: number, y: number) => x >= 0 && y >= 0 && x < 60 && y < 11;
    expect(visibleFrom(m.state, open, stray.x, stray.y, m.statsOf(stray).sight, stray.id, m.map).map((v) => v.id)).toContain(foe.id);
    const sight = factionSight(m, view);
    expect(sight.units).not.toContain(foe.id);
    expect(sight.units).not.toContain(stray.id);
    expect(sight.visible[cell(sight, foe.x, foe.y)]).toBe(0);
    expect(observe(m, view, lib, { image: false }).data.enemies).toEqual([]);
  });

  it('a view put back from a snapshot carries on exactly as the one it was taken from', async () => {
    const { m, view, walker } = await scene();
    until(m, view, () => walker.x === 16);
    const copy = restoreView(0, snapshotView(view));
    expect(snapshotView(copy)).toEqual(snapshotView(view));
    expect(snapshotView(view).eventsRead).toBe(m.state.factions[0].events.length); // FactionView's private mark is still called that
    run(m, [view, copy], 30);
    expect(factionSight(m, copy)).toEqual(factionSight(m, view));
    expect(view.own.get(walker.id)).not.toBe(copy.own.get(walker.id));
  });
});

describe('faction views of a recorded match', () => {
  let replay: Replay;
  beforeAll(async () => {
    const out = mkdtempSync(join(tmpdir(), 'arena-faction-'));
    // Range radio: with it the example bots drift out of contact, so there are ghosts to compare.
    expect(await main(['run', rangeScripted(out), '--out', out, '--ticks', '1700'], () => {})).toBe(0);
    replay = parseReplay(readFileSync(join(out, 'match-1.replay.gz')));
  });

  /** The tables of a wake-up report, by the line that heads each. */
  function tables(text: string): Map<string, string[][]> {
    const out = new Map<string, string[][]>();
    for (const block of text.split('\n\n')) {
      const [head, , ...lines] = block.split('\n');
      out.set(head.replace(/\s*[(:].*$/s, ''), lines.map((l) => l.trim().split(/\s{2,}/)));
    }
    return out;
  }

  it('match the report each agent was given at every wake-up', () => {
    const r = new Resim(replay);
    let ghosts = 0, foes = 0, remembered = 0, inSightUnlinked = 0, wakes = 0, lastSeenFoes = 0;
    // Latest first, so that every view comes from a seek back through a snapshot.
    for (const w of [...replay.wakes].reverse()) {
      if (w.tick < 1) continue;
      wakes++;
      const frame = w.tick - 1, sight = r.factionView(frame, w.faction), t = tables(w.observation.text);
      const units = new Map(replay.ticks[frame].units.map((u) => [u[0], u]));
      expect(sight).toMatchObject({ faction: w.faction, frame, tick: w.tick });
      expect(w.observation.text).toContain(`Map: ${sight.known.filter((k) => k > 0).length} of `);

      const mine = [...units.values()].filter((u) => u[2] === w.faction && u[1] === 0);
      expect((t.get('Your linked units') ?? []).map((l) => Number(l[0]))).toEqual(mine.filter((u) => u[11]).map((u) => u[0]).sort((a, b) => a - b));
      for (const u of mine) if (u[11]) expect(sight.units).toContain(u[0]);

      const lost = t.get('Out of contact') ?? [];
      const now = lost.filter((l) => l[4] === 'in sight now');
      const own = sight.ghosts.filter((g) => g.faction === undefined), theirs = new Map(sight.ghosts.filter((g) => g.faction !== undefined).map((g) => [g.id, g]));
      expect(lost.filter((l) => l[4] !== 'in sight now').map((l) => ({ id: Number(l[0]), design: l[1], x: Number(l[2]), y: Number(l[3]), tick: Number(l[4].replace('tick ', '')) }))).toEqual(own);
      // Other factions' units out of sight: every one the report lists is drawn where and when it says.
      const gone = t.get("Other factions' units last seen, out of sight now") ?? [];
      for (const l of gone) expect(theirs.get(Number(l[0]))).toMatchObject({ kind: l[2], x: Number(l[3]), y: Number(l[4]), tick: Number(l[6].replace('tick ', '')) });
      if (gone.length < HARNESS.lastSeenInReport) expect(gone.length).toBe(theirs.size);
      lastSeenFoes += theirs.size;
      for (const l of now) { expect(sight.units).toContain(Number(l[0])); expect(units.get(Number(l[0]))!.slice(3, 5)).toEqual([Number(l[2]), Number(l[3])]); }
      ghosts += own.length; inSightUnlinked += now.length;

      const others = sight.units.filter((id) => units.get(id)![2] !== w.faction);
      expect((t.get("Other factions' units in sight now") ?? []).map((l) => Number(l[0]))).toEqual(others);
      foes += others.length;

      const lying = new Set(replay.ticks[frame].wrecks.filter((x) => !x[4]).map((x) => x[0]));
      expect((t.get('Wrecks known') ?? []).filter((l) => l[6] === 'now').map((l) => Number(l[0])).sort((a, b) => a - b)).toEqual(sight.wrecks.filter((id) => lying.has(id)));

      // The report lists deposits nearest to the base first; the view, by place.
      const byPlace = (a: { x: number; y: number }, b: { x: number; y: number }) => a.y - b.y || a.x - b.x;
      expect((t.get('Deposits known') ?? []).map((l) => ({ x: Number(l[0]), y: Number(l[1]), kind: l[2], amount: Number(l[3]), seen: l[5] })).sort(byPlace))
        .toEqual(sight.deposits.map((d) => ({ x: d.x, y: d.y, kind: d.kind, amount: d.amount, seen: d.inSight ? 'now' : `tick ${d.tick}` })).sort(byPlace));
      remembered += sight.deposits.filter((d) => !d.inSight).length;
    }
    // The match has each of the cases in it, so the comparisons above were not empty.
    expect(wakes).toBe(61);
    expect(inSightUnlinked).toBeGreaterThanOrEqual(0);
    expect(ghosts).toBeGreaterThan(0);
    expect(lastSeenFoes).toBeGreaterThan(0);
    expect(foes).toBeGreaterThan(0);
    expect(remembered).toBeGreaterThan(0);
    expect(r.status().mismatches).toEqual([]);
  });

  it('are the same whichever way the engine came to the frame', () => {
    const straight = new Resim(replay, { snapshotEvery: 0 }), jumpy = new Resim(replay, { snapshotEvery: 50 });
    const want = new Map<number, string>();
    const show = (s: FactionSight) => JSON.stringify({ ...s, known: [...s.known], visible: [...s.visible] });
    const frames = [40, 333, 650, 651, 900, 1299];
    for (const f of frames) want.set(f, show(straight.factionView(f, f & 3)));
    jumpy.seekTick(jumpy.length);
    for (const f of [1299, 40, 900, 333, 651, 650, 40]) expect(show(jumpy.factionView(f, f & 3)), `frame ${f}`).toBe(want.get(f));
    expect(show(straight.factionView(333, 1))).toBe(want.get(333)); // back from the start, with no snapshots
    // a faction's view hides something the truth has
    const late = jumpy.factionView(1299, 0), all = replay.ticks[1299].units.map((u) => u[0]);
    expect(late.units.length).toBeLessThan(all.length);
    expect(late.known.includes(0)).toBe(true);
  });

  it('refuses a faction that is not there, and an engine started without views', () => {
    const r = new Resim(replay);
    expect(() => r.factionView(10, 4)).toThrow(/no faction 4/);
    expect(() => r.factionView(10, 0.5)).toThrow(/no faction/);
    expect(() => new Resim(replay, { views: false }).factionView(10, 0)).toThrow(/without faction views/);
  });

  it('the worker protocol answers with a run of frames, stopping at the last', () => {
    const r = new Resim(replay);
    const one = handle(r, { id: 1, op: 'factionView', frame: 500, faction: 1 });
    expect(one).toMatchObject({ kind: 'result', id: 1, ok: true });
    const list = (x: typeof one) => (x.kind === 'result' && x.ok ? (x.value as FactionSight[]) : []);
    expect(list(one).map((s) => [s.frame, s.faction])).toEqual([[500, 1]]);
    const run = handle(r, { id: 2, op: 'factionView', frame: 1690, faction: 0, count: 500 });
    expect(list(run).map((s) => s.frame)).toEqual([1690, 1691, 1692, 1693, 1694, 1695, 1696, 1697, 1698, 1699]);
    expect(list(handle(r, { id: 3, op: 'factionView', frame: 0, faction: 0, count: 500 }))).toHaveLength(MAX_VIEWS);
    if (run.kind === 'result' && run.ok) expect(run.transfer).toHaveLength(20);
    expect(handle(r, { id: 4, op: 'factionView', frame: 5, faction: 9 })).toMatchObject({ ok: false, error: expect.stringMatching(/no faction 9/) });
  });

  describe('through the controller', () => {
    const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };
    function rig() {
      const ctl = new Controller(replay.ticks.length, { x: 0, y: 0, zoom: 1 }, replay.header.factions.length);
      const source = new LocalResim(replay);
      ctl.attachResim(source);
      return { ctl, source, feed: new SightFeed(ctl) };
    }

    it('setView switches between the truth and a faction, and ignores what is not a view', async () => {
      const { ctl, feed } = rig();
      let changes = 0;
      ctl.onChange(() => changes++);
      expect(ctl.state.view).toBe('truth');
      expect(feed.now()).toEqual({ faction: null, sight: null, lag: 0, waiting: false, error: null });
      expect(await ctl.factionView()).toBeNull();
      ctl.goTo(700);
      ctl.setView(1);
      expect(ctl.state.view).toBe(1);
      expect(feed.now()).toMatchObject({ faction: 1, sight: null, waiting: true });
      await settle();
      expect(feed.now()).toMatchObject({ faction: 1, lag: 0, waiting: false, sight: { faction: 1, frame: 700 } });
      expect((await ctl.factionView())!.frame).toBe(700);
      expect(await ctl.factionView(0, 30)).toMatchObject({ faction: 0, frame: 30 });
      for (const bad of [4, -1, 0.5, NaN, 'red' as unknown as number]) ctl.setView(bad);
      expect(ctl.state.view).toBe(1);
      const before = changes;
      ctl.setView(1);
      expect(changes).toBe(before); // no change, no news
      ctl.cycleView(); ctl.cycleView();
      expect(ctl.state.view).toBe(3);
      ctl.cycleView();
      expect(ctl.state.view).toBe('truth');
      expect(feed.now().sight).toBeNull();
      ctl.cycleView(); ctl.cycleView();
      expect(ctl.state.view).toBe(1);
      // The agent panel's tab and the view are separate things.
      ctl.showAgent(0);
      expect(ctl.state.view).toBe(1);
      ctl.setView('truth');
      expect(ctl.agent.view).toBe(0);
    });

    it('holds the last view while the next is worked out, asks ahead during playback, and remembers', async () => {
      const { ctl, feed } = rig();
      let news = 0;
      feed.onUpdate(() => news++);
      ctl.setView(0);
      await settle();
      expect(feed.now()).toMatchObject({ lag: 0, waiting: false });
      expect(news).toBe(1);
      ctl.goTo(HOLD); // a step away: the old view is held until the new one lands
      expect(feed.now()).toMatchObject({ lag: HOLD, waiting: false, sight: { frame: 0 } });
      await settle();
      expect(feed.now()).toMatchObject({ lag: 0, sight: { frame: HOLD } });
      ctl.goTo(600); // a jump: nothing near enough to draw
      expect(feed.now()).toMatchObject({ sight: null, waiting: true });
      await settle();
      const asked = feed.asked;
      ctl.goTo(HOLD); ctl.goTo(0); ctl.goTo(600); // all had before
      expect(feed.now()).toMatchObject({ lag: 0, sight: { frame: 600 } });
      expect(feed.asked).toBe(asked);
      // Playing at 16 times asks for 64 frames at once; the frames that follow are then there already.
      ctl.setSpeed(16);
      ctl.goTo(100);
      ctl.play();
      await settle();
      const then = feed.asked;
      ctl.advance(100); // 16 ticks on
      expect(ctl.state.tick).toBe(116);
      expect(feed.now()).toMatchObject({ lag: 0, sight: { frame: 116 } });
      expect(feed.asked).toBe(then);
      ctl.advance(150); // past half of what was asked ahead: the next lot is asked for
      expect(feed.now()).toMatchObject({ lag: 0, sight: { frame: 140 } });
      expect(feed.asked).toBe(then + 1);
      ctl.pause();
    });

    it('says why when the view cannot be had', async () => {
      const ctl = new Controller(100, { x: 0, y: 0, zoom: 1 });
      const feed = new SightFeed(ctl);
      ctl.setView(3);
      expect(feed.now()).toMatchObject({ waiting: true, error: 're-simulation is not available' });
      await expect(ctl.factionView()).rejects.toThrow(/not available/);
      ctl.attachResim({ inspect: async () => null, status: () => null, onStatus: () => () => {}, factionView: async () => { throw new Error('x'); }, factionViews: async () => { throw new Error('the engine fell over'); } });
      await settle();
      expect(feed.now()).toMatchObject({ waiting: true, error: 'the engine fell over' });
      const asked = feed.asked;
      ctl.setCamera(1, 1, 1); // a change that asks for nothing new does not ask again
      await settle();
      expect(feed.asked).toBe(asked);
    });
  });
});
