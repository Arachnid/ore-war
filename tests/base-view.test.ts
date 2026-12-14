// A base's program can ask for what its agent's report shows: everything in sight of the base and of bots in radio
// contact (survey), its faction's bots in contact and out of it (fleet), and the deposits its faction remembers
// (deposits). And what the base logs, and what a bot logs while in contact, the agent reads in its next report.
import { describe, expect, it } from 'vitest';
import { runTest } from '../src/bench/testbench';
import { HARNESS } from '../src/config';
import { Library } from '../src/harness/library';
import { FactionView, observe } from '../src/harness/observe';
import { describeSimulation, simulateMatch, type SimReport } from '../src/harness/simulate';
import { stateHash } from '../src/sim/hash';
import type { MapFile, TickRecord } from '../src/sim/types';
import { KIND, nearestFirst } from '../src/sim/vision';
import { BASIC, IDLE, addDesign, logsOf, open, world } from './helpers';

// What the base asks, each list on a tick of its own (a unit may log 16 lines a tick).
const ASKER = `export function tick(): void {
  const t = now() % 100;
  if (t == 3) {
    const n = survey(); logi(100, n);
    for (let i = 0; i < n; i++) { logi(seenKind(i) * 100000 + seenId(i), seenX(i) * 100 + seenY(i)); logi(seenFaction(i), seenHp(i)); }
    for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) == faction()) logi(150, seenSlot(i));
  }
  if (t == 6) {
    const n = fleet(); logi(200, n);
    for (let i = 0; i < n; i++) {
      logi(fleetId(i), fleetLinked(i)); logi(fleetX(i) * 100 + fleetY(i), fleetTick(i));
      logi(fleetHp(i), fleetCharge(i)); logi(fleetOre(i) * 100 + fleetCargoCrystal(i), fleetSlot(i));
    }
  }
  if (t == 9) {
    const n = deposits(); logi(300, n);
    for (let i = 0; i < n; i++) { logi(depositKind(i), depositAmount(i)); logi(depositX(i) * 100 + depositY(i), depositTick(i)); }
  }
  // Past the end of each list.
  if (now() == 12) { logi(fleetId(9) + fleetLinked(9) + fleetSlot(9), fleetX(9) + fleetY(9) + fleetTick(9)); logi(fleetHp(9) + fleetCharge(9), fleetOre(9) + fleetCargoCrystal(9)); logi(depositKind(9) + depositX(9) + depositY(9), depositAmount(9) + depositTick(9)); }
}`;
// Stands still, and tries the base's calls itself once.
const SCOUT = `export function tick(): void { if (now() == 2) logi(survey(), fleet() * 10 + deposits()); if (now() % 50 == 1) logi(8, now()); }`;
// Waits, then walks east out of radio range, logging as it goes.
const WALKER = `export function tick(): void { if (now() > 60) move(E); if (now() % 50 == 0) logi(7, now()); }`;

async function scene() {
  const m = world(open(40, 9), {
    sites: [{ x: 3, y: 4 }, { x: 36, y: 4 }],
    deposits: [{ x: 15, y: 2, kind: 'ore', amount: 500 }, { x: 5, y: 6, kind: 'crystal', amount: 300 }],
    rules: { radio: 'range' }, // the walker leaves radio range
  });
  const scoutD = await addDesign(m, 0, SCOUT, { sensor: 2 }), walkerD = await addDesign(m, 0, WALKER);
  const prog = await addDesign(m, 0, ASKER, {}, 'base');
  expect(m.apply([{ t: 'baseProgram', faction: 0, designId: prog, blueprints: [walkerD, scoutD] }])[0]).toEqual({ ok: true });
  const base = m.unit(m.state.factions[0].baseId)!;
  const scout = m.spawn(0, scoutD, 13, 4), walker = m.spawn(0, walkerD, 10, 8);
  const foe = m.spawn(1, await addDesign(m, 1, IDLE), 16, 5);
  const recs: TickRecord[] = [];
  const view = new FactionView(0);
  const until = (tick: number) => { while (m.state.tick < tick) { recs.push(m.tick()); view.track(m); } };
  /** The base's lines of one tick, as [tag, value] pairs. */
  const said = (tick: number): number[][] => recs[tick].logs.filter((l) => l[0] === base.id).map((l) => l[1].split(': ').map(Number));
  return { m, base, scout, walker, foe, recs, view, until, said };
}

