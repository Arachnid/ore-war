import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { OpenCodeHarness, conversationSize, proxyDropped } from '../src/devbox/opencode';

/** Just enough of `opencode serve` (its v1 session API) to drive: `reply` answers each prompt. */
function fakeOpenCode(reply: (text: string, abort: Promise<void>) => Promise<{ parts: unknown[]; error?: object; finish?: string } | 'fail'>) {
  const messages: { info: { id: string; role: string; error?: object }; parts: unknown[] }[] = [];
  const seen: { method: string; url: string; auth?: string; body?: any }[] = [];
  let n = 0, aborted: () => void = () => {};
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', async () => {
      const body = raw ? JSON.parse(raw) : undefined;
      seen.push({ method: req.method!, url: req.url!, auth: req.headers.authorization, body });
      const send = (status: number, v: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
      const path = req.url!.split('?')[0];
      if (req.method === 'POST' && path === '/session') return send(200, { id: 'ses_1' });
      if (req.method === 'GET' && path === '/session/ses_1/message') return send(200, messages);
      if (req.method === 'POST' && path === '/session/ses_1/abort') { aborted(); return send(200, true); }
      if (req.method === 'POST' && path === '/session/ses_1/message') {
        messages.push({ info: { id: `u${++n}`, role: 'user' }, parts: [{ type: 'text', text: body.parts[0].text }] });
        const r = await reply(body.parts[0].text, new Promise((ok) => (aborted = ok)));
        if (r === 'fail') return send(500, { message: 'boom' });
        const m = { info: { id: `a${n}`, role: 'assistant', ...(r.error ? { error: r.error } : {}), ...(r.finish ? { finish: r.finish } : {}) }, parts: r.parts };
        messages.push(m);
        return send(200, m);
      }
      send(404, {});
    });
  });
  return { server, seen, listen: () => new Promise<string>((ok) => server.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))) };
}

let open: http.Server | undefined;
afterEach(() => { open?.close(); open = undefined; });
const step = (input: number, output: number) => ({ type: 'step-finish', tokens: { input, output, reasoning: 1, cache: { read: 10, write: 2 } } });

