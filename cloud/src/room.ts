// One Durable Object per match. It starts the runner, reads its event stream, keeps what late joiners need,
// relays to watching browsers, and when the match ends saves the replay to R2 and the result to D1. A match that
// asked for a commentary goes on after its end: the replay is saved at once, and when the commentator is done its
// notes and shots are saved beside it. Whatever becomes of the commentary, the match is done and its replay kept.
//
// What is kept, and where:
//  - `meta` (one small JSON row): who plays, where the match is, limits, the commentator's model and how its work
//    stands.
//  - `events`: every `lines` event from the runner, the latest `status`, and `error` events, by sequence number.
//    Bounded by ROOM_BUFFER_MAX_BYTES: past that the oldest `lines` go, and a joiner who needs them is sent a
//    `gap` message pointing at the replay so far. Deleted LIVE_TAIL_S after the match is over (the replay is in R2
//    by then); until then a watcher who lost its connection near the end can still be sent the tail.
//  - In memory only: the stream reader. No key ever reaches the room: models are paid for by the account's AI
//    Gateway. An alarm every WATCHDOG_S restarts the reader after an eviction and enforces the clock.
import { DurableObject } from 'cloudflare:workers';
import { limitsOf, type Env, type Limits } from './env';
import { makePoster, produce } from './studio';
import { queueOverview } from './renders';
import { teamMatch } from './team-match';
import { scoreMatch } from './interest';
import { startAfterword } from './afterword';
import { taglineOf } from '../../src/commentary/tagline';
import { notesPath, replayPath, shotsPath, videoUrlOf, voicePath, type GapMessage, type MatchCommentary, type MatchInfo, type MatchStatus } from '../../src/server/api';
import type { AdapterName as Adapter, CommentaryRequest, CommentaryStatus, FactionSpend, MatchRequest, RunnerEvent, StatusEvent } from '../../src/server/protocol';
import { counts } from '../../src/server/ratings';
import { bootBox, releaseBox, repoName } from './devbox';
import { thinkingOf } from './players';
import { HARNESS } from '../../src/config';
import { HttpRunnerClient, RunnerError, RunnerGone, type RunnerClient, type RunnerTarget } from './runner';

export interface RoomInit {
  id: string;
  created: number;
  request: MatchRequest & { seed: number };
  public: boolean;
  /** Whether the match may count towards the ratings (src/server/ratings.ts). */
  rateable: boolean;
  /** A commentary to start once the match is over, if its interest score reaches `minInterest`. */
  commentaryIf?: CommentaryRequest;
}
/** `busy`: a player's dev box is still held by another match (it has not been released yet); nothing was started, and
 *  the match can be asked for again once that box is free. */
export type StartResult = { ok: true } | { ok: false; status: number; error: string; busy?: boolean };

/** How a dev box answers a boot while it is still held by another match (DevBox.boot). */
export const BOX_BUSY = /^busy: /;

type RoomState = 'starting' | 'live' | 'finishing' | 'done' | 'failed';

interface Meta {
  id: string; created: number; deadline: number;
  map: string; seed: number; tickCap: number | null; public: boolean;
  /** `repo`: a dev-box faction's repository in this match: the branch it played on and the commit it started from. */
  factions: { name: string; adapter: Adapter; model: string | null; repo?: { name: string; branch: string; commit: string } }[];
  state: RoomState; phase: StatusEvent['phase'] | 'starting';
  tick: number; spend: FactionSpend[] | null; spendUsd: number | null;
  lastSeq: number;            // the last sequence number handled; -1 before the first
  lines: number;              // replay lines seen so far
  bytes: number;              // size of the buffered events
  trimmedSeq: number;         // the highest sequence number dropped from the buffer; -1 if none
  places: number[] | null;    // from the replay's end line
  error: string | null; finished: number | null; replayKey: string | null;
  stopRequested: number | null;
  rateable: boolean;          // may count towards the ratings
  stopped: string | null;     // why the runner ended the match early, from its result
  void?: string | null;       // why the match has no result (a side's harness failed), from its result
  outcome: 'done' | 'failed' | null; attempts: number;
  purgeAt: number | null; purged: boolean;   // when the buffered events go, and whether they have
  commentary?: Commentary | null;            // null (or missing): none was asked for
  commentaryIf?: CommentaryRequest | null;   // a commentary wanted only if the match scores high enough (RoomInit)
  scored?: boolean;                          // scoring was begun: a room reset in the middle of it does not try again
}
/** A commentary as the room keeps it. `running` until its files are saved, or it is known to have failed. */
interface Commentary {
  state: MatchCommentary['state']; model: string; error: string | null;
  notesKey: string | null; shotsKey: string | null;
  /** The notes' tagline, once they are saved. */
  tagline?: string | null;
  last: CommentaryStatus | null;             // the runner's latest word on it
}

const PART_CHARS = 400_000;   // a stored row stays well under the 2 MB row limit even when every character is 3 bytes
const REPLAY_TIMEOUT_MS = 60_000;
const START_TIMEOUT_MS = 150_000;
/** A dev box: the Container, the repository's clone, the starter setup for a new player, and OpenCode's server. */
const BOX_START_MS = 240_000;
/** How long after the match's hard stop a dev box stops itself, if the room has not stopped it by then. */
const BOX_SPARE_MS = 10 * 60_000;
const FINALIZE_ATTEMPTS = 3;
const FILE_MAX_CHARS = 4_000_000;   // far more than a notes or shots file within its format's bounds can hold

