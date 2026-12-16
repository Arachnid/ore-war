import { describe, it, expect } from 'vitest';
import { world, open, addDesign, run, IDLE, tell } from './helpers';
import { PARTS, RULES } from '../src/config';
import type { Match } from '../src/sim/sim';
import type { Unit } from '../src/sim/types';

const N = 0, E = 1, S = 2, W = 3, NE = 4, SE = 5, SW = 6, NW = 7;
const FOUR = { diagonal: false };
// Steps the way it was told by touch, every tick it can. Drive 3: one step a tick.
const STEP = `let d: i32 = -1; export function tick(): void { if (touchCount() > 0) d = touchByte(0, 0); if (d >= 0) move(d); }`;

async function walkers(m: Match, list: [faction: number, x: number, y: number, dir: number][]): Promise<Unit[]> {
  const designs = new Map<number, number>();
  const out: Unit[] = [];
  for (const [f, x, y, dir] of list) {
    if (!designs.has(f)) designs.set(f, await addDesign(m, f, STEP, { drive: 3, hitch: 1 }));
    out.push(tell(m, m.spawn(f, designs.get(f)!, x, y), [dir]));
  }
  return out;
}
const at = (us: Unit[]) => us.map((u) => `${u.x},${u.y}`);

describe('moves resolve all at once', () => {
  it('a line of bots all stepping the same way moves together, whatever order their ids are in', async () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const m = world(open(20, 12), { seed });
      const east = await walkers(m, [[0, 5, 3, E], [0, 6, 3, E], [0, 7, 3, E], [0, 8, 3, E]]);
      const west = await walkers(m, [[0, 8, 6, W], [0, 7, 6, W], [0, 6, 6, W], [0, 5, 6, W]]);
      run(m, 1);
      expect(at(east), `seed ${seed}`).toEqual(['6,3', '7,3', '8,3', '9,3']);
      expect(at(west), `seed ${seed}`).toEqual(['7,6', '6,6', '5,6', '4,6']);
    }
  });

  it('a ring of bots each stepping into the next one\'s cell turns round together', async () => {
    for (const seed of [1, 2, 3]) {
      const m = world(open(12, 12), { seed });
      // (4,4) E -> (5,4) S -> (5,5) W -> (4,5) N -> (4,4)
      const ring = await walkers(m, [[0, 4, 4, E], [1, 5, 4, S], [0, 5, 5, W], [1, 4, 5, N]]);
      run(m, 1);
      expect(at(ring), `seed ${seed}`).toEqual(['5,4', '5,5', '4,5', '4,4']);
    }
  });

  it('a chain stopped at its head stops all the way back, and nobody pays for a move not made', async () => {
    const m = world(open(20, 12));
    const chain = await walkers(m, [[0, 5, 3, E], [0, 6, 3, E], [0, 7, 3, E]]);
    m.spawn(1, await addDesign(m, 1, IDLE), 8, 3);
    const charge = chain.map((u) => m.chargeOf(u));
    run(m, 3);
    expect(at(chain)).toEqual(['5,3', '6,3', '7,3']);
    expect(chain.map((u) => m.chargeOf(u))).toEqual(charge.map((c) => c - 1)); // a full battery, less a few program steps
    expect(chain.map((u) => u.cooldown)).toEqual([0, 0, 0]);
  });

  it('friendly bots meeting head-on pass each other', async () => {
    const m = world(open(20, 12));
    const [a, b] = await walkers(m, [[0, 5, 3, E], [0, 6, 3, W]]);
    m.setCharge(a, 300);
    run(m, 1);
    expect(at([a, b])).toEqual(['6,3', '5,3']);
    expect(m.chargeOf(a)).toBeLessThanOrEqual(300 + PARTS.plant.watts[1] - RULES.moveEnergy);
    expect(m.chargeOf(a)).toBeGreaterThan(300 + PARTS.plant.watts[1] - RULES.moveEnergy - 3);
  });

  it('enemies meeting head-on block each other and pay nothing', async () => {
    const m = world(open(20, 12));
    const [a, b] = await walkers(m, [[0, 5, 3, E], [1, 6, 3, W]]);
    const charge = [m.chargeOf(a), m.chargeOf(b)];
    run(m, 4);
    expect(at([a, b])).toEqual(['5,3', '6,3']);
    expect([m.chargeOf(a), m.chargeOf(b)]).toEqual(charge.map((c) => c - 1));
  });

  it('two bots stepping into the same cell: exactly one gets it, and which one is the luck of the draw', async () => {
    const winners = new Set<string>();
    for (let seed = 1; seed <= 16; seed++) {
      const m = world(open(12, 12), { seed });
      const [a, b] = await walkers(m, [[0, 4, 5, E], [0, 6, 5, W]]);
      const charge = [m.chargeOf(a), m.chargeOf(b)];
      run(m, 1);
      const moved = [a, b].filter((u) => u.x === 5);
      expect(moved.length, `seed ${seed}`).toBe(1);
      const loser = moved[0] === a ? b : a;
      expect(m.chargeOf(loser)).toBe(charge[moved[0] === a ? 1 : 0] - 1);
      winners.add(moved[0] === a ? 'from the west' : 'from the east');
    }
    expect(winners.size).toBe(2);
  });

  it('a contest is decided the same way whichever compass side each bot comes from', async () => {
    // The same two bots (same ids, same seed) meeting at a cell, the second time with the board turned a quarter.
    const play = async (turn: boolean) => {
      const m = world(open(13, 13), { seed: 7 });
      const t = (x: number, y: number, d: number): [number, number, number, number] => (turn ? [0, 12 - y, x, (d + 1) % 4] : [0, x, y, d]);
      const us = await walkers(m, [t(4, 6, E), t(8, 6, W)]);
      run(m, 2);
      return us.map((u) => (turn ? `${u.y},${12 - u.x}` : `${u.x},${u.y}`));
    };
    expect(await play(true)).toEqual(await play(false));
  });

  it('a wreck towed by a bot in a moving chain goes with it', async () => {
    const m = world(open(20, 12));
    const v = m.spawn(1, await addDesign(m, 1, IDLE), 9, 9);
    run(m, 1); v.hp = 0; run(m, 1);
    const [tail, head] = await walkers(m, [[0, 5, 3, E], [0, 6, 3, E]]);
    const w = m.state.wrecks[0];
    w.carriedBy = tail.id; w.x = tail.x; w.y = tail.y; tail.towing = w.id;
    run(m, 1);
    expect(at([tail, head])).toEqual(['6,3', '7,3']);
    expect([w.x, w.y]).toEqual([6, 3]);
    expect([tail.cooldown, head.cooldown]).toEqual([RULES.towSlowdown, 1]); // drive 3 steps every tick; towing slows it
  });
});

