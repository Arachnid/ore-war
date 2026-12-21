// A site for teams' kits, as the Worker and its stand-in serve it: sign-in, challenges, the lobby and the ladder over
// HTTP, with their rows in memory and each match played by a runner service in this process. For the tests of
// teams (team.test.ts, lobby.test.ts).
import { mkdtempSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import { accountsApi, fakeGitHub, memoryAccounts } from '../cloud/src/accounts';
import { memoryChallenges, type ChallengeDeps, type StartedMatch } from '../cloud/src/challenge';
import { challengesApi, depsOf } from '../cloud/src/challenges';
import { ladderApi, ladderOf, type LadderSource, type RankedResult } from '../cloud/src/ladder';
import { lobbyApi, memoryLobby } from '../cloud/src/lobby';
import type { Moderate } from '../cloud/src/moderation';
import { BadRequest } from '../cloud/src/validate';
import { teamGitFetch } from '../cloud/src/team-repo';
import { devGit, nodeRequest } from '../scripts/dev-git';
import { TEAM_GIT_PATH } from '../src/server/api';
import { kit } from '../src/devbox/kit';
import { orewar } from '../src/devbox/orewar';
import { serve } from '../src/server/http';

const sleep = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));

/** A site for the kit: the challenge API over HTTP, as the Worker and its stand-in serve it, with each match played
 *  by a runner service in this process. `clock` is the challenges' time. */
export async function site(closers: (() => void)[], o: { tickCap?: number; full?: () => boolean; seed?: number; moderate?: Moderate } = {}) {
  const gits = await devGit(mkdtempSync(join(tmpdir(), 'orewar-git-')));
  closers.push(gits.close);
  const store = memoryChallenges(), accounts = memoryAccounts(), github = fakeGitHub(), lobby = memoryLobby();
  /** The ladder's results: what a test says the ranked matches ended as. */
  const ranked: RankedResult[] = [];
  const ladder: LadderSource = {
    results: async () => [...ranked],
    teams: async (ids) => (await Promise.all(ids.map((id) => accounts.team(id)))).filter((t) => t !== null),
    queued: async () => [...lobby.rows.values()].filter((r) => r.code === null).length,
  };
  const runners = new Map<string, Awaited<ReturnType<typeof serve>>>();
  const clock = { now: () => Date.now() };
  const starts: { factions: unknown; map: string }[] = [];
  /** What the runners logged: said when a match fails, so a failure on CI says why. */
  const logs: string[] = [];
  const deps: ChallengeDeps = {
    store, now: () => clock.now(), repo: gits.repo, model: async (id) => (await accounts.team(id))?.model ?? null,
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
    if (req.url?.startsWith(`${TEAM_GIT_PATH}/`)) {
      void teamGitFetch(nodeRequest(req), gits.ns, accounts, clock.now()).then(async (r) => { res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer())); });
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => void (async () => {
      const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      const path = new URL(req.url ?? '/', 'http://site').pathname, text = Buffer.concat(chunks).toString('utf8');
      const headers = new Headers();
      for (const k of ['authorization', 'content-type', 'x-orewar-kit']) if (typeof req.headers[k] === 'string') headers.set(k, req.headers[k] as string);
      const asked = new Request(`http://site${req.url}`, { method: req.method, headers, ...(req.method === 'POST' ? { body: text } : {}) });
      try {
        const host = { ...deps, accounts, limited: async () => null, maxBodyBytes: 16384 };
        const answer = path.startsWith('/api/challenges') ? await challengesApi(asked, { CHALLENGES: 'open' }, path, host)
          : path.startsWith('/api/lobby') ? await lobbyApi(asked, path, {
            store: lobby, challenges: depsOf(host), accounts, maxBodyBytes: 16384, now: () => clock.now(), coin: () => 0,
            ladder: async () => ladderOf(ranked, await ladder.teams([...new Set(ranked.flatMap((r) => r.teams))])),
          })
          : path === '/api/ladder' || path.startsWith('/api/teams/') ? await ladderApi(asked, path, ladder, accounts)
          : await accountsApi(asked, path, { store: accounts, github, limited: async () => null, maxBodyBytes: 16384, now: () => clock.now(), moderate: o.moderate ?? null });
        res.writeHead(answer.status, { 'content-type': 'application/json' });
        res.end(await answer.text());
      } catch (e) { send(e instanceof BadRequest ? e.status : 500, { error: (e as Error).message }); }
    })());
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  closers.push(() => { server.closeAllConnections(); server.close(); });
  return { gits, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, store, accounts, lobby, ranked, deps, runners, clock, starts, logs };
}
/** One team's kit on this machine: its own file, its commands run in this process, pauses cut short. `handle`: signs
 *  it in (by the stand-in GitHub) under that handle first. */
export async function player(url: string, handle?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'orewar-team-'));
  const env = { OREWAR_CONFIG: join(dir, 'team.json'), OREWAR_SITE: url };
  const notes: string[] = [];
  const run = async (cmd: string, ...args: string[]): Promise<{ code: number; out: string }> => {
    const lines: string[] = [];
    const code = await kit(cmd, args, env, (t) => lines.push(t), dir, { note: (t) => notes.push(t), pause: () => sleep(15), retries: 3 });
    return { code, out: lines.join('\n') };
  };
  /** Through `orewar` itself, as at a shell: the game's commands, and the kit's. */
  const at = { cwd: dir };
  const sh = async (...argv: string[]): Promise<{ code: number; out: string }> => {
    const lines: string[] = [];
    const code = await orewar(argv, env, (t) => lines.push(t), at.cwd);
    return { code, out: lines.join('\n') };
  };
  /** Clones the team's repository, where `sh` then runs, and answers its folder. */
  const repo = async (): Promise<string> => { const r = await run('repo'); expect(r.code, r.out).toBe(0); return (at.cwd = join(dir, 'orewar-team')); };
  if (handle) { const r = await run('login', '--handle', handle); expect(r.code, r.out).toBe(0); }
  return { env, dir, notes, run, sh, repo };
}

