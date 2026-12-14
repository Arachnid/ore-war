import { describe, expect, it } from 'vitest';
import { EXAMPLES } from '../src/harness/examples';
import type { TickRecord } from '../src/sim/types';
import { KIND } from '../src/sim/vision';
import { addDesign, IDLE, open, run, world } from './helpers';

const ex = (name: string) => EXAMPLES.find((e) => e.name === name)!;
const LISTER = `export function tick(): void {
  if (now() != 3) return;
  const n = enemies(); logi(500, n);
  for (let i = 0; i < n; i++) { logi(enemyId(i), enemyFaction(i)); logi(enemyKind(i), enemyHp(i)); logi(enemyX(i) * 100 + enemyY(i), enemyTick(i)); }
  logi(enemyId(9) + enemyFaction(9) + enemyKind(9), enemyX(9) + enemyY(9) + enemyHp(9) + enemyTick(9));
}`;

describe('enemies(): what the side remembers of other factions, for base programs', () => {
  it('lists bases first, then the nearest, with where and when each was last seen; a bot gets nothing', async () => {
    const m = world(open(40, 9), { sites: [{ x: 3, y: 4 }, { x: 36, y: 4 }] });
    m.apply([{ t: 'baseProgram', faction: 0, designId: await addDesign(m, 0, LISTER, {}, 'base'), blueprints: [] }]);
    const base = m.unit(m.state.factions[0].baseId)!, far = m.unit(m.state.factions[1].baseId)!;
    const near = m.spawn(1, await addDesign(m, 1, IDLE), 6, 4);
    const bot = m.spawn(0, await addDesign(m, 0, LISTER), 3, 6);
    const mem = m.recall(0);
    mem.enemies.set(far.id, { id: far.id, faction: 1, kind: 'base', x: 36, y: 4, hp: 900, tick: 1 });
    const recs = run(m, 4);
    const said = (id: number) => recs[3].logs.filter((l) => l[0] === id).map((l) => l[1].split(': ').map(Number));
    expect(said(base.id)).toEqual([
      [500, 2],
      [far.id, 1], [KIND.BASE, 900], [3604, 1],
      [near.id, 1], [KIND.BOT, near.hp], [604, 3],
      [0 - 1 + 0, -1 - 1 - 1 - 1],
    ]);
    expect(said(bot.id)[0]).toEqual([500, 0]);
  });
});

describe('attackers go for the enemy base as last known, not the point opposite home', () => {
  // Bases are not mirror images here: the point opposite (2,3) is (29,10), and the enemy base is at (28,2).
  const map = () => world(open(32, 14), { sites: [{ x: 2, y: 3 }, { x: 28, y: 2 }], rules: { spawn: 'middle' } });

  for (const name of ['fighter', 'raider']) {
    it(`a ${name} is told by its base program where the enemy base is and shoots it`, async () => {
      const m = map();
      m.apply([{ t: 'baseProgram', faction: 0, designId: await addDesign(m, 0, ex('base').source, {}, 'base'), blueprints: [] }]);
      const enemy = m.unit(m.state.factions[1].baseId)!;
      m.recall(0).enemies.set(enemy.id, { id: enemy.id, faction: 1, kind: 'base', x: enemy.x, y: enemy.y, hp: enemy.hp, tick: 0 });
      const f = m.spawn(0, await addDesign(m, 0, ex(name).source, ex(name).parts!), 4, 3);
      const recs = run(m, 400);
      expect(recs.flatMap((r) => r.shots).filter((s) => s[0] === f.id && s[1] === enemy.id).length).toBeGreaterThan(5);
    });
  }

  it('with nothing known, a fighter tries the point opposite home, strikes it off and searches until it finds the base', async () => {
    // Wider, so that the way to the opposite point (45,17) passes out of sight of the base at (24,17).
    const m = world(open(48, 20), { sites: [{ x: 2, y: 2 }, { x: 24, y: 17 }], rules: { spawn: 'middle' } });
    const enemy = m.unit(m.state.factions[1].baseId)!;
    const f = m.spawn(0, await addDesign(m, 0, ex('fighter').source, ex('fighter').parts!), 4, 2);
    const recs = run(m, 1500);
    const first = recs.findIndex((r) => r.shots.some((s) => s[0] === f.id && s[1] === enemy.id));
    expect(first).toBeGreaterThan(0);
    // It went by the opposite point first.
    expect(recs.slice(0, first).some((r) => r.units.some((u) => u[0] === f.id && Math.abs(u[3] - 45) <= 2 && Math.abs(u[4] - 17) <= 2))).toBe(true);
  });

  it('a fighter that sees the base says where on the radio, and another fighter takes it from there', async () => {
    const m = map();
    const enemy = m.unit(m.state.factions[1].baseId)!;
    const d = await addDesign(m, 0, ex('fighter').source, ex('fighter').parts!);
    const seer = m.spawn(0, d, 25, 4);
    const recs = run(m, 40);
    expect(recs.flatMap((r) => r.tx).some((t) => t[0] === seer.id)).toBe(true);
    const other = m.spawn(0, d, 4, 12);
    const more = run(m, 400);
    expect(more.flatMap((r) => r.shots).some((s) => s[0] === other.id && s[1] === enemy.id)).toBe(true);
  });

  it('a place the base program still names after it was found empty is struck off and not taken again', async () => {
    const m = world(open(48, 20), { sites: [{ x: 2, y: 2 }, { x: 24, y: 17 }], rules: { spawn: 'middle' } });
    m.apply([{ t: 'baseProgram', faction: 0, designId: await addDesign(m, 0, ex('base').source, {}, 'base'), blueprints: [] }]);
    const enemy = m.unit(m.state.factions[1].baseId)!;
    const mem = m.recall(0);
    const stale = () => mem.enemies.set(enemy.id, { id: enemy.id, faction: 1, kind: 'base', x: 45, y: 3, hp: 1000, tick: 0 });
    stale();
    const f = m.spawn(0, await addDesign(m, 0, ex('fighter').source, ex('fighter').parts!), 4, 2);
    const recs: TickRecord[] = [];
    for (let t = 0; t < 1500 && !recs.some((r) => r.shots.some((s) => s[0] === f.id && s[1] === enemy.id)); t++) {
      if (!mem.enemies.has(enemy.id) || mem.enemies.get(enemy.id)!.x === 45) stale();   // the base keeps naming the empty place
      recs.push(...run(m, 1));
    }
    expect(recs.some((r) => r.units.some((u) => u[0] === f.id && Math.abs(u[3] - 45) <= 2 && Math.abs(u[4] - 3) <= 2))).toBe(true);
    expect(recs.some((r) => r.shots.some((s) => s[0] === f.id && s[1] === enemy.id))).toBe(true);
  });
});
