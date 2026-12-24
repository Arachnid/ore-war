import { afterEach, describe, expect, it } from 'vitest';
import type { Fixture, FixturesPage, MatchInfo, QueuedMatchResponse } from '../../src/server/api';
import type { Env } from '../src/env';
import { accessGate } from '../src/admin';
import { HARNESS } from '../../src/config';
import { matchSpanMs } from '../src/busy';
import { beforeMatchMs } from '../src/room';
import { limitsOf } from '../src/env';
import { MAX_AHEAD_MS } from '../src/fixtures';
import { runFixtures } from '../src/worker';
import { BUSY_BOXES, RELEASED, RELEASED_WHILE } from './worker';
import { BASE, E, accessToken, app, asAdmin, cleanUp, create, created, fake, get, info, matchBody, play, playedBy, post } from './helpers';

afterEach(async () => { BUSY_BOXES.clear(); await cleanUp(); });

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
async function cron(now = Date.now(), turns?: Parameters<typeof runFixtures>[2]): ReturnType<typeof runFixtures> {
  const ran = await runFixtures(ENV, now, turns);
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
    await create(playedBy('anthropic/claude-one')); await create(playedBy('anthropic/claude-two')); // the test server runs two at once
    const first = await schedule(now - 2000), second = await schedule(now - 1000, scripted());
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

describe('one match at a time per model', () => {
  // The test server's limits: the wall clock, the stop grace, a new player's setup turn and the debrief, and boot slack.
  const span = matchSpanMs(limitsOf(ENV), matchBody() as never);
  const refusal = async (response: Response): Promise<[number, string]> => [response.status, ((await response.json()) as { error: string }).error];

  it('holds a fixture for the match, the setup turn and the debrief', () => {
    const limits = limitsOf(ENV);
    expect(span).toBe(limits.wallClockMs + limits.stopGraceMs + HARNESS.devbox.setupMs + HARNESS.devbox.debriefMs + 300_000);
    expect(matchSpanMs(limits, scripted() as never)).toBe(limits.wallClockMs + limits.stopGraceMs + 300_000);
  });

  it('takes fixtures that share a model at any times: they do not book ahead', async () => {
    const now = Date.now();
    const first = await schedule(now + 3_600_000, matchBody());
    const second = await schedule(now + 3_600_000 + 60_000, matchBody());
    await schedule(now + 3_600_000, matchBody());
    expect((await list()).map((f) => f.id)).toEqual(expect.arrayContaining([first.id, second.id]));
  });

  it('queues a match started now whose model is playing, and starts it by itself once that match is over', async () => {
    const live = await create();
    const response = await post('/api/admin/matches', matchBody({ factions: [{ name: 'Red', adapter: 'scripted' }, { name: 'Blue', adapter: 'devbox', model: 'anthropic/claude-test' }] }));
    expect(response.status).toBe(202);
    const { queued, why } = (await response.json()) as QueuedMatchResponse;
    expect(why).toMatch(new RegExp(`^waiting for anthropic/claude-test to finish match ${live.id} \\(started .+ UTC; with its debrief it may hold the dev box until .+ UTC\\); one model plays one match at a time$`));
    expect(queued).toMatchObject({ status: 'scheduled', error: why, matchId: null });
    expect(queued.runAt).toBeLessThanOrEqual(Date.now());
    // Scheduling one for any time is fine too.
    await schedule(Date.now() + 60_000, matchBody());
    expect(await cron()).toEqual({ started: [], failed: [], waiting: 1 });
    expect((await list()).find((f) => f.id === queued.id)).toMatchObject({ status: 'scheduled', matchId: null });
    await play(live.id);
    expect(await cron()).toEqual({ started: [queued.id], failed: [], waiting: 0 });
    expect((await list()).find((f) => f.id === queued.id)).toMatchObject({ status: 'started', error: null });
  });

  it('keeps a model whose match has run past its span (paused for a provider outage) from starting another', async () => {
    const now = Date.now();
    const live = await create();
    await E.DB.prepare('UPDATE matches SET created = ? WHERE id = ?').bind(now - span - 60_000, live.id).run();
    expect((await post('/api/admin/matches', matchBody())).status).toBe(202);
    await play(live.id);
  });

  it('starts a match now even when its model has a fixture later: that fixture waits its turn', async () => {
    await schedule(Date.now() + 1_800_000, matchBody());
    const response = await post('/api/admin/matches', matchBody());
    expect(response.status).toBe(201);
    created.push(((await response.json()) as { id: string }).id);
  });

  it('plays each model\'s queued matches in the order they were asked for, and lets matches of other models past', async () => {
    const live = await create();
    const ask = async (body: Record<string, unknown>): Promise<Fixture> => {
      const response = await post('/api/admin/matches', body);
      expect(response.status).toBe(202);
      return ((await response.json()) as QueuedMatchResponse).queued;
    };
    // test v other waits for test; other v third waits behind it (other is queued there first); fourth plays now.
    const one = await ask(matchBody({ factions: [{ name: 'Red', adapter: 'devbox', model: 'anthropic/claude-test' }, { name: 'Blue', adapter: 'devbox', model: 'anthropic/claude-other' }] }));
    const two = await ask(matchBody({ factions: [{ name: 'Red', adapter: 'devbox', model: 'anthropic/claude-other' }, { name: 'Blue', adapter: 'scripted' }] }));
    expect(two.error).toBe(`waiting behind fixture ${one.id} (due ${new Date(one.runAt).toISOString().slice(0, 16).replace('T', ' ')} UTC), queued earlier for anthropic/claude-other; one model plays one match at a time`);
    const three = await ask(matchBody()); // test again: behind one
    expect(await cron()).toEqual({ started: [], failed: [], waiting: 3 });
    expect((await list()).find((f) => f.id === two.id)?.error).toBe(`waiting behind fixture ${one.id}, queued earlier for anthropic/claude-other; one model plays one match at a time`);
    const fourth = await post('/api/admin/matches', matchBody(playedBy('anthropic/claude-fourth')));
    expect(fourth.status).toBe(201);
    const fourthId = ((await fourth.json()) as { id: string }).id;
    created.push(fourthId);
    await play(fourthId);
    await play(live.id);
    // One starts; two and three each wait for it now, in turn.
    expect(await cron()).toEqual({ started: [one.id], failed: [], waiting: 2 });
    const oneMatch = (await list()).find((f) => f.id === one.id)!.matchId!;
    await play(oneMatch);
    expect(await cron()).toEqual({ started: [two.id, three.id], failed: [], waiting: 0 });
  });

  it('keeps fixtures queued while their model\'s box is still finishing a match the rows call over, and plays them one at a time', async () => {
    // 2026-12-24: GLM's last match had left 'running' while its box was still saving; the four fixtures queued behind it
    // were all tried in one run, each box refused as busy, and each was marked failed.
    const now = Date.now();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await schedule(now - 3000 + i, matchBody())).id);
    BUSY_BOXES.set('player:anthropic-claude-test', 'lro8e0hb6rk9hrld');
    expect(await cron(now)).toEqual({ started: [], failed: [], waiting: 3 });
    const rows = await list();
    expect(rows.find((f) => f.id === ids[0])).toMatchObject({ status: 'scheduled', matchId: null, error: 'a dev box is still busy: it is playing match lro8e0hb6rk9hrld' });
    for (const id of ids.slice(1)) expect(rows.find((f) => f.id === id)).toMatchObject({ status: 'scheduled', matchId: null, error: `waiting behind fixture ${ids[0]}, queued earlier for anthropic/claude-test; one model plays one match at a time` });
    // The refused start left no match behind, failed or otherwise.
    expect((await E.DB.prepare('SELECT COUNT(*) AS n FROM matches').first<{ n: number }>())!.n).toBe(0);
    // Free again: the first starts, and the others wait for it, in turn.
    BUSY_BOXES.clear();
    expect(await cron(now)).toEqual({ started: [ids[0]], failed: [], waiting: 2 });
    expect((await list()).find((f) => f.id === ids[1])?.error).toBe(`waiting behind fixture ${ids[0]}, queued earlier for anthropic/claude-test; one model plays one match at a time`);
    await play((await list()).find((f) => f.id === ids[0])!.matchId!);
    expect(await cron(now)).toEqual({ started: [ids[1]], failed: [], waiting: 1 });
  });

  it('frees a finished match\'s boxes before its row stops holding them', async () => {
    const live = await create();
    await play(live.id);
    expect(RELEASED_WHILE.get(live.id)).toBe('running');
  });

  it('queues a match started now when its model\'s box is still busy, though no match row holds it', async () => {
    BUSY_BOXES.set('player:anthropic-claude-test', 'lro8e0hb6rk9hrld');
    const response = await post('/api/admin/matches', matchBody());
    expect(response.status).toBe(202);
    const { queued, why } = (await response.json()) as QueuedMatchResponse;
    expect(why).toBe('a dev box is still busy: it is playing match lro8e0hb6rk9hrld');
    expect(queued).toMatchObject({ status: 'scheduled', matchId: null });
    expect((await E.DB.prepare('SELECT COUNT(*) AS n FROM matches').first<{ n: number }>())!.n).toBe(0);
  });

  it('frees the other player\'s box when one player\'s box is busy', async () => {
    BUSY_BOXES.set('player:anthropic-claude-other', 'lro8e0hb6rk9hrld');
    RELEASED.length = 0;
    const fixture = await schedule(Date.now() - 1000, matchBody({ factions: [{ name: 'Red', adapter: 'devbox', model: 'anthropic/claude-test' }, { name: 'Blue', adapter: 'devbox', model: 'anthropic/claude-other' }] }));
    expect(await cron()).toEqual({ started: [], failed: [], waiting: 1 });
    expect((await list()).find((f) => f.id === fixture.id)).toMatchObject({ status: 'scheduled' });
    expect(RELEASED.some((r) => r.startsWith('player:anthropic-claude-test '))).toBe(true);
  });

  it('makes a due fixture wait while its model is still in a match that ran late, and lets the others start', async () => {
    const now = Date.now();
    const blocked = await schedule(now - 2000, matchBody());
    const other = await schedule(now - 1000, matchBody(playedBy('anthropic/claude-other')));
    // A match that started after the fixture was scheduled, as one that ran late would still be going.
    const late = await create({ factions: [{ name: 'Red', adapter: 'scripted' }, { name: 'Blue', adapter: 'scripted' }] });
    await E.DB.prepare('UPDATE matches SET factions = ? WHERE id = ?').bind(JSON.stringify([{ name: 'Red', adapter: 'devbox', model: 'anthropic/claude-test', place: null }]), late.id).run();
    expect(await cron(now)).toEqual({ started: [other.id], failed: [], waiting: 1 });
    expect((await list()).find((f) => f.id === blocked.id)).toMatchObject({ status: 'scheduled', matchId: null });
    await play(late.id);
    expect(await cron(now)).toEqual({ started: [blocked.id], failed: [], waiting: 0 });
  });
});

