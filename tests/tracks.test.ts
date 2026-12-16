import { describe, expect, it } from 'vitest';
import { PALETTES } from '../viewer/src/biomes';
import { TSUB } from '../viewer/src/terrain';
import { CHECKPOINT, E, N, NE, NONE, NW, S, SE, SW, Tracks, W, cellMark, cutMarks, wear } from '../viewer/src/tracks';

/** Frames of one bot (id 1) at the cells given, and a base (id 0) that never moves. */
function frames(path: [number, number][]) {
  const ticks = path.map(([x, y]) => ({ units: [[0, 1, 0, 0, 0], [1, 0, 0, x, y]] }));
  return { length: ticks.length, frame: (i: number) => ticks[Math.max(0, Math.min(i, ticks.length - 1))] };
}
const W6 = 6, H6 = 6, TW = W6 * TSUB;
/** The counts in one cell, by texel (row * TSUB + column), leaving out zeros. */
function cell(t: Tracks, x: number, y: number): Record<number, number> {
  const out: Record<number, number> = {};
  for (let k = 0; k < TSUB * TSUB; k++) {
    const n = t.passes[(y * TSUB + Math.floor(k / TSUB)) * TW + x * TSUB + (k % TSUB)];
    if (n) out[k] = n;
  }
  return out;
}
/** One cell's texels as rows of '#' (marked) and '.'. */
const grid = (m: number[]) => Array.from({ length: TSUB }, (_, r) => Array.from({ length: TSUB }, (_, c) => (m.includes(r * TSUB + c) ? '#' : '.')).join(''));
const once = (texels: number[]) => Object.fromEntries(texels.map((k) => [k, 1]));
const total = (t: Tracks) => t.passes.reduce((a, b) => a + b, 0);

describe('wear', () => {
  it('marks snow from the first pass, other ground only after several', () => {
    expect(wear(1, PALETTES.frost.track)).toBeGreaterThan(0.3);
    expect(wear(2, PALETTES.frost.track)).toBe(PALETTES.frost.track.most);
    for (const b of ['meadow', 'mesa'] as const) {
      const look = PALETTES[b].track;
      expect(wear(2, look)).toBe(0);
      expect(wear(3, look)).toBeGreaterThan(0);
      expect(wear(6, look)).toBeGreaterThan(wear(3, look));
      expect(wear(50, look)).toBe(look.most);
    }
  });
});

describe('cellMark', () => {
  it('draws straight ways, curved turns and diagonals half a cell wide', () => {
    expect(grid(cellMark(W, E, false))).toEqual(['....', '####', '####', '....']);
    expect(grid(cellMark(N, S, false))).toEqual(['.##.', '.##.', '.##.', '.##.']);
    expect(grid(cellMark(W, S, false))).toEqual(['....', '##..', '###.', '.##.']);
    expect(grid(cellMark(W, S, false, true))).toEqual(['....', '#...', '##..', '###.']);
    expect(grid(cellMark(W, NONE, false))).toEqual(['....', '##..', '##..', '....']);
    expect(cellMark(NONE, NONE, false)).toEqual([]);
  });
  it('draws treads at the sides instead', () => {
    expect(grid(cellMark(W, E, true))).toEqual(['####', '....', '....', '####']);
    expect(grid(cellMark(W, S, true))).toEqual(['##..', '..#.', '...#', '#..#']);
    // On a slant each tread is a staircase whose texels meet edge to edge, not a dotted line.
    expect(grid(cellMark(W, S, true, true))).toEqual(['#...', '##..', '.##.', '#.##']);
  });
  it('draws diagonal steps from corner to corner, and bends between a side and a corner through the middle', () => {
    expect(grid(cellMark(SW, NE, false))).toEqual(['..##', '.###', '###.', '##..']);
    expect(grid(cellMark(NW, SE, false))).toEqual(['##..', '###.', '.###', '..##']);
    expect(grid(cellMark(SW, NE, true))).toEqual(['.##.', '##.#', '#.##', '.##.']);
    expect(grid(cellMark(W, NE, false))).toEqual(['..##', '####', '##..', '....']);
    expect(grid(cellMark(SW, NONE, false))).toEqual(['....', '.##.', '###.', '##..']);
    expect(cellMark(NE, SW, false)).toEqual(cellMark(SW, NE, false));
  });
  it('turns each way differently, and the same either way round', () => {
    const turns = [[N, E], [E, S], [S, W], [W, N]].map(([a, b]) => cellMark(a, b, false).join());
    expect(new Set(turns).size).toBe(4);
    expect(cellMark(S, W, false)).toEqual(cellMark(W, S, false));
  });
});

