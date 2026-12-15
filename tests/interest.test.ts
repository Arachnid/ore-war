import { describe, expect, it } from 'vitest';
import { combine, interestSignals, pitchInput, PITCH_SYSTEM, readPitch, signalScore, type InterestSignals } from '../src/commentary/interest';
import type { Replay, WakeLine } from '../src/replay/format';

// Units: [id, kind (0 bot, 1 base), faction, x, y, hp, ...]
const base = (f: number, hp: number) => [100 + f, 1, f, 0, 0, hp];
const bot = (id: number, f: number) => [id, 0, f, 0, 0, 10];
const tick = (t: number, units: number[][], ev: { type: string; faction?: number }[] = []) => ({ k: 'tick', t, units, ev, wrecks: [], deposits: [], tx: [], rx: [], touch: [], shots: [], logs: [], traps: [], steps: [] });
const wake = (tick: number, faction: number, text: string, extra: Partial<WakeLine> = {}): WakeLine => ({
  k: 'wake', tick, faction, observation: { text: '' }, commands: [], dms: [], notes: '',
  transcript: [{ role: 'assistant', content: [{ type: 'reasoning', text: 'thinking' }, { type: 'text', text }] }],
  usage: { calls: 1, input: 10, cacheRead: 0, cacheWrite: 0, output: 5 }, ...extra,
});

function replay(ticks: ReturnType<typeof tick>[], wakes: WakeLine[] = [], end?: Replay['end']): Replay {
  return {
    header: { k: 'header', version: 7, map: { name: 'random-2p-1' } as never, seed: 1, rules: { tickCap: 4000 } as never, parts: {},
      factions: [{ name: 'Red', site: 0, model: 'a/red' }, { name: 'Blue', site: 1, model: 'b/blue' }] },
    designs: [], cmds: [], wakes, ticks: ticks as never, mems: [], hashes: [], styles: [], ...(end ? { end } : {}),
  };
}

describe('interest signals', () => {
  it('counts lead changes, deaths, tricks and a fallen base', () => {
    const r = replay([
      tick(0, [base(0, 600), base(1, 600), bot(1, 0), bot(2, 1)]),
      tick(50, [base(0, 600), base(1, 300), bot(1, 0), bot(2, 1)]),                 // red leads
      tick(100, [base(0, 200), base(1, 300), bot(2, 1), bot(3, 1)], [{ type: 'died', faction: 0 }, { type: 'flashed' }]), // blue leads
      tick(150, [base(0, 200), base(1, 100), bot(4, 0), bot(5, 0), bot(6, 0)], [{ type: 'captured' }, { type: 'died', faction: 1 }, { type: 'died', faction: 1 }]), // red again
      tick(160, [base(0, 200), bot(4, 0)], [{ type: 'eliminated', faction: 1 }]),
    ], [wake(0, 0, 'go'), wake(0, 1, 'go', { studied: [{ id: 2, from: 0, design: 'x' }] }), wake(100, 1, '', { skipped: 'no reply', usage: undefined })], { k: 'end', tick: 160, ranking: [0, 1] });
    const s = interestSignals(r);
    expect(s).toMatchObject({ ticks: 160, tickCap: 4000, ending: 'destroyed', leadChanges: 2, deaths: 3, flashes: 1, captures: 1, studied: 1, absent: 0.5 });
    expect(s.sides[0]).toMatchObject({ name: 'Red', base: 0.33, bots: 1, lost: 1, wakes: 1, quiet: 0 });
    expect(s.sides[1]).toMatchObject({ base: 0, bots: 0, lost: 2, wakes: 2, quiet: 1 });
    expect(s.margin).toBeGreaterThan(0.5);
  });

  it('tells a concession, a stopped match and one that ran to the cap apart', () => {
    const units = [base(0, 600), base(1, 600)];
    expect(interestSignals(replay([tick(0, units), tick(10, units, [{ type: 'conceded', faction: 1 }])])).ending).toBe('conceded');
    expect(interestSignals(replay([tick(0, units)], [], { k: 'end', tick: 0, ranking: [0, 1], stopped: 'spend-cap' })).ending).toBe('stopped');
    const level = interestSignals(replay([tick(0, units), tick(3999, units)]));
    expect(level).toMatchObject({ ending: 'cap', margin: 0, leadChanges: 0, absent: 0 });
  });

  it('scores a close, fought, decisive match above a quiet stand-off, and an absent side down', () => {
    const quiet: InterestSignals = { ticks: 4000, tickCap: 4000, ending: 'cap', leadChanges: 0, margin: 0.9, deaths: 2, flashes: 0, captures: 0, studied: 0, absent: 0, sides: [] };
    const great: InterestSignals = { ...quiet, ending: 'destroyed', leadChanges: 3, margin: 0.3, deaths: 60, flashes: 10, studied: 3 };
    expect(signalScore(quiet)).toBeLessThan(15);
    expect(signalScore(great)).toBeGreaterThan(80);
    expect(signalScore({ ...great, absent: 0.9 })).toBeLessThan(signalScore(great) / 3);
    expect(signalScore({ ...great, leadChanges: 50, deaths: 1000, flashes: 1000, margin: 0 })).toBeLessThanOrEqual(100);
  });
});

