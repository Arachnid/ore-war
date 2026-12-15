// Spectator words: tick numbers and unit ids are found in text people read; the id-to-name table for prompts.
import { describe, expect, it } from 'vitest';
import { botTable, engineFault, engineWords, tally, wrongCounts, type Tally } from '../src/commentary/spectator';
import type { Replay } from '../src/replay/format';

const ids = new Set([64857, 5]);
describe('spectator words', () => {
  it('finds ticks, frames, ids after a word or #, and bare ids of three digits or more', () => {
    expect(engineWords('At tick 691, unit 5 and #64857 meet; 64857 falls; ticks 1,200 later; frame 9.', ids)).toEqual([
      '"tick 691" (say match time, as "1:05 in", or plain words, not ticks)', '"ticks 1,200" (say match time, as "1:05 in", or plain words, not ticks)', '"frame 9" (say match time, as "1:05 in", or plain words, not ticks)',
      '"unit 5" (name the bot, not its id)', '"#64857" (name the bot, not its id)', '"64857" (that is a unit id: name the bot instead)',
    ]);
  });
  it('lets spectator words through: names, match time, numbers that are not ids', () => {
    expect(engineWords('Fighter Charlie hits the base for 600 at 1:05; ticking clock; 5 bots.', ids)).toEqual([]);
    expect(engineFault('narration', 'Two minutes in.', ids)).toBeNull();
    expect(engineFault('narration', undefined, ids)).toBeNull();
    expect(engineFault('the title', 'Tick 5', ids)).toMatch(/^the title is for spectators: "Tick 5" .*Use bot names from the table and match time$/);
  });
  it('lists every bot by id with its name, its phrase and when it appeared, up to a limit', () => {
    const bot = (id: number, f: number) => [id, 0, f, 0, 0, 20, 0, 0, 0, 0, -1, 1, 1, 1];
    const replay = {
      header: { factions: [{ name: 'Gemini' }, { name: 'Kimi' }] },
      designs: [{ id: 1, parts: { cargo: 1, weapon: 0, hitch: 0 } }],
      ticks: [{ t: 0, units: [] }, { t: 650, units: [bot(9, 0), bot(4, 1), bot(12, 0)] }],
    } as unknown as Replay;
    expect(botTable(replay)).toBe([
      `4 = Kimi's Miner Beta ("Kimi's first miner"), from 1:05`,
      `9 = Gemini's Miner Alpha ("Gemini's first miner"), from 1:05`,
      `12 = Gemini's Miner Bravo ("Gemini's second miner"), from 1:05`,
    ].join('\n'));
    expect(botTable(replay, undefined, 1).split('\n')[1]).toBe('... and 2 more, named the same way in the order they appeared.');
    expect(botTable({ ...replay, ticks: [] } as Replay)).toBe('(no bots)');
  });

  it('finds counts of ticks, and lengths of time longer than the match', () => {
    const words = (t: string, ticks?: number) => engineWords(t, new Set(), ticks);
    expect(words('Four bots fall in twenty ticks')).toEqual(['"twenty ticks" (say it in seconds or plain words: the clock runs at 10 ticks a second)']);
    expect(words('It sends one every tick')).toHaveLength(1);
    expect(words('for the remaining 30 minutes of match time', 3338)[0]).toMatch(/^"30 minutes" is longer than the whole match, which is 5:33 long/);
    expect(words('chips at it for five minutes', 1600)).toHaveLength(1);
    expect(words('chips at it for five minutes', 3338)).toEqual([]);
    expect(words('a two-minute wait and half a minute more', 1600)).toEqual([]);
    expect(words('an hour later', 4000)).toHaveLength(1);
    expect(words('for 30 minutes')).toEqual([]); // no length given: not checked
  });

  describe('numbers the match does not bear out', () => {
    // Side 0 holds 16 bots; side 1 drops from 5 to 4 at 1:32 (tick 920). Bots change sides at 1:00-1:04 (5 times) and once more at 2:00.
    const bots = Array.from({ length: 1500 }, (_, t) => [16, t < 920 ? 5 : 4]);
    const facts: Tally = { bots, flips: [600, 610, 620, 630, 640, 1200] };
    it('checks a side\'s bot count against the time said beside it, give or take three seconds', () => {
      expect(wrongCounts('By 1:30 MiniMax is down to four bots.', facts)).toEqual([]); // four at 1:32: near enough
      expect(wrongCounts('By 1:20 MiniMax is down to four bots.', facts)).toEqual(['"down to four bots" near 1:20: no side had that many bots then (the sides had 16 and 5). Count them with the tools, or leave the number out']);
      expect(wrongCounts('At 1:20 it had 16 bots; at 0:30 it has 12 bots left.', facts)).toEqual([expect.stringMatching(/^"has 12 bots" near 0:30: .*the sides had 16 and 5/)]);
      // a count with no time beside it, or a part of an army, is not checked
      expect(wrongCounts('It is down to four bots. At 1:20 it lost eleven bots.', facts)).toEqual([]);
    });
    it('checks so many captures in so many seconds, in either order', () => {
      expect(wrongCounts('Five bots change sides in under four seconds.', facts)).toEqual([]);
      expect(wrongCounts('In six seconds bots changed sides 5 times.', facts)).toEqual([]);
      expect(wrongCounts('Raiders, all three heavies: eight bots change sides in under five seconds.', facts)).toEqual([expect.stringMatching(/at most 5 bots changed sides in any 5 seconds \(6 changed sides in the whole match\)/)]);
      expect(wrongCounts('In two seconds five bots turned.', facts)).toEqual([expect.stringMatching(/at most 4 bots changed sides in any 2 seconds \(5 took 4 seconds at the quickest\)/)]);
      expect(wrongCounts('In two seconds the fighters turned west.', facts)).toEqual([]);
    });
    it('folds miscounts into a field\'s fault, after engine words', () => {
      expect(engineFault('text', 'By 1:20 it is down to four bots.', ids, 1500, facts)).toMatch(/^text miscounts: "down to four bots" near 1:20/);
      expect(engineFault('text', 'Tick 5: by 1:20 it is down to four bots.', ids, 1500, facts)).toMatch(/^text is for spectators: "Tick 5".*\. text miscounts: /);
      expect(engineFault('text', 'By 1:20 it is down to four bots.', ids, 1500)).toBeNull(); // no tally: not checked
    });
    it('tallies bots per side per tick and captures from the replay', () => {
      const replay = { header: { factions: [{ name: 'A' }, { name: 'B' }] }, ticks: [
        { units: [[1, 0, 0], [2, 0, 0], [3, 1, 0], [4, 0, 1]], ev: [] },
        { units: [[1, 0, 1], [2, 0, 0], [3, 1, 0], [4, 0, 1]], ev: [{ type: 'flashed', id: 1, faction: 1, from: 0 }, { type: 'flashed', id: 4, faction: 1, from: 1 }] },
      ] } as unknown as Replay;
      expect(tally(replay)).toEqual({ bots: [[2, 1], [1, 2]], flips: [1] });
    });
  });
});
