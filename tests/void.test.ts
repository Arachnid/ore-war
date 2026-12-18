// A match a side never really played is void: no result, not rated (2026-12-14, after five hosted matches in which one
// side's harness failed on every wake-up and the match still showed a winner).
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Agent } from '../src/harness/agent';
import { Library } from '../src/harness/library';
import { runMatch } from '../src/harness/match';
import { ScriptedAgent } from '../src/harness/scripted';
import { parseReplay } from '../src/replay/reader';
import { serve } from '../src/server/http';
import type { StatusEvent } from '../src/server/protocol';
import { VOID_SKIPPED_SHARE, counts, voidReason } from '../src/server/ratings';

const closers: (() => void)[] = [];
afterAll(() => { for (const c of closers.splice(0)) c(); });
const faultline = () => JSON.parse(readFileSync(join(__dirname, '../maps/faultline.json'), 'utf8'));

/** An agent whose wake-ups fail on the wake-ups given (counted from 0; all of them by default), and otherwise plays the
 *  scripted baseline. */
function flaky(fails: (n: number) => boolean = () => true): Agent {
  const inner = new ScriptedAgent();
  let n = 0;
  return { model: 'flaky', wake: async (obs, tools) => { if (fails(n++)) throw new Error('HTTP 400'); return inner.wake(obs, tools); } };
}
const scripted = (name: string, make: () => Agent = () => new ScriptedAgent()) => ({ name, model: 'scripted', prep: null, examples: true, makeAgent: make });

describe('voidReason', () => {
  it('a match stands unless a side\'s first wake-up failed or more than a quarter of them did', () => {
    expect(VOID_SKIPPED_SHARE).toBe(0.25);
    expect(voidReason(['A', 'B'], [30, 30], [0, 7], [false, false])).toBeNull();
    expect(voidReason(['A', 'B'], [30, 30], [0, 8], [false, false])).toBe("Void: 8 of B's 30 wake-ups failed.");
    expect(voidReason(['A', 'B'], [1, 1], [1, 0], [true, false])).toBe("Void: A's first wake-up failed.");
    expect(voidReason(['A', 'B'], [30, 30], [30, 30], [true, true])).toBe("Void: A's first wake-up failed; B's first wake-up failed.");
    expect(voidReason(['A', 'B'], [0, 0], [0, 0], [false, false])).toBeNull(); // nobody was woken: a scripted match
  });

  it('a void match never counts towards the ratings, and neither does one ended because a harness failed', () => {
    const ok = { rateable: true, done: true, stopped: null, places: [0, 1] };
    expect(counts(ok)).toBe(true);
    expect(counts({ ...ok, void: 'Void: x.' })).toBe(false);
    expect(counts({ ...ok, stopped: 'harness-failed' })).toBe(false);
  });
});

describe('runMatch', () => {
  it('counts each side\'s wake-ups and failures, and notes a failed first wake-up', async () => {
    const r = await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 400 },
      factions: [scripted('a'), scripted('b', () => flaky((n) => n === 0 || n === 2))] });
    expect(r.wakes).toEqual([4, 4]);
    expect(r.skippedBy).toEqual([0, 2]);
    expect(r.firstFailed).toEqual([false, true]);
    expect(r.ticks).toBe(400);
  });

  it('with stopOnFailedStart, ends after the first tick when a side cannot be woken', async () => {
    const r = await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 400 }, stopOnFailedStart: true,
      factions: [scripted('a'), scripted('b', () => flaky())] });
    expect([r.ticks, r.stopped]).toEqual([1, 'harness-failed']);
    const replay = parseReplay(r.replay);
    expect(replay.end).toMatchObject({ tick: 1, stopped: 'harness-failed' });
  });

  it('without it, or when every first wake-up works, the match plays on', async () => {
    const r = await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 200 }, stopOnFailedStart: true,
      factions: [scripted('a'), scripted('b', () => flaky((n) => n === 1))] });
    expect([r.ticks, r.stopped]).toEqual([200, undefined]);
  });
});

/** OpenCode's session API with a model that cannot be used: every prompt is answered 500. */
async function brokenBox() {
  let prompts = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const path = req.url!.split('?')[0];
      const send = (status: number, v: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
      if (path === '/session') return send(200, { id: 'ses_1' });
      if (req.method === 'GET') return send(200, []);
      if (path.endsWith('/abort')) return send(200, true);
      prompts++;
      send(500, { name: 'UnknownError', data: { message: 'Unexpected server error.' } });
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  closers.push(() => server.close());
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, prompts: () => prompts };
}

