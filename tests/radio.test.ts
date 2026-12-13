import { describe, it, expect } from 'vitest';
import { receive, amplitude, type Tx } from '../src/sim/radio';
import { world, open, addDesign, run, logsOf, IDLE } from './helpers';
import { PARTS, txCost, designStats } from '../src/config';
import { BASIC } from './helpers';

const tx = (from: number, x: number, y: number, ch: number, word: number, power: number): Tx => ({ from, x, y, ch, word, power });
const at = (x: number, y: number) => ({ id: 99, x, y });

describe('radio reception', () => {
  it('reaches receivers within the power radius and no further', () => {
    const t = [tx(1, 0, 0, 2, 0xabc, 5)];
    expect(receive(t, at(5, 0), null, 50).map((r) => r.word)).toEqual([0xabc]);
    expect(receive(t, at(3, 4), null, 50).length).toBe(1);
    expect(receive(t, at(6, 0), null, 50)).toEqual([]);
    expect(receive(t, at(4, 4), null, 50)).toEqual([]);
  });
  it('a receiver tuned to one channel hears only that channel', () => {
    const t = [tx(1, 0, 0, 2, 7, 5), tx(2, 1, 0, 3, 9, 5)];
    expect(receive(t, at(2, 0), [3], 50).map((r) => [r.ch, r.word])).toEqual([[3, 9]]);
    expect(receive(t, at(2, 0), null, 50).map((r) => [r.ch, r.word])).toEqual([[2, 7], [3, 9]]);
  });
  it('XORs signals at least half as loud as the loudest', () => {
    const a = tx(1, 0, 0, 1, 0xff00, 6), b = tx(2, 4, 0, 1, 0x0ff0, 6);
    const got = receive([a, b], at(2, 0), null, 50);
    expect(got.length).toBe(1);
    expect(got[0].word).toBe(0xff00 ^ 0x0ff0);
  });
  it('drops signals less than half as loud as the loudest', () => {
    const loud = tx(1, 1, 0, 1, 0x1111, 6), quiet = tx(2, 5, 0, 1, 0x2222, 6);
    // receiver at (0,0): d2 = 1 and 25
    expect(amplitude(6, 25) * 2).toBeLessThan(amplitude(6, 1));
    expect(receive([loud, quiet], at(0, 0), null, 50).map((r) => r.word)).toEqual([0x1111]);
  });
  it('mixes three signals by the same rule', () => {
    const a = tx(1, 1, 0, 1, 1, 6), b = tx(2, 0, 1, 1, 2, 6), c = tx(3, 5, 0, 1, 4, 6);
    expect(receive([a, b, c], at(0, 0), null, 50)[0].word).toBe(1 ^ 2);
    const d = tx(3, -1, 0, 1, 4, 6);
    expect(receive([a, b, d], at(0, 0), null, 50)[0].word).toBe(1 ^ 2 ^ 4);
  });
  it('reports the bearing and strength of the loudest signal', () => {
    const north = tx(1, 0, -1, 1, 1, 6), east = tx(2, 3, 0, 1, 2, 6);
    const r = receive([north, east], at(0, 0), null, 50)[0];
    expect(r.bearing).toBe(0);
    expect(r.strength).toBe(amplitude(6, 1));
  });
  it('a transmitter does not hear itself', () => {
    expect(receive([tx(99, 0, 0, 1, 5, 6)], at(0, 0), null, 50)).toEqual([]);
  });
  it('a louder transmitter is louder at the same distance', () => {
    expect(amplitude(9, 16)).toBeGreaterThan(amplitude(5, 16));
    expect(amplitude(5, 4)).toBeGreaterThan(amplitude(5, 16));
  });
});

