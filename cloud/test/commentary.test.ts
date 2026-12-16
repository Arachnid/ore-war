// A match with a commentary: the phase after the match, the notes and shots in R2 beside the replay, the state in
// D1 and in the API, what happens when the commentary fails or the runner is lost during it, and the commentator's key.
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import type { GalleryPage } from '../../src/server/api';
import { CLOSING, E, END, MIDDLE, OPENING, SPEND, cleanUp, create, fake, get, info, matchBody, play, playedBy, post, push, roomOf, tick, until, watch } from './helpers';

afterEach(cleanUp);

const COMMENTARY = { model: 'claude-commentator' };
const RESULT = { ticks: 120, ranking: [1, 0], places: [1, 0], skippedWakeUps: 0 };
const telling = (state: string, over: Record<string, unknown> = {}) => ({ state, model: 'claude-commentator', round: 1, toolCalls: 9, outputTokens: 400, notes: 2, shots: 3, usd: 0.07, ...over });
const status = (phase: string, commentary: Record<string, unknown>) => ({ type: 'status', phase, tick: 120, tickCap: 300, spend: SPEND, spendUsd: 0.42, result: RESULT, commentary });
/** The match ends and the commentator starts. */
const MATCH_OVER = [{ type: 'lines', lines: [tick(120), END] }, status('commentary', telling('running', { round: 0, toolCalls: 0, outputTokens: 0, notes: 0, shots: 0, usd: 0 }))];
const WRITTEN = status('done', telling('done', { hasNotes: true, hasShots: true, finished: true }));
const NOTES = JSON.stringify({ version: 1, replay: 'ab'.repeat(32), author: 'claude-commentator', summary: 'A quiet match.', tagline: 'Two bots,  no shots', notes: [{ id: 1, tick: 20, kind: 'other', title: '<b>t</b>', text: 'x' }] });
const SHOTS = JSON.stringify({ version: 1, replay: 'ab'.repeat(32), author: 'claude-commentator', title: 'A cut', shots: [{ from: 0, to: 30, speed: 30, camera: { fit: 'map' }, narration: 'It opens.' }] });

const row = (id: string) => E.DB.prepare('SELECT * FROM matches WHERE id = ?').bind(id).first<Record<string, unknown>>();
/** Everything stored anywhere, as text: the room's tables, D1, and every R2 object with its metadata. */
async function stored(id: string): Promise<string> {
  const room = await runInDurableObject(roomOf(id), (_room, state) => JSON.stringify(['meta', 'events'].map((t) => state.storage.sql.exec(`SELECT * FROM "${t}"`).toArray())));
  const tables = [(await E.DB.prepare('SELECT * FROM matches').all()).results, (await E.DB.prepare('SELECT * FROM creations').all()).results];
  let bucket = '';
  for (const object of (await E.REPLAYS.list({ include: ['customMetadata', 'httpMetadata'] })).objects) bucket += JSON.stringify([object.key, object.customMetadata, object.httpMetadata]) + (await (await E.REPLAYS.get(object.key))!.text());
  return room + JSON.stringify(tables) + bucket;
}