export const replayKeyOf = (id: string): string => `replays/${id}.replay.gz`;
/** The commentary's files sit beside the replay. */
export const fileKeyOf = (id: string, what: 'notes' | 'shots'): string => `replays/${id}.${what}.json`;

/** A commentary as the API gives it, from what is stored of it (the room's meta, or the D1 row). */
/** A match's commentary as the API tells it. Its cut is held back while its voices are being recorded (Nick,
 *  2026-12-16): a page opened in those minutes would play it silent, captions and all, and never pick them up. */
export function commentaryInfo(id: string, c: { state: MatchCommentary['state']; model: string; usd: number | null; error: string | null; notesKey: string | null; shotsKey: string | null; tagline?: string | null;
  production?: MatchCommentary['production']; productionError?: string | null; voicePrefix?: string | null;
  video?: MatchCommentary['video']; videoError?: string | null; videoKey?: string | null }): MatchCommentary {
  return { state: c.state, model: c.model, usd: c.usd, error: c.error, notesUrl: c.notesKey ? notesPath(id) : null, shotsUrl: c.shotsKey && c.production !== 'voicing' ? shotsPath(id) : null, tagline: c.tagline ?? null,
    ...(c.production !== undefined ? { production: c.production, productionError: c.productionError ?? null, voiceUrl: c.voicePrefix ? voicePath(id) : null } : {}),
    ...(c.video !== undefined ? { video: c.video, videoError: c.videoError ?? null, videoUrl: c.videoKey ? videoUrlOf(id, c.videoKey) : null } : {}) };
}

function timeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/** The longest turn a dev-box player may get before its match: a new player's setup turn, or a returning player's
 *  update turn when the game has changed since it last played (never both). */
export const beforeMatchMs = (): number => Math.max(HARNESS.devbox.setupMs, HARNESS.devbox.updateMs);

/**
 * Time a match with dev boxes gets beyond the wall-clock limit: a setup or update turn before it and the debriefs
 * after it run outside the ticks, and 30 wake-ups of up to 180 s each already fill 90 minutes. Given to every
 * dev-box match, since which player is new or behind is known only once its box has booted.
 */
export function devBoxAllowanceMs(request: Pick<MatchRequest, 'factions'>): number {
  return request.factions.some((f) => f.adapter === 'devbox') ? beforeMatchMs() + HARNESS.devbox.debriefMs : 0;
}
/** How long a match with dev boxes may be held for outages of its models' providers (HARNESS.devbox.outage), on top of
 *  its deadline. Not in a fixture's booking span (busy.ts), which would keep a model from any other fixture for hours:
 *  only a match that is really paused holds its boxes that long. */
export function outageAllowanceMs(request: Pick<MatchRequest, 'factions'>): number {
  return request.factions.some((f) => f.adapter === 'devbox') ? HARNESS.devbox.outage.ms : 0;
}

export class MatchRoom extends DurableObject<Env> {
  private meta: Meta | undefined;
  private readonly sql: SqlStorage;
  private readonly limits: Limits;
  private client: RunnerClient | undefined;
  private starting = false;
  private pumping = false;
  private finalizing: Promise<void> | undefined;
  private abort = new AbortController();
  private readonly catching = new Set<WebSocket>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.limits = limitsOf(env);
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
    this.sql.exec(`CREATE TABLE IF NOT EXISTS events (
      seq INTEGER NOT NULL, part INTEGER NOT NULL, type TEXT NOT NULL, line0 INTEGER NOT NULL, bytes INTEGER NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY (seq, part))`);
    const row = this.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = 'meta'").toArray()[0];
    if (row) this.meta = JSON.parse(row.v) as Meta;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  /** The runner for this match. Tests may override it to hand the room a fake. */
  protected runner(id: string): RunnerClient {
    this.client ??= new HttpRunnerClient(this.env.RUNNER.get(this.env.RUNNER.idFromName(id)) as unknown as RunnerTarget);
    return this.client;
  }

  private save(): void {
    this.sql.exec("INSERT OR REPLACE INTO meta (k, v) VALUES ('meta', ?)", JSON.stringify(this.meta));
  }

  // ---- Calls from the Worker ----

