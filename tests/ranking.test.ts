import { describe, expect, it } from 'vitest';
import { RULES } from '../src/config';
import { runMatch, runSeries, seriesPoints, type FactionSetup } from '../src/harness/match';
import { systemPrompt } from '../src/harness/prompt';
import type { Agent } from '../src/harness/agent';
import { ordinal, placeLabel, placesOf, standingsText } from '../src/replay/format';
import { parseReplay } from '../src/replay/reader';
import type { MapFile } from '../src/sim/types';
import { IDLE, addDesign, open, run, world } from './helpers';

const THREE = [{ x: 1, y: 1 }, { x: 18, y: 8 }, { x: 18, y: 1 }];
const FOUR = [...THREE, { x: 1, y: 8 }];
const kill = (m: ReturnType<typeof world>, f: number) => { m.unit(m.state.factions[f].baseId)!.hp = 0; };

describe('placings at the tick cap', () => {
  it('survivors with equal base hit points draw, whatever they have stockpiled', async () => {
    const m = world(open(20, 10), { rules: { tickCap: 3 }, sites: THREE });
    m.unit(m.state.factions[2].baseId)!.ore += 5000;
    m.unit(m.state.factions[2].baseId)!.crystal += 5000;
    m.spawn(1, await addDesign(m, 1, IDLE), 10, 5);   // a bot counts for nothing either
    run(m, 3);
    expect(m.finished()).toBe(true);
    expect(m.placings()).toEqual([0, 0, 0]);
  });

  it('survivors rank by base hit points alone', async () => {
    const m = world(open(20, 10), { rules: { tickCap: 3 }, sites: THREE });
    const full = m.rules.base.hp;
    m.unit(m.state.factions[0].baseId)!.hp = Math.floor(full / 4);
    m.unit(m.state.factions[0].baseId)!.ore += 9999; // a rich base with less hp still places below
    m.unit(m.state.factions[2].baseId)!.hp = Math.floor(full / 2);
    run(m, 3);
    expect(m.placings()).toEqual([2, 0, 1]);
    expect(m.ranking()).toEqual([1, 2, 0]);
  });

  it('survivors level on hit points are split by the damage their shots did to other bases', async () => {
    const m = world(open(20, 10), { rules: { tickCap: 12 }, sites: THREE });
    const SHOOT = `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BASE) { fire(seenId(i)); break; } }`;
    const gun = await addDesign(m, 1, SHOOT, { weapon: 2 });
    const own = await addDesign(m, 2, SHOOT, { weapon: 2 });
    m.spawn(1, gun, 3, 1, 50);    // faction 1 shoots faction 0's base at (1,1)
    m.spawn(2, own, 16, 1, 50);   // faction 2 shoots its own base at (18,1): that earns nothing
    run(m, 12);
    const [f0, f1, f2] = m.state.factions;
    expect(f1.baseDamage).toBeGreaterThan(0);
    expect(f1.baseDamage).toBe(m.rules.base.hp - m.unit(f0.baseId)!.hp);
    expect(f0.baseDamage).toBe(0);
    expect(f2.baseDamage).toBe(0);
    m.unit(f2.baseId)!.hp = m.rules.base.hp; // put 1 and 2 level on hit points: only what 1 dealt separates them
    expect(m.placings()).toEqual([2, 0, 1]);
  });

  it('hit points still come before damage dealt', async () => {
    const m = world(open(20, 10), { rules: { tickCap: 2 }, sites: THREE });
    m.state.factions[0].baseDamage = 300;
    m.unit(m.state.factions[0].baseId)!.hp = 50;
    run(m, 2);
    expect(m.placings()).toEqual([2, 0, 0]);
  });

  it('survivors level on hit points are split first by the build cost of other factions\' bots their shots destroyed', async () => {
    // Test matches 1 and 2 drew 1000 to 1000 although one side had destroyed bots of the other's (Nick, 2026-12-14).
    const m = world(open(20, 10), { rules: { tickCap: 12 } });
    const HUNT = `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) != faction()) { fire(seenId(i)); break; } }`;
    const gun = await addDesign(m, 0, HUNT, { weapon: 2 });
    const prey = await addDesign(m, 1, IDLE);
    const own = await addDesign(m, 0, IDLE);
    m.spawn(0, gun, 8, 5);
    const victim = m.spawn(1, prey, 10, 5);
    victim.hp = 1;
    const mine = m.spawn(0, own, 4, 8);
    mine.hp = 0; // a bot of its own that dies earns faction 0 nothing
    run(m, 12);
    const [f0, f1] = m.state.factions;
    expect(m.unit(victim.id)).toBeUndefined();
    expect(f0.botValueDestroyed).toBe(victim.cost);
    expect(f1.botValueDestroyed).toBe(0);
    expect(m.placings()).toEqual([0, 1]);
    // Damage to bases comes after it (Nick, 2026-12-14), and splits survivors level on both.
    f1.baseDamage = 1;
    expect(m.placings()).toEqual([0, 1]);
    f1.botValueDestroyed = victim.cost;
    expect(m.placings()).toEqual([1, 0]);
  });

  it('places count the factions strictly ahead: two drawn for first leave the next third', async () => {
    const m = world(open(20, 10), { rules: { tickCap: 3 }, sites: FOUR });
    m.unit(m.state.factions[2].baseId)!.hp = Math.floor(m.rules.base.hp / 2);
    m.unit(m.state.factions[3].baseId)!.hp = Math.floor(m.rules.base.hp / 2);
    run(m, 3);
    expect(m.placings()).toEqual([0, 0, 2, 2]);
  });

  it('the eliminated place below every survivor, by how long they lasted; the same tick is a draw', () => {
    const m = world(open(20, 10), { rules: { tickCap: 10 }, sites: FOUR });
    kill(m, 0);
    run(m, 1);
    kill(m, 1); kill(m, 2);
    run(m, 1);
    expect(m.finished()).toBe(true);
    expect(m.placings()).toEqual([3, 1, 1, 0]);
    expect(m.ranking()).toEqual([3, 1, 2, 0]);
  });

  it('a survivor with a battered base still places above any eliminated faction', () => {
    const m = world(open(20, 10), { rules: { tickCap: 2 }, sites: THREE });
    m.unit(m.state.factions[1].baseId)!.hp = 1;
    kill(m, 2);
    run(m, 2);
    expect(m.placings()).toEqual([0, 1, 2]);
  });

  it('when every base falls on the same tick, all draw', () => {
    const m = world(open(20, 10), { sites: THREE });
    kill(m, 0); kill(m, 1); kill(m, 2);
    run(m, 1);
    expect(m.finished()).toBe(true);
    expect(m.placings()).toEqual([0, 0, 0]);
  });

  it('ranking() lists factions best first, drawn ones in faction order', () => {
    const m = world(open(20, 10), { rules: { tickCap: 2 }, sites: FOUR });
    m.unit(m.state.factions[0].baseId)!.hp = 10;
    run(m, 2);
    expect(m.placings()).toEqual([3, 0, 0, 0]);
    expect(m.ranking()).toEqual([1, 2, 3, 0]);
  });
});

