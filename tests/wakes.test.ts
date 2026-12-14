// Agents choose when they are woken: end_turn's next_wake and wake_on (Nick, 2026-12-14).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HARNESS, RULES } from '../src/config';
import type { Agent } from '../src/harness/agent';
import { runMatch } from '../src/harness/match';
import { systemPrompt } from '../src/harness/prompt';
import { ToolExecutor } from '../src/harness/tools';
import { Library } from '../src/harness/library';
import { DEFAULT_TRIGGERS, TRIGGER_NAMES, WakeSchedule, parsePlan, planText } from '../src/harness/wakes';
import { parseReplay } from '../src/replay/reader';
import type { WakeLine } from '../src/replay/format';
import { Match } from '../src/sim/sim';
import { loadMap } from '../src/sim/map';

const faultline = () => JSON.parse(readFileSync(join(__dirname, '../maps/faultline.json'), 'utf8'));
const W = HARNESS.wake;

/** An agent that does `act` at each wake-up (counted from 0) and records what it was shown. */
function agent(act: (n: number, tools: ToolExecutor) => Promise<void> | void, seen: { tick: number; text: string }[] = []): Agent {
  let n = 0;
  return { model: 'test', wake: async (obs, tools) => { seen.push({ tick: obs.tick, text: obs.text }); await act(n++, tools as ToolExecutor); return { transcript: [], calls: 0, tokens: { input: 0, output: 0 } }; } };
}
const side = (name: string, make: () => Agent) => ({ name, model: 'test', prep: null, examples: true, makeAgent: make });
const wakeLines = (replay: Uint8Array): WakeLine[] => parseReplay(replay).wakes;

describe('end_turn plans the next wake-up', () => {
  it('reads next_wake and wake_on, keeps what is left out, and says what is wrong', () => {
    const now = { every: 100, on: [...DEFAULT_TRIGGERS] };
    expect(parsePlan({}, now, 100)).toEqual(now);
    expect(parsePlan({ next_wake: 250 }, now, 100)).toEqual({ every: 250, on: now.on });
    expect(parsePlan({ next_wake: '40' }, now, 100)).toEqual({ every: 40, on: now.on });
    expect(parsePlan({ wake_on: ['bot_lost', 'dm', 'dm'] }, now, 100)).toEqual({ every: 100, on: ['bot_lost', 'dm'] });
    expect(parsePlan({ wake_on: 'base_hit, enemy_near_base' }, now, 100)).toEqual({ every: 100, on: ['base_hit', 'enemy_near_base'] });
    expect(parsePlan({ wake_on: [] }, now, 100)).toEqual({ every: 100, on: [] });
    expect(parsePlan({ next_wake: W.minTicks - 1 }, now, 100)).toMatch(/^next_wake: a whole number of ticks from 10 to 2000/);
    expect(parsePlan({ next_wake: W.maxTicks + 1 }, now, 100)).toMatch(/^next_wake/);
    expect(parsePlan({ next_wake: 1.5 }, now, 100)).toMatch(/^next_wake/);
    expect(parsePlan({ wake_on: ['sunrise'] }, now, 100)).toMatch(/no such trigger "sunrise"/);
    expect(parsePlan({ wake_on: 7 }, now, 100)).toMatch(/^wake_on: a list/);
    expect(planText({ every: 300, on: [] })).toBe('in 300 ticks');
    expect(planText({ every: 50, on: ['dm', 'bot_lost'] })).toBe('in 50 ticks, or sooner on dm, bot_lost');
  });

  it('the agent sleeps as long as it asked to, and the replay records it', async () => {
    const seen: { tick: number; text: string }[] = [];
    const r = await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 700 },
      factions: [side('a', () => agent(async (_n, t) => { await t.call('end_turn', { next_wake: 250, wake_on: [] }); }, seen)), side('b', () => agent(() => {}))] });
    expect(seen.map((s) => s.tick)).toEqual([0, 250, 500]);
    expect(seen[0].text).toContain(`Next wake-up ${planText({ every: RULES.wakeInterval, on: [...DEFAULT_TRIGGERS] })}`);
    expect(seen[1].text).toContain('Next wake-up in 250 ticks. ===');
    expect(r.wakes).toEqual([3, 7]);
    const lines = wakeLines(r.replay);
    expect(lines.filter((l) => l.faction === 0).map((l) => l.next)).toEqual([0, 1, 2].map(() => ({ every: 250, on: [] })));
    expect(lines.filter((l) => l.faction === 1).map((l) => l.tick)).toEqual([0, 100, 200, 300, 400, 500, 600]);
  });

  it('a bad plan is refused and the old one stands', async () => {
    const tools = new ToolExecutor(await Library.withExamples(), { match: new Match({ map: loadMap(faultline(), 2), seed: 1, rules: RULES, factions: [{ name: 'a', site: 0 }, { name: 'b', site: 1 }] }), faction: 0, applied: [] } as never);
    const r = await tools.call('end_turn', { next_wake: 5 });
    expect(r.isError).toBe(true);
    expect(tools.wakePlan.every).toBe(RULES.wakeInterval);
    expect(tools.ended).toBe(false);
    expect((await tools.call('end_turn', { next_wake: 60, wake_on: 'bot_lost' })).text).toBe(`turn ended. Next wake-up in 60 ticks, or sooner on bot_lost, and on a hit on your base no sooner than ${W.baseHitGap} ticks from now.`);
    expect(tools.wakePlan).toEqual({ every: 60, on: ['bot_lost'] });
  });
});

