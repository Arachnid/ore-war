import { describe, expect, it } from 'vitest';
import { PALETTES } from '../viewer/src/biomes';
import { TSUB } from '../viewer/src/terrain';
import { CHECKPOINT, Tracks, wear } from '../viewer/src/tracks';

/** Frames of one bot (id 1) at the cells given, and a base (id 0) that never moves. */
function frames(path: [number, number][]) {
  const ticks = path.map(([x, y]) => ({ units: [[0, 1, 0, 0, 0], [1, 0, 0, x, y]] }));
  return { length: ticks.length, frame: (i: number) => ticks[Math.max(0, Math.min(i, ticks.length - 1))] };
}
const W = 6, H = 6, TW = W * TSUB;
/** The texels worn at least once, as "col,row". */
const worn = (t: Tracks) => [...t.passes].flatMap((n, i) => (n ? [`${i % TW},${Math.floor(i / TW)}`] : []));

describe('wear', () => {
  it('marks snow from the first pass, other ground only after several', () => {
    expect(wear(1, PALETTES.frost.track)).toBeGreaterThan(0.3);
    expect(wear(2, PALETTES.frost.track)).toBe(PALETTES.frost.track.most);
    for (const b of ['meadow', 'mesa'] as const) {
      const look = PALETTES[b].track;
      expect(wear(1, look)).toBe(0);
      expect(wear(2, look)).toBe(0);
      expect(wear(3, look)).toBeGreaterThan(0);
      expect(wear(6, look)).toBeGreaterThan(wear(3, look));
      expect(wear(50, look)).toBe(look.most);
    }
  });
});

describe('Tracks', () => {
  it('wears a band two texels wide from cell to cell, counting each texel once a move', () => {
    const t = new Tracks(frames([[1, 1], [2, 1], [3, 1]]), W, H);
    expect(t.to(2)).toHaveLength(16);
    // rows 5 and 6 (the middle of row 1 of cells), from the east edge of cell 1 to the middle of cell 3
    const cols = [7, 8, 9, 10, 11, 12, 13, 14];
    expect(worn(t).sort()).toEqual(cols.flatMap((c) => [`${c},5`, `${c},6`]).sort());
    expect(Math.max(...t.passes)).toBe(1);
  });

  it('in treads, marks the two sides of the cell instead', () => {
    const t = new Tracks(frames([[1, 1], [1, 2]]), W, H, true);
    t.to(1);
    expect(worn(t).sort()).toEqual([7, 8, 9, 10].flatMap((r) => [`4,${r}`, `7,${r}`]).sort());
  });

  it('counts the same way driven again', () => {
    const there = [[1, 1], [2, 1]] as [number, number][];
    const t = new Tracks(frames([...there, ...there, ...there]), W, H);
    t.to(5);
    // five moves over the edge between cells 1 and 2: three ways east, two ways back
    expect(t.passes[5 * TW + 7]).toBe(5);
    expect(t.passes[5 * TW + 8]).toBe(5);
    expect(t.passes[5 * TW + 9]).toBe(3); // the middle of cell 2: only driven into
  });

  it('draws nothing for a bot that stands still, a base, or a jump it cannot follow', () => {
    const t = new Tracks(frames([[1, 1], [1, 1], [5, 5], [1, 5]]), W, H);
    t.to(3);
    expect(worn(t)).toEqual([]);
  });

  it('gives the same counts going back and forward as going straight there', () => {
    const path: [number, number][] = [];
    for (let i = 0; i < CHECKPOINT * 3; i++) { const k = i % 8; path.push(k < 4 ? [1 + k, 1] : [5 - (k - 4), 1]); }
    const straight = new Tracks(frames(path), W, H);
    straight.to(400);
    const wandering = new Tracks(frames(path), W, H);
    wandering.to(700);
    expect(wandering.to(400)).toBeNull(); // rebuilt from the checkpoint at 256
    expect([...wandering.passes]).toEqual([...straight.passes]);
    wandering.to(10);
    expect(wandering.to(400)).not.toBeNull();
    expect([...wandering.passes]).toEqual([...straight.passes]);
    expect(wandering.to(400)).toEqual([]);
  });
});
