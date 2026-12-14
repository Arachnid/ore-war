import { describe, expect, it } from 'vitest';
import { Library } from '../src/harness/library';
import { FactionView, observe } from '../src/harness/observe';
import type { Match } from '../src/sim/sim';
import type { FactionEvent } from '../src/sim/types';
import { IDLE, addDesign, open, run, world } from './helpers';

// Faction 0's base at (2,2), faction 1's at (37,9). A base sees 7 cells.
const scene = () => world(open(40, 12), { sites: [{ x: 2, y: 2 }, { x: 37, y: 9 }] });
const LINKED = { antenna: 1, sensor: 1 };          // radio 12, sight 3
const LONG = { antenna: 3, sensor: 1 };            // radio 40, sight 3
const MUTE = { antenna: 0, sensor: 1 };            // never linked
const sightings = (m: Match, f: number): FactionEvent[] => m.state.factions[f].events.filter((e) => e.type === 'sighted');
const baseOf = (m: Match, f: number) => m.unit(m.state.factions[f].baseId)!;

describe('enemies first sighted', () => {
  it('the base seeing a unit of another faction is an event, with what was seen, where, and by whom', async () => {
    const m = scene();
    const foe = m.spawn(1, await addDesign(m, 1, IDLE), 6, 4);
    run(m, 1);
    expect(sightings(m, 0)).toEqual([{ tick: 0, type: 'sighted', id: foe.id, faction: 1, kind: 'bot', x: 6, y: 4, by: baseOf(m, 0).id }]);
    expect(sightings(m, 1)).toEqual([]);              // faction 1 sees nothing of faction 0
  });

  it('is told once per enemy unit, however long it stays in sight or comes and goes', async () => {
    const m = scene();
    const foe = m.spawn(1, await addDesign(m, 1, IDLE), 6, 4);
    run(m, 3);
    foe.x = 20; foe.y = 10;                           // out of sight (the test moves it by hand)
    run(m, 2);
    foe.x = 6; foe.y = 4;
    run(m, 2);
    expect(sightings(m, 0).map((e) => e.id)).toEqual([foe.id]);
  });

  it('a linked bot seeing one counts; the sighting names it', async () => {
    const m = scene();
    const eye = m.spawn(0, await addDesign(m, 0, IDLE, LINKED), 9, 2);
    const foe = m.spawn(1, await addDesign(m, 1, IDLE), 12, 2);   // 10 from the base: only the bot sees it
    run(m, 1);
    expect(eye.linked).toBe(true);
    expect(sightings(m, 0)).toEqual([expect.objectContaining({ id: foe.id, by: eye.id, x: 12, y: 2, kind: 'bot', faction: 1 })]);
  });

  it('a bot out of contact seeing one tells its faction nothing', async () => {
    const m = scene();
    const eye = m.spawn(0, await addDesign(m, 0, IDLE, MUTE), 9, 2);
    m.spawn(1, await addDesign(m, 1, IDLE), 12, 2);
    run(m, 5);
    expect(eye.linked).toBe(false);
    expect(sightings(m, 0)).toEqual([]);
  });

  it('with range radio (older replays), an enemy unit first seen by a bot that only later comes into contact is reported then', async () => {
    const m = world(open(40, 12), { sites: [{ x: 2, y: 2 }, { x: 37, y: 9 }], rules: { radio: 'range' } });
    const eye = m.spawn(0, await addDesign(m, 0, IDLE, LINKED), 20, 2);  // 18 from the base: out of radio range
    const foe = m.spawn(1, await addDesign(m, 1, IDLE), 22, 2);
    run(m, 2);
    expect(eye.linked).toBe(false);
    expect(sightings(m, 0)).toEqual([]);
    // A relay comes out to bridge the gap.
    m.spawn(0, await addDesign(m, 0, IDLE, LINKED), 11, 2);
    run(m, 1);
    expect(eye.linked).toBe(true);
    expect(sightings(m, 0)).toEqual([expect.objectContaining({ tick: 2, id: foe.id, by: eye.id })]);
  });

  it('an enemy base is sighted like any unit, kind "base", at its position', async () => {
    const m = scene();
    const scout = m.spawn(0, await addDesign(m, 0, IDLE, LONG), 34, 9);
    run(m, 1);
    expect(scout.linked).toBe(true);
    const base1 = baseOf(m, 1);
    expect(sightings(m, 0)).toEqual([{ tick: 0, type: 'sighted', id: base1.id, faction: 1, kind: 'base', x: 37, y: 9, by: scout.id }]);
    // And the other side's base saw the scout.
    expect(sightings(m, 1)).toEqual([expect.objectContaining({ id: scout.id, faction: 0, kind: 'bot', by: base1.id })]);
  });

  it('mountains hide units from sighting, as they do from sight', async () => {
    const rows = open(40, 12).map((r, y) => (y < 11 ? r.slice(0, 5) + '#' + r.slice(6) : r));
    const m = world(rows, { sites: [{ x: 2, y: 2 }, { x: 37, y: 9 }] });
    m.spawn(1, await addDesign(m, 1, IDLE), 7, 2);   // 5 away, but behind the ridge at x = 5
    run(m, 2);
    expect(sightings(m, 0)).toEqual([]);
  });

  it('own units are never sighted, and a faction that has lost its base sights nothing', async () => {
    const m = scene();
    m.spawn(0, await addDesign(m, 0, IDLE, LINKED), 4, 4);
    baseOf(m, 0).hp = 0;
    run(m, 1);
    expect(m.state.factions[0].alive).toBe(false);
    m.spawn(1, await addDesign(m, 1, IDLE), 6, 4);
    run(m, 2);
    expect(sightings(m, 0)).toEqual([]);
  });

  it('when two of its units see one at once, the lowest id is named', async () => {
    const m = scene();
    const d = await addDesign(m, 0, IDLE, LINKED);
    const a = m.spawn(0, d, 9, 1), b = m.spawn(0, d, 9, 3);
    const foe = m.spawn(1, await addDesign(m, 1, IDLE), 11, 2);
    run(m, 1);
    expect(sightings(m, 0)).toEqual([expect.objectContaining({ id: foe.id, by: Math.min(a.id, b.id) })]);
  });
});

