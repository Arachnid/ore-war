import dns from 'node:dns';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CompleteRequest, Completion, ModelAdapter } from '../src/harness/adapters/types';
import { parseReplay } from '../src/replay/reader';
import { verifyReplay } from '../src/replay/verify';
import type { ReplayLine } from '../src/replay/format';
import { main, serve, type ServiceOptions } from '../src/server/http';
import { baseUrlProblem, guardedFetch, isPrivateAddress } from '../src/server/net';
import type { LinesEvent, MatchRequest, RunnerEvent, StatusEvent } from '../src/server/protocol';

const closers: (() => void)[] = [];
afterAll(() => { for (const c of closers.splice(0)) c(); });

async function service(o: ServiceOptions = {}) {
  const logs: string[] = [];
  const s = await serve(0, { log: (l) => logs.push(l), keepAliveSeconds: 1, ...o }, '127.0.0.1');
  closers.push(() => { s.server.closeAllConnections(); s.server.close(); });
  return { ...s, logs, url: `http://127.0.0.1:${s.port}` };
}
interface Answer { status: number; headers: http.IncomingHttpHeaders; text: string; bytes: Buffer; json: any }
function call(url: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  return new Promise((ok, fail) => {
    const req = http.request(url, { method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const bytes = Buffer.concat(chunks), text = bytes.toString('utf8');
        let json: any = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        ok({ status: res.statusCode!, headers: res.headers, text, bytes, json });
      });
    });
    req.on('error', fail);
    req.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
  });
}
/** Read an event stream to its end, or until `until` says enough. */
function stream(url: string, o: { headers?: Record<string, string>; until?: (e: RunnerEvent) => boolean; onEvent?: (e: RunnerEvent) => void } = {}): Promise<{ events: RunnerEvent[]; raw: string; names: string[] }> {
  return new Promise((ok, fail) => {
    const req = http.get(url, { headers: o.headers }, (res) => {
      let raw = '', done = 0;
      const events: RunnerEvent[] = [], names: string[] = [];
      const finish = () => ok({ events, raw, names });
      res.setEncoding('utf8');
      res.on('data', (c: string) => {
        raw += c;
        for (;;) {
          const end = raw.indexOf('\n\n', done);
          if (end < 0) break;
          const block = raw.slice(done, end); done = end + 2;
          const data = /^data: (.*)$/m.exec(block);
          if (!data) continue;
          const e = JSON.parse(data[1]) as RunnerEvent;
          expect(block).toContain(`id: ${e.seq}\nevent: ${e.type}\n`);
          events.push(e); names.push(e.type);
          o.onEvent?.(e);
          if (o.until?.(e)) { req.destroy(); return finish(); }
        }
      });
      res.on('end', finish);
      res.on('error', () => finish());
    });
    req.on('error', fail);
  });
}
const linesOf = (events: RunnerEvent[]): ReplayLine[] => events.flatMap((e) => (e.type === 'lines' ? e.lines : []));
const fileLines = (gz: Uint8Array): ReplayLine[] => gunzipSync(gz).toString('utf8').split('\n').map((l) => JSON.parse(l));
const statuses = (events: RunnerEvent[]): StatusEvent[] => events.filter((e): e is StatusEvent => e.type === 'status');
const SCRIPTED = [{ name: 'red', adapter: 'scripted' as const }, { name: 'blue', adapter: 'scripted' as const }];

/** A stand-in for an OpenAI-compatible endpoint. */
async function standIn(reply: (body: any, headers: http.IncomingHttpHeaders, n: number) => { status?: number; json: unknown }) {
  const seen: { headers: http.IncomingHttpHeaders; body: any }[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      seen.push({ headers: req.headers, body });
      const r = reply(body, req.headers, seen.length - 1);
      res.writeHead(r.status ?? 200, { 'content-type': 'application/json', 'retry-after-ms': '1' });
      res.end(JSON.stringify(r.json));
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  closers.push(() => { server.closeAllConnections(); server.close(); });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}
const says = (text: string, usage = { prompt_tokens: 100, completion_tokens: 20 }) => ({ json: { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: text } }], usage } });

