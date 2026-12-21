// The hosted app on one machine, without Cloudflare: a DEVELOPMENT STAND-IN for the Worker and its MatchRoom (cloud/).
//
//   npm run dev:hosted            builds the pages, then serves http://127.0.0.1:8787/   (PORT= to change)
//
// It serves the built pages on the Worker's routes (`/`, `/new`, `/m/<id>`) and the Worker's API (src/server/api.ts),
// and runs real matches: one runner process per match (`src/server/main.ts` on a free port), whose event stream it
// relays to watchers over WebSocket in the shapes MatchRoom uses. Finished replays are kept under out/hosted/, and
// beside each the notes and shots of its commentary, if it asked for one; the index of matches is in memory and
// gone when this stops.
//
// What it is not: it has no rate limit, no accounts and no protection beyond listening on 127.0.0.1 only; nothing
// here is meant to face the internet. A model plays from its dev box, and there are none here: a dev-box faction
// needs a stand-in box (`devBox`, an OpenCode server), as the end-to-end test gives it. A commentary needs an AI
// Gateway in the environment (CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN, or AI_GATEWAY_URL): the runners inherit it.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, resolve, sep } from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spendsCredits } from '../cloud/src/admin';
import { memoryChallenges, type StartedMatch } from '../cloud/src/challenge';
import { teamGitFetch } from '../cloud/src/team-repo';
import { devGit, nodeRequest } from './dev-git';
import { challengesApi, depsOf, type ChallengeHost } from '../cloud/src/challenges';
import { lobbyApi, memoryLobby } from '../cloud/src/lobby';
import { ladderApi, ladderOf, rankedResult, type LadderSource } from '../cloud/src/ladder';
import { accountsApi, fakeGitHub, memoryAccounts, type GitHub } from '../cloud/src/accounts';
import { teamMatch } from '../cloud/src/team-match';
import { starterSetup } from '../src/harness/repo';
import { limitsOf } from '../cloud/src/limits';
import { MATCH_ID, movedTo, pagePath } from '../cloud/src/routes';
import { HttpRunnerClient, RunnerError, type RunnerTarget } from '../cloud/src/runner';
import { BadRequest, validateCreate } from '../cloud/src/validate';
import { AUTH_DEVICE_PATH, AUTH_GITHUB_PATH, AUTH_LOGOUT_PATH, AUTH_TOKEN_PATH, CHALLENGES_PATH, LADDER_PATH, LOBBY_LEAVE_PATH, LOBBY_PATH, LOBBY_WAIT_PATH, TEAM_GIT_PATH, TEAM_PATH } from '../src/server/api';
import type { MatchRequest } from '../src/server/protocol';
import { ADMIN_MATCHES_PATH, notesPath, replayPath, shotsPath, watchPath, type AgentsPage, type ApiError, type CreateMatchResponse, type GalleryPage, type GapMessage, type MatchInfo, type StopReply } from '../src/server/api';
import type { CommentaryStatus, RunnerEvent, StatusEvent } from '../src/server/protocol';
import { counts, matchRatingsPage, modelRatingPage, rateAll, rateable, ratingsPage, seriesMatches, seriesRatingsPage, standingsOf, tentativeCounts, type Standings } from '../src/server/ratings';
import { ADMIN_SERIES_PATH, SERIES_ID, SERIES_LIMITS, parseSeries, seriesFilePath, seriesPath, summaryOf, type CreateSeriesResponse, type SeriesFile, type SeriesInfo, type SeriesListPage } from '../src/server/series';
import { acceptWebSocket, type LiteSocket } from './ws-lite';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.gz': 'application/gzip' };

export interface HostedOptions {
  /** 0 picks a free port. */
  port?: number;
  /** The built pages. Default: viewer/dist. */
  dist?: string;
  /** Where finished replays go. Default: out/hosted. */
  outDir?: string;
  /** Added to each runner's environment: a test names its stand-in gateway here (AI_GATEWAY_URL). */
  runnerEnv?: Record<string, string>;
  /** Where dev-box factions play: one OpenCode server that every dev-box faction's box is, with the starter setup
   *  and no repository. `token` is the door token each is told (default: a new one each). Without it, a dev-box
   *  faction is refused. */
  devBox?: { url: string; token?: string };
  /** Keep at most this many `lines` events of a match for late joiners; one who needs older ones is sent a `gap`
   *  message, as MatchRoom does when its buffer is full. Default: keep them all. */
  keepLinesEvents?: number;
  /** Milliseconds after a match ends before its events are dropped and `/live` answers 410. Default: 10 minutes. */
  liveTailMs?: number;
  /** The GitHub teams sign in with. Default: the stand-in's own (cloud/src/accounts.ts fakeGitHub). */
  github?: GitHub;
  /** The tick cap of a challenge's match, for a test that wants a short one. Default: the game's. */
  challengeTickCap?: number;
  log?: (line: string) => void;
}
export interface Hosted { url: string; port: number; outDir: string; close(): Promise<void> }

