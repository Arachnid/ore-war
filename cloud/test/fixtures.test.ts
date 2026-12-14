import { afterEach, describe, expect, it } from 'vitest';
import type { Fixture, FixturesPage, MatchInfo } from '../../src/server/api';
import type { Env } from '../src/env';
import { accessGate } from '../src/admin';
import { MAX_AHEAD_MS } from '../src/fixtures';
import { runFixtures } from '../src/worker';
import { BASE, E, accessToken, app, asAdmin, cleanUp, create, created, fake, get, info, matchBody } from './helpers';

afterEach(cleanUp);

const ENV = E as unknown as Env;
const call = async (method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<Response> =>
  app.fetch(new Request(`${BASE}${path}`, { method, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': 'application/json', ...(headers ?? await asAdmin()) } }));
const scripted = (over: Record<string, unknown> = {}) => matchBody({ factions: [{ name: 'Red', adapter: 'scripted' }, { name: 'Blue', adapter: 'scripted' }], ...over });
async function schedule(runAt: number, match: Record<string, unknown> = scripted()): Promise<Fixture> {
  const response = await call('POST', '/api/admin/fixtures', { runAt, match });
  if (response.status !== 201) throw new Error(`schedule: ${response.status} ${await response.text()}`);
  return (await response.json()) as Fixture;
}
const list = async (path = '/api/admin/fixtures'): Promise<Fixture[]> => ((await (await call('GET', path)).json()) as FixturesPage).fixtures;
/** Runs the cron once and remembers the matches it started, so the clean-up ends them. */
async function cron(now = Date.now()): ReturnType<typeof runFixtures> {
  const ran = await runFixtures(ENV, now);
  for (const f of await list()) if (f.matchId && !created.includes(f.matchId)) created.push(f.matchId);
  return ran;
}

describe('the admin gate (Cloudflare Access)', () => {
  const paths = [['GET', '/api/admin/fixtures'], ['POST', '/api/admin/fixtures'], ['DELETE', '/api/admin/fixtures/aaaaaaaaaaaaaaaa']] as const;
  const with_ = (token: string) => ({ 'cf-access-jwt-assertion': token });

  it('refuses every admin call that Access did not sign in', async () => {
    for (const [method, path] of paths) {
      const none = await call(method, path, undefined, {});
      expect(none.status).toBe(401);
      expect(await none.json()).toEqual({ error: 'sign in through Cloudflare Access to use the admin interface' });
    }
    // The old access code opens nothing here, and neither does a token in the cookie alone.
    expect((await call('GET', '/api/admin/fixtures', undefined, { authorization: 'Bearer an-old-access-code-0123' })).status).toBe(401);
    expect((await call('GET', '/api/admin/fixtures', undefined, { cookie: `CF_Authorization=${await accessToken()}` })).status).toBe(401);
    expect((await call('GET', '/api/admin/fixtures')).status).toBe(200);
  });

  it('refuses a token that is forged, for another application, from another team, expired or not a token', async () => {
    const other = (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const good = await accessToken();
    const [head, body, signature] = good.split('.');
    const swapped = `${head}.${btoa(JSON.stringify({ ...JSON.parse(atob(body.replace(/-/g, '+').replace(/_/g, '/'))), email: 'someone@else.example' })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}.${signature}`;
    const unsigned = `${btoa(JSON.stringify({ alg: 'none' })).replace(/=+$/, '')}.${body}.`;
    const bad = [
      await accessToken({}, other.privateKey), await accessToken({ aud: ['another-application'] }), await accessToken({ iss: 'https://evil-team.cloudflareaccess.com' }),
      await accessToken({ exp: Math.floor(Date.now() / 1000) - 3600 }), swapped, unsigned, 'not.a.token', 'x',
    ];
    for (const token of bad) {
      const response = await call('GET', '/api/admin/fixtures', undefined, with_(token));
      expect(response.status, token.slice(0, 40)).toBe(401);
      expect(await response.json()).toEqual({ error: 'the Cloudflare Access sign-in is not valid for the admin interface; sign in again' });
    }
    expect((await call('GET', '/api/admin/fixtures', undefined, with_(good))).status).toBe(200);
  });

  it('names the admin by email, or a service token by its client id', async () => {
    const request = async (claims?: Record<string, unknown>) => new Request(`${BASE}/api/admin/fixtures`, { headers: with_(await accessToken(claims)) });
    expect(await accessGate(await request(), ENV)).toEqual({ email: 'admin@example.com' });
    expect(await accessGate(await request({ email: undefined, common_name: 'abc123.access', sub: '' }), ENV)).toEqual({ email: 'abc123.access' });
  });

  it('refuses everyone on a server where Access is not set up', async () => {
    const request = new Request(`${BASE}/api/admin/fixtures`, { headers: await asAdmin() });
    const off = { status: 403, error: 'the admin interface is switched off on this server (Cloudflare Access is not set up)' };
    expect(await accessGate(request, { ACCESS_TEAM_DOMAIN: undefined, ACCESS_AUD: 'test-audience-tag' })).toEqual(off);
    expect(await accessGate(request, { ACCESS_TEAM_DOMAIN: 'https://test-team.cloudflareaccess.com', ACCESS_AUD: '' })).toEqual(off);
    expect(await accessGate(request, { ACCESS_TEAM_DOMAIN: 'http://test-team.cloudflareaccess.com', ACCESS_AUD: 'test-audience-tag' })).toEqual(off);
    expect(await accessGate(request, { ACCESS_TEAM_DOMAIN: 'https://test-team.cloudflareaccess.com/', ACCESS_AUD: 'test-audience-tag' })).toEqual({ email: 'admin@example.com' });
  });
});

describe('scheduling', () => {
  it('queues a match, lists it soonest first, and shows the public ones to anyone', async () => {
    const now = Date.now();
    const later = await schedule(now + 7_200_000, scripted({ rules: { tickCap: 200 }, commentary: { model: 'anthropic/claude-test' } }));
    const sooner = await schedule(now + 3_600_000, matchBody());
    const hidden = await schedule(now + 5_000_000, scripted({ public: false }));
    expect(later).toMatchObject({
      status: 'scheduled', runAt: now + 7_200_000, map: 'faultline', tickCap: 200, commentary: 'anthropic/claude-test', public: true, matchId: null, error: null,
      factions: [{ name: 'Red', adapter: 'scripted', model: null }, { name: 'Blue', adapter: 'scripted', model: null }],
    });
    expect(later.id).toMatch(/^[a-z0-9]{16}$/);
    expect(later.created).toBeGreaterThanOrEqual(now);
    expect(sooner.factions[0]).toEqual({ name: 'Red', adapter: 'devbox', model: 'anthropic/claude-test' });
    expect((await list()).map((f) => f.id)).toEqual([sooner.id, hidden.id, later.id]);
    const open = await get('/api/fixtures');
    expect(open.status).toBe(200);
    expect(((await open.json()) as FixturesPage).fixtures.map((f) => f.id)).toEqual([sooner.id, later.id]);
    // Nothing has started: the time has not come.
    expect(await cron(now)).toEqual({ started: [], failed: [], waiting: 0 });
  });

  it('refuses a body it cannot use, with the match checked as POST /api/matches checks it', async () => {
    const now = Date.now();
    const bad = async (body: unknown): Promise<[number, string]> => {
      const response = await call('POST', '/api/admin/fixtures', body);
      return [response.status, ((await response.json()) as { error: string }).error];
    };
    expect(await bad('nope')).toEqual([400, 'the body is not JSON']);
    expect(await bad([])).toEqual([400, 'the body must be a JSON object']);
    expect(await bad({ match: scripted() })).toEqual([400, 'runAt: must be a time in milliseconds since 1970']);
    expect(await bad({ runAt: '2027-01-01', match: scripted() })).toEqual([400, 'runAt: must be a time in milliseconds since 1970']);
    expect(await bad({ runAt: now + MAX_AHEAD_MS + 60_000, match: scripted() })).toEqual([400, 'runAt: at most 90 days ahead']);
    expect(await bad({ runAt: now, match: scripted(), rated: true })).toEqual([400, 'fixture: unknown field "rated"']);
    expect(await bad({ runAt: now })).toEqual([400, 'match: the match to play, as POST /api/matches takes it']);
    expect(await bad({ runAt: now, match: scripted({ factions: [{ name: 'Red', adapter: 'scripted' }] }) })).toEqual([400, 'factions: must be a list of 2 to 8']);
    expect(await bad({ runAt: now, match: scripted({ apiKey: 'sk-nope' }) })).toEqual([400, 'match: unknown field "apiKey"']);
    expect((await call('POST', '/api/admin/fixtures', { runAt: now, match: scripted({ budgets: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`b${'x'.repeat(30)}${i}`, 100_000 + i])), factions: Array.from({ length: 8 }, (_, i) => ({ name: `${'F'.repeat(38)}${i}`, adapter: 'devbox', model: `anthropic/${'m'.repeat(100)}` })) }) })).status).toBe(201);
    expect((await call('POST', '/api/admin/fixtures', `{"runAt":1,"match":"${'x'.repeat(5000)}"}`)).status).toBe(413);
    expect((await call('PUT', '/api/admin/fixtures', {})).status).toBe(405);
    expect((await call('POST', '/api/fixtures', {})).status).toBe(405);
    expect((await call('GET', '/api/admin/fixtures/aaaaaaaaaaaaaaaa')).status).toBe(405);
    expect((await call('GET', '/api/admin/nothing')).status).toBe(404);
    expect(await list()).toHaveLength(1);
  });

  it('cancels one that has not started, once', async () => {
    const fixture = await schedule(Date.now() - 1000);
    expect((await call('DELETE', `/api/admin/fixtures/${fixture.id}`)).status).toBe(204);
    const again = await call('DELETE', `/api/admin/fixtures/${fixture.id}`);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: 'this fixture is cancelled, not scheduled' });
    expect((await call('DELETE', '/api/admin/fixtures/aaaaaaaaaaaaaaaa')).status).toBe(404);
    expect((await call('DELETE', '/api/admin/fixtures/NOT-AN-ID')).status).toBe(404);
    expect(await cron()).toEqual({ started: [], failed: [], waiting: 0 });
    expect(await list()).toMatchObject([{ id: fixture.id, status: 'cancelled', matchId: null }]);
    expect(((await (await get('/api/fixtures')).json()) as FixturesPage).fixtures).toEqual([]);
  });
});