describe('a match with a commentary', () => {
  it('keeps the replay when the match ends, then the notes and shots, and says how it stands all the way', async () => {
    const made = await create({ commentary: COMMENTARY });
    const check = async (when: string) => {
      const text = await stored(made.id);
      expect(text, when).toContain(made.id);
    };
    // The runner got the commentator's model, with the server's spending limit for it. There is no key to pass on.
    expect((await fake(made.id).look()).request!.commentary).toEqual({ ...COMMENTARY, budgets: { maxUsd: 5 }, form: [{ faction: 'Red', model: 'anthropic/claude-test', played: 0, won: 0, recent: [], meetings: [] }], arena: { digest: [], scouts: [{ faction: 'Red', model: 'anthropic/claude-test', films: [] }] } }); // and the form guide for the writers' room
    expect(await info(made.id)).toMatchObject({ status: 'prep', commentary: { state: 'running', model: 'claude-commentator', usd: null, error: null, notesUrl: null, shotsUrl: null } });
    expect(await row(made.id)).toMatchObject({ status: 'running', commentary: 'running', notes_key: null, shots_key: null });
    await check('after creation');

    const watcher = await watch(made.id);
    await push(made.id, [...OPENING, ...MIDDLE, ...MATCH_OVER]);
    // The match is over: its replay and result are on record at once, while the commentary runs.
    const during = await until(() => info(made.id), (m) => m.status === 'commentary' && (m.replayUrl ?? '') !== '' && m.factions[0].place !== null, 'the commentary phase');
    expect(during).toMatchObject({ ticks: 120, finished: null, factions: [{ place: 1 }, { place: 0 }], commentary: { state: 'running', usd: 0, notesUrl: null } });
    await until(() => row(made.id), (r) => r?.replay_key != null, 'the replay to be on record');
    expect(await row(made.id)).toMatchObject({ status: 'running', ticks: 120, replay_key: `replays/${made.id}.replay.gz`, commentary: 'running' });
    const early = await get(`/api/matches/${made.id}/replay`);
    expect(early.headers.get('cache-control')).toBe('no-store');
    expect(new TextDecoder().decode(await early.arrayBuffer())).toContain('"k":"end"');
    expect((await E.REPLAYS.get(`replays/${made.id}.replay.gz`))!.customMetadata).toMatchObject({ complete: 'true' });
    expect((await fake(made.id).look()).replays).toBe(1);
    for (const what of ['notes', 'shots']) expect([(await get(`/api/matches/${made.id}/${what}`)).status, await (await get(`/api/matches/${made.id}/${what}`)).json()]).toEqual([404, { error: `there are no ${what} yet` }]);
    // It still holds its slot, and is listed as going on.
    const gallery = (await (await get('/api/matches')).json()) as GalleryPage;
    expect([gallery.matches.length, gallery.running!.map((m) => m.status)]).toEqual([0, ['commentary']]);
    await check('during the commentary');

    // A round later, and then the end: the files are fetched and kept beside the replay.
    await push(made.id, [status('commentary', telling('running'))]);
    await until(() => info(made.id), (m) => m.commentary?.usd === 0.07, 'the round');
    await fake(made.id).setFiles({ notes: NOTES, shots: SHOTS });
    await push(made.id, [WRITTEN]);
    expect(await watcher.closed).toBe(1000);
    expect(watcher.messages.filter((m) => m.type === 'status').map((m) => [m.phase, m.commentary?.state])).toEqual([['prep', undefined], ['running', undefined], ['running', undefined], ['commentary', 'running'], ['commentary', 'running'], ['done', 'done']]);
    const done = await until(() => info(made.id), (m) => m.status === 'done', 'done');
    expect(done).toMatchObject({
      status: 'done', ticks: 120, error: null, replayUrl: `/api/matches/${made.id}/replay`,
      commentary: { state: 'done', model: 'claude-commentator', usd: 0.07, error: null, notesUrl: `/api/matches/${made.id}/notes`, shotsUrl: `/api/matches/${made.id}/shots`, tagline: 'Two bots, no shots' },
    });
    expect(await row(made.id)).toMatchObject({ status: 'done', commentary: 'done', commentary_error: null, notes_key: `replays/${made.id}.notes.json`, shots_key: `replays/${made.id}.shots.json`, tagline: 'Two bots, no shots' });
    expect(JSON.parse((await row(made.id))!.commentary_spend as string)).toEqual({ model: 'claude-commentator', usd: 0.07, toolCalls: 9, outputTokens: 400 });
    expect((await E.REPLAYS.list()).objects.map((o) => o.key).sort()).toEqual([`replays/${made.id}.notes.json`, `replays/${made.id}.replay.gz`, `replays/${made.id}.shots.json`]);
    expect((await fake(made.id).look()).replays).toBe(1); // the replay was not fetched again

    // The files as the API serves them: the runner's bytes, as JSON, as data.
    for (const [what, text] of [['notes', NOTES], ['shots', SHOTS]]) {
      const r = await get(`/api/matches/${made.id}/${what}`);
      expect([r.status, r.headers.get('content-type'), r.headers.get('x-content-type-options')]).toEqual([200, 'application/json', 'nosniff']);
      expect(r.headers.get('cache-control')).toBe('no-cache'); // a later commentary replaces them
      expect(await r.text()).toBe(text);
      expect((await post(`/api/matches/${made.id}/${what}`, {})).status).toBe(405);
    }
    // The gallery says the match has a cut.
    const listed = ((await (await get('/api/matches')).json()) as GalleryPage).matches;
    expect(listed.map((m) => [m.id, m.commentary?.shotsUrl])).toEqual([[made.id, `/api/matches/${made.id}/shots`]]);
    await until(() => fake(made.id).look(), (s) => s.halted, 'the runner to be shut down');
    await check('when done');
  });

  it('a match without one says so, and has no notes or shots', async () => {
    const made = await create();
    expect((await fake(made.id).look()).request!.commentary).toBeUndefined();
    await play(made.id);
    expect((await info(made.id)).commentary).toBeNull();
    expect(await row(made.id)).toMatchObject({ commentary: 'none', commentary_spend: null, notes_key: null });
    expect(await (await get(`/api/matches/${made.id}/notes`)).json()).toEqual({ error: 'this match has no commentary' });
    expect((await get('/api/matches/aaaaaaaaaaaaaaaa/shots')).status).toBe(404);
  });

  it('keeps notes alone', async () => {
    const made = await create({ commentary: COMMENTARY });
    await fake(made.id).setFiles({ notes: NOTES });
    await push(made.id, [...OPENING, ...MATCH_OVER, status('done', telling('done', { hasNotes: true, hasShots: false, finished: false, shots: 0, message: 'the tool-call budget ran out; what was written is kept' }))]);
    const done = await until(() => info(made.id), (m) => m.status === 'done', 'done');
    expect(done.commentary).toMatchObject({ state: 'done', notesUrl: `/api/matches/${made.id}/notes`, shotsUrl: null, error: 'the tool-call budget ran out; what was written is kept' });
    expect(JSON.parse(await (await get(`/api/matches/${made.id}/notes`)).text()).summary).toBe('A quiet match.');
    expect(await (await get(`/api/matches/${made.id}/shots`)).json()).toEqual({ error: 'this match has no shots' });
  });

  it('a finish tried again keeps the voiced shots file, and does not score the match again', async () => {
    // jvy5527rkpzdigur, 2026-12-15: the room was reset (out of memory) after writing the row, so its alarm finished
    // the match again; by then the studio had pointed the row at the voiced shots, and the retry put the plain ones back.
    const made = await create({ commentary: COMMENTARY });
    await fake(made.id).setFiles({ notes: NOTES, shots: SHOTS });
    await push(made.id, [...OPENING, ...MIDDLE, ...MATCH_OVER, WRITTEN]);
    await until(() => info(made.id), (m) => m.status === 'done', 'done');
    const voiced = `replays/${made.id}.shots.voiced.77.json`;
    await E.DB.prepare('UPDATE matches SET shots_key = ?, interest = 12345 WHERE id = ?').bind(voiced, made.id).run();
    // As if the room had been reset in the middle of its finish: still finishing, its alarm tries again.
    const scored = await runInDurableObject(roomOf(made.id), (room) => {
      const m = (room as any).meta;
      m.state = 'finishing';
      (room as any).save();
      return m.scored;
    });
    expect(scored).toBe(true);
    await runDurableObjectAlarm(roomOf(made.id));
    await until(() => runInDurableObject(roomOf(made.id), (room) => (room as any).meta.state), (s) => s === 'done', 'finished again');
    expect(await row(made.id)).toMatchObject({ status: 'done', notes_key: `replays/${made.id}.notes.json`, shots_key: voiced, interest: 12345 });
  });
});