describe('pathDir and the bots next to it', () => {
  const PROBE = (x: number, y: number) => `export function tick(): void { logi(0, pathDir(${x}, ${y})); }`;
  const dirOf = async (m: Match, x: number, y: number, tx: number, ty: number, teach = false): Promise<number> => {
    const b = m.spawn(0, await addDesign(m, 0, PROBE(tx, ty)), x, y);
    if (teach) m.teach(b.id);
    const r = m.tick();
    return Number(r.logs.find((l) => l[0] === b.id)![1].split(': ')[1]);
  };

  it('steps round a unit in the next cell when there is another way', async () => {
    const m = world(open(20, 12), { rules: FOUR });
    m.spawn(1, await addDesign(m, 1, IDLE), 6, 5);
    expect([N, S]).toContain(await dirOf(m, 5, 5, 12, 5));
    // With diagonal moves the way round starts with a diagonal.
    const m8 = world(open(20, 12));
    m8.spawn(1, await addDesign(m8, 1, IDLE), 6, 5);
    expect([NE, SE]).toContain(await dirOf(m8, 5, 5, 12, 5));
  });

  it('pays no heed to a unit two cells off', async () => {
    const m = world(open(20, 12));
    m.spawn(1, await addDesign(m, 1, IDLE), 7, 5);
    expect(await dirOf(m, 5, 5, 12, 5)).toBe(E);
  });

  it('goes the plain way when the unit next to it leaves no other route', async () => {
    const rows = open(20, 8);
    rows[1] = '####################'; rows[3] = '####################';
    const m = world(rows, { sites: [{ x: 0, y: 0 }, { x: 19, y: 7 }] });
    m.spawn(1, await addDesign(m, 1, IDLE), 6, 2);
    expect(await dirOf(m, 5, 2, 12, 2)).toBe(E);
  });

  it('goes round a unit beside it only if that costs at most two more steps; otherwise it keeps to the plain way', async () => {
    const rows = open(20, 8);
    rows[0] = '####################'; rows[3] = '####################';
    // A loop over the passage: round the bot at (6,2) by (5,1),(6,1),(7,1) is 2 steps longer.
    rows[1] = '#####...############';
    const m = world(rows, { sites: [{ x: 0, y: 6 }, { x: 19, y: 7 }], rules: FOUR });
    m.spawn(1, await addDesign(m, 1, IDLE), 6, 2);
    expect(await dirOf(m, 5, 2, 12, 2, true)).toBe(N);
    // With diagonal moves, round by (6,1) is two diagonals, 3 steps for the plain 2: taken, by its first diagonal.
    const m8 = world(rows, { sites: [{ x: 0, y: 6 }, { x: 19, y: 7 }] });
    m8.spawn(1, await addDesign(m8, 1, IDLE), 6, 2);
    expect(await dirOf(m8, 5, 2, 12, 2, true)).toBe(NE);
    // A taller loop: round by (5,1),(5,0),(6,0),(7,0),(7,1) is 4 steps longer, and no diagonal cuts it short (each
    // would cut past the rock at (6,1)).
    rows[0] = '#####...############'; rows[1] = '#####.#.############';
    for (const rules of [FOUR, {}]) {
      const m2 = world(rows, { sites: [{ x: 0, y: 6 }, { x: 19, y: 7 }], rules });
      m2.spawn(1, await addDesign(m2, 1, IDLE), 6, 2);
      expect(await dirOf(m2, 5, 2, 12, 2, true)).toBe(E);
    }
  });

  const GOTO = `let gx: i32 = -1; let gy: i32 = -1; export function tick(): void { if (touchCount() > 0) { gx = touchByte(0, 0); gy = touchByte(0, 1); } const d = pathDir(gx, gy); if (d >= 0) move(d); }`;
  it('two friendly bots following pathDir head-on through a passage pass each other and both arrive', async () => {
    const rows = open(20, 8);
    rows[1] = '####################'; rows[3] = '####################';
    const m = world(rows, { sites: [{ x: 0, y: 6 }, { x: 19, y: 7 }] });
    const d = await addDesign(m, 0, GOTO, { drive: 3 });
    const a = tell(m, m.spawn(0, d, 3, 2), [16, 2]), b = tell(m, m.spawn(0, d, 16, 2), [3, 2]);
    run(m, 30);
    expect(at([a, b])).toEqual(['16,2', '3,2']);
  });

  it('two friendly bots following pathDir head-on in the open step round each other', async () => {
    const m = world(open(20, 12));
    const d = await addDesign(m, 0, GOTO, { drive: 3, plant: 3 });
    const a = tell(m, m.spawn(0, d, 3, 5), [16, 5]), b = tell(m, m.spawn(0, d, 16, 5), [3, 5]);
    run(m, 30);
    expect(at([a, b])).toEqual(['16,5', '3,5']);
  });
});

