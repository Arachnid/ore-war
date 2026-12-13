import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import { parseSse } from '../src/runner';
import { sameText } from '../src/worker';
import { CLOSING, E, KEY, MIDDLE, OPENING, cleanUp, create, fake, get, info, matchBody, play, post, push, roomOf, until, watch } from './helpers';

afterEach(cleanUp);

/** Everything the room has in storage, as text. */
const roomStorage = (id: string): Promise<string> => runInDurableObject(roomOf(id), (_room, state) => {
  const tables = state.storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\'").toArray();
  return JSON.stringify(tables.map((t) => [t.name, state.storage.sql.exec(`SELECT * FROM "${t.name}"`).toArray()]));
});
async function database(): Promise<string> {
  const tables = (await E.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\'").all<{ name: string }>()).results;
  const out = [];
  for (const t of tables) out.push([t.name, (await E.DB.prepare(`SELECT * FROM "${t.name}"`).all()).results]);
  return JSON.stringify(out);
}
async function bucket(): Promise<string> {
  let out = '';
  for (const object of (await E.REPLAYS.list({ include: ['customMetadata', 'httpMetadata'] })).objects) {
    out += JSON.stringify([object.key, object.customMetadata, object.httpMetadata]) + (await (await E.REPLAYS.get(object.key))!.text());
  }
  return out;
}
const setMeta = (id: string, change: Record<string, unknown>): Promise<void> => runInDurableObject(roomOf(id), (room) => {
  Object.assign((room as any).meta, change);
  (room as any).save();
});

describe('API keys', () => {
  it('are in no storage at any point of a match: the room, D1 or R2', async () => {
    const made = await create();
    const check = async (when: string) => {
      const room = await roomStorage(made.id);
      expect(room, when).toContain(made.id); // the scan does read the room's rows
      for (const [where, text] of [['room', room], ['D1', await database()], ['R2', await bucket()]]) {
        expect(text.includes(KEY), `${where}, ${when}`).toBe(false);
        expect(text.includes('api.example.com'), `base URL in ${where}, ${when}`).toBe(false);
      }
    };
    expect((await fake(made.id).look()).request!.factions[0].apiKey).toBe(KEY); // it did reach the runner
    await check('after creation');
    await push(made.id, [...OPENING, ...MIDDLE]);
    await until(() => info(made.id), (m) => m.ticks === 3, 'the middle');
    await check('while live');
    expect(JSON.stringify(await info(made.id))).not.toContain(KEY);
    await push(made.id, CLOSING);
    await until(() => info(made.id), (m) => m.status === 'done', 'done');
    await check('when done');
    expect(await database()).toContain('claude-test-20261201');
    expect(await bucket()).toContain(`replays/${made.id}.replay.gz`);
  });

  it('are scrubbed from events even if the runner were to leak one', async () => {
    const made = await create();
    const watcher = await watch(made.id);
    await push(made.id, [
      { type: 'lines', lines: [{ k: 'wake', tick: 1, transcript: [`Authorization: Bearer ${KEY}`] }] },
      { type: 'error', message: `401 from the endpoint with key ${KEY}` },
      { type: 'status', phase: 'running', tick: 1, spend: [{ name: 'Red', model: KEY, usd: 1 }] },
    ]);
    await until(() => watcher.messages.length, (n) => n === 3, 'the events');
    const relayed = JSON.stringify(watcher.messages);
    expect(relayed).not.toContain(KEY);
    expect(relayed).toContain('Bearer [redacted]');
    expect(await roomStorage(made.id)).not.toContain(KEY);
    expect(JSON.stringify(await info(made.id))).not.toContain(KEY);
    await push(made.id, [{ type: 'status', phase: 'failed', tick: 1, message: `bad key ${KEY}` }]);
    await until(() => info(made.id), (m) => m.status === 'failed', 'failed');
    expect(await database()).not.toContain(KEY);
    expect(await roomStorage(made.id)).not.toContain(KEY);
  });
});

describe('when the runner fails', () => {
  it('marks the match failed when the Container dies, tells the watchers and frees the slot', async () => {
    const made = await create();
    const watcher = await watch(made.id);
    await push(made.id, OPENING);
    await until(() => watcher.messages.length, (n) => n === 4, 'the opening');
    await fake(made.id).crash();
    expect(await watcher.closed).toBe(1000);
    const last = watcher.messages[watcher.messages.length - 1];
    expect(last).toMatchObject({ seq: 5, type: 'status', phase: 'failed', tick: 0 });
    expect(last.message).toMatch(/lost the runner/);
    const failed = await until(() => info(made.id), (m) => m.status === 'failed', 'failed');
    expect(failed).toMatchObject({ status: 'failed', replayUrl: null });
    expect(failed.error).toMatch(/lost the runner/);
    expect(failed.finished).not.toBeNull();
    expect((await get(`/api/matches/${made.id}/replay`)).status).toBe(404);
    expect((await (await get('/api/matches')).json() as { matches: unknown[] }).matches).toEqual([]);
    // A joiner afterwards is told the same.
    const after = await watch(made.id, '?from=5');
    await after.closed;
    expect(after.messages).toEqual([last]);
  });

  it('saves the partial replay when the runner reports a failure', async () => {
    const made = await create();
    await push(made.id, [...OPENING, { type: 'error', message: 'faction Red: the endpoint answered 500', fatal: true }, { type: 'status', phase: 'failed', tick: 2, tickCap: 300, message: 'faction Red: the endpoint answered 500' }]);
    const failed = await until(() => info(made.id), (m) => m.status === 'failed', 'failed');
    expect(failed).toMatchObject({ error: 'faction Red: the endpoint answered 500', ticks: 2, replayUrl: `/api/matches/${made.id}/replay` });
    const object = await E.REPLAYS.get(`replays/${made.id}.replay.gz`);
    expect(await object!.text()).toContain('"k":"header"');
    expect(object!.customMetadata).toMatchObject({ complete: 'false' });
    const replay = await get(`/api/matches/${made.id}/replay`);
    expect(replay.status).toBe(200);
    expect(replay.headers.get('cache-control')).toBe('no-store');
    await replay.arrayBuffer();
    await until(() => fake(made.id).look(), (s) => s.halted, 'the runner to be shut down');
  });

  it('reconnects from where it left off when the stream drops', async () => {
    const made = await create();
    const watcher = await watch(made.id);
    await push(made.id, OPENING);
    await until(() => watcher.messages.length, (n) => n === 4, 'the opening');
    await fake(made.id).dropStreams();
    await push(made.id, MIDDLE); // while nobody is connected
    await until(() => watcher.messages.length, (n) => n === 7, 'the middle');
    await fake(made.id).dropStreams();
    await push(made.id, CLOSING);
    await watcher.closed;
    expect(watcher.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect((await fake(made.id).look()).connects).toEqual([0, 5, 8]);
    expect((await info(made.id)).status).toBe('done');
  });

  it('fails a match whose runner does not start, and says so', async () => {
    const response = await post('/api/matches', matchBody({ map: 'runner-down' }));
    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: string }).error).toMatch(/the runner did not start/);
    const row = await E.DB.prepare('SELECT * FROM matches').first<Record<string, unknown>>();
    expect(row).toMatchObject({ status: 'failed', replay_key: null });
    expect(String(row!.error)).toMatch(/the runner did not start/);
    expect((await fake(String(row!.id)).look()).halted).toBe(true);
    expect(await database()).not.toContain(KEY);
  });

  it('tries again for the replay of a finished match, then gives up and says so', async () => {
    const made = await create();
    await fake(made.id).breakReplay(true);
    await push(made.id, [...OPENING, ...CLOSING]);
    await until(() => fake(made.id).look(), (s) => s.replays === 1, 'the first try');
    expect((await info(made.id)).status).not.toBe('done');
    await fake(made.id).breakReplay(false);
    expect(await runDurableObjectAlarm(roomOf(made.id))).toBe(true);
    const done = await until(() => info(made.id), (m) => m.status === 'done', 'done');
    expect(done.replayUrl).not.toBeNull();

    const other = await create();
    await fake(other.id).breakReplay(true);
    await push(other.id, [...OPENING, ...CLOSING]);
    await until(() => fake(other.id).look(), (s) => s.replays === 1, 'the first try');
    await runDurableObjectAlarm(roomOf(other.id));
    await runDurableObjectAlarm(roomOf(other.id));
    const failed = await until(() => info(other.id), (m) => m.status === 'failed', 'failed');
    expect(failed.error).toMatch(/the replay could not be saved/);
    expect((await fake(other.id).look()).replays).toBe(3);
  });
});

