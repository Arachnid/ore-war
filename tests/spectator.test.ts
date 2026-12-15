// Spectator words: tick numbers and unit ids are found in text people read; the id-to-name table for prompts.
import { describe, expect, it } from 'vitest';
import { botTable, engineFault, engineWords } from '../src/commentary/spectator';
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
      `4 = Kimi's Miner Alpha ("Kimi's first miner"), from 1:05`,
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
});
