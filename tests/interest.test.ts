import { describe, expect, it } from 'vitest';
import { combine, interestArenaText, interestPrompt, interestSignals, interestInput, INTEREST_ARENA, INTEREST_SYSTEM, readInterest, signalScore, type InterestSignals } from '../src/commentary/interest';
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
      tick(150, [base(0, 200), base(1, 100), bot(4, 0), bot(5, 0), bot(6, 0)], [{ type: 'captured' }, { type: 'died', faction: 1 }, { type: 'died', faction: 1 }, { type: 'flashed', faction: 0, from: 1 }, { type: 'flashed', faction: 0, from: 0 }] as never), // red again
      tick(160, [base(0, 200), bot(4, 0)], [{ type: 'eliminated', faction: 1 }]),
    ], [wake(0, 0, 'go'), wake(0, 1, 'go', { studied: [{ id: 2, from: 0, design: 'x' }] }), wake(100, 1, '', { skipped: 'no reply', usage: undefined })], { k: 'end', tick: 160, ranking: [0, 1] });
    const s = interestSignals(r);
    expect(s).toMatchObject({ ticks: 160, tickCap: 4000, ending: 'destroyed', leadChanges: 2, deaths: 3, flashes: 3, captures: 1, studied: 1, absent: 0.5 });
    expect(s.sides[0]).toMatchObject({ name: 'Red', base: 0.33, bots: 1, lost: 1, wakes: 1, quiet: 0, tookOver: 1, firstTakeover: 150 });
    expect(s.sides[1]).toMatchObject({ tookOver: 0, firstTakeover: null });
    expect(s.leads).toEqual([{ tick: 50, side: 0 }, { tick: 100, side: 1 }, { tick: 150, side: 0 }]);
    expect(s.baseHit).toEqual([100, 50]);
    expect(s.baseFell).toEqual([null, 160]);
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

describe('the model call', () => {
  it("gives the model the facts, when the big things happened and each side's words, in match time and not its reasoning", () => {
    const r = replay([
      tick(0, [base(0, 600), base(1, 600), bot(1, 0), bot(2, 1)]),
      tick(50, [base(0, 600), base(1, 300), bot(1, 0), bot(2, 1)], [{ type: 'flashed', faction: 0, from: 1 }] as never),
      tick(650, [base(0, 600), bot(1, 0)]),
    ], [wake(0, 0, 'Raiders out'), wake(400, 1, 'Holding the river'), wake(800, 1, '')], { k: 'end', tick: 650, ranking: [0, 1] });
    const text = interestInput(r, interestSignals(r));
    expect(text).toContain('Red (a/red) v Blue (b/blue), map random-2p-1');
    expect(text).toContain('It ran 1:05 of at most 6:40');
    expect(text).toContain('places Red 1, Blue 2');
    expect(text).toContain('0:05: Red took the lead');
    expect(text).toContain("0:05: Blue's base first took damage");
    expect(text).toContain("1:05: Blue's base was destroyed");
    expect(text).toContain('0:05: Red first took over an enemy bot by flashing it');
    expect(text).toContain('1 enemy bot taken over by flashing');
    expect(text).toContain('0:00: Raiders out');
    expect(text).toContain('0:40: Holding the river');
    expect(text).not.toContain('thinking');
    expect(text).not.toContain('1:20:');
    expect(text).not.toMatch(/\bt\d+\b|ticks?\b/);
    expect(INTEREST_SYSTEM).toContain('JSON');
    expect(INTEREST_SYSTEM).toMatch(/tagline[\s\S]*story/);
  });

  it('calls the sides by the names it is given, as the pages do', () => {
    const r = replay([tick(0, [base(0, 600), base(1, 600)])], [wake(0, 1, 'Holding')], { k: 'end', tick: 0, ranking: [1, 0] });
    const text = interestInput(r, interestSignals(r), 30, 260, ['Claude Haiku 5.5', 'GPT-6 Luna']);
    expect(text).toContain('Claude Haiku 5.5 (a/red) v GPT-6 Luna (b/blue)');
    expect(text).toContain('places Claude Haiku 5.5 2, GPT-6 Luna 1');
    expect(text).toContain("What GPT-6 Luna's agent said");
    expect(text).not.toMatch(/\bRed\b|\bBlue\b/);
  });

  it('samples at most perSide wake-ups a side and cuts what each said', () => {
    const wakes = Array.from({ length: 100 }, (_, i) => wake(i * 10, 0, `word ${i} ${'x'.repeat(500)}`));
    const r = replay([tick(0, [base(0, 600), base(1, 600)])], wakes);
    const lines = interestInput(r, interestSignals(r), 10, 50).split('\n').filter((l) => /^\d+:\d\d: word/.test(l));
    expect(lines).toHaveLength(10);
    expect(lines[0].length).toBeLessThanOrEqual(56);
    expect(interestInput(replay([tick(0, [])]), interestSignals(replay([tick(0, [])])))).toContain('(nothing)');
  });

  const STORY = 'Red sent raiders out at once while Blue held the river. The raiders found the base undefended at 0:40 and Blue never recovered its miners after that.';

  it('reads the JSON answer, with text around it, and refuses anything without a score', () => {
    expect(readInterest(`Sure: {"score": 72.6, "tagline": "  A jammer exiles\\nthe army.  ", "story": "${STORY}"} done`)).toEqual({ score: 73, tagline: 'A jammer exiles the army', story: STORY });
    expect(readInterest('{"score": 140}')).toEqual({ score: 100 });
    expect(readInterest('{"score": -3, "tagline": "x"}')?.score).toBe(0);
    expect(readInterest('{"tagline": "x"}')).toBeNull();
    expect(readInterest('{"score": "high"}')).toBeNull();
    expect(readInterest('no json')).toBeNull();
    expect(readInterest('{not json}')).toBeNull();
  });

  it('keeps only spectator words: a short tagline and a real paragraph, with no ticks or ids', () => {
    expect(readInterest('{"score": 1, "tagline": "One two three four five six seven eight nine ten eleven"}')).toEqual({ score: 1 });
    expect(readInterest('{"score": 1, "tagline": "Raid lands at tick 450"}')).toEqual({ score: 1 });
    expect(readInterest('{"score": 1, "story": "Too short."}')).toEqual({ score: 1 });
    expect(readInterest(`{"score": 1, "story": "${STORY} Unit 1234 held the river for 900 ticks."}`)).toEqual({ score: 1 });
    // A length of time longer than the whole match (ticks read as seconds) is refused when the length is known.
    expect(readInterest(`{"score": 1, "story": "${STORY} The siege lasted twenty minutes."}`, 2000)).toEqual({ score: 1 });
    expect(readInterest(`{"score": 1, "story": "${STORY} The siege lasted two minutes."}`, 2000)?.story).toContain('two minutes');
  });

  it('averages the signals and the model, or keeps the signals alone', () => {
    const s: InterestSignals = { ticks: 4000, tickCap: 4000, ending: 'cap', leadChanges: 0, margin: 0, deaths: 0, flashes: 0, captures: 0, studied: 0, absent: 0, sides: [] };
    const own = signalScore(s);
    expect(combine(s, null)).toEqual({ score: own, signals: s, signalScore: own });
    expect(combine(s, { score: 80, tagline: 'Go', story: STORY }, 'm/x', 0.004)).toMatchObject({ score: Math.round((own + 80) / 2), tagline: 'Go', story: STORY, modelScore: 80, model: 'm/x', usd: 0.004 });
    expect(combine(s, { score: 80 })).not.toHaveProperty('tagline');
  });
});