describe('triggers wake an agent early', () => {
  it('a direct message wakes one that asked for it, no sooner than the minimum gap, and says why first', async () => {
    const seenB: { tick: number; text: string }[] = [];
    const r = await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 300 },
      factions: [
        side('a', () => agent(async (n, t) => { if (n === 0) await t.call('send_dm', { to: 1, text: 'truce?' }); await t.call('end_turn', { next_wake: 1000, wake_on: [] }); })),
        side('b', () => agent(async (_n, t) => { await t.call('end_turn', { next_wake: 1000, wake_on: ['dm'] }); }, seenB)),
      ] });
    expect(seenB.map((s) => s.tick)).toEqual([0, W.minGap]);
    expect(seenB[1].text.split('\n\n')[1]).toBe('WOKEN EARLY: dm: a message from a at tick 0');
    expect(seenB[1].text).toContain('from a (faction 0): truce?');
    const early = wakeLines(r.replay).find((l) => l.faction === 1 && l.tick === W.minGap)!;
    expect(early.woken).toEqual(['dm: a message from a at tick 0']);
  });

  it('only the triggers asked for fire, each once until the next wake-up; a wake-up on time is not early', () => {
    const m = new Match({ map: loadMap(faultline(), 2), seed: 1, rules: RULES, factions: [{ name: 'a', site: 0 }, { name: 'b', site: 1 }] });
    const s = new WakeSchedule(0, 100);
    expect(s.plan).toEqual({ every: 100, on: [] });
    s.woke(0, { every: 100, on: ['base_hit', 'bot_lost', 'queue_empty'] });
    m.tick();
    s.afterTick(m);
    expect(s.due(5)).toBe(false);
    const f = m.state.factions[0];
    f.events.push({ tick: 1, type: 'base_hit', amount: 5 }, { tick: 1, type: 'base_hit', amount: 5 }, { tick: 1, type: 'lost', id: 9, x: 3, y: 4 }, { tick: 1, type: 'sighted', kind: 'base', faction: 1, id: 2, x: 50, y: 30, by: 7 });
    s.afterTick(m);
    expect(s.fired.map((x) => x.trigger)).toEqual(['base_hit', 'bot_lost']); // enemy_base_found was not asked for
    expect(s.due(W.minGap - 1)).toBe(false);
    expect(s.due(W.minGap)).toBe(true);
    expect(s.reasons(W.minGap)).toEqual(['base_hit: your base took damage at tick 1', 'bot_lost: unit 9 lost at (3,4) at tick 1']);
    expect(s.reasons(100)).toEqual([]);
    s.woke(W.minGap, s.plan);
    expect([s.fired, s.nextAt]).toEqual([[], W.minGap + 100]);
    // The factory queue running out.
    f.queue.push({ designId: 0, progress: 0, cost: 10, started: false } as never);
    s.afterTick(m);
    f.queue.length = 0;
    s.afterTick(m);
    expect(s.fired.map((x) => x.trigger)).toEqual(['queue_empty']);
  });

  it('an enemy bot coming near the base, and a deposit not seen before, fire once each', () => {
    const m = new Match({ map: loadMap(faultline(), 2), seed: 1, rules: RULES, factions: [{ name: 'a', site: 0 }, { name: 'b', site: 1 }] });
    const s = new WakeSchedule(0, 100);
    s.woke(0, { every: 100, on: ['enemy_near_base', 'deposit_found'] });
    m.tick();
    s.afterTick(m); // what is in sight at the start is known, not found
    expect(s.fired).toEqual([]);
    const base = m.unit(m.state.factions[0].baseId)!;
    const enemy = m.state.units.find((u) => u.faction === 1 && u.kind === 'base')!;
    // Put an enemy bot beside our base, as if it walked there.
    const bot = { ...enemy, id: 999, kind: 'bot', x: base.x + 2, y: base.y } as never;
    m.state.units.push(bot);
    (m as unknown as { byId: Map<number, unknown> }).byId.set(999, bot);
    s.afterTick(m);
    s.afterTick(m);
    expect(s.fired.map((x) => x.trigger)).toEqual(['enemy_near_base']);
    expect(s.fired[0].text).toMatch(/^an enemy bot, unit 999, at \(\d+,\d+\)/);
  });
});

