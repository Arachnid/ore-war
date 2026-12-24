import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { debriefPrompt, setupPrompt, setupUnstyledPrompt, unstyled } from '../src/devbox/debrief';
import { starterSetup } from '../src/harness/repo';
import { EXAMPLE_LIVERY } from '../src/look/examples';
import { orewar, parseArgs } from '../src/devbox/orewar';
import type { Toolbox } from '../src/harness/agent';
import { TurnDoor, type DoorSlot } from '../src/harness/door';
import { Library } from '../src/harness/library';
import { runMatch } from '../src/harness/match';
import { newRuleLines, OutsideAgent, permanent, rulesPreface, type HarnessTurn, type OutsideHarness } from '../src/harness/outside';
import { ScriptedAgent } from '../src/harness/scripted';
import { STOP_NOW, STOP_NOW_BOX } from '../src/harness/wakes';
import { ToolExecutor } from '../src/harness/tools';
import { parseReplay } from '../src/replay/reader';
import { verifyReplay } from '../src/replay/verify';
import type { MapFile } from '../src/sim/types';

const map: MapFile = JSON.parse(readFileSync(join(__dirname, '../maps/faultline.json'), 'utf8'));
const door = new TurnDoor();
let server: http.Server, url = '';
beforeAll(async () => {
  server = http.createServer(door.handler());
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); });

/** Run `orewar` in this process, as a box would at its shell. */
async function sh(slot: DoorSlot, ...argv: string[]): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const code = await orewar(argv, { OREWAR_GAME_URL: url, OREWAR_TOKEN: slot.token }, (t) => lines.push(t));
  return { code, out: lines.join('\n') };
}
/** A harness that runs `body` for each turn. */
const harness = (body: (prompt: string, signal: AbortSignal, n: number) => Promise<HarnessTurn | void>): OutsideHarness => {
  let n = 0;
  return { turn: async (prompt, signal) => (await body(prompt, signal, n++)) ?? {} };
};
/** Tools that answer every call with its name; `end` ends the turn like end_turn. */
function fakeTools(): Toolbox & { names: string[] } {
  const t = { names: [] as string[], ended: false, defs: () => [{ name: 'ping', description: 'Answer. More text.', schema: { type: 'object', properties: { n: { type: 'integer' }, s: { type: 'string' } }, required: [] } }],
    call: async (name: string) => { t.names.push(name); if (name === 'end') t.ended = true; return { text: `did ${name}`, ...(name === 'bad' ? { isError: true } : {}) }; } };
  return t;
}
const obs = { text: 'report' } as never;