describe('radio in a match', () => {
  const SEND = (ch: number, power: number) => `export function tick(): void { if (now() == 0) transmit(${ch}, 0x1234, ${power}); }`;
  const HEAR = (ch: number) => `export function tick(): void { listen(${ch}); for (let i = 0; i < radioCount(); i++) log(now().toString() + " " + radioChannel(i).toString() + " " + radioWord(i).toString() + " " + radioBearing(i).toString()); }`;
  it('delivers next tick to bots tuned to the channel, and costs energy by power', async () => {
    const m = world(open(30, 10));
    const s = m.spawn(0, await addDesign(m, 0, SEND(3, 5)), 10, 5);
    const big = m.spawn(0, await addDesign(m, 0, SEND(5, 13), { antenna: 3 }), 10, 7);
    const on = m.spawn(1, await addDesign(m, 1, HEAR(3)), 14, 5);
    const off = m.spawn(1, await addDesign(m, 1, HEAR(2)), 14, 4);
    const far = m.spawn(1, await addDesign(m, 1, HEAR(3)), 16, 5);
    m.setCharge(s, 200); m.setCharge(big, 500);
    const cost = (u: typeof s, from: number) => from + 2 * PARTS.plant.watts[1] - m.chargeOf(u); // two ticks of plant, less what the program took
    const recs = run(m, 2);
    expect(logsOf(recs, on.id)).toEqual([`1 3 ${0x1234} 12`]);
    expect(logsOf(recs, off.id)).toEqual([]);
    expect(logsOf(recs, far.id)).toEqual([]);
    expect(cost(s, 200) - txCost(5)).toBeGreaterThanOrEqual(0);
    expect(cost(s, 200) - txCost(5)).toBeLessThan(5);
    expect(cost(big, 500) - txCost(13)).toBeGreaterThanOrEqual(0);
    expect(cost(big, 500) - txCost(13)).toBeLessThan(5);
    expect(txCost(13)).toBeGreaterThan(txCost(5));
    expect(recs[0].tx).toContainEqual([s.id, 3, 0x1234, 5]);
    expect(recs[0].rx.some((r) => r[0] === on.id && r[2] === 0x1234)).toBe(true);
  });
  it('clamps power to the antenna and refuses bots with no antenna', async () => {
    const m = world(open(30, 10));
    const s = m.spawn(0, await addDesign(m, 0, SEND(3, 99)), 10, 5);
    const mute = m.spawn(0, await addDesign(m, 0, SEND(3, 5), { antenna: 0 }), 10, 3);
    const recs = run(m, 1);
    expect(recs[0].tx).toEqual([[s.id, 3, 0x1234, designStats(BASIC).txRange]]);
    expect(m.chargeOf(mute)).toBe(designStats(BASIC).battery - 1); // a few program steps, and no transmission
  });
  it('a base hears every channel and keeps a log for its agent', async () => {
    const m = world(open(30, 10));
    const base = m.unit(m.state.factions[0].baseId)!;
    m.spawn(1, await addDesign(m, 1, SEND(6, 5)), base.x + 3, base.y);
    m.spawn(1, await addDesign(m, 1, SEND(1, 5)), base.x, base.y + 3);
    run(m, 2);
    const heard = m.state.factions[0].heard;
    expect(heard.map((h) => h.ch).sort()).toEqual([1, 6]);
    expect(heard[0].tick).toBe(1);
    expect(heard.every((h) => h.word === 0x1234)).toBe(true);
  });
  it('two overlapping senders jam each other into an XOR at the receiver', async () => {
    const m = world(open(30, 10));
    const A = `export function tick(): void { if (now() == 0) transmit(3, 0x00ff, 5); }`;
    const B = `export function tick(): void { if (now() == 0) transmit(3, 0x0f0f, 5); }`;
    m.spawn(0, await addDesign(m, 0, A), 10, 5);
    m.spawn(1, await addDesign(m, 1, B), 14, 5);
    const r = m.spawn(1, await addDesign(m, 1, HEAR(3)), 12, 5);
    const recs = run(m, 2);
    expect(logsOf(recs, r.id).length).toBe(1);
    expect(logsOf(recs, r.id)[0].split(' ')[2]).toBe(String(0x00ff ^ 0x0f0f));
  });
});