/** One runner process, as the room's client sees a Container. */
class ChildRunner implements RunnerTarget {
  private child: ChildProcess | null = null;
  private base = '';
  constructor(private runnerEnv: Record<string, string>, private log: (line: string) => void) {}

  boot(): Promise<void> {
    return new Promise((ok, fail) => {
      const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/main.ts'], {
        cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...this.runnerEnv, PORT: '0', HOST: '127.0.0.1' },
      });
      this.child = child;
      let text = '';
      const onLine = (line: string) => {
        if (line) this.log(`runner ${child.pid}: ${line}`);
        const port = /listening on port (\d+)/.exec(line)?.[1];
        if (port) { this.base = `http://127.0.0.1:${port}`; ok(); }
      };
      child.stdout!.setEncoding('utf8').on('data', (chunk: string) => { text += chunk; const lines = text.split('\n'); text = lines.pop()!; lines.forEach(onLine); });
      child.stderr!.setEncoding('utf8').on('data', (chunk: string) => this.log(`runner ${child.pid}: ${chunk.trimEnd()}`));
      child.once('error', fail);
      child.once('exit', (code) => { this.child = null; fail(new Error(`the runner exited (${code})`)); });
    });
  }
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    return fetch(this.base + url.pathname + url.search, { method: request.method, headers: request.headers, body: request.method === 'POST' ? await request.text() : undefined, signal: request.signal });
  }
  async alive(): Promise<boolean> { return this.child !== null && this.child.exitCode === null; }
  async halt(): Promise<void> { this.child?.kill(); this.child = null; }
}

interface Kept { seq: number; type: Exclude<RunnerEvent['type'], 'activity'> | `activity:${number}`; line0: number; data: string }
interface Match {
  info: MatchInfo;
  target: ChildRunner; client: HttpRunnerClient;
  /** What a late joiner is sent: every `lines` event (unless trimmed), the latest status, the errors. */
  events: Kept[];
  lastSeq: number; lines: number; trimmedSeq: number;
  sockets: Set<LiteSocket>;
  /** The events have been dropped: `/live` answers 410. */
  purged: boolean;
  replayFile: string | null;
  /** For the ratings: whether the match may count, and why the runner ended it early. */
  rateable: boolean; stopped: string | null;
  /** The runner's latest word on the commentary, and its files once saved. */
  told: CommentaryStatus | null;
  files: { notes: string | null; shots: string | null };
}

const isOver = (m: Match): boolean => m.info.status === 'done' || m.info.status === 'failed';
const sleep = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));