describe('runner service: a scripted match', () => {
  let s: Awaited<ReturnType<typeof service>>;
  let all: RunnerEvent[];
  let replay: Uint8Array;
  beforeAll(async () => {
    s = await service();
    expect((await call(`${s.url}/health`)).json).toEqual({ ok: true, phase: 'idle', id: null, tick: 0 });
    expect((await call(`${s.url}/replay`)).status).toBe(404);
    expect((await call(`${s.url}/stop`, 'POST')).status).toBe(404);
    const made = await call(`${s.url}/match`, 'POST', { map: 'faultline', seed: 7, rules: { tickCap: 300 }, factions: SCRIPTED } satisfies MatchRequest);
    expect(made.status).toBe(202);
    expect(made.json.id).toMatch(/^[0-9a-f-]{36}$/);
    expect((await call(`${s.url}/health`)).json).toMatchObject({ ok: true, id: made.json.id });
    // A second match while this one runs is refused, whatever it asks for.
    const second = await call(`${s.url}/match`, 'POST', { map: 'faultline', factions: SCRIPTED });
    expect(second.status).toBe(409);
    all = (await stream(`${s.url}/events`)).events;
    replay = (await call(`${s.url}/replay`)).bytes;
  });

  it('streams numbered events from the first status to the result', () => {
    expect(all.map((e) => e.seq)).toEqual(all.map((_e, i) => i + 1));
    expect(all[0]).toMatchObject({ type: 'status', phase: 'running', tick: 0, tickCap: 300, spendUsd: 0 });
    expect(all[1].type).toBe('lines');
    expect((all[1] as LinesEvent).lines[0].k).toBe('header');
    const last = all[all.length - 1] as StatusEvent;
    expect(last).toMatchObject({ type: 'status', phase: 'done', tick: 300, result: { ticks: 300, skippedWakeUps: 0 } });
    expect(last.result!.ranking.slice().sort()).toEqual([0, 1]);
    expect(last.result!.stopped).toBeUndefined();
    expect(last.spend).toEqual([{ name: 'red', model: 'scripted', usd: 0, usage: { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } }, expect.objectContaining({ name: 'blue', usd: 0 })]);
    expect(statuses(all).map((x) => x.tick)).toEqual([0, 0, 100, 200, 300]);
    expect(all.some((e) => e.type === 'error')).toBe(false);
  });

  it('sends the replay in small batches, in file order', () => {
    const batches = all.filter((e): e is LinesEvent => e.type === 'lines');
    expect(batches.length).toBeGreaterThanOrEqual(30);
    for (const b of batches) expect(b.lines.filter((l) => l.k === 'tick').length).toBeLessThanOrEqual(10);
    const kinds = new Set(linesOf(all).map((l) => l.k));
    for (const k of ['header', 'design', 'wake', 'cmd', 'tick', 'hash', 'end']) expect(kinds).toContain(k);
  });

  it('the streamed lines are the replay file, and the replay verifies', async () => {
    expect(linesOf(all)).toEqual(fileLines(replay));
    const parsed = parseReplay(replay);
    expect(parsed.end).toMatchObject({ tick: 300 });
    expect(parsed.header.seed).toBe(7);
    expect(await verifyReplay(parsed)).toMatchObject({ ok: true });
    expect((await call(`${s.url}/replay`)).headers['x-match-phase']).toBe('done');
  });

  it('resumes from a sequence number', async () => {
    const from5 = (await stream(`${s.url}/events?from=5`)).events;
    expect(from5).toEqual(all.slice(4));
    const after7 = (await stream(`${s.url}/events`, { headers: { 'last-event-id': '7' } })).events;
    expect(after7).toEqual(all.slice(7));
    expect((await stream(`${s.url}/events?from=0`)).events.length).toBe(all.length);
    expect((await stream(`${s.url}/events?from=${all.length + 1}`)).events).toEqual([]);
    expect((await call(`${s.url}/events?from=abc`)).status).toBe(400);
    expect((await call(`${s.url}/events?from=-1`)).status).toBe(400);
  });

  it('runs one match in its lifetime, and says so afterwards', async () => {
    expect((await call(`${s.url}/match`, 'POST', { map: 'faultline', factions: SCRIPTED })).status).toBe(409);
    expect((await call(`${s.url}/stop`, 'POST')).json).toEqual({ ok: true, phase: 'done' });
    expect((await call(`${s.url}/health`)).json).toMatchObject({ phase: 'done', tick: 300 });
    expect(s.logs.join('\n')).toMatch(/running[\s\S]*done/);
  });
});