describe('the runner', () => {
  it('ends a dev-box match at once when a side\'s harness fails at tick 0, calls it void, and writes no debrief or commentary', async () => {
    const s = await serve(0, { keepAliveSeconds: 1, outage: { ms: 0, backoffMs: [] } }, '127.0.0.1');
    closers.push(() => { s.server.closeAllConnections(); s.server.close(); });
    const box = await brokenBox();
    const setup = (await Library.withExamples()).toFile('anthropic/claude-haiku-5.5');
    const res = await fetch(`http://127.0.0.1:${s.port}/match`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      map: 'faultline', seed: 2, rules: { tickCap: 300 },
      factions: [{ name: 'red', adapter: 'devbox', model: 'anthropic/claude-haiku-5.5', box: { url: box.url, token: 'box-token-0123456789abcdef', setup, branch: 'match/m1' } }, { name: 'blue', adapter: 'scripted' }],
    }) });
    expect(res.status, await res.clone().text()).toBe(202);
    await s.runner.done;
    const last = s.runner.events.filter((e) => e.type === 'status').at(-1) as StatusEvent;
    expect(last.phase).toBe('done');
    expect(last.result).toMatchObject({ ticks: 1, stopped: 'harness-failed', void: "Void: red's first wake-up failed." });
    const replay = parseReplay(s.runner.replay()!);
    expect(replay.debriefs ?? []).toEqual([]);
    expect(box.prompts()).toBe(1);
  });

  it('holds the game while a side\'s provider is down, then ends the match as void once the pause is spent', async () => {
    const s = await serve(0, { keepAliveSeconds: 1, outage: { ms: 400, backoffMs: [50] } }, '127.0.0.1');
    closers.push(() => { s.server.closeAllConnections(); s.server.close(); });
    const box = await brokenBox();
    const setup = (await Library.withExamples()).toFile('anthropic/claude-haiku-5.5');
    const res = await fetch(`http://127.0.0.1:${s.port}/match`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      map: 'faultline', seed: 2, rules: { tickCap: 300 },
      factions: [{ name: 'red', adapter: 'devbox', model: 'anthropic/claude-haiku-5.5', box: { url: box.url, token: 'box-token-0123456789abcdef', setup, branch: 'match/m1' } }, { name: 'blue', adapter: 'scripted' }],
    }) });
    expect(res.status, await res.clone().text()).toBe(202);
    await s.runner.done;
    const last = s.runner.events.filter((e) => e.type === 'status').at(-1) as StatusEvent;
    expect(last.result).toMatchObject({ ticks: 1, stopped: 'provider-outage' });
    expect(last.result?.void).toMatch(/^Void: red's model provider was down; the match waited 1 min for it, then stopped\.$/);
    expect(last.result?.pausedMs?.[0]).toBeGreaterThan(0);
    expect(box.prompts()).toBeGreaterThan(2); // woken again while it waited
    expect(parseReplay(s.runner.replay()!).end).toMatchObject({ tick: 1, stopped: 'provider-outage' });
  });
});

/** An agent whose first `lost` wake-ups are lost to an outage, and that then plays the scripted baseline. */
function outageThen(lost: number, prompts: string[] = []): Agent {
  const inner = new ScriptedAgent();
  let n = 0;
  return { model: 'flaky', wake: async (obs, tools) => {
    prompts.push(obs.text);
    if (n++ < lost) return { transcript: [], skipped: 'no reply from the model within 300 s', outage: true, calls: 0, tokens: { input: 0, output: 0 } };
    return inner.wake(obs, tools);
  } };
}

