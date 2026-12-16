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
import { Analyst } from '../src/commentary/analyst';
import { MatchRecord } from '../src/harness/record';
import { bubblesAt } from '../viewer/src/bubbles';
import { commandText, type Dm } from '../viewer/src/feed';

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

  it('sends its parting words to the other side, and the record, the debrief and the commentary all have them', async () => {
    let said = '';
    const r = await runMatch({ map: faultline(), seed: 3, sites: [0, 1], rules: { tickCap: 1000 },
      factions: [
        side('quitter', () => agent(async (tick, t) => { if (tick >= 200) said = (await t.call('concede', { confirm: 'concede', message: '  Well played. Your raiders were too much. ' + 'x'.repeat(400) })).text; })),
        side('stayer', () => agent(() => {})),
      ] });
    expect(said).toMatch(/Your message goes to the other sides/);
    const replay = parseReplay(r.replay);
    const sent = replay.wakes.flatMap((w) => w.dms ?? []);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 1, parting: true });
    expect(sent[0].text.startsWith('Well played. Your raiders were too much.')).toBe(true);
    expect(sent[0].text.length).toBe(280);
    expect(new MatchRecord(replay, 1).summary()).toMatch(/quitter conceded at tick 200, saying: "Well played\. Your raiders were too much\./);
    expect(new MatchRecord(replay, 0).summary()).toMatch(/You conceded at tick 200, saying: "Well played/);
    expect(new Analyst(replay).events({ type: 'conceded' })).toMatch(/quitter conceded the match.*parting message to the other sides: "Well played/);
  });

  it('refuses a message that is not text, and sends nothing without one', async () => {
    const said: string[] = [];
    const r = await runMatch({ map: faultline(), seed: 3, sites: [0, 1], rules: { tickCap: 1000 },
      factions: [
        side('quitter', () => agent(async (tick, t) => {
          if (tick < 200) return;
          said.push((await t.call('concede', { confirm: 'concede', message: 5 })).text);
          said.push((await t.call('concede', { confirm: 'concede', message: '   ' })).text);
        })),
        side('stayer', () => agent(() => {})),
      ] });
    expect(said[0]).toMatch(/message must be text/);
    expect(said[1]).toBe('you have conceded: your base falls at the end of the next tick. Your turn is over.');
    expect(parseReplay(r.replay).wakes.flatMap((w) => w.dms ?? [])).toEqual([]);
    expect(new MatchRecord(parseReplay(r.replay), 1).summary()).toMatch(/quitter conceded at tick 200\./);
  });

  it('keeps the parting bubble up, at full strength, to the end of the match', () => {
    const dms: Dm[] = [{ tick: 10, from: 0, to: 1, text: 'truce?' }, { tick: 500, from: 0, to: 1, text: 'gg', parting: true }, { tick: 500, from: 0, to: 2, text: 'gg', parting: true }];
    const up = bubblesAt(dms, 501);
    expect(up).toHaveLength(1);
    expect(up[0]).toMatchObject({ opacity: 1, slot: 0 });
    expect(up[0].dm.parting).toBe(true);
    expect(bubblesAt(dms, 520)).toEqual([]);
  });

  it('is not offered in a one-shot match, and the rules say what it does', async () => {
    let answer = '';
    await runMatch({ map: faultline(), seed: 3, sites: [0, 1], rules: { tickCap: 100 }, oneShot: true,
      factions: [side('a', () => agent(async (_t, t) => { answer = (await t.call('concede', { confirm: 'concede' })).text; })), side('b', () => agent(() => {}))] });
    expect(answer).toMatch(/not available in a one-shot match/);
    const budgets = { toolCallsPerWake: 10, outputTokensPerWake: 1000, maxTokensPerCall: 1000, contextTokens: 10_000 };
    expect(systemPrompt({ mode: 'match', budgets })).toContain('concede resigns the match');
    expect(systemPrompt({ mode: 'match', budgets })).toContain('parting words');
    expect(systemPrompt({ mode: 'match', budgets, oneShot: true })).not.toContain('concede');
  });

  it('reads plainly in the live feed', () => {
    expect(commandText({ t: 'concede', faction: 1 }, () => '')).toBe('concede the match');
  });
});