describe('the clock and eviction', () => {
  it('asks a match past its time limit to stop, and fails it if it does not', async () => {
    const made = await create();
    await push(made.id, OPENING);
    await until(() => info(made.id), (m) => m.status === 'running', 'running');
    // An alarm before the deadline changes nothing.
    expect(await runDurableObjectAlarm(roomOf(made.id))).toBe(true);
    expect((await fake(made.id).look()).stopped).toBe(false);

    await setMeta(made.id, { deadline: Date.now() - 1 });
    await runDurableObjectAlarm(roomOf(made.id));
    expect((await fake(made.id).look()).stopped).toBe(true);
    expect((await info(made.id)).status).toBe('running'); // in its grace period

    await setMeta(made.id, { stopRequested: Date.now() - 181_000 });
    await runDurableObjectAlarm(roomOf(made.id));
    const failed = await until(() => info(made.id), (m) => m.status === 'failed', 'failed');
    expect(failed.error).toBe('the match passed its time limit');
    expect(failed.replayUrl).not.toBeNull(); // the runner was still there: what it had was saved
    expect((await fake(made.id).look()).halted).toBe(true);
  });

  it('a match that stops in time after the limit is done, with its replay', async () => {
    const made = await create();
    await push(made.id, OPENING);
    await setMeta(made.id, { deadline: Date.now() - 1 });
    await runDurableObjectAlarm(roomOf(made.id));
    await push(made.id, CLOSING);
    expect((await until(() => info(made.id), (m) => m.status !== 'running' && m.status !== 'prep', 'the end')).status).toBe('done');
  });

  it('picks the stream up after the room is evicted, and keeps its watchers', async () => {
    const made = await create();
    const watcher = await watch(made.id);
    await push(made.id, OPENING);
    await until(() => watcher.messages.length, (n) => n === 4, 'the opening');
    // Eviction waits for open requests, and the reader holds one. Make this instance let go of the stream without
    // telling storage (in memory the match looks over; on disk it is still live), as an instance about to die would.
    await runInDurableObject(roomOf(made.id), (room) => { (room as any).meta.state = 'finishing'; });
    await fake(made.id).dropStreams();
    await until(() => runInDurableObject(roomOf(made.id), (room) => (room as any).pumping as boolean), (pumping) => !pumping, 'the reader to let go');
    await evictDurableObject(roomOf(made.id));
    expect(await runInDurableObject(roomOf(made.id), (room) => [(room as any).meta.state, (room as any).pumping])).toEqual(['live', false]);
    await push(made.id, MIDDLE);
    // The alarm wakes the new instance; it reads its place from storage and reconnects from there.
    await runDurableObjectAlarm(roomOf(made.id));
    await until(() => watcher.messages.length, (n) => n === 7, 'the middle');
    await push(made.id, CLOSING);
    await watcher.closed;
    expect(watcher.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const connects = (await fake(made.id).look()).connects;
    expect(connects[connects.length - 1]).toBe(5);
    expect((await info(made.id)).status).toBe('done');
  });

  it('fails a match whose room lost the request before the runner had it', async () => {
    const made = await create();
    await setMeta(made.id, { state: 'starting', phase: 'starting' });
    expect((await info(made.id)).status).toBe('starting');
    await runDurableObjectAlarm(roomOf(made.id));
    expect((await until(() => info(made.id), (m) => m.status === 'failed', 'failed')).error).toMatch(/restarted before the match began/);
  });
});

describe('small parts', () => {
  it('reads Server-Sent Events across chunk boundaries, skipping comments and junk', async () => {
    const text = ': hi\n\nid: 0\nevent: status\ndata: {"phase":"prep"}\n\nid: 1\r\nevent: lines\r\ndata: {"lines":\r\ndata: [{"k":"tick"}]}\r\n\r\ndata: {"seq":2,"type":"error","message":"m"}\n\nid: 3\nevent: other\ndata: {}\n\nid: 4\nevent: lines\ndata: {}\n\ndata: nope\n\nid: 5\nevent: status\ndata: {"phase":"done"}\n\n';
    for (const size of [1, 7, 1000]) {
      const bytes = new TextEncoder().encode(text);
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let at = 0; at < bytes.length; at += size) controller.enqueue(bytes.slice(at, at + size));
          controller.close();
        },
      });
      const events = [];
      for await (const event of parseSse(stream)) events.push(event);
      expect(events, `chunks of ${size}`).toEqual([
        { seq: 0, type: 'status', phase: 'prep' },
        { seq: 1, type: 'lines', lines: [{ k: 'tick' }] },
        { seq: 2, type: 'error', message: 'm' },
        { seq: 5, type: 'status', phase: 'done' },
      ]);
    }
  });

  it('compares tokens by value', () => {
    expect(sameText('abc', 'abc')).toBe(true);
    expect(sameText('abc', 'abd')).toBe(false);
    expect(sameText('abc', 'abcd')).toBe(false);
  });
});