describe('OpenCode as the harness', () => {
  it('keeps one session for every turn, and reports what each turn said, did and spent', async () => {
    const fake = fakeOpenCode(async (text) => ({ parts: [
      { type: 'step-start' }, { type: 'reasoning', text: 'think' },
      { type: 'tool', callID: 'c1', tool: 'bash', state: { status: 'completed', input: { command: 'orewar help' }, output: 'x'.repeat(5000) } },
      { type: 'tool', callID: 'c2', tool: 'edit', state: { status: 'error', input: {}, error: 'no such file' } },
      { type: 'tool', callID: 'c3', tool: 'read', state: { status: 'running', input: {} } },
      step(3, 4), { type: 'text', text: `did ${text}` }, step(5, 6),
    ] }));
    open = fake.server;
    const h = new OpenCodeHarness({ url: await fake.listen() + '/', directory: '/work', model: 'anthropic/claude-haiku-5.5', password: 'pw' });
    const r1 = await h.turn('first', new AbortController().signal);
    const r2 = await h.turn('second', new AbortController().signal);
    expect(fake.seen.filter((s) => s.url.startsWith('/session?'))).toHaveLength(1);
    const prompt = fake.seen.find((s) => s.method === 'POST' && s.url.startsWith('/session/ses_1/message'))!;
    expect(prompt.url).toContain('directory=%2Fwork');
    expect(prompt.auth).toBe(`Basic ${Buffer.from('opencode:pw').toString('base64')}`);
    expect(prompt.body.model).toEqual({ providerID: 'orewar', modelID: 'anthropic/claude-haiku-5.5' });
    // Every prompt token counts as input, cached or not (OpenCode counts the cached ones apart), so the price is right.
    expect(r1.usage).toEqual({ calls: 2, input: 32, output: 12, cacheRead: 20, cacheWrite: 4 });
    expect(r1.error).toBeUndefined();
    const [said, results, ...rest] = r1.transcript as any[];
    expect(said.content.map((b: any) => b.type)).toEqual(['reasoning', 'tool_use', 'tool_use', 'tool_use', 'text']);
    expect(results.content[0].text).toMatch(/\(cut off\)$/);
    expect(results.content[0].text.length).toBeLessThan(4100);
    expect(results.content[1]).toEqual({ type: 'tool_result', id: 'c2', text: 'no such file', isError: true });
    expect(results.content[2].text).toBe('(running)');
    expect(rest).toEqual([]);
    expect(JSON.stringify(r2.transcript)).toContain('did second');
    expect(JSON.stringify(r2.transcript)).not.toContain('did first');
  });

  it('says when OpenCode compacted the conversation during the turn', async () => {
    const fake = fakeOpenCode(async (text) => ({ parts: text === 'long' ? [{ type: 'compaction', auto: true }, { type: 'text', text: 'summary' }, step(1, 1)] : [{ type: 'text', text: 'ok' }, step(1, 1)] }));
    open = fake.server;
    const h = new OpenCodeHarness({ url: await fake.listen() + '/', directory: '/work', model: 'm' });
    expect((await h.turn('short', new AbortController().signal)).compacted).toBeUndefined();
    expect((await h.turn('long', new AbortController().signal)).compacted).toBe(true);
    expect((await h.turn('short', new AbortController().signal)).compacted).toBeUndefined();
  });

  it('says how long the conversation is: what the last model call read and wrote, not a compaction\'s', async () => {
    const fake = fakeOpenCode(async () => ({ parts: [{ type: 'text', text: 'ok' }, step(100, 5), step(200, 7)] }));
    open = fake.server;
    const h = new OpenCodeHarness({ url: await fake.listen(), directory: '/work', model: 'm' });
    expect((await h.turn('go', new AbortController().signal)).context).toBe(200 + 7 + 10 + 2);
    const msg = (role: string, tokens?: object, summary?: boolean) => ({ info: { id: role, role, ...(summary ? { summary } : {}) }, parts: tokens ? [{ type: 'step-finish', tokens }] : [] });
    // OpenCode's own total, where it gives one.
    expect(conversationSize([msg('assistant', { total: 96_010, input: 96_000, output: 10 }), msg('user')])).toBe(96_010);
    // The compaction's call read the conversation as it was; the call after it reads the summary.
    expect(conversationSize([msg('assistant', { input: 96_000, output: 10 }), msg('assistant', { input: 90_000, output: 900 }, true), msg('assistant', { input: 3000, output: 10 })])).toBe(3010);
    expect(conversationSize([msg('assistant', { input: 96_000, output: 10 }), msg('assistant', { input: 90_000, output: 900 }, true)])).toBe(0);
    expect(conversationSize([])).toBe(0);
  });

  it('aborts the session when the game ends the turn, and does not call that a failure', async () => {
    const fake = fakeOpenCode(async (_t, abort) => { await abort; return { parts: [{ type: 'text', text: 'ok' }], error: { name: 'MessageAbortedError', data: { message: 'Aborted' } } }; });
    open = fake.server;
    const h = new OpenCodeHarness({ url: await fake.listen(), directory: '/w', model: 'm', provider: 'p' });
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 50);
    const r = await h.turn('go', stop.signal);
    expect(r.error).toBeUndefined();
    expect(JSON.stringify(r.transcript)).not.toContain('Aborted'); // stopped on purpose: not shown as an error
    expect(fake.seen.some((s) => s.url.startsWith('/session/ses_1/abort'))).toBe(true);
    expect(await h.turn('again', stop.signal)).toEqual({});
  });

  it('takes a turn\'s usage from the box\'s meter when there is one, which also counts a call stopped half way', async () => {
    const fake = fakeOpenCode(async () => ({ parts: [step(3, 4)] }));
    open = fake.server;
    const url = await fake.listen();
    const counts = [
      { calls: 3, input: 300, output: 30, cacheRead: 200, cacheWrite: 0 },
      { calls: 5, input: 500, output: 50, cacheRead: 300, cacheWrite: 1 },
      { calls: 4, input: 1, output: 1, cacheRead: 1, cacheWrite: 1 }, // went down: not believed
    ];
    let i = 0;
    const real = fetch;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => String(input) === 'http://meter/'
      ? Response.json(counts[i++]) : real(input, init)) as typeof fetch;
    const h = new OpenCodeHarness({ url, directory: '/w', model: 'm', meter: 'http://meter/', fetch: fetcher });
    expect((await h.turn('a', new AbortController().signal)).usage).toEqual(counts[0]);
    expect((await h.turn('b', new AbortController().signal)).usage).toEqual({ calls: 2, input: 200, output: 20, cacheRead: 100, cacheWrite: 1 });
    // A meter that makes no sense leaves OpenCode's own count.
    expect((await h.turn('c', new AbortController().signal)).usage).toEqual({ calls: 1, input: 15, output: 5, cacheRead: 10, cacheWrite: 2 });
  });

  it('sets the turn\'s token cap on the meter before it begins, lifts it for a turn with none, and takes a call refused there for the budget spent', async () => {
    // The Worker refuses the box's call at the cap: OpenCode ends its turn with that error.
    const fake = fakeOpenCode(async (text) => (text === 'refused' ? { parts: [step(3, 4)], error: { name: 'APIError', data: { message: 'The token budget of this turn is spent', statusCode: 402 } } } : { parts: [step(3, 4)] }));
    open = fake.server;
    const url = await fake.listen();
    let usage = { calls: 1, input: 400, output: 100, cacheRead: 100, cacheWrite: 0 }; // 400 as the budget counts
    const caps: unknown[] = [];
    const real = fetch;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== 'http://meter/') return real(input, init);
      if (init?.method === 'POST') caps.push(JSON.parse(String(init.body)).cap);
      return Response.json(usage);
    }) as typeof fetch;
    const h = new OpenCodeHarness({ url, directory: '/w', model: 'm', meter: 'http://meter/', fetch: fetcher });
    await h.turn('free', new AbortController().signal);
    expect(caps).toEqual([]); // no limit and none set before: nothing to say
    await h.turn('capped', new AbortController().signal, 1000);
    expect(caps).toEqual([1400]); // what the meter had counted, plus the turn's limit
    usage = { ...usage, input: 1500 }; // 1400 counted now: at the cap
    const refused = await h.turn('refused', new AbortController().signal, 1000);
    expect(refused.error).toBeUndefined();
    expect((refused.transcript as unknown[]).at(-1)).toEqual({ role: 'system', content: [{ type: 'text', text: 'turn stopped: the token budget is spent' }] });
    await h.turn('free again', new AbortController().signal);
    expect(caps).toEqual([1400, 1400, null]);
  });

  it('reports a model error or a server failure as the turn\'s error', async () => {
    let fail = false, shape = 0;
    const errors = [{ message: 'Provider request failed with HTTP 401' }, { name: 'APIError', data: { message: 'Forbidden', statusCode: 403 } }, { name: 'UnknownError' }];
    const fake = fakeOpenCode(async () => (fail ? 'fail' : { parts: [], error: errors[shape++] }));
    open = fake.server;
    const h = new OpenCodeHarness({ url: await fake.listen(), directory: '/w', model: 'm' });
    const r = await h.turn('go', new AbortController().signal);
    expect(r.error).toMatch(/401/);
    expect(JSON.stringify(r.transcript)).toContain('[error: Provider request failed');
    // OpenCode's own shape: a name, and the message and status under data.
    expect((await h.turn('go', new AbortController().signal)).error).toBe('Forbidden (HTTP 403)');
    expect((await h.turn('go', new AbortController().signal)).error).toBe('UnknownError');
    fail = true;
    expect((await h.turn('go', new AbortController().signal)).error).toMatch(/answered 500/);
  });
});