describe('when the commentary goes wrong', () => {
  it('a commentary that failed leaves the match done, with its replay and the reason', async () => {
    const made = await create({ commentary: COMMENTARY });
    await push(made.id, [...OPENING, ...MATCH_OVER, status('done', telling('failed', { notes: 0, shots: 0, message: 'the commentator\'s model could not be used: endpoint answered 401, before a note or a shot was written' }))]);
    const done = await until(() => info(made.id), (m) => m.status === 'done', 'done');
    expect(done).toMatchObject({ status: 'done', error: null, replayUrl: `/api/matches/${made.id}/replay`, commentary: { state: 'failed', notesUrl: null, shotsUrl: null } });
    expect(done.commentary!.error).toMatch(/could not be used: endpoint answered 401/);
    expect(await row(made.id)).toMatchObject({ status: 'done', commentary: 'failed', error: null });
    expect(await (await get(`/api/matches/${made.id}/notes`)).json()).toEqual({ error: 'this match has no notes' });
    // It is in the gallery like any finished match, without a cut.
    expect(((await (await get('/api/matches')).json()) as GalleryPage).matches.map((m) => m.commentary?.state)).toEqual(['failed']);
  });

  it('a runner lost during the commentary costs the commentary only: the match is done and its replay kept', async () => {
    const made = await create({ commentary: COMMENTARY });
    const watcher = await watch(made.id);
    await push(made.id, [...OPENING, ...MATCH_OVER]);
    await until(() => row(made.id), (r) => r?.replay_key != null, 'the replay to be on record');
    await fake(made.id).crash();
    expect(await watcher.closed).toBe(1000);
    const last = watcher.messages[watcher.messages.length - 1];
    expect(last).toMatchObject({ type: 'status', phase: 'done', tick: 120, commentary: { state: 'failed', model: 'claude-commentator' } });
    expect(last.commentary.message).toMatch(/^the commentary was lost: lost the runner/);
    const done = await until(() => info(made.id), (m) => m.status === 'done', 'done');
    expect(done).toMatchObject({ status: 'done', ticks: 120, error: null, replayUrl: `/api/matches/${made.id}/replay`, factions: [{ place: 1 }, { place: 0 }] });
    expect(done.commentary).toMatchObject({ state: 'failed', notesUrl: null });
    expect(new TextDecoder().decode(await (await get(`/api/matches/${made.id}/replay`)).arrayBuffer())).toContain('"k":"end"');
    expect(await row(made.id)).toMatchObject({ status: 'done', commentary: 'failed' });
    // The slot is free again.
    const next = await create();
    await play(next.id);
  });

  it('a commentary that does not stop when asked is given up on, and the match is done', async () => {
    const made = await create({ commentary: COMMENTARY });
    await push(made.id, [...OPENING, ...MATCH_OVER]);
    await until(() => info(made.id), (m) => m.status === 'commentary', 'the commentary phase');
    // The admin may stop it, as a match is stopped.
    expect((await post(`/api/admin/matches/${made.id}/stop`, {})).status).toBe(202);
    expect((await fake(made.id).look()).stopped).toBe(true);
    await runInDurableObject(roomOf(made.id), (room) => { (room as any).meta.stopRequested = Date.now() - 181_000; (room as any).save(); });
    await runDurableObjectAlarm(roomOf(made.id));
    const done = await until(() => info(made.id), (m) => m.status === 'done', 'done');
    expect(done.commentary).toMatchObject({ state: 'failed', error: 'the commentary was lost: the match did not stop when asked' });
    expect(done.replayUrl).not.toBeNull();
    expect((await fake(made.id).look()).halted).toBe(true);
  });

  it('tries again for files that cannot be fetched, then gives up on them and says so', async () => {
    const made = await create({ commentary: COMMENTARY });
    await fake(made.id).setFiles({ notes: NOTES, shots: SHOTS });
    await fake(made.id).breakFiles(true);
    await push(made.id, [...OPENING, ...MATCH_OVER, WRITTEN]);
    await until(() => runInDurableObject(roomOf(made.id), (room) => (room as any).meta.attempts as number), (n) => n === 1, 'the first try');
    expect((await info(made.id)).status).toBe('commentary'); // still saving
    await fake(made.id).breakFiles(false);
    expect(await runDurableObjectAlarm(roomOf(made.id))).toBe(true);
    expect((await until(() => info(made.id), (m) => m.status === 'done', 'done')).commentary).toMatchObject({ state: 'done', notesUrl: `/api/matches/${made.id}/notes`, shotsUrl: `/api/matches/${made.id}/shots` });

    const other = await create({ commentary: COMMENTARY });
    await fake(other.id).setFiles({ notes: NOTES, shots: 'not json' });
    await push(other.id, [...OPENING, ...MATCH_OVER, WRITTEN]);
    await until(() => runInDurableObject(roomOf(other.id), (room) => (room as any).meta.attempts as number), (n) => n === 1, 'the first try');
    await runDurableObjectAlarm(roomOf(other.id));
    await runDurableObjectAlarm(roomOf(other.id));
    const kept = await until(() => info(other.id), (m) => m.status === 'done', 'done');
    // The notes were sound and are kept; the shots are not there.
    expect(kept.commentary).toMatchObject({ state: 'done', notesUrl: `/api/matches/${other.id}/notes`, shotsUrl: null });
    expect(kept.commentary!.error).toMatch(/^the commentary could not be saved: /);

    const none = await create({ commentary: COMMENTARY });
    await fake(none.id).breakFiles(true);
    await push(none.id, [...OPENING, ...MATCH_OVER, WRITTEN]);
    await until(() => runInDurableObject(roomOf(none.id), (room) => (room as any).meta.attempts as number), (n) => n === 1, 'the first try');
    await runDurableObjectAlarm(roomOf(none.id));
    await runDurableObjectAlarm(roomOf(none.id));
    const lost = await until(() => info(none.id), (m) => m.status === 'done', 'done');
    expect(lost.commentary).toMatchObject({ state: 'failed', notesUrl: null, shotsUrl: null });
    expect(lost.commentary!.error).toMatch(/the runner answered 500 for the notes/);
    expect(lost.replayUrl).not.toBeNull();
  });

  it('a match that fails takes its commentary with it; one whose runner never said a word of it has none', async () => {
    const made = await create({ commentary: COMMENTARY });
    await push(made.id, [...OPENING, { type: 'error', message: 'the model could not be used', fatal: true }, { type: 'status', phase: 'failed', tick: 2, tickCap: 300, spend: SPEND, spendUsd: 0.42, message: 'the model could not be used' }]);
    const failed = await until(() => info(made.id), (m) => m.status === 'failed', 'failed');
    expect(failed.commentary).toMatchObject({ state: 'failed', error: 'the match failed, so no commentary was written' });
    expect(await row(made.id)).toMatchObject({ status: 'failed', commentary: 'failed' });

    // An older runner image, say, that knows nothing of commentaries: the match is done as ever.
    const silent = await create({ commentary: COMMENTARY });
    await push(silent.id, [...OPENING, ...CLOSING]);
    const done = await until(() => info(silent.id), (m) => m.status === 'done', 'done');
    expect(done.commentary).toMatchObject({ state: 'failed', error: 'the runner said nothing of the commentary' });

    // And one that could not be started at all.
    const response = await post('/api/admin/matches', matchBody({ map: 'runner-down', commentary: COMMENTARY }));
    expect(response.status).toBe(502);
    const rows = (await E.DB.prepare("SELECT commentary FROM matches WHERE map = 'runner-down'").all<{ commentary: string }>()).results;
    expect(rows).toEqual([{ commentary: 'failed' }]);
  });
});

