// The base's own gun and where a new bot appears (2026-12-14).
import { describe, it, expect } from 'vitest';
import { world, open, addDesign, run, IDLE } from './helpers';
import { RULES, type Rules } from '../src/config';
import { checkHeader } from '../src/replay/reader';
import { REPLAY_VERSION, type HeaderLine } from '../src/replay/format';
import type { Match } from '../src/sim/sim';

const baseOf = (m: Match, f: number) => m.state.units.find((u) => u.kind === 'base' && u.faction === f)!;
const shotsBy = (recs: ReturnType<typeof run>, id: number) => recs.flatMap((r) => r.shots.filter((s) => s[0] === id).map((s) => [r.t, s[1], s[2]]));

// A base program that fires at the nearest enemy bot in range on every tick it can, as the examples do.
const GUNNER = `export function tick(): void {
  const r = weaponRange(); const n = scan();
  for (let i = 0; i < n; i++) {
    if (seenKind(i) != BOT || seenFaction(i) == faction()) continue;
    const dx = seenX(i) - posX(), dy = seenY(i) - posY();
    if (dx * dx + dy * dy <= r * r) { log(fire(seenId(i)) == 1 ? 'fire' : 'reloading'); }
    return;
  }
}`;
const gunner = async (m: Match, f: number) => m.apply([{ t: 'baseProgram', faction: f, designId: await addDesign(m, f, GUNNER, {}, 'base'), blueprints: [] }]);

describe('the base gun', () => {
  it('fires when its program asks: the weapon\'s rules for range and line, then a reload of `every` ticks', async () => {
    const m = world(open(16, 16), { sites: [{ x: 2, y: 2 }, { x: 13, y: 13 }] });
    await gunner(m, 0);
    const idle = await addDesign(m, 1, IDLE, { armour: 0 }); // 20 hp: four shots
    const near = m.spawn(1, idle, 4, 4), far = m.spawn(1, idle, 5, 2); // dist2 8 and 9, both in range 3
    const recs = run(m, 400);
    const shots = shotsBy(recs, baseOf(m, 0).id);
    const g = RULES.turret;
    expect(shots.slice(0, 4)).toEqual([0, 1, 2, 3].map((i) => [shots[0][0] + i * g.every, near.id, g.damage]));
    expect(shots.slice(4, 8).every((s) => s[1] === far.id)).toBe(true);
    expect(m.state.units.some((u) => u.id === near.id || u.id === far.id)).toBe(false);
    expect(m.state.factions[0].botValueDestroyed).toBe(near.cost + far.cost);
    expect(m.state.factions[0].logs.some((l) => l.text === 'reloading')).toBe(true);
  });

  it('never fires on its own', async () => {
    const m = world(open(16, 16), { sites: [{ x: 2, y: 2 }, { x: 13, y: 13 }] });
    m.spawn(1, await addDesign(m, 1, IDLE), 3, 3);
    expect(shotsBy(run(m, 100), baseOf(m, 0).id)).toEqual([]);
  });

  it('does not reach past its range or through a mountain', async () => {
    const rows = open(16, 16); rows[2] = '...#' + rows[2].slice(4);
    const m = world(rows, { sites: [{ x: 2, y: 2 }, { x: 13, y: 13 }] });
    const base = baseOf(m, 0);
    await m.apply([{ t: 'baseProgram', faction: 0, designId: await addDesign(m, 0, `export function tick(): void { const n = scan(); for (let j = 0; j < n; j++) if (seenKind(j) == BOT) fire(seenId(j)); }`, {}, 'base'), blueprints: [] }]);
    m.spawn(1, await addDesign(m, 1, IDLE), 4, 2);  // behind the mountain at (3,2)
    m.spawn(1, await addDesign(m, 1, IDLE), 6, 2);  // dist2 16: out of range
    expect(shotsBy(run(m, 60), base.id)).toEqual([]);
  });

  it('range 0 turns it off: weaponRange() answers 0 and fire() is refused', async () => {
    const m = world(open(16, 16), { sites: [{ x: 2, y: 2 }, { x: 13, y: 13 }], rules: { turret: { range: 0, damage: 5, every: 40 } } });
    await gunner(m, 0);
    m.spawn(1, await addDesign(m, 1, IDLE), 3, 3);
    expect(shotsBy(run(m, 60), baseOf(m, 0).id)).toEqual([]);
  });

  it('the example base programs fire it at a camper', async () => {
    const { EXAMPLES } = await import('../src/harness/examples');
    for (const name of ['base', 'foreman', 'rusher']) {
      const m = world(open(16, 16), { sites: [{ x: 2, y: 2 }, { x: 13, y: 13 }] });
      const ex = EXAMPLES.find((e) => e.name === name)!;
      m.apply([{ t: 'baseProgram', faction: 0, designId: await addDesign(m, 0, ex.source, {}, 'base'), blueprints: [] }]);
      const camper = m.spawn(1, await addDesign(m, 1, IDLE, { armour: 0 }), 4, 3);
      run(m, 200);
      expect(m.state.units.some((u) => u.id === camper.id), name).toBe(false);
    }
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
  it("'safe' with no enemy in sight: the side facing away from the middle", async () => {
    const m = world(open(21, 11), { sites: [{ x: 4, y: 5 }, { x: 18, y: 5 }] });
    const d = await addDesign(m, 0, IDLE);
    m.apply([{ t: 'build', faction: 0, designId: d }]);
    run(m, 40);
    const u = m.state.units.find((v) => v.kind === 'bot' && v.faction === 0)!;
    expect([u.x, u.y]).toEqual([3, 5]);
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
    expect(on).toContain(`only its base program can fire: fire(id) at a unit within range ${RULES.turret.range}`);
    expect(on).toMatch(/farthest from the enemy bots your base can see, or, when it sees none, on the side facing away from the middle/);
    const off = gameRules({ ...RULES, turret: { range: 0, damage: 0, every: 1 }, spawn: 'middle' });
    expect(off).toMatch(/It has no weapon\./);
    expect(off).toMatch(/on the side facing the middle of the map when that cell is free/);
  });
});