  /** Starts the runner and hands it the request. */
  async start(init: RoomInit): Promise<StartResult> {
    if (this.meta) return { ok: false, status: 409, error: 'this match already exists' };
    const { request } = init;
    // A player has one box and one repository: it cannot be on both sides of a match.
    const players = request.factions.filter((f) => f.adapter === 'devbox').map((f) => repoName(f.model ?? ''));
    if (new Set(players).size < players.length) return { ok: false, status: 400, error: 'a dev-box player can play only one faction in a match' };
    this.meta = {
      id: init.id, created: init.created, deadline: init.created + this.limits.wallClockMs + devBoxAllowanceMs(request) + outageAllowanceMs(request),
      map: request.map, seed: request.seed, tickCap: request.rules?.tickCap ?? null, public: init.public,
      factions: request.factions.map((f) => ({ name: f.name, adapter: f.adapter, model: f.model ?? null })),
      state: 'starting', phase: 'starting', tick: 0, spend: null, spendUsd: null,
      lastSeq: -1, lines: 0, bytes: 0, trimmedSeq: -1, places: null,
      error: null, finished: null, replayKey: null, stopRequested: null, rateable: init.rateable, stopped: null, outcome: null, attempts: 0, purgeAt: null, purged: false,
      commentary: request.commentary ? { state: 'running', model: request.commentary.model, error: null, notesKey: null, shotsKey: null, last: null } : null,
      commentaryIf: init.commentaryIf ?? null,
    };
    this.save();
    this.starting = true;
    await this.schedule();
    try {
      // Dev-box factions: each gets its box (its repository checked out, OpenCode running) and starts from the
      // setup on its repository's main branch. The box and the runner are told the same door token.
      if (request.factions.some((f) => f.adapter === 'devbox')) {
        // Every box is waited for, so that none is left booting when another refused: all are released if any did.
        const boots = await Promise.allSettled(request.factions.map(async (f, i) => {
          if (f.adapter !== 'devbox') return;
          const token = [...crypto.getRandomValues(new Uint8Array(18))].map((b) => b.toString(16).padStart(2, '0')).join('');
          // The box stops itself after the room's own hard stop, with time to save its disk, whatever the room does.
          const deadline = this.meta!.deadline + this.limits.stopGraceMs + BOX_SPARE_MS;
          const { url, meter, repo, head, restart, branch, commit, setup, first, seen, stranded } = await timeout(bootBox(this.env, { matchId: init.id, model: f.model!, token, deadline, ...await thinkingOf(this.env, f.model!).catch(() => ({})) }), BOX_START_MS, `starting the dev box of "${f.name}"`);
          // A new player gets a setup turn; a returning one behind on release notes, an update turn (the runner decides).
          f.box = { url, token, setup, branch, meter, repo, commit, head, restart, ...(first ? { firstMatch: true } : seen !== undefined ? { seenVersion: seen } : {}), ...(stranded ? { strandedBranch: stranded } : {}) };
          this.meta!.factions[i].repo = { name: repoName(f.model!), branch, commit };
        }));
        const refused = boots.find((b): b is PromiseRejectedResult => b.status === 'rejected');
        if (refused) throw refused.reason;
      }
      await timeout(this.runner(init.id).start(request), START_TIMEOUT_MS, 'starting the runner');
    } catch (e) {
      this.starting = false;
      if (e instanceof RunnerError && e.status >= 400 && e.status < 500) {
        // The runner refused the request (unknown map, a base URL it will not call...). Nothing happened: forget the room.
        await this.runner(init.id).shutdown().catch(() => {});
        await Promise.all(request.factions.map((f) => (f.adapter === 'devbox' ? releaseBox(this.env, f.model ?? '', init.id, false).catch(() => {}) : undefined)));
        this.meta = undefined;
        await this.ctx.storage.deleteAlarm();
        await this.ctx.storage.deleteAll();
        return { ok: false, status: 400, error: e.message };
      }
      if (BOX_BUSY.test(messageOf(e))) {
        // A player's box is still finishing another match (its debrief, saving its disk): nothing began here. Forget the
        // room, free any box that did boot for it, and say so, so that a fixture waits for the box rather than failing.
        await Promise.all(request.factions.map((f) => (f.adapter === 'devbox' ? releaseBox(this.env, f.model ?? '', init.id, false).catch(() => {}) : undefined)));
        this.meta = undefined;
        await this.ctx.storage.deleteAlarm();
        await this.ctx.storage.deleteAll();
        return { ok: false, status: 409, error: `a dev box is still busy: ${messageOf(e).replace(BOX_BUSY, '')}`, busy: true };
      }
      const error = `the runner did not start: ${messageOf(e)}`;
      await this.finalize('failed', error);
      return { ok: false, status: 502, error };
    }
    this.starting = false;
    this.meta.state = 'live';
    this.meta.phase = 'prep';
    this.save();
    this.ensurePump();
    return { ok: true };
  }

  /** Whether the match counts towards the ratings; while it runs, whether it still can. */
  private rated(): boolean {
    const m = this.meta!;
    if (m.state === 'starting' || m.state === 'live') return !!m.rateable && m.stopRequested === null;
    const done = m.state === 'done' || (m.state === 'finishing' && m.outcome === 'done');
    return counts({ rateable: !!m.rateable, done, stopped: m.stopped, void: m.void ?? null, places: m.factions.map((_, i) => m.places?.[i] ?? null) });
  }