describe('diagonal moves', () => {
  it('a diagonal step takes half as long again as a straight one: drive 3 steps 1, 2, 1, 2 ticks apart', async () => {
    const m = world(open(30, 30));
    const [u] = await walkers(m, [[0, 5, 20, NE]]);
    const seen: string[] = [];
    for (let t = 0; t < 7; t++) { m.tick(); seen.push(`${u.x},${u.y}`); }
    // Steps on ticks 1, 2, 4, 5, 7: 1, 2, 1, 2 ticks apart.
    expect(seen).toEqual(['6,19', '7,18', '7,18', '8,17', '9,16', '9,16', '10,15']);
  });

  it('costs half as much energy again as a straight step', async () => {
    const drawn = async (dir: number) => {
      const m = world(open(30, 30));
      const [u] = await walkers(m, [[0, 10, 10, dir]]);
      m.tick();                          // the order arrives
      m.setCharge(u, 1000);
      const before = m.chargeOf(u);
      m.tick();                          // one step
      expect(u.x !== 10 || u.y !== 10).toBe(true);
      return before - m.chargeOf(u);
    };
    expect((await drawn(NE)) - (await drawn(N))).toBe(RULES.moveEnergy / 2);
  });

  it('never cuts past a corner of rock, forest or water', async () => {
    for (const block of ['#', '^', '~']) {
      const rows = open(12, 12);
      rows[4] = rows[4].slice(0, 6) + block + rows[4].slice(7);  // (6,4): the cell east of the bot
      const m = world(rows);
      const [u, v] = await walkers(m, [[0, 5, 4, NE], [0, 5, 8, SE]]);
      run(m, 3);
      expect(`${u.x},${u.y}`, block).toBe('5,4');       // NE would cut past (6,4)
      expect(`${v.x},${v.y}`).not.toBe('5,8');          // nothing in the way of the other
    }
  });

  it('two enemy bots crossing diagonally in one square block each other; friends cross', async () => {
    const m = world(open(12, 12));
    const us = await walkers(m, [[0, 4, 4, SE], [1, 5, 4, SW]]);
    run(m, 1);
    expect(at(us)).toEqual(['4,4', '5,4']);
    const m2 = world(open(12, 12));
    const fr = await walkers(m2, [[0, 4, 4, SE], [0, 5, 4, SW]]);
    run(m2, 1);
    expect(at(fr)).toEqual(['5,5', '4,5']);
  });

  it('mines diagonally; with diagonal moves off, move() and mine() refuse 4-7', async () => {
    const MINE = `export function tick(): void { log('m: ' + mine(4).toString() + ' v: ' + (now() > 5 ? move(5) : 0).toString()); }`;
    for (const [rules, want] of [[{}, 'm: 1 v: 0'], [FOUR, 'm: 0 v: 0']] as const) {
      const m = world(open(12, 12), { rules, deposits: [{ x: 6, y: 4, kind: 'ore', amount: 100 }] });
      const b = m.spawn(0, await addDesign(m, 0, MINE, { cargo: 1, cpu: 2 }), 5, 5);
      const r = m.tick();
      expect(r.logs.find((l) => l[0] === b.id)![1]).toBe(want);
      if (rules === FOUR) expect(b.ore).toBe(0); else expect(b.ore).toBe(RULES.mineRate);
      // Later it asks to step SE: refused with four ways only.
      const later = run(m, 6).at(-1)!;
      expect(later.logs.find((l) => l[0] === b.id)![1]).toBe(rules === FOUR ? 'm: 0 v: 0' : 'm: 1 v: 1');
    }
  });

  it('pathDir() leads to a cell straight beside a deposit, so code that looks N, E, S and W for it finds it', async () => {
    const GO = `export function tick(): void { const d = pathDir(9, 9); log('d: ' + d.toString()); if (d >= 0) move(d); }`;
    const m = world(open(14, 14), { deposits: [{ x: 9, y: 9, kind: 'ore', amount: 100 }] });
    const b = m.spawn(0, await addDesign(m, 0, GO, { drive: 3 }), 3, 3);
    run(m, 30);
    expect(Math.abs(b.x - 9) + Math.abs(b.y - 9)).toBe(1);
  });
});
