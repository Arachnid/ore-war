// A token budget for the whole match, which the agent manages (Nick, 2026-12-14).
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HARNESS } from '../src/config';
import type { Agent } from '../src/harness/agent';
import { runMatch } from '../src/harness/match';
import { systemPrompt } from '../src/harness/prompt';
import { OpenCodeHarness } from '../src/devbox/opencode';
import { budgetTokens } from '../src/harness/spend';
import { budgetText } from '../src/harness/observe';

const faultline = () => JSON.parse(readFileSync(join(__dirname, '../maps/faultline.json'), 'utf8'));
const side = (name: string, make: () => Agent) => ({ name, model: 'test', prep: null, examples: true, makeAgent: make });

/** An agent that spends `input` and `output` tokens at every wake-up (`cacheRead` of the input read from the cache)
 *  and records what it was shown. */
function spender(input: number, output: number, seen: { tick: number; text: string; left?: number }[], cacheRead = 0): Agent {
  return {
    model: 'test',
    wake: async (obs) => {
      seen.push({ tick: obs.tick, text: obs.text, left: obs.tokensLeft });
      return { transcript: [], calls: 1, tokens: { input, output }, usage: { calls: 1, input, cacheRead, cacheWrite: 0, output } };
    },
  };
}

describe('the match token budget', () => {
  it('counts prompt tokens not read from the cache, plus output', () => {
    expect(budgetTokens({ input: 10_000, cacheRead: 9_000, output: 50 })).toBe(1_050);
    // a total counted the other way (cache reads left out of input) never counts below nothing
    expect(budgetTokens({ input: 100, cacheRead: 500, output: 7 })).toBe(7);
  });

  it('an agent is woken until its budget is spent, told what is left each time, and then its side plays on', async () => {
    const seen: { tick: number; text: string; left?: number }[] = [];
    const r = await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 600 }, matchTokens: 1000,
      factions: [side('a', () => spender(300, 100, seen)), side('b', () => spender(0, 0, []))] });
    expect(seen.map((s) => [s.tick, s.left])).toEqual([[0, 1000], [100, 600], [200, 200]]);
    expect(seen[1].text).toContain('Token budget: 600 of 1k left for this match');
    expect(r.wakes).toEqual([3, 6]);
    expect(r.ticks).toBe(600);
    expect(r.usage[0]).toMatchObject({ input: 900, output: 300 });
  });

  it('says what the last wake-up cost, how many more like it are left, and when the budget is running low', async () => {
    const seen: { tick: number; text: string; left?: number }[] = [];
    await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 600 }, matchTokens: 1000,
      factions: [side('a', () => spender(300, 100, seen)), side('b', () => spender(0, 0, []))] });
    expect(seen[0].text).not.toContain('Your last wake-up');
    expect(seen[1].text).toContain('Your last wake-up (tick 0) cost 400 over 1 model call; what is left pays for about 1 more like it.');
    expect(seen[1].text).not.toContain('RUNNING LOW');
    expect(seen[2].text).toContain('Your last wake-up (tick 100) cost 400 over 1 model call; what is left pays for less than one more like it.');
    expect(seen[2].text).toContain('RUNNING LOW on tokens: under 25% left.');
  });

  it('carries a compaction and the conversation\'s length from a wake-up into the next report', async () => {
    const seen: { tick: number; text: string; left?: number }[] = [];
    const base = spender(300, 100, seen);
    const compacting: Agent = { model: 'test', wake: async (obs, tools) => ({ ...(await base.wake(obs, tools)), ...(obs.tick === 0 ? { compacted: true, context: 4321 } : { context: 9000 }) }) };
    await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 300 }, matchTokens: 100_000,
      factions: [side('a', () => compacting), side('b', () => spender(0, 0, []))] });
    expect(seen[1].text).toContain('Most of that was your harness compacting your conversation');
    expect(seen[1].text).toContain('Your conversation is now about 4k tokens long');
    expect(seen[2].text).not.toContain('Most of that was');
    expect(seen[2].text).toContain('Your conversation is now about 9k tokens long');
  });

  it('words the budget line for each stage of the match', () => {
    expect(budgetText({ used: 0, total: 1_000_000 })).toBe('Token budget: 1M of 1M left for this match (prompt tokens not read from the cache, and output tokens). When it is spent your turn stops where it is, even mid-command, you are woken no more, and your side plays on by its programs.');
    expect(budgetText({ used: 512_000, total: 1_000_000, last: { tick: 2284, tokens: 196_000, calls: 18 } })).toContain('cost 196k over 18 model calls; what is left pays for about 2 more like it. Each model call re-reads your context');
    expect(budgetText({ used: 800_000, total: 1_000_000 })).toContain('RUNNING LOW on tokens: under 25% left.');
    expect(budgetText({ used: 950_000, total: 1_000_000 })).toContain('RUNNING LOW on tokens: under 10% left.');
    // A wake-up whose harness compacted the conversation says that most of it was the compaction, not the calls.
    const compacted = budgetText({ used: 512_000, total: 1_000_000, last: { tick: 2284, tokens: 180_000, calls: 4, compacted: true, context: 12_000 } });
    expect(compacted).toContain('cost 180k over 4 model calls; what is left pays for about 2 more like it. Most of that was your harness compacting your conversation into a summary');
    expect(compacted).not.toContain('fewer calls');
    expect(compacted).toContain('Your conversation is now about 12k tokens long; when it grows too long for your model, your harness compacts it, at a cost of about its whole length.');
    expect(budgetText({ used: 0, total: 1_000_000, last: { tick: 5, tokens: 9000, calls: 2 } })).not.toContain('Your conversation');
    // A wake-up that cost nothing (it failed) gives no rate.
    expect(budgetText({ used: 10, total: 1000, last: { tick: 5, tokens: 0, calls: 0 } })).not.toContain('Your last wake-up');
  });

  it('counts each prompt token once: cache reads are free against the budget', async () => {
    const seen: { tick: number; text: string; left?: number }[] = [];
    // 10,300 prompt tokens a wake-up, 10,000 of them read from the cache: 300 + 100 counted.
    const r = await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 600 }, matchTokens: 1000, matchUsd: 0,
      factions: [side('a', () => spender(10_300, 100, seen, 10_000)), side('b', () => spender(0, 0, []))] });
    expect(seen.map((s) => s.left)).toEqual([1000, 600, 200]);
    expect(r.usage[0]).toMatchObject({ input: 30_900, cacheRead: 30_000, output: 300 });
  });

  it('a hidden dollar ceiling stops a side whose spend reaches it, and is never shown', async () => {
    const seen: { tick: number; text: string; left?: number }[] = [];
    // $1 per million in and out: 400k tokens a wake-up is $0.40, so a $1 ceiling allows three wake-ups.
    const price = { input: 1, output: 1 };
    const r = await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 600 }, matchTokens: 0, matchUsd: 1,
      factions: [{ ...side('a', () => spender(300_000, 100_000, seen)), price }, side('b', () => spender(0, 0, []))] });
    expect(seen.map((s) => s.tick)).toEqual([0, 100, 200]);
    expect(seen[0].text).not.toMatch(/\$|dollar/);
    expect(r.wakes).toEqual([3, 6]);
  });

  it('the dollar ceiling uses the built-in price by model name, and a model with none has no ceiling', async () => {
    const priced: { tick: number; text: string; left?: number }[] = [], unpriced: { tick: number; text: string; left?: number }[] = [];
    const named = (name: string, model: string, a: Agent) => ({ ...side(name, () => a), model });
    // Sonnet 5.5 at $2 in: 1M uncached prompt tokens a wake-up is $2, so a $3 ceiling allows two.
    await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 500 }, matchTokens: 0, matchUsd: 3,
      factions: [named('a', 'claude-sonnet-5-5', spender(1_000_000, 0, priced)), named('b', 'no-such-model', spender(1_000_000, 0, unpriced))] });
    expect(priced.map((s) => s.tick)).toEqual([0, 100]);
    expect(unpriced.map((s) => s.tick)).toEqual([0, 100, 200, 300, 400]);
  });

  it('no budget, no budget line; and a one-shot match has none', async () => {
    const seen: { tick: number; text: string; left?: number }[] = [];
    await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 200 }, matchTokens: 0,
      factions: [side('a', () => spender(5000, 5000, seen)), side('b', () => spender(0, 0, []))] });
    expect(seen.map((s) => s.tick)).toEqual([0, 100]);
    expect(seen[0].left).toBeUndefined();
    expect(seen[0].text).not.toContain('Token budget');
    const once: { tick: number; text: string; left?: number }[] = [];
    await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 200 }, oneShot: true,
      factions: [side('a', () => spender(1, 1, once)), side('b', () => spender(0, 0, []))] });
    expect(once[0].left).toBeUndefined();
  });

  it('by default it is HARNESS.matchTokens, and the rules explain it', async () => {
    const seen: { tick: number; text: string; left?: number }[] = [];
    await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 100 }, factions: [side('a', () => spender(1, 1, seen)), side('b', () => spender(0, 0, []))] });
    expect(seen[0].left).toBe(HARNESS.matchTokens);
    expect(HARNESS.matchTokens).toBe(1_000_000);
    expect(seen[0].text).toContain('Token budget: 1M of 1M left for this match (prompt tokens not read from the cache, and output tokens)');
    const budgets = { toolCallsPerWake: 10, outputTokensPerWake: 1000, maxTokensPerCall: 1000, contextTokens: 10_000 };
    expect(systemPrompt({ mode: 'match', budgets })).toContain('You have a token budget for the whole match, 1 million');
    expect(systemPrompt({ mode: 'match', budgets })).toContain('It counts the prompt tokens of your model calls that are not read from the cache');
    expect(systemPrompt({ mode: 'match', budgets, oneShot: true })).not.toContain('token budget');
    expect(systemPrompt({ mode: 'match', budgets, oneShot: true })).not.toContain('time budget');
  });
});

