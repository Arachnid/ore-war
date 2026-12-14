import { describe, expect, it } from 'vitest';
import { smoke, SMOKE_MATCH } from '../scripts/smoke-hosted';

type Handler = (url: string, init?: RequestInit) => Response | undefined;

/** A stand-in site: pages answer 200, and `routes` answer the rest in order of registration. */
function site(routes: Handler[]) {
  const calls: string[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method ?? 'GET'} ${url.replace('https://s.test', '')}`);
    for (const h of routes) { const r = h(url, init); if (r) return r; }
    if (/\/(matches)?$/.test(url)) return new Response('<html>', { status: 200 });
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
  return { f, calls };
}
const json = (v: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...headers } });
const info = (status: string, extra: object = {}) => ({ id: 'abc', status, ticks: 3000, replayUrl: '/api/matches/abc/replay', error: null, ...extra });
const gzip = () => new Response(new Uint8Array([0x1f, 0x8b, 8, 0]), { status: 200 });
const quiet = { log: () => {}, sleep: async () => {} };

describe('smoke test of a deployed site', () => {
  it('passes when the pages answer and a scripted match plays to the end with a replay', async () => {
    const states = ['starting', 'running', 'done'];
    let created: unknown;
    const { f, calls } = site([
      (u, i) => (u.endsWith('/api/matches') && i?.method === 'POST' ? (created = JSON.parse(String(i.body)), json({ id: 'abc', watchUrl: '/m/abc', stopToken: 't' }, 201)) : undefined),
      (u) => (u.endsWith('/api/matches/abc') ? json(info(states.shift()!)) : undefined),
      (u) => (u.endsWith('/api/matches/abc/replay') ? gzip() : undefined),
    ]);
    const r = await smoke('https://s.test/', { fetch: f, ...quiet });
    expect(r).toMatchObject({ id: 'abc', ticks: 3000 });
    expect(created).toEqual(SMOKE_MATCH);
    expect(SMOKE_MATCH.public).toBe(false);
    expect(SMOKE_MATCH.factions.every((x) => x.adapter === 'scripted')).toBe(true);
    expect(calls.filter((c) => c === 'GET /api/matches/abc')).toHaveLength(3);
  });

  it('fails when a page does not answer', async () => {
    const { f } = site([(u) => (u.endsWith('/matches') ? new Response('', { status: 500 }) : undefined)]);
    await expect(smoke('https://s.test', { fetch: f, ...quiet })).rejects.toThrow('GET /matches answered 500');
  });

  it('tries the create again while the runner is busy or rolling out, then gives up', async () => {
    let posts = 0;
    const { f } = site([(u, i) => (i?.method === 'POST' ? (posts++, json({ error: 'busy' }, 503, { 'retry-after': '60' })) : undefined)]);
    const waits: number[] = [];
    await expect(smoke('https://s.test', { fetch: f, log: () => {}, sleep: async (ms) => { waits.push(ms); }, createRetries: 2 }))
      .rejects.toThrow('answered 503: {"error":"busy"}');
    expect(posts).toBe(3);
    expect(waits).toEqual([60_000, 60_000]);
  });

  it('does not retry a refused request', async () => {
    let posts = 0;
    const { f } = site([(u, i) => (i?.method === 'POST' ? (posts++, json({ error: 'map: unknown' }, 400)) : undefined)]);
    await expect(smoke('https://s.test', { fetch: f, ...quiet })).rejects.toThrow('answered 400');
    expect(posts).toBe(1);
  });

  it('fails with the reason a match failed', async () => {
    const { f } = site([
      (u, i) => (i?.method === 'POST' ? json({ id: 'abc', watchUrl: '/m/abc', stopToken: 't' }, 201) : undefined),
      (u) => (u.endsWith('/api/matches/abc') ? json(info('failed', { error: 'the runner did not start' })) : undefined),
    ]);
    await expect(smoke('https://s.test', { fetch: f, ...quiet })).rejects.toThrow('failed: the runner did not start');
  });

  it('fails when the match takes too long', async () => {
    const { f } = site([
      (u, i) => (i?.method === 'POST' ? json({ id: 'abc', watchUrl: '/m/abc', stopToken: 't' }, 201) : undefined),
      (u) => (u.endsWith('/api/matches/abc') ? json(info('running', { ticks: 12 })) : undefined),
    ]);
    await expect(smoke('https://s.test', { fetch: f, ...quiet, matchTimeoutMs: 20_000, pollMs: 5_000 }))
      .rejects.toThrow('still running at tick 12 after 20 s');
  });

  it('fails when the match ends without ticks or a usable replay', async () => {
    const make = (extra: object, replay?: Response) => site([
      (u, i) => (i?.method === 'POST' ? json({ id: 'abc', watchUrl: '/m/abc', stopToken: 't' }, 201) : undefined),
      (u) => (u.endsWith('/api/matches/abc') ? json(info('done', extra)) : undefined),
      (u) => (u.endsWith('/replay') ? replay ?? gzip() : undefined),
    ]).f;
    await expect(smoke('https://s.test', { fetch: make({ ticks: 0 }), ...quiet })).rejects.toThrow('ended at tick 0');
    await expect(smoke('https://s.test', { fetch: make({ replayUrl: null }), ...quiet })).rejects.toThrow('has no replay');
    await expect(smoke('https://s.test', { fetch: make({}, new Response('', { status: 404 })), ...quiet })).rejects.toThrow('replay answered 404');
    await expect(smoke('https://s.test', { fetch: make({}, new Response('{}', { status: 200 })), ...quiet })).rejects.toThrow('not gzip');
  });
});
