// What a program can learn of its own requests a tick later (moved, fired), a path that does not exist, and a
// base's count of its living bots.
import { describe, expect, it } from 'vitest';
import type { Match } from '../src/sim/sim';
import { IDLE, addDesign, logsOf, open, run, world } from './helpers';

const lines = (m: Match, id: number, n: number) => logsOf(run(m, n), id);

describe('moved()', () => {
  // Asks to go east every tick and logs, each tick, whether the last request was carried out.
  const EAST = `export function tick(): void { logi(now(), moved()); move(E); }`;
  it('is 1 the tick after a step and 0 after a request that could not be carried out', async () => {
    const rows = open(12, 8); rows[2] = '.....#......';
    const m = world(rows, { sites: [{ x: 0, y: 0 }, { x: 11, y: 7 }] });
    const u = m.spawn(0, await addDesign(m, 0, EAST, { drive: 3 }), 2, 2, 50);
    const out = lines(m, u.id, 8);
    expect(out[0]).toBe('0: 0');           // nothing asked yet
    expect(u.x).toBe(4);                    // stopped by the mountain at x = 5
    expect(out.filter((l) => l.endsWith(': 1'))).toHaveLength(2);
    expect(out[out.length - 1]).toMatch(/: 0$/);
  });
  it('is 0 for a bot with no fuel to move on', async () => {
    const m = world(open(12, 8));
    const u = m.spawn(0, await addDesign(m, 0, EAST), 5, 2, 0);
    expect(lines(m, u.id, 4).every((l) => l.endsWith(': 0'))).toBe(true);
    expect(u.x).toBe(5);
  });
});

describe('fired()', () => {
  const SHOOT = `let target: i32 = 0;
export function tick(): void {
  logi(now(), fired());
  const n = scan();
  for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) != faction()) target = seenId(i);
  if (target) fire(target);
}`;
  it('is 1 after a shot that landed and 0 after one at a target out of range', async () => {
    const m = world(open(20, 8));
    const gun = await addDesign(m, 0, SHOOT, { weapon: 2, sensor: 2 });
    const near = m.spawn(0, gun, 5, 3, 50), far = m.spawn(0, gun, 12, 1, 50);
    const victim = m.spawn(1, await addDesign(m, 1, IDLE, { armour: 3 }), 7, 3, 50);
    const recs = run(m, 3);
    expect(logsOf(recs, near.id)).toEqual(['0: 0', '1: 1', '2: 1']);
    expect(victim.hp).toBeLessThan(55);
    far.x = 12; // it never sees the target, so it never asks
    expect(logsOf(recs, far.id).every((l) => l.endsWith(': 0'))).toBe(true);
    // a target it knows of but cannot reach: asked for, not carried out
    near.x = 1; near.y = 5;
    const later = logsOf(run(m, 3), near.id);
    expect(later[later.length - 1]).toMatch(/: 0$/);
  });
});

describe('pathDir', () => {
  it('answers -1 when already there and -2 when the ground it knows has no way', async () => {
    const rows = open(9, 8);
    for (const y of [2, 3, 4]) rows[y] = rows[y].slice(0, 5) + '###' + rows[y].slice(8);
    rows[3] = rows[3].slice(0, 6) + '.' + rows[3].slice(7);   // (6,3) is walled in on every side
    const SRC = `export function tick(): void { if (now() == 1) { logi(1, pathDir(posX(), posY())); logi(2, pathDir(1, 5)); } }`;
    const m = world(rows, { sites: [{ x: 0, y: 0 }, { x: 8, y: 7 }] });
    const shut = m.spawn(0, await addDesign(m, 0, SRC), 6, 3, 50);
    const free = m.spawn(0, await addDesign(m, 0, SRC), 3, 3, 50);
    const recs = run(m, 2);
    expect(logsOf(recs, shut.id)).toEqual(['1: -1', '2: -2']);
    expect(logsOf(recs, free.id)[0]).toBe('1: -1');
    expect(Number(logsOf(recs, free.id)[1].slice(3))).toBeGreaterThanOrEqual(0);
  });
});

describe('fleet()', () => {
  const COUNT = `export function tick(): void { logi(now() * 10 + 0, fleet(0)); logi(now() * 10 + 1, fleet(1)); logi(now() * 10 + 2, fleet(-1)); logi(now() * 10 + 3, fleet(5)); }`;
  it('counts a base\'s living bots by blueprint, and all of them', async () => {
    const m = world(open(24, 10), { sites: [{ x: 3, y: 3 }, { x: 20, y: 6 }] });
    const a = await addDesign(m, 0, IDLE), b = await addDesign(m, 0, 'export function tick(): void { now(); }');
    const prog = await addDesign(m, 0, COUNT, {}, 'base');
    expect(m.apply([{ t: 'baseProgram', faction: 0, designId: prog, blueprints: [a, b] }])[0]).toEqual({ ok: true });
    const base = m.state.factions[0].baseId;
    const one = m.spawn(0, a, 10, 3, 50); m.spawn(0, a, 11, 3, 50); m.spawn(0, b, 12, 3, 50);
    m.spawn(1, await addDesign(m, 1, IDLE), 13, 3, 50);   // another faction's bot is nobody's fleet
    expect(logsOf(run(m, 1), base)).toEqual(['0: 2', '1: 1', '2: 3', '3: -1']);
    one.hp = 0;
    run(m, 1);
    expect(logsOf(run(m, 1), base).slice(0, 3)).toEqual(['20: 1', '21: 1', '22: 2']);
  });
  it('is -1 for a bot', async () => {
    const m = world(open(12, 8));
    const u = m.spawn(0, await addDesign(m, 0, `export function tick(): void { if (now() == 0) logi(1, fleet(-1)); }`), 5, 2, 50);
    expect(logsOf(run(m, 1), u.id)).toEqual(['1: -1']);
  });
});
