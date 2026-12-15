// An agent can resign a lost match (Nick, 2026-12-14, on cutting the dead air of a settled siege).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Agent } from '../src/harness/agent';
import { runMatch } from '../src/harness/match';
import { systemPrompt } from '../src/harness/prompt';
import type { ToolExecutor } from '../src/harness/tools';
import { parseReplay } from '../src/replay/reader';
import { verifyReplay } from '../src/replay/verify';
import { commandText } from '../viewer/src/feed';

const faultline = () => JSON.parse(readFileSync(join(__dirname, '../maps/faultline.json'), 'utf8'));
const side = (name: string, make: () => Agent) => ({ name, model: 'test', prep: null, examples: true, makeAgent: make });
function agent(act: (tick: number, tools: ToolExecutor) => Promise<void> | void): Agent {
  return { model: 'test', wake: async (obs, tools) => { await act(obs.tick, tools as ToolExecutor); return { transcript: [], calls: 0, tokens: { input: 0, output: 0 } }; } };
}

describe('concede', () => {
  it('ends the match as the loser\'s defeat at the end of the next tick, and the replay checks out', async () => {
    const said: string[] = [];
    const r = await runMatch({ map: faultline(), seed: 3, sites: [0, 1], rules: { tickCap: 1000 },
      factions: [
        side('quitter', () => agent(async (tick, t) => {
          if (tick < 200) return;
          said.push((await t.call('concede', {})).text);
          said.push((await t.call('concede', { confirm: 'concede' })).text);
          said.push(String(t.ended));
        })),
        side('stayer', () => agent(() => {})),
      ] });
    expect(said).toEqual(['not conceded: to resign, pass --confirm concede (in JSON, "confirm": "concede")', 'you have conceded: your base falls at the end of the next tick. Your turn is over.', 'true']);
    expect(r.ticks).toBe(201);
    expect(r.places).toEqual([1, 0]);
    const replay = parseReplay(r.replay);
    expect(replay.cmds.flatMap((c) => c.commands)).toContainEqual({ t: 'concede', faction: 0 });
    expect(replay.ticks.flatMap((t) => t.ev).filter((e) => e.type === 'conceded' || e.type === 'eliminated').map((e) => e.type)).toEqual(['conceded', 'eliminated']);
    expect((await verifyReplay(replay)).ok).toBe(true);
  });

  it('is not offered in a one-shot match, and the rules say what it does', async () => {
    let answer = '';
    await runMatch({ map: faultline(), seed: 3, sites: [0, 1], rules: { tickCap: 100 }, oneShot: true,
      factions: [side('a', () => agent(async (_t, t) => { answer = (await t.call('concede', { confirm: 'concede' })).text; })), side('b', () => agent(() => {}))] });
    expect(answer).toMatch(/not available in a one-shot match/);
    const budgets = { toolCallsPerWake: 10, outputTokensPerWake: 1000, maxTokensPerCall: 1000, contextTokens: 10_000 };
    expect(systemPrompt({ mode: 'match', budgets })).toContain('concede resigns the match');
    expect(systemPrompt({ mode: 'match', budgets, oneShot: true })).not.toContain('concede');
  });

  it('reads plainly in the live feed', () => {
    expect(commandText({ t: 'concede', faction: 1 }, () => '')).toBe('concede the match');
  });
});