describe('a base hit always wakes', () => {
  it('wakes an agent that did not ask for base_hit, but only after the longer gap', () => {
    const m = new Match({ map: loadMap(faultline(), 2), seed: 1, rules: RULES, factions: [{ name: 'a', site: 0 }, { name: 'b', site: 1 }] });
    const s = new WakeSchedule(0, 100);
    s.woke(0, { every: 2000, on: [] });
    m.tick();
    m.state.factions[0].events.push({ tick: 1, type: 'base_hit', amount: 5 }, { tick: 1, type: 'lost', id: 9, x: 3, y: 4 });
    s.afterTick(m);
    expect(s.fired).toEqual([{ trigger: 'base_hit', text: 'your base took damage at tick 1', always: true }]); // bot_lost was not asked for
    expect(s.due(W.minGap)).toBe(false);
    expect(s.due(W.baseHitGap - 1)).toBe(false);
    expect(s.due(W.baseHitGap)).toBe(true);
    expect(s.reasons(W.baseHitGap)).toEqual(['base_hit: your base took damage at tick 1']);
  });

  it('keeps the short gap when base_hit was asked for, or when another trigger fired too', () => {
    const m = new Match({ map: loadMap(faultline(), 2), seed: 1, rules: RULES, factions: [{ name: 'a', site: 0 }, { name: 'b', site: 1 }] });
    const s = new WakeSchedule(0, 100);
    s.woke(0, { every: 2000, on: ['bot_lost'] });
    m.tick();
    m.state.factions[0].events.push({ tick: 1, type: 'base_hit', amount: 5 }, { tick: 1, type: 'lost', id: 9, x: 3, y: 4 });
    s.afterTick(m);
    expect(s.due(W.minGap)).toBe(true);
    const t = new WakeSchedule(0, 100);
    t.woke(0, { every: 2000, on: ['base_hit'] });
    m.state.factions[0].events.push({ tick: 2, type: 'base_hit', amount: 5 });
    t.afterTick(m);
    expect(t.fired[0].always).toBeUndefined();
    expect(t.due(W.minGap)).toBe(true);
    expect(planText(t.plan)).toBe('in 2000 ticks, or sooner on base_hit');
  });
});

describe('the rules say so', () => {
  it('tells an agent how to choose its wake-ups, unless it is a one-shot match', () => {
    const budgets = { toolCallsPerWake: 10, outputTokensPerWake: 1000, maxTokensPerCall: 1000, contextTokens: 10_000 };
    const rules = systemPrompt({ mode: 'match', budgets });
    expect(rules).toContain('end_turn takes next_wake');
    for (const t of TRIGGER_NAMES) expect(rules).toContain(t);
    expect(systemPrompt({ mode: 'match', budgets, oneShot: true })).not.toContain('next_wake');
  });
});