export async function startHosted(o: HostedOptions = {}): Promise<Hosted> {
  const dist = resolve(o.dist ?? join(ROOT, 'viewer', 'dist')), outDir = resolve(o.outDir ?? join(ROOT, 'out', 'hosted'));
  const log = o.log ?? (() => {}), limits = limitsOf(), runnerEnv = o.runnerEnv ?? {};
  const matches = new Map<string, Match>();
  /** Rated series, as the Worker keeps them in D1 and R2. */
  const series = new Map<string, { info: SeriesInfo; file: SeriesFile }>();
  /** Challenges between teams, as the Worker keeps them in D1. */
  const challenges = memoryChallenges();
  /** Teams and their tokens, as the Worker keeps them in D1; signed in through a GitHub of the stand-in's own
   *  (every sign-in approved at once, as a new account each time) unless one is given. */
  const accounts = memoryAccounts(), github = o.github ?? fakeGitHub();
  /** The lobby's queue, and the ladder read from the ranked challenges' finished matches. */
  const lobby = memoryLobby();
  /** Teams' repositories, as the Worker keeps them in Artifacts: bare ones here, behind git's own HTTP server. They last
   *  as long as the teams do, which are in memory. */
  const gits = await devGit(mkdtempSync(join(tmpdir(), 'orewar-git-')));
  const ladderSource: LadderSource = {
    results: async () => [...challenges.rows.values()].filter((c) => c.ranked && c.matchId && c.teams[0] && c.teams[1]).flatMap((c) => {
      const m = matches.get(c.matchId!);
      return m && m.info.status === 'done' && m.info.finished && !m.info.void ? rankedResult(m.info.id, m.info.finished, [c.teams[0]!, c.teams[1]!], m.info.factions) : [];
    }).sort((a, b) => a.finished - b.finished),
    teams: async (ids) => (await Promise.all(ids.map((id) => accounts.team(id)))).filter((t) => t !== null),
    queued: async () => [...lobby.rows.values()].filter((r) => r.code === null).length,
  };
  mkdirSync(outDir, { recursive: true });

  const json = (res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };
  const fail = (res: http.ServerResponse, status: number, error: string): void => json(res, status, { error } satisfies ApiError);

  function readBody(req: http.IncomingMessage, max: number): Promise<unknown> {
    return new Promise((ok, no) => {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (c: Buffer) => { size += c.length; if (size <= max) chunks.push(c); });
      req.on('error', () => no(new BadRequest('the body could not be read')));
      req.on('end', () => {
        if (size > max) return no(new BadRequest(`the body is larger than ${max} bytes`, 413));
        try { ok(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { no(new BadRequest('the body is not JSON')); }
      });
    });
  }

  // ---- A match's events: what MatchRoom.handle does, in memory ----

  function broadcast(m: Match, data: string): void { for (const ws of m.sockets) ws.send(data); }

  function handle(m: Match, event: RunnerEvent): void {
    if (event.seq <= m.lastSeq) return;
    const line0 = m.lines, info = m.info;
    if (event.type === 'lines') {
      m.lines += event.lines.length;
      for (const line of event.lines) {
        if (line.k === 'header') line.factions.forEach((f, i) => { if (info.factions[i] && f.model) info.factions[i].model = f.model; });
      }
    } else if (event.type === 'status') {
      if (event.phase === 'prep' || event.phase === 'running' || event.phase === 'commentary') info.status = event.phase;
      if (info.commentary && event.commentary) {
        m.told = event.commentary;
        info.commentary.usd = event.commentary.usd;
        if (event.commentary.message) info.commentary.error = event.commentary.message.slice(0, 300);
        if (event.commentary.state === 'failed') info.commentary.state = 'failed';
      }
      info.ticks = Math.max(info.ticks, event.tick, event.result?.ticks ?? 0);
      info.tickCap = event.tickCap;
      info.spend = event.spend;
      if (event.result) {
        info.factions.forEach((f, i) => { f.place = event.result!.places[i] ?? null; });
        m.stopped = event.result.stopped ?? null;
      }
      m.events = m.events.filter((e) => e.type !== 'status'); // only the latest is worth keeping
    } else if (event.type === 'activity') {
      // As the room does: only each faction's newest is kept, and a stand-in for an older one is not kept at all.
      if ('stale' in event) { m.lastSeq = event.seq; return; }
      m.events = m.events.filter((e) => e.type !== `activity:${event.faction}`);
    } else {
      info.error = event.message.slice(0, 300);
    }
    const data = JSON.stringify(event);
    m.events.push({ seq: event.seq, type: event.type === 'activity' ? `activity:${event.faction}` : event.type, line0, data });
    m.lastSeq = event.seq;
    if (o.keepLinesEvents !== undefined) {
      while (m.events.filter((e) => e.type === 'lines').length > o.keepLinesEvents) {
        const at = m.events.findIndex((e) => e.type === 'lines');
        m.trimmedSeq = m.events[at].seq;
        m.events.splice(at, 1);
      }
    }
    broadcast(m, data);
  }

  /** Reads the runner's events to the end of the match, picking the stream up again if it drops. */
  async function pump(m: Match): Promise<void> {
    for (let failures = 0; !isOver(m);) {
      try {
        for await (const event of m.client.events(m.lastSeq + 1)) {
          failures = 0;
          handle(m, event);
          // The match is over and its commentary begins: the replay is final, so it is kept now, whatever follows.
          if (event.type === 'status' && event.phase === 'commentary' && !m.replayFile) await saveReplay(m).catch(() => {});
          if (event.type === 'status' && (event.phase === 'done' || event.phase === 'failed')) return finish(m, event.phase, event.message ?? null);
        }
      } catch { /* counted below */ }
      if (++failures > 3 || !(await m.target.alive())) return finish(m, 'failed', 'lost the runner');
      await sleep(500);
    }
  }

  async function saveReplay(m: Match): Promise<void> {
    const response = await m.client.replay();
    if (!response.ok) throw new Error(`the runner answered ${response.status}`);
    const file = join(outDir, `${m.info.id}.replay.gz`);
    writeFileSync(file, Buffer.from(await response.arrayBuffer()));
    m.replayFile = file;
    m.info.replayUrl = replayPath(m.info.id);
  }

  async function finish(m: Match, outcome: 'done' | 'failed', why: string | null): Promise<void> {
    if (isOver(m)) return;
    const info = m.info, c = info.commentary;
    if (outcome === 'failed' && info.status === 'commentary' && c) {
      // The match was over; only its commentary is lost.
      outcome = 'done';
      c.state = 'failed';
      c.error = `the commentary was lost: ${why ?? 'the runner failed'}`;
      why = null;
    }
    // The replay: complete when the match is done; whatever the runner still has when it failed.
    if (!m.replayFile) {
      try { await saveReplay(m); }
      catch (e) { if (outcome === 'done') { outcome = 'failed'; why = `the replay could not be saved: ${(e as Error).message}`; } }
    }
    // The commentary's files, beside the replay, when the runner says it has them.
    if (c && c.state === 'running') {
      if (outcome === 'done' && m.told?.state === 'done') {
        try {
          for (const what of ['notes', 'shots'] as const) {
            if (!(what === 'notes' ? m.told.hasNotes : m.told.hasShots)) continue;
            const response = await m.client.file(what);
            if (!response.ok) throw new Error(`the runner answered ${response.status} for the ${what}`);
            const text = await response.text();
            JSON.parse(text);
            const file = join(outDir, `${info.id}.${what}.json`);
            writeFileSync(file, text);
            m.files[what] = file;
          }
          c.state = 'done';
        } catch (e) {
          c.state = m.files.notes || m.files.shots ? 'done' : 'failed';
          c.error = `the commentary could not be saved: ${(e as Error).message}`;
        }
        c.notesUrl = m.files.notes ? notesPath(info.id) : null;
        c.shotsUrl = m.files.shots ? shotsPath(info.id) : null;
      } else {
        c.state = 'failed';
        c.error ??= outcome === 'failed' ? 'the match failed, so no commentary was written' : 'the runner said nothing of the commentary';
      }
    }
    // Tell the watchers, unless the runner's own last word already did.
    const said = m.events.some((e) => e.type === 'status' && (JSON.parse(e.data) as StatusEvent).phase === outcome);
    if (!said && (outcome === 'failed' || c)) {
      handle(m, {
        seq: m.lastSeq + 1, type: 'status', phase: outcome, tick: info.ticks, tickCap: info.tickCap ?? 0, spend: info.spend ?? [], spendUsd: 0,
        ...(outcome === 'failed' ? { message: why ?? 'the match failed' }
          : { commentary: { model: c!.model, round: 0, toolCalls: 0, outputTokens: 0, notes: 0, shots: 0, usd: null, ...m.told, state: 'failed' as const, message: c!.error ?? 'the commentary failed' } }),
      });
    }
    info.error = outcome === 'failed' ? (why ?? info.error ?? 'the match failed') : null;
    info.replayUrl = m.replayFile ? replayPath(info.id) : null;
    info.finished = Date.now();
    info.status = outcome;
    info.rated = counts({ rateable: m.rateable, done: outcome === 'done', stopped: m.stopped, places: info.factions.map((f) => f.place) });
    log(`match ${info.id}: ${outcome}${info.error ? `: ${info.error}` : ''}`);
    for (const ws of m.sockets) ws.close('match over');
    await m.target.halt();
    setTimeout(() => { m.events = []; m.purged = true; }, o.liveTailMs ?? 600_000).unref();
  }

  // ---- The API ----

  /** `POST /api/matches` (scripted factions only) and `POST /api/admin/matches`, as the Worker's. There is no
   *  Cloudflare Access in front of this machine, so its admin addresses are open to whoever can reach it. */
  async function createMatch(req: http.IncomingMessage, res: http.ServerResponse, admin: boolean): Promise<void> {
    const { request, isPublic } = validateCreate(await readBody(req, limits.maxBodyBytes), limits);
    if (!admin && spendsCredits(request)) return fail(res, 403, `a match with a model or a commentary spends this server's AI credits, so only the admin starts one (${ADMIN_MATCHES_PATH}, behind a Cloudflare Access sign-in); scripted factions can play here`);
    for (const f of request.factions) {
      if (f.adapter !== 'devbox') continue;
      if (!o.devBox) return fail(res, 400, `faction "${f.name}": this server has no dev boxes`);
      f.box = { url: o.devBox.url, token: o.devBox.token ?? randomBytes(18).toString('hex'), setup: starterSetup() };
    }
    const made = await begin(request, isPublic);
    if (!made.ok) return fail(res, made.status, made.error);
    json(res, 201, { id: made.id, watchUrl: watchPath(made.id) } satisfies CreateMatchResponse);
  }

  /** Takes a place and starts the match with a runner of its own: what the Worker's startMatch does. */
  async function begin(request: MatchRequest & { seed: number }, isPublic: boolean): Promise<StartedMatch> {
    if ([...matches.values()].filter((m) => !isOver(m)).length >= limits.maxConcurrent) return { ok: false, status: 503, error: 'the server is running as many matches as it allows; try again in a while' };
    const id = randomBytes(8).toString('hex');
    const target = new ChildRunner(runnerEnv, log);
    const m: Match = {
      info: {
        id, status: 'starting', created: Date.now(), finished: null, map: request.map, seed: request.seed, ticks: 0, tickCap: request.rules?.tickCap ?? null,
        factions: request.factions.map((f) => ({ name: f.name, adapter: f.adapter, model: f.model ?? null, place: null })),
        spend: null, public: isPublic, rated: rateable(request.factions, isPublic), replayUrl: replayPath(id), error: null,
        // Of the commentator only its model's name is kept, as of a faction.
        commentary: request.commentary ? { state: 'running', model: request.commentary.model, usd: null, error: null, notesUrl: null, shotsUrl: null } : null,
      },
      target, client: new HttpRunnerClient(target), events: [], lastSeq: 0, lines: 0, trimmedSeq: 0, sockets: new Set(), purged: false, replayFile: null, rateable: rateable(request.factions, isPublic), stopped: null,
      told: null, files: { notes: null, shots: null },
    };
    matches.set(id, m);
    try {
      await m.client.start(request);
    } catch (e) {
      await target.halt();
      matches.delete(id);
      // Refused by the runner (an unknown map, a base URL it will not call): it never existed.
      if (e instanceof RunnerError && e.status >= 400 && e.status < 500) return { ok: false, status: 400, error: e.message };
      return { ok: false, status: 502, error: 'the runner did not start' };
    }
    m.info.status = 'prep';
    log(`match ${id}: started on ${request.map}`);
    void pump(m);
    return { ok: true, id };
  }

  /** A match between teams while it is played: hidden, as on the Worker (either team could watch the other). */
  const hidden = (m: Match): boolean => teamMatch(m.info.factions) && !isOver(m);
  const HIDDEN = 'this match is between two teams, and is hidden until it ends: either could see the other from here';
  const infoOf = (m: Match): MatchInfo => (hidden(m) ? { ...m.info, replayUrl: null, hidden: true } : m.info);

  /** The challenge and sign-in APIs, as the Worker's (cloud/src/challenges.ts, cloud/src/accounts.ts), with their rows
   *  in memory and no rate limit. */
  async function challengeApi(req: http.IncomingMessage, res: http.ServerResponse, path: string): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const gone = new AbortController();
    res.on('close', () => { if (!res.writableEnded) gone.abort(); });
    const headers = new Headers();
    for (const k of ['authorization', 'content-type', 'x-orewar-kit']) if (typeof req.headers[k] === 'string') headers.set(k, req.headers[k] as string);
    const asked = new Request(`http://local${req.url ?? path}`, { method: req.method, headers, ...(req.method === 'POST' ? { body: Buffer.concat(chunks) } : {}), signal: gone.signal });
    let answer: Response;
    try {
      const host: ChallengeHost = {
        store: challenges, accounts, repo: gits.repo, maxBodyBytes: limits.maxBodyBytes, limited: async () => null,
        start: (factions, map) => begin({ map, seed: 1 + Math.floor(Math.random() * 0x7ffffffe), factions, ...(o.challengeTickCap ? { rules: { tickCap: o.challengeTickCap } } : {}) }, false),
        door: (id, onward) => { const m = matches.get(id); if (!m || isOver(m)) throw new Error('no runner'); return m.target.fetch(onward); },
        match: async (id) => { const m = matches.get(id); return m ? { over: isOver(m), failed: m.info.status === 'failed', error: m.info.error } : null; },
      };
      answer = path.startsWith(CHALLENGES_PATH) ? await challengesApi(asked, { CHALLENGES: 'open' }, path, host)
        : path.startsWith(LOBBY_PATH) ? await lobbyApi(asked, path, {
          store: lobby, challenges: depsOf(host), accounts, maxBodyBytes: limits.maxBodyBytes, now: () => Date.now(),
          ladder: async () => { const r = await ladderSource.results(); return ladderOf(r, await ladderSource.teams([...new Set(r.flatMap((x) => x.teams))])); },
        })
        : path === LADDER_PATH || path.startsWith('/api/teams/') ? await ladderApi(asked, path, ladderSource, accounts)
        : await accountsApi(asked, path, { store: accounts, github, maxBodyBytes: limits.maxBodyBytes, limited: async () => null, now: () => Date.now() });
    } catch (e) {
      if (e instanceof BadRequest) return fail(res, e.status, e.message);
      throw e;
    }
    res.writeHead(answer.status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(await answer.text());
  }

  /** A team's git, as the Worker's (cloud/src/team-repo.ts): bytes in and out, untouched. */
  async function gitApi(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const answer = await teamGitFetch(nodeRequest(req), gits.ns, accounts, Date.now());
    res.writeHead(answer.status, Object.fromEntries(answer.headers));
    res.end(Buffer.from(await answer.arrayBuffer()));
  }

  /** `modelsOnly` (`?scripted=no`): only matches every faction of which a model played, as the Worker answers it;
   *  `withCommentary` (`?commentary=yes`): only finished matches whose commentary left a cut. */
  function gallery(res: http.ServerResponse, modelsOnly = false, withCommentary = false): void {
    const all = [...matches.values()].filter((m) => m.info.public && (!modelsOnly || m.info.factions.every((f) => f.adapter !== 'scripted'))).map((m) => m.info);
    const page: GalleryPage = {
      matches: all.filter((i) => i.status === 'done' && (!withCommentary || !!i.commentary?.shotsUrl)).sort((a, b) => b.finished! - a.finished!), cursor: null, // one page: the index is small
      running: all.filter((i) => i.status !== 'done' && i.status !== 'failed').sort((a, b) => b.created - a.created),
    };
    json(res, 200, page);
  }

  async function replay(m: Match, res: http.ServerResponse): Promise<void> {
    let bytes: Buffer;
    if (hidden(m)) return fail(res, 403, HIDDEN);
    if (m.replayFile) bytes = readFileSync(m.replayFile);
    else if (isOver(m)) return fail(res, 404, 'this match has no replay');
    else {
      const response = await m.client.replay().catch(() => null);
      if (!response?.ok) return fail(res, 503, 'the runner has no replay yet');
      bytes = Buffer.from(await response.arrayBuffer());
    }
    res.writeHead(200, { 'content-type': 'application/gzip', 'content-length': String(bytes.length), 'content-disposition': `attachment; filename="${m.info.id}.replay.gz"`, 'cache-control': 'no-store' });
    res.end(bytes);
  }

  /** `GET /api/matches/:id/notes` and `/shots`: the commentary's files, as JSON. */
  function commentaryFile(m: Match, what: 'notes' | 'shots', res: http.ServerResponse): void {
    const file = m.files[what], c = m.info.commentary;
    if (!file) return fail(res, 404, !c ? 'this match has no commentary' : c.state === 'running' ? `there are no ${what} yet` : `this match has no ${what}`);
    res.writeHead(200, { 'content-type': 'application/json', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
    res.end(readFileSync(file));
  }

  /** `POST /api/admin/matches/:id/stop`, open here as every admin address is (no Cloudflare Access). */
  async function stop(m: Match, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    req.resume();
    if (isOver(m) || m.info.status === 'starting') return fail(res, 409, 'the match is not running');
    try { await m.client.stop(); } catch { return fail(res, 502, 'the runner did not take the stop'); }
    json(res, 202, { ok: true } satisfies StopReply);
  }

  /** The ratings from the matches in memory, as the Worker works them out from D1. */
  const ratings = (): Standings => {
    const done = [...matches.values()].map((m) => m.info).filter((m) => m.status === 'done' && m.finished !== null);
    const pairs = [...series.values()].flatMap((s) => seriesMatches(s.info.id, s.info.created, s.info.summary));
    const asRated = (m: MatchInfo) => ({ id: m.id, finished: m.finished!, factions: m.factions });
    return { ...standingsOf(done.filter(tentativeCounts).map(asRated), pairs), ...(done.some((m) => m.rated) ? { rated: rateAll([...done.filter((m) => m.rated).map(asRated), ...pairs]) } : {}) };
  };

  /** Rated series: what the Worker's seriesApi does, in memory. */
  async function seriesApi(req: http.IncomingMessage, res: http.ServerResponse, path: string): Promise<void> {
    const method = req.method ?? 'GET';
    if (path === ADMIN_SERIES_PATH) {
      if (method !== 'POST') return fail(res, 405, 'method not allowed');
      const body = await readBody(req, SERIES_LIMITS.bytes);
      let file: SeriesFile;
      try { file = parseSeries(body); } catch (e) { return fail(res, 400, (e as Error).message); }
      const id = randomBytes(8).toString('hex'), summary = summaryOf(file);
      series.set(id, { info: { id, created: Date.now(), summary, fileUrl: seriesFilePath(id) }, file });
      return json(res, 201, { id, url: seriesPath(id), rated: summary.pairs.filter((p) => p.rated).length } satisfies CreateSeriesResponse);
    }
    const removing = new RegExp(`^${ADMIN_SERIES_PATH}/([^/]+)$`).exec(path);
    if (removing) {
      if (method !== 'DELETE') return fail(res, 405, 'method not allowed');
      if (!series.delete(removing[1])) return fail(res, 404, 'no such series');
      return json(res, 200, { ok: true });
    }
    if (path === '/api/series') {
      if (method === 'GET') return json(res, 200, { series: [...series.values()].map((s) => s.info).sort((a, b) => b.created - a.created).slice(0, 50) } satisfies SeriesListPage);
      req.resume();
      return fail(res, 405, method === 'POST' ? `a series is added by the admin, at ${ADMIN_SERIES_PATH}` : 'method not allowed');
    }
    const found = /^\/api\/series\/([^/]+)(\/[a-z]+)?$/.exec(path);
    const s = found && SERIES_ID.test(found[1]) ? series.get(found[1]) : undefined;
    if (!found || !s) return fail(res, 404, found ? 'no such series' : 'not found');
    const action = found[2];
    if (method !== 'GET') return fail(res, 405, 'method not allowed');
    if (action === undefined) return json(res, 200, s.info);
    if (action === '/ratings') return json(res, 200, seriesRatingsPage(ratings().rated, s.info.id));
    if (action === '/file') return json(res, 200, s.file);
    fail(res, 404, 'not found');
  }

  async function api(req: http.IncomingMessage, res: http.ServerResponse, path: string, query: URLSearchParams): Promise<void> {
    const method = req.method ?? 'GET';
    if (path === '/api/ratings' && method === 'GET') return json(res, 200, ratingsPage(ratings()));
    // A report of a match's text: taken, and only logged here (the Worker keeps it for the admin: cloud/src/listing.ts).
    const reported = /^\/api\/matches\/([^/]+)\/report$/.exec(path);
    if (reported && method === 'POST') {
      if (!matches.has(reported[1])) return fail(res, 404, 'no such match');
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      log(`report of match ${reported[1]}: ${Buffer.concat(chunks).toString('utf8').slice(0, 600)}`);
      return json(res, 201, { reported: reported[1] });
    }
    if (path === '/api/ratings/model' && method === 'GET') {
      const found = modelRatingPage(ratings(), query.get('name') ?? '');
      const cut = new Set([...matches.values()].filter((m) => m.info.status === 'done' && !!m.info.commentary?.shotsUrl).map((m) => m.info.id));
      return found ? json(res, 200, { ...found, commentated: found.matches.map((c) => c.match).filter((id) => cut.has(id)) }) : fail(res, 404, 'no matches for this model');
    }
    if (path === '/api/series' || path.startsWith('/api/series/') || path === ADMIN_SERIES_PATH || path.startsWith(`${ADMIN_SERIES_PATH}/`)) return seriesApi(req, res, path);
    if (path.startsWith(`${TEAM_GIT_PATH}/`)) return gitApi(req, res);
    if (path === CHALLENGES_PATH || path.startsWith(`${CHALLENGES_PATH}/`) || path === AUTH_GITHUB_PATH || path === AUTH_DEVICE_PATH || path === AUTH_TOKEN_PATH || path.startsWith('/api/fake-github/') || path === AUTH_LOGOUT_PATH || path === TEAM_PATH
      || path === LOBBY_PATH || path === LOBBY_WAIT_PATH || path === LOBBY_LEAVE_PATH || path === LADDER_PATH || path.startsWith('/api/teams/')) return challengeApi(req, res, path);
    // No players or endpoints are kept here: New match offers the known catalogue models, and any id typed in.
    if ((path === '/api/admin/players' || path === '/api/players') && method === 'GET') return json(res, 200, { players: [] });
    if (path === '/api/admin/endpoints' && method === 'GET') return json(res, 200, { endpoints: [] });
    // No tournaments on the local stand-in: the Worker plays them (cloud/src/tournaments.ts).
    if (path === '/api/tournaments' && method === 'GET') return json(res, 200, { tournaments: [], series: [] });
    if (path === '/api/tournaments/model' && method === 'GET') return json(res, 200, { tournaments: [], labels: {} });
    if (path === '/api/tournaments/match' && method === 'GET') return json(res, 200, { entry: null, labels: {} });
    // No gateway here, as on a Worker with no gateway token: no cap to read.
    // No Cloudflare Access here: every admin call is let through, so the visitor is the admin.
    if (path === '/api/admin/me' && method === 'GET') return json(res, 200, { admin: true });
    if (path === '/api/admin/gateway-cap' && method === 'GET') return json(res, 200, { matchUsd: null, error: 'no AI Gateway on the local stand-in' });
    if (path === ADMIN_MATCHES_PATH) {
      if (method === 'POST') return createMatch(req, res, true);
      return fail(res, 405, 'method not allowed');
    }
    const halt = /^\/api\/admin\/matches\/([^/]+)\/stop$/.exec(path);
    if (halt) {
      const m = MATCH_ID.test(halt[1]) ? matches.get(halt[1]) : undefined;
      if (!m) return fail(res, 404, 'no such match');
      return method === 'POST' ? stop(m, req, res) : fail(res, 405, 'method not allowed');
    }
    if (path === '/api/matches') {
      if (method === 'POST') return createMatch(req, res, false);
      if (method === 'GET') return gallery(res, query.get('scripted') === 'no', query.get('commentary') === 'yes');
      return fail(res, 405, 'method not allowed');
    }
    const found = /^\/api\/matches\/([^/]+)(\/[a-z]+)?$/.exec(path);
    if (!found) return fail(res, 404, 'not found');
    const m = MATCH_ID.test(found[1]) ? matches.get(found[1]) : undefined, action = found[2];
    if (!m) return fail(res, 404, 'no such match');
    if (action === undefined && method === 'GET') return json(res, 200, infoOf(m));
    if (action === '/replay' && method === 'GET') return replay(m, res);
    if ((action === '/notes' || action === '/shots') && method === 'GET') return commentaryFile(m, action === '/notes' ? 'notes' : 'shots', res);
    if (action === '/stop') return fail(res, 410, 'only the admin stops a match, at /api/admin/matches/<id>/stop');
    if (action === '/ratings' && method === 'GET') return json(res, 200, matchRatingsPage(ratings().rated, m.info.id));
    // No player repositories here: no side has commits to list.
    if (action === '/agents' && method === 'GET') return json(res, 200, { agents: [] } satisfies AgentsPage);
    if (action === '/live' && method === 'GET') return fail(res, 426, 'expected a WebSocket');
    fail(res, action === undefined || ['/live', '/replay', '/notes', '/shots'].includes(action) ? 405 : 404, 'not found');
  }

  /** `GET /api/matches/:id/live?from=`: what the match has from `from` on, then live events; as MatchRoom's catchUp. */
  function live(req: http.IncomingMessage, socket: Duplex): void {
    const url = new URL(req.url ?? '/', 'http://local');
    const m = matches.get(/^\/api\/matches\/([a-z0-9]{16})\/live$/.exec(url.pathname)?.[1] ?? '');
    const refuse = (status: number, body: object) => {
      const text = JSON.stringify(body);
      socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(text)}\r\nconnection: close\r\n\r\n${text}`);
    };
    if (!m) return refuse(404, { error: 'no such match' });
    if (hidden(m)) return refuse(403, { error: HIDDEN });
    if (m.purged) return refuse(410, { error: 'the match is over', replayUrl: m.info.replayUrl });
    const ws = acceptWebSocket(req, socket);
    if (!ws) return refuse(426, { error: 'expected a WebSocket' });
    const from = Number(/^\d{1,15}$/.exec(url.searchParams.get('from') ?? '')?.[0] ?? 0);
    if (from <= m.trimmedSeq) {
      const first = m.events.find((e) => e.type === 'lines');
      ws.send(JSON.stringify({ type: 'gap', from: first ? first.seq : m.lastSeq + 1, line: first ? first.line0 : m.lines, replayUrl: replayPath(m.info.id) } satisfies GapMessage));
    }
    for (const e of m.events) if (e.seq >= from) ws.send(e.data);
    if (isOver(m)) return ws.close('match over');
    m.sockets.add(ws);
    ws.onClose(() => m.sockets.delete(ws));
    ws.onText((text) => { if (text === 'ping') ws.send('pong'); });
  }

  // ---- The pages ----

  function page(res: http.ServerResponse, url: URL): void {
    const moved = movedTo(url.pathname, url.searchParams);
    if (moved) { res.writeHead(301, { location: moved }); res.end(); return; }
    const to = pagePath(url.pathname, url.searchParams, '/index.html', '/home.html', '/match.html');
    // As the Worker's assets do: `/matches` is matches.html, `/admin/new` is admin-new.html.
    const file = [resolve(dist, `.${to}`), resolve(dist, `.${to}.html`)].find((f) => f.startsWith(dist + sep) && existsSync(f) && statSync(f).isFile());
    if (!file) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(readFileSync(file));
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://local');
    if (!url.pathname.startsWith('/api/')) return page(res, url);
    api(req, res, url.pathname, url.searchParams).catch((e) => {
      if (e instanceof BadRequest) return fail(res, e.status, e.message);
      log(`${req.method} ${url.pathname}: ${(e as Error).message}`); // never the request: it may carry keys
      if (!res.headersSent) fail(res, 500, 'something went wrong'); else res.end();
    });
  });
  server.on('upgrade', (req, socket) => live(req, socket));
  await new Promise<void>((ok, no) => { server.once('error', no); server.listen(o.port ?? 8787, '127.0.0.1', () => ok()); });
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`, port, outDir,
    close: async () => {
      gits.close();
      for (const m of matches.values()) { for (const ws of m.sockets) ws.close(); await m.target.halt(); }
      await new Promise<void>((ok) => { server.close(() => ok()); server.closeAllConnections(); });
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!existsSync(join(ROOT, 'viewer', 'dist', 'home.html'))) { console.error('Build the pages first: npm run build:viewer (npm run dev:hosted does both)'); process.exit(1); }
  void startHosted({ port: process.env.PORT ? Number(process.env.PORT) : 8787, log: console.log }).then((h) => {
    console.log(`Ore Wars, hosted, as a local stand-in for development: ${h.url}/`);
    console.log(`No login and no rate limit; it listens on 127.0.0.1 only. Replays are kept in ${h.outDir}.`);
    const stop = () => { void h.close().then(() => process.exit(0)); };
    process.on('SIGINT', stop); process.on('SIGTERM', stop);
  });
}
