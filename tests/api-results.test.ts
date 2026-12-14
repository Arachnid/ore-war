// What a program can learn of its own requests a tick later (moved, fired), and a path that does not exist.
import { describe, expect, it } from 'vitest';
import type { Match } from '../src/sim/sim';
import { PARTS } from '../src/config';
import { IDLE, addDesign, logsOf, open, run, world } from './helpers';

const lines = (m: Match, id: number, n: number) => logsOf(run(m, n), id);

describe('moved()', () => {
  // Asks to go east every tick and logs, each tick, whether the last request was carried out.
  const EAST = `export function tick(): void { logi(now(), moved()); move(E); }`;
  it('is 1 the tick after a step and 0 after a request that could not be carried out', async () => {
    const rows = open(12, 8); rows[2] = '.....#......';
    const m = world(rows, { sites: [{ x: 0, y: 0 }, { x: 11, y: 7 }] });
    const u = m.spawn(0, await addDesign(m, 0, EAST, { drive: 3 }), 2, 2);
    const out = lines(m, u.id, 8);
    expect(out[0]).toBe('0: 0');           // nothing asked yet
    expect(u.x).toBe(4);                    // stopped by the mountain at x = 5
    expect(out.filter((l) => l.endsWith(': 1'))).toHaveLength(2);
    expect(out[out.length - 1]).toMatch(/: 0$/);
  });
  it('is 0 for a bot with too little in its battery, until its plant has made a step\'s worth', async () => {
    const m = world(open(12, 8));
    const u = m.spawn(0, await addDesign(m, 0, EAST), 5, 2, 0);
    expect(lines(m, u.id, 3).every((l) => l.endsWith(': 0'))).toBe(true);
    expect(u.x).toBe(5);
    expect(lines(m, u.id, 3).some((l) => l.endsWith(': 1'))).toBe(true);   // 30 W against 100 Wt a step
    expect(u.x).toBe(6);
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
    const gun = await addDesign(m, 0, SHOOT, { weapon: 2, battery: 2, sensor: 2 });
    const near = m.spawn(0, gun, 5, 3), far = m.spawn(0, gun, 12, 1);
    const victim = m.spawn(1, await addDesign(m, 1, IDLE, { armour: 3 }), 7, 3);
    const recs = run(m, 3);
    expect(logsOf(recs, near.id)).toEqual(['0: 0', '1: 1', '2: 1']);
    expect(victim.hp).toBeLessThan(PARTS.armour.hp[3]);
    far.x = 12; // it never sees the target, so it never asks
    expect(logsOf(recs, far.id).every((l) => l.endsWith(': 0'))).toBe(true);
    // a target it knows of but cannot reach: asked for, not carried out
    near.x = 1; near.y = 5;
    const later = logsOf(run(m, 3), near.id);
    expect(later[later.length - 1]).toMatch(/: 0$/);
  });
});

describe('fireMiss()', () => {
  // Fires at a unit whose id is written into the program, and logs fireMiss().
  const AT = (id: number) => `export function tick(): void { logi(now(), fireMiss()); fire(${id}); }`;
  it('says why the last shot did not land: out of range, no clear line, too little charge, target gone; 0 when it landed', async () => {
    const rows = open(20, 8); rows[1] = '.........#..........';
    const m = world(rows);
    const victim = m.spawn(1, await addDesign(m, 1, IDLE, { armour: 3 }), 10, 3);
    const walled = m.spawn(1, await addDesign(m, 1, IDLE, { armour: 3 }), 10, 1);
    const at = async (id: number, x: number, y: number, charge?: number) => m.spawn(0, await addDesign(m, 0, AT(id), { weapon: 1 }), x, y, charge);
    const hits = await at(victim.id, 8, 3), far = await at(victim.id, 2, 3), blind = await at(walled.id, 8, 1), flat = await at(victim.id, 12, 3, 0), lost = await at(99999, 5, 6);
    const recs = run(m, 3);
    const last = (u: { id: number }) => logsOf(recs, u.id)[1]; // about the shot at tick 0, made on a full battery
    expect(logsOf(recs, hits.id)[0]).toBe('0: 0'); // nothing asked yet
    expect([last(hits), last(far), last(blind), last(flat), last(lost)]).toEqual(['1: 0', '1: 1', '1: 2', '1: 3', '1: 4']);
    // The same shots, by design, for the agent's report: only bots in radio contact count.
    m.combat = [];
    for (const u of [hits, far, blind, flat, lost]) u.hp = 1000;
    const before = victim.hp;
    run(m, 1);
    const shooters = [hits, far, blind, flat, lost], linked = shooters.filter((u) => u.linked);
    const c = [...(m.combat[0] ?? new Map()).values()];
    expect(c.reduce((n, x) => n + x.ordered, 0)).toBe(linked.length);
    expect(c.reduce((n, x) => n + x.damage, 0)).toBe(linked.includes(hits) ? before - victim.hp : 0);
  });
});

describe('pathDir', () => {
  it('answers -1 when already there and -2 when the ground it knows has no way', async () => {
    const rows = open(9, 8);
    for (const y of [2, 3, 4]) rows[y] = rows[y].slice(0, 5) + '###' + rows[y].slice(8);
    rows[3] = rows[3].slice(0, 6) + '.' + rows[3].slice(7);   // (6,3) is walled in on every side
    const SRC = `export function tick(): void { if (now() == 1) { logi(1, pathDir(posX(), posY())); logi(2, pathDir(1, 5)); } }`;
    const m = world(rows, { sites: [{ x: 0, y: 0 }, { x: 8, y: 7 }] });
    const shut = m.spawn(0, await addDesign(m, 0, SRC), 6, 3);
    const free = m.spawn(0, await addDesign(m, 0, SRC), 3, 3);
    const recs = run(m, 2);
    expect(logsOf(recs, shut.id)).toEqual(['1: -1', '2: -2']);
    expect(logsOf(recs, free.id)[0]).toBe('1: -1');
    expect(Number(logsOf(recs, free.id)[1].slice(3))).toBeGreaterThanOrEqual(0);
  });
});