describe('starting early for setup and update turns', () => {
  const lead = beforeMatchMs();
  /** Stands in for the boxes: these models' players would begin with a setup or update turn. */
  const behind = (...models: string[]) => async (m: { factions: { model?: string }[] }) => m.factions.some((f) => models.includes(f.model ?? ''));
  const matchOf = async (id: string) => (await list()).find((f) => f.id === id)!;

  it('starts a fixture coming up whose player needs a turn now, and the match waits for its time', async () => {
    const now = Date.now();
    const soon = await schedule(now + lead - 60_000, matchBody());
    const ready = await schedule(now + 120_000, matchBody(playedBy('anthropic/claude-ready')));
    const plain = await schedule(now + 120_000, scripted());
    const later = await schedule(now + lead + 60_000, matchBody(playedBy('anthropic/claude-later')));
    expect(await cron(now, behind('anthropic/claude-test', 'anthropic/claude-later'))).toEqual({ started: [soon.id], failed: [], waiting: 0, early: [soon.id] });
    const started = await matchOf(soon.id);
    expect(started).toMatchObject({ status: 'started', error: null });
    expect((await fake(started.matchId!).look()).request).toMatchObject({ startAt: soon.runAt });
    // One whose players are ready, a scripted one, and one further off than the longest turn wait for their times.
    for (const f of [ready, plain, later]) expect(await matchOf(f.id)).toMatchObject({ status: 'scheduled', matchId: null, error: null });
    // Without the boxes' answer (or with none needed), nothing starts early.
    expect(await cron(now)).toEqual({ started: [], failed: [], waiting: 0 });
    // A fixture that is due starts as before, with no start time to wait for.
    await play(started.matchId!); // the test server runs two at once
    // The two share a time, so they start in the order of their (random) ids.
    expect(await cron(now + 121_000)).toEqual({ started: [ready.id, plain.id].sort(), failed: [], waiting: 0 });
    expect((await fake((await matchOf(ready.id)).matchId!).look()).request).not.toHaveProperty('startAt');
  });

  it('never lets a fixture jump ahead of an earlier one for the same model', async () => {
    const now = Date.now();
    const first = await schedule(now + 120_000, matchBody({ factions: [{ name: 'Red', adapter: 'devbox', model: 'anthropic/claude-test' }, { name: 'Blue', adapter: 'scripted' }] }));
    const second = await schedule(now + 240_000, matchBody({ factions: [{ name: 'Red', adapter: 'devbox', model: 'anthropic/claude-test' }, { name: 'Blue', adapter: 'devbox', model: 'anthropic/claude-new' }] }));
    const other = await schedule(now + 240_000, matchBody(playedBy('anthropic/claude-other')));
    // Only claude-new and claude-other need a turn: the second waits behind the first, which needs none; the other goes.
    expect(await cron(now, behind('anthropic/claude-new', 'anthropic/claude-other'))).toEqual({ started: [other.id], failed: [], waiting: 0, early: [other.id] });
    expect(await matchOf(first.id)).toMatchObject({ status: 'scheduled', error: null });
    expect(await matchOf(second.id)).toMatchObject({ status: 'scheduled', error: null });
  });

  it('leaves a fixture for its time while its model is still playing or every slot is taken', async () => {
    const now = Date.now();
    const live = await create();
    const busy = await schedule(now + 120_000, matchBody());
    expect(await cron(now, behind('anthropic/claude-test'))).toEqual({ started: [], failed: [], waiting: 0 });
    expect(await matchOf(busy.id)).toMatchObject({ status: 'scheduled', matchId: null, error: null });
    await play(live.id);
    await create(playedBy('anthropic/claude-one')); await create(playedBy('anthropic/claude-two')); // the test server runs two at once
    expect(await cron(now, behind('anthropic/claude-test'))).toEqual({ started: [], failed: [], waiting: 0 });
    expect(await matchOf(busy.id)).toMatchObject({ status: 'scheduled', matchId: null, error: null });
  });
});
