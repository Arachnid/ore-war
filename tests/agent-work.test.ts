import { describe, expect, it } from 'vitest';
import type { Parts } from '../src/config';
import type { DesignLine, Replay, WakeLine } from '../src/replay/format';
import { agentWork, designsOf, partsLine, placeCommits, quoteOf, subject } from '../src/replay/agents';

const P = (over: Partial<Parts> = {}): Parts => ({ drive: 1, plant: 1, battery: 1, armour: 0, weapon: 0, cargo: 0, hitch: 0, antenna: 0, sensor: 0, cpu: 0, ...over });
const design = (id: number, faction: number, name: string, over: Partial<DesignLine> = {}): DesignLine =>
  ({ k: 'design', id, faction, name, kind: 'bot', parts: P(), source: '', wasm: '', ...over });
const wake = (faction: number, tick: number, over: Partial<WakeLine> = {}): WakeLine =>
  ({ k: 'wake', tick, faction, observation: { text: '' }, transcript: [], commands: [], dms: [], notes: '', ...over });
const said = (text: string) => [{ role: 'assistant', content: [{ type: 'text', text }] }];

function replay(over: Partial<Replay> = {}): Replay {
  return {
    header: { k: 'header', version: 7, map: { name: 'm', width: 1, height: 1, rows: ['.'], deposits: [], sites: [] }, seed: 1, rules: {} as Replay['header']['rules'], parts: {}, factions: [{ name: 'Red', site: 0, model: 'a/red' }, { name: 'Blue', site: 1, model: 'b/blue' }] },
    designs: [], cmds: [], wakes: [], ticks: [], mems: [], hashes: [], styles: [], ...over,
  };
}
const built = (t: number, designId: number) => ({ k: 'tick' as const, t, units: [], wrecks: [], deposits: [], tx: [], rx: [], touch: [], shots: [], ev: [{ type: 'built', id: 100 + t, faction: 0, designId }], logs: [], traps: [] }) as unknown as Replay['ticks'][number];

describe("a side's designs", () => {
  it('keeps the latest version of each, counts bots built from any version, most built first', () => {
    const r = replay({
      designs: [
        design(1, 0, 'miner', { origin: { commit: 'c1', path: 'bots/miner.ts', blob: 'x' } }),
        design(2, 0, 'raider', { parts: P({ weapon: 2 }) }),
        design(3, 0, 'base', { kind: 'base', parts: null }),
        design(4, 1, 'miner'),
        design(5, 0, 'miner', { parts: P({ cargo: 2 }), look: { rows: [] } as unknown as DesignLine['look'] }),
        design(6, 0, 'scout'),
      ],
      ticks: [built(1, 1), built(2, 5), built(3, 2), built(4, 4), built(5, 99)],
    });
    expect(designsOf(r, 0)).toEqual([
      { name: 'miner', kind: 'bot', parts: P({ cargo: 2 }), look: { rows: [] }, built: 2 },
      { name: 'raider', kind: 'bot', parts: P({ weapon: 2 }), built: 1 },
      { name: 'scout', kind: 'bot', parts: P(), built: 0 },
      { name: 'base', kind: 'base', parts: null, built: 0 },
    ]);
    expect(designsOf(r, 1).map((d) => [d.name, d.built])).toEqual([['miner', 1]]);
  });
  it('says its parts in a few words', () => {
    expect(partsLine(P({ weapon: 2, armour: 1, drive: 3, sensor: 2, battery: 2 }))).toBe('gun 2 · armour 1 · drive 3 · sensor 2 · battery 2');
    expect(partsLine(P())).toBe('');
    expect(partsLine(null)).toBe('');
  });
});

