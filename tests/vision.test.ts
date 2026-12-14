import { describe, it, expect } from 'vitest';
import { world, open, addDesign, run, logsOf, IDLE } from './helpers';
import { PARTS } from '../src/config';

// One cheap numeric log line per field: "<index><field>: value", fields 0..5 = kind, id, faction, x, y, hp.
const LOOK = `export function tick(): void { const n = scan(); logi(99, n); for (let i = 0; i < n; i++) { logi(i * 10, seenKind(i)); logi(i * 10 + 1, seenId(i)); logi(i * 10 + 2, seenFaction(i)); logi(i * 10 + 3, seenX(i)); logi(i * 10 + 4, seenY(i)); logi(i * 10 + 5, seenHp(i)); } }`;

// Just where each seen thing is.
const WHERE = `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) { logi(1, seenX(i)); logi(2, seenY(i)); } }`;

describe('sight', () => {
  it('sees units within the sensor radius, with faction and id, nearest first', async () => {
    const m = world(open(30, 12), { deposits: [{ x: 11, y: 6, kind: 'crystal', amount: 40 }] });
    const eye = m.spawn(0, await addDesign(m, 0, LOOK), 10, 5); // sensor level 1: radius 3
    const idle = await addDesign(m, 1, IDLE);
    const near = m.spawn(1, idle, 13, 5), far = m.spawn(1, idle, 14, 5);
    const out = logsOf(run(m, 1), eye.id);
    expect(out).toEqual([
      '99: 2',
      '0: 5', '1: 0', '2: -1', '3: 11', '4: 6', '5: 40',
      '10: 1', `11: ${near.id}`, '12: 1', '13: 13', '14: 5', `15: ${near.hp}`,
    ]);
    expect(out.join(' ')).not.toContain(String(far.id));
  });
  it('lists things equally near in the same order, relative to the middle of the map, whichever way the map is turned', async () => {
    // Three ores two cells from the bot: one towards the middle, one level with it, one away. A quarter turn at a time.
    const N = 12, turn = (k: number, x: number, y: number): [number, number] => { for (let i = 0; i < k; i++) [x, y] = [N - 1 - y, x]; return [x, y]; };
    const order = async (k: number) => {
      const at = (x: number, y: number) => { const [tx, ty] = turn(k, x, y); return { x: tx, y: ty }; };
      const m = world(open(N, N), { sites: [at(10, 1), at(1, 10)], deposits: [[5, 3], [3, 5], [1, 3]].map(([x, y]) => ({ ...at(x, y), kind: 'ore' as const, amount: 9 })) });
      const eye = m.spawn(0, await addDesign(m, 0, WHERE), at(3, 3).x, at(3, 3).y);
      const out = logsOf(run(m, 1), eye.id).map((l) => Number(l.split(' ')[1]));
      expect(out.length).toBe(6);
      // Each seen thing's place, turned back to how the first map has it.
      return [0, 1, 2].map((i) => { let [x, y] = [out[2 * i], out[2 * i + 1]]; for (let j = 0; j < (4 - k) % 4; j++) [x, y] = [N - 1 - y, x]; return `${x},${y}`; });
    };
    const first = await order(0);
    expect(first).toEqual(['5,3', '3,5', '1,3']);   // the far side last; of the two facing the middle, the clockwise one
    for (const k of [1, 2, 3]) expect(await order(k), `turned ${k} quarter(s)`).toEqual(first);
  });
  it('walls block sight', async () => {
    const m = world(['..........', '..........', '....#.....', '..........', '..........', '..........', '..........', '..........'], { sites: [{ x: 0, y: 7 }, { x: 9, y: 7 }] });
    const eye = m.spawn(0, await addDesign(m, 0, LOOK), 3, 2);
    m.spawn(1, await addDesign(m, 1, IDLE), 5, 2);
    expect(logsOf(run(m, 1), eye.id)).toEqual(['99: 0']);
  });
});

describe('links', () => {
  it('with range radio (older replays), links through a chain when each hop is within both antennas, and remembers where a unit was last linked', async () => {
    const R = PARTS.antenna.range[1];
    const m = world(open(60, 8), { sites: [{ x: 1, y: 4 }, { x: 58, y: 4 }], rules: { radio: 'range' } });
    const d = await addDesign(m, 0, IDLE); // antenna level 1
    const a = m.spawn(0, d, 1 + R, 4);      // one hop from the base
    const b = m.spawn(0, d, 1 + 2 * R, 4);  // one hop from a; within the base's range but beyond b's own
    const lone = m.spawn(0, d, 3 + 3 * R, 4);
    run(m, 2);
    expect([a.linked, b.linked, lone.linked]).toEqual([true, true, false]);
    expect(lone.lastLinked).toBeNull();
    a.hp = 0;
    run(m, 1);
    expect(b.linked).toBe(false);
    expect(b.lastLinked).toEqual({ tick: 1, x: 1 + 2 * R, y: 4 });
    expect(m.state.factions[0].events.some((e) => e.type === 'lost' && e.id === a.id)).toBe(true);
  });
  it('does not tell the owner about the loss of a unit that was out of contact', async () => {
    const m = world(open(40, 8), { sites: [{ x: 1, y: 4 }, { x: 38, y: 4 }] });
    const lone = m.spawn(0, await addDesign(m, 0, IDLE, { antenna: 0 }), 20, 4);
    run(m, 1);
    lone.hp = 0;
    run(m, 1);
    expect(m.state.factions[0].events.some((e) => e.type === 'lost')).toBe(false);
  });
});