describe('series points', () => {
  it('one point for each faction placed strictly below', () => {
    expect(seriesPoints([0, 1, 2, 3])).toEqual([3, 2, 1, 0]);
    expect(seriesPoints([3, 0, 1, 2])).toEqual([0, 3, 2, 1]);
    expect(seriesPoints([0, 0])).toEqual([0, 0]);
    expect(seriesPoints([0, 0, 2, 2])).toEqual([2, 2, 0, 0]);
    expect(seriesPoints([0, 1, 1, 3])).toEqual([3, 1, 1, 0]);
    expect(seriesPoints([0, 0, 0, 0])).toEqual([0, 0, 0, 0]);
  });

  const SMALL: MapFile = { name: 'small', width: 30, height: 12, rows: open(30, 12), deposits: [], sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] };
  // Two agents that never build anything: both bases stand untouched at the cap.
  const passive = (name: string): FactionSetup => ({ name, model: 'scripted', prep: null, makeAgent: (): Agent => ({ model: 'none', wake: async () => ({ transcript: [], calls: 0, tokens: { input: 0, output: 0 } }) }) });

  it('a match where nobody attacks is a draw: equal places, and the replay end record carries them', async () => {
    const r = await runMatch({ map: SMALL, seed: 3, sites: [0, 1], rules: { tickCap: 50 }, factions: [passive('a'), passive('b')] });
    expect(r.places).toEqual([0, 0]);
    expect(r.ranking).toEqual([0, 1]);
    const end = parseReplay(r.replay).end!;
    expect(end.places).toEqual([0, 0]);
    expect(end.ranking).toEqual([0, 1]);
  });

  it('a drawn two-faction series gives both nothing', async () => {
    const s = await runSeries({ map: SMALL, seed: 3, rules: { tickCap: 30 }, factions: [passive('a'), passive('b')] });
    expect(s.matches.map((x) => x.places)).toEqual([[0, 0], [0, 0]]);
    expect(s.points).toEqual([0, 0]);
  });
});

describe('the prompt explains the tick cap', () => {
  it('says stockpiles do not count and equal base hit points is a draw', () => {
    const p = systemPrompt({ mode: 'match', budgets: { toolCallsPerWake: 1, outputTokensPerWake: 1, maxTokensPerCall: 1, contextTokens: 1 }, rules: { tickCap: 4000 }, map: { name: 'm', width: 10, height: 10, rows: open(10, 10), deposits: [], sites: [{ x: 1, y: 1 }, { x: 8, y: 8 }] }, faction: 0, names: ['a', 'b'], site: 0, vision: false, examples: false });
    expect(p).toMatch(/at tick 4000/);
    expect(p).toMatch(/base hit points/);
    expect(p).toMatch(/ore and crystal[^.]*do not count/i);
    expect(p).toMatch(/draw/i);
    expect(p).not.toMatch(/value of what they own/);
    expect(RULES.tickCap).toBeGreaterThan(0);
  });
});

describe('places for people', () => {
  it('labels shared places with "=" and lists factions best first', () => {
    expect(placeLabel([0, 0, 2], 0)).toBe('1st=');
    expect(placeLabel([0, 0, 2], 2)).toBe('3rd');
    expect(standingsText([2, 0, 0, 3], (f) => 'f' + f)).toEqual(['1st= f1', '1st= f2', '3rd f0', '4th f3']);
    expect(ordinal(11)).toBe('11th');
    expect(ordinal(22)).toBe('22nd');
  });
  it('a replay from before draws existed gets its places from its ranking', () => {
    expect(placesOf({ k: 'end', tick: 9, ranking: [2, 0, 1] })).toEqual([1, 2, 0]);
    expect(placesOf({ k: 'end', tick: 9, ranking: [0, 1], places: [0, 0] })).toEqual([0, 0]);
  });
});