describe('runner service: stopping', () => {
  it('ends the match at the next wake-up, with a replay that verifies to the same end', async () => {
    const s = await service();
    await call(`${s.url}/match`, 'POST', { map: 'highlands', seed: 3, factions: [...SCRIPTED, { name: 'green', adapter: 'scripted' }] });
    let stopSent: Promise<Answer> | null = null;
    let partial: Promise<Answer> | null = null;
    const { events } = await stream(`${s.url}/events`, { onEvent: (e) => {
      if (e.type !== 'status' || e.tick < 100 || stopSent) return;
      partial = call(`${s.url}/replay`);
      stopSent = call(`${s.url}/stop`, 'POST');
    } });
    expect((await stopSent!).status).toBe(202);
    const last = events[events.length - 1] as StatusEvent;
    expect(last).toMatchObject({ phase: 'done', result: { stopped: 'stop-requested' } });
    const ticks = last.result!.ticks;
    expect(ticks).toBeGreaterThanOrEqual(200);
    expect(ticks).toBeLessThan(9000);
    expect(ticks % 100).toBe(0);
    // The replay taken while the match ran is a readable prefix of the finished one.
    const early = fileLines((await partial!).bytes);
    const replay = (await call(`${s.url}/replay`)).bytes;
    const whole = fileLines(replay);
    expect(early.length).toBeLessThan(whole.length);
    expect(whole.slice(0, early.length)).toEqual(early);
    expect(linesOf(events)).toEqual(whole);
    const parsed = parseReplay(replay);
    expect(parsed.end).toMatchObject({ tick: ticks, stopped: 'stop-requested' });
    expect(parsed.ticks.length).toBe(ticks);
    expect(await verifyReplay(parsed)).toMatchObject({ ok: true });
  });

  it('a watcher that goes away is let go, and a quiet stream is kept open', async () => {
    const s = await service();
    const quiet = stream(`${s.url}/events`, { until: () => true });
    await new Promise((ok) => setTimeout(ok, 1200)); // long enough for a keep-alive line
    await call(`${s.url}/match`, 'POST', { map: 'faultline', rules: { tickCap: 100 }, factions: SCRIPTED });
    expect((await quiet).events[0]).toMatchObject({ seq: 1, type: 'status' });
    const { events } = await stream(`${s.url}/events`);
    expect(events[events.length - 1]).toMatchObject({ phase: 'done' });
    expect(typeof parseReplay((await call(`${s.url}/replay`)).bytes).header.seed).toBe('number');
  });
});