  info(): MatchInfo | null {
    const m = this.meta;
    if (!m) return null;
    const c = m.commentary;
    // A match between teams shows nothing of the game until its replay is saved: either team could see the other.
    const hidden = teamMatch(m.factions) && !m.replayKey && m.state !== 'done' && m.state !== 'failed';
    const status: MatchStatus = m.state === 'starting' ? 'starting' : m.state === 'done' || m.state === 'failed' ? m.state
      : m.phase === 'running' || m.phase === 'commentary' ? m.phase : m.phase === 'done' ? (c ? 'commentary' : 'running') : 'prep'; // `done` here: its files are being saved
    return {
      id: m.id, status, created: m.created, finished: m.finished, map: m.map, seed: m.seed, ticks: m.tick, tickCap: m.tickCap,
      factions: m.factions.map((f, i) => ({ ...f, place: m.places?.[i] ?? null })),
      spend: m.spend, public: m.public, rated: this.rated(),
      replayUrl: m.replayKey || ((m.state === 'live' || m.state === 'finishing') && !hidden) ? replayPath(m.id) : null,
      error: m.error, void: m.void ?? null, ...(hidden ? { hidden: true } : {}),
      commentary: c ? commentaryInfo(m.id, { ...c, usd: c.last?.usd ?? null }) : null,
    };
  }

