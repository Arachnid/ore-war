// Teams: a person and the agent they bring, playing from their own machine with the `orewar` kit. The seat that
// holds each wake-up's report for `orewar wait` (src/harness/team.ts), the kit's own commands (src/devbox/kit.ts),
// challenges (cloud/src/challenge.ts), and a whole match between two teams through the runner service's door.
import { mkdtempSync, readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CHALLENGE, memoryChallenges, type ChallengeDeps, type StartedMatch } from '../cloud/src/challenge';
import { challengesApi } from '../cloud/src/challenges';
import { accountsApi, fakeGitHub, memoryAccounts } from '../cloud/src/accounts';
import { BadRequest } from '../cloud/src/validate';
import { HARNESS } from '../src/config';
import { kit, loadTeam, teamFilePath, viewKey } from '../src/devbox/kit';
import type { TeamViewReply } from '../src/server/team-feed';
import { orewar } from '../src/devbox/orewar';
import type { Toolbox } from '../src/harness/agent';
import { TurnDoor, type DoorSlot } from '../src/harness/door';
import { OutsideAgent } from '../src/harness/outside';
import { TeamSeat, keepaliveMs, type WaitReply, type WaitRequest } from '../src/harness/team';
import { parseReplay } from '../src/replay/reader';
import { verifyReplay } from '../src/replay/verify';
import { CHALLENGE_CODE, type ChallengeInfo } from '../src/server/api';
import { serve } from '../src/server/http';
import { TEAM, type StatusEvent } from '../src/server/protocol';
import { TEAM_PREFACE, outcomeFor } from '../src/server/runner';
import { validateMatchRequest } from '../src/server/validate';

const sleep = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));
const closers: (() => void)[] = [];
afterEach(() => { for (const c of closers.splice(0)) c(); });

const door = new TurnDoor();
let doorServer: http.Server, doorUrl = '';
beforeAll(async () => {
  doorServer = http.createServer(door.handler());
  await new Promise<void>((ok) => doorServer.listen(0, '127.0.0.1', ok));
  doorUrl = `http://127.0.0.1:${(doorServer.address() as AddressInfo).port}`;
});
afterAll(() => { doorServer.closeAllConnections(); doorServer.close(); });

