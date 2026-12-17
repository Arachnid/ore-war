// Spectators see what each agent has left of its token and time budgets (Nick, 2026-12-17): the replay records the
// budgets and each wake-up's time, and the viewer's faction cards show the lower share of the two.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Agent } from '../src/harness/agent';
import type { AgentActivity } from '../src/harness/live';
import { runMatch } from '../src/harness/match';
import type { HeaderLine, ReplayLine, WakeLine } from '../src/replay/format';
import { LOW_SHARE, applyBudgetRecord, budgetLeft, budgetTitle, busyNow } from '../viewer/src/budget';

const faultline = () => JSON.parse(readFileSync(join(__dirname, '../maps/faultline.json'), 'utf8'));
const side = (name: string, make: () => Agent) => ({ name, model: 'test', prep: null, examples: true, makeAgent: make });
/** Each wake-up takes `ms` of the clock and spends `input` uncached prompt tokens and `output` out. */
const agent = (ms: number, input: number, output: number, clock: { now: number }): Agent => ({
  model: 'test',
  wake: async () => { clock.now += ms; return { transcript: [], calls: 1, tokens: { input, output }, usage: { calls: 1, input, cacheRead: 0, cacheWrite: 0, output } }; },
});
const wake = (faction: number, tick: number, tokens: number, ms?: number): WakeLine => ({
  k: 'wake', tick, faction, observation: { text: '' }, transcript: [], commands: [], dms: [], notes: '',
  usage: { calls: 1, input: tokens + 50, cacheRead: 50, cacheWrite: 0, output: 0 }, ...(ms === undefined ? {} : { ms }),
});

describe('budgets in the replay', () => {
  it('the header has each side\'s budgets and every wake-up the time it took', async () => {
    const clock = { now: 1_000_000 }, lines: ReplayLine[] = [];
    await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 300 }, matchTokens: 10_000, matchMs: 600_000, clock: () => clock.now,
      onLine: (l) => lines.push(l),
      factions: [side('a', () => agent(30_000, 100, 20, clock)), side('b', () => agent(0, 0, 0, clock))] });
    const header = lines[0] as HeaderLine, wakes = lines.filter((l): l is WakeLine => l.k === 'wake');
    expect(header.budget).toEqual({ tokens: 10_000, ms: 600_000 });
    expect(wakes.filter((w) => w.faction === 0).map((w) => w.ms)).toEqual([30_000, 30_000, 30_000]);
    const left = budgetLeft(header, wakes, 0, 300)!;
    expect(left).toMatchObject({ tokens: 10_000 - 360, ms: 600_000 - 90_000, limit: 'time' });
  });

  it('a one-shot match records none', async () => {
    const lines: ReplayLine[] = [];
    await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 50 }, oneShot: true, onLine: (l) => lines.push(l),
      factions: [side('a', () => agent(0, 0, 0, { now: 0 })), side('b', () => agent(0, 0, 0, { now: 0 }))] });
    expect((lines[0] as HeaderLine).budget).toBeUndefined();
  });
});

