// Challenges on the Worker: a link that starts a match between two teams (cloud/src/challenge.ts), with its rows in
// D1, its match in a room like any other, and each team's commands sent on to the runner's door.
import { afterEach, describe, expect, it } from 'vitest';
import type { ChallengeInfo, CreateChallengeResponse, GalleryPage, MatchInfo } from '../../src/server/api';
import type { WaitReply } from '../../src/harness/team';
import { CHALLENGE, sha256Hex, viewKeyOf } from '../src/challenge';
const createHashHex = (t: string): Promise<string> => sha256Hex(t);
import { d1Challenges } from '../src/challenge-store';
import { challengesApi, type ChallengeHost } from '../src/challenges';
import { BASE, CLOSING, E, app, cleanUp, created, fake, get, info, post, postAs, push, signIn, until } from './helpers';
import { d1Accounts } from '../src/account-store';

afterEach(async () => { await cleanUp(); await E.DB.exec("DELETE FROM challenges"); });

const HEADER = { k: 'header', version: 2, seed: 7, factions: [{ name: 'Aces', site: 0, model: 'team' }, { name: 'Bees', site: 1, model: 'team' }] };
/** A team's command at its challenge's door. */
const door = (code: string, token: string, path: string, body?: unknown): Promise<Response> => app.fetch(new Request(`${BASE}/api/challenges/${code}/door${path}`, {
  method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
}));
const wait = async (code: string, token: string): Promise<WaitReply & { retry?: number }> => (await door(code, token, '/wait', {})).json();
const challenge = async (code: string): Promise<ChallengeInfo> => (await get(`/api/challenges/${code}`)).json();
/** A challenge made by Aces and accepted by Bees. */
async function accepted(a = 'Aces', b = 'Bees'): Promise<{ code: string; aces: string; bees: string }> {
  const made = await (await postAs(await signIn(a), '/api/challenges')).json() as CreateChallengeResponse;
  const took = await (await postAs(await signIn(b), `/api/challenges/${made.code}/accept`)).json() as { token: string };
  return { code: made.code, aces: made.token, bees: took.token };
}
/** The same, with both teams waiting and its match begun. */
async function playing(a?: string, b?: string): Promise<{ code: string; aces: string; bees: string; id: string }> {
  const c = await accepted(a, b);
  await wait(c.code, c.aces);
  expect((await wait(c.code, c.bees)).text).toBe('Both teams are here: the match is starting.');
  const id = (await challenge(c.code)).matchId!;
  created.push(id);
  return { ...c, id };
}