describe('the arena coming in, as the interest model reads it', () => {
  const r = replay([]);
  r.designs = [
    { k: 'design', id: 1, faction: 0, name: 'soldier', kind: 'bot', parts: null, source: 'new code', wasm: '' },
    { k: 'design', id: 2, faction: 0, name: 'miner', kind: 'bot', parts: null, source: 'same', wasm: '' },
    { k: 'design', id: 3, faction: 0, name: 'jammer', kind: 'bot', parts: null, source: 'x', wasm: '' },
  ];
  const ctx = {
    digest: [{ id: 'm1', when: 1, sides: ['Red', 'Green'], winner: 'Red', tagline: 'Drained guards boarded' }, { id: 'm2', when: 0, sides: ['Blue', 'Green'], winner: null }],
    scouts: [
      { faction: 'Red', model: 'a/red', films: [{ id: 'm1', when: 1, map: 'm', result: 'won' as const, opponents: ['Green'], tagline: 'Drained guards boarded', summary: 'LONG SUMMARY', notes: [{ title: 'T', text: 'NOTE TEXT' }] }],
        last: { id: 'm1', when: 1, designs: [{ name: 'soldier', kind: 'bot' as const, source: 'old code' }, { name: 'miner', kind: 'bot' as const, source: 'same' }] } },
      { faction: 'Blue', model: 'b/blue', films: [] },
    ],
  };

  it('is the latest winners and taglines, each side\'s results, and which designs changed, without summaries or notes', () => {
    const text = interestArenaText(ctx as never, r);
    expect(text.split('\n')).toEqual([
      '## What recent matches were decided by, newest first',
      '- Red v Green: Red won. "Drained guards boarded"',
      '- Blue v Green: a draw',
      '',
      '## Red',
      '- won against Green: "Drained guards boarded"',
      '- its designs against its last match: new jammer; changed soldier; unchanged miner',
      '',
      '## Blue',
      '- no earlier match with a commentary',
    ]);
    expect(text).not.toMatch(/LONG SUMMARY|NOTE TEXT/);
    expect(interestArenaText({ digest: [], scouts: [] }, r)).toBe('');
  });

  it('goes before the match in the message, with the prompt told to judge surprise against it', () => {
    expect(interestPrompt('MATCH')).toEqual({ system: INTEREST_SYSTEM, user: 'MATCH' });
    const p = interestPrompt('MATCH', 'ARENA');
    expect(p.system).toBe(INTEREST_SYSTEM + INTEREST_ARENA);
    expect(p.system).toMatch(/usual trick scores lower/);
    expect(p.user).toBe('# The arena coming in\n\nARENA\n\n# This match\n\nMATCH');
  });
});
