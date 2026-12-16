// A commentary asked for after a match is over (afterword.ts): its own runner, the saved replay, the files and the row.
import { runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import { E, cleanUp, create, fake, get, info, play, post } from './helpers';
import { afterwordRunnerName } from '../src/afterword';

afterEach(cleanUp);

const NOTES = JSON.stringify({ version: 1, replay: 'ab'.repeat(32), author: 'claude-late', summary: 'Seen afterwards.', tagline: 'Seen afterwards', notes: [] });
const SHOTS = JSON.stringify({ version: 1, replay: 'ab'.repeat(32), author: 'claude-late', title: 'Late cut', shots: [] });
const row = (id: string) => E.DB.prepare('SELECT * FROM matches WHERE id = ?').bind(id).first<Record<string, unknown>>();
const job = (id: string) => E.JOBS.get(E.JOBS.idFromName(id));
const runnerOf = (id: string) => fake(afterwordRunnerName(id));
const ask = (id: string, body: unknown, headers?: Record<string, string>) => post(`/api/admin/matches/${id}/commentary`, body, headers);

describe('a commentary on a finished match', () => {
  it('runs on a runner of its own with the saved replay, then saves the files and the row', async () => {
    const made = await create({ map: 'faultline', factions: [{ name: 'Red', adapter: 'scripted' }, { name: 'Blue', adapter: 'scripted' }] });
    // Not before the match is over.
    expect((await ask(made.id, { model: 'claude-late' })).status).toBe(409);
    await play(made.id);
    expect((await info(made.id)).commentary).toBeNull();

    // The admin only, and the body is checked as a match's commentary is.
    expect((await ask(made.id, { model: 'claude-late' }, { 'cf-access-jwt-assertion': 'forged' })).status).toBe(401);
    expect((await ask(made.id, { model: 'claude-late', apiKey: 'x' })).status).toBe(400);
    expect((await ask('nosuchmatch00000', { model: 'claude-late' })).status).toBe(404);

    const started = await ask(made.id, { model: 'claude-late', budgets: { maxUsd: 99 } });
    expect(started.status).toBe(202);
    const sent = (await runnerOf(made.id).afterwordSent())!;
    expect(sent.replay).toContain('"k":"end"'); // the replay saved when the match ended
    expect(JSON.parse(sent.asked)).toEqual({ model: 'claude-late', budgets: { maxUsd: 15 }, form: [], arena: { digest: [], scouts: [] } }); // held to the server's limit
    expect(await info(made.id)).toMatchObject({ status: 'done', commentary: { state: 'running', model: 'claude-late', notesUrl: null } });
    expect((await ask(made.id, { model: 'claude-late' })).status).toBe(409); // one at a time

    // Still going: the job asks again later.
    await runDurableObjectAlarm(job(made.id));
    expect(await (await get(`/api/matches/${made.id}`)).json()).toMatchObject({ commentary: { state: 'running' } });

    // Over: the files go beside the replay, under keys of their own, and the row says so.
    await runnerOf(made.id).setFiles({ notes: NOTES, shots: SHOTS });
    await runnerOf(made.id).setHealth({ phase: 'done', commentary: { state: 'done', model: 'claude-late', round: 1, toolCalls: 9, outputTokens: 300, notes: 0, shots: 0, usd: 0.05, hasNotes: true, hasShots: true, finished: true } });
    await runDurableObjectAlarm(job(made.id));
    const r = (await row(made.id))!;
    expect(r).toMatchObject({ status: 'done', commentary: 'done', commentary_error: null, notes_key: expect.stringMatching(new RegExp(`^replays/${made.id}\\.notes\\.\\d+\\.json$`)), shots_key: expect.stringMatching(/\.shots\.\d+\.json$/) });
    expect(JSON.parse(r.commentary_spend as string)).toEqual({ model: 'claude-late', usd: 0.05, toolCalls: 9, outputTokens: 300 });
    expect(await info(made.id)).toMatchObject({ commentary: { state: 'done', model: 'claude-late', usd: 0.05, notesUrl: `/api/matches/${made.id}/notes`, tagline: 'Seen afterwards' } });
    expect(await (await get(`/api/matches/${made.id}/notes`)).text()).toBe(NOTES);
    expect((await runnerOf(made.id).look()).halted).toBe(true);
    expect(await job(made.id).status()).toMatchObject({ state: 'done', model: 'claude-late', error: null });

    // A later one that fails leaves the files of this one where they were.
    expect((await ask(made.id, { model: 'claude-later' })).status).toBe(202);
    await runnerOf(made.id).setHealth({ phase: 'done', commentary: { state: 'failed', model: 'claude-later', round: 0, toolCalls: 0, outputTokens: 0, notes: 0, shots: 0, usd: 0, message: 'no notes' } });
    await runDurableObjectAlarm(job(made.id));
    expect(await row(made.id)).toMatchObject({ commentary: 'done', notes_key: r.notes_key, commentary_spend: r.commentary_spend, commentary_error: null });
    expect(await job(made.id).status()).toMatchObject({ state: 'failed', model: 'claude-later', error: 'no notes' });
  });

  it('refuses a replay the runner cannot read, and leaves nothing running', async () => {
    const made = await create({ map: 'faultline', factions: [{ name: 'Red', adapter: 'scripted' }, { name: 'Blue', adapter: 'scripted' }] });
    await play(made.id);
    const key = (await row(made.id))!.replay_key as string;
    await E.REPLAYS.put(key, 'BROKEN');
    const refused = await ask(made.id, { model: 'claude-late' });
    expect([refused.status, ((await refused.json()) as { error: string }).error]).toEqual([400, 'the replay: it has no end']);
    expect(await row(made.id)).toMatchObject({ commentary: 'none' });
    expect(await job(made.id).status()).toBeNull();
  });
});