describe('the cron run', () => {
  it('starts a due fixture as a match with its request, and leaves later ones', async () => {
    const now = Date.now();
    const due = await schedule(now - 60_000, scripted({ seed: 11, rules: { tickCap: 250 }, spendCapUsd: 2 }));
    const later = await schedule(now + 60_000);
    expect(await cron(now)).toEqual({ started: [due.id], failed: [], waiting: 0 });
    const [after] = (await list()).filter((f) => f.id === due.id);
    expect(after).toMatchObject({ status: 'started', error: null });
    expect(after.matchId).toMatch(/^[a-z0-9]{16}$/);
    const match: MatchInfo = await info(after.matchId!);
    expect(match).toMatchObject({ map: 'faultline', seed: 11, tickCap: 250, public: true });
    expect((await fake(after.matchId!).look()).request).toMatchObject({ map: 'faultline', seed: 11, rules: { tickCap: 250 }, spendCapUsd: 2 });
    // A second run does not start it again; the later one starts when its time comes.
    expect(await cron(now)).toEqual({ started: [], failed: [], waiting: 0 });
    expect(await cron(now + 61_000)).toEqual({ started: [later.id], failed: [], waiting: 0 });
    expect((await list()).map((f) => f.status)).toEqual(['started', 'started']);
  });

  it('a fixture on "random-2p" plays a random map picked when it starts, each with its own seed', async () => {
    const now = Date.now();
    const one = await schedule(now - 2000, scripted({ map: 'random-2p' })), two = await schedule(now - 1000, scripted({ map: 'random-2p-mirror' }));
    expect(await cron(now)).toEqual({ started: [one.id, two.id], failed: [], waiting: 0 });
    const ids = (await list()).map((f) => f.matchId!);
    const maps = await Promise.all(ids.map(async (id) => String((await fake(id).look())?.request?.map)));
    expect(maps.some((m) => /^random-2p-\d+$/.test(m))).toBe(true);
    expect(maps.some((m) => /^random-2p-\d+-mirror$/.test(m))).toBe(true);
  });

  it('makes a due fixture wait while every slot is taken, in order', async () => {
    const now = Date.now();
    await create(); await create(); // the test server runs two at once
    const first = await schedule(now - 2000), second = await schedule(now - 1000);
    expect(await cron(now)).toEqual({ started: [], failed: [], waiting: 2 });
    expect((await list()).map((f) => [f.id, f.status])).toEqual([[first.id, 'scheduled'], [second.id, 'scheduled']]);
    await fake(created[0]).crash();
    await expect.poll(async () => (await info(created[0])).status).toBe('failed');
    expect(await cron(now)).toEqual({ started: [first.id], failed: [], waiting: 1 });
  });

  it('marks a fixture the runner refuses as failed, with the reason, and goes on to the next', async () => {
    const now = Date.now();
    const refused = await schedule(now - 2000, scripted({ map: 'no-such-map' }));
    const broken = await schedule(now - 1500, scripted({ map: 'runner-down' }));
    const fine = await schedule(now - 1000);
    const ran = await cron(now);
    expect(ran).toEqual({ started: [fine.id], failed: [refused.id, broken.id], waiting: 0 });
    const after = await list();
    expect(after.find((f) => f.id === refused.id)).toMatchObject({ status: 'failed', matchId: null });
    expect(after.find((f) => f.id === refused.id)!.error).toBeTruthy();
    expect(after.find((f) => f.id === broken.id)!.error).toContain('the runner did not start');
  });

  it('fails a fixture whose request the limits no longer allow, and one a dead run left half started', async () => {
    const now = Date.now();
    const big = await schedule(now - 1000, scripted({ rules: { tickCap: 9000 } }));
    const stuck = await schedule(now - 1000);
    await E.DB.prepare("UPDATE fixtures SET status = 'starting', claimed = ? WHERE id = ?").bind(now - 700_000, stuck.id).run();
    const fresh = await schedule(now - 500);
    await E.DB.prepare("UPDATE fixtures SET status = 'starting', claimed = ? WHERE id = ?").bind(now - 5000, fresh.id).run();
    expect(await runFixtures({ ...ENV, MAX_TICK_CAP: '500' }, now)).toEqual({ started: [], failed: [big.id], waiting: 0 });
    const after = await list();
    expect(after.find((f) => f.id === big.id)).toMatchObject({ status: 'failed', error: 'rules.tickCap: at most 500' });
    expect(after.find((f) => f.id === stuck.id)).toMatchObject({ status: 'failed', error: 'the start was interrupted' });
    expect(after.find((f) => f.id === fresh.id)).toMatchObject({ status: 'starting' }); // another run may still be at it
  });
});