describe('Tracks', () => {
  it('marks the cells driven through, half the cell the bot is in, and starts where it started', () => {
    const t = new Tracks(frames([[1, 1], [2, 1], [3, 1], [4, 1]]), W6, H6);
    t.to(3);
    expect(cell(t, 1, 1)).toEqual(once(cellMark(NONE, E, false)));
    expect(cell(t, 2, 1)).toEqual(once(cellMark(W, E, false)));
    expect(cell(t, 3, 1)).toEqual(once(cellMark(W, E, false)));
    expect(cell(t, 4, 1)).toEqual(once(cellMark(W, NONE, false)));
    expect(cell(t, 5, 1)).toEqual({});
  });

  it('follows diagonal steps (rules.diagonal) through the corners of the cells', () => {
    const t = new Tracks(frames([[1, 4], [2, 3], [3, 2], [3, 1]]), W6, H6);
    t.to(3);
    expect(cell(t, 1, 4)).toEqual(once(cellMark(NONE, NE, false)));
    expect(cell(t, 2, 3)).toEqual(once(cellMark(SW, NE, false)));
    expect(cell(t, 3, 2)).toEqual(once(cellMark(SW, N, false)));
    expect(cell(t, 3, 1)).toEqual(once(cellMark(S, NONE, false)));
    // The band is wider than the point where the cells meet, so it crosses the corners of the cells cut past.
    const [east, north] = cutMarks(NE, false);
    expect([east[0], east[1], north[0], north[1]]).toEqual([1, 0, 0, -1]);
    expect(cell(t, 2, 4)).toEqual(once(east[2]));
    expect(cell(t, 1, 3)).toEqual(once(north[2]));
    expect(grid(east[2])).toEqual(['#...', '....', '....', '....']);
    expect(grid(cutMarks(NE, true)[1][2])).toEqual(['....', '....', '...#', '..##']); // treads join up from cell to cell
    expect(cell(t, 0, 4)).toEqual({});
    t.to(0);
    expect(total(t)).toBe(cellMark(NONE, NONE, false).length);
  });

  it('curves round a single turn, and draws a zigzag as a diagonal', () => {
    const turn = new Tracks(frames([[1, 1], [2, 1], [2, 2], [2, 3]]), W6, H6);
    turn.to(3);
    expect(cell(turn, 2, 1)).toEqual(once(cellMark(W, S, false)));
    const zig = new Tracks(frames([[0, 1], [1, 1], [1, 2], [2, 2], [2, 3], [3, 3]]), W6, H6);
    zig.to(2);
    expect(cell(zig, 1, 1)).toEqual(once(cellMark(W, S, false))); // one turn so far: a curve
    zig.to(5);
    expect(cell(zig, 1, 1)).toEqual(once(cellMark(W, S, false, true))); // the next turn made it a zigzag
    expect(cell(zig, 1, 2)).toEqual(once(cellMark(N, E, false, true)));
    expect(cell(zig, 2, 2)).toEqual(once(cellMark(W, S, false, true)));
    expect(cell(zig, 2, 3)).toEqual(once(cellMark(N, E, false, true)));
    expect(Math.max(...zig.passes)).toBe(1);
  });

  it('counts the same way driven again', () => {
    const there = [[1, 1], [2, 1], [3, 1]] as [number, number][];
    const t = new Tracks(frames([...there, [2, 1], ...there, [2, 1], [1, 1]]), W6, H6);
    t.to(8);
    // through cell 2 four times, straight each time
    expect(cell(t, 2, 1)).toEqual(Object.fromEntries(cellMark(W, E, false).map((k) => [k, 4])));
  });

  it('draws nothing for a bot that stands still or a base, nor for a jump it cannot follow', () => {
    const t = new Tracks(frames([[1, 1], [1, 1], [5, 5], [1, 5]]), W6, H6);
    t.to(3);
    expect(total(t)).toBe(0);
  });

  it('gives the same counts going back and forward as going straight there', () => {
    const loop: [number, number][] = [[1, 1], [2, 1], [3, 1], [3, 2], [4, 2], [4, 3], [3, 3], [2, 3], [2, 2], [1, 2]];
    const path = Array.from({ length: CHECKPOINT * 3 }, (_, i) => loop[i % loop.length]);
    const straight = new Tracks(frames(path), W6, H6, true);
    straight.to(400);
    const wandering = new Tracks(frames(path), W6, H6, true);
    wandering.to(700);
    expect(wandering.to(400)).toBeNull(); // rebuilt from the checkpoint at 256
    expect([...wandering.passes]).toEqual([...straight.passes]);
    wandering.to(10);
    expect(wandering.to(400)).not.toBeNull();
    expect([...wandering.passes]).toEqual([...straight.passes]);
    expect(wandering.to(400)).toEqual([]);
  });
});