describe('what a base can ask about the map', () => {
  it('survey() is everything in sight of the base and of bots in contact, nearest the base first', async () => {
    const { m, base, scout, walker, foe, until, said, recs } = await scene();
    until(3);
    // The same list the agent's report is drawn from, without the base itself.
    const want = m.sightOf(0).filter((v) => v.id !== base.id).map((v) => ({ ...v, d2: (v.x - base.x) ** 2 + (v.y - base.y) ** 2 })).sort(nearestFirst(base.x, base.y, m.map));
    // The scout sees what the base cannot: a foe, and ore twelve cells from home. Nobody sees the scout itself: like
    // the report's table of units in sight, the survey has it only if another eye is on it (fleet() has it always).
    void scout;
    expect(want.map((v) => [v.kind, v.id])).toEqual([[KIND.CRYSTAL, 0], [KIND.BOT, walker.id], [KIND.ORE, 0], [KIND.BOT, foe.id]]);
    until(4);
    const lines = said(3);
    expect(lines[0]).toEqual([100, want.length]);
    want.forEach((v, i) => {
      expect(lines[1 + 2 * i]).toEqual([v.kind * 100000 + v.id, v.x * 100 + v.y]);
      expect(lines[2 + 2 * i]).toEqual([v.faction, v.hp]);
    });
    // seenSlot works on a survey as on a scan: the walker is blueprint 0.
    expect(lines.slice(1 + 2 * want.length)).toEqual([[150, 0]]);
    // A bot has no such view: the scout's own try at the three calls got nothing.
    expect(logsOf(recs, scout.id)).toContain('0: 0');
  });

  it('fleet() lists its bots as the report does: in contact with their state, out of contact where last known', async () => {
    const { m, scout, walker, until, said, view } = await scene();
    until(7);
    const [first, second] = [scout, walker].sort((a, b) => a.id - b.id);
    const row = (u: typeof scout, slot: number) => [[u.id, 1], [u.x * 100 + u.y, 6], [u.hp, m.chargeOf(u)], [u.ore * 100 + u.cargoCrystal, slot]];
    // The charge is as the base read it at tick 6; a tick's thinking and charging later it is within a few watt-ticks.
    const got = said(6), want = [[200, 2], ...row(first, first === walker ? 0 : 1), ...row(second, second === walker ? 0 : 1)];
    for (const i of [3, 7]) { expect(Math.abs(got[i][1] - want[i][1])).toBeLessThanOrEqual(3); got[i][1] = want[i][1]; }
    expect(got).toEqual(want);

    // The walker goes east, out of radio range and out of everyone's sight.
    until(207);
    expect(walker.linked).toBe(false);
    const last = view.own.get(walker.id)!;
    expect(last.linked).toBe(false);
    expect(last.tick).toBeLessThan(200);
    expect(walker.x).toBeGreaterThan(last.x);
    const lines = said(206);
    const at = lines.findIndex((l) => l[0] === walker.id);
    // Its place and time are those of the report's "out of contact" table, and its state is unknown.
    expect(lines.slice(at, at + 4)).toEqual([[walker.id, 0], [last.x * 100 + last.y, last.tick], [-1, -1], [-101, 0]]);
    const text = observe(m, view, new Library(), { image: false }).text;
    expect(text).toMatch(new RegExp(`Out of contact \\(1\\)[^\\n]*\\nid +design +last x +last y +last contact\\n${walker.id} +\\S+ +${last.x} +${last.y} +tick ${last.tick}`));
    // Past the end of the lists, the calls answer as for nothing there.
    expect(said(12)).toEqual([[0 + 0 - 1, -1 - 1 - 1], [-1 - 1, -1 - 1], [0 - 1 - 1, -1 - 1]]);
  });

  it('deposits() is what its faction remembers, nearest first, as last seen', async () => {
    const { m, base, scout, until, said, view } = await scene();
    until(10);
    expect(said(9)).toEqual([[300, 2], [KIND.CRYSTAL, 300], [506, 9], [KIND.ORE, 500], [1502, 9]]);
    expect([...view.deposits.values()].map((d) => [d.x, d.y, d.amount, d.tick]).sort()).toEqual([[15, 2, 500, 10], [5, 6, 300, 10]]);   // the view is one tick on from what the base read
    // The scout is gone, and the ore is mined behind the faction's back: the base still has it as last seen.
    m.apply([{ t: 'scrap', faction: 0, unitId: scout.id }]);
    scout.x = 4; scout.y = 4;                         // (scrap needs it docked; put it there by hand)
    void base;
    const ore = m.state.deposits.find((d) => d.kind === 'ore')!;
    until(50);
    const lastSeen = view.deposits.get(2 * m.map.width + 15)!;
    ore.amount = 20;
    until(110);
    const lines = said(109);
    expect(lines[0]).toEqual([300, 2]);
    expect(lines.slice(3)).toEqual([[KIND.ORE, lastSeen.amount], [1502, lastSeen.tick]]);
    expect(lastSeen.amount).toBe(500);
  });

  it('is part of a snapshot: a match restored plays on as it did', async () => {
    const { m, until, recs } = await scene();
    until(150);
    const snap = m.snapshot();
    until(320);
    const first = { hash: stateHash(m), logs: recs.slice(150).map((r) => r.logs), told: m.state.factions[0].logs.length, memory: JSON.stringify([...m.recall(0).own.values()]) };
    m.restore(snap);
    expect(m.state.factions[0].logs.length).toBeLessThan(first.told);
    const again: TickRecord[] = [];
    while (m.state.tick < 320) again.push(m.tick());
    expect(again.map((r) => r.logs)).toEqual(first.logs);
    expect(stateHash(m)).toBe(first.hash);
    expect(m.state.factions[0].logs.length).toBe(first.told);
    expect(JSON.stringify([...m.recall(0).own.values()])).toBe(first.memory);
  });
});