describe('agents outside the process', () => {
  it('plays a whole match through orewar commands, which reach the game only during its own turns', async () => {
    const slot = door.slot();
    const agent = new OutsideAgent({
      model: 'outside', slot, budgets: { toolCallsPerWake: 12 }, turnMs: 30_000,
      harness: harness(async (prompt, _signal, n) => {
        expect(prompt).toMatch(/tick/i);
        if (n === 0) {
          const q = await sh(slot, 'queue_build', '--design', 'miner', '--count', '2');
          expect(q.code, q.out).toBe(0);
          const bad = await sh(slot, 'queue_build', '{"design":"nope"}');
          expect(bad.code).toBe(1);
          expect(bad.out).toMatch(/no design named "nope"/);
        }
        if (n === 1) {
          // In a dev box end_turn's answer says the harness stops within a second: push first, call nothing after.
          const end = await sh(slot, 'end_turn');
          expect(end.code).toBe(0);
          expect(end.out).toContain(STOP_NOW_BOX);
          expect(end.out).not.toContain(STOP_NOW);
        }
        return { transcript: [{ role: 'assistant', content: [{ type: 'text', text: `turn ${n}` }] }], usage: { calls: 1, input: 10, cacheRead: 0, cacheWrite: 0, output: 5 } };
      }),
    });
    const r = await runMatch({
      map, seed: 4, sites: [0, 1], rules: { tickCap: 300 },
      factions: [
        { name: 'box', model: 'outside', prep: null, makeAgent: () => agent },
        { name: 'scripted', model: 'scripted', prep: null, makeAgent: () => new ScriptedAgent(async () => {}) },
      ],
    });
    // Something left running after its turns finds the door shut.
    const late = await sh(slot, 'queue_build', '--design', 'miner');
    expect(late.code).toBe(2);
    expect(late.out).toMatch(/^not your turn/);
    expect(late.out).toContain('stop now, with no more commands');
    expect(late.out).not.toContain('keep working');
    const replay = parseReplay(r.replay);
    const wakes = replay.wakes.filter((w) => w.faction === 0);
    expect(wakes[0].commands.filter((c) => c.t === 'build')).toHaveLength(2);
    expect(wakes[0].transcript).toEqual([{ role: 'assistant', content: [{ type: 'text', text: 'turn 0' }] }]);
    expect(wakes[0].usage).toMatchObject({ output: 5 });
    expect(r.usage[0].calls).toBe(wakes.length);
    expect((await verifyReplay(replay)).ok).toBe(true);
  });

  it('sends only the rule lines a setup turn did not already give, not the whole rulebook again', async () => {
    const seen = '# Rules\n\n- Per wake-up you have 40 game commands.\n- Bases have 1000 hp.\n';
    const now = '# Rules\n\n- Per wake-up you have 12 game commands.\n- Bases have 1000 hp.\n- Match only line.\n';
    expect(newRuleLines(seen, now)).toEqual(['- Per wake-up you have 12 game commands.', '- Match only line.']);
    const preface = rulesPreface(now, seen);
    expect(preface).toMatch(/given at your setup turn, except that these lines now replace or add to them/);
    expect(preface).toMatch(/`orewar rules`/);
    expect(preface).not.toContain('Bases have 1000 hp');
    expect(rulesPreface(now, now)).not.toMatch(/except/);
    expect(rulesPreface(now)).toMatch(/^# Rules[\s\S]*These rules are also at `orewar rules`/);
    const slot = door.slot();
    const prompts: string[] = [];
    const agent = new OutsideAgent({ model: 'outside', slot, budgets: { toolCallsPerWake: 4 }, turnMs: 30_000, system: now, rulesSeen: seen, opening: 'Your setup turn is over.',
      harness: harness(async (prompt) => { prompts.push(prompt); await sh(slot, 'end_turn'); }) });
    await runMatch({
      map, seed: 4, sites: [0, 1], rules: { tickCap: 100 },
      factions: [
        { name: 'box', model: 'outside', prep: null, makeAgent: () => agent },
        { name: 'scripted', model: 'scripted', prep: null, makeAgent: () => new ScriptedAgent(async () => {}) },
      ],
    });
    expect(prompts[0]).toMatch(/^The match's rules are the ones you were given at your setup turn/);
    expect(prompts[0]).toContain('- Match only line.');
    expect(prompts[0]).not.toContain('Bases have 1000 hp');
    expect(slot.rulebook).toBe(now);
  });

  it('shows its notes in full only when its conversation may not hold them: first, after a change of its own, after compaction', async () => {
    const slot = door.slot();
    const prompts: string[] = [];
    const agent = new OutsideAgent({ model: 'outside', slot, budgets: { toolCallsPerWake: 4 }, turnMs: 30_000, system: 'RULES',
      harness: harness(async (prompt, _signal, n) => {
        prompts.push(prompt);
        if (n === 0) await sh(slot, 'write_notes', '--text', 'plan A');
        await sh(slot, 'end_turn');
        return n === 2 ? { compacted: true } : {};
      }) });
    await runMatch({
      map, seed: 4, sites: [0, 1], rules: { tickCap: 500 },
      factions: [
        { name: 'box', model: 'outside', prep: null, makeAgent: () => agent },
        { name: 'scripted', model: 'scripted', prep: null, makeAgent: () => new ScriptedAgent(async () => {}) },
      ],
    });
    const notes = prompts.map((p) => p.slice(p.indexOf('Your notes')));
    const tick = (i: number) => /Wake-up at tick (\d+)/.exec(prompts[i])![1];
    expect(prompts.length).toBeGreaterThanOrEqual(5);
    expect(notes[0]).toBe('Your notes:\n(empty)');
    // It wrote them itself at its first wake-up, so they are in its conversation.
    expect(notes[1]).toBe(`Your notes: unchanged since tick ${tick(0)} (shown in full in that wake-up, or written by you in it).`);
    expect(notes[2]).toBe(notes[1]);
    // Its harness compacted the conversation in the third: shown in full again, then not.
    expect(notes[3]).toBe('Your notes:\nplan A');
    expect(notes[4]).toBe(`Your notes: unchanged since tick ${tick(3)} (shown in full in that wake-up, or written by you in it).`);
  });

  it('opens its first wake-up only with the opening, such as word that the setup turn is over', async () => {
    const slot = door.slot();
    const prompts: string[] = [];
    const agent = new OutsideAgent({ model: 'outside', slot, budgets: { toolCallsPerWake: 4 }, turnMs: 30_000, system: 'RULES', opening: 'Your setup turn is over.',
      harness: harness(async (prompt) => { prompts.push(prompt); await sh(slot, 'end_turn'); }) });
    await runMatch({
      map, seed: 4, sites: [0, 1], rules: { tickCap: 200 },
      factions: [
        { name: 'box', model: 'outside', prep: null, makeAgent: () => agent },
        { name: 'scripted', model: 'scripted', prep: null, makeAgent: () => new ScriptedAgent(async () => {}) },
      ],
    });
    expect(prompts.length).toBeGreaterThan(1);
    expect(prompts[0]).toMatch(/^RULES[\s\S]*---\n\nYour setup turn is over\.\n\n/);
    expect(prompts.slice(1).some((t) => t.includes('setup turn'))).toBe(false);
  });

  it('ends the turn when its game commands are spent, telling the harness to stop', async () => {
    const slot = door.slot();
    const tools = fakeTools();
    let aborted = false;
    const agent = new OutsideAgent({ model: 'm', slot, budgets: { toolCallsPerWake: 2 }, turnMs: 30_000, harness: harness(async (_p, signal) => {
      expect((await sh(slot, 'ping', '--n', '1')).out).toBe('did ping');
      const last = await sh(slot, 'ping');
      expect(last.out).toMatch(/last game command/);
      aborted = signal.aborted;
      const over = await sh(slot, 'ping');
      expect(over.code).toBe(2);
      expect(over.out).toMatch(/budget/);
    }) });
    const w = await agent.wake(obs, tools);
    expect(aborted).toBe(true);
    expect(w.calls).toBe(2);
    expect(w.skipped).toBeUndefined();
  });

  it('gives the harness a moment to finish the command that ended the turn before stopping it', async () => {
    const slot = door.slot();
    const tools = fakeTools();
    const seen: boolean[] = [];
    const agent = new OutsideAgent({ model: 'm', slot, budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, endGraceMs: 150, harness: harness(async (_p, signal) => {
      await sh(slot, 'end');
      seen.push(signal.aborted);
      await new Promise<void>((ok) => signal.addEventListener('abort', () => ok(), { once: true }));
      seen.push(signal.aborted);
    }) });
    const t0 = Date.now();
    await agent.wake(obs, tools);
    expect(seen).toEqual([false, true]);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(140);
    // A harness that finishes by itself within the grace is not kept waiting for it.
    const quick = new OutsideAgent({ model: 'm', slot, budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, endGraceMs: 10_000, harness: harness(async () => { await sh(slot, 'end'); }) });
    const t1 = Date.now();
    await quick.wake(obs, fakeTools());
    expect(Date.now() - t1).toBeLessThan(5_000);
  });

  it('passes on a compaction and how long its conversation is, where its harness says', async () => {
    const slot = door.slot();
    const agent = new OutsideAgent({ model: 'm', slot, budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, harness: harness(async (_p, _s, n) => (n === 0 ? { compacted: true, context: 4321 } : {})) });
    expect(await agent.wake(obs, fakeTools())).toMatchObject({ compacted: true, context: 4321 });
    const plain = await agent.wake(obs, fakeTools());
    expect(plain.compacted).toBeUndefined();
    expect(plain.context).toBeUndefined();
  });

  it('ends the turn when the agent ends it, and refuses what comes after', async () => {
    const slot = door.slot();
    const tools = fakeTools();
    const agent = new OutsideAgent({ model: 'm', slot, budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, harness: harness(async (_p, signal) => {
      await sh(slot, 'end');
      expect(signal.aborted).toBe(true);
      expect((await sh(slot, 'ping')).out).toMatch(/you ended it/);
      expect((await sh(slot, 'bad')).code).toBe(2);
    }) });
    await agent.wake(obs, tools);
    expect(tools.names).toEqual(['end']);
  });

  it('stops a turn that runs out of time, without counting it lost once the model has answered', async () => {
    const slot = door.slot();
    const agent = new OutsideAgent({ model: 'm', slot, budgets: { toolCallsPerWake: 9 }, turnMs: 30, harness: harness(async (_p, signal) => {
      await new Promise((ok) => signal.addEventListener('abort', ok));
      return { error: 'aborted', usage: { calls: 1, input: 10, cacheRead: 0, cacheWrite: 0, output: 5 } };
    }) });
    const w = await agent.wake(obs, fakeTools());
    expect(w.skipped).toBeUndefined();
    expect(JSON.stringify(w.transcript)).toMatch(/0 s are up/);
    expect(slot.isOpen).toBe(false);
  });

  it('counts a turn lost when the clock runs out before the model has answered once', async () => {
    const slot = door.slot();
    const agent = new OutsideAgent({ model: 'm', slot, budgets: { toolCallsPerWake: 9 }, turnMs: 30, harness: harness(async (_p, signal) => {
      await new Promise((ok) => signal.addEventListener('abort', ok));
      return { error: 'aborted', usage: { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } };
    }) });
    const w = await agent.wake(obs, fakeTools());
    expect(w.skipped).toBe('no reply from the model within 0 s');
    expect(JSON.stringify(w.transcript)).toMatch(/0 s are up/);
  });

  it('in a match with a time budget, a wake-up may last what is left of it, and no longer', async () => {
    const slot = door.slot();
    const agent = new OutsideAgent({ model: 'm', slot, budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, harness: harness(async (_p, signal) => {
      await new Promise((ok) => signal.addEventListener('abort', ok));
      return { usage: { calls: 1, input: 10, cacheRead: 0, cacheWrite: 0, output: 5 } };
    }) });
    const t0 = Date.now();
    const w = await agent.wake({ text: 'report', msLeft: 40, msBudget: 1_800_000 } as never, fakeTools());
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(w.skipped).toBeUndefined();
    expect(JSON.stringify(w.transcript)).toMatch(/the time budget for this match is spent/);
  });

  it('stops a wake-up whose model has said nothing by silentMs, and counts it lost', async () => {
    const slot = door.slot();
    const agent = new OutsideAgent({ model: 'm', slot, budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, silentMs: 30, harness: harness(async (_p, signal) => {
      await new Promise((ok) => signal.addEventListener('abort', ok));
      return {};
    }) });
    const w = await agent.wake({ text: 'report', msLeft: 1_800_000, msBudget: 1_800_000 } as never, fakeTools());
    expect(w.skipped).toBe('no reply from the model within 0 s');
    expect(JSON.stringify(w.transcript)).toMatch(/no reply from the model within 0 s/);
  });

  it('lets a wake-up run past silentMs once its model has answered', async () => {
    const slot = door.slot();
    let aborted = false;
    const agent = new OutsideAgent({ model: 'm', slot, budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, silentMs: 20, harness: { turn: async (_p, signal, _t, onSpent) => {
      onSpent!(500);
      await new Promise((ok) => setTimeout(ok, 80));
      aborted = signal.aborted;
      return { usage: { calls: 1, input: 500, cacheRead: 0, cacheWrite: 0, output: 0 } };
    } } });
    const w = await agent.wake({ text: 'report', msLeft: 1_800_000, msBudget: 1_800_000 } as never, fakeTools());
    expect(aborted).toBe(false);
    expect(w.skipped).toBeUndefined();
  });

  it('counts a turn lost when the harness fails before doing anything', async () => {
    const slot = door.slot();
    const failing = new OutsideAgent({ model: 'm', slot, budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, harness: harness(async () => ({ error: 'model said no' })) });
    expect((await failing.wake(obs, fakeTools())).skipped).toBe('harness failed: model said no');
    const throwing = new OutsideAgent({ model: 'm', slot, budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, harness: { turn: async () => { throw new Error('crashed'); } } });
    const w = await throwing.wake(obs, fakeTools());
    expect(w.skipped).toBe('harness failed: crashed');
    expect(w.tokens).toEqual({ input: 0, output: 0 });
  });

  it('takes a wake-up lost before the model answered for an outage, unless the request itself was refused', async () => {
    const lost = async (error: string | undefined, calls = 0) => new OutsideAgent({ model: 'm', slot: door.slot(), budgets: { toolCallsPerWake: 9 }, turnMs: error === undefined ? 30 : 30_000,
      harness: harness(async (_p, signal) => {
        if (error === undefined) await new Promise((ok) => signal.addEventListener('abort', ok));
        return { error: error ?? 'aborted', usage: { calls, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } };
      }) }).wake(obs, fakeTools());
    expect((await lost(undefined)).outage).toBe(true); // no reply in time
    expect((await lost('fetch failed')).outage).toBe(true);
    expect((await lost('Service Unavailable (HTTP 503)')).outage).toBe(true);
    expect((await lost('Too Many Requests (HTTP 429)')).outage).toBe(true);
    expect((await lost('OpenCode POST /session/message answered 502: bad gateway')).outage).toBe(true);
    const refused = await lost('Bad Request (HTTP 400)');
    expect([refused.skipped, refused.outage]).toEqual(['harness failed: Bad Request (HTTP 400)', undefined]);
    expect((await lost('7003: User Input Error')).outage).toBeUndefined();
    const answered = await lost('Service Unavailable (HTTP 503)', 2); // the model had answered: broken off, not lost
    expect([answered.skipped, answered.outage, answered.broken]).toEqual([undefined, undefined, 'Service Unavailable (HTTP 503)']);
    expect((await lost('Bad Request (HTTP 400)', 2)).skipped).toBe('harness failed: Bad Request (HTTP 400)');
    // The gateway's 402 when the account's credit has run out (Opus's tick-1500 wake-up in 7dw01qy30rzzq508): a top-up mends it.
    const broke = 'Insufficient unified billing balance for this request. Your available balance is $0.34. Add credits on the AI Gateway Cloudflare dashboard, or use your own provider key (BYOK). (HTTP 402)';
    expect((await lost(broke)).outage).toBe(true);
    expect((await lost(`harness failed: 2052: ${broke.replace(' (HTTP 402)', '')} (HTTP 502)`)).outage).toBe(true);
    expect((await lost('model call failed: endpoint answered 402: Insufficient balance; add money to your gateway or use BYOK')).outage).toBe(true);
    expect(permanent(broke)).toBe(false);
    expect(permanent('Payment Required (HTTP 402)')).toBe(true);
    expect(permanent('Request timeout (HTTP 408)')).toBe(false);
  });

  it('marks a turn that played and was then broken off by its provider, unless the error would come again', async () => {
    const broke = async (error: string, played = true) => {
      const slot = door.slot();
      return new OutsideAgent({ model: 'm', slot, budgets: { toolCallsPerWake: 9 }, turnMs: 30_000,
        harness: harness(async () => {
          if (played) await slot.call('read_map', {});
          return { error, usage: { calls: 3, input: 100, cacheRead: 0, cacheWrite: 0, output: 10 } };
        }) }).wake(obs, fakeTools());
    };
    const w = await broke('2002: Failed to parse model output (HTTP 502)'); // Vertex, match 4nhhhcz3oe4g9rir
    expect([w.skipped, w.outage, w.broken]).toEqual([undefined, undefined, '2002: Failed to parse model output (HTTP 502)']);
    expect((await broke('Bad Request (HTTP 400)')).broken).toBeUndefined();
    // Its model answered but it sent the game nothing yet (Opus's tick-1100 wake-up in 7dw01qy30rzzq508): broken off too.
    const unplayed = await broke('Insufficient unified billing balance for this request. Your available balance is $0.12. (HTTP 402)', false);
    expect([unplayed.skipped, unplayed.outage, unplayed.broken]).toEqual([undefined, undefined, 'Insufficient unified billing balance for this request. Your available balance is $0.12. (HTTP 402)']);
    expect(permanent('OpenCode GET /session/x/message answered 404: no such session')).toBe(true);
  });

  it('debriefs once the match is over, with the game closed, ending at its time limit or a stop', async () => {
    const slot = door.slot();
    const waits = harness(async (_p, signal) => { await new Promise((ok) => signal.addEventListener('abort', ok)); return { error: 'aborted' }; });
    const agent = new OutsideAgent({ model: 'm', slot, budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, harness: waits });
    expect((await agent.extraTurn('over', 20)).late).toBe(true);
    const stop = new AbortController();
    const going = agent.extraTurn('over', 30_000, stop.signal);
    stop.abort();
    expect(await going).toMatchObject({ late: false, error: 'aborted' });
    stop.abort();
    expect((await agent.extraTurn('over', 30_000, stop.signal)).late).toBe(false); // already stopped: over at once
    let game = '';
    const done = new OutsideAgent({ model: 'm', slot, budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, harness: harness(async () => { game = (await sh(slot, 'ping')).out; return { usage: { calls: 1 } as never }; }) });
    expect(await done.extraTurn('over', 30_000)).toMatchObject({ late: false, usage: { calls: 1 } });
    expect(game).toMatch(/not your turn/);
    const throwing = new OutsideAgent({ model: 'm', slot, budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, harness: { turn: async () => { throw new Error('crashed'); } } });
    expect((await throwing.extraTurn('over', 30_000)).error).toBe('crashed');
  });

  it('opens practice tools for the debrief when given them, without ending it when they are spent', async () => {
    const slot = door.slot();
    const outs: string[] = [];
    const agent = new OutsideAgent({ model: 'm', slot, budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, harness: harness(async () => {
      for (let i = 0; i < 3; i++) outs.push((await sh(slot, 'ping')).out);
      return {};
    }) });
    const r = await agent.extraTurn('over', 30_000, undefined, { tools: fakeTools(), limit: 2 });
    expect(r.late).toBe(false);
    expect(outs[0]).toBe('did ping');
    expect(outs[2]).toMatch(/budget/);
    expect(slot.isOpen).toBe(false);
  });

  it('hands its token budget to the harness, which stops there', async () => {
    const seen: (number | undefined)[] = [];
    const agent = new OutsideAgent({ model: 'm', slot: door.slot(), budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, harness: { turn: async (_p, _s, tokens) => { seen.push(tokens); return {}; } } });
    await agent.extraTurn('over', 30_000, undefined, undefined, 200_000);
    await agent.extraTurn('over', 30_000);
    expect(seen).toEqual([200_000, undefined]);
  });
});

describe('the debrief', () => {
  const result = { ticks: 900, ranking: [1, 0], places: [1, 0], skippedWakeUps: 0 };
  it('tells the agent how the match went and what to keep', () => {
    const lost = debriefPrompt({ result, me: 0, names: ['red', 'blue'], branch: 'match/x', minutes: 5 });
    expect(lost).toMatch(/after 900 ticks\. You placed 2nd of 2; blue won\./);
    expect(lost).toContain('`match/x`');
    expect(lost).toContain('NOTES.md');
    expect(debriefPrompt({ result, me: 1, names: ['red', 'blue'], minutes: 5 })).toMatch(/You won\..*\n[\s\S]*branch you have checked out/);
    // The match record, when it is offered; and "lost" said once.
    expect(lost).not.toContain('--match');
    expect(debriefPrompt({ result, me: 0, names: ['red', 'blue'], minutes: 5, record: true })).toContain('`orewar sim unit <id> --match`');
    expect(lost).not.toMatch(/minutes.*Anything not pushed/);
    expect(debriefPrompt({ result: { ...result, places: [0, 0] }, me: 1, names: ['red', 'blue'], minutes: 5 })).toMatch(/It was a draw\./);
    expect(debriefPrompt({ result: { ...result, places: [0, 0, 2], ranking: [0, 1, 2] }, me: 1, names: ['a', 'b', 'c'], minutes: 5 })).toMatch(/You shared first place\./);
    // OpenCode tells its agent to commit only when asked: here nobody answers, so every opening prompt says so.
    expect(lost).toContain('standing permission to edit, commit, push and merge');
    expect(setupPrompt({ rules: 'R', minutes: 10, practice: 40 })).toContain('Never stop to ask');
    expect(debriefPrompt({ result: { ...result, places: [0, 2, 2, 1], ranking: [0, 3, 1, 2], stopped: 'spend-cap' }, me: 1, names: ['a', 'b', 'c', 'd'], minutes: 5 })).toMatch(/3rd of 4 \(shared\); a won\. It was ended early: the spending limit/);
    expect(debriefPrompt({ result: { ...result, stopped: 'stop-requested' }, me: 1, names: ['a', 'b'], minutes: 5 })).toMatch(/ended early\.$/m);
    expect(debriefPrompt({ result: { ...result, places: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], ranking: [] }, me: 10, names: Array(12).fill('x'), minutes: 5 })).toMatch(/11th of 12/);
  });

  it('tells the agent its time and its own token budget, apart from the match\'s', () => {
    const capped = debriefPrompt({ result, me: 0, names: ['red', 'blue'], minutes: 10, tokens: 200_000 });
    expect(capped).toContain('You have about 10 minutes and 200,000 tokens (prompt tokens not read from the cache, plus output, as the match counts them, but apart from the match\'s budget); the turn stops when either runs out.');
    expect(debriefPrompt({ result, me: 0, names: ['red', 'blue'], minutes: 10 })).toMatch(/You have about 10 minutes\.$/);
    expect(setupPrompt({ rules: 'R', minutes: 10, practice: 40, tokens: 200_000 })).toContain('You have about 10 minutes and 200,000 tokens');
  });

  it('asks for each fix to be tried in a practice match in the debrief itself, where practice is open', () => {
    expect(debriefPrompt({ result, me: 0, names: ['red', 'blue'], minutes: 30, practice: 40 })).toContain('Try each fix in a practice match before you merge it or note it as untested: this turn is the time to test it, not a later one.');
    expect(debriefPrompt({ result, me: 0, names: ['red', 'blue'], minutes: 30 })).not.toContain('Try each fix');
  });
});

describe('turns outside the match keep the agent told', () => {
  const opts = (finish?: () => Promise<string | null>) => ({ label: 'debrief', lastCall: (left: string) => `LAST CALL, ${left} left`, ...(finish ? { finish } : {}) });

  it('interrupts once when the tokens run low, and says what is left', async () => {
    const prompts: string[] = [];
    const h: OutsideHarness = { turn: async (prompt, signal, tokens, onSpent) => {
      prompts.push(`${prompt} (${tokens})`);
      if (prompts.length === 1) { onSpent!(90_000); expect(signal.aborted).toBe(true); return { usage: { calls: 3, input: 100_000, cacheRead: 10_000, cacheWrite: 0, output: 0 } }; }
      return { usage: { calls: 1, input: 5_000, cacheRead: 0, cacheWrite: 0, output: 1_000 } };
    } };
    const agent = new OutsideAgent({ model: 'm', slot: door.slot(), budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, harness: h });
    const r = await agent.extraTurn('debrief now', 60_000, undefined, undefined, 100_000, opts());
    expect(prompts).toEqual(['debrief now (100000)', 'LAST CALL, about 10,000 tokens and 1 minute left (10000)']);
    expect(r.usage).toEqual({ calls: 4, input: 105_000, cacheRead: 10_000, cacheWrite: 0, output: 1_000 });
    expect(r.late).toBe(false);
    expect(r.error).toBeUndefined();
    expect(r.transcript).toEqual([{ role: 'user', content: [{ type: 'text', text: 'LAST CALL, about 10,000 tokens and 1 minute left' }] }]);
  });

  it('interrupts once when time runs low', async () => {
    const prompts: string[] = [];
    const h = harness(async (prompt, signal, n) => { prompts.push(prompt); if (n === 0) await new Promise((ok) => signal.addEventListener('abort', ok)); });
    const agent = new OutsideAgent({ model: 'm', slot: door.slot(), budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, harness: h });
    const r = await agent.extraTurn('go', 1500, undefined, undefined, undefined, opts());
    expect(prompts).toEqual(['go', 'LAST CALL, about 1 minute left']);
    expect(r.late).toBe(false);
  });

  it('sends the agent back while finish has more for it, at most twice', async () => {
    const prompts: string[] = [];
    const agent = new OutsideAgent({ model: 'm', slot: door.slot(), budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, harness: harness(async (p) => { prompts.push(p); }) });
    let asked = 0;
    await agent.extraTurn('setup', 60_000, undefined, undefined, 1_000_000, opts(async () => (++asked < 5 ? `more ${asked}` : null)));
    expect(prompts).toEqual(['setup', 'more 1', 'more 2']);
    const done: string[] = [];
    const quick = new OutsideAgent({ model: 'm', slot: door.slot(), budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, harness: harness(async (p) => { done.push(p); }) });
    await quick.extraTurn('setup', 60_000, undefined, undefined, undefined, opts(async () => null));
    expect(done).toEqual(['setup']);
  });

  it('ends every orewar answer with what is left, and warns when it is low', async () => {
    const slot = door.slot();
    const outs: string[] = [];
    const agent = new OutsideAgent({ model: 'm', slot, budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, harness: { turn: async (_p, _s, _t, onSpent) => {
      outs.push((await sh(slot, 'ping')).out);
      onSpent!(75_000);
      outs.push((await sh(slot, 'ping')).out);
      return {};
    } } });
    await agent.extraTurn('debrief', 600_000, undefined, { tools: fakeTools(), limit: 5 }, 300_000, opts());
    expect(outs[0]).toBe('did ping\n\n[debrief: about 300,000 tokens and 10 minutes left]');
    expect(outs[1]).toBe('did ping\n\n[debrief: about 225,000 tokens and 10 minutes left]');
    const low = new OutsideAgent({ model: 'm', slot, budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, harness: { turn: async (_p, _s, _t, onSpent) => { onSpent!(220_000); outs.push((await sh(slot, 'ping')).out); return {}; } } });
    await low.extraTurn('debrief', 600_000, undefined, { tools: fakeTools(), limit: 5 }, 300_000, { ...opts(), lastCall: () => 'x' });
    expect(outs[2]).toMatch(/about 80,000 tokens and 10 minutes left\. Running low: commit and push your work now\]$/);
    expect(slot.footer).toBeNull();
  });
});

