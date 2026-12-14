import { describe, it, expect } from 'vitest';
import { LlmAgent } from '../src/harness/agent';
import type { Block, CompleteRequest, Completion, ModelAdapter } from '../src/harness/adapters/types';
import { Library } from '../src/harness/library';
import { runMatch } from '../src/harness/match';
import { runPrep } from '../src/harness/prep';
import { ScriptedAgent } from '../src/harness/scripted';
import { PRICES, addUsage, noUsage, usd, type Usage } from '../src/harness/spend';
import { ToolExecutor } from '../src/harness/tools';
import { parseReplay } from '../src/replay/reader';
import type { Budgets } from '../src/config';
import type { MapFile } from '../src/sim/types';
import { open } from './helpers';

const BUDGETS: Budgets = { toolCallsPerWake: 6, outputTokensPerWake: 10_000, maxTokensPerCall: 2_000, contextTokens: 100_000 };
const SMALL: MapFile = { name: 'small', width: 30, height: 12, rows: open(30, 12), sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }], deposits: [] };
const use = (name: string, input: unknown, id: string): Block => ({ type: 'tool_use', id, name, input });

/** Two model calls per wake-up: one tool call, then end_turn. Every call reports the same usage. */
class Metered implements ModelAdapter {
  private n = 0;
  async complete(_req: CompleteRequest): Promise<Completion> {
    const first = this.n++ % 2 === 0;
    return { content: [first ? use('list_designs', {}, 'a' + this.n) : use('end_turn', {}, 'b' + this.n)], stop: 'tool_use', usage: { input: 1000, output: 40, cacheRead: 700, cacheWrite: 200 } };
  }
}
const metered = () => new LlmAgent(new Metered(), { system: 'sys', model: 'm', vision: false, budgets: BUDGETS });
const TWO_CALLS: Usage = { calls: 2, input: 2000, cacheRead: 1400, cacheWrite: 400, output: 80 };

describe('spending', () => {
  it('prices a usage: uncached input, cache reads, cache writes and output each at their own rate', () => {
    const u: Usage = { calls: 2, input: 1_000_000, cacheRead: 600_000, cacheWrite: 200_000, output: 100_000 };
    expect(usd(u, PRICES['claude-opus-5-5'])).toBeCloseTo(0.2 * 4 + 0.6 * 0.2 + 0.2 * 5 + 0.1 * 20, 6);
    expect(usd(u, { input: 3, output: 15 })).toBeCloseTo(1 * 3 + 0.1 * 15, 6);   // no cache prices given: all input at the input price
    expect(usd(u, undefined)).toBeNull();
    expect(addUsage(noUsage(), u)).toEqual(u);
  });
  it('never prices a usage below nothing, even one counted without its cached tokens', () => {
    const u: Usage = { calls: 22, input: 76, cacheRead: 1_062_146, cacheWrite: 62_450, output: 6_154 };
    expect(usd(u, PRICES['claude-opus-5-5'])).toBeCloseTo((1_062_146 * 0.2 + 62_450 * 5 + 6_154 * 20) / 1e6, 6);
  });

  it('a wake-up reports the tokens of every model call it made', async () => {
    const rec = await metered().wake({ tick: 0, text: 'go', data: { ore: 0, crystal: 0, hp: 0, queue: 0, own: [], enemies: [] } }, new ToolExecutor(await Library.withExamples()));
    expect(rec.usage).toEqual(TWO_CALLS);
  });

  it('a match records usage per wake-up in the replay and totals it per faction', async () => {
    const r = await runMatch({ map: SMALL, seed: 1, sites: [0, 1], rules: { tickCap: 250 }, factions: [
      { name: 'a', model: 'm', prep: null, makeAgent: () => metered() },
      { name: 'b', model: 'scripted', prep: null, makeAgent: () => new ScriptedAgent(async () => {}) },
    ] });
    const wakes = parseReplay(r.replay).wakes;
    expect(wakes.filter((w) => w.faction === 0).map((w) => w.usage)).toEqual([TWO_CALLS, TWO_CALLS, TWO_CALLS]);
    expect(wakes.filter((w) => w.faction === 1).every((w) => w.usage === undefined)).toBe(true);
    expect(r.usage).toEqual([{ calls: 6, input: 6000, cacheRead: 4200, cacheWrite: 1200, output: 240 }, noUsage()]);
  });

  it('a prep file says what the session used', async () => {
    expect((await runPrep(metered(), 'm')).usage).toEqual(TWO_CALLS);
  });
});