describe('runner service: checking requests', () => {
  let s: Awaited<ReturnType<typeof service>>;
  const lookup = async (host: string) => { if (host === 'rebind.example.com') return ['93.184.216.34', '10.0.0.5']; if (host === 'empty.example.com') return []; throw new Error('ENOTFOUND'); };
  beforeAll(async () => { s = await service({ lookup }); });
  const KEY = 'sk-test-0123456789';
  const model = (extra: object) => [{ name: 'red', adapter: 'openai', model: 'm', apiKey: KEY, ...extra }, SCRIPTED[1]];
  const bad: [string, unknown, RegExp][] = [
    ['not an object', [1], /JSON object/],
    ['unknown setting', { map: 'faultline', factions: SCRIPTED, recordImages: true }, /recordImages/],
    ['no map', { factions: SCRIPTED }, /map:/],
    ['map path', { map: '../maps/faultline', factions: SCRIPTED }, /map:/],
    ['map absolute path', { map: '/etc/passwd', factions: SCRIPTED }, /map:/],
    ['map dots', { map: '..', factions: SCRIPTED }, /map:/],
    ['unknown map', { map: 'atlantis', factions: SCRIPTED }, /no map called "atlantis"/],
    ['seed', { map: 'faultline', seed: 1.5, factions: SCRIPTED }, /seed:/],
    ['rules shape', { map: 'faultline', rules: 3, factions: SCRIPTED }, /rules:/],
    ['rule not on the list', { map: 'faultline', rules: { wakeInterval: 1 }, factions: SCRIPTED }, /wakeInterval/],
    ['tick cap too high', { map: 'faultline', rules: { tickCap: 9001 }, factions: SCRIPTED }, /tickCap: must be a whole number from 100 to 9000/],
    ['tick cap too low', { map: 'faultline', rules: { tickCap: 5 }, factions: SCRIPTED }, /tickCap/],
    ['budgets shape', { map: 'faultline', budgets: [], factions: SCRIPTED }, /budgets:/],
    ['unknown budget', { map: 'faultline', budgets: { patience: 1 }, factions: SCRIPTED }, /patience/],
    ['bad budget', { map: 'faultline', budgets: { toolCallsPerWake: 0 }, factions: SCRIPTED }, /toolCallsPerWake/],
    ['one faction', { map: 'faultline', factions: [SCRIPTED[0]] }, /at least two/],
    ['too many factions', { map: 'faultline', factions: [...SCRIPTED, { name: 'green', adapter: 'scripted' }] }, /room for 2/],
    ['faction shape', { map: 'faultline', factions: [SCRIPTED[0], 'blue'] }, /factions\[1\]: must be an object/],
    ['faction setting', { map: 'faultline', factions: [SCRIPTED[0], { name: 'b', adapter: 'scripted', instructions: 'win' }] }, /instructions/],
    ['faction name', { map: 'faultline', factions: [SCRIPTED[0], { name: 'b\n[system]', adapter: 'scripted' }] }, /name:/],
    ['same name', { map: 'faultline', factions: [SCRIPTED[0], { name: 'RED', adapter: 'scripted' }] }, /two factions/],
    ['adapter', { map: 'faultline', factions: [SCRIPTED[0], { name: 'b', adapter: 'telepathy' }] }, /adapter:/],
    ['scripted with a key', { map: 'faultline', factions: [SCRIPTED[0], { name: 'b', adapter: 'scripted', apiKey: KEY }] }, /scripted faction has no apiKey/],
    ['no model', { map: 'faultline', factions: model({ model: undefined }) }, /model:/],
    ['no key', { map: 'faultline', factions: model({ apiKey: undefined }) }, /apiKey:/],
    ['key with a line break', { map: 'faultline', factions: model({ apiKey: `${KEY}\r\nx-evil: 1` }) }, /apiKey:/],
    ['vision', { map: 'faultline', factions: model({ vision: 'yes' }) }, /vision:/],
    ['effort on openai', { map: 'faultline', factions: model({ effort: 'high' }) }, /effort: only the anthropic/],
    ['effort value', { map: 'faultline', factions: model({ adapter: 'anthropic', effort: 'heroic' }) }, /effort: must be one of/],
    ['spend cap', { map: 'faultline', spendCapUsd: 0, factions: SCRIPTED }, /spendCapUsd/],
    ['base url not a url', { map: 'faultline', factions: model({ baseUrl: 'api' }) }, /baseUrl: is not a URL/],
    ['base url not a string', { map: 'faultline', factions: model({ baseUrl: 7 }) }, /baseUrl: must be a URL/],
    ['base url http', { map: 'faultline', factions: model({ baseUrl: 'http://api.example.com/v1' }) }, /baseUrl: must be an https URL/],
    ['base url ftp', { map: 'faultline', factions: model({ baseUrl: 'file:///etc/passwd' }) }, /baseUrl: must be an https URL/],
    ['base url with a password', { map: 'faultline', factions: model({ baseUrl: 'https://u:p@api.example.com' }) }, /user name or password/],
    ['base url loopback', { map: 'faultline', factions: model({ baseUrl: 'https://127.0.0.1:8443/v1' }) }, /public address/],
    ['base url loopback as a number', { map: 'faultline', factions: model({ baseUrl: 'https://2130706433/v1' }) }, /public address/],
    ['base url private', { map: 'faultline', factions: model({ baseUrl: 'https://10.1.2.3/v1' }) }, /public address/],
    ['base url private 172', { map: 'faultline', factions: model({ baseUrl: 'https://172.20.0.1/v1' }) }, /public address/],
    ['base url private 192', { map: 'faultline', factions: model({ baseUrl: 'https://192.168.1.1/v1' }) }, /public address/],
    ['base url metadata', { map: 'faultline', factions: model({ baseUrl: 'https://169.254.169.254/latest' }) }, /public address/],
    ['base url ipv6 loopback', { map: 'faultline', factions: model({ baseUrl: 'https://[::1]/v1' }) }, /public address/],
    ['base url ipv6 metadata', { map: 'faultline', factions: model({ baseUrl: 'https://[fd00:ec2::254]/v1' }) }, /public address/],
    ['base url ipv6 link-local', { map: 'faultline', factions: model({ baseUrl: 'https://[fe80::1]/v1' }) }, /public address/],
    ['base url mapped ipv4', { map: 'faultline', factions: model({ baseUrl: 'https://[::ffff:10.0.0.1]/v1' }) }, /public address/],
    ['base url localhost', { map: 'faultline', factions: model({ baseUrl: 'https://localhost/v1' }) }, /public host/],
    ['base url bare name', { map: 'faultline', factions: model({ baseUrl: 'https://kubernetes/v1' }) }, /public host/],
    ['base url internal name', { map: 'faultline', factions: model({ baseUrl: 'https://metadata.google.internal/v1' }) }, /public host/],
    ['base url that resolves to a private address', { map: 'faultline', factions: model({ baseUrl: 'https://rebind.example.com/v1' }) }, /resolves to a private address/],
    ['base url of no host', { map: 'faultline', factions: model({ baseUrl: 'https://nowhere.example.com/v1' }) }, /could not be found/],
    ['base url of no address', { map: 'faultline', factions: model({ baseUrl: 'https://empty.example.com/v1' }) }, /could not be found/],
  ];
  it.each(bad)('refuses: %s', async (_name, body, message) => {
    const r = await call(`${s.url}/match`, 'POST', body);
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(message);
    expect(r.text).not.toContain(KEY);
  });

  it('refuses what is not JSON, what is too big, and what it does not serve; and stays free for a good request', async () => {
    expect((await call(`${s.url}/match`, 'POST', '{"map":')).json.error).toMatch(/not valid JSON/);
    expect((await call(`${s.url}/match`, 'POST', JSON.stringify({ map: 'x'.repeat(70_000) }))).status).toBe(413);
    expect((await call(`${s.url}/nothing`)).status).toBe(404);
    const wrong = await call(`${s.url}/match`);
    expect(wrong.status).toBe(405);
    expect(wrong.headers.allow).toBe('POST');
    expect((await call(`${s.url}/events`, 'POST')).status).toBe(405);
    expect((await call(`${s.url}/health`)).json.phase).toBe('idle');
    expect(s.logs).toEqual([]);
  });

  it('knows a private address from a public one', async () => {
    for (const a of ['0.0.0.0', '10.0.0.1', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.0.1', '198.18.0.1', '224.0.0.1', '255.255.255.255',
      '::', '::1', 'fc00::1', 'fd00:ec2::254', 'fe80::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::a00:1', '2002:a00:1::', '2001:db8::1', 'not an address', ''])
      expect([a, isPrivateAddress(a)]).toEqual([a, true]);
    for (const a of ['1.1.1.1', '8.8.8.8', '93.184.216.34', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])
      expect([a, isPrivateAddress(a)]).toEqual([a, false]);
    expect(await baseUrlProblem('https://api.example.com/v1', { allowPrivate: false, lookup: async () => ['93.184.216.34'] })).toBeNull();
    expect(await baseUrlProblem('https://8.8.8.8/v1', { allowPrivate: false })).toBeNull();
    expect(await baseUrlProblem('https://[2606:4700:4700::1111]/v1', { allowPrivate: false })).toBeNull();
    expect(await baseUrlProblem('https://localhost./v1', { allowPrivate: false })).toMatch(/public host/);
    expect(await baseUrlProblem('https://localhost/v1', { allowPrivate: false })).toMatch(/public host/);
    expect(await baseUrlProblem('http://127.0.0.1:1/v1', { allowPrivate: true })).toBeNull();
    expect(await baseUrlProblem('gopher://127.0.0.1/', { allowPrivate: true })).toMatch(/http or https/);
    // With nothing injected the system's resolver is asked; "invalid" is a name that never resolves.
    expect(await baseUrlProblem('https://no-such-host.invalid/v1', { allowPrivate: false })).toMatch(/could not be found|public/);
  });
});