/** Tools that answer every call with its name; end_turn ends the turn, and refuses a next_wake of 1. */
function fakeTools(): Toolbox & { names: string[]; wake: unknown } {
  const t = {
    names: [] as string[], ended: false, wake: undefined as unknown,
    defs: () => [{ name: 'end_turn', description: 'End.', schema: { type: 'object', properties: { next_wake: { type: 'integer' } }, required: [] } }, { name: 'save_design', description: 'Save.', schema: { type: 'object', properties: { name: { type: 'string' }, source: { type: 'string' } }, required: [] } }],
    call: async (name: string, input: unknown) => {
      t.names.push(name);
      if (name === 'end_turn') {
        const next = (input as { next_wake?: number }).next_wake;
        if (next === 1) return { text: 'not ended: next_wake must be 10 to 2000', isError: true };
        t.ended = true; t.wake = next;
      }
      return { text: `did ${name}` };
    },
  };
  return t;
}
/** One request at a seat's door, as the kit sends it. */
async function ask(slot: DoorSlot, path: string, body: unknown = {}): Promise<{ status: number; json: WaitReply & { text?: string; isError?: boolean } }> {
  const res = await fetch(doorUrl + path, { method: 'POST', headers: { authorization: `Bearer ${slot.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json() as never };
}
const wait = (slot: DoorSlot, body: WaitRequest) => ask(slot, '/wait', body);
/** A team at a door of its own: its seat, and an agent that wakes it. */
function team(o: { keepaliveMs?: number; holdMs?: number; turnMs?: number; calls?: number } = {}) {
  const slot = door.slot(), seat = new TeamSeat(slot, o);
  const agent = new OutsideAgent({ model: TEAM, harness: seat, slot, system: 'the rules', preface: 'PREFACE', budgets: { toolCallsPerWake: o.calls ?? 12 }, turnMs: o.turnMs ?? 30_000 });
  return { slot, seat, agent, wake: (text: string, tools = fakeTools()) => ({ tools, over: agent.wake({ text } as never, tools as never) }) };
}

describe('a team\'s seat', () => {
  it('holds each report for the team\'s wait, which ends the turn it has read by asking for the next', async () => {
    const t = team();
    // Before any wake-up a wait is held, and answered once there is a report.
    const first = wait(t.slot, { seen: 0 });
    await sleep(30);
    const one = t.wake('report one');
    const r1 = (await first).json;
    expect(r1).toMatchObject({ turn: 1, keepalive: 5 });
    // The team has the rules in its kit: its first report opens with the preface, not the rulebook.
    expect(r1.report).toBe('PREFACE\n\n---\n\nreport one');
    expect(t.seat.awake).toBe(true);
    // Asked again by a team that did not get the answer, the same report comes back and nothing is ended.
    expect((await wait(t.slot, { seen: 0 })).json.turn).toBe(1);
    expect(one.tools.ended).toBe(false);
    // A command of its turn, then its next wait: the turn ends with the wake it asked for, and the wait is held.
    expect((await ask(t.slot, '/call', { name: 'save_design', input: { name: 'a', source: 'x' } })).json.text).toBe('did save_design');
    const second = wait(t.slot, { seen: 1, next_wake: 150 });
    const record = await one.over;
    expect(one.tools.ended).toBe(true);
    expect(one.tools.wake).toBe(150);
    expect(record.skipped).toBeUndefined();
    expect(record.calls).toBe(2);
    // What the team did is kept for the replay, as the agent feed reads a tool log.
    expect(record.transcript).toEqual([{ name: 'save_design', input: { name: 'a', source: 'x' }, result: 'did save_design' }, { name: 'end_turn', input: { next_wake: 150 }, result: 'did end_turn' }]);
    expect(t.seat.awake).toBe(false);
    const two = t.wake('report two');
    expect((await second).json).toMatchObject({ turn: 2, report: 'report two' });
    t.seat.finish('The match is over after 300 ticks: you won.');
    await two.over;
  });

  it('leaves a turn open when it cannot be ended as asked, and says why', async () => {
    const t = team();
    const w = t.wake('report');
    expect((await wait(t.slot, { seen: 0 })).json.turn).toBe(1);
    const refused = (await wait(t.slot, { seen: 1, next_wake: 1 })).json;
    expect(refused).toEqual({ error: 'not ended: next_wake must be 10 to 2000' });
    expect(t.seat.awake).toBe(true);
    void wait(t.slot, { seen: 1, hold: 0 });
    await w.over;
  });

  it('answers "nothing yet" when its hold runs out, and the match\'s end to every wait after it', async () => {
    const t = team({ holdMs: 40 });
    const began = Date.now();
    const none = (await wait(t.slot, { seen: 0 })).json;
    expect(none).toEqual({ waiting: true, text: 'The game is running: no wake-up for you yet.' });
    expect(Date.now() - began).toBeGreaterThanOrEqual(35);
    const held = wait(t.slot, { seen: 0 });
    t.seat.finish('The match is over after 300 ticks: a draw.');
    expect((await held).json).toEqual({ over: 'The match is over after 300 ticks: a draw.' });
    expect((await wait(t.slot, { seen: 3 })).json.over).toMatch(/a draw/);
    expect((await ask(t.slot, '/ping')).json.text).toBe('heard: the match is over.');
  });

  it('ends a turn for a team that has gone quiet for its keepalive, and tells it with its next report', async () => {
    const t = team({ keepaliveMs: 60 });
    const w = t.wake('report');
    const record = await w.over;
    // A quiet team has lost a turn; its harness has not failed, so nothing counts towards voiding the match.
    expect(record.skipped).toBeUndefined();
    expect(JSON.stringify(record.transcript)).toContain('turn ended: nothing heard from the team for');
    expect(w.tools.ended).toBe(false);
    const next = t.wake('report two');
    const r = (await wait(t.slot, { seen: 0 })).json;
    expect(r.turn).toBe(2);
    expect(r.text).toMatch(/^Your last turn was ended for you: nothing was heard from you for .*`orewar ping` keeps a turn open/);
    void wait(t.slot, { seen: 2, hold: 0 });
    await next.over;
  });

  it('keeps a turn open while the team is heard from: a command, a ping, a keepalive of its choosing', async () => {
    const t = team({ keepaliveMs: 80 });
    const w = t.wake('report');
    let over = false;
    void w.over.then(() => { over = true; });
    for (let i = 0; i < 4; i++) {
      await sleep(40);
      const said = i % 2 ? await ask(t.slot, '/call', { name: 'save_design', input: {} }) : await ask(t.slot, '/ping');
      expect(said.status).toBe(200);
    }
    expect(over).toBe(false); // 160 ms on, twice its keepalive
    expect((await ask(t.slot, '/ping')).json.text).toMatch(/^heard: your turn stays open through .* of silence from now/);
    // A wait that asks for a keepalive sets it, within the bounds.
    expect((await wait(t.slot, { seen: 0, keepalive: 12 })).json.keepalive).toBe(12);
    expect(keepaliveMs(0.1)).toBe(HARNESS.team.keepaliveMinMs);
    expect(keepaliveMs(600)).toBe(HARNESS.team.keepaliveMaxMs);
    expect(keepaliveMs('soon')).toBe(HARNESS.team.keepaliveMs);
    void wait(t.slot, { seen: 1, hold: 0 });
    await w.over;
  });

  it('tells a team whose match time is spent that it is woken no more', async () => {
    const t = team({ turnMs: 50 });
    const w = t.wake('report');
    expect((await wait(t.slot, { seen: 0 })).json.turn).toBe(1);
    expect((await ask(t.slot, '/call', { name: 'save_design', input: {} })).status).toBe(200);
    await w.over;
    const said = (await wait(t.slot, { seen: 1, hold: 0 })).json;
    expect(said).toEqual({ waiting: true, text: 'Your time for this match is spent: you are woken no more, and your bots play on by their programs.' });
  });

  it('holds a program a team sends to a size, before it is compiled or counted', async () => {
    const t = team();
    const w = t.wake('report');
    const big = await ask(t.slot, '/call', { name: 'save_design', input: { name: 'big', source: 'x'.repeat(HARNESS.team.sourceBytes + 1) } });
    expect(big.json).toMatchObject({ isError: true });
    expect(big.json.text).toMatch(/^not run \(not counted\): the source is 65537 bytes, and a program may be at most 65536/);
    expect(w.tools.names).toEqual([]);
    expect(t.slot.calls).toBe(0);
    void wait(t.slot, { seen: 1, hold: 0 });
    await w.over;
  });

  it('is not there for a faction that is no team: a dev box has no wait', async () => {
    const slot = door.slot();
    expect((await wait(slot, {})).status).toBe(404);
    expect((await ask(slot, '/ping')).status).toBe(404);
  });

  it('refuses a wait that is not JSON', async () => {
    const t = team();
    const res = await fetch(`${doorUrl}/wait`, { method: 'POST', headers: { authorization: `Bearer ${t.slot.token}` }, body: 'next' });
    expect(res.status).toBe(400);
  });

  it('says how a match went for each side', () => {
    expect(outcomeFor(0, [0, 1], 900)).toBe('The match is over after 900 ticks: you won.');
    expect(outcomeFor(1, [0, 1], 900)).toBe('The match is over after 900 ticks: you lost.');
    expect(outcomeFor(1, [0, 0], 6000)).toBe('The match is over after 6000 ticks: a draw.');
    expect(outcomeFor(2, [0, 1, 1], 6000)).toBe('The match is over after 6000 ticks: you shared place 2 of 3.');
    expect(outcomeFor(0, [0, 1, 2], 6000)).toBe('The match is over after 6000 ticks: you took place 1 of 3.');
  });
});

describe('a match request with teams', () => {
  const check = (factions: unknown[]) => validateMatchRequest({ map: 'faultline', factions }, { mapsDir: join(__dirname, '../maps'), models: false });
  const token = 'a'.repeat(64);
  it('takes a team with its token, and nothing of a model', () => {
    const m = check([{ name: 'Aces', adapter: 'team', team: { token } }, { name: 'blue', adapter: 'scripted' }]);
    expect(m.factions[0]).toEqual({ name: 'Aces', adapter: 'team', team: { token } });
    expect(() => check([{ name: 'Aces', adapter: 'team' }, { name: 'blue', adapter: 'scripted' }])).toThrow(/a team faction needs one/);
    expect(() => check([{ name: 'Aces', adapter: 'scripted', team: { token } }, { name: 'blue', adapter: 'scripted' }])).toThrow(/only a team faction has one/);
    expect(() => check([{ name: 'Aces', adapter: 'team', model: 'anthropic/claude-opus-5.5', team: { token } }, { name: 'blue', adapter: 'scripted' }])).toThrow(/a team faction has no model/);
    expect(() => check([{ name: 'Aces', adapter: 'team', team: { token: 'short' } }, { name: 'blue', adapter: 'scripted' }])).toThrow(/team\.token: must be 16 to 200/);
    expect(() => check([{ name: 'Aces', adapter: 'team', team: { token, extra: 1 } }, { name: 'blue', adapter: 'scripted' }])).toThrow(/"extra" is not a setting/);
    expect(() => check([{ name: 'Aces', adapter: 'team', team: 'x' }, { name: 'blue', adapter: 'scripted' }])).toThrow(/team: must be an object/);
    expect(() => check([{ name: 'Aces', adapter: 'team', team: { token } }, { name: 'Bees', adapter: 'team', team: { token } }])).toThrow(/two teams have the same token/);
  });
});

// ---- Challenges, the kit, and a whole match ----

/** A site for the kit: the challenge API over HTTP, as the Worker and its stand-in serve it, with each match played
 *  by a runner service in this process. `clock` is the challenges' time. */
async function site(o: { tickCap?: number; full?: () => boolean } = {}) {
  const store = memoryChallenges(), accounts = memoryAccounts(), github = fakeGitHub();
  const runners = new Map<string, Awaited<ReturnType<typeof serve>>>();
  const clock = { now: () => Date.now() };
  const starts: { factions: unknown; map: string }[] = [];
  /** What the runners logged: said when a match fails, so a failure on CI says why. */
  const logs: string[] = [];
  const deps: ChallengeDeps = {
    store, now: () => clock.now(),
    start: async (factions, map): Promise<StartedMatch> => {
      starts.push({ factions, map });
      if (o.full?.()) return { ok: false, status: 503, error: 'the server is running as many matches as it allows; try again in a while' };
      const s = await serve(0, { keepAliveSeconds: 1, log: (l) => logs.push(l) }, '127.0.0.1');
      closers.push(() => { s.server.closeAllConnections(); s.server.close(); });
      const res = await fetch(`http://127.0.0.1:${s.port}/match`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ map, seed: 5, rules: { tickCap: o.tickCap ?? 250 }, factions }) });
      if (!res.ok) return { ok: false, status: 400, error: ((await res.json()) as { error: string }).error };
      const id = `match${runners.size + 1}`;
      runners.set(id, s);
      return { ok: true, id };
    },
    door: async (id, request) => {
      const s = runners.get(id);
      if (!s || !s.server.listening) throw new Error('no runner');
      return fetch(`http://127.0.0.1:${s.port}${new URL(request.url).pathname}${new URL(request.url).search}`, { method: request.method, headers: request.headers, ...(request.method === 'POST' ? { body: await request.text() } : {}) });
    },
    match: async (id) => { const s = runners.get(id); return s ? { over: s.runner.finished, failed: s.runner.phase === 'failed' } : null; },
  };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => void (async () => {
      const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      const path = new URL(req.url ?? '/', 'http://site').pathname, text = Buffer.concat(chunks).toString('utf8');
      const headers = new Headers();
      for (const k of ['authorization', 'content-type']) if (typeof req.headers[k] === 'string') headers.set(k, req.headers[k] as string);
      const asked = new Request(`http://site${req.url}`, { method: req.method, headers, ...(req.method === 'POST' ? { body: text } : {}) });
      try {
        const answer = path.startsWith('/api/challenges')
          ? await challengesApi(asked, { CHALLENGES: 'open' }, path, { ...deps, accounts, limited: async () => null, maxBodyBytes: 16384 })
          : await accountsApi(asked, path, { store: accounts, github, limited: async () => null, maxBodyBytes: 16384, now: () => clock.now() });
        res.writeHead(answer.status, { 'content-type': 'application/json' });
        res.end(await answer.text());
      } catch (e) { send(e instanceof BadRequest ? e.status : 500, { error: (e as Error).message }); }
    })());
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  closers.push(() => { server.closeAllConnections(); server.close(); });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, store, accounts, deps, runners, clock, starts, logs };
}
/** One team's kit on this machine: its own file, its commands run in this process, pauses cut short. `handle`: signs
 *  it in (by the stand-in GitHub) under that handle first. */