describe('the pitch', () => {
  it("gives the model the facts and each side's words, not its reasoning", () => {
    const r = replay([tick(0, [base(0, 600), base(1, 600)])], [wake(0, 0, 'Raiders out'), wake(40, 1, 'Holding the river'), wake(80, 1, '')], { k: 'end', tick: 0, ranking: [1, 0] });
    const text = pitchInput(r, interestSignals(r));
    expect(text).toContain('Red (a/red) v Blue (b/blue), map random-2p-1');
    expect(text).toContain('places Red 2, Blue 1');
    expect(text).toContain('t0: Raiders out');
    expect(text).toContain('t40: Holding the river');
    expect(text).not.toContain('thinking');
    expect(text).not.toContain('t80:');
    expect(PITCH_SYSTEM).toContain('JSON');
  });

  it('samples at most perSide wake-ups a side and cuts what each said', () => {
    const wakes = Array.from({ length: 100 }, (_, i) => wake(i * 10, 0, `word ${i} ${'x'.repeat(500)}`));
    const r = replay([tick(0, [base(0, 600), base(1, 600)])], wakes);
    const lines = pitchInput(r, interestSignals(r), 10, 50).split('\n').filter((l) => /^t\d+:/.test(l));
    expect(lines).toHaveLength(10);
    expect(lines[0].length).toBeLessThanOrEqual(56);
    expect(pitchInput(replay([tick(0, [])]), interestSignals(replay([tick(0, [])])))).toContain('(nothing)');
  });

  it('reads the JSON answer, with text around it, and refuses anything else', () => {
    expect(readPitch('Sure: {"score": 72.6, "pitch": "  A jammer exiles\\nthe army  "} done')).toEqual({ score: 73, pitch: 'A jammer exiles the army' });
    expect(readPitch('{"score": 140, "pitch": "x"}')?.score).toBe(100);
    expect(readPitch('{"score": -3, "pitch": "x"}')?.score).toBe(0);
    expect(readPitch('{"score": 50}')).toBeNull();
    expect(readPitch('{"score": "high", "pitch": "x"}')).toBeNull();
    expect(readPitch('no json')).toBeNull();
    expect(readPitch('{not json}')).toBeNull();
    expect([...readPitch(`{"score": 1, "pitch": "${'y'.repeat(300)}"}`)!.pitch]).toHaveLength(120);
  });

  it('averages the signals and the model, or keeps the signals alone', () => {
    const s: InterestSignals = { ticks: 4000, tickCap: 4000, ending: 'cap', leadChanges: 0, margin: 0, deaths: 0, flashes: 0, captures: 0, studied: 0, absent: 0, sides: [] };
    const own = signalScore(s);
    expect(combine(s, null)).toEqual({ score: own, pitch: null, signals: s, signalScore: own });
    expect(combine(s, { score: 80, pitch: 'Go' }, 'm/x', 0.004)).toMatchObject({ score: Math.round((own + 80) / 2), pitch: 'Go', modelScore: 80, model: 'm/x', usd: 0.004 });
  });
});
