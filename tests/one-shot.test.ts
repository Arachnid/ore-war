// One-shot play: each agent is woken once, at tick 0, and the match then runs to its end with no agent involved.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { HARNESS, type Budgets } from '../src/config';
import type { Block, CompleteRequest, Completion, ModelAdapter } from '../src/harness/adapters/types';
import { LlmAgent } from '../src/harness/agent';
import { Library } from '../src/harness/library';
import { DEFAULT_BUDGETS, ONE_SHOT_BUDGETS, runMatch, runSeries, type FactionSetup } from '../src/harness/match';
import { FactionView, observe } from '../src/harness/observe';
import { systemPrompt } from '../src/harness/prompt';
import { ScriptedAgent, defaultPolicy, oneShotPolicy, type Policy } from '../src/harness/scripted';
import { ToolExecutor } from '../src/harness/tools';
import { parseReplay } from '../src/replay/reader';
import { verifyReplay } from '../src/replay/verify';
import type { MapFile } from '../src/sim/types';
import { open, world } from './helpers';

const MAP: MapFile = {
  name: 'one-shot', width: 32, height: 14, rows: open(32, 14),
  deposits: [{ x: 7, y: 4, kind: 'ore', amount: 1500 }, { x: 24, y: 9, kind: 'ore', amount: 1500 }, { x: 5, y: 8, kind: 'crystal', amount: 400 }, { x: 26, y: 5, kind: 'crystal', amount: 400 }],
  sites: [{ x: 2, y: 2 }, { x: 29, y: 11 }],
};
const BUDGETS: Budgets = { toolCallsPerWake: 6, outputTokensPerWake: 10_000, maxTokensPerCall: 2_000, contextTokens: 100_000 };
const scripted = (name: string, policy: Policy, seen?: number[]): FactionSetup => ({
  name, model: 'scripted', prep: null,
  makeAgent: () => new ScriptedAgent(async (obs, tools, wake) => { seen?.push(obs.tick); await policy(obs, tools, wake); }),
});

