// Ranked matches between teams: the lobby that pairs them (cloud/src/lobby.ts), the ladder that rates them
// (cloud/src/ladder.ts), and the kit's `orewar queue` (src/devbox/kit.ts), over the test site (team-site.ts).
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { TeamRow } from '../cloud/src/accounts';
import { LADDER, ladderOf, ladderPage, teamPage } from '../cloud/src/ladder';
import { LOBBY, bandOf } from '../cloud/src/lobby';
import { loadTeam, teamFilePath } from '../src/devbox/kit';
import type { ChallengeInfo, LadderPage, TeamPage } from '../src/server/api';
import { RATING } from '../src/server/ratings';
import { player, site } from './team-site';

const closers: (() => void)[] = [];
afterEach(() => { for (const c of closers.splice(0)) c(); });
const sleep = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));
const tokenOf = (p: Awaited<ReturnType<typeof player>>): string => (JSON.parse(readFileSync(teamFilePath(p.env), 'utf8')) as { account: { token: string } }).account.token;

describe('the lobby', () => {
  it('pairs two waiting teams into a ranked challenge whose match begins at its door', async () => {
    const s = await site(closers, { tickCap: 250 });
    const a = await player(s.url, 'Aces'), b = await player(s.url, 'Bees');
    expect((await (await player(s.url)).run('queue')).out).toMatch(/^Sign your team in first/);
    const q = await a.run('queue');
    expect(q.code, q.out).toBe(0);
    expect(q.out).toMatch(/^Aces is in the queue for a ranked match\. `orewar wait` holds/);
    const queued = loadTeam(a.env)!;
    expect(queued).toMatchObject({ queued: true, code: '', name: 'Aces' });
    // The seat's token stays on the machine: the lobby holds its hash.
    expect(JSON.stringify([...s.lobby.rows.values()])).not.toContain(queued.token);
    expect((await a.run('view')).out).toMatch(/^You are in the queue, not in a match yet/);
    expect((await a.run('ping')).out).toMatch(/^heard: you are in the queue/);
    expect((await b.run('queue')).code).toBe(0);
    // Both wait: one is paired by the other's wait, and both reach the match.
    const [wa, wb] = await Promise.all([a.run('wait'), b.run('wait')]);
    expect(wa.out, wa.out + a.notes.join('\n')).toMatch(/\(Turn 1\./);
    expect(wb.out).toMatch(/\(Turn 1\./);
    expect(a.notes.some((n) => /^Paired with Bees for a ranked match \(\/c\/[a-z2-9]{12}\)/.test(n))).toBe(true);
    const code = loadTeam(a.env)!.code;
    expect(loadTeam(a.env)!.queued).toBeUndefined();
    expect(loadTeam(b.env)!.code).toBe(code);
    const row = s.store.rows.get(code)!;
    expect(row).toMatchObject({ ranked: true, status: 'playing', names: ['Aces', 'Bees'] });
    expect(s.lobby.rows.size).toBe(0);
    expect((await (await fetch(`${s.url}/api/challenges/${code}`)).json() as ChallengeInfo).ranked).toBe(true);
    // In a match, a team cannot queue again.
    expect((await a.run('queue')).out).toMatch(/^not in the queue: your team is playing a match already/);
  }, 60_000);

  it('leaves the queue, and pairs no team that has stopped asking', async () => {
    const s = await site(closers);
    const a = await player(s.url, 'Aces'), b = await player(s.url, 'Bees');
    await a.run('queue');
    expect((await a.run('leave')).out).toBe('Out of the queue.');
    expect(loadTeam(a.env)).toBeNull();
    expect(s.lobby.rows.size).toBe(0);
    // A team whose wait has not been heard lately is passed over, and is taken out after a while.
    await a.run('queue');
    s.clock.now = () => Date.now() + LOBBY.heardMs + 1000;
    await b.run('queue');
    const ask = async (p: typeof a) => (await fetch(`${s.url}/api/lobby/wait`, { method: 'POST', headers: { authorization: `Bearer ${tokenOf(p)}` } })).json() as Promise<{ waiting?: true; code?: string; text?: string; over?: true }>;
    expect(await ask(b)).toMatchObject({ waiting: true, text: expect.stringMatching(/^In the queue for under a minute, with 1 other team; looking for a team within 150 points of yours\.$/) });
    s.clock.now = () => Date.now() + LOBBY.stayMs + 1000;
    expect((await ask(b)).text).toMatch(/alone so far/);
    expect(await ask(a)).toEqual({ over: true, text: 'You are not in the queue: `orewar queue` joins it.' });
  });

  it('keeps a team whose row another wait has claimed but whose challenge is not written yet', async () => {
    const s = await site(closers);
    const a = await player(s.url, 'Aces');
    await a.run('queue');
    const id = (await s.accounts.teamByHandle('Aces'))!.id;
    const ask = async () => (await fetch(`${s.url}/api/lobby/wait`, { method: 'POST', headers: { authorization: `Bearer ${tokenOf(a)}` } })).json() as Promise<{ waiting?: true; over?: true; text?: string }>;
    // Another team's wait has claimed Aces's row and is about to write the challenge.
    s.lobby.rows.get(id)!.code = 'claimedbutnot';
    expect(await ask()).toMatchObject({ waiting: true, text: 'Being paired with another team: asking again.' });
    expect(s.lobby.rows.has(id)).toBe(true);
    // It gave the claim back: Aces is simply waiting again.
    s.lobby.rows.get(id)!.code = null;
    expect((await ask()).text).toMatch(/^In the queue for/);
    // A claim whose challenge never comes is given up after a while.
    s.lobby.rows.get(id)!.code = 'claimedbutnot';
    s.clock.now = () => Date.now() + LOBBY.claimGraceMs + 1000;
    expect(await ask()).toEqual({ over: true, text: 'Your pairing was lost: `orewar queue` again.' });
    expect(s.lobby.rows.has(id)).toBe(false);
  });

  it('pairs by rating within a band that widens, and the same two at most so often a day', async () => {
    const s = await site(closers);
    const teams = await Promise.all(['Top', 'Mid', 'Low'].map((h) => player(s.url, h)));
    const ids = await Promise.all(['Top', 'Mid', 'Low'].map(async (h) => (await s.accounts.teamByHandle(h))!.id));
    // Top has beaten Low over and over, and Mid has drawn with each about as often: Top and Low are far apart, Mid between.
    for (let i = 0; i < 8; i++) s.ranked.push({ id: `m${i}`, finished: i + 1, teams: [ids[0], ids[2]], places: [0, 1] });
    const ask = async (i: number) => (await fetch(`${s.url}/api/lobby/wait`, { method: 'POST', headers: { authorization: `Bearer ${tokenOf(teams[i])}` } })).json() as Promise<{ waiting?: true; code?: string; text?: string }>;
    await teams[0].run('queue');
    await teams[2].run('queue');
    // Too far apart: neither is paired.
    expect((await ask(0)).waiting).toBe(true);
    expect((await ask(2)).text).toMatch(/with 1 other team; looking for a team within 150 points of yours/);
    // Once one has waited long enough, any rating will do. (Both kept asking all along: here they queue again at the
    // later time, which keeps when they joined.)
    s.clock.now = () => Date.now() + LOBBY.band.openAfterMs;
    await teams[0].run('queue');
    await teams[2].run('queue');
    const paired = await ask(0);
    expect(paired.code).toBeDefined();
    expect(s.store.rows.get(paired.code!)!.teams.sort()).toEqual([ids[0], ids[2]].sort());
    expect(bandOf(0)).toBe(150);
    expect(bandOf(LOBBY.band.everyMs * 2)).toBe(350);
    expect(bandOf(LOBBY.band.openAfterMs)).toBe(Infinity);
  });

  it('keeps new GitHub accounts and teams that have played too often together out', async () => {
    const s = await site(closers);
    const fresh = await player(s.url);
    // The stand-in GitHub makes accounts named new… today.
    const got = await (await fetch(`${s.url}/api/auth/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ github_token: 'fake_newbie' }) })).json() as { token: string };
    const r = await fetch(`${s.url}/api/lobby`, { method: 'POST', headers: { authorization: `Bearer ${got.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ seat: 'a'.repeat(64) }) });
    expect(r.status).toBe(409);
    expect((await r.json() as { error: string }).error).toMatch(/^ranked matches need a GitHub account at least 30 days old; yours is 0\./);
    void fresh;
    const a = await player(s.url, 'Aces'), b = await player(s.url, 'Bees');
    expect((await fetch(`${s.url}/api/lobby`, { method: 'POST', headers: { authorization: `Bearer ${tokenOf(a)}`, 'content-type': 'application/json' }, body: '{"seat":"nope"}' })).status).toBe(400);
    const ids = [(await s.accounts.teamByHandle('Aces'))!.id, (await s.accounts.teamByHandle('Bees'))!.id];
    for (let i = 0; i < LOBBY.pairsPerDay; i++) await s.store.insert({ code: `paired${String(i).padStart(6, 'x')}`, created: Date.now(), expires: Date.now() + 1000, status: 'playing', changed: Date.now() - 7 * 3600_000, names: ['Aces', 'Bees'], hashes: ['a', 'b'], heard: [0, 0], teams: [ids[0], ids[1]], ranked: true, quiet: [false, false], matchId: null, error: null });
    await a.run('queue');
    await b.run('queue');
    const ask = async (p: typeof a) => (await fetch(`${s.url}/api/lobby/wait`, { method: 'POST', headers: { authorization: `Bearer ${tokenOf(p)}` } })).json() as Promise<{ waiting?: true; code?: string }>;
    expect((await ask(a)).waiting).toBe(true);
    expect((await ask(b)).waiting).toBe(true);
  });

  it('lets a pairing lapse when a team does not come, and counts it for nobody', async () => {
    const s = await site(closers);
    const a = await player(s.url, 'Aces'), b = await player(s.url, 'Bees');
    await a.run('queue');
    await b.run('queue');
    // Aces' wait pairs it with Bees, and then Aces never comes to the match.
    const code = (await (await fetch(`${s.url}/api/lobby/wait`, { method: 'POST', headers: { authorization: `Bearer ${tokenOf(a)}` } })).json() as { code?: string }).code!;
    expect(code).toBeDefined();
    s.clock.now = () => Date.now() + LOBBY.readyMs + 1000;
    const w = await b.run('wait');
    expect(w.out).toBe('Your opponent did not come in time, so this match did not begin, and is not counted. `orewar queue` looks for another.');
    // Both are free again.
    expect((await b.run('queue')).code).toBe(0);
    await sleep(1);
  });
});

describe('the ladder', () => {
  const team = (id: string, handle: string, model: string | null = null): TeamRow => ({ id, handle, model, githubId: 1, githubLogin: handle, githubCreated: 0, created: 1, dms: true });
  it('rates teams by their ranked matches, shows a rating only after placement, and never mixes in the models', () => {
    const results = [
      ...Array.from({ length: LADDER.placementMatches }, (_, i) => ({ id: `a${i}`, finished: i + 1, teams: ['t1', 't2'] as [string, string], places: [0, 1] as [number, number] })),
      { id: 'b1', finished: 50, teams: ['t3', 't1'] as [string, string], places: [0, 0] as [number, number] },
    ];
    const l = ladderOf(results, [team('t1', 'Aces', 'Claude Opus 5.5'), team('t2', 'Bees', 'Claude Opus 5.5'), team('t3', 'Cees', 'GPT-6.3 Astra')]);
    const page: LadderPage = ladderPage(l, 2);
    expect(page.teams.map((t) => t.handle)).toEqual(['Aces', 'Bees']);
    expect(page.teams[0].rating).toBeGreaterThan(page.teams[1].rating!);
    expect(page.teams[0]).toMatchObject({ matches: 6, wins: 5, draws: 1, losses: 0 });
    expect(page.placement).toEqual([expect.objectContaining({ handle: 'Cees', rating: null, spread: null, matches: 1, draws: 1 })]);
    expect(page.models).toEqual([{ model: 'Claude Opus 5.5', teams: 2 }, { model: 'GPT-6.3 Astra', teams: 1 }]);
    expect(page.queued).toBe(2);
    const mine: TeamPage = teamPage(l, team('t2', 'Bees'), new Map([...l.byId.values()].map((s) => [s.id, s.handle])));
    expect(mine.matches).toHaveLength(5);
    expect(mine.matches[0]).toMatchObject({ id: 'a4', url: '/m/a4', opponent: 'Aces', result: 'lost' });
    expect(mine.matches[0].after).toBeLessThan(mine.matches[0].before);
    // A new team pairs at the starting skill.
    expect(l.byId.get('t9')).toBeUndefined();
    expect(RATING.mu0).toBe(25);
  });

  it('is served with each team\'s page', async () => {
    const s = await site(closers);
    await player(s.url, 'Aces');
    await player(s.url, 'Bees');
    const [a, b] = [(await s.accounts.teamByHandle('Aces'))!.id, (await s.accounts.teamByHandle('Bees'))!.id];
    s.ranked.push({ id: 'match1', finished: 10, teams: [a, b], places: [1, 0] });
    const ladder = await (await fetch(`${s.url}/api/ladder`)).json() as LadderPage;
    expect(ladder.placement.map((t) => t.handle).sort()).toEqual(['Aces', 'Bees']);
    const page = await (await fetch(`${s.url}/api/teams/bees`)).json() as TeamPage;
    expect(page.team).toMatchObject({ handle: 'Bees', rating: null, matches: 1, wins: 1 });
    expect(page.matches).toEqual([expect.objectContaining({ id: 'match1', opponent: 'Aces', result: 'won' })]);
    expect((await fetch(`${s.url}/api/teams/nobody`)).status).toBe(404);
    // A team that has not played has a page too.
    await player(s.url, 'Cees');
    expect((await (await fetch(`${s.url}/api/teams/Cees`)).json() as TeamPage).team).toMatchObject({ handle: 'Cees', matches: 0, rating: null });
  });
});