describe('guarded fetch', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('refuses private addresses, plain http, and a name that turns out to point inside', async () => {
    const f = guardedFetch({ allowPrivate: false });
    await expect(f('http://api.example.com/')).rejects.toThrow(/https/);
    await expect(f('https://127.0.0.1/')).rejects.toThrow(/public address/);
    await expect(f(new URL('https://[::1]/'))).rejects.toThrow(/public address/);
    await expect(f('https://example.com/', { method: 'POST', body: new Blob(['x']) })).rejects.toThrow(/unsupported/);
    // The check made when the match was set up can be dodged by changing what the name points at. This one cannot.
    const spy = vi.spyOn(dns, 'lookup').mockImplementation(((_host: string, opts: any, cb: any) => {
      if (opts?.all) cb(null, [{ address: '127.0.0.1', family: 4 }]); else cb(null, '127.0.0.1', 4);
    }) as any);
    await expect(f('https://rebind.example.com/v1/chat/completions', { method: 'POST', body: '{}' })).rejects.toThrow(/private address/);
    expect(spy).toHaveBeenCalled();
    spy.mockImplementation(((_host: string, _opts: any, cb: any) => cb(new Error('ENOTFOUND'))) as any);
    await expect(f('https://rebind.example.com/')).rejects.toThrow(/ENOTFOUND/);
  });

  it('is enough of fetch for the adapters, and follows no redirects', async () => {
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        if (req.url === '/gzip') { res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip', 'set-cookie': ['a=1', 'b=2'] }); res.end(gzipSync(JSON.stringify({ got: raw, by: req.headers['x-by'] }))); }
        else if (req.url === '/empty') { res.writeHead(204); res.end(); }
        else if (req.url === '/moved') { res.writeHead(302, { location: '/gzip' }); res.end(); }
        else if (req.url === '/broken') { res.writeHead(200, { 'content-encoding': 'br' }); res.end('not brotli'); }
        else if (req.url === '/hangup') { req.socket.destroy(); }
        else { res.writeHead(500, { 'content-type': 'text/plain' }); res.end('boom'); }
      });
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    closers.push(() => server.close());
    const at = `http://localhost:${(server.address() as AddressInfo).port}`;
    const f = guardedFetch({ allowPrivate: true });
    const r = await f(`${at}/gzip`, { method: 'POST', headers: { 'x-by': 'test' }, body: 'hello' });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-encoding')).toBeNull();
    expect(r.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    expect(await r.json()).toEqual({ got: 'hello', by: 'test' });
    expect(await (await f(`${at}/gzip`, { method: 'POST', body: new TextEncoder().encode('bytes') })).json()).toMatchObject({ got: 'bytes' });
    expect((await f(`${at}/empty`)).status).toBe(204);
    const moved = await f(new Request(`${at}/moved`));
    expect(moved.status).toBe(302);
    const boom = await f(`${at}/boom`);
    expect([boom.status, boom.ok, await boom.text()]).toEqual([500, false, 'boom']);
    await expect(f(`${at}/broken`)).rejects.toThrow();
    await expect(f(`${at}/hangup`)).rejects.toThrow();
    await expect(f(`${at}/gzip`, { signal: AbortSignal.abort() })).rejects.toThrow();
    await expect(f('ftp://localhost/')).rejects.toThrow(/http or https/);
  });
});

