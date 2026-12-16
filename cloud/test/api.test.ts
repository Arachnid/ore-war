import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import type { GalleryPage as GalleryResponse, MatchInfo } from '../../src/server/api';
import { BASE, accessToken, app, asAdmin, CLOSING, E, END, forgersKey, HEADER, MIDDLE, OPENING, SPEND, cleanUp, create, fake, get, info, matchBody, play, playedBy, post, push, roomOf, tick, until, watch } from './helpers';
import { TEST_COMMIT } from './worker';

afterEach(cleanUp);

const roomEvents = (id: string): Promise<number> => runInDurableObject(roomOf(id), (_room, state) => state.storage.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM events').one().n);
const stripSeq = (messages: Record<string, any>[]) => messages.map(({ seq: _seq, ...rest }) => rest);
const SCRIPTED = [{ name: 'Red', adapter: 'scripted' }, { name: 'Blue', adapter: 'scripted' }];

describe('a match from creation to the gallery', () => {
  it('starts the runner, relays lines in order, saves the replay and the result, and lists the match', async () => {
    const made = await create({ seed: 7 });
    expect(made.id).toMatch(/^[a-z0-9]{16}$/);
    expect(made.watchUrl).toBe(`/m/${made.id}`);
    expect('stopToken' in made).toBe(false); // only the admin stops a match

    // The runner got the whole request, with the server's default spend cap. It holds no key: the gateway pays.
    const seen = await fake(made.id).look();
    expect(seen.booted).toBe(true);
    expect(seen.request).toMatchObject({ map: 'faultline', seed: 7, rules: { tickCap: 300 }, spendCapUsd: 5 });
    // A model plays from its dev box: the runner is told where the box is, its door token and the setup to start from.
    expect(seen.request!.factions[0]).toMatchObject({ name: 'Red', adapter: 'devbox', model: 'anthropic/claude-test', box: { branch: `match/${made.id}`, commit: TEST_COMMIT, setup: { baseProgram: 'foreman' } } });
    expect('public' in seen.request!).toBe(false);

    expect((await info(made.id)).status).toBe('prep');
    const watcher = await watch(made.id);
    await push(made.id, OPENING);
    await until(() => watcher.messages.length, (n) => n === 4, 'the opening');
    expect(await info(made.id)).toMatchObject({ status: 'running', ticks: 0, tickCap: 300, replayUrl: `/api/matches/${made.id}/replay`, finished: null });

    await push(made.id, [...MIDDLE, ...CLOSING]);
    expect(await watcher.closed).toBe(1000);
    expect(stripSeq(watcher.messages)).toEqual([...OPENING, ...MIDDLE, ...CLOSING]);
    expect(watcher.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);

    // D1 and the status call.
    const done = await until(() => info(made.id), (m) => m.status === 'done', 'done');
    expect(done).toMatchObject({
      id: made.id, status: 'done', map: 'faultline', seed: 7, ticks: 120, tickCap: 300, spend: SPEND, public: true, error: null,
      replayUrl: `/api/matches/${made.id}/replay`,
      factions: [
        { name: 'Red', adapter: 'devbox', model: 'claude-test-20261201', place: 1 },
        { name: 'Blue', adapter: 'scripted', model: 'scripted', place: 0 },
      ],
    });
    expect(done.finished).toBeGreaterThanOrEqual(done.created);
    const row = await E.DB.prepare('SELECT * FROM matches WHERE id = ?').bind(made.id).first<Record<string, unknown>>();
    expect(row).toMatchObject({ status: 'done', ticks: 120, replay_key: `replays/${made.id}.replay.gz`, public: 1 });

    // R2, and the replay call.
    const object = await E.REPLAYS.get(`replays/${made.id}.replay.gz`);
    const saved = await object!.text();
    expect(saved).toContain('"k":"end"');
    expect(object!.customMetadata).toMatchObject({ complete: 'true' });
    const replay = await get(`/api/matches/${made.id}/replay`);
    expect(replay.status).toBe(200);
    expect(replay.headers.get('content-type')).toBe('application/gzip');
    expect(replay.headers.get('cache-control')).toContain('immutable');
    expect(new TextDecoder().decode(await replay.arrayBuffer())).toBe(saved);

    // The runner was shut down, and the gallery lists the match.
    await until(() => fake(made.id).look(), (s) => s.halted, 'the runner to be shut down');
    const gallery = (await (await get('/api/matches')).json()) as GalleryResponse;
    expect(gallery.matches.map((m) => m.id)).toEqual([made.id]);
    expect(gallery.cursor).toBeNull();
    expect(gallery.matches[0]).toMatchObject({ status: 'done', ticks: 120 });
    expect(gallery.running).toEqual([]);
    expect(JSON.stringify(gallery)).not.toContain('stop');
  });

  it('keeps a private match out of the gallery', async () => {
    const made = await create({ public: false });
    await play(made.id);
    expect((await info(made.id)).public).toBe(false);
    expect(((await (await get('/api/matches')).json()) as GalleryResponse).matches).toEqual([]);
  });

  it('serves the replay so far from the runner while the match is live', async () => {
    const made = await create();
    await push(made.id, OPENING);
    await until(() => info(made.id), (m) => m.status === 'running', 'running');
    const replay = await get(`/api/matches/${made.id}/replay`);
    expect(replay.status).toBe(200);
    expect(replay.headers.get('cache-control')).toBe('no-store');
    expect(new TextDecoder().decode(await replay.arrayBuffer())).toContain('"k":"header"');
  });

  it("lists each side's repository while the match is live, before its replay is saved", async () => {
    const made = await create();
    await push(made.id, OPENING);
    await until(() => info(made.id), (m) => m.status === 'running', 'running');
    const r = await get(`/api/matches/${made.id}/agents`);
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(((await r.json()) as { agents: unknown[] }).agents).toEqual([{ faction: 0, branch: `match/${made.id}`, start: TEST_COMMIT, commits: expect.any(Array) }]);
  });
});

describe('watching', () => {
  it('a late joiner gets every line so far and the latest status, then the live events', async () => {
    const made = await create();
    await push(made.id, [...OPENING, ...MIDDLE]);
    await until(() => info(made.id), (m) => m.ticks === 3, 'the middle');
    const late = await watch(made.id);
    // Both earlier statuses are superseded by the one at sequence 6; every lines event is there.
    await until(() => late.messages.length, (n) => n === 5, 'the catch-up');
    expect(late.messages.map((m) => [m.seq, m.type])).toEqual([[2, 'lines'], [4, 'lines'], [5, 'lines'], [6, 'status'], [7, 'lines']]);
    expect(late.messages[3]).toMatchObject({ phase: 'running', tick: 3 });
    await push(made.id, CLOSING);
    await late.closed;
    expect(late.messages.map((m) => m.seq)).toEqual([2, 4, 5, 6, 7, 8, 9]);
    const lines = late.messages.filter((m) => m.type === 'lines').flatMap((m) => m.lines);
    expect(lines).toEqual([HEADER, { k: 'design', id: 1, faction: 0, name: 'miner' }, tick(1), tick(2), tick(3), tick(4), tick(5), tick(120), END]);
  });

  it('relays what the agents are doing as they do it, keeps only the newest of each for a late joiner, and forgets it once the match is over', async () => {
    const made = await create();
    await push(made.id, OPENING);
    const live = await watch(made.id);
    await until(() => live.messages.length, (n) => n === 3, 'the opening'); // its lines and the newer status
    const at = (faction: number, text: string) => ({ type: 'activity', faction, tick: 2, state: 'working', since: 1, at: 2, commands: 0, budget: 12, steps: [{ kind: 'say', text }] });
    // Sequence 5 and 6 are Red's and Blue's; 7 replaces Red's (the runner sends a stand-in at 5 to anyone reading later).
    await push(made.id, [at(0, 'first'), at(1, 'blue'), at(0, 'second'), { type: 'activity', faction: 0, stale: true }]);
    await until(() => live.messages.length, (n) => n === 6, 'the activity');
    expect(live.messages.slice(3).map((m) => [m.seq, m.faction, m.steps[0].text])).toEqual([[5, 0, 'first'], [6, 1, 'blue'], [7, 0, 'second']]);
    const late = await watch(made.id);
    await until(() => late.messages.length, (n) => n === 5, 'the catch-up');
    expect(late.messages.filter((m) => m.type === 'activity').map((m) => [m.seq, m.steps[0].text])).toEqual([[6, 'blue'], [7, 'second']]);
    await push(made.id, CLOSING);
    await until(() => info(made.id), (m) => m.status === 'done', 'the end');
    const after = await watch(made.id, '?from=1');
    await after.closed;
    expect(after.messages.some((m) => m.type === 'activity')).toBe(false);
  });

  it('resumes from a sequence number', async () => {
    const made = await create();
    await push(made.id, [...OPENING, ...MIDDLE]);
    await until(() => info(made.id), (m) => m.ticks === 3, 'the middle');
    const resumed = await watch(made.id, '?from=6');
    await until(() => resumed.messages.length, (n) => n === 2, 'the tail');
    expect(resumed.messages.map((m) => m.seq)).toEqual([6, 7]);
    const ahead = await watch(made.id, '?from=8');
    await push(made.id, CLOSING);
    await Promise.all([resumed.closed, ahead.closed]);
    expect(resumed.messages.map((m) => m.seq)).toEqual([6, 7, 8, 9]);
    expect(ahead.messages.map((m) => m.seq)).toEqual([8, 9]);
  });

  it('a watcher who reconnects just after the end still gets the tail; later the stream is gone and the replay is the way', async () => {
    const made = await create();
    await play(made.id);
    const after = await watch(made.id, '?from=8');
    expect(await after.closed).toBe(1000);
    expect(after.messages.map((m) => [m.seq, m.type])).toEqual([[8, 'lines'], [9, 'status']]);
    expect(after.messages[1]).toMatchObject({ phase: 'done', tick: 120 });

    // An alarm before the tail's time is up changes nothing; after it the buffered events are deleted.
    await runDurableObjectAlarm(roomOf(made.id));
    expect(await roomEvents(made.id)).toBeGreaterThan(0);
    await runInDurableObject(roomOf(made.id), (room) => { (room as any).meta.purgeAt = Date.now() - 1; (room as any).save(); });
    expect(await runDurableObjectAlarm(roomOf(made.id))).toBe(true);
    expect(await roomEvents(made.id)).toBe(0);
    expect(await runDurableObjectAlarm(roomOf(made.id))).toBe(false); // nothing left to wake for
    const gone = await app.fetch(new Request(`${BASE}/api/matches/${made.id}/live`, { headers: { upgrade: 'websocket' } }));
    expect(gone.status).toBe(410);
    expect(await gone.json()).toEqual({ error: 'the match is over', replayUrl: `/api/matches/${made.id}/replay` });
    expect((await info(made.id)).status).toBe('done');
  });

  it('sends a gap message once the buffer has dropped old lines', async () => {
    const made = await create();
    await push(made.id, OPENING);
    const filler = 'x'.repeat(3000);
    for (let i = 0; i < 12; i++) await push(made.id, [{ type: 'lines', lines: [{ k: 'tick', t: 10 + i, filler }, { k: 'tick', t: 100 + i, filler }] }]);
    await until(() => fake(made.id).look(), (s) => s.events === 16, 'the pushes');
    const kept = await until(() => runInDurableObject(roomOf(made.id), (_room, state) =>
      state.storage.sql.exec<{ n: number; bytes: number; first: number }>("SELECT COUNT(*) AS n, SUM(bytes) AS bytes, MIN(seq) AS first FROM events WHERE type = 'lines'").one()), (k) => k.first > 2, 'the trim');
    expect(kept.bytes).toBeLessThanOrEqual(20000);
    const late = await watch(made.id);
    await until(() => late.messages.length, (n) => n === kept.n + 2, 'the catch-up');
    const [gap, status, first] = late.messages;
    expect(status).toMatchObject({ seq: 3, type: 'status' });
    // Four replay lines came before the filler; each dropped event carried two more.
    expect(gap).toEqual({ type: 'gap', from: kept.first, line: 4 + 2 * (kept.first - 5), replayUrl: `/api/matches/${made.id}/replay` });
    expect(first.seq).toBe(kept.first);
    // A joiner who asks only for what is still there gets no gap.
    const near = await watch(made.id, `?from=${kept.first}`);
    await until(() => near.messages.length, (n) => n === kept.n, 'the near catch-up');
    expect(near.messages.every((m) => m.type !== 'gap')).toBe(true);
  });

  it('stores an event larger than one storage row in parts and sends it whole', async () => {
    const made = await create();
    const big = { k: 'wake', text: 'é'.repeat(450_000) };
    await runInDurableObject(roomOf(made.id), (room) => { (room as any).limits.bufferMaxBytes = 5_000_000; });
    await push(made.id, [{ type: 'lines', lines: [big] }]);
    await until(() => runInDurableObject(roomOf(made.id), (_room, state) => state.storage.sql.exec('SELECT part FROM events WHERE seq = 1').toArray().length), (n) => n === 2, 'the parts');
    const late = await watch(made.id);
    await until(() => late.messages.length, (n) => n === 1, 'the big event');
    expect(late.messages[0]).toEqual({ seq: 1, type: 'lines', lines: [big] });
  });

  it('refuses a plain request on the live path and an unknown match', async () => {
    const made = await create();
    expect((await get(`/api/matches/${made.id}/live`)).status).toBe(426);
    expect((await get('/api/matches/aaaaaaaaaaaaaaaa')).status).toBe(404);
    expect((await get('/api/matches/aaaaaaaaaaaaaaaa/replay')).status).toBe(404);
    expect((await get('/api/matches/not-an-id')).status).toBe(404);
    expect((await get('/api/nothing')).status).toBe(404);
  });
});

describe('stopping', () => {
  const stop = (id: string, headers: Record<string, string> = {}) => post(`/api/admin/matches/${id}/stop`, {}, headers);

  it('lets only the admin stop a match, whoever started it', async () => {
    const made = await create();
    await push(made.id, OPENING);
    // Stop tokens are gone: the public address says where stopping went, and Access must vouch for the admin.
    const old = await post(`/api/matches/${made.id}/stop`, {});
    expect(old.status).toBe(410);
    expect(((await old.json()) as { error: string }).error).toContain(`/api/admin/matches/${made.id}/stop`);
    expect((await stop(made.id, { 'cf-access-jwt-assertion': '' })).status).toBe(401);
    expect((await stop(made.id, { 'cf-access-jwt-assertion': await accessToken({}, await forgersKey()) })).status).toBe(401);
    expect((await fake(made.id).look()).stopped).toBe(false);

    const ok = await stop(made.id);
    expect(ok.status).toBe(202);
    expect(await ok.json()).toEqual({ ok: true });
    expect((await fake(made.id).look()).stopped).toBe(true);
    expect((await stop(made.id)).status).toBe(202); // stopping twice is harmless

    // The runner ends the match at its next wake-up; the replay is whole and the match counts as done.
    await push(made.id, CLOSING);
    await until(() => info(made.id), (m) => m.status === 'done', 'done');
    expect((await stop(made.id)).status).toBe(409);
    expect((await stop('aaaaaaaaaaaaaaaa')).status).toBe(404);
    expect((await stop('not-an-id')).status).toBe(404);
    expect((await app.fetch(new Request(`${BASE}/api/admin/matches/${made.id}/stop`, { headers: await asAdmin() }))).status).toBe(405);
  });

  it('ends a stuck match hard once the grace has passed, when its runner will not take the stop', async () => {
    const made = await create();
    await push(made.id, OPENING);
    await fake(made.id).breakStop(true);
    expect((await stop(made.id)).status).toBe(202);
    expect((await fake(made.id).look()).stopped).toBe(false);
    const asked = await runInDurableObject(roomOf(made.id), (room) => (room as any).meta.stopRequested as number | null);
    expect(asked).toBeTypeOf('number');
    await runInDurableObject(roomOf(made.id), (room) => { (room as any).meta.stopRequested = Date.now() - 181_000; (room as any).save(); });
    await runDurableObjectAlarm(roomOf(made.id));
    const over = await until(() => info(made.id), (m) => m.status === 'failed', 'failed');
    expect(over.error).toBe('the match did not stop when asked');
  });

  it('keeps no stop token', async () => {
    const made = await create();
    const row = await E.DB.prepare('SELECT stop_token_hash FROM matches WHERE id = ?').bind(made.id).first<{ stop_token_hash: string }>();
    expect(row!.stop_token_hash).toBe('');
  });
});

describe('limits', () => {
  it('runs only as many matches at once as allowed', async () => {
    const first = await create();
    const second = await create(playedBy('anthropic/claude-two'));
    const third = await post('/api/admin/matches', matchBody(playedBy('anthropic/claude-three')));
    expect(third.status).toBe(503);
    expect(third.headers.get('retry-after')).toBe('60');
    await play(first.id);
    const third2 = await create({ public: false }); // a slot is free again
    // The gallery's first page names the public matches in progress.
    const gallery = (await (await get('/api/matches')).json()) as GalleryResponse;
    expect(gallery.running!.map((m) => [m.id, m.status])).toEqual([[second.id, 'prep']]);
    expect(third2.id).not.toBe(second.id);
  });

  it('limits how many matches one address creates', async () => {
    const from = { 'cf-connecting-ip': '198.51.100.7' };
    for (let i = 0; i < 3; i++) expect((await post('/api/matches', matchBody({ map: 'no-such-map', factions: SCRIPTED }), from)).status).toBe(400);
    const fourth = await post('/api/matches', matchBody({ factions: SCRIPTED }), from);
    expect(fourth.status).toBe(429);
    expect(Number(fourth.headers.get('retry-after'))).toBeGreaterThan(3500);
    await create({ factions: SCRIPTED }, { 'cf-connecting-ip': '198.51.100.8' }); // another address is not affected
    // The admin is not held to it: Access has said who they are (the runner, not the limit, refuses this one).
    expect((await post('/api/admin/matches', matchBody({ map: 'no-such-map' }), from)).status).toBe(400);
    // Only a salted hash of the address is kept.
    const rows = (await E.DB.prepare('SELECT * FROM creations').all()).results;
    expect(JSON.stringify(rows)).not.toContain('198.51.100');
    // Once the window has passed the address may create again.
    await E.DB.exec('UPDATE creations SET at = at - 3600001');
    await create({ factions: SCRIPTED }, from);
  });

  it('refuses a body over the size limit, declared or not', async () => {
    const big = JSON.stringify(matchBody({ budgets: { padding: 1 }, map: 'a'.repeat(5000) }));
    const declared = await post('/api/matches', big);
    expect(declared.status).toBe(413);
    // The same body as a stream, with no Content-Length to trust.
    const stream = new Blob([big]).stream();
    const streamed = await app.fetch(new Request(`${BASE}/api/matches`, { method: 'POST', body: stream, duplex: 'half', headers: { 'cf-connecting-ip': '203.0.113.251' } } as RequestInit));
    expect(streamed.status).toBe(413);
    expect((await E.DB.prepare('SELECT COUNT(*) AS n FROM matches').first<{ n: number }>())!.n).toBe(0);
  });

  it('refuses a tick cap over 9000 and other bad requests, creating nothing', async () => {
    const bad: [Record<string, unknown>, RegExp][] = [
      [{ rules: { tickCap: 9001 } }, /tickCap: at most 9000/],
      [{ rules: { tickCap: 0 } }, /tickCap/],
      [{ rules: { tickCap: 100, fuelRegen: 99 } }, /unknown field "fuelRegen"/],
      [{ map: '../etc/passwd' }, /map/],
      [{ factions: [] }, /factions/],
      [{ factions: [{ name: 'A', adapter: 'scripted' }, { name: 'A', adapter: 'scripted' }] }, /names must differ/],
      [{ factions: [{ name: 'A', adapter: 'telnet' }, { name: 'B', adapter: 'scripted' }] }, /adapter/],
      [{ factions: [{ name: 'A', adapter: 'devbox' }, { name: 'B', adapter: 'scripted' }] }, /needs a model/],
      [{ factions: [{ name: 'A', adapter: 'gateway', model: 'lab/m' }, { name: 'B', adapter: 'scripted' }] }, /adapter/],
      [{ factions: [{ name: 'A', adapter: 'anthropic', model: 'lab/m' }, { name: 'B', adapter: 'scripted' }] }, /adapter/],
      [{ factions: [{ name: 'A', adapter: 'devbox', model: 'lab/m', apiKey: 'sk-x' }, { name: 'B', adapter: 'scripted' }] }, /unknown field "apiKey"/],
      [{ factions: [{ name: 'A', adapter: 'devbox', model: 'lab/m', baseUrl: 'https://api.example.com/v1' }, { name: 'B', adapter: 'scripted' }] }, /unknown field "baseUrl"/],
      [{ spendCapUsd: 51 }, /spendCapUsd: at most 50/],
      [{ spendCapUsd: -1 }, /spendCapUsd/],
      [{ seed: 1.5 }, /seed/],
      [{ budgets: { calls: 'many' } }, /budgets/],
      [{ public: 'yes' }, /public/],
      [{ owner: 'me' }, /unknown field "owner"/],
    ];
    for (const [over, message] of bad) {
      const response = await post('/api/matches', matchBody(over));
      const body = (await response.json()) as { error: string };
      expect([response.status, body.error], JSON.stringify(over)).toEqual([400, expect.stringMatching(message)]);
      expect(body.error).not.toContain('sk-x');
    }
    expect((await post('/api/matches', 'not json')).status).toBe(400);
    expect((await post('/api/matches', '[1]')).status).toBe(400);
    expect((await E.DB.prepare('SELECT COUNT(*) AS n FROM matches').first<{ n: number }>())!.n).toBe(0);
    // At the limit is fine.
    const made = await create({ rules: { tickCap: 9000 }, spendCapUsd: 50 });
    expect((await fake(made.id).look()).request).toMatchObject({ rules: { tickCap: 9000 }, spendCapUsd: 50 });
  });

  it('passes on the runner\'s refusal and leaves nothing behind', async () => {
    const response = await post('/api/admin/matches', matchBody({ map: 'no-such-map' }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'unknown map "no-such-map"' });
    expect((await E.DB.prepare('SELECT COUNT(*) AS n FROM matches').first<{ n: number }>())!.n).toBe(0);
  });
});

describe('the gallery', () => {
  it('pages through finished public matches, newest first', async () => {
    const insert = E.DB.prepare("INSERT INTO matches (id, created, finished, status, map, seed, ticks, factions, public, stop_token_hash, replay_key) VALUES (?, ?, ?, ?, 'faultline', 1, 50, '[]', ?, 'h', 'k')");
    const id = (n: number) => `m${String(n).padStart(15, '0')}`;
    const rows = [];
    // 30 finished public matches (two pairs share a finishing time), one private, one failed, one still running.
    for (let n = 0; n < 30; n++) rows.push(insert.bind(id(n), 1000, 5000 + Math.floor(n / 2), 'done', 1));
    rows.push(insert.bind(id(100), 1000, 9000, 'done', 0), insert.bind(id(101), 1000, 9001, 'failed', 1), insert.bind(id(102), 1000, null, 'running', 1));
    await E.DB.batch(rows);

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: GalleryResponse = await (await get(`/api/matches?limit=7${cursor ? `&cursor=${cursor}` : ''}`)).json();
      expect(page.matches.length).toBeLessThanOrEqual(7);
      seen.push(...page.matches.map((m: MatchInfo) => m.id));
      cursor = page.cursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(5);
    expect(seen).toEqual(Array.from({ length: 30 }, (_v, n) => id(29 - n)));
    expect(((await (await get('/api/matches')).json()) as GalleryResponse).matches).toHaveLength(24);
    expect((await get('/api/matches?cursor=nonsense')).status).toBe(400);
    expect((await E.DB.prepare('SELECT 1').first())).toBeTruthy();
    await E.DB.exec('DELETE FROM matches');
  });
  it('leaves out matches a scripted faction played, when asked', async () => {
    const insert = E.DB.prepare("INSERT INTO matches (id, created, finished, status, map, seed, ticks, factions, public, stop_token_hash, replay_key) VALUES (?, 1000, ?, 'done', 'faultline', 1, 50, ?, 1, 'h', 'k')");
    const model = (name: string) => ({ name, adapter: 'devbox', model: `x/${name}`, place: 0 }), scripted = (name: string) => ({ name, adapter: 'scripted', model: 'scripted', place: 1 });
    await E.DB.batch([
      insert.bind('a000000000000000', 5000, JSON.stringify([model('a'), model('b')])),
      insert.bind('b000000000000000', 5001, JSON.stringify([model('a'), scripted('b')])),
      insert.bind('c000000000000000', 5002, JSON.stringify([scripted('a'), scripted('b')])),
    ]);
    const ids = async (q: string) => ((await (await get(`/api/matches${q}`)).json()) as GalleryResponse).matches.map((m: MatchInfo) => m.id);
    expect(await ids('')).toEqual(['c000000000000000', 'b000000000000000', 'a000000000000000']);
    expect(await ids('?scripted=no')).toEqual(['a000000000000000']);
    await E.DB.exec('DELETE FROM matches');
  });
  it('leaves out void matches, when asked', async () => {
    const insert = E.DB.prepare("INSERT INTO matches (id, created, finished, status, map, seed, ticks, factions, public, stop_token_hash, replay_key, void_reason) VALUES (?, 1000, ?, 'done', 'faultline', 1, 50, ?, 1, 'h', 'k', ?)");
    const factions = JSON.stringify([{ name: 'a', adapter: 'devbox', model: 'x/a', place: 0 }, { name: 'b', adapter: 'devbox', model: 'x/b', place: 1 }]);
    await E.DB.batch([
      insert.bind('a000000000000000', 5000, factions, null),
      insert.bind('b000000000000000', 5001, factions, 'Void: b never answered.'),
    ]);
    const ids = async (q: string) => ((await (await get(`/api/matches${q}`)).json()) as GalleryResponse).matches.map((m: MatchInfo) => m.id);
    expect(await ids('')).toEqual(['b000000000000000', 'a000000000000000']); // the admin's list keeps them
    expect(await ids('?scripted=no&void=no')).toEqual(['a000000000000000']);
    expect(await ids('?void=no&sort=interest')).toEqual(['a000000000000000']);
    await E.DB.exec('DELETE FROM matches');
  });
  it('keeps to the matches whose commentary left a cut, when asked', async () => {
    const insert = E.DB.prepare("INSERT INTO matches (id, created, finished, status, map, seed, ticks, factions, public, stop_token_hash, replay_key, commentary, shots_key) VALUES (?, 1000, ?, 'done', 'faultline', 1, 50, ?, 1, 'h', 'k', ?, ?)");
    const factions = JSON.stringify([{ name: 'a', adapter: 'devbox', model: 'x/a', place: 0 }, { name: 'b', adapter: 'devbox', model: 'x/b', place: 1 }]);
    await E.DB.batch([
      insert.bind('a000000000000000', 5000, factions, 'done', 'replays/a.shots.json'),
      insert.bind('b000000000000000', 5001, factions, 'done', null), // notes only: no cut
      insert.bind('c000000000000000', 5002, factions, 'none', null),
      insert.bind('d000000000000000', 5003, factions, 'done', 'replays/d.shots.json'),
    ]);
    const ids = async (q: string) => ((await (await get(`/api/matches${q}`)).json()) as GalleryResponse).matches.map((m: MatchInfo) => m.id);
    expect(await ids('?scripted=no')).toHaveLength(4);
    expect(await ids('?scripted=no&commentary=yes')).toEqual(['d000000000000000', 'a000000000000000']);
    expect(await ids('?commentary=yes&limit=1')).toEqual(['d000000000000000']);
    await E.DB.exec('DELETE FROM matches');
  });
  it('sorts the richest first and keeps to a least interest, a page at a time', async () => {
    const insert = E.DB.prepare("INSERT INTO matches (id, created, finished, status, map, seed, ticks, factions, public, stop_token_hash, replay_key, interest) VALUES (?, 1000, ?, 'done', 'faultline', 1, 50, '[]', 1, 'h', 'k', ?)");
    const id = (n: number) => `r${String(n).padStart(15, '0')}`;
    // Scores 0, 10, ... 90 twice (so ties fall back to newest first), and two not yet scored.
    const rows = Array.from({ length: 20 }, (_, n) => insert.bind(id(n), 5000 + n, (n % 10) * 10));
    rows.push(insert.bind(id(20), 6000, null), insert.bind(id(21), 6001, null));
    await E.DB.batch(rows);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: GalleryResponse = await (await get(`/api/matches?sort=interest&limit=5${cursor ? `&cursor=${cursor}` : ''}`)).json();
      seen.push(...page.matches.map((m: MatchInfo) => m.id));
      cursor = page.cursor;
    } while (cursor);
    expect(seen).toEqual([19, 9, 18, 8, 17, 7, 16, 6, 15, 5, 14, 4, 13, 3, 12, 2, 11, 1, 10, 0, 21, 20].map(id));
    const ids = async (q: string) => ((await (await get(`/api/matches${q}`)).json()) as GalleryResponse).matches.map((m: MatchInfo) => m.id);
    expect(await ids('?min=80')).toEqual([19, 18, 9, 8].map(id));
    expect(await ids('?min=80&sort=interest')).toEqual([19, 9, 18, 8].map(id));
    // A cursor from one order is refused by the other.
    expect((await get('/api/matches?sort=interest&cursor=5000-r000000000000000')).status).toBe(400);
    expect((await get('/api/matches?cursor=i90-5019-r000000000000019')).status).toBe(400);
    await E.DB.exec('DELETE FROM matches');
  });
});

