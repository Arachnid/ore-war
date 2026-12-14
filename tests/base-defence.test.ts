// The base's own gun and where a new bot appears (2026-12-14).
import { describe, it, expect } from 'vitest';
import { world, open, addDesign, run, IDLE } from './helpers';
import { RULES, type Rules } from '../src/config';
import { checkHeader } from '../src/replay/reader';
import { REPLAY_VERSION, type HeaderLine } from '../src/replay/format';
import type { Match } from '../src/sim/sim';

const baseOf = (m: Match, f: number) => m.state.units.find((u) => u.kind === 'base' && u.faction === f)!;
const shotsBy = (recs: ReturnType<typeof run>, id: number) => recs.flatMap((r) => r.shots.filter((s) => s[0] === id).map((s) => [r.t, s[1], s[2]]));

describe('the base gun', () => {
  it('shoots the nearest enemy bot in range every `every` ticks, for its damage, and the kill counts as destroyed', async () => {
    const m = world(open(16, 16), { sites: [{ x: 2, y: 2 }, { x: 13, y: 13 }] });
    const idle = await addDesign(m, 1, IDLE, { armour: 0 }); // 20 hp: four shots
    const near = m.spawn(1, idle, 4, 4), far = m.spawn(1, idle, 5, 2); // dist2 8 and 9, both in range 3
    const recs = run(m, 400);
    const shots = shotsBy(recs, baseOf(m, 0).id);
    const g = RULES.turret;
    expect(shots.slice(0, 4)).toEqual([0, 1, 2, 3].map((i) => [shots[0][0] + i * g.every, near.id, g.damage]));
    expect(shots[0][0] % g.every).toBe(0);
    expect(shots.slice(4, 8).every((s) => s[1] === far.id)).toBe(true);
    expect(m.state.units.some((u) => u.id === near.id || u.id === far.id)).toBe(false);
    expect(m.state.factions[0].botValueDestroyed).toBe(near.cost + far.cost);
  });

  it('does not shoot its own bots, bots out of range or bots behind a mountain', async () => {
    const rows = open(16, 16); rows[2] = '...#' + rows[2].slice(4);
    const m = world(rows, { sites: [{ x: 2, y: 2 }, { x: 13, y: 13 }] });
    m.spawn(0, await addDesign(m, 0, IDLE), 3, 3);
    m.spawn(1, await addDesign(m, 1, IDLE), 4, 2);  // behind the mountain at (3,2)
    m.spawn(1, await addDesign(m, 1, IDLE), 6, 2);  // dist2 16: out of range
    expect(shotsBy(run(m, 60), baseOf(m, 0).id)).toEqual([]);
  });

  it('range 0 turns it off', async () => {
    const m = world(open(16, 16), { sites: [{ x: 2, y: 2 }, { x: 13, y: 13 }], rules: { turret: { range: 0, damage: 5, every: 20 } } });
    m.spawn(1, await addDesign(m, 1, IDLE), 3, 3);
    expect(shotsBy(run(m, 60), baseOf(m, 0).id)).toEqual([]);
  });
});

describe('where a new bot appears', () => {
  // A base in the middle-left of the map; the side facing the middle is east. An enemy parked two cells east of it.
  const setup = async (spawn: Rules['spawn']) => {
    const m = world(open(21, 11), { sites: [{ x: 4, y: 5 }, { x: 18, y: 5 }], rules: { spawn, turret: { range: 0, damage: 0, every: 1 } } });
    m.spawn(1, await addDesign(m, 1, IDLE), 6, 5);
    const d = await addDesign(m, 0, IDLE);
    m.apply([{ t: 'build', faction: 0, designId: d }]);
    run(m, 40);
    return m.state.units.find((u) => u.kind === 'bot' && u.faction === 0)!;
  };
  it("'middle': beside the base on the side facing the middle, next to the enemy", async () => {
    const u = await setup('middle');
    expect([u.x, u.y]).toEqual([5, 5]);
  });
  it("'safe': on the free cell farthest from the enemy bots the base sees", async () => {
    const u = await setup('safe');
    expect(u.x).toBe(3);
  });
  it("'safe' with no enemy in sight is the same as 'middle'", async () => {
    const m = world(open(21, 11), { sites: [{ x: 4, y: 5 }, { x: 18, y: 5 }] });
    const d = await addDesign(m, 0, IDLE);
    m.apply([{ t: 'build', faction: 0, designId: d }]);
    run(m, 40);
    const u = m.state.units.find((v) => v.kind === 'bot' && v.faction === 0)!;
    expect([u.x, u.y]).toEqual([5, 5]);
  });
});

describe('older replays', () => {
  it('a header from before the base gun plays without it, and with new bots facing the middle', () => {
    const { turret: _t, spawn: _s, ...old } = RULES;
    const h = checkHeader({ k: 'header', version: REPLAY_VERSION, rules: old } as unknown as HeaderLine);
    expect(h.rules.turret.range).toBe(0);
    expect(h.rules.spawn).toBe('middle');
    const now = checkHeader({ k: 'header', version: REPLAY_VERSION, rules: RULES } as unknown as HeaderLine);
    expect(now.rules.turret).toEqual(RULES.turret);
  });
});

describe('the rulebook', () => {
  it('describes the base gun and where new bots appear, and says neither when they are off', async () => {
    const { gameRules } = await import('../src/harness/prompt');
    const on = gameRules(RULES);
    expect(on).toContain(`every ${RULES.turret.every} ticks it shoots the nearest enemy bot within range ${RULES.turret.range}`);
    expect(on).toMatch(/farthest from the enemy bots your base can see/);
    const off = gameRules({ ...RULES, turret: { range: 0, damage: 0, every: 1 }, spawn: 'middle' });
    expect(off).toMatch(/It has no weapon\./);
    expect(off).toMatch(/on the side facing the middle of the map when that cell is free/);
  });
});