describe('a match wake-up whose token budget runs low', () => {
  it('warns once at 25% and once at 10% of the budget, at the end of its next orewar answers', async () => {
    const slot = door.slot();
    const outs: string[] = [];
    const agent = new OutsideAgent({ model: 'm', slot, budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, harness: { turn: async (_p, _s, _t, onSpent) => {
      outs.push((await sh(slot, 'ping')).out);
      onSpent!(100_000); // 200k of 1M left: under 25%
      outs.push((await sh(slot, 'ping')).out);
      outs.push((await sh(slot, 'ping')).out);
      onSpent!(220_000); // 80k left: under 10%
      outs.push((await sh(slot, 'ping')).out);
      outs.push((await sh(slot, 'ping')).out);
      return {};
    } } });
    await agent.wake({ text: 'report', tokensLeft: 300_000, tokenBudget: 1_000_000 } as never, fakeTools());
    expect(outs[0]).toBe('did ping');
    expect(outs[1]).toBe('did ping\n\n[TOKEN BUDGET LOW: about 200,000 of 1,000,000 tokens left for this match (under 25%); this wake-up has spent 100,000 so far. When it runs out your turn stops where it is and you are woken no more. Write your notes and leave your base program set now.]');
    expect(outs[2]).toBe('did ping');
    expect(outs[3]).toMatch(/^did ping\n\n\[TOKEN BUDGET LOW: about 80,000 of 1,000,000 tokens left for this match \(under 10%\)/);
    expect(outs[4]).toBe('did ping');
    expect(slot.footer).toBeNull();
  });

  it('warns the same way when the match time budget runs low', async () => {
    const slot = door.slot();
    const outs: string[] = [];
    const agent = new OutsideAgent({ model: 'm', slot, budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, harness: { turn: async () => {
      outs.push((await sh(slot, 'ping')).out);
      await new Promise((ok) => setTimeout(ok, 120)); // 300 ms left of 1 s at the start: under 25% after 50 ms
      outs.push((await sh(slot, 'ping')).out);
      outs.push((await sh(slot, 'ping')).out);
      return {};
    } } });
    await agent.wake({ text: 'report', msLeft: 300, msBudget: 1_000, tokensLeft: 900_000, tokenBudget: 1_000_000 } as never, fakeTools());
    expect(outs[0]).toBe('did ping');
    expect(outs[1]).toMatch(/^did ping\n\n\[TIME BUDGET LOW: about \d+ s of 1 s left for this match \(under 25%\); this wake-up has taken \d+ s so far\./);
    expect(outs[1]).not.toContain('TOKEN BUDGET');
    expect(outs[2]).toBe('did ping');
  });

  it('does not repeat what the report already said, and says nothing without a budget', async () => {
    const slot = door.slot();
    const outs: string[] = [];
    const run = (o: object) => new OutsideAgent({ model: 'm', slot, budgets: { toolCallsPerWake: 9 }, turnMs: 30_000, harness: { turn: async (_p, _s, _t, onSpent) => {
      onSpent?.(10_000);
      outs.push((await sh(slot, 'ping')).out);
      return {};
    } } }).wake({ text: 'report', ...o } as never, fakeTools());
    await run({ tokensLeft: 200_000, tokenBudget: 1_000_000 }); // under 25% from the start: only 10% is news, not yet reached
    await run({ tokensLeft: 105_000, tokenBudget: 1_000_000 }); // crosses 10%
    await run({});
    expect(outs[0]).toBe('did ping');
    expect(outs[1]).toMatch(/under 10%/);
    expect(outs[2]).toBe('did ping');
  });
});

describe('what a setup turn must leave', () => {
  it('names what still looks like the starter, and nothing once it is all its own', () => {
    const start = starterSetup(7);
    expect(unstyled(start, start)).toEqual([
      'your livery ("livery" in orewar.json: your faction\'s two colours)',
      'your base\'s look ("baseLook" in orewar.json)',
      `the look of the bot designs ${[...new Set(start.blueprints)].filter((n) => start.designs.find((d) => d.name === n)?.kind === 'bot').join(', ')} (each design's "look" in orewar.json)`,
    ]);
    const look = { ...start.designs.find((d) => d.look)!.look!, rows: ['x'] } as never;
    const mine = { ...start, livery: { primary: '#123456', accent: '#abcdef' }, baseLook: look, designs: start.designs.map((d, i) => (d.kind === 'bot' ? { ...d, look: { ...(look as object), n: i } as never } : d)) };
    expect(unstyled(start, mine)).toEqual([]);
    expect(setupUnstyledPrompt(['a', 'b'])).toContain('\n- a\n- b\n');
  });

  it('gives each new repository a livery of its own', () => {
    expect(starterSetup(1).livery).not.toEqual(starterSetup(2).livery);
    expect(starterSetup().livery).toEqual(EXAMPLE_LIVERY);
  });
});

describe('the orewar command line', () => {
  it('lists the game commands of the latest turn, and explains one', async () => {
    const slot = door.slot();
    expect((await sh(slot)).out).toMatch(/once you have been woken/);
    slot.open(fakeTools(), 5);
    slot.close();
    const list = await sh(slot, 'help');
    expect(list.out).toMatch(/ping\s+Answer\./);
    const one = await sh(slot, 'help', 'ping');
    expect(one.out).toContain('--n <integer>');
    expect((await sh(slot, 'help', 'nope')).code).toBe(2);
  });

  it('reads --arg values as JSON unless the argument is text', () => {
    const schema = { properties: { n: { type: 'integer' }, s: { type: 'string' }, o: { type: 'object' } } };
    expect(parseArgs(['--n', '3', '--s', '3', '--o', '{"a":1}', '--x=true', '--w', 'plain'], schema)).toEqual({ n: 3, s: '3', o: { a: 1 }, x: true, w: 'plain' });
    expect(parseArgs(['{"n": 1}'], schema)).toEqual({ n: 1 });
    expect(parseArgs([], schema)).toEqual({});
    expect(parseArgs(['--s', 'a b'], { properties: { s: { type: ['string'] } } })).toEqual({ s: 'a b' });
    expect(() => parseArgs(['{bad'], schema)).toThrow(/not valid JSON/);
    expect(() => parseArgs(['n', '3'], schema)).toThrow(/expected --argument/);
    expect(() => parseArgs(['--n'], schema)).toThrow(/needs a value/);
  });

  it('reads arguments as models write them: dashes for underscores, lists of names, a bare word for the one required', () => {
    const schema = { properties: { design: { type: 'string' }, blueprints: { type: 'array', items: { type: 'string' } }, next_wake: { type: 'integer' } }, required: ['design'] };
    expect(parseArgs(['--next-wake', '40'], schema)).toEqual({ next_wake: 40 });
    expect(parseArgs(['--design', 'base', '--blueprints', 'miner,raider, scout'], schema)).toEqual({ design: 'base', blueprints: ['miner', 'raider', 'scout'] });
    expect(parseArgs(['--blueprints', '[miner,raider]'], schema)).toEqual({ blueprints: ['miner', 'raider'] });
    expect(parseArgs(['--blueprints', '["miner"]'], schema)).toEqual({ blueprints: ['miner'] });
    expect(parseArgs(['--blueprints', 'miner'], schema)).toEqual({ blueprints: ['miner'] });
    expect(parseArgs(['base', '--blueprints', 'miner'], schema)).toEqual({ design: 'base', blueprints: ['miner'] });
    // The commit orewar fills in is not one a bare word could be.
    expect(parseArgs(['scout'], { properties: { name: { type: 'string' }, commit: { type: 'string' } }, required: ['name', 'commit'] })).toEqual({ name: 'scout' });
    expect(() => parseArgs(['base', 'more'], schema)).toThrow(/expected --argument, got "more"/);
  });

  it('answers `orewar <command> --help` with its help, running nothing', async () => {
    const slot = door.slot();
    const tools = fakeTools();
    slot.open(tools, 5);
    const h = await sh(slot, 'ping', '--help');
    expect(h.code).toBe(0);
    expect(h.out).toMatch(/^orewar ping\n/);
    expect(tools.names).toEqual([]);
    expect(slot.calls).toBe(0);
    slot.close();
  });

  it('does not count a call whose arguments do not fit, and says what the command takes', async () => {
    const slot = door.slot();
    const tools = fakeTools();
    slot.open(tools, 1);
    const bad = await sh(slot, 'ping', '--m', '3');
    expect(bad.code).toBe(1);
    expect(bad.out).toBe('not run (not counted): unknown argument "m". ping takes --n, --s');
    expect(slot.calls).toBe(0);
    expect(tools.names).toEqual([]);
    expect((await sh(slot, 'ping', '--n', '3')).out).toMatch(/^did ping/); // the one command is still there
    expect(slot.calls).toBe(1);
    slot.close();
  });

  it('prints the example designs\' source, which the rules list without it, with no game to ask', async () => {
    const lines: string[] = [];
    const run = (...a: string[]) => orewar(['examples', ...a], { OREWAR_GAME_URL: 'http://127.0.0.1:1' }, (t) => lines.push(t));
    expect(await run()).toBe(0);
    expect(lines.at(-1)).toMatch(/^usage: orewar examples <name>/);
    expect(lines.at(-1)).toMatch(/\n  foreman +base +Base program/);
    expect(await run('foreman')).toBe(0);
    expect(lines.at(-1)).toMatch(/^\/\/ foreman \(base\) blueprint slots \["miner"/);
    expect(lines.at(-1)).toContain('export function tick');
    expect(await run('miner')).toBe(0);
    expect(lines.at(-1)).toMatch(/^\/\/ miner \(bot\) parts \{"drive":1/);
    expect(await run('nope')).toBe(2);
    expect(lines.at(-1)).toMatch(/^no example "nope"/);
  });

  it('says what went wrong without running anything', async () => {
    const slot = door.slot();
    expect((await sh(slot, 'ping', 'oops')).code).toBe(2);
    const lines: string[] = [];
    expect(await orewar(['help'], { OREWAR_GAME_URL: url, OREWAR_TOKEN: 'wrong' }, (t) => lines.push(t))).toBe(2);
    expect(lines.join()).toMatch(/unknown faction token/);
    expect(await orewar(['help'], { OREWAR_GAME_URL: 'http://127.0.0.1:1' }, (t) => lines.push(t))).toBe(2);
    expect(lines.at(-1)).toMatch(/cannot reach the game/);
  });

  it('reads a --source that is the path of a .ts file from the file, and says so in help', async () => {
    const slot = door.slot();
    const got: unknown[] = [];
    slot.open({ ended: false, defs: () => [{ name: 'save_design', description: 'Save a design.', schema: { type: 'object', properties: { name: { type: 'string' }, source: { type: 'string' } }, required: ['name', 'source'] } }],
      call: async (_n: string, input: unknown) => { got.push(input); return { text: 'saved' }; } }, 9);
    const dir = mkdtempSync(join(tmpdir(), 'orewar-src-'));
    writeFileSync(join(dir, 'test.ts'), 'export function run(): void {}\n');
    const run = (...a: string[]) => orewar(['save_design', ...a], { OREWAR_GAME_URL: url, OREWAR_TOKEN: slot.token }, () => {}, dir);
    expect(await run('--name', 't', '--source', 'test.ts')).toBe(0);
    expect(await run('--name', 't', '--source', 'missing.ts')).toBe(0); // no such file: sent as written
    expect(await run('--name', 't', '--source', 'export function run(): void {}')).toBe(0);
    expect(got).toEqual([
      { name: 't', source: 'export function run(): void {}\n' },
      { name: 't', source: 'missing.ts' },
      { name: 't', source: 'export function run(): void {}' },
    ]);
    slot.close();
    expect((await sh(slot, 'help', 'save_design')).out).toContain('--source <string> (required)\n      or the path of a .ts file, which orewar reads');
  });

  it('prints where a picture went before the answer, so that the answer\'s result is its last line', async () => {
    const slot = door.slot();
    slot.open({ ended: false, defs: () => [], call: async () => ({ text: 'Look saved.\nsaved "w".', png: new Uint8Array([1, 2]) }) }, 9);
    const lines: string[] = [];
    await orewar(['save_design', '--name', 'w'], { OREWAR_GAME_URL: url, OREWAR_TOKEN: slot.token, OREWAR_PICTURES: mkdtempSync(join(tmpdir(), 'orewar-pic-')) }, (t) => lines.push(t));
    expect(lines[0]).toMatch(/^Picture: .*\.png \(open it to see the look\)$/);
    expect(lines.join('\n').split('\n').at(-1)).toBe('saved "w".');
    slot.close();
  });

  it('answers a command there is not with the commands of the dev box, and says a bot flashes, not a command', async () => {
    const slot = door.slot();
    slot.repo = () => { throw new Error('not read'); };
    slot.open(new ToolExecutor(new Library()), 9);
    const r = await sh(slot, 'flash', '--unit', '3');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/^unknown tool "flash"\. Flashing is done by a bot's program \(flash\(\)\), not by a command\. Tools: save_design, /);
    expect(r.out).not.toMatch(/edit_design|set_parts|set_look/);
    slot.close();
  });

  it('the door refuses what is not a call', async () => {
    const slot = door.slot();
    const req = (method: string, path: string, body?: string) => fetch(url + path, { method, headers: { authorization: `Bearer ${slot.token}` }, body });
    expect((await req('GET', '/nope')).status).toBe(404);
    expect((await req('POST', '/call', '{bad')).status).toBe(400);
    slot.open(fakeTools(), 5);
    expect((await req('POST', '/call', '{}')).status).toBe(400);
    expect((await req('POST', '/call', 'x'.repeat((1 << 20) + 1))).status).toBe(413);
    const ok = await req('POST', '/call', JSON.stringify({ name: 'ping' }));
    expect(await ok.json()).toEqual({ text: 'did ping' });
    slot.close();
  });
});