describe('pausing for provider outages', () => {
  const clock = () => { let t = 0; return { now: () => t, sleep: async (ms: number) => { await new Promise((ok) => setTimeout(ok, 0)); t += ms; } }; }; // other sides finish their turns first, as they would

  it('holds the game at the tick and wakes the side again with the same report, without counting a failure', async () => {
    const c = clock(), prompts: string[] = [];
    const r = await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 400 }, pause: { ms: 60 * 60_000, backoffMs: [30_000, 60_000], ...c }, clock: c.now, matchMs: 100_000, // the 150 s held is not charged to its time
      factions: [scripted('a'), scripted('b', () => outageThen(3, prompts))] });
    expect(r.ticks).toBe(400);
    expect(r.skippedBy).toEqual([0, 0]);
    expect(r.wakes).toEqual([4, 4]);
    expect(r.retries).toEqual([0, 3]);
    expect(r.pausedMs).toEqual([0, 30_000 + 60_000 + 60_000]);
    expect(r.stopped).toBeUndefined();
    expect(prompts.slice(0, 4).every((p) => p === prompts[0])).toBe(true); // the same report each time
    const wakes = parseReplay(r.replay).wakes.filter((w) => w.faction === 1);
    expect(wakes[0]).toMatchObject({ tick: 0, paused: { ms: 150_000, tries: 3 } });
    expect(wakes[0].skipped).toBeUndefined();
    expect(wakes[1].paused).toBeUndefined();
  });

  it('ends the match as void once a side has been held up longer than the pause allows', async () => {
    const c = clock();
    const r = await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 400 }, pause: { ms: 100_000, backoffMs: [30_000], ...c },
      factions: [scripted('a'), scripted('b', () => outageThen(99))] });
    expect([r.ticks, r.stopped, r.outage]).toEqual([1, 'provider-outage', 1]);
    expect(r.retries[1]).toBe(3);
    expect(voidReason(['a', 'b'], r.wakes, r.skippedBy, r.firstFailed, { faction: 1, ms: r.pausedMs[1] })).toBe("Void: b's model provider was down; the match waited 2 min for it, then stopped.");
    expect(counts({ rateable: true, done: true, stopped: 'provider-outage', places: [0, 1] })).toBe(false);
  });

  it('takes a turn its provider broke off up again where it stopped, keeping what it did, after holding the game', async () => {
    const c = clock(), prompts: string[] = [];
    const inner = new ScriptedAgent();
    let n = 0;
    // Its first wake-up plays, then breaks off twice (one try in between is lost outright); the third try finishes it.
    const agent: Agent = { model: 'flaky', wake: async (obs, tools) => {
      prompts.push(obs.text);
      const k = n++;
      if (k === 2) return { transcript: [], skipped: 'harness failed: Service Unavailable (HTTP 503)', outage: true, calls: 0, tokens: { input: 0, output: 0 } };
      const w = await inner.wake(obs, tools);
      return k <= 1 ? { ...w, calls: 1, usage: { calls: 2, input: 10, cacheRead: 0, cacheWrite: 0, output: 5 }, broken: '2002: Failed to parse model output (HTTP 502)' } : w;
    } };
    const r = await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 200 }, pause: { ms: 60 * 60_000, backoffMs: [30_000, 60_000], ...c }, clock: c.now,
      factions: [scripted('a'), scripted('b', () => agent)] });
    expect(r.skippedBy).toEqual([0, 0]);
    expect(r.retries).toEqual([0, 3]);
    expect(r.pausedMs[1]).toBe(30_000 + 60_000 + 60_000);
    expect(prompts[1]).toMatch(/^\[Your model's provider failed in the middle of this wake-up \(2002: Failed to parse model output \(HTTP 502\)\)/);
    expect(prompts[3]).toBe(prompts[1]);
    const w = parseReplay(r.replay).wakes.find((x) => x.faction === 1 && x.tick === 0)!;
    expect(w).toMatchObject({ paused: { ms: 150_000, tries: 3 }, usage: { calls: 4, input: 20, output: 10 } });
    expect(w.skipped).toBeUndefined();
    expect(w.observation.text).toBe(prompts[0]); // the replay keeps the report it was woken with
    expect(JSON.stringify(w.transcript)).toContain("the model's provider failed (2002: Failed to parse model output (HTTP 502)); the game was held");
  });

  it('counts a lost wake-up as failed at once when the match does not pause, or the failure is not an outage', async () => {
    const r = await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 200 },
      factions: [scripted('a'), scripted('b', () => outageThen(1))] });
    expect([r.skippedBy, r.retries]).toEqual([[0, 1], [0, 0]]);
    const c = clock();
    const p = await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 200 }, pause: { ms: 60_000, backoffMs: [1000], ...c },
      factions: [scripted('a'), scripted('b', () => flaky((n) => n === 1))] });
    expect([p.skippedBy, p.retries]).toEqual([[0, 1], [0, 0]]);
  });
});
