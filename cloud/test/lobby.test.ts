// Ranked matches on the Worker: the lobby pairs two signed-in teams (cloud/src/lobby.ts), their match is a ranked
// challenge played like any other, and the ladder (cloud/src/ladder.ts) rates it once it is done; the admin can void it.
import { afterEach, describe, expect, it } from 'vitest';
import type { ChallengeInfo, LadderPage, LobbyReply, TeamPage } from '../../src/server/api';
import type { WaitReply } from '../../src/harness/team';
import { sha256Hex } from '../src/challenge';
import { CLOSING, E, app, BASE, cleanUp, created, get, post, postAs, push, signIn, info, until } from './helpers';

afterEach(async () => { await cleanUp(); await E.DB.exec('DELETE FROM challenges'); await E.DB.exec('DELETE FROM lobby'); });

const HEADER = { k: 'header', version: 2, seed: 7, factions: [{ name: 'Lobby-A', site: 0, model: 'team' }, { name: 'Lobby-B', site: 1, model: 'team' }] };
const seatOf = async (name: string): Promise<{ token: string; hash: string }> => { const token = `seat-${name}-${'x'.repeat(30)}`; return { token, hash: await sha256Hex(token) }; };

describe('the lobby and the ladder', () => {
  it('pairs two queued teams into a ranked match, which the ladder rates when it is done and drops when void', async () => {
    const a = await signIn('Lobby-A'), b = await signIn('Lobby-B');
    const sa = await seatOf('a'), sb = await seatOf('b');
    expect((await post('/api/lobby', { seat: sa.hash })).status).toBe(401);
    expect((await postAs(a, '/api/lobby', { seat: 'short' })).status).toBe(400);
    const joined = await (await postAs(a, '/api/lobby', { seat: sa.hash })).json() as LobbyReply;
    expect(joined).toMatchObject({ waiting: true, retry: 3, text: expect.stringMatching(/^Lobby-A is in the queue for a ranked match/) });
    expect(JSON.stringify((await E.DB.prepare('SELECT * FROM lobby').all()).results)).not.toContain(sa.token);
    expect((await (await get('/api/ladder')).json() as LadderPage).queued).toBe(1);
    await postAs(b, '/api/lobby', { seat: sb.hash });
    // A's wait pairs them; B is told on its next.
    const pa = await (await postAs(a, '/api/lobby/wait')).json() as LobbyReply;
    expect(pa).toMatchObject({ code: expect.stringMatching(/^[a-hjkmnp-z2-9]{12}$/), opponent: 'Lobby-B' });
    const pb = await (await postAs(b, '/api/lobby/wait')).json() as LobbyReply;
    expect(pb).toMatchObject({ code: pa.code, opponent: 'Lobby-A' });
    expect(await (await postAs(b, '/api/lobby/wait')).json()).toEqual({ over: true, text: 'You are not in the queue: `orewar queue` joins it.' });
    const c = await (await get(`/api/challenges/${pa.code}`)).json() as ChallengeInfo;
    expect(c).toMatchObject({ status: 'accepted', ranked: true });
    // Its door knows each team by the seat its kit made.
    const door = (token: string) => app.fetch(new Request(`${BASE}/api/challenges/${pa.code}/door/wait`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}' })).then((r) => r.json() as Promise<WaitReply>);
    await door(sa.token);
    expect((await door(sb.token)).text).toBe('Both teams are here: the match is starting.');
    const id = (await (await get(`/api/challenges/${pa.code}`)).json() as ChallengeInfo).matchId!;
    created.push(id);
    // Queued again while playing: refused.
    expect((await postAs(a, '/api/lobby', { seat: sa.hash })).status).toBe(409);
    await push(id, [{ type: 'lines', lines: [HEADER] }, ...CLOSING]);
    await until(() => info(id), (m) => m.status === 'done', 'the ranked match to finish');
    // CLOSING places the second faction first.
    const winner = c.teams[1].name, loser = c.teams[0].name;
    const ladder = await (await get('/api/ladder')).json() as LadderPage;
    expect(ladder.placement.map((t) => t.handle).sort()).toEqual(['Lobby-A', 'Lobby-B']);
    const page = await (await get(`/api/teams/${encodeURIComponent(winner)}`)).json() as TeamPage;
    expect(page.matches).toEqual([expect.objectContaining({ id, opponent: loser, result: 'won' })]);
    expect((await get('/api/teams/nobody-here')).status).toBe(404);
    // Voided by the admin, it counts for nobody; stood again, it does.
    expect((await post(`/api/admin/matches/${id}/void`, {})).status).toBe(400);
    expect(await (await post(`/api/admin/matches/${id}/void`, { reason: 'traded wins' })).json()).toEqual({ id, void: 'Void: traded wins.'.slice(0, -1) });
    expect((await (await get(`/api/teams/${encodeURIComponent(winner)}`)).json() as TeamPage).matches).toEqual([]);
    await post(`/api/admin/matches/${id}/void`, { reason: null });
    expect((await (await get(`/api/teams/${encodeURIComponent(winner)}`)).json() as TeamPage).matches).toHaveLength(1);
    expect((await app.fetch(new Request(`${BASE}/api/admin/matches/${id}/void`, { method: 'POST', body: '{"reason":"x"}' }))).status).toBe(401);
  });

  it('leaves the queue, and is closed when challenges are', async () => {
    const a = await signIn('Lobby-C');
    await postAs(a, '/api/lobby', { seat: 'c'.repeat(64) });
    expect(await (await postAs(a, '/api/lobby/leave')).json()).toEqual({ over: true, text: 'Out of the queue.' });
    expect(await (await postAs(a, '/api/lobby/leave')).json()).toEqual({ over: true, text: 'You were not in the queue.' });
    expect((await get('/api/lobby')).status).toBe(405);
  });
});
