// Quotes: what a faction wrote, found word for word in the record, and passages found by their words.
import { describe, expect, it } from 'vitest';
import { findQuote, passages, plain, searchQuotes } from '../src/commentary/quotes';
import type { Replay } from '../src/replay/format';

const wake = (tick: number, faction: number, texts: string[], notes = '', dms: { to: number; text: string }[] = []) => ({
  k: 'wake' as const, tick, faction, observation: { text: '' }, commands: [], dms, notes,
  transcript: [{ role: 'user', content: [{ type: 'text', text: 'You see an enemy at (4,5).' }] }, { role: 'assistant', content: [...texts.map((text) => ({ type: 'text', text })), { type: 'tool_use', id: 'x', name: 'queue_build', input: {} }] }],
});
const replay = {
  header: { factions: [{ name: 'Red' }, { name: 'Blue' }] },
  wakes: [
    wake(0, 0, ['I will send the raiders at dawn. Blue  won’t see it coming.', '[error: Aborted]'], 'Plan: raid.', [{ to: 1, text: 'Truce?' }]),
    wake(100, 0, ['Holding.'], 'Plan: raid.'),
    wake(200, 0, [], 'Plan: defend.'),
    wake(0, 1, ['Sure, truce.']),
  ],
  designs: [{ faction: 0, name: 'raider', source: '// strike first\nexport function tick() {}' }, { faction: 1, name: 'miner', source: '// dig' }],
} as unknown as Replay;

describe('quotes', () => {
  it('reads what each faction wrote: replies, notes once a version, messages and programs, not the harness errors', () => {
    expect(passages(replay, 0).map((p) => [p.source, p.text.slice(0, 20)])).toEqual([
      ['wake-up at tick 0', 'I will send the raid'], ['notes at tick 0', 'Plan: raid.'], ['message to Blue at tick 0', 'Truce?'],
      ['wake-up at tick 100', 'Holding.'], ['notes at tick 200', 'Plan: defend.'], ['program raider', '// strike first\nexpo'],
    ]);
    expect(passages(replay, 1).map((p) => p.source)).toEqual(['wake-up at tick 0', 'program miner']);
  });
  it('finds a quote word for word, whatever its spacing and quote marks, and nothing else', () => {
    expect(plain('  a \u201cb\u201d\n c\u2014d ')).toBe('a "b" c-d');
    expect(findQuote(replay, 0, "Blue won't see it coming.")).toMatchObject({ source: 'wake-up at tick 0', tick: 0 });
    expect(findQuote(replay, 0, '"Truce?"')).toMatchObject({ source: 'message to Blue at tick 0' });
    expect(findQuote(replay, 0, 'Blue will not see it coming.')).toBeNull();
    expect(findQuote(replay, 1, 'Truce?')).toBeNull(); // red's words, not blue's
    expect(findQuote(replay, 0, 'Aborted')).toBeNull();
    expect(findQuote(replay, 0, '  ')).toBeNull();
  });
  it('finds passages by their words, cut to the sentence', () => {
    expect(searchQuotes(replay, 0, ['RAIDERS', 'dawn'])).toEqual([{ source: 'wake-up at tick 0', tick: 0, excerpt: 'I will send the raiders at dawn.' }]);
    expect(searchQuotes(replay, 0, ['raid'], 2)).toHaveLength(2);
    expect(searchQuotes(replay, 0, ['nothing like this'])).toEqual([]);
  });
});