  /** Asks the match to end at the next wake-up, or its commentary after the model call in hand. The replay stays
   *  valid and is saved as usual, and so is what the commentator had written. The stop is recorded even when the
   *  runner does not take it (a stuck match): the alarm then ends the match hard once the stop grace has passed. */
  async stop(): Promise<StartResult> {
    const m = this.meta;
    if (!m) return { ok: false, status: 404, error: 'no such match' };
    if (m.state !== 'live') return { ok: false, status: 409, error: 'the match is not running' };
    if (m.stopRequested === null) {
      m.stopRequested = Date.now();
      this.save();
    }
    await this.runner(m.id).stop().catch((e: unknown) => console.error(`room ${m.id}: the runner did not take the stop, so it ends at the hard stop: ${messageOf(e)}`));
    await this.schedule();
    return { ok: true };
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const m = this.meta;
    if (!m) return Response.json({ error: 'no such match' }, { status: 404 });
    if (url.pathname === '/live') {
      if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return Response.json({ error: 'expected a WebSocket' }, { status: 426 });
      const fromParam = url.searchParams.get('from');
      const from = fromParam !== null && /^\d{1,15}$/.test(fromParam) ? Number(fromParam) : 0;
      if (m.purged) return Response.json({ error: 'the match is over', replayUrl: m.replayKey ? replayPath(m.id) : null }, { status: 410 });
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1]);
      this.ctx.waitUntil(this.catchUp(pair[1], from));
      this.ensurePump();
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    if (url.pathname === '/replay') {
      if (m.state !== 'live' && m.state !== 'finishing') return Response.json({ error: 'the match is not live' }, { status: 409 });
      try {
        const response = await timeout(this.runner(m.id).replay(), REPLAY_TIMEOUT_MS, 'the replay');
        if (!response.ok) return Response.json({ error: 'the runner has no replay yet' }, { status: 503 });
        return new Response(response.body, { headers: { 'content-type': 'application/gzip', 'cache-control': 'no-store' } });
      } catch {
        return Response.json({ error: 'the runner is not reachable' }, { status: 503 });
      }
    }
    return Response.json({ error: 'not found' }, { status: 404 });
  }

  // ---- Watchers ----

  /** Sends a new watcher what the room has from `from` on, in pages so a long history is not built up in memory
   *  at once. Until it has caught up the socket is skipped by the live relay; it reads those events from storage. */
  private async catchUp(ws: WebSocket, from: number): Promise<void> {
    this.catching.add(ws);
    let next = from;
    let gapFor = -1; // the trim a gap message was last sent for
    try {
      for (;;) {
        const m = this.meta!;
        if (next <= m.trimmedSeq && m.trimmedSeq > gapFor) {
          // Lines this watcher asked for are no longer here. Say where the kept ones begin: the watcher takes the
          // first `line` lines from the replay so far and carries on from the stream.
          const first = this.sql.exec<{ seq: number; line0: number }>("SELECT seq, line0 FROM events WHERE type = 'lines' ORDER BY seq LIMIT 1").toArray()[0];
          const gap: GapMessage = { type: 'gap', from: first ? first.seq : m.lastSeq + 1, line: first ? first.line0 : m.lines, replayUrl: replayPath(m.id) };
          ws.send(JSON.stringify(gap));
          gapFor = m.trimmedSeq;
        }
        const seqs = this.sql.exec<{ seq: number }>('SELECT DISTINCT seq FROM events WHERE seq >= ? ORDER BY seq LIMIT 16', next).toArray();
        for (const { seq } of seqs) {
          ws.send(this.read(seq));
          next = seq + 1;
        }
        if (seqs.length < 16) break; // caught up; no await between here and joining the live relay
        await sleep(1);
      }
    } catch {
      // The socket went away while catching up.
    } finally {
      this.catching.delete(ws);
    }
    if (this.meta?.state === 'done' || this.meta?.state === 'failed') this.close(ws);
  }

  private read(seq: number): string {
    return this.sql.exec<{ data: string }>('SELECT data FROM events WHERE seq = ? ORDER BY part', seq).toArray().map((r) => r.data).join('');
  }

  private close(ws: WebSocket): void {
    try { ws.close(1000, 'match over'); } catch { /* already closed */ }
  }

  private broadcast(data: string): void {
    for (const ws of this.ctx.getWebSockets()) {
      if (this.catching.has(ws)) continue;
      try { ws.send(data); } catch { /* closing */ }
    }
  }

  webSocketMessage(): void { /* watchers only listen; "ping" is answered without waking the room */ }
  webSocketClose(ws: WebSocket): void { this.close(ws); }
  webSocketError(ws: WebSocket): void { this.close(ws); }

  // ---- The runner's stream ----

  /** Stores and relays one event. Returns false for one already seen. */
  private handle(event: RunnerEvent): boolean {
    const m = this.meta!;
    if (event.seq <= m.lastSeq) return false;
    const data = JSON.stringify(event);
    const line0 = m.lines;
    if (event.type === 'lines') {
      m.lines += event.lines.length;
      for (const line of event.lines as { k?: unknown; tick?: unknown; places?: unknown; ranking?: unknown; factions?: unknown }[]) {
        if (line?.k === 'end') {
          if (typeof line.tick === 'number') m.tick = line.tick;
          m.places = placesOf(line);
        } else if (line?.k === 'header' && Array.isArray(line.factions)) {
          // The bases are on their sites: the voxel overview the site shows until the match can be watched. Not for
          // a match between teams: the map starts unexplored, and a picture of all of it would show each team the rest.
          if (!teamMatch(m.factions)) this.ctx.waitUntil(queueOverview(this.env, m.id));
          line.factions.forEach((f: { model?: unknown; repo?: { commit?: unknown } }, i: number) => {
            if (m.factions[i] && typeof f?.model === 'string' && f.model) m.factions[i].model = f.model.slice(0, 120);
            // After a new player's setup turn the match starts from a later commit than the box was booted at.
            const repo = m.factions[i]?.repo, commit = f?.repo?.commit;
            if (repo && typeof commit === 'string' && /^[0-9a-f]{40}$/.test(commit)) repo.commit = commit;
          });
        }
      }
    } else if (event.type === 'status') {
      m.phase = event.phase;
      if (typeof event.tick === 'number') m.tick = Math.max(m.tick, event.tick);
      if (typeof event.tickCap === 'number') m.tickCap = event.tickCap;
      if (Array.isArray(event.spend)) m.spend = event.spend as FactionSpend[];
      if (typeof event.spendUsd === 'number') m.spendUsd = event.spendUsd;
      if (event.result) {
        if (typeof event.result.ticks === 'number') m.tick = Math.max(m.tick, event.result.ticks);
        m.places = placesOf(event.result) ?? m.places;
        if (typeof event.result.stopped === 'string') m.stopped = event.result.stopped;
        // A void match has no places: nobody won or drew a match one side did not play.
        if (typeof event.result.void === 'string' && event.result.void) { m.void = event.result.void.slice(0, 300); m.places = null; }
      }
      const c = m.commentary;
      if (c && event.commentary && typeof event.commentary === 'object') {
        c.last = JSON.parse(JSON.stringify(event.commentary)) as CommentaryStatus;
        if (typeof c.last.message === 'string') c.error = c.last.message.slice(0, 300);
        if (c.last.state === 'failed') c.state = 'failed';
      }
      this.dropStatus();
    } else if (event.type === 'activity') {
      // Only a faction's newest activity is worth keeping, and a stand-in for an older one (see ActivityEvent) not at all.
      if ('stale' in event) { m.lastSeq = event.seq; return true; }
      this.drop(`activity:${event.faction}`);
    } else if (typeof event.message === 'string') {
      m.error = event.message.slice(0, 300);
    }
    // No agent is at work once the match is over.
    if (event.type === 'status' && event.phase !== 'prep' && event.phase !== 'running') this.drop('activity:%', true);
    this.store(event.seq, event.type === 'activity' ? `activity:${event.faction}` : event.type, line0, data);
    m.lastSeq = event.seq;
    this.trim();
    this.save();
    this.broadcast(data);
    return true;
  }

  private store(seq: number, type: string, line0: number, data: string): void {
    for (let part = 0, at = 0; at < data.length || part === 0; part++, at += PART_CHARS) {
      const piece = data.slice(at, at + PART_CHARS);
      this.sql.exec('INSERT OR REPLACE INTO events (seq, part, type, line0, bytes, data) VALUES (?, ?, ?, ?, ?, ?)', seq, part, type, line0, piece.length, piece);
    }
    this.meta!.bytes += data.length;
  }

  /** Only the latest status is worth keeping for a late joiner. */
  private dropStatus(): void { this.drop('status'); }

  /** Forgets the stored events of a type (`like`: a LIKE pattern of types). */
  private drop(type: string, like = false): void {
    const where = like ? 'type LIKE ?' : 'type = ?';
    const old = this.sql.exec<{ n: number | null }>(`SELECT SUM(bytes) AS n FROM events WHERE ${where}`, type).toArray()[0]?.n ?? 0;
    this.sql.exec(`DELETE FROM events WHERE ${where}`, type);
    this.meta!.bytes -= old;
  }

  private trim(): void {
    const m = this.meta!;
    if (m.bytes <= this.limits.bufferMaxBytes) return;
    const target = this.limits.bufferMaxBytes * 0.9;
    while (m.bytes > target) {
      const oldest = this.sql.exec<{ seq: number; n: number }>("SELECT seq, SUM(bytes) AS n FROM events WHERE type = 'lines' GROUP BY seq ORDER BY seq LIMIT 32").toArray();
      if (oldest.length === 0) return;
      for (const row of oldest) {
        if (m.bytes <= target) break;
        this.sql.exec('DELETE FROM events WHERE seq = ?', row.seq);
        m.bytes -= row.n;
        m.trimmedSeq = Math.max(m.trimmedSeq, row.seq);
      }
    }
  }

  private ensurePump(): void {
    if (this.pumping || this.meta?.state !== 'live') return;
    this.pumping = true;
    this.ctx.waitUntil(this.pump().catch((e) => console.error(`room ${this.meta?.id}: reader stopped: ${messageOf(e)}`)).finally(() => { this.pumping = false; }));
  }

  /** Reads the runner's events until the match is over, reconnecting from the last sequence number seen. */
  private async pump(): Promise<void> {
    const m = this.meta!;
    let failures = 0;
    while (m.state === 'live') {
      let progressed = false;
      let reason = 'the event stream ended';
      let gone = false;
      try {
        for await (const event of this.runner(m.id).events(m.lastSeq + 1, this.abort.signal)) {
          if (m.state !== 'live') return;
          if (this.handle(event)) progressed = true;
          // The match is over and its commentary begins: the replay is final, so it is saved now, whatever follows.
          if (event.type === 'status' && event.phase === 'commentary') await this.keepResult();
          if (event.type === 'status' && (event.phase === 'done' || event.phase === 'failed')) {
            await this.finalize(event.phase, event.phase === 'failed' ? (event.message ?? m.error ?? 'the match failed') : null);
            return;
          }
        }
      } catch (e) {
        gone = e instanceof RunnerGone;
        reason = messageOf(e);
      }
      if (m.state !== 'live') return;
      failures = progressed ? 1 : failures + 1;
      if (gone || failures > this.limits.runnerRetries) {
        await this.finalize('failed', `lost the runner: ${reason}`);
        return;
      }
      await sleep(this.limits.runnerRetryMs * Math.min(failures, 5));
    }
  }

  // ---- The end of a match ----

  /** Fetches the replay from the runner and writes it to R2. Throws if it cannot. */
  private async saveReplay(complete: boolean): Promise<void> {
    const m = this.meta!;
    const response = await timeout(this.runner(m.id).replay(), REPLAY_TIMEOUT_MS, 'the replay');
    if (!response.ok) throw new Error(`the runner answered ${response.status} for the replay`);
    const bytes = await timeout(response.arrayBuffer(), REPLAY_TIMEOUT_MS, 'the replay');
    if (bytes.byteLength === 0) throw new Error('the replay is empty');
    await this.env.REPLAYS.put(replayKeyOf(m.id), bytes, {
      httpMetadata: { contentType: 'application/gzip' },
      customMetadata: { match: m.id, complete: String(complete) },
    });
    m.replayKey = replayKeyOf(m.id);
    this.save();
  }

  /** The match itself is over while its commentary goes on: the replay and the result are put on record now, so
   *  that nothing the commentary does, and no loss of the runner during it, can take them away. The row stays
   *  `running` (the match still holds its slot and its Container). A failure here is made good at the end. */
  private async keepResult(): Promise<void> {
    const m = this.meta!;
    if (m.replayKey) return;
    try {
      await this.saveReplay(true);
      await this.env.DB.prepare('UPDATE matches SET ticks = ?, tick_cap = ?, factions = ?, spend = ?, replay_key = ? WHERE id = ?')
        .bind(m.tick, m.tickCap, JSON.stringify(m.factions.map((f, i) => ({ ...f, place: m.places?.[i] ?? null }))), m.spend === null ? null : JSON.stringify(m.spend), m.replayKey, m.id)
        .run();
    } catch (e) {
      console.error(`room ${m.id}: the replay was not saved before the commentary: ${messageOf(e)}`);
    }
  }

  /** Fetches the commentary's files from the runner and writes them to R2 beside the replay. Throws if one that
   *  the runner says it has cannot be had; those already saved stay saved. */
  private async saveCommentary(c: Commentary): Promise<void> {
    const m = this.meta!;
    for (const what of ['notes', 'shots'] as const) {
      const key = what === 'notes' ? 'notesKey' : 'shotsKey';
      if (c[key] || !(what === 'notes' ? c.last?.hasNotes : c.last?.hasShots)) continue;
      const response = await timeout(this.runner(m.id).file(what), REPLAY_TIMEOUT_MS, `the ${what}`);
      if (!response.ok) throw new Error(`the runner answered ${response.status} for the ${what}`);
      const text = await timeout(response.text(), REPLAY_TIMEOUT_MS, `the ${what}`);
      if (text.length > FILE_MAX_CHARS) throw new Error(`the ${what} file is too large`);
      JSON.parse(text); // it is served as JSON, so it must be JSON
      if (what === 'notes') c.tagline = taglineOf(text);
      await this.env.REPLAYS.put(fileKeyOf(m.id, what), text, { httpMetadata: { contentType: 'application/json' }, customMetadata: { match: m.id } });
      c[key] = fileKeyOf(m.id, what);
      this.save();
    }
  }

  private finalize(outcome: 'done' | 'failed', error: string | null): Promise<void> {
    this.finalizing ??= this.finish(outcome, error).finally(() => { this.finalizing = undefined; });
    return this.finalizing;
  }

  private async finish(wanted: 'done' | 'failed', why: string | null): Promise<void> {
    const m = this.meta;
    if (!m || m.state === 'done' || m.state === 'failed') return;
    const c = m.commentary ?? null;
    if (m.state !== 'finishing') {
      m.state = 'finishing';
      m.finished = Date.now();
      if (wanted === 'failed' && m.phase === 'commentary' && c) {
        // The match was over; only its commentary is lost (the runner died, or did not stop in time).
        m.outcome = 'done';
        c.state = 'failed';
        c.error = `the commentary was lost: ${(why ?? 'the runner failed').slice(0, 250)}`;
      } else {
        m.outcome = wanted;
        if (why) m.error = why.slice(0, 300);
      }
    }
    m.attempts++;
    this.save();
    this.abort.abort();
    this.abort = new AbortController();
    const runner = this.runner(m.id);
    let outcome = m.outcome ?? wanted;

    // The replay: complete when the match is done; whatever the runner still has when it failed.
    if (!m.replayKey) {
      try {
        await this.saveReplay(outcome === 'done');
      } catch (e) {
        if (outcome === 'done' && m.attempts < FINALIZE_ATTEMPTS && !(e instanceof RunnerGone)) {
          await this.ctx.storage.setAlarm(Date.now() + 5000); // try again from the alarm
          return;
        }
        if (outcome === 'done') {
          outcome = m.outcome = 'failed';
          m.error = `the replay could not be saved: ${messageOf(e)}`;
        }
      }
    }

    // The commentary's files, when the runner says it has them. Without them the match is done all the same.
    if (c && c.state === 'running') {
      if (outcome === 'done' && c.last?.state === 'done') {
        try {
          await this.saveCommentary(c);
          c.state = 'done';
        } catch (e) {
          if (m.attempts < FINALIZE_ATTEMPTS && !(e instanceof RunnerGone)) {
            await this.ctx.storage.setAlarm(Date.now() + 5000); // try again from the alarm
            return;
          }
          c.state = c.notesKey || c.shotsKey ? 'done' : 'failed';
          c.error = `the commentary could not be saved: ${messageOf(e)}`;
        }
      } else {
        c.state = 'failed';
        c.error ??= outcome === 'failed' ? 'the match failed, so no commentary was written' : 'the runner said nothing of the commentary';
      }
      this.save();
    }

    // The runner and the boxes are done with before the row stops saying 'running': that row is what keeps another
    // match off these players' boxes (busy.ts), and a box released later refused the next match as busy (2026-12-24,
    // the four GLM fixtures queued behind match lro8). Done again on a finish tried again, which does nothing.
    await runner.shutdown().catch((e) => console.error(`room ${m.id}: the runner did not shut down: ${messageOf(e)}`));
    await Promise.all(m.factions.map((f, i) => (f.adapter === 'devbox' ? releaseBox(this.env, f.model ?? '', m.id, m.lines > 0, !!m.void).catch((e) => console.error(`room ${m.id}: dev box ${i} did not stop: ${messageOf(e)}`)) : undefined)));

    try {
      // The commentary's keys only where the row has none: a finish tried again (the room was reset after this) must
      // not put back the shots file the studio has since replaced with its voiced one.
      await this.env.DB.prepare(`UPDATE matches SET status = ?, finished = ?, ticks = ?, tick_cap = ?, factions = ?, spend = ?, replay_key = ?, error = ?, rated = ?, void_reason = ?,
          commentary = ?, commentary_spend = ?, commentary_error = ?, notes_key = COALESCE(notes_key, ?), shots_key = COALESCE(shots_key, ?), tagline = ? WHERE id = ?`)
        .bind(outcome, m.finished, m.tick, m.tickCap, JSON.stringify(m.factions.map((f, i) => ({ ...f, place: m.places?.[i] ?? null }))),
          m.spend === null ? null : JSON.stringify(m.spend), m.replayKey, outcome === 'failed' ? m.error : null, this.rated() ? 1 : 0, m.void ?? null,
          c ? c.state : 'none', c ? JSON.stringify({ model: c.model, usd: c.last?.usd ?? null, toolCalls: c.last?.toolCalls ?? 0, outputTokens: c.last?.outputTokens ?? 0 }) : null,
          c?.error ?? null, c?.notesKey ?? null, c?.shotsKey ?? null, c?.tagline ?? null, m.id)
        .run();
      // A finished match gets its poster; the cut's spoken lines, if it has any, go to be voiced. A match between
      // teams gets neither poster nor score: each is the server's money (a render, a model call), and it is unlisted.
      const teams = teamMatch(m.factions);
      if (outcome === 'done' && m.replayKey && !teams) await makePoster(this.env, m.id);
      if (c?.shotsKey) await produce(this.env, m.id, c.shotsKey);
      if (outcome === 'done' && m.replayKey && !m.void && !teams) await this.score();
    } catch (e) {
      if (m.attempts < FINALIZE_ATTEMPTS + 3) {
        await this.ctx.storage.setAlarm(Date.now() + 5000);
        return;
      }
      console.error(`room ${m.id}: the result was not written: ${messageOf(e)}`);
    }

    // Tell the watchers, unless the runner's own last word already did.
    if (m.phase !== outcome && (outcome === 'failed' || c)) {
      const last: StatusEvent = {
        seq: m.lastSeq + 1, type: 'status', phase: outcome, tick: m.tick, tickCap: m.tickCap ?? 0,
        spend: m.spend ?? [], spendUsd: m.spendUsd ?? 0,
        // A match that is done here without the runner's word lost its commentary on the way.
        ...(outcome === 'failed' ? { message: m.error ?? 'the match failed' }
          : { commentary: { model: c!.model, round: 0, toolCalls: 0, outputTokens: 0, notes: 0, shots: 0, usd: null, ...c!.last, state: 'failed' as const, message: c!.error ?? 'the commentary failed' } }),
      };
      m.phase = outcome;
      this.dropStatus();
      const data = JSON.stringify(last);
      this.store(last.seq, 'status', m.lines, data);
      m.lastSeq = last.seq;
      this.broadcast(data);
    }
    if (outcome === 'done') m.error = null;
    m.state = outcome;
    m.purgeAt = Date.now() + this.limits.liveTailMs;
    this.save();
    for (const ws of this.ctx.getWebSockets()) if (!this.catching.has(ws)) this.close(ws);
    await this.ctx.storage.setAlarm(m.purgeAt); // the buffered events go then
  }

  /** Scores the finished match (interest.ts) and, if it asked for a commentary above a threshold and reached it,
   *  starts that commentary. Never throws: the match is done whatever comes of this. */
  private async score(): Promise<void> {
    const m = this.meta!;
    // Once: if scoring resets the room (it ran out of memory on a long replay, 2026-12-15), the finish is tried again
    // from the alarm, and must get past this to the end rather than reset the room each time.
    if (m.scored) return;
    m.scored = true;
    this.save();
    try {
      const interest = await scoreMatch(this.env, m.id);
      const want = m.commentaryIf;
      if (!interest || !want || interest.score < (want.minInterest ?? 0)) return;
      m.commentaryIf = null;
      this.save();
      const started = await startAfterword(this.env, m.id, { ...want });
      if (!started.ok) console.error(`room ${m.id}: the commentary (interest ${interest.score}) did not start: ${started.error}`);
    } catch (e) {
      console.error(`room ${m.id}: the match was not scored: ${messageOf(e)}`);
    }
  }

  // ---- The clock ----

  private async schedule(): Promise<void> {
    const m = this.meta;
    if (!m || m.state === 'done' || m.state === 'failed') return;
    const now = Date.now();
    let at = now + this.limits.watchdogMs;
    if (m.deadline > now) at = Math.min(at, m.deadline);
    if (m.stopRequested !== null && m.stopRequested + this.limits.stopGraceMs > now) at = Math.min(at, m.stopRequested + this.limits.stopGraceMs);
    await this.ctx.storage.setAlarm(at);
  }

  async alarm(): Promise<void> {
    const m = this.meta;
    if (!m) return;
    const now = Date.now();
    if (m.state === 'done' || m.state === 'failed') {
      if (m.purged) return;
      if (m.purgeAt !== null && now < m.purgeAt) {
        await this.ctx.storage.setAlarm(m.purgeAt);
        return;
      }
      this.sql.exec('DELETE FROM events');
      m.bytes = 0;
      m.purged = true;
      this.save();
      for (const ws of this.ctx.getWebSockets()) this.close(ws);
      return;
    }
    if (m.state === 'finishing') {
      await this.finalize(m.outcome ?? 'failed', m.error);
      return;
    }
    if (m.state === 'starting') {
      // The keys lived in the memory of the call that created the match. If that call is gone, so is the match.
      if (!this.starting) await this.finalize('failed', 'the room restarted before the match began');
      else await this.schedule();
      return;
    }
    if (m.stopRequested !== null && now >= m.stopRequested + this.limits.stopGraceMs) {
      await this.finalize('failed', now >= m.deadline ? 'the match passed its time limit' : 'the match did not stop when asked');
      return;
    }
    if (now >= m.deadline && m.stopRequested === null) {
      // Time is up: ask for a clean end first, so the replay is whole. The grace period above is the hard stop.
      m.stopRequested = now;
      this.save();
      await this.runner(m.id).stop().catch(() => {});
    }
    this.ensurePump(); // after an eviction nothing is reading; pick the stream up where it left off
    await this.schedule();
  }
}

function placesOf(end: { places?: unknown; ranking?: unknown }): number[] | null {
  if (Array.isArray(end.places) && end.places.every((p) => typeof p === 'number')) return end.places as number[];
  if (Array.isArray(end.ranking) && end.ranking.every((p) => typeof p === 'number')) {
    const out: number[] = [];
    (end.ranking as number[]).forEach((faction, place) => { out[faction] = place; });
    return out;
  }
  return null;
}
