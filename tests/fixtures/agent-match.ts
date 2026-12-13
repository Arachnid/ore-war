// A short match played by scripted "models" that reason, call tools, send direct messages and keep notes:
// a realistic sample for the agent feed. Deterministic.
import type { Block, CompleteRequest, Completion, ModelAdapter } from '../../src/harness/adapters/types';
import { LlmAgent } from '../../src/harness/agent';
import { DEFAULT_BUDGETS, runMatch } from '../../src/harness/match';
import { EXAMPLES } from '../../src/harness/examples';
import { ScriptedAgent } from '../../src/harness/scripted';
import type { MapFile } from '../../src/sim/types';

export const AGENT_MAP: MapFile = {
  name: 'feed-sample', width: 32, height: 14, rows: Array.from({ length: 14 }, () => '.'.repeat(32)),
  deposits: [{ x: 7, y: 4, kind: 'ore', amount: 400 }, { x: 25, y: 9, kind: 'ore', amount: 400 }, { x: 16, y: 3, kind: 'crystal', amount: 300 }],
  sites: [{ x: 2, y: 2 }, { x: 29, y: 11 }, { x: 16, y: 11 }],
};
/** Text a model wrote that would do harm if it were put on the page as HTML. */
export const HOSTILE = '<img src=x onerror="window.__pwned=1"><b>bold</b>';

/**
 * A model that plays a fixed turn at each wake-up: reasoning and a plan, then list_designs (a long result),
 * a build, a direct message, new notes, and a closing remark. `fail` lists the wake-ups whose model call fails.
 * At wake-up `late`, if given, it first saves a design of its own and builds that instead: a design the match
 * first hears of long after it began.
 */
export class ScriptedModel implements ModelAdapter {
  private wake = -1;
  constructor(private me: string, private other: string, private fail: number[] = [], private late = -1) {}
  async complete(req: CompleteRequest): Promise<Completion> {
    const last = req.messages[req.messages.length - 1];
    const step = last.content.some((b) => b.type === 'tool_result') ? (req.messages.length - 1 - req.messages.findLastIndex((m) => m.role === 'user' && m.content[0]?.type === 'text')) / 2 : 0;
    if (step === 0) this.wake++;
    const w = this.wake, id = (k: string) => `${this.me}-${w}-${k}`;
    if (this.fail.includes(w)) throw new Error('endpoint answered 503');
    const miner = EXAMPLES.find((e) => e.name === 'miner')!;
    const own: Block[][] = w === this.late ? [[{ type: 'tool_use', id: id('save'), name: 'save_design', input: { name: 'digger', kind: 'bot', parts: miner.parts, source: miner.source } }]] : [];
    const turn: Block[][] = [
      [{ type: 'opaque', provider: 'anthropic', data: { type: 'thinking', thinking: `Wake ${w} for ${this.me}: count the ore, then decide. ${HOSTILE}`, signature: 's' } },
        { type: 'text', text: `Plan ${w}: check designs, build a miner, talk to ${this.other}.` },
        { type: 'tool_use', id: id('list'), name: 'list_designs', input: {} }],
      ...own,
      [{ type: 'tool_use', id: id('build'), name: 'queue_build', input: { design: own.length ? 'digger' : 'miner' } },
        { type: 'tool_use', id: id('dm'), name: 'send_dm', input: { to: this.other, text: `From ${this.me} at wake ${w}: truce? ${HOSTILE}` } }],
      [{ type: 'tool_use', id: id('notes'), name: 'write_notes', input: { text: `Opening: miners.\nWake ${w}: asked ${this.other} for a truce.` } }],
      [{ type: 'text', text: `Done with wake ${w}.` }],
    ];
    const content = turn[Math.min(step, turn.length - 1)];
    return { content, stop: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end', usage: { input: 1500 + 200 * step, cacheRead: 1000, cacheWrite: 100, output: 120 } };
  }
}

/** Three factions: two "models" (one with a known price, one without, one of whose calls fails) and the scripted baseline.
 *  `lateDesign`: the wake-up at which red saves and builds a design of its own (never, left out). */
export async function agentMatch(ticks = 400, lateDesign = -1): Promise<Uint8Array> {
  const llm = (name: string, model: string, adapter: ModelAdapter) => ({
    name, model, prep: null, vision: true,
    makeAgent: (system: string) => new LlmAgent(adapter, { system, model, vision: true, budgets: DEFAULT_BUDGETS }),
  });
  const r = await runMatch({
    map: AGENT_MAP, seed: 4, sites: [0, 1, 2], rules: { tickCap: ticks }, recordImages: true,
    factions: [
      llm('red', 'claude-opus-5-5', new ScriptedModel('red', 'blue', [], lateDesign)),
      llm('blue', 'local-model', new ScriptedModel('blue', 'red', [2])),
      { name: 'amber', model: 'scripted', prep: null, makeAgent: () => new ScriptedAgent() },
    ],
  });
  return r.replay;
}