describe('a one-shot match', () => {
  it('wakes each agent once, at tick 0, and runs to the end on the base programs alone', async () => {
    const woken: number[][] = [[], []], progress: number[] = [];
    const r = await runMatch({
      map: MAP, seed: 5, sites: [0, 1], rules: { tickCap: 600 }, oneShot: true,
      factions: [scripted('red', oneShotPolicy, woken[0]), scripted('blue', oneShotPolicy, woken[1])],
      onProgress: (tick) => progress.push(tick),
    });
    expect(woken).toEqual([[0], [0]]);
    expect(progress).toEqual([0, 100, 200, 300, 400, 500]);
    const replay = parseReplay(r.replay);
    expect(replay.header.oneShot).toBe(true);
    expect(replay.wakes.map((w) => [w.tick, w.faction])).toEqual([[0, 0], [0, 1]]);
    expect(replay.cmds.map((c) => c.tick)).toEqual([0]);
    expect((await verifyReplay(replay)).ok).toBe(true);
    // The opening relay was queued by the agent; everything else was the base program's doing, long after the wake-up.
    const built = replay.ticks.flatMap((t) => t.ev.filter((e) => e.type === 'built').map((e) => ({ tick: t.t, faction: e.faction, name: replay.designs.find((d) => d.id === e.designId)!.name })));
    for (const f of [0, 1]) {
      const mine = built.filter((b) => b.faction === f);
      expect(mine[0].name).toBe('relay');
      expect(mine.filter((b) => b.name === 'miner').length).toBeGreaterThanOrEqual(4);
      expect(mine[mine.length - 1].tick).toBeGreaterThan(100);
    }
    expect(r.ticks).toBe(600);
    expect(r.skipped).toBe(0);
  });

  it('can still be stopped between wake intervals, though nobody is woken at them', async () => {
    const asked: number[] = [];
    let tickNow = 0;
    const r = await runMatch({
      map: MAP, seed: 5, sites: [0, 1], rules: { tickCap: 1200 }, oneShot: true,
      factions: [scripted('red', oneShotPolicy), scripted('blue', oneShotPolicy)],
      onProgress: (tick) => { tickNow = tick; },
      shouldStop: () => { asked.push(tickNow); return tickNow >= 200 ? 'enough' : false; },
    });
    expect(r.ticks).toBe(300);
    expect(r.stopped).toBe('enough');
    expect(asked).toEqual([0, 100, 200]);
    expect((await verifyReplay(parseReplay(r.replay))).ok).toBe(true);
  });

  it('an ordinary match is not marked one-shot and wakes agents at every interval', async () => {
    const woken: number[] = [];
    const r = await runMatch({ map: MAP, seed: 5, sites: [0, 1], rules: { tickCap: 300 }, factions: [scripted('red', defaultPolicy, woken), scripted('blue', defaultPolicy)] });
    expect(woken).toEqual([0, 100, 200]);
    expect(parseReplay(r.replay).header.oneShot).toBeUndefined();
  });

  it('a faction that sets no base program builds what it queued at tick 0 and nothing after', async () => {
    const r = await runMatch({
      map: MAP, seed: 5, sites: [0, 1], rules: { tickCap: 1000 }, oneShot: true, examples: false,
      factions: [scripted('red', async () => {}), { ...scripted('blue', async (_o, tools) => { await tools.call('queue_build', { design: 'miner', count: 2 }); }), examples: true }],
    });
    const replay = parseReplay(r.replay);
    const built = replay.ticks.flatMap((t) => t.ev.filter((e) => e.type === 'built'));
    expect(built.map((e) => e.faction)).toEqual([1, 1]);
  });

  it('a series plays every match one-shot', async () => {
    const woken: number[] = [];
    const s = await runSeries({ map: MAP, seed: 2, rules: { tickCap: 250 }, oneShot: true, factions: [scripted('red', oneShotPolicy, woken), scripted('blue', oneShotPolicy)] });
    expect(woken).toEqual([0, 0]);
    expect(s.matches.map((m) => parseReplay(m.replay).header.oneShot)).toEqual([true, true]);
  });

  it('a model is called only during its one wake-up, with the one-shot budgets and no direct messages', async () => {
    const systems: string[] = [];
    class Fake implements ModelAdapter {
      requests: CompleteRequest[] = [];
      async complete(req: CompleteRequest): Promise<Completion> {
        this.requests.push(req);
        const n = this.requests.length - 1;
        const content: Block[] = n === 0
          ? [{ type: 'tool_use', id: 'a', name: 'set_base_program', input: { design: 'foreman' } }, { type: 'tool_use', id: 'b', name: 'send_dm', input: { to: 1, text: 'hello' } }]
          : [{ type: 'tool_use', id: 'c', name: 'end_turn', input: {} }];
        return { content, stop: 'tool_use', usage: { input: 100, output: 20 } };
      }
    }
    const fake = new Fake();
    const budgetsSeen: Budgets[] = [];
    const model = (budgets: Budgets): FactionSetup => ({
      name: 'red', model: 'fake', prep: null,
      makeAgent: (system) => { systems.push(system); budgetsSeen.push(budgets); return new LlmAgent(fake, { system, model: 'fake', vision: false, budgets }); },
    });
    const r = await runMatch({ map: MAP, seed: 1, sites: [0, 1], rules: { tickCap: 400 }, oneShot: true, factions: [model(ONE_SHOT_BUDGETS), scripted('blue', oneShotPolicy)] });
    expect(fake.requests).toHaveLength(2);
    expect(r.usage[0].calls).toBe(2);
    expect(fake.requests[0].tools.map((t) => t.name)).not.toContain('send_dm');
    expect(fake.requests[0].tools.map((t) => t.name)).toContain('queue_build');
    const results = fake.requests[1].messages[2].content.filter((b) => b.type === 'tool_result') as Extract<Block, { type: 'tool_result' }>[];
    expect(results[0].text).toBe('base program is now "foreman". Blueprints: 0 miner, 1 relay, 2 raider, 3 heavy, 4 fighter');
    expect(results[1]).toMatchObject({ isError: true, text: '"send_dm" is not available in a one-shot match: nobody is woken again to receive it' });
    expect(systems[0]).toContain(`In your one wake-up you have ${HARNESS.oneShot.toolCalls} tool calls and about ${HARNESS.oneShot.outputTokens} output tokens`);
    expect(systems[0]).toContain('# One-shot play');
    const first = fake.requests[0].messages[0].content[0] as Extract<Block, { type: 'text' }>;
    expect(first.text).toContain('=== Wake-up at tick 0 of at most 400. This is your only wake-up: the match runs to its end without you. ===');
    const replay = parseReplay(r.replay);
    expect(replay.wakes.filter((w) => w.faction === 0)).toHaveLength(1);
    expect(replay.wakes[0].dms).toEqual([]);
    expect(replay.ticks.flatMap((t) => t.ev).filter((e) => e.type === 'built' && e.faction === 0).length).toBeGreaterThan(0);
  });

  it('budgets default to the one-shot ones and a setup can still override them', async () => {
    expect(ONE_SHOT_BUDGETS).toEqual({ ...DEFAULT_BUDGETS, toolCallsPerWake: HARNESS.oneShot.toolCalls, outputTokensPerWake: HARNESS.oneShot.outputTokens });
    const systems: string[] = [];
    const quiet = (): FactionSetup => ({ name: 'q' + systems.length, model: 'scripted', prep: null, makeAgent: (system) => { systems.push(system); return new ScriptedAgent(async () => {}); } });
    await runMatch({ map: MAP, seed: 1, sites: [0, 1], rules: { tickCap: 1 }, oneShot: true, budgets: { toolCallsPerWake: 7 }, factions: [quiet(), quiet()] });
    expect(systems[0]).toContain(`In your one wake-up you have 7 tool calls and about ${HARNESS.oneShot.outputTokens} output tokens`);
    await runMatch({ map: MAP, seed: 1, sites: [0, 1], rules: { tickCap: 1 }, factions: [quiet(), quiet()] });
    expect(systems[2]).toContain(`Per wake-up you have ${HARNESS.toolCallsPerWake} tool calls`);
  });
});

