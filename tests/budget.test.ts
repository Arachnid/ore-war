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

const faultline = () => JSON.parse(readFileSync(join(__dirname, '../maps/faultline.json'), 'utf8'));
const side = (name: string, make: () => Agent) => ({ name, model: 'test', prep: null, examples: true, makeAgent: make });

/** An agent that spends `input` and `output` tokens at every wake-up and records what it was shown. */
function spender(input: number, output: number, seen: { tick: number; text: string; left?: number }[]): Agent {
  return {
    model: 'test',
    wake: async (obs) => {
      seen.push({ tick: obs.tick, text: obs.text, left: obs.tokensLeft });
      return { transcript: [], calls: 1, tokens: { input, output }, usage: { calls: 1, input, cacheRead: 0, cacheWrite: 0, output } };
    },
  };
}

describe('the match token budget', () => {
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
    expect(seen[0].text).toContain(`Token budget: ${HARNESS.matchTokens / 1e6}.0M of ${HARNESS.matchTokens / 1e6}.0M left`);
    const budgets = { toolCallsPerWake: 10, outputTokensPerWake: 1000, maxTokensPerCall: 1000, contextTokens: 10_000 };
    expect(systemPrompt({ mode: 'match', budgets })).toContain('You have a token budget for the whole match');
    expect(systemPrompt({ mode: 'match', budgets, oneShot: true })).not.toContain('token budget');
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
    expect((long.transcript as unknown[]).at(-1)).toEqual({ role: 'system', content: [{ type: 'text', text: 'turn stopped: the match\'s token budget is spent' }] });
  });
});
