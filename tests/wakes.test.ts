// Agents choose when they are woken: end_turn's next_wake, and their base program's wake() (Nick, 2026-12-14).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HARNESS, RULES } from '../src/config';
import type { Agent } from '../src/harness/agent';
import { runMatch } from '../src/harness/match';
import { systemPrompt } from '../src/harness/prompt';
import { ToolExecutor } from '../src/harness/tools';
import { Library } from '../src/harness/library';
import { MAX_LISTED, STOP_NOW, STOP_NOW_BOX, WakeSchedule, parsePlan, planText } from '../src/harness/wakes';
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

const newMatch = () => new Match({ map: loadMap(faultline(), 2), seed: 1, rules: RULES, factions: [{ name: 'a', site: 0 }, { name: 'b', site: 1 }] });

describe('end_turn plans the next wake-up', () => {
  it('reads next_wake, keeps it when left out, and says what is wrong', () => {
    const now = { every: 100 };
    expect(parsePlan({}, now, 100)).toEqual(now);
    expect(parsePlan({ next_wake: 250 }, now, 100)).toEqual({ every: 250 });
    expect(parsePlan({ next_wake: '40' }, now, 100)).toEqual({ every: 40 });
    expect(parsePlan({ next_wake: W.minTicks - 1 }, now, 100)).toMatch(/^next_wake: a whole number of ticks from 10 to 2000/);
    expect(parsePlan({ next_wake: W.maxTicks + 1 }, now, 100)).toMatch(/^next_wake/);
    expect(parsePlan({ next_wake: 1.5 }, now, 100)).toMatch(/^next_wake/);
    // An agent whose notes still say wake_on is told where that went.
    expect(parsePlan({ wake_on: ['dm'] }, now, 100)).toMatch(/^wake_on is gone: .*calling wake\(code\)/);
    expect(planText({ every: 300 })).toBe('in 300 ticks, or sooner if your base program calls wake()');
  });

  it('the agent sleeps as long as it asked to, and the replay records it', async () => {
    const seen: { tick: number; text: string }[] = [];
    const r = await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 700 },
      factions: [side('a', () => agent(async (_n, t) => { await t.call('end_turn', { next_wake: 250 }); }, seen)), side('b', () => agent(() => {}))] });
    expect(seen.map((s) => s.tick)).toEqual([0, 250, 500]);
    expect(seen[0].text).toContain(`Next wake-up ${planText({ every: RULES.wakeInterval })}`);
    expect(seen[1].text).toContain(`Next wake-up ${planText({ every: 250 })}. ===`);
    expect(r.wakes).toEqual([3, 7]);
    const lines = wakeLines(r.replay);
    expect(lines.filter((l) => l.faction === 0).map((l) => l.next)).toEqual([0, 1, 2].map(() => ({ every: 250 })));
    expect(lines.filter((l) => l.faction === 1).map((l) => l.tick)).toEqual([0, 100, 200, 300, 400, 500, 600]);
  });

  it('a bad plan is refused and the old one stands', async () => {
    const tools = new ToolExecutor(await Library.withExamples(), { match: newMatch(), faction: 0, applied: [] } as never);
    const r = await tools.call('end_turn', { next_wake: 5 });
    expect(r.isError).toBe(true);
    expect(tools.wakePlan.every).toBe(RULES.wakeInterval);
    expect(tools.ended).toBe(false);
    expect((await tools.call('end_turn', { next_wake: 60 })).text).toBe(`turn ended. Next wake-up ${planText({ every: 60 })}, and on a hit on your base no sooner than ${W.baseHitGap} ticks from now. ${STOP_NOW}`);
    expect(tools.wakePlan).toEqual({ every: 60 });
  });

  it('a dev box is told to run end_turn in its shell, last and alone, after pushing', () => {
    // Haiku called end_turn as a tool of its harness; GLM ran git push after it; batched calls were cut off.
    const budgets = { toolCallsPerWake: 10, outputTokensPerWake: 1000, maxTokensPerCall: 1000, contextTokens: 10_000 };
    const rules = systemPrompt({ mode: 'match', budgets, repo: true });
    expect(rules).toContain('run `orewar end_turn --next_wake <ticks>` in your shell: it is a command like the others, not a tool of your harness. Run it last and alone, after you have committed and pushed');
    const agents = readFileSync(join(__dirname, '../cloud/devbox/AGENTS.md'), 'utf8').replace(/\s+/g, ' ');
    expect(agents).toContain('Run `orewar end_turn` last and alone, after you have committed and pushed, not batched with other commands in one reply');
    expect(STOP_NOW_BOX).toContain('Commit and push before end_turn, not after.');
  });
});

