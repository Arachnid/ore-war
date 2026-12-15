// Spectator names: a bot's role from its parts, a call sign from its faction's build order, the same for every reader.
import { describe, expect, it } from 'vitest';
import type { Parts } from '../src/config';
import { BotNamer, GREEK, PHONETIC, botPhrase, callSign, matchClock, nameBots, ordinal, roleOf } from '../src/replay/bot-names';
import type { Replay } from '../src/replay/format';

const parts = (p: Partial<Parts>): Parts => ({ drive: 1, plant: 1, battery: 1, armour: 0, weapon: 0, cargo: 0, hitch: 0, antenna: 0, sensor: 1, cpu: 1, ...p });
// A unit row: [id, kind, faction, x, y, hp, charge, ore, cargoCrystal, facing, towing, linked, programDesign, partsDesign]
const bot = (id: number, faction: number, design: number) => [id, 0, faction, 0, 0, 20, 0, 0, 0, 0, -1, 1, design, design];
const base = (id: number, faction: number) => [id, 1, faction, 0, 0, 600, 0, 0, 0, 0, -1, 1, 0, 0];

describe('bot names', () => {
  it('gives a role by parts: cargo is a miner even when armed, then weapon, hitch, else scout', () => {
    expect(roleOf(parts({ cargo: 1, weapon: 2 }))).toBe('Miner');
    expect(roleOf(parts({ weapon: 1, hitch: 1 }))).toBe('Fighter');
    expect(roleOf(parts({ hitch: 1 }))).toBe('Tug');
    expect(roleOf(parts({}))).toBe('Scout');
    expect(roleOf(null)).toBe('Scout');
  });
  it('counts call signs Alpha to Zulu (Beta to Omega for the second side), then round again with a number', () => {
    expect([0, 1, 25, 26, 53].map((n) => callSign(n))).toEqual(['Alpha', 'Bravo', 'Zulu', 'Alpha 2', 'Bravo 3']);
    // the second side counts in Greek, with no word the first side has
    expect([0, 1, 21, 22].map((n) => callSign(n, 1))).toEqual(['Beta', 'Gamma', 'Omega', 'Beta 2']);
    expect(GREEK.filter((w) => (PHONETIC as readonly string[]).includes(w))).toEqual([]);
    expect(callSign(0, 2)).toBe('Alpha');
    expect([1, 3, 12, 13, 21, 22, 23, 111].map(ordinal)).toEqual(['first', 'third', 'twelfth', '13th', '21st', '22nd', '23rd', '111th']);
  });
  it('names bots per faction in the order they appear, by id within a tick, and never renames one', () => {
    const designs = new Map([[1, parts({ cargo: 1 })], [2, parts({ weapon: 1 })]]);
    const n = new BotNamer((d) => designs.get(d));
    n.see(0, [base(1, 0), bot(50, 0, 1), bot(20, 0, 1), bot(30, 1, 2)]);
    n.see(5, [bot(50, 1, 1), bot(20, 0, 1), bot(99, 0, 2)]); // 50 taken by faction 1: keeps its name and maker
    expect(n.all().map((b) => [b.id, b.name, b.faction, b.nth, b.tick])).toEqual([
      [20, 'Miner Alpha', 0, 1, 0], [30, 'Fighter Beta', 1, 1, 0], [50, 'Miner Bravo', 0, 2, 0], [99, 'Fighter Charlie', 0, 1, 5],
    ]);
    expect(n.label(99)).toBe('Fighter Charlie');
    expect(n.label(1)).toBe('#1'); // a base has no name
    expect(n.get(7)).toBeUndefined();
    expect(botPhrase(n.get(50)!, 'Gemini')).toBe("Gemini's second miner");
  });
  it('names a whole replay the same way as reading it tick by tick', () => {
    const replay = {
      designs: [{ id: 3, parts: parts({ hitch: 1 }) }],
      ticks: [{ t: 0, units: [bot(8, 0, 3)] }, { t: 1, units: [bot(8, 0, 3), bot(9, 0, 4)] }],
    } as unknown as Replay;
    expect(nameBots(replay).all().map((b) => b.name)).toEqual(['Tug Alpha', 'Scout Bravo']);
  });
  it('tells match time from ticks at ten a second', () => {
    expect([0, 9, 650, 6000, 36000, -5].map(matchClock)).toEqual(['0:00', '0:00', '1:05', '10:00', '1:00:00', '0:00']);
  });
});