describe('a dev box turn stops when the budget runs out', () => {
  let server: http.Server | undefined;
  afterEach(() => { server?.close(); server = undefined; });

  it('reads the meter while the turn runs, aborts at the limit, and says so; with no limit it runs on', async () => {
    let tokens = 0, aborted: () => void = () => {};
    const messages: unknown[] = [];
    server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', async () => {
        const send = (v: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
        const path = req.url!.split('?')[0];
        if (path === '/session') return send({ id: 's' });
        if (path === '/session/s/message' && req.method === 'GET') return send(messages);
        if (path === '/session/s/abort') { aborted(); return send(true); }
        const text = JSON.parse(raw).parts[0].text as string;
        if (text === 'short') { tokens += 100; const m = { info: { id: `a${messages.length}`, role: 'assistant' }, parts: [{ type: 'text', text: 'ok' }] }; messages.push(m); return send(m); }
        // A model that goes on spending until it is stopped.
        const t = setInterval(() => (tokens += 500), 5);
        await new Promise<void>((ok) => (aborted = ok));
        clearInterval(t);
        const m = { info: { id: `a${messages.length}`, role: 'assistant', error: { name: 'MessageAbortedError' } }, parts: [{ type: 'text', text: 'still going' }] };
        messages.push(m);
        send(m);
      });
    });
    const url = await new Promise<string>((ok) => server!.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(server!.address() as AddressInfo).port}`)));
    const real = fetch;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => String(input) === 'http://meter/'
      ? Response.json({ calls: 1, input: tokens, output: 0, cacheRead: 0, cacheWrite: 0 }) : real(input, init)) as typeof fetch;
    const h = new OpenCodeHarness({ url, directory: '/w', model: 'm', meter: 'http://meter/', fetch: fetcher, pollMs: 10 });
    const short = await h.turn('short', new AbortController().signal, 50_000);
    expect(JSON.stringify(short.transcript)).not.toContain('budget');
    const long = await h.turn('long', new AbortController().signal, 5000);
    expect(long.error).toBeUndefined();
    expect(long.usage!.input).toBeGreaterThanOrEqual(5000);
    expect((long.transcript as unknown[]).at(-1)).toEqual({ role: 'system', content: [{ type: 'text', text: 'turn stopped: the token budget is spent' }] });
  });
});

describe('the match time budget', () => {
  /** An agent whose every wake-up takes `ms` of the match's clock. */
  function slow(ms: number, clock: { now: number }, seen: { tick: number; text: string; left?: number }[]): Agent {
    return { model: 'test', wake: async (obs) => { seen.push({ tick: obs.tick, text: obs.text, left: obs.msLeft }); clock.now += ms; return { transcript: [], calls: 1, tokens: { input: 0, output: 0 } }; } };
  }

  it('an agent is woken until its time is spent, told what is left and what its last wake-up took, and then its side plays on', async () => {
    const clock = { now: 1_000_000 }, seen: { tick: number; text: string; left?: number }[] = [];
    const r = await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 600 }, matchTokens: 0, matchMs: 300_000, clock: () => clock.now,
      factions: [side('a', () => slow(120_000, clock, seen)), side('b', () => spender(0, 0, []))] });
    expect(seen.map((s) => [s.tick, s.left])).toEqual([[0, 300_000], [100, 180_000], [200, 60_000]]);
    expect(seen[0].text).toContain('Time budget: 5 min of 5 min left for this match');
    expect(seen[0].text).not.toContain('Token budget');
    expect(seen[1].text).toContain('Your last wake-up (tick 0) took 2 min; what is left pays for about 1 more like it.');
    expect(seen[2].text).toContain('RUNNING LOW on time: under 25% left.');
    expect(r.wakes[0]).toBe(3);
    expect(r.ticks).toBe(600);
  });

  it('says both budgets in one line, and that either stops the turn', () => {
    const t = budgetText({ used: 0, total: 1_000_000 }, { used: 90_000, total: 1_800_000, last: { tick: 40, ms: 90_000 } });
    expect(t).toContain('Token budget: 1M of 1M left');
    expect(t).toContain('Time budget: 28 min 30 s of 30 min left for this match');
    expect(t).toContain('Your last wake-up (tick 40) took 1 min 30 s; what is left pays for about 19 more like it.');
    expect(t).toMatch(/When either is spent your turn stops where it is/);
    expect(t.match(/When .* is spent/g)).toHaveLength(1);
  });

  it('is HARNESS.matchMs by default, and stated in the rules', () => {
    expect(HARNESS.matchMs).toBe(60 * 60_000);
    const rules = systemPrompt({ mode: 'match', budgets: HARNESS, repo: true });
    expect(rules).toContain('a time budget for the whole match, 60 minutes of real time');
    expect(rules).toContain('The game does not move while you are awake');
  });
});