describe("a side's commits in the match", () => {
  const r = replay({
    wakes: [wake(0, 0, { at: 1000 }), wake(1, 0, { at: 1100 }), wake(0, 100, { at: 5000 }), wake(0, 200, { at: 9000 })],
    designs: [design(1, 0, 'miner', { origin: { commit: 'b', path: 'p', blob: 'x' } }), design(2, 0, 'miner', { origin: { commit: 'b', path: 'p', blob: 'x' } }), design(3, 1, 'other', { origin: { commit: 'b', path: 'p', blob: 'x' } })],
    end: { k: 'end', tick: 300, ranking: [0, 1], at: 12_000 },
  });
  it('places each at the wake-up that ended after it, between the last wake-up and the end at that one, and after the end in the debrief', () => {
    const placed = placeCommits(r, 0, [
      { hash: 'a', message: 'first', at: 900 }, { hash: 'b', message: 'miners', at: 4000 }, { hash: 'c', message: 'late', at: 9500 }, { hash: 'd', message: 'debrief', at: 13_000 },
    ]);
    expect(placed.map((c) => [c.hash, c.tick, c.after, c.flashed])).toEqual([['a', 0, false, []], ['b', 100, false, ['miner']], ['c', 200, false, []], ['d', null, true, []]]);
  });
  it('places none in a replay with no times', () => {
    expect(placeCommits(replay({ wakes: [wake(0, 0)] }), 0, [{ hash: 'a', message: '', at: 5 }])).toEqual([{ hash: 'a', message: '', at: 5, tick: null, after: false, flashed: [] }]);
  });
  it("gives a commit message's first line, cut short", () => {
    expect(subject('\n  Raiders wait  \nbody')).toBe('Raiders wait');
    expect(subject('x'.repeat(200), 10)).toBe(`${'x'.repeat(9)}…`);
    expect(subject('')).toBe('');
  });
});

describe("a side's own words", () => {
  it('prefers a message it sent, then its notes, then what it said', () => {
    const notes = 'Their fighters shoot the base first, so the guard stays home.\nshort';
    const r = replay({ wakes: [
      wake(0, 0, { transcript: said('I will build three miners before anything else, then scout east.'), notes }),
      wake(0, 100, { dms: [{ to: 1, text: 'hi' }, { to: 1, text: 'Truce: you stay north of the river, I stay south.' }], notes }),
      wake(1, 0, { transcript: said('[error: model timed out]') }),
      wake(1, 100, { transcript: said('let x = 1; ok. Then I will scout the eastern ridge for the enemy base today.') }),
    ] });
    expect(quoteOf(r, 0)).toEqual({ text: 'Truce: you stay north of the river, I stay south.', tick: 100, source: 'to Blue' });
    const noDms = replay({ wakes: r.wakes.map((w) => ({ ...w, dms: [] })) });
    expect(quoteOf(noDms, 0)).toEqual({ text: 'Their fighters shoot the base first, so the guard stays home.', tick: 100, source: 'its notes' });
    expect(quoteOf(r, 1)).toEqual({ text: 'Then I will scout the eastern ridge for the enemy base today.', tick: 100, source: 'at a wake-up' });
    expect(quoteOf(replay({ wakes: [wake(0, 0, { transcript: [{ role: 'user' }, { role: 'assistant', content: 'x' }] as unknown[] })] }), 0)).toBeNull();
    expect(quoteOf(replay({ wakes: [wake(0, 0, { dms: [{ to: 5, text: 'A message to a side that is not in the header.' }] })] }), 0)?.source).toBe('to another side');
  });
});

describe("a side's work", () => {
  it('counts wake-ups, early and failed ones, and model calls in setup, wake-ups and debrief', () => {
    const r = replay({
      wakes: [wake(0, 0, { usage: { calls: 3, input: 1, cacheRead: 0, cacheWrite: 0, output: 1 } }), wake(0, 40, { woken: ['enemy near'] }), wake(0, 100, { skipped: 'agent failed' }), wake(1, 0)],
      setups: [{ k: 'setup', faction: 0, transcript: [], usage: { calls: 10, input: 1, cacheRead: 0, cacheWrite: 0, output: 1 } }],
      debriefs: [{ k: 'debrief', faction: 0, transcript: [], usage: { calls: 2, input: 1, cacheRead: 0, cacheWrite: 0, output: 1 } }, { k: 'debrief', faction: 1, transcript: [] }],
    });
    expect(agentWork(r, 0)).toMatchObject({ faction: 0, wakes: 3, early: 1, failed: 1, calls: 15, designs: [], quote: null });
    expect(agentWork(r, 1)).toMatchObject({ wakes: 1, early: 0, failed: 0, calls: 0 });
  });
});