describe('logs the agent can read', () => {
  it('a report carries the lines of the base and of bots in contact since the last wake-up, and no others', async () => {
    const { m, base, scout, walker, until, view, recs } = await scene();
    const lib = new Library();
    until(100);
    const first = observe(m, view, lib, { image: false });
    const part = first.parts!.find((p) => p.key === 'logs')!.text;
    const told = m.state.factions[0].logs;
    expect(part.split('\n')[0]).toBe(`Log lines from your base and your bots in contact since the last wake-up (${told.length}):`);
    expect(part.split('\n').length).toBe(told.length + 1);
    // With more lines than a report shows, the newest are shown and all are counted.
    const room = HARNESS.logsInReport;
    try {
      HARNESS.logsInReport = 5;
      const short = observe(m, new FactionView(0), lib, { image: false }).parts!.find((p) => p.key === 'logs')!.text.split('\n');
      expect(short[0]).toContain(`(${told.length}, the last 5 shown):`);
      expect(short.slice(1)).toEqual(part.split('\n').slice(-5).map((l) => l.replace(/ \(d\d+\)/, '')));   // a fresh view does not know the designs
    } finally { HARNESS.logsInReport = room; }
    expect(part).toContain(`tick 9 base: 300: 2`);
    expect(part).toMatch(new RegExp(`tick 51 unit ${scout.id} \\(d\\d+\\): 8: 51`));
    expect(part).toMatch(new RegExp(`tick 50 unit ${walker.id} \\(d\\d+\\): 7: 50`));
    expect(first.text).toContain(part);
    // The scout's try at the base's calls got nothing.
    expect(told.find((l) => l.id === scout.id && l.tick === 2)!.text).toBe('0: 0');
    void base;

    // The walker is out of contact from here on: its lines are in the replay, and in no report.
    until(300);
    expect(walker.linked).toBe(false);
    expect(logsOf(recs, walker.id)).toContain('7: 250');
    const second = observe(m, view, lib, { image: false }).text;
    expect(second).toContain(`unit ${scout.id}`);
    expect(second).not.toContain('7: 250');
    expect(second).not.toContain('tick 51 ');          // told once
    expect(m.state.factions[0].logs.some((l) => l.id === walker.id && l.tick > 200)).toBe(false);
    // Nothing logged, nothing said.
    m.apply([{ t: 'baseProgram', faction: 0, designId: await addDesign(m, 0, IDLE, {}, 'base') }]);
    m.apply([{ t: 'scrap', faction: 0, unitId: scout.id }]);
    const quiet = world(open(20, 9));
    expect(observe(quiet, new FactionView(0), lib, { image: false }).parts!.some((p) => p.key === 'logs')).toBe(false);
  });

  it('a practice match tells them in its turn updates, and keeps only the lines written out of contact apart', async () => {
    const lib = new Library();
    expect(await lib.save('talker', 'base', null, `export function tick(): void { if (now() % 40 == 0) { logi(1, fleet()); buildBot(0); } }`)).toMatchObject({ ok: true });
    expect(await lib.save('rover', 'bot', { ...BASIC, antenna: 1 }, `export function tick(): void { move(E); if (now() % 60 == 0) logi(2, posX()); }`)).toMatchObject({ ok: true });
    const map: MapFile = { name: 'strip', width: 60, height: 8, rows: open(60, 8), deposits: [], sites: [{ x: 2, y: 3 }, { x: 57, y: 4 }] };
    const side = { name: 'side', designs: lib.designs, base: 'talker', blueprints: ['rover'] };
    const r = simulateMatch([side, { ...side, base: null, blueprints: [] }], { map, ticks: 400, rules: { radio: 'range' } }) as SimReport;
    const text = describeSimulation(r);
    expect(text).toMatch(/=== Tick 100 ===[^=]*Log lines from your base and your bots in contact since the last update \(\d+\):\ntick 0 base: 1: 0\ntick 40 base: 1: 1\n/);
    expect(text).toMatch(/tick \d+ unit \d+ \(rover\): 2: \d+/);
    // A rover past radio range still logs; those lines are listed apart, and only those.
    expect(r.factions[0].logs.length).toBeGreaterThan(0);
    for (const l of r.factions[0].logs) expect(l).toMatch(/^t\d+ rover \(unit \d+\): 2: \d+$/);
    expect(text).toContain('first log lines your bots wrote out of radio contact (these reach no report;');
    // No line is in both places.
    const apart = new Set(r.factions[0].logs.map((l) => /^t(\d+) rover \(unit (\d+)\)/.exec(l)!.slice(1).join(' ')));
    for (const h of text.matchAll(/tick (\d+) unit (\d+) \(rover\): 2: \d+/g)) expect(apart.has(`${h[1]} ${h[2]}`)).toBe(false);
  });

  it('run_test offers a base program the same calls', async () => {
    const lib = new Library();
    expect(await lib.save('sitter', 'bot', BASIC, IDLE)).toMatchObject({ ok: true });
    expect(await lib.save('counter', 'base', null, `export function tick(): void { if (now() == 5) { logi(survey(), fleet()); logi(9, deposits()); } }`)).toMatchObject({ ok: true });
    const r = await runTest(`export function run(): void {
      world(20, 12);
      base(0, 5, 5);
      setBaseProgram(0, "counter");
      deposit(8, 5, ORE, 100);
      spawn("sitter", 0, 7, 6);
      step(8);
    }`, [...lib.designs.values()]);
    expect(r.error).toBeUndefined();
    expect(r.output.join('\n')).toMatch(/2: 1\n.*9: 1/s)   // a bot and a deposit in sight, one bot in the fleet, one deposit known;
  });
});