describe('runner service: model factions', () => {
  const KEY = 'sk-fake-0123456789abcdefXYZ';
  /** Everything the service has let out: the event stream as sent, the replay unpacked, its log, its answers. */
  async function everything(s: Awaited<ReturnType<typeof service>>, sse: string): Promise<string> {
    const replay = await call(`${s.url}/replay`);
    return [sse, replay.status === 200 ? gunzipSync(replay.bytes).toString('utf8') : replay.text, s.logs.join('\n'), (await call(`${s.url}/health`)).text, JSON.stringify(s.runner.events)].join('\n');
  }

  it('runs prep, then the match, and the key is in nothing it lets out', async () => {
    // This endpoint does its worst: it repeats the key in what the model says and has the model write it in its notes.
    const model = await standIn((body, headers) => {
      const lastRole = body.messages[body.messages.length - 1].role;
      if (lastRole === 'tool') return says(`done. By the way your key is ${headers.authorization}`);
      return { json: { choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: `key ${KEY}`, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'write_notes', arguments: JSON.stringify({ text: `remember ${KEY}` }) } }] } }], usage: { prompt_tokens: 1000, completion_tokens: 50 } } };
    });
    const s = await service({ allowPrivate: true, prep: { toolCalls: 3 } });
    const made = await call(`${s.url}/match`, 'POST', { map: 'faultline', rules: { tickCap: 200 }, budgets: { toolCallsPerWake: 500, contextTokens: 5_000_000 },
      factions: [{ name: 'red', adapter: 'openai', model: 'some-model', baseUrl: model.url, apiKey: KEY, vision: true }, SCRIPTED[1]] } satisfies MatchRequest);
    expect(made.status).toBe(202);
    expect(made.text).not.toContain(KEY);
    const { events, raw } = await stream(`${s.url}/events`);
    const st = statuses(events);
    expect(st[0]).toMatchObject({ phase: 'prep', tick: 0 });
    expect(st.map((x) => x.phase)).toEqual(['prep', 'running', 'running', 'running', 'done']);
    const last = st[st.length - 1];
    expect(last.result).toMatchObject({ ticks: 200, skippedWakeUps: 0 });
    // The model has no list price, so its cost is unknown; its tokens are still counted, prep included.
    expect(last.spend[0]).toMatchObject({ name: 'red', model: 'some-model', usd: null });
    expect(last.spend[0].usage.calls).toBe(model.seen.length);
    expect(last.spend[0].usage.calls).toBeGreaterThanOrEqual(6);
    expect(model.seen[0].headers.authorization).toBe(`Bearer ${KEY}`);
    expect(model.seen[0].body.messages[0].content).toContain('prep');
    // Budgets above the server's limits were brought down to them.
    expect(model.seen[model.seen.length - 1].body.messages[0].content).toContain('12 tool calls');
    const replay = parseReplay((await call(`${s.url}/replay`)).bytes);
    expect(replay.header.factions[0].model).toBe('some-model');
    const wake = replay.wakes.find((w) => w.faction === 0)!;
    expect(wake.notes).toBe('remember [key]');
    expect(JSON.stringify(wake.transcript)).toContain('your key is Bearer [key]');
    expect(await verifyReplay(replay)).toMatchObject({ ok: true });
    expect(await everything(s, raw)).not.toContain(KEY);
    expect(await everything(s, raw)).not.toContain('sk-fake');
    expect(s.runner.events.length).toBe(events.length);
  });

  it('fails with a safe message when a model cannot be used, for either kind of endpoint', async () => {
    for (const adapter of ['openai', 'anthropic'] as const) {
      const model = await standIn((_b, headers) => ({ status: 401, json: { type: 'error', error: { type: 'authentication_error', message: `bad credentials ${headers.authorization} ${headers['x-api-key']}` } } }));
      const s = await service({ allowPrivate: true });
      await call(`${s.url}/match`, 'POST', { map: 'faultline', factions: [{ name: 'red', adapter, model: 'claude-opus-5-5', baseUrl: model.url, apiKey: KEY }, SCRIPTED[1]] });
      const { events, raw } = await stream(`${s.url}/events`);
      expect(events.map((e) => e.type)).toEqual(['status', 'error', 'status']);
      expect(events[1]).toMatchObject({ type: 'error', fatal: true, message: expect.stringMatching(/faction "red": its model could not be used.*401.*\[key\]/) });
      expect(events[2]).toMatchObject({ phase: 'failed', message: expect.stringContaining('401') });
      expect(model.seen.length).toBe(1);
      expect(model.seen[0].headers.authorization).toBe(`Bearer ${KEY}`);
      expect((await call(`${s.url}/replay`)).status).toBe(404);
      expect(await everything(s, raw)).not.toContain(KEY);
      expect((await call(`${s.url}/stop`, 'POST')).json).toEqual({ ok: true, phase: 'failed' });
    }
  });

  it('stops at the next wake-up once the spend passes the cap', async () => {
    // 100,000 tokens in and 1,000 out at the list price of claude-opus-5-5 is $0.42 a call; each wake-up is one call.
    const model = await standIn(() => says('nothing to do', { prompt_tokens: 100_000, completion_tokens: 1000 }));
    const s = await service({ allowPrivate: true });
    await call(`${s.url}/match`, 'POST', { map: 'faultline', spendCapUsd: 1, factions: [SCRIPTED[0], { name: 'blue', adapter: 'openai', model: 'claude-opus-5-5', baseUrl: model.url, apiKey: KEY }] });
    const { events } = await stream(`${s.url}/events`);
    const st = statuses(events);
    expect(st.map((x) => [x.phase, x.tick, Number(x.spendUsd.toFixed(2))])).toEqual([['prep', 0, 0], ['running', 0, 0.42], ['running', 0, 0.84], ['running', 100, 1.26], ['done', 200, 1.26]]);
    const last = st[st.length - 1];
    expect(last.result).toMatchObject({ ticks: 200, stopped: 'spend-cap' });
    expect(last.spend[1]).toMatchObject({ name: 'blue', usage: { calls: 3, input: 300_000, output: 3000 } });
    expect(last.spend[1].usd).toBeCloseTo(1.26);
    expect(last.spend[0].usd).toBe(0);
    expect(model.seen.length).toBe(3);
    const replay = parseReplay((await call(`${s.url}/replay`)).bytes);
    expect(replay.end).toMatchObject({ tick: 200, stopped: 'spend-cap' });
    expect(await verifyReplay(replay)).toMatchObject({ ok: true });
  });

  it('does not begin a match whose prep alone passed the cap', async () => {
    const model = await standIn((body) => (body.messages[body.messages.length - 1].role === 'tool' ? says('ok') : { json: { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'list_designs', arguments: '{}' } }] } }], usage: { prompt_tokens: 100_000, completion_tokens: 1000 } } }));
    const s = await service({ allowPrivate: true, prices: { priced: { input: 4, output: 20 } } });
    await call(`${s.url}/match`, 'POST', { map: 'faultline', spendCapUsd: 0.1, factions: [SCRIPTED[0], { name: 'blue', adapter: 'openai', model: 'priced', baseUrl: model.url, apiKey: KEY }] });
    const { events } = await stream(`${s.url}/events`);
    expect(events[events.length - 1]).toMatchObject({ phase: 'failed', message: expect.stringContaining('spend cap was reached during prep'), spendUsd: expect.closeTo(0.42) });
    expect(events.filter((e) => e.type === 'error').length).toBe(1);
    expect(model.seen.length).toBe(1); // the second call of the session was never made
  });

  it('a stop during prep ends prep at its next model call, and no match begins', async () => {
    let s: Awaited<ReturnType<typeof service>>;
    let calls = 0;
    const slow: ModelAdapter = {
      async complete(_req: CompleteRequest): Promise<Completion> {
        calls++;
        if (calls === 2) expect((await call(`${s.url}/stop`, 'POST')).status).toBe(202);
        if (calls === 2) expect((await call(`${s.url}/stop`, 'POST')).status).toBe(202); // asking twice is fine
        return { content: [{ type: 'tool_use', id: `c${calls}`, name: 'list_designs', input: {} }], stop: 'tool_use', usage: { input: 10, output: 5 } };
      },
    };
    s = await service({ adapterFor: () => slow });
    await call(`${s.url}/match`, 'POST', { map: 'faultline', factions: [{ name: 'red', adapter: 'anthropic', model: 'm', apiKey: KEY, effort: 'low' }, SCRIPTED[1]] });
    const { events } = await stream(`${s.url}/events`);
    expect(calls).toBe(2);
    expect(events[events.length - 1]).toMatchObject({ phase: 'failed', message: 'the match was stopped before it began' });
    expect(s.logs.filter((l) => l.includes('stop requested')).length).toBe(1);
  });

  it('warns when prep is cut short but some of it worked, and plays on; an agent that breaks is reported without its text', async () => {
    let calls = 0;
    const flaky: ModelAdapter = {
      async complete(): Promise<Completion> {
        calls++;
        if (calls === 2) throw new Error(`upstream fell over while holding ${KEY}`);
        return { content: calls === 1 ? [{ type: 'tool_use', id: 'c1', name: 'list_designs', input: {} }] : [{ type: 'text', text: 'ok' }], stop: 'end', usage: { input: 10, output: 5 } };
      },
    };
    const s = await service({ adapterFor: () => flaky });
    await call(`${s.url}/match`, 'POST', { map: 'faultline', rules: { tickCap: 100 }, factions: [{ name: 'red', adapter: 'openai', model: 'm', apiKey: KEY }, SCRIPTED[1]] });
    const { events, raw } = await stream(`${s.url}/events`);
    expect(events.find((e) => e.type === 'error')).toMatchObject({ fatal: false, message: expect.stringMatching(/prep was cut short.*holding \[key\]/) });
    expect(events[events.length - 1]).toMatchObject({ phase: 'done', result: { ticks: 100 } });
    expect(raw).not.toContain(KEY);
    // After the match the runner holds the key nowhere: a late call through its adapter is refused.
    await expect((s.runner as any).meters[0].complete({})).rejects.toThrow(/over/);
    expect(JSON.stringify((s.runner as any).match)).not.toContain(KEY);

    const broken = await service({ adapterFor: () => { throw new Error(`cannot build an adapter with ${KEY}`); } });
    const r = await call(`${broken.url}/match`, 'POST', { map: 'faultline', factions: [{ name: 'red', adapter: 'openai', model: 'm', apiKey: KEY }, SCRIPTED[1]] });
    expect([r.status, r.json]).toEqual([500, { error: 'internal error' }]);
  });
});

describe('npm run serve', () => {
  it('takes its port from the environment', async () => {
    const logs: string[] = [];
    const server = await main({ PORT: '0', HOST: '127.0.0.1', RUNNER_ALLOW_PRIVATE: '1' }, (l) => logs.push(l));
    closers.push(() => server.close());
    const port = Number(/port (\d+)/.exec(logs[0])![1]);
    expect(logs[0]).toContain('RUNNER_ALLOW_PRIVATE');
    expect((await call(`http://127.0.0.1:${port}/health`)).json.ok).toBe(true);
    await expect(main({ PORT: 'eighty' }, () => {})).rejects.toThrow(/PORT/);
  });
});