async function player(url: string, handle?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'orewar-team-'));
  const env = { OREWAR_CONFIG: join(dir, 'team.json'), OREWAR_SITE: url };
  const notes: string[] = [];
  const run = async (cmd: string, ...args: string[]): Promise<{ code: number; out: string }> => {
    const lines: string[] = [];
    const code = await kit(cmd, args, env, (t) => lines.push(t), dir, { note: (t) => notes.push(t), pause: () => sleep(15), retries: 3 });
    return { code, out: lines.join('\n') };
  };
  /** Through `orewar` itself, as at a shell: the game's commands, and the kit's. */
  const sh = async (...argv: string[]): Promise<{ code: number; out: string }> => {
    const lines: string[] = [];
    const code = await orewar(argv, env, (t) => lines.push(t), dir);
    return { code, out: lines.join('\n') };
  };
  if (handle) { const r = await run('login', '--handle', handle); expect(r.code, r.out).toBe(0); }
  return { env, dir, notes, run, sh };
}

describe('a team', () => {
  it('signs in with GitHub through the site, which keeps no GitHub token, and can sign out anywhere', async () => {
    const s = await site();
    const a = await player(s.url);
    const signed = await a.run('login', '--handle', 'Aces', '--model', 'Claude Opus 5.5');
    expect(signed.code, signed.out).toBe(0);
    expect(a.notes[0]).toMatch(/^To sign your team in, open https:\/\/github\.com\/login\/device and enter the code DEVC-\d{4} \(within 15 minutes\)\.$/);
    expect(signed.out).toMatch(/^Signed in as Aces \(GitHub: dev-\d+-\w+\), playing with Claude Opus 5\.5 \(its own word\)\.\nSigned in on 1 machine:\n {2}[0-9a-f]{12} {2}\S+ {2}\(this one\)/);
    const file = JSON.parse(readFileSync(teamFilePath(a.env), 'utf8')) as { account: { token: string; handle: string; site: string } };
    expect(file.account).toMatchObject({ handle: 'Aces', site: s.url });
    expect(file.account.token).toMatch(/^owt_[A-Za-z0-9_-]{43}$/);
    // The site keeps the token's hash, and nothing of GitHub's.
    expect(JSON.stringify([...s.accounts.tokenRows.values(), ...s.accounts.teams.values()])).not.toContain(file.account.token);
    expect(JSON.stringify([...s.accounts.tokenRows.values(), ...s.accounts.teams.values()])).not.toContain('fake_');

    // The team's handle is its own: another team cannot take it, in any case.
    const b = await player(s.url, 'Bees');
    expect((await b.run('team', '--handle', 'aces')).out).toBe('not changed: another team is called "Aces"');
    expect((await b.run('team', '--handle', '!')).out).toMatch(/^not changed: handle: 1 to 40 letters/);
    expect((await b.run('team')).out).toMatch(/^say what to change/);
    expect((await b.run('team', '--model', 'GPT\u0007 6.3\n  Astra')).out).toMatch(/^Changed\. Your team: Bees \(GitHub: [^)]+\), playing with GPT 6\.3 Astra \(its own word\)\./);
    expect((await b.run('team', '--model', '')).out).toMatch(/with no model named/);
    expect((await b.run('whoami')).out).toMatch(/^Bees /);

    // Signing in again with the same GitHub account is the same team, on another machine.
    const ask = async (code: string, label = 'laptop') => (await fetch(`${s.url}/api/auth/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ device_code: code, label }) })).json() as Promise<{ token?: string; team?: { handle: string; tokens: unknown[] }; pending?: true; error?: string }>;
    expect(await ask('pending-1')).toEqual({ pending: true });
    expect(await ask('denied-1')).toEqual({ error: 'the sign-in was refused at GitHub' });
    const first = await ask('alice'), again = await ask('alice', 'desktop');
    expect(first.team!.handle).toBe('alice');
    expect(again.team!.handle).toBe('alice');
    expect(again.team!.tokens).toHaveLength(2);
    const team = (t: string) => fetch(`${s.url}/api/team`, { headers: { authorization: `Bearer ${t}` } });
    expect((await team(first.token!)).status).toBe(200);
    // Signing out revokes this machine's token; --all, every one.
    const out = await fetch(`${s.url}/api/auth/logout`, { method: 'POST', headers: { authorization: `Bearer ${first.token}`, 'content-type': 'application/json' }, body: '{}' });
    expect(await out.json()).toEqual({ revoked: 1 });
    expect((await team(first.token!)).status).toBe(401);
    expect((await team(again.token!)).status).toBe(200);
    // At most so many machines: the one used longest ago is signed out by the next.
    const many = [];
    for (let i = 0; i < 12; i++) many.push(await ask('alice', `box${i}`));
    expect((await team(again.token!)).status).toBe(401);
    expect((await (await team(many[11].token!)).json() as { tokens: unknown[] }).tokens).toHaveLength(10);

    expect((await a.run('logout', '--all')).out).toBe('Signed out on every machine (1 sign-in revoked).');
    expect((await a.run('whoami')).out).toBe('You are not signed in on this machine: `orewar login`.');
    expect((await a.run('challenge')).out).toMatch(/^Sign your team in first/);
    // A token revoked elsewhere is told so.
    const c = await player(s.url, 'Cees');
    const cees = (JSON.parse(readFileSync(teamFilePath(c.env), 'utf8')) as { account: { token: string } }).account.token;
    await fetch(`${s.url}/api/auth/logout`, { method: 'POST', headers: { authorization: `Bearer ${cees}` }, body: '{"all":true}' });
    expect((await c.run('whoami')).out).toBe('This machine\'s sign-in was revoked: `orewar login` again.');
  });
});

describe('a challenge', () => {
  it('is made by one team and accepted once by another, and lapses after a day', async () => {
    const s = await site();
    const nobody = await player(s.url);
    expect((await nobody.run('challenge')).out).toMatch(/^Sign your team in first: `orewar login`/);
    expect((await nobody.run('wait')).out).toMatch(/^You are in no challenge on this machine: sign in with `orewar login`/);
    // Without a team token the site makes nothing either.
    expect((await fetch(`${s.url}/api/challenges`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(401);
    const a = await player(s.url, 'Aces'), b = await player(s.url, 'Bees'), c = await player(s.url, 'Cees');
    const made = await a.run('challenge');
    expect(made.code, made.out).toBe(0);
    const code = loadTeam(a.env)!.code;
    expect(code).toMatch(CHALLENGE_CODE);
    expect(made.out).toContain(`Challenge ${code} is open until`);
    expect(made.out).toContain(`, for Aces.`);
    expect(made.out).toContain(`Send the other team this link: ${s.url}/c/${code}`);
    expect(made.out).toContain(`orewar accept ${code} (signed in with \`orewar login --site ${s.url}\`)`);
    // The seat's token is the team's alone: kept in a file only its owner can read, and never as it is on the site.
    expect(readFileSync(teamFilePath(a.env), 'utf8')).toContain(loadTeam(a.env)!.token);
    expect(JSON.stringify([...s.store.rows.values()])).not.toContain(loadTeam(a.env)!.token);
    const info = async (): Promise<ChallengeInfo> => (await fetch(`${s.url}/api/challenges/${code}`)).json() as Promise<ChallengeInfo>;
    expect(await info()).toMatchObject({ code, status: 'open', teams: [{ name: 'Aces', waiting: false }], matchId: null, matchUrl: null, error: null });
    expect((await info()).expires - (await info()).created).toBe(24 * 3600_000);
    // One open challenge a team: another is refused until this one is taken up, taken back or lapsed.
    expect((await a.run('challenge')).out).toMatch(new RegExp(`^not made: your team's challenge ${code} is still open`));
    // Nobody accepts their own.
    expect((await a.run('accept', code)).out).toBe('not accepted: this is your own challenge: send its link to the team you want to play');

    // Accepted by the link or the code, and only once.
    expect((await b.run('accept', 'nonsense')).out).toMatch(/^say which challenge/);
    expect((await b.run('accept', 'abcdefghjkmn')).out).toBe('not accepted: no such challenge');
    expect((await b.run('accept', 'https://elsewhere.example/c/abcdefghjkmn')).out).toMatch(/^That challenge is on https:\/\/elsewhere\.example, and you are signed in to/);
    const took = await b.run('accept', `${s.url}/c/${code}`);
    expect(took.code, took.out).toBe(0);
    expect(took.out).toMatch(new RegExp(`^Accepted: Bees plays challenge ${code}`));
    expect((await c.run('accept', code)).out).toBe('not accepted: this challenge has already been accepted');
    expect(await info()).toMatchObject({ status: 'accepted', teams: [{ name: 'Aces' }, { name: 'Bees' }] });
    // A team in a challenge takes on no other: not by making one, nor by accepting one.
    expect((await b.run('challenge')).out).toMatch(new RegExp(`^not made: your team is in challenge ${code} already`));
    // Taken back only while it is open.
    expect((await a.run('leave')).out).toBe(`Left challenge ${code} on this machine. (A match already begun plays on by your bots' programs.)`);
    expect((await info()).status).toBe('accepted');
    // A token of neither team opens nothing.
    const stranger = await fetch(`${s.url}/api/challenges/${code}/door/wait`, { method: 'POST', headers: { authorization: 'Bearer nobody' }, body: '{}' });
    expect(stranger.status).toBe(401);

    // Before the match there is no game: commands say so, and the rules come from the kit.
    expect((await b.sh('queue_build', '--design', 'miner')).out).toMatch(/No game commands yet|not your turn/);
    expect((await b.sh('rules')).out).toMatch(/^You command a faction|wake/i);
    expect((await b.run('ping')).out).toBe('heard: the match has not begun. `orewar wait` holds until your first wake-up.');

    // A day on, with no match begun, it has lapsed, and its teams are free again.
    s.clock.now = () => Date.now() + CHALLENGE.ttlMs + 1;
    expect((await info()).status).toBe('expired');
    expect((await b.run('wait')).out).toMatch(/^This challenge expired before both teams were waiting/);
    expect((await b.run('ping')).out).toBe('this challenge has expired');
    expect((await c.run('accept', code)).out).toBe('not accepted: this challenge has expired: ask for a new one');
    expect((await b.run('challenge')).code).toBe(0);
    s.clock.now = () => Date.now();

    // A challenge nobody has taken up is taken back by leaving it, and can then be accepted by nobody.
    const second = loadTeam(b.env)!.code;
    expect((await b.run('leave')).out).toBe(`Left challenge ${second} on this machine. It was open, so it is taken back: nobody can accept it now.`);
    expect(loadTeam(b.env)).toBeNull();
    expect((await c.run('accept', second)).out).toBe('not accepted: this challenge has been taken back: ask for a new one');
    expect((await (await fetch(`${s.url}/api/challenges/${second}`)).json() as ChallengeInfo).status).toBe('expired');
    expect((await b.run('leave')).out).toBe('There is no challenge on this machine.');
    // At most so many an hour.
    for (let i = 0; i < CHALLENGE.perTeamHour; i++) { expect((await c.run('challenge')).code).toBe(0); await c.run('leave'); }
    expect((await c.run('challenge')).out).toBe(`not made: a team may make ${CHALLENGE.perTeamHour} challenges an hour: try again later`);
  });

  it('waits for the other team, then for a free place, and says which', async () => {
    let full = true;
    const s = await site({ full: () => full });
    const a = await player(s.url, 'Aces'), b = await player(s.url, 'Bees');
    await a.run('challenge');
    const code = loadTeam(a.env)!.code;
    const ask = async (p: Awaited<ReturnType<typeof player>>): Promise<WaitReply> => {
      const t = loadTeam(p.env)!;
      return (await fetch(`${s.url}/api/challenges/${code}/door/wait`, { method: 'POST', headers: { authorization: `Bearer ${t.token}`, 'content-type': 'application/json' }, body: '{}' })).json() as Promise<WaitReply>;
    };
    expect(await ask(a)).toEqual({ waiting: true, retry: 3, text: `Waiting for another team to accept your challenge: send them /c/${code} on this site.` });
    await b.run('accept', code);
    // The challenger's wait was heard a moment ago, so the other team's starts the match; with no free place, it waits.
    expect(await ask(b)).toEqual({ waiting: true, retry: 15, text: 'The server is running as many matches as it allows: waiting for a free place.' });
    expect(s.starts).toHaveLength(1);
    expect(s.starts[0].map).toMatch(/^random-2p-\d+$/);
    expect(s.starts[0].factions).toMatchObject([{ name: 'Aces', adapter: 'team' }, { name: 'Bees', adapter: 'team' }]);
    expect(s.store.rows.get(code)!.status).toBe('accepted');
    // A team whose wait has not been heard for a while is not waiting, and the other is told who is missing.
    s.clock.now = () => Date.now() + CHALLENGE.readyMs + 1000;
    expect(await ask(a)).toEqual({ waiting: true, retry: 3, text: 'Waiting for Bees to run `orewar wait`: the match begins when both teams are waiting.' });
    expect((await (await fetch(`${s.url}/api/challenges/${code}`)).json() as ChallengeInfo).teams).toEqual([{ name: 'Aces', waiting: true }, { name: 'Bees', waiting: false }]);
    full = false;
    expect((await ask(b)).text).toBe('Both teams are here: the match is starting.');
    expect(s.store.rows.get(code)).toMatchObject({ status: 'playing', matchId: 'match1', error: null });
  });

  it('fails when its match cannot be started, and a start left half done is given up', async () => {
    const s = await site({ tickCap: 5 }); // a tick cap the runner refuses
    const a = await player(s.url, 'Aces'), b = await player(s.url, 'Bees');
    await a.run('challenge');
    const code = loadTeam(a.env)!.code;
    await b.run('accept', code);
    void a.run('wait');
    await sleep(60);
    const said = await b.run('wait');
    expect(said.out).toMatch(/^The match could not be started: rules\.tickCap/);
    expect((await (await fetch(`${s.url}/api/challenges/${code}`)).json() as ChallengeInfo)).toMatchObject({ status: 'failed', error: expect.stringMatching(/tickCap/) });
    expect((await a.run('ping')).out).toBe('the match could not be started');
    // A start that never finished (the server died under it) is failed once it has had its time.
    const row = s.store.rows.get(code)!;
    s.store.rows.set(code, { ...row, status: 'starting', error: null, changed: Date.now() });
    expect((await (await fetch(`${s.url}/api/challenges/${code}`)).json() as ChallengeInfo).status).toBe('accepted');
    s.clock.now = () => Date.now() + CHALLENGE.startingMs + 1;
    expect((await (await fetch(`${s.url}/api/challenges/${code}`)).json() as ChallengeInfo)).toMatchObject({ status: 'failed', error: 'the match did not start' });
  });
});

describe('a match between two teams', () => {
  it('is played from each team\'s own kit: wait, act, wait, to a replay that verifies', async () => {
    const s = await site({ tickCap: 250 });
    const a = await player(s.url, 'Aces'), b = await player(s.url, 'Bees');
    expect((await a.sh('challenge')).code).toBe(0);
    const code = loadTeam(a.env)!.code;
    expect((await b.sh('accept', code)).code).toBe(0);

    /** One team's whole match: `act` is what it does in each turn, before its next wait. */
    const play = async (p: Awaited<ReturnType<typeof player>>, act: (turn: number, report: string) => Promise<string[]>): Promise<{ reports: string[]; over: string }> => {
      const reports: string[] = [];
      let next: string[] = [];
      for (;;) {
        const w = await p.run('wait', ...next);
        expect(w.code, w.out).toBe(0);
        if (/^The match is over/.test(w.out)) return { reports, over: w.out };
        if (!/\(Turn \d+\. Your clock is running/.test(w.out)) {
          const r = s.runners.get('match1')?.runner;
          // A match that failed before a team's first turn: say why, rather than fail later on what it lacks.
          throw new Error(`not a report: ${w.out}\nrunner ${r?.phase}; its log:\n${s.logs.join('\n')}`);
        }
        reports.push(w.out);
        next = await act(reports.length, w.out);
      }
    };
    const miner = readFileSync(join(__dirname, '../src/harness/examples.ts'), 'utf8');
    expect(miner.length).toBeGreaterThan(0);
    const [aces, bees] = await Promise.all([
      play(a, async (turn) => {
        if (turn === 1) {
          // The game's own commands, through `orewar`, reach the match while the turn is open.
          const help = await a.sh('help');
          expect(help.out).toContain('Team commands (playing from your own machine):');
          expect(help.out).toContain('queue_build');
          const built = await a.sh('queue_build', '--design', 'miner', '--count', '2');
          expect(built.code, built.out).toBe(0);
          expect(built.out).toMatch(/queued 2 × "miner"/);
          expect((await a.sh('rules')).out).toContain('wake');
          expect((await a.run('ping')).out).toMatch(/^heard: your turn stays open/);
          return ['--next_wake', '120', '--keepalive', '2'];
        }
        return [];
      }),
      play(b, async (turn) => {
        if (turn === 1) return ['--next-wake=200', '--out', 'reports/latest.txt'];
        return [];
      }),
    ]);
    // Each got its first report at tick 0, with the preface in place of the rulebook, and its own schedule after.
    expect(aces.reports[0]).toContain(TEAM_PREFACE.split('\n')[0]);
    expect(aces.reports[0]).toMatch(/\(Turn 1\. Your clock is running: end the turn with `orewar wait`\. 5 min of silence ends it for you/);
    expect(aces.reports).toHaveLength(3); // ticks 0, 120, 240
    expect(aces.reports[1]).toMatch(/\(Turn 2\..* 2 min of silence/);
    expect(bees.reports).toHaveLength(2); // ticks 0, 200
    expect(bees.reports[1]).toMatch(/^You are awake: turn 2\. Its report is in .*reports\/latest\.txt\./);
    expect(readFileSync(join(b.dir, 'reports/latest.txt'), 'utf8')).toMatch(/tick 200/i);
    expect(a.notes).toContain('Waiting for Bees to run `orewar wait`: the match begins when both teams are waiting.');
    expect(aces.over).toMatch(/^The match is over after 250 ticks: (you won|you lost|a draw)\.$/);
    expect(bees.over).toMatch(/^The match is over after 250 ticks: (you won|you lost|a draw)\.$/);
    expect(loadTeam(a.env)!.seen).toBe(3);

    const runner = s.runners.get('match1')!.runner;
    await runner.done;
    expect(runner.phase).toBe('done');
    const replay = parseReplay(runner.replay()!);
    expect(replay.header.factions.map((f) => [f.name, f.model])).toEqual([['Aces', TEAM], ['Bees', TEAM]]);
    expect(replay.wakes.filter((w) => w.faction === 0).map((w) => w.tick)).toEqual([0, 120, 240]);
    expect(replay.wakes.filter((w) => w.faction === 1).map((w) => w.tick)).toEqual([0, 200]);
    // What a team did in a turn is in the replay, for the agent feed; neither token is.
    const first = replay.wakes.find((w) => w.faction === 0)!;
    expect(first.commands.some((c) => c.t === 'build')).toBe(true);
    expect(JSON.stringify(first.transcript)).toContain('"name":"queue_build"');
    for (const p of [a, b]) expect(JSON.stringify(replay)).not.toContain(loadTeam(p.env)!.token);
    const hashes = s.store.rows.get(code)!.hashes;
    for (const h of hashes) expect(JSON.stringify(replay)).not.toContain(h);
    expect((await verifyReplay(replay)).ok).toBe(true);
    // A team costs the server no tokens; its clock is the time its turns took.
    const spend = (runner.events.filter((e) => e.type === 'status').at(-1) as StatusEvent).spend;
    expect(spend.map((f) => [f.name, f.model, f.usd])).toEqual([['Aces', TEAM, 0], ['Bees', TEAM, 0]]);
    expect(spend[0].ms).toBeGreaterThan(0);

    // Afterwards the challenge is done, and a wait says so whether or not the runner is still there.
    expect((await (await fetch(`${s.url}/api/challenges/${code}`)).json() as ChallengeInfo)).toMatchObject({ status: 'done', matchId: 'match1', matchUrl: '/m/match1' });
    s.runners.get('match1')!.server.closeAllConnections();
    s.runners.get('match1')!.server.close();
    await sleep(20);
    expect((await a.run('wait')).out).toBe(`The match is over. Its result and replay are at /m/match1 (this challenge: /c/${code}).`);
    expect((await a.sh('queue_build', '--design', 'miner')).out).toMatch(/the match is over/);
  }, 120_000);
});

describe('a team\'s own viewer', () => {
  it('reads its match as its side knows it, by a key that opens nothing else, and watching keeps no turn open', async () => {
    const s = await site({ tickCap: 250 });
    const a = await player(s.url, 'Aces'), b = await player(s.url, 'Bees');
    await a.run('challenge');
    const code = loadTeam(a.env)!.code;
    await b.run('accept', code);
    const link = (await a.run('view')).out.match(/https?:\/\/\S+/)![0];
    expect(link).toMatch(new RegExp(`/c/${code}/team#[0-9a-f]{64}$`));
    const key = link.split('#')[1], bees = viewKey(loadTeam(b.env)!.token);
    expect(key).toBe(viewKey(loadTeam(a.env)!.token));
    const view = async (k: string, from = 0, hold = 0) => {
      const res = await fetch(`${s.url}/api/challenges/${code}/view?from=${from}&hold=${hold}`, { headers: { authorization: `Bearer ${k}` } });
      return { status: res.status, json: await res.json() as TeamViewReply & { waiting?: string; retry?: number; text?: string; isError?: boolean } };
    };
    // Before the match: which side it is for, and what is being waited for.
    expect((await view(key)).json).toEqual({ faction: 0, events: [], waiting: 'Waiting for both teams to run `orewar wait`.', retry: CHALLENGE.pollS });
    expect((await view(bees)).json.faction).toBe(1);
    // Not the team's token, nor its hash: only its view key.
    expect((await view(loadTeam(a.env)!.token)).status).toBe(401);
    expect((await view('x'.repeat(64))).status).toBe(401);
    // A view key is no token: it gives no order.
    expect((await fetch(`${s.url}/api/challenges/${code}/door/ping`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: '{}' })).status).toBe(401);

    const [first] = await Promise.all([a.run('wait'), b.run('wait')]);
    expect(first.out).toMatch(/\(Turn 1\./);
    // Aces is awake. Its viewer is read for well past its keepalive, and the turn is still open: watching is not acting.
    const seat = s.runners.get('match1')!.runner as unknown as { seats: { clock(): { awake: boolean } }[] };
    let from = 0;
    const got: TeamViewReply['events'] = [];
    for (let i = 0; i < 5; i++) { const r = (await view(key, from, 0)).json; got.push(...r.events); from = r.events.at(-1)?.seq ?? from; }
    const lines = got.flatMap((e) => (e.type === 'lines' ? e.lines : []));
    expect(lines[0].k).toBe('header');
    expect(lines.some((l) => l.k === 'tick')).toBe(false); // woken at tick 0: the game is paused before its first tick
    expect(lines.filter((l) => l.k === 'wake').every((l) => (l as { faction: number }).faction === 0)).toBe(true);
    const clocks = got.filter((e) => e.type === 'clock');
    expect(clocks.at(-1)).toMatchObject({ type: 'clock', turn: 1, awake: true, clockMs: HARNESS.matchMs, keepaliveMs: HARNESS.team.keepaliveMs });
    expect(seat.seats[0].clock().awake).toBe(true);
    // A read with nothing new is held, and answered as soon as there is something.
    const held = view(key, from, 5);
    await sleep(50);
    const acesNext = a.run('wait', '--next_wake', '200'); // ends Aces' turn, and holds until its next wake-up
    const after = (await held).json;
    expect(after.events.length).toBeGreaterThan(0);
    expect(after.events[0].seq).toBe(from + 1);
    // The other side's viewer is its own: none of Aces' wake-ups.
    const theirs = (await view(bees, 0, 0)).json.events.flatMap((e) => (e.type === 'lines' ? e.lines : []));
    expect(theirs.filter((l) => l.k === 'wake').every((l) => (l as { faction: number }).faction === 1)).toBe(true);

    await Promise.all([acesNext, b.run('wait', '--next_wake', '200')]);
    const toTheEnd = async (p: Awaited<ReturnType<typeof player>>) => { for (;;) if (/^The match is over/.test((await p.run('wait')).out)) return; };
    await Promise.all([toTheEnd(a), toTheEnd(b)]);
    // At the end the feed says how it went and that nothing more will come; with the runner gone, so does the site.
    let last: TeamViewReply | null = null;
    for (from = 0; ;) { const r = (await view(key, from, 0)).json; if (!r.events.length) { last = r; break; } from = r.events.at(-1)!.seq; got.push(...r.events); }
    expect(got.some((e) => e.type === 'status' && e.phase === 'done' && !!e.result)).toBe(true);
    const all = got.flatMap((e) => (e.type === 'lines' ? e.lines : []));
    expect(all.filter((l) => l.k === 'tick')).toHaveLength(250);
    expect(all.filter((l) => l.k === 'sight')).toHaveLength(250);
    expect(JSON.stringify(got)).not.toContain('"spend"');
    expect(last!.over).toBe(true);
    s.runners.get('match1')!.server.closeAllConnections();
    s.runners.get('match1')!.server.close();
    await sleep(20);
    expect((await view(key)).json).toEqual({ faction: 0, events: [], over: true, matchUrl: '/m/match1' });
  }, 120_000);
});