describe('the wake-up report', () => {
  it('states an enemy base plainly, with its position, and lists other first sightings', async () => {
    const m = scene();
    const scout = m.spawn(0, await addDesign(m, 0, IDLE, LONG), 34, 9);
    const foe = m.spawn(1, await addDesign(m, 1, IDLE), 5, 5);
    const view = new FactionView(0);
    m.tick(); view.track(m);
    const text = observe(m, view, new Library(), { image: false }).text;
    const base1 = baseOf(m, 1);
    expect(text).toContain(`tick 0: enemy base found: the base of f1 (faction 1), unit ${base1.id}, is at (37,9). Seen by your unit ${scout.id}.`);
    expect(text).toContain(`tick 0: first sighting of unit ${foe.id}, a bot of f1 (faction 1), at (5,5) by your unit ${baseOf(m, 0).id}`);
    // Reported once: the next wake-up does not repeat it.
    for (let i = 0; i < 3; i++) { m.tick(); view.track(m); }
    expect(observe(m, view, new Library(), { image: false }).text).not.toMatch(/first sighting|enemy base found/);
  });

  it('keeps a long run of bot sightings short, but always names enemy bases', async () => {
    const m = world(open(40, 30), { sites: [{ x: 20, y: 15 }, { x: 37, y: 27 }] });
    const foe = await addDesign(m, 1, IDLE);
    const cells: [number, number][] = [];
    for (let dx = -3; dx <= 3; dx++) for (let dy = -3; dy <= 3; dy++) if ((dx || dy) && Math.abs(dx) + Math.abs(dy) > 1) cells.push([20 + dx, 15 + dy]);
    for (const [x, y] of cells.slice(0, 15)) m.spawn(1, foe, x, y);
    m.spawn(0, await addDesign(m, 0, IDLE, LONG), 35, 26);
    const view = new FactionView(0);
    m.tick(); view.track(m);
    expect(sightings(m, 0).length).toBe(16);
    const text = observe(m, view, new Library(), { image: false }).text;
    expect(text.match(/first sighting of unit/g)!.length).toBe(10);
    expect(text).toContain('and 5 more units of other factions first sighted');
    expect(text).toContain('enemy base found');
  });
});

describe('the prompt', () => {
  it('tells agents that reports carry first sightings', async () => {
    const { systemPrompt } = await import('../src/harness/prompt');
    const p = systemPrompt({ mode: 'match', budgets: { toolCallsPerWake: 1, outputTokensPerWake: 1, maxTokensPerCall: 1, contextTokens: 1 }, examples: false });
    expect(p).toMatch(/first saw each unit of another faction/);
  });
});