describe('one-shot: what the agent is told', () => {
  const match = (oneShot: boolean) => systemPrompt({ mode: 'match', budgets: BUDGETS, map: MAP, faction: 0, names: ['red', 'blue'], site: 0, oneShot });

  it('the match prompt describes the single wake-up and drops what needs a second one', () => {
    const p = match(true), q = match(false);
    expect(p).toContain('This is one-shot play: each agent gets a single wake-up, at tick 0');
    expect(p).not.toContain('end_turn takes next_wake');
    expect(p).toContain('# One-shot play');
    expect(p).toContain('This wake-up is the only one you get.');
    expect(p).toContain('In your one wake-up you have 6 tool calls and about 10000 output tokens');
    expect(p).not.toContain('send_dm, concede, end_turn');
    expect(p).not.toContain('The whole match is one conversation');
    expect(q).toContain('end_turn takes next_wake');
    expect(q).toContain('send_dm, concede, end_turn');
    expect(q).toContain('The whole match is one conversation');
    expect(q).not.toContain('one-shot');
    expect(q).not.toContain('One-shot');
  });

  it('the prep prompt says the matches will be one-shot, and is otherwise an ordinary prep prompt', () => {
    const p = systemPrompt({ mode: 'prep', budgets: BUDGETS, oneShot: true }), q = systemPrompt({ mode: 'prep', budgets: BUDGETS });
    expect(p).toContain('Your matches will be one-shot: you are woken once, at tick 0');
    expect(p).toContain('Per wake-up you have 6 tool calls');
    expect(p).not.toContain('# One-shot play');
    expect(q).not.toContain('one-shot');
  });

  it('the report says it is the only one', async () => {
    const m = world(open(30, 12), { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] });
    const lib = await Library.withExamples();
    expect(observe(m, new FactionView(0), lib, { image: false, oneShot: true }).text).toContain('This is your only wake-up: the match runs to its end without you. ===');
    expect(observe(m, new FactionView(0), lib, { image: false }).text).toContain('Next wake-up in 100 ticks, or sooner if your base program calls wake(). ===');
  });

  it('send_dm and concede are neither listed nor run in a one-shot match, and is both in an ordinary one', async () => {
    const m = world(open(30, 12), { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] });
    const lib = await Library.withExamples();
    const one = new ToolExecutor(lib, { match: m, faction: 0, oneShot: true }), usual = new ToolExecutor(lib, { match: m, faction: 0 });
    expect(one.defs().map((d) => d.name)).toEqual(usual.defs().map((d) => d.name).filter((n) => n !== 'send_dm' && n !== 'concede'));
    expect((await one.call('send_dm', { to: 1, text: 'x' })).isError).toBe(true);
    expect(one.dms).toEqual([]);
    expect((await usual.call('send_dm', { to: 1, text: 'x' })).isError).toBeUndefined();
  });
});

describe('one-shot from the command line', () => {
  const root = join(__dirname, '..');
  const tmp = () => mkdtempSync(join(tmpdir(), 'arena-one-shot-'));
  async function cli(...argv: string[]): Promise<{ code: number; out: string }> {
    const lines: string[] = [];
    const code = await main(argv, (l) => lines.push(l));
    return { code, out: lines.join('\n') };
  }
  const read = (out: string) => ({ summary: JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8')), replay: parseReplay(new Uint8Array(readFileSync(join(out, 'match-1.replay.gz')))) });

  it('a config with oneShot plays one-shot with the scripted one-shot baseline, and the replay verifies', async () => {
    const out = tmp();
    const r = await cli('run', join(root, 'examples/one-shot.json'), '--out', out, '--ticks', '700');
    expect(r.code, r.out).toBe(0);
    const { summary, replay } = read(out);
    expect(summary.oneShot).toBe(true);
    expect(replay.header.oneShot).toBe(true);
    expect(replay.wakes.map((w) => w.tick)).toEqual([0, 0]);
    expect(replay.wakes[0].commands.map((c) => c.t)).toEqual(['baseProgram', 'baseProgram', 'build']);
    expect(replay.ticks.flatMap((t) => t.ev).filter((e) => e.type === 'built').length).toBeGreaterThan(4);
    expect((await cli('verify', join(out, 'match-1.replay.gz'))).code).toBe(0);
  });

  it('--one-shot turns it on for any config, and --one-shot false turns it off', async () => {
    const on = tmp(), off = tmp();
    expect((await cli('run', join(root, 'examples/duel.json'), '--out', on, '--ticks', '250', '--one-shot', 'true')).code).toBe(0);
    expect(read(on).replay.wakes.map((w) => w.tick)).toEqual([0, 0]);
    expect(read(on).summary.oneShot).toBe(true);
    expect((await cli('run', join(root, 'examples/one-shot.json'), '--out', off, '--ticks', '250', '--one-shot', 'false')).code).toBe(0);
    expect(read(off).replay.wakes.map((w) => w.tick)).toEqual([0, 0, 100, 100, 200, 200]);
    expect(read(off).summary.oneShot).toBeUndefined();
    expect(read(off).replay.header.oneShot).toBeUndefined();
  });
});