describe('a reply cut off at the output limit', () => {
  it('takes the turn up again, a few times at most, so a long thinker does not lose it', async () => {
    const { CUT_OFF, CUT_RETRIES } = await import('../src/devbox/opencode');
    let cut = 1;
    const fake = fakeOpenCode(async (text) => (cut-- > 0 ? { parts: [{ type: 'reasoning', text: 'hmm' }], finish: 'length' } : { parts: [{ type: 'text', text: `did ${text.slice(0, 10)}` }], finish: 'stop' }));
    open = fake.server;
    const h = new OpenCodeHarness({ url: await fake.listen(), directory: '/w', model: 'z-ai/glm-5.3' });
    const r = await h.turn('go', new AbortController().signal);
    const sent = fake.seen.filter((s) => s.method === 'POST' && s.url.startsWith('/session/ses_1/message')).map((s) => s.body.parts[0].text);
    expect(sent).toEqual(['go', CUT_OFF]);
    expect(r.error).toBeUndefined();
    expect(JSON.stringify(r.transcript)).toContain('did Your last');
    // One that is always cut off is taken up only so often.
    cut = 99;
    await h.turn('again', new AbortController().signal);
    expect(fake.seen.filter((s) => s.method === 'POST' && s.url.startsWith('/session/ses_1/message')).length).toBe(2 + 1 + CUT_RETRIES);
  });

  it('does not take it up when the game has stopped the turn', async () => {
    const fake = fakeOpenCode(async () => ({ parts: [], finish: 'length' }));
    open = fake.server;
    const h = new OpenCodeHarness({ url: await fake.listen(), directory: '/w', model: 'm' });
    const stop = new AbortController();
    stop.abort();
    await h.turn('go', stop.signal);
    const ac = new AbortController();
    const turn = h.turn('go', ac.signal);
    setTimeout(() => ac.abort(), 0);
    await turn;
    expect(fake.seen.filter((s) => s.method === 'POST' && s.url.startsWith('/session/ses_1/message')).length).toBeLessThanOrEqual(1);
  });
});