describe('pages', () => {
  it('serves the match page for /m/:id, the viewer there with a query, their files beside them, and other paths from the assets', async () => {
    expect(await (await get('/m/abcdefgh12345678')).text()).toBe('asset /match');
    expect(await (await get('/m/abcdefgh12345678/')).text()).toBe('asset /match');
    expect(await (await get('/m/abcdefgh12345678?frame=small')).text()).toBe('asset /');
    expect(await (await get('/m/assets/main-abc.js')).text()).toBe('asset /assets/main-abc.js');
    expect(await (await get('/')).text()).toBe('asset /home');
    expect(await (await get('/matches')).text()).toBe('asset /matches');
    expect(await (await get('/?match=abcdefgh12345678')).text()).toBe('asset /');
    expect(await (await get('/index.html?match=abcdefgh12345678')).text()).toBe('asset /');
    // The admin's pages live under /admin, which Cloudflare Access guards; their old addresses move there.
    expect(await (await get('/admin/new')).text()).toBe('asset /admin-new');
    expect(await (await get('/admin/assets/admin-new-1a.js')).text()).toBe('asset /assets/admin-new-1a.js');
    for (const [from, to] of [['/new', '/admin/new'], ['/admin-endpoints', '/admin/models']]) {
      const moved = await app.fetch(new Request(`${BASE}${from}`, { redirect: 'manual' }));
      expect([moved.status, new URL(moved.headers.get('location')!).pathname]).toEqual([301, to]);
    }
    expect((await post('/api/matches/abcdefgh12345678', {})).status).toBe(405);
  });
  it('serves the path-style pages, and moves their old query addresses there, any other query kept', async () => {
    const c = 'a'.repeat(40);
    expect(await (await get('/models/openai/gpt-6-luna')).text()).toBe('asset /models');
    expect(await (await get('/series/s1')).text()).toBe('asset /series');
    expect(await (await get(`/m/abcdefgh12345678/code/1/${c}/bots/miner.ts`)).text()).toBe('asset /code');
    expect(await (await get(`/m/abcdefgh12345678/commit/0/${c}`)).text()).toBe('asset /code');
    for (const [from, to] of [
      ['/match?id=abcdefgh12345678&t=50', '/m/abcdefgh12345678?t=50'],
      ['/models?name=openai%2Fgpt-6-luna', '/models/openai/gpt-6-luna'],
      ['/series?id=s1', '/series/s1'],
      [`/code?match=abcdefgh12345678&side=1&commit=${c}&path=bots%2Fminer.ts`, `/m/abcdefgh12345678/code/1/${c}/bots/miner.ts`],
      [`/code?match=abcdefgh12345678&side=0&commit=${c}&diff=1`, `/m/abcdefgh12345678/commit/0/${c}`],
    ]) {
      const moved = await app.fetch(new Request(`${BASE}${from}`, { redirect: 'manual' }));
      const at = new URL(moved.headers.get('location')!);
      expect([moved.status, at.pathname + at.search]).toEqual([301, to]);
    }
  });
});
