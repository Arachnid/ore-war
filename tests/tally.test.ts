import { describe, expect, it } from 'vitest';
import { valueTally } from '../src/replay/tally';
import type { Replay } from '../src/replay/format';

// Units: [id, kind (0 bot, 1 base), faction, x, y, hp, charge, ore, crystal, facing, towing, linked, program, parts]
const bot = (id: number, f: number, design: number) => [id, 0, f, 0, 0, 10, 0, 0, 0, 0, 0, 0, design, design];
const base = (f: number) => [100 + f, 1, f, 0, 0, 600, 0, 0, 0, 0, 0, 0, 0, 0];
const tick = (t: number, units: number[][], ev: Record<string, unknown>[] = [], shots: number[][] = []) =>
  ({ k: 'tick', t, units, ev, shots, wrecks: [], deposits: [], tx: [], rx: [], touch: [], logs: [], traps: [], steps: [] });
const design = (id: number, faction: number, parts: Record<string, number>) => ({ k: 'design', id, faction, name: `d${id}`, kind: 'bot', parts, source: '', wasm: '' });

function replay(ticks: ReturnType<typeof tick>[], sides = 2): Replay {
  return {
    header: { k: 'header', version: 7, map: { name: 'm' } as never, seed: 1, rules: {} as never,
      parts: { gun: { cost: [0, 40, 80] }, armour: { cost: [0, 30, 60] } },
      factions: Array.from({ length: sides }, (_, i) => ({ name: `S${i}`, site: i, model: `m/${i}` })) },
    designs: [design(1, 0, { gun: 1, armour: 1 }), design(2, 1, { gun: 2, armour: 2 })] as never,
    cmds: [], wakes: [], ticks: ticks as never, mems: [], hashes: [], styles: [],
  };
}

describe('value tally', () => {
  it('credits a kill to every other side that shot the bot as it died, at its part cost', () => {
    const r = replay([
      tick(0, [base(0), base(1), bot(1, 0, 1), bot(2, 1, 2), bot(3, 2, 1)]),
      tick(1, [base(0), base(1), bot(1, 0, 1), bot(3, 2, 1)], [{ type: 'died', id: 2, faction: 1 }], [[1, 2, 5], [3, 2, 5], [2, 2, 1]]),
    ], 3);
    expect(valueTally(r)).toEqual({ destroyed: [140, 0, 140], captured: [0, 0, 0] });
  });

  it('counts a bot taken over by flashing at its part cost, and not a side reflashing its own', () => {
    const r = replay([
      tick(0, [base(0), base(1), bot(1, 0, 1), bot(2, 1, 2)]),
      tick(1, [base(0), base(1), bot(1, 0, 1), bot(2, 0, 2)], [{ type: 'flashed', id: 2, faction: 0, from: 1 }]),
      tick(2, [base(0), base(1), bot(1, 0, 1), bot(2, 0, 2)], [{ type: 'flashed', id: 1, faction: 0, from: 0 }]),
    ]);
    expect(valueTally(r)).toEqual({ destroyed: [0, 0], captured: [140, 0] });
  });

  it('gives nothing for a death no enemy shot caused, or for a base', () => {
    const r = replay([
      tick(0, [base(0), base(1), bot(1, 0, 1)]),
      tick(1, [base(1)], [{ type: 'died', id: 1, faction: 0 }, { type: 'died', id: 100, faction: 0 }], [[101, 100, 9]]),
    ]);
    expect(valueTally(r)).toEqual({ destroyed: [0, 0], captured: [0, 0] });
  });
});