describe('budgetLeft', () => {
  const header = { budget: { tokens: 1000, ms: 100_000 } };
  const wakes = [wake(0, 0, 300, 10_000), wake(1, 0, 100, 60_000), wake(0, 100, 300, 10_000)];

  it('is the lower share of tokens and time, counting wake-ups up to the tick', () => {
    expect(budgetLeft(header, wakes, 0, 0)).toEqual({ share: 0.7, limit: 'tokens', tokens: 700, ms: 90_000 });
    expect(budgetLeft(header, wakes, 0, 100)).toEqual({ share: 0.4, limit: 'tokens', tokens: 400, ms: 80_000 });
    expect(budgetLeft(header, wakes, 1, 500)).toEqual({ share: 0.4, limit: 'time', tokens: 900, ms: 40_000 });
  });

  it('takes off the time of a wake-up under way, and never goes below nothing', () => {
    expect(budgetLeft(header, wakes, 1, 500, 30_000)).toMatchObject({ limit: 'time', ms: 10_000 });
    expect(budgetLeft(header, wakes, 1, 500, 90_000)).toMatchObject({ share: 0, ms: 0 });
  });

  it('leaves out a budget with no limit, and is null with neither or no record', () => {
    expect(budgetLeft({ budget: { tokens: 0, ms: 100_000 } }, wakes, 0, 100)).toEqual({ share: 0.8, limit: 'time', tokens: null, ms: 80_000 });
    expect(budgetLeft({ budget: { tokens: 0, ms: 0 } }, wakes, 0, 100)).toBeNull();
    expect(budgetLeft({}, wakes, 0, 100)).toBeNull();
  });

  it('says both on hover', () => {
    const t = budgetTitle(budgetLeft(header, wakes, 1, 500)!);
    expect(t).toContain('900 tokens');
    expect(t).toContain('0:40 of time');
    expect(t).toContain('time');
    expect(LOW_SHARE).toBe(0.25);
  });
});

describe('busyNow', () => {
  const a = (over: Partial<AgentActivity> = {}): AgentActivity => ({ faction: 0, tick: 200, state: 'working', since: 1000, at: 4000, commands: 0, budget: 12, steps: [], ...over });
  it('is how long a working agent has been at it, until its wake line arrives', () => {
    expect(busyNow(a(), [], 11_000)).toBe(10_000);
    expect(busyNow(a(), [], 2000)).toBe(3000); // never less than the runner last said
    expect(busyNow(a(), [wake(0, 200, 0, 5000)], 11_000)).toBe(0);
    expect(busyNow(a({ state: 'done' }), [], 11_000)).toBe(0);
    expect(busyNow(a({ paused: 'down' }), [], 11_000)).toBe(0);
    expect(busyNow(undefined, [], 11_000)).toBe(0);
  });
});

describe('applyBudgetRecord', () => {
  const replay = () => ({ header: {} as HeaderLine, wakes: [wake(0, 0, 300), wake(1, 0, 100), wake(0, 100, 300, 7)] });
  it('puts the budgets and each wake-up\'s time into a replay that has none, keeping times it had', () => {
    const r = replay();
    applyBudgetRecord(r, { budget: { tokens: 1000, ms: 100_000 }, wakes: [{ faction: 0, tick: 0, ms: 10_000 }, { faction: 1, tick: 0, ms: 60_000 }, { faction: 0, tick: 100, ms: 9 }, { faction: 5, tick: 9, ms: 1 }] });
    expect(r.header.budget).toEqual({ tokens: 1000, ms: 100_000 });
    expect(r.wakes.map((w) => w.ms)).toEqual([10_000, 60_000, 7]);
    expect(budgetLeft(r.header, r.wakes, 1, 0)).toMatchObject({ limit: 'time', ms: 40_000 });
  });
  it('leaves a replay with budgets of its own, and anything that is not a record, alone', () => {
    const own = replay(); own.header.budget = { tokens: 5, ms: 5 };
    applyBudgetRecord(own, { budget: { tokens: 1000, ms: 0 }, wakes: [{ faction: 0, tick: 0, ms: 1 }] });
    expect(own.header.budget).toEqual({ tokens: 5, ms: 5 });
    expect(own.wakes[0].ms).toBeUndefined();
    for (const junk of [null, 'x', {}, { budget: { tokens: -1, ms: 0 }, wakes: [] }, { budget: { tokens: 1, ms: 0 } }]) {
      const r = replay(); applyBudgetRecord(r, junk); expect(r.header.budget).toBeUndefined();
    }
  });
  it('a record with no time budget shows tokens only', () => {
    const r = replay(); applyBudgetRecord(r, { budget: { tokens: 1000, ms: 0 }, wakes: [] });
    expect(budgetLeft(r.header, r.wakes, 0, 100)).toEqual({ share: 0.4, limit: 'tokens', tokens: 400, ms: null });
  });
});