describe('the base program wakes its agent', () => {
  it('wake(code) in a base program wakes the agent no sooner than the minimum gap, and the report says which calls', async () => {
    const seen: { tick: number; text: string }[] = [];
    // Calls wake(7) at tick 3 and wake(t) on ticks 20 to 22; does nothing otherwise.
    const BASE = `export function tick(): void { const t = now(); if (t == 3) wake(7); if (t >= 20 && t <= 22) wake(t); }`;
    const r = await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 60 },
      factions: [
        side('a', () => agent(async (n, t) => {
          if (n === 0) { await t.call('save_design', { name: 'caller', kind: 'base', source: BASE }); await t.call('set_base_program', { design: 'caller' }); }
          await t.call('end_turn', { next_wake: 1000 });
        }, seen)),
        side('b', () => agent(async (_n, t) => { await t.call('end_turn', { next_wake: 1000 }); })),
      ] });
    // Woken the tick after a call, but not within the minimum gap of the last wake-up: the calls wait and come together.
    expect(seen.map((s) => s.tick)).toEqual([0, W.minGap, 21, 21 + W.minGap]);
    const early = seen.map((s) => s.text.split('\n\n')[1]);
    expect(early[1]).toBe('WOKEN EARLY: your base program called wake(7) at tick 3');
    expect(early[2]).toBe('WOKEN EARLY: your base program called wake(20) at tick 20');
    expect(early[3]).toBe('WOKEN EARLY: your base program called wake(21) at tick 21; your base program called wake(22) at tick 22');
    expect(wakeLines(r.replay).filter((l) => l.faction === 0).map((l) => l.woken)).toEqual([undefined, ['your base program called wake(7) at tick 3'], expect.any(Array), expect.any(Array)]);
  });

  it('a bot\'s wake() does nothing, and wake() is in the rules', async () => {
    const m = newMatch();
    const s = new WakeSchedule(0, 100);
    s.woke(0, { every: 2000 });
    m.tick();
    s.afterTick(m);
    expect(s.due(W.minGap)).toBe(false);
    const budgets = { toolCallsPerWake: 10, outputTokensPerWake: 1000, maxTokensPerCall: 1000, contextTokens: 10_000 };
    expect(systemPrompt({ mode: 'match', budgets })).toContain('wake(code: i32): i32');
  });

  it('lists the first calls and counts the rest', () => {
    const m = newMatch();
    const s = new WakeSchedule(0, 100);
    s.woke(0, { every: 2000 });
    m.tick();
    for (let i = 0; i < MAX_LISTED + 3; i++) m.state.factions[0].events.push({ tick: 1 + i, type: 'wake', amount: i });
    s.afterTick(m);
    expect(s.due(W.minGap - 1)).toBe(false);
    expect(s.due(W.minGap)).toBe(true);
    const why = s.reasons(W.minGap);
    expect(why).toHaveLength(MAX_LISTED + 1);
    expect(why[0]).toBe('your base program called wake(0) at tick 1');
    expect(why[MAX_LISTED]).toBe(`and 3 more wake() calls, the last at tick ${MAX_LISTED + 3}`);
    expect(s.reasons(2000)).toEqual([]); // a wake-up on time is not early
    s.woke(W.minGap, s.plan);
    expect([s.calls, s.called, s.nextAt]).toEqual([[], 0, W.minGap + 2000]);
  });
});

describe('a base hit always wakes', () => {
  it('wakes the agent, but only after the longer gap, unless its base program also called wake()', () => {
    const m = newMatch();
    const s = new WakeSchedule(0, 100);
    s.woke(0, { every: 2000 });
    m.tick();
    m.state.factions[0].events.push({ tick: 1, type: 'base_hit', amount: 5 }, { tick: 2, type: 'base_hit', amount: 5 }, { tick: 1, type: 'lost', id: 9, x: 3, y: 4 });
    s.afterTick(m);
    expect(s.due(W.minGap)).toBe(false);
    expect(s.due(W.baseHitGap - 1)).toBe(false);
    expect(s.due(W.baseHitGap)).toBe(true);
    expect(s.reasons(W.baseHitGap)).toEqual([`your base took damage at tick 1, the first hit since your last wake-up (a hit wakes you no sooner than ${W.baseHitGap} ticks after your last wake-up)`]);
    m.state.factions[0].events.push({ tick: 3, type: 'wake', amount: 1 });
    s.afterTick(m);
    expect(s.due(W.minGap)).toBe(true);
    expect(s.reasons(W.minGap)).toEqual(['your base program called wake(1) at tick 3', `your base took damage at tick 1, the first hit since your last wake-up (a hit wakes you no sooner than ${W.baseHitGap} ticks after your last wake-up)`]);
  });
});

describe('the rules say so', () => {
  it('tells an agent how to choose its wake-ups, unless it is a one-shot match', () => {
    const budgets = { toolCallsPerWake: 10, outputTokensPerWake: 1000, maxTokensPerCall: 1000, contextTokens: 10_000 };
    const rules = systemPrompt({ mode: 'match', budgets });
    expect(rules).toContain('end_turn takes next_wake');
    expect(rules).toContain('calling wake(code)');
    expect(rules).not.toContain('wake_on');
    expect(systemPrompt({ mode: 'match', budgets, oneShot: true })).not.toContain('next_wake');
  });
});