describe('challenges', () => {
  it('makes a challenge that is open for a day, and keeps no team\'s token', async () => {
    const response = await postAs(await signIn('Aces'), '/api/challenges');
    expect(response.status).toBe(201);
    const made = await response.json() as CreateChallengeResponse;
    expect(made.code).toMatch(/^[a-hjkmnp-z2-9]{12}$/);
    expect(made.url).toBe(`/c/${made.code}`);
    expect(made.expires - Date.now()).toBeGreaterThan(CHALLENGE.ttlMs - 5000);
    expect(await challenge(made.code)).toMatchObject({ code: made.code, status: 'open', teams: [{ name: 'Aces', waiting: false }], matchId: null, matchUrl: null, error: null });
    const row = await E.DB.prepare('SELECT * FROM challenges WHERE code = ?').bind(made.code).first<Record<string, unknown>>();
    expect(JSON.stringify(row)).not.toContain(made.token);
    expect(row!.hash_a).toBe(await sha256Hex(made.token));
    // Its page is the challenge page, whatever the code.
    expect(await (await get(`/c/${made.code}`)).text()).toBe('asset /challenge');
    expect(await (await get('/c/assets/app.js')).text()).toBe('asset /assets/app.js');
  });

  it('refuses what is not a challenge request', async () => {
    // Made and accepted only by a signed-in team.
    expect((await post('/api/challenges', {})).status).toBe(401);
    expect((await postAs('owt_' + 'x'.repeat(43), '/api/challenges')).status).toBe(401);
    const aces = await signIn('Aces');
    expect((await postAs(aces, '/api/challenges', 'not json')).status).toBe(400);
    expect((await get('/api/challenges')).status).toBe(405);
    expect((await get('/api/challenges/abcdefghjkmn')).status).toBe(404);
    expect((await get('/api/challenges/nonsense')).status).toBe(404);
    expect((await post('/api/challenges/abcdefghjkmn/accept', {})).status).toBe(401);
    expect((await postAs(await signIn('Bees'), '/api/challenges/abcdefghjkmn/accept')).status).toBe(404);
    expect((await door('abcdefghjkmn', 'x', '/wait', {})).status).toBe(404);
    const made = await (await postAs(aces, '/api/challenges')).json() as CreateChallengeResponse;
    expect((await post(`/api/challenges/${made.code}`, {})).status).toBe(405);
    expect((await get(`/api/challenges/${made.code}/accept`)).status).toBe(405);
    expect((await app.fetch(new Request(`${BASE}/api/challenges/${made.code}/door/wait`, { method: 'DELETE' }))).status).toBe(405);
    expect((await door(made.code, 'not-a-token', '/wait', {})).status).toBe(401);
    expect((await door(made.code, '', '/tools')).status).toBe(401);
  });

  it('counts making a challenge against the address\'s rate limit, as a match is', async () => {
    const from = { 'cf-connecting-ip': '198.51.100.77' };
    for (let i = 0; i < 3; i++) expect((await postAs(await signIn(`Team${i}`), '/api/challenges', {}, from)).status).toBe(201);
    const refused = await postAs(await signIn('Team3'), '/api/challenges', {}, from);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('is accepted once, by another team, and taken back only while open', async () => {
    const aces = await signIn('Aces');
    const made = await (await postAs(aces, '/api/challenges')).json() as CreateChallengeResponse;
    expect(made.name).toBe('Aces');
    // One open challenge a team.
    expect((await postAs(aces, '/api/challenges')).status).toBe(409);
    expect((await postAs(aces, `/api/challenges/${made.code}/accept`)).status).toBe(409);
    expect((await postAs(await signIn('Bees'), `/api/challenges/${made.code}/withdraw`)).status).toBe(404);
    const took = await postAs(await signIn('Bees'), `/api/challenges/${made.code}/accept`);
    expect(took.status).toBe(200);
    const { token } = await took.json() as { token: string };
    expect(token).not.toBe(made.token);
    expect((await postAs(await signIn('Cees'), `/api/challenges/${made.code}/accept`)).status).toBe(409);
    expect(await challenge(made.code)).toMatchObject({ status: 'accepted', teams: [{ name: 'Aces' }, { name: 'Bees' }] });
    expect((await postAs(aces, `/api/challenges/${made.code}/withdraw`)).status).toBe(409);
    // A challenge still open is taken back, and then nobody can take it up.
    const cees = await signIn('Cees');
    const other = await (await postAs(cees, '/api/challenges')).json() as CreateChallengeResponse;
    expect(await (await postAs(cees, `/api/challenges/${other.code}/withdraw`)).json()).toEqual({ withdrawn: other.code });
    expect((await postAs(await signIn('Dees'), `/api/challenges/${other.code}/accept`)).status).toBe(410);
    expect((await challenge(other.code)).status).toBe('expired');
    const row = await E.DB.prepare('SELECT team_a, team_b, status FROM challenges WHERE code = ?').bind(made.code).first<Record<string, unknown>>();
    expect(row!.team_a).toMatch(/^[0-9a-f]{18}$/);
    expect(row!.team_b).toMatch(/^[0-9a-f]{18}$/);
  });

  it('answers git at a team\'s repository for its own token only, on the real router', async () => {
    const ask = (token?: string) => app.fetch(new Request(`${BASE}/api/repo.git/info/refs?service=git-receive-pack`, { headers: token ? { authorization: `Basic ${btoa(`team:${token}`)}` } : {} }));
    expect((await ask()).status).toBe(401);
    expect((await ask('owt_' + 'x'.repeat(43))).status).toBe(401);
    expect((await ask(await signIn('Aces'))).status).toBe(503); // signed in; this server has no repositories
  });

  it('answers a team before the match, when there is no game to ask', async () => {
    const c = await accepted();
    expect(await (await door(c.code, c.aces, '/tools')).json()).toEqual({ tools: [] });
    expect(await (await door(c.code, c.aces, '/practice')).json()).toEqual({ rules: {} });
    expect(await (await door(c.code, c.aces, '/ping', {})).json()).toEqual({ text: 'heard: the match has not begun. `orewar wait` holds until your first wake-up.' });
    const call = await door(c.code, c.bees, '/call', { name: 'queue_build', input: {} });
    expect(call.status).toBe(409);
    expect(await call.json()).toMatchObject({ isError: true, text: expect.stringMatching(/^not your turn: the match has not begun/) });
    expect((await door(c.code, c.bees, '/rules')).status).toBe(409);
  });

  it('starts the match when both teams are waiting: two teams on a fresh map, unlisted, known to the runner by their tokens\' hashes', async () => {
    const c = await accepted();
    expect(await wait(c.code, c.aces)).toEqual({ waiting: true, retry: 3, text: 'Waiting for Bees to run `orewar wait`: the match begins when both teams are waiting.' });
    expect((await challenge(c.code)).teams).toEqual([{ name: 'Aces', waiting: true }, { name: 'Bees', waiting: false }]);
    expect(await wait(c.code, c.bees)).toEqual({ waiting: true, retry: 1, text: 'Both teams are here: the match is starting.' });
    const started = await challenge(c.code);
    expect(started).toMatchObject({ status: 'playing', matchUrl: `/m/${started.matchId}` });
    const id = started.matchId!;
    created.push(id);
    const asked = (await fake(id).look()).request!;
    expect(asked.map).toMatch(/^random-2p-\d+$/);
    // Each side's programs are read from its own repository, on this challenge's branch.
    const repo = new RegExp(`^http://team\\.internal/team-[0-9a-f]{18}/${c.code}$`);
    expect(asked.factions).toEqual([
      { name: 'Aces', adapter: 'team', team: { token: await sha256Hex(c.aces), repo: expect.stringMatching(repo), model: null } },
      { name: 'Bees', adapter: 'team', team: { token: await sha256Hex(c.bees), repo: expect.stringMatching(repo), model: null } },
    ]);
    expect(new Set(asked.factions.map((f) => f.team!.repo)).size).toBe(2);
    expect(JSON.stringify(asked)).not.toContain(c.aces);
    // Its commands go on to the runner's door, each team as itself; a wait is answered by the game.
    expect(await wait(c.code, c.aces)).toEqual({ turn: 1, report: 'report for Aces', keepalive: 5 });
    expect(await (await door(c.code, c.bees, '/call', { name: 'queue_build', input: { design: 'miner' } })).json()).toEqual({ text: 'POST /door/call from Bees: {"name":"queue_build","input":{"design":"miner"}}' });
    expect(await (await door(c.code, c.bees, '/tools')).json()).toEqual({ text: 'GET /door/tools from Bees: ' });
    expect((await door(c.code, c.aces, '/call', { name: 'save_design', input: { source: 'x'.repeat(CHALLENGE.doorBytes) } })).status).toBe(413);
  });

  it('hides the match while it is played, and shows it like any other once it is over', async () => {
    const c = await playing();
    await push(c.id, [{ type: 'lines', lines: [HEADER] }, { type: 'status', phase: 'running', tick: 0, tickCap: 300, spend: [], spendUsd: 0 }]);
    const during = await until(() => info(c.id), (m) => m.status === 'running', 'the match to be running');
    expect(during).toMatchObject({ hidden: true, replayUrl: null, public: false, rated: false });
    expect((await get(`/api/matches/${c.id}/replay`)).status).toBe(403);
    const live = await app.fetch(new Request(`${BASE}/api/matches/${c.id}/live`, { headers: { upgrade: 'websocket' } }));
    expect(live.status).toBe(403);
    expect(await live.json()).toEqual({ error: 'this match is between two teams, and is hidden until it ends: either could see the other from here' });
    const lists = await (await get('/api/matches')).json() as GalleryPage;
    expect([...lists.matches, ...(lists.running ?? [])].map((m) => m.id)).not.toContain(c.id);
    // No picture of the whole map is asked for while it is played: the map starts unexplored for both teams.
    expect((await info(c.id)).overviewUrl ?? null).toBeNull();

    await push(c.id, CLOSING);
    const after = await until(() => info(c.id), (m) => m.status === 'done', 'the match to finish') as MatchInfo;
    expect(after.hidden).toBeUndefined();
    expect(after.replayUrl).toBe(`/api/matches/${c.id}/replay`);
    expect(after.public).toBe(false);
    expect(after.factions.map((f) => [f.name, f.adapter, f.model])).toEqual([['Aces', 'team', 'team'], ['Bees', 'team', 'team']]);
    expect((await get(`/api/matches/${c.id}/replay`)).status).toBe(200);
    // Unlisted, unrated, unscored: nothing of the server's is spent on it but its runner.
    expect(after.interest ?? null).toBeNull();
    const listed = await (await get('/api/matches')).json() as GalleryPage;
    expect(listed.matches.map((m) => m.id)).not.toContain(c.id);
    // The challenge is done, and a wait is told so now that the runner is gone.
    expect((await challenge(c.id.length ? c.code : '')).status).toBe('done');
    await until(async () => (await fake(c.id).look()).halted, (halted) => halted, 'the runner to be shut down');
    expect(await wait(c.code, c.aces)).toEqual({ over: `The match is over. Its result and replay are at /m/${c.id} (this challenge: /c/${c.code}).` });
    const late = await door(c.code, c.bees, '/call', { name: 'queue_build', input: {} });
    expect(late.status).toBe(409);
    expect(await late.json()).toEqual({ text: 'the match is over', isError: true });
  });

  it('says so when the match fails, or its runner cannot be reached for a moment', async () => {
    const c = await playing();
    await fake(c.id).crash();
    // The match is still on record as running: the team is told to ask again.
    expect(await wait(c.code, c.aces)).toEqual({ waiting: true, retry: 3, text: 'The game could not be reached: asking again.' });
    expect((await door(c.code, c.aces, '/call', { name: 'queue_build', input: {} })).status).toBe(503);
    await until(() => info(c.id), (m) => m.status === 'failed', 'the match to fail', 15_000);
    expect((await wait(c.code, c.aces)).over).toMatch(/^The match failed and has no result/);
    expect(await challenge(c.code)).toMatchObject({ status: 'failed', error: expect.any(String) });
  });

  it('waits for a free place when the server is full, and tries again', async () => {
    const first = await playing(), second = await playing('Cees', 'Dees');
    const c = await accepted('Eees', 'Fees');
    await wait(c.code, c.aces);
    expect(await wait(c.code, c.bees)).toEqual({ waiting: true, retry: 15, text: 'The server is running as many matches as it allows: waiting for a free place.' });
    expect((await challenge(c.code)).status).toBe('accepted');
    await push(first.id, [{ type: 'lines', lines: [HEADER] }, ...CLOSING]);
    await until(() => info(first.id), (m) => m.status === 'done', 'a place to come free');
    expect((await wait(c.code, c.aces)).text).toBe('Both teams are here: the match is starting.');
    const id = (await challenge(c.code)).matchId!;
    created.push(id);
    expect(id).not.toBe(second.id);
  });

  it('gives each team a view of its own side by a key that opens nothing else', async () => {
    const c = await accepted();
    const key = async (token: string) => viewKeyOf(await createHashHex(token));
    const view = (k: string, q = '') => app.fetch(new Request(`${BASE}/api/challenges/${c.code}/view${q}`, { headers: { authorization: `Bearer ${k}` } }));
    const aces = await key(c.aces), bees = await key(c.bees);
    expect(await (await view(aces)).json()).toEqual({ faction: 0, events: [], waiting: 'Waiting for both teams to run `orewar wait`.', retry: CHALLENGE.pollS });
    expect((await (await view(bees)).json() as { faction: number }).faction).toBe(1);
    // Not a token, not a token's hash, not another challenge's key: 401.
    expect((await view(c.aces)).status).toBe(401);
    expect((await view(await sha256Hex(c.aces))).status).toBe(401);
    expect((await view('')).status).toBe(401);
    // A view key gives no order.
    expect((await door(c.code, aces, '/ping', {})).status).toBe(401);
    expect((await app.fetch(new Request(`${BASE}/api/challenges/${c.code}/view`, { method: 'POST' }))).status).toBe(405);
    // Once the match is on, it is the runner's door that answers, for the team the key is for, with the read's place.
    await wait(c.code, c.aces);
    await wait(c.code, c.bees);
    created.push((await challenge(c.code)).matchId!);
    expect(await (await view(bees, '?from=12&hold=60')).json()).toEqual({ faction: 1, events: [], from: 12, hold: 25 });
    // The page is the viewer, its files beside it.
    expect(await (await get(`/c/${c.code}/team`)).text()).toBe('asset /');
    expect(await (await get(`/c/${c.code}/assets/app.js`)).text()).toBe('asset /assets/app.js');
    expect(await (await get(`/c/${c.code}/team/x`)).text()).toBe('asset /team/x');
  });

  it('lapses a day after it was made, if no match has begun', async () => {
    const c = await accepted();
    await E.DB.prepare('UPDATE challenges SET expires = ? WHERE code = ?').bind(Date.now() - 1, c.code).run();
    expect((await challenge(c.code)).status).toBe('expired');
    expect((await wait(c.code, c.aces)).over).toMatch(/^This challenge expired before both teams were waiting/);
    expect((await door(c.code, c.aces, '/tools')).status).toBe(410);
    const open = await (await postAs(await signIn('Cees'), '/api/challenges')).json() as CreateChallengeResponse;
    await E.DB.prepare('UPDATE challenges SET expires = ? WHERE code = ?').bind(Date.now() - 1, open.code).run();
    expect((await postAs(await signIn('Dees'), `/api/challenges/${open.code}/accept`)).status).toBe(410);
  });

  it('is off unless the server opens it, and by invitation when it has an invite code', async () => {
    const host: ChallengeHost = {
      store: d1Challenges(E.DB), accounts: d1Accounts(E.DB), repo: null, maxBodyBytes: 4096, limited: async () => null,
      start: async () => ({ ok: false, status: 502, error: 'not in this test' }), door: async () => new Response(null, { status: 503 }), match: async () => null,
    };
    const aces = await signIn('Aces'), bees = await signIn('Bees');
    const make = (vars: { CHALLENGES?: string; CHALLENGE_INVITE?: string }, body: unknown) => challengesApi(new Request(`${BASE}/api/challenges`, { method: 'POST', headers: { authorization: `Bearer ${aces}` }, body: JSON.stringify(body) }), vars, '/api/challenges', host);
    const off = await make({}, {});
    expect(off.status).toBe(503);
    expect(await off.json()).toEqual({ error: 'challenges are not open on this server' });
    expect((await make({ CHALLENGES: 'closed' }, {})).status).toBe(503);
    const invited = { CHALLENGES: 'open', CHALLENGE_INVITE: 'come-and-play' };
    expect((await make(invited, {})).status).toBe(403);
    expect((await make(invited, { invite: 'come-and-pla' })).status).toBe(403);
    expect((await make(invited, { invite: 'come-and-play!' })).status).toBe(403);
    const made = await make(invited, { invite: 'come-and-play' });
    expect(made.status).toBe(201);
    // Accepting needs only the link.
    const took = await challengesApi(new Request(`${BASE}/x`, { method: 'POST', headers: { authorization: `Bearer ${bees}` } }), invited, `/api/challenges/${(await made.json() as CreateChallengeResponse).code}/accept`, host);
    expect(took.status).toBe(200);
  });
});