describe('checking a commentary', () => {
  it('refuses a bad one, creating nothing, and holds the spending limit to the server\'s', async () => {
    const bad: [unknown, RegExp][] = [
      [true, /commentary: must be an object/],
      [{ ...COMMENTARY, adapter: 'anthropic' }, /commentary: unknown field "adapter"/],
      [{ ...COMMENTARY, model: undefined }, /commentary\.model/],
      [{ ...COMMENTARY, apiKey: 'sk-commentator-0123456789' }, /commentary: unknown field "apiKey"/],
      [{ ...COMMENTARY, baseUrl: 'https://commentary.example.net/v1' }, /commentary: unknown field "baseUrl"/],
      [{ ...COMMENTARY, effort: 'HIGH' }, /commentary\.effort/],
      [{ ...COMMENTARY, vision: true }, /commentary: unknown field "vision"/],
      [{ ...COMMENTARY, budgets: 5 }, /commentary\.budgets: must be an object/],
      [{ ...COMMENTARY, budgets: { contextTokens: 1 } }, /commentary\.budgets: unknown field "contextTokens"/],
      [{ ...COMMENTARY, budgets: { maxUsd: 0 } }, /commentary\.budgets\.maxUsd: must be a number above 0/],
      [{ ...COMMENTARY, budgets: { toolCalls: '9' } }, /commentary\.budgets\.toolCalls/],
    ];
    for (const [commentary, message] of bad) {
      const response = await post('/api/matches', matchBody({ commentary }));
      const body = (await response.json()) as { error: string };
      expect([response.status, body.error], JSON.stringify(commentary)).toEqual([400, expect.stringMatching(message)]);
      expect(body.error).not.toContain('sk-commentator');
    }
    expect((await E.DB.prepare('SELECT COUNT(*) AS n FROM matches').first<{ n: number }>())!.n).toBe(0);

    // What is asked for goes on to the runner, which has the last word; the spending limit is never above 15.
    const made = await create({ commentary: { model: 'openai/gpt-x', effort: 'high', budgets: { toolCalls: 30, outputTokens: 9e9, maxUsd: 500 } } });
    expect((await fake(made.id).look()).request!.commentary).toEqual({ model: 'openai/gpt-x', effort: 'high', budgets: { toolCalls: 30, outputTokens: 9e9, maxUsd: 15 }, form: [{ faction: 'Red', model: 'anthropic/claude-test', played: 0, won: 0, recent: [], meetings: [] }], arena: { digest: [], scouts: [{ faction: 'Red', model: 'anthropic/claude-test', films: [] }] } });
    const less = await create({ ...playedBy('anthropic/claude-two'), commentary: { ...COMMENTARY, budgets: { maxUsd: 0.25 } } });
    expect((await fake(less.id).look()).request!.commentary!.budgets).toEqual({ maxUsd: 0.25 });
  });
});