describe('health checks while a turn runs', () => {
  /** An OpenCode that hangs (health and the turn unanswered) until /restart; then it answers, with `keeps` the session. */
  function hangingBox(keeps: boolean) {
    const seen: { method: string; path: string; body?: any }[] = [];
    let up = false, sessions = 0, gone = 0;
    const messages: unknown[] = [];
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const path = req.url!.split('?')[0], body = raw ? JSON.parse(raw) : undefined;
        seen.push({ method: req.method!, path, body });
        const send = (v: unknown, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
        if (path === '/restart') { up = true; if (!keeps) { messages.length = 0; gone = sessions; } return send({ ms: 1 }); }
        if (req.method === 'POST' && path === '/session') return send({ id: `ses_${++sessions}` });
        const sid = sessions > gone ? `ses_${sessions}` : 'none';
        if (req.method === 'GET' && path === `/session/${sid}/message`) return send(messages);
        if (path.startsWith('/session/') && path.endsWith('/message') && req.method === 'GET') return send({ message: 'no such session' }, 404);
        if (path.endsWith('/abort')) return send(true);
        if (!up) return; // hung: health and the turn go unanswered
        if (path === '/global/health') return send({ healthy: true, version: '1' });
        if (req.method === 'POST' && path === `/session/${sid}/message`) {
          const m = { info: { id: `a${messages.length}`, role: 'assistant' }, parts: [{ type: 'text', text: 'carried on' }] };
          messages.push({ info: { id: `u${messages.length}`, role: 'user' }, parts: [] }, m);
          return send(m);
        }
        send({}, 404);
      });
    });
    open = server;
    return { seen, listen: () => new Promise<string>((ok) => server.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))) };
  }
  const fast = { everyMs: 20, timeoutMs: 30, fails: 3, restarts: 2, abortMs: 50 };

  it('restarts a box that stops answering, tells the agent, and carries on in the same conversation', async () => {
    const box = hangingBox(true);
    const url = await box.listen();
    const why: string[] = [];
    const h = new OpenCodeHarness({ url, directory: '/work', model: 'm', restart: `${url}/restart`, onRestart: (w) => why.push(w), health: fast });
    const r = await h.turn('wake up', new AbortController().signal);
    expect(box.seen.filter((x) => x.path === '/restart')).toHaveLength(1);
    expect(why[0]).toMatch(/^3 health checks failed, the last: no answer within 0 s$/);
    const prompts = box.seen.filter((x) => x.method === 'POST' && x.path === '/session/ses_1/message').map((x) => x.body.parts[0].text);
    expect(prompts[0]).toBe('wake up');
    expect(prompts[1]).toMatch(/^\[Your dev box stopped answering \(3 health checks failed/);
    expect(prompts[1]).toContain('Your conversation is kept.');
    expect(prompts[1]).not.toContain('wake up');
    expect(r.error).toBeUndefined();
    expect(r.downMs).toBeGreaterThan(0);
    expect(JSON.stringify(r.transcript)).toContain('dev box restarted: 3 health checks failed');
    expect(JSON.stringify(r.transcript)).toContain('carried on');
  });

  it('starts a new conversation with the report again when the restart lost the old one', async () => {
    const box = hangingBox(false);
    const url = await box.listen();
    const h = new OpenCodeHarness({ url, directory: '/work', model: 'm', restart: `${url}/restart`, health: fast });
    // The box's disk did not keep the session: the old one answers 404 after the restart.
    const r = await h.turn('wake up', new AbortController().signal);
    const prompts = box.seen.filter((x) => x.method === 'POST' && /^\/session\/ses_\d\/message$/.test(x.path));
    expect(prompts.at(-1)!.path).toBe('/session/ses_2/message');
    expect(prompts.at(-1)!.body.parts[0].text).toContain('Your conversation could not be kept');
    expect(prompts.at(-1)!.body.parts[0].text).toMatch(/\n\nwake up$/);
    expect(r.error).toBeUndefined();
  });

  it('checks nothing without a restart address, and leaves a healthy box alone', async () => {
    const fake = fakeOpenCode(async () => { await new Promise((ok) => setTimeout(ok, 150)); return { parts: [{ type: 'text', text: 'ok' }] }; });
    open = fake.server;
    const url = await fake.listen();
    const h = new OpenCodeHarness({ url, directory: '/work', model: 'm', health: fast });
    expect((await h.turn('go', new AbortController().signal)).downMs).toBeUndefined();
    expect(fake.seen.some((x) => x.url.startsWith('/global/health'))).toBe(false);
  });
});

describe('the fetch a turn goes through', () => {
  it('waits for an answer however long it takes to begin, and still stops when the turn is aborted', async () => {
    const { patientFetch } = await import('../src/devbox/opencode');
    const server = http.createServer((_req, res) => { setTimeout(() => res.end('late'), 300); });
    open = server;
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect(await (await patientFetch(url)).text()).toBe('late');
    const stop = new AbortController();
    const asked = patientFetch(url, { signal: stop.signal });
    stop.abort();
    await expect(asked).rejects.toThrow();
  });
});

describe('a dropped connection to the box', () => {
  /**
   * An OpenCode whose turn request is dropped (the socket destroyed, as a deploy does) while the turn goes on in the box
   * for `workMs`. With `arrives` false the first prompt is dropped before the box records it.
   */
  function droppingBox(workMs: number, arrives = true, proxy = false) {
    const seen: { method: string; path: string; body?: any }[] = [];
    const messages: { info: { id: string; role: string }; parts: unknown[] }[] = [];
    let busyUntil = 0, posts = 0;
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const path = req.url!.split('?')[0], body = raw ? JSON.parse(raw) : undefined;
        seen.push({ method: req.method!, path, body });
        const send = (v: unknown, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
        if (req.method === 'POST' && path === '/session') return send({ id: 'ses_1' });
        if (req.method === 'GET' && path === '/session/ses_1/message') return send(messages);
        if (req.method === 'GET' && path === '/session/status') return send(Date.now() < busyUntil ? { ses_1: { type: 'busy' } } : {});
        if (path.endsWith('/abort')) return send(true);
        if (req.method === 'POST' && path === '/session/ses_1/message') {
          if (++posts === 1) {
            if (arrives) {
              const n = messages.length;
              messages.push({ info: { id: `u${n}`, role: 'user' }, parts: [] });
              busyUntil = Date.now() + workMs;
              setTimeout(() => messages.push({ info: { id: `a${n}`, role: 'assistant' }, parts: [{ type: 'text', text: 'finished in the box' }] }), workMs);
            }
            // Cloudflare's Containers proxy answers for the box when its connection closes.
            if (proxy) { res.writeHead(500, { 'content-type': 'text/plain' }); return res.end('Error proxying request to container: Container port connection closed unexpectedly.'); }
            return req.socket.destroy();
          }
          const m = { info: { id: `a${messages.length}`, role: 'assistant' }, parts: [{ type: 'text', text: 'second try' }] };
          messages.push({ info: { id: `u${messages.length}`, role: 'user' }, parts: [] }, m);
          return send(m);
        }
        send({}, 404);
      });
    });
    open = server;
    return { seen, listen: () => new Promise<string>((ok) => server.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))) };
  }
  const quick = { pollMs: 20, giveUpMs: 300, resends: 2 };

  it('waits for the turn the box is still working on, instead of failing the wake-up', async () => {
    const box = droppingBox(150);
    const h = new OpenCodeHarness({ url: await box.listen(), directory: '/work', model: 'm', rejoin: quick });
    const r = await h.turn('wake up', new AbortController().signal);
    expect(r.error).toBeUndefined();
    expect(box.seen.filter((x) => x.method === 'POST' && x.path === '/session/ses_1/message')).toHaveLength(1);
    expect(box.seen.filter((x) => x.path === '/session/status').length).toBeGreaterThan(1);
    const said = JSON.stringify(r.transcript);
    expect(said).toContain('finished in the box');
    expect(said).toMatch(/connection to the dev box dropped \(.*\); the turn went on in the box and was waited for/);
  });

  it('waits the same way when the Containers proxy answers 500 for a connection it lost', async () => {
    const box = droppingBox(150, true, true);
    const h = new OpenCodeHarness({ url: await box.listen(), directory: '/work', model: 'm', rejoin: quick });
    const r = await h.turn('wake up', new AbortController().signal);
    expect(r.error).toBeUndefined();
    expect(box.seen.filter((x) => x.method === 'POST' && x.path === '/session/ses_1/message')).toHaveLength(1);
    expect(JSON.stringify(r.transcript)).toContain('finished in the box');
    expect(proxyDropped(Object.assign(new Error('OpenCode POST /session/x/message answered 500: Error proxying request to container: boom'), { status: 500 }))).toBe(true);
    expect(proxyDropped(Object.assign(new Error('OpenCode POST /session/x/message answered 500: {"name":"UnknownError"}'), { status: 500 }))).toBe(false);
    expect(proxyDropped(Object.assign(new Error('OpenCode POST /session/x/message answered 400: Error proxying request to container'), { status: 400 }))).toBe(false);
  });

  it('sends the report again when it never reached the box', async () => {
    const box = droppingBox(0, false);
    const h = new OpenCodeHarness({ url: await box.listen(), directory: '/work', model: 'm', rejoin: quick });
    const r = await h.turn('wake up', new AbortController().signal);
    expect(r.error).toBeUndefined();
    const prompts = box.seen.filter((x) => x.method === 'POST' && x.path === '/session/ses_1/message').map((x) => x.body.parts[0].text);
    expect(prompts).toEqual(['wake up', 'wake up']);
    expect(JSON.stringify(r.transcript)).toContain('second try');
  });

  it('fails the wake-up when the box does not answer at all', async () => {
    const server = http.createServer((req) => req.socket.destroy());
    open = server;
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    let n = 0;
    // Session setup works; everything after it is dropped.
    const fetch = (async (u: string, init?: RequestInit) => (++n <= 2 ? new Response(n === 1 ? '{"id":"ses_1"}' : '[]', { status: 200 }) : globalThis.fetch(u, init))) as typeof globalThis.fetch;
    const h = new OpenCodeHarness({ url, directory: '/work', model: 'm', rejoin: quick, fetch });
    // It gives up after REJOIN.giveUpMs; reading the transcript then fails too, as it always did for a box that is gone.
    await expect(h.turn('wake up', new AbortController().signal)).rejects.toThrow(/fetch failed/);
  });
});
