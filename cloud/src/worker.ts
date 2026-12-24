// The Worker: the API under /api (matches, their replays, and the notes and shots of those with a commentary), the watch page under /m/:id, and everything else from the static assets.
import { ADMIN_GATEWAY_CAP_PATH, ADMIN_MATCHES_PATH, ADMIN_ME_PATH, adminStopPath, overviewPath, posterPath, replayPath, videoStampOf, watchPath, type ApiError, type CreateMatchResponse, type QueuedMatchResponse, type GatewayCap, type GalleryPage, type MatchCommentary, type MatchFaction, type MatchInfo, type StopReply } from '../../src/server/api';
import type { FactionSpend, MatchRequest } from '../../src/server/protocol';
import { HARNESS } from '../../src/config';
import { RATE_SINGLE_MATCHES, matchRatingsPage, modelRatingPage, modelSpend, type ModelSpend, rateAll, rateable, ratingsPage, seriesMatches, seriesRatingsPage, standingsOf, tentativeCounts, type MatchRatingsPage, type ModelRatingPage, type RatedMatch, type Standings } from '../../src/server/ratings';
import { ADMIN_SERIES_PATH, SERIES_ID, SERIES_LIMITS, parseSeries, seriesFilePath, seriesPath, summaryOf, type CreateSeriesResponse, type SeriesFile, type SeriesInfo, type SeriesListPage, type SeriesSummary } from '../../src/server/series';
import { ADMIN_SUGGESTIONS_PATH, suggestMatches, type SuggestionsPage } from '../../src/server/suggest';
import { labelsFor, playerFor, playersApi } from './players';
import { accessGate, spendsCredits } from './admin';
import { CodeError, agentsOf, codeAt, diffAt, fleetOf, replayHeader, type RepoSides } from './agents';
import { EndpointError, Endpoints, parseCreate, parseUpdate, SLUG, type EndpointList } from './endpoints';
import { limitsOf, type Env, type Limits } from './env';
import { MAX_SCHEDULED, enqueue, fixturesApi, runDueFixtures, type EarlyStart } from './fixtures';
import { runTournaments, tournamentContextOf, tournamentsApi } from './tournaments';
import { beforeMatchMs, commentaryInfo } from './room';
import { turnBeforeMatch } from './devbox';
import { startAfterword } from './afterword';
import { clashMessage, findClash, queuedAhead } from './busy';
import { buildForm } from './form';
import { buildArena } from './scouting';
import { oembed, withMeta } from './meta';
import { CLIP, RENDER_LIFE_S, voicePrefixOf, cardKeyOf, makePoster, overviewKeyOf, overviewStamp, posterStamp } from './studio';
import { consumeRenders, type RenderJob } from './renders';
import { sideNames } from '../../src/model-name';
import { validateShots } from '../../src/commentary/shots';
import { srt } from '../../src/commentary/subtitles';
import { MATCH_ID as ID, canonicalUrl, movedTo, pagePath } from './routes';
import { BadRequest, readLimitedJson, validateCommentary, validateCreate } from './validate';
import { AUTH_DEVICE_PATH, AUTH_GITHUB_PATH, AUTH_LOGOUT_PATH, AUTH_TOKEN_PATH, CHALLENGES_PATH, LADDER_PATH, LOBBY_LEAVE_PATH, LOBBY_PATH, LOBBY_WAIT_PATH, TEAM_PATH } from '../../src/server/api';
import { challengesApi, depsOf, type ChallengeHost } from './challenges';
import { lobbyApi } from './lobby';
import { d1Ladder, d1Lobby } from './lobby-store';
import { ladderApi, ladderOf } from './ladder';
import { PUBLIC_GIT_PREFIX, publicGitFetch } from './git';
import { d1Challenges } from './challenge-store';
import { accountsApi, githubOf } from './accounts';
import { moderateFinished, reportMatch, reportsPage, setListing } from './listing';
import { llamaGuard } from './moderation';
import { d1Accounts } from './account-store';

interface Row {
  id: string; created: number; finished: number | null; status: 'running' | 'done' | 'failed';
  map: string; seed: number; ticks: number; tick_cap: number | null; factions: string; spend: string | null;
  public: number; rated: number; replay_key: string | null; stop_token_hash: string; error: string | null; void_reason?: string | null;
  commentary: 'none' | MatchCommentary['state']; commentary_spend: string | null; commentary_error: string | null;
  notes_key: string | null; shots_key: string | null; tagline?: string | null;
  interest?: number | null; auto_tagline?: string | null; auto_story?: string | null; interest_json?: string | null;
  production: NonNullable<MatchCommentary['production']>; production_error: string | null; voice_prefix: string | null;
  video: NonNullable<MatchCommentary['video']>; video_error: string | null; video_key: string | null;
  poster_key?: string | null; overview_key?: string | null;
}

const GALLERY_PAGE = 24;
/** A match whose cut is out: not while its voices are being recorded (commentaryInfo, room.ts). */
const VOICED = "(production IS NULL OR production != 'voicing')";

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } });
const fail = (status: number, error: string, headers: Record<string, string> = {}): Response => json({ error } satisfies ApiError, status, headers);

function hex(bytes: ArrayBuffer | Uint8Array): string {
  return [...(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
export async function sha256(text: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}
/** Compares two strings without the time taken depending on where they differ. */
export function sameText(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  if (x.byteLength !== y.byteLength) return false;
  return crypto.subtle.timingSafeEqual(x, y);
}
function newId(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'; // 36 symbols; 252 is the largest multiple of 36 under 256
  let out = '';
  while (out.length < 16) for (const b of crypto.getRandomValues(new Uint8Array(24))) if (b < 252 && out.length < 16) out += alphabet[b % 36];
  return out;
}

/** The model that wrote a match's tagline and story, from its stored interest (cloud/src/interest.ts). */
function authorOf(stored: string | null | undefined): string | null {
  try { const m = stored ? (JSON.parse(stored) as { model?: unknown }).model : null; return typeof m === 'string' ? m : null; } catch { return null; }
}

function infoOf(row: Row): MatchInfo {
  const spent = row.commentary_spend ? (JSON.parse(row.commentary_spend) as { model?: string; usd?: number | null }) : {};
  return {
    id: row.id, status: row.status === 'running' ? 'starting' : row.status, created: row.created, finished: row.finished,
    map: row.map, seed: row.seed, ticks: row.ticks, tickCap: row.tick_cap,
    factions: JSON.parse(row.factions) as MatchFaction[], spend: row.spend ? (JSON.parse(row.spend) as FactionSpend[]) : null,
    public: row.public === 1, rated: RATE_SINGLE_MATCHES && row.rated === 1 && row.status !== 'failed', replayUrl: row.replay_key ? replayPath(row.id) : null, posterUrl: row.poster_key ? `${posterPath(row.id)}?v=${posterStamp(row.poster_key)}` : null, overviewUrl: overviewUrlOf(row), error: row.error, void: row.void_reason ?? null,
    interest: typeof row.interest === 'number' ? { score: row.interest, tagline: row.auto_tagline ?? null, story: row.auto_story ?? null, author: row.auto_story || row.auto_tagline ? authorOf(row.interest_json) : null } : null,
    commentary: row.commentary === 'none' ? null
      : commentaryInfo(row.id, { state: row.commentary, model: spent.model ?? '', usd: spent.usd ?? null, error: row.commentary_error, notesKey: row.notes_key, shotsKey: row.shots_key, tagline: row.tagline ?? null,
        production: row.production ?? 'none', productionError: row.production_error ?? null, voicePrefix: row.voice_prefix ?? null,
        video: row.video ?? 'none', videoError: row.video_error ?? null, videoKey: row.video_key ?? null }),
  };
}

const room = (env: Env, id: string) => env.ROOM.get(env.ROOM.idFromName(id));
const rowOf = (env: Env, id: string): Promise<Row | null> => env.DB.prepare('SELECT * FROM matches WHERE id = ?').bind(id).first<Row>();

/** A row is live for as long as its room could still be running it; older "running" rows are leftovers and hold no slot. */
const liveSince = (limits: Limits, now: number): number => now - limits.wallClockMs - limits.stopGraceMs - HARNESS.devbox.outage.ms - 300_000;

/** `POST /api/matches` (anyone: scripted factions only) and `POST /api/admin/matches` (the admin: any factions and a
 *  commentary). Every model call spends the account's AI credits, so only the admin, signed in through Cloudflare
 *  Access, may start a match that makes any. */
async function createMatch(request: Request, env: Env, admin: boolean): Promise<Response> {
  const limits = limitsOf(env);
  const body = await readLimitedJson(request, limits.maxBodyBytes);
  const { request: match, isPublic } = validateCreate(body, limits);
  const now = Date.now();
  // The admin is not rate-limited: Access has already said who they are.
  if (admin) {
    // A model has one dev box: a match that needs one another match holds, or that a match queued earlier is waiting
    // for, is queued as a fixture due now and starts as soon as its models are free, in turn.
    const clash = await queuedAhead(env, match, now) ?? await findClash(env, limits, match, now);
    if (clash) {
      const why = clashMessage(clash);
      const fixture = await enqueue(env, match, isPublic, now, now, why);
      if (!fixture) return fail(409, `${why}, and there are already ${MAX_SCHEDULED} matches scheduled to queue it behind`);
      return json({ queued: fixture, why } satisfies QueuedMatchResponse, 202);
    }
    const result = await startMatch(env, limits, match, isPublic, now);
    if (!result.ok && result.busy) {
      // A box the rows called free was still finishing its last match: queued all the same.
      const fixture = await enqueue(env, match, isPublic, now, now, result.error);
      if (fixture) return json({ queued: fixture, why: result.error } satisfies QueuedMatchResponse, 202);
    }
    return started(result);
  }

  const limited = await rateLimited(request, env, limits, now);
  if (limited) return limited;
  if (spendsCredits(match)) return fail(403, `a match with a model or a commentary spends this server's AI credits, so only the admin starts one (${ADMIN_MATCHES_PATH}, behind a Cloudflare Access sign-in); scripted factions can play here`);
  return started(await startMatch(env, limits, match, isPublic, now));
}

/** What the challenge rules lend from the Worker: rows in D1, a match on a fresh map in a room like any other. */
function challengeHost(request: Request, env: Env): ChallengeHost {
  const limits = limitsOf(env);
  return {
    store: d1Challenges(env.DB), accounts: d1Accounts(env.DB), maxBodyBytes: limits.maxBodyBytes,
    // A challenge's match: two teams on a fresh map, unlisted, with nothing for the server to spend but its runner.
    start: (factions, map) => startMatch(env, limits, { map, seed: 1 + Math.floor(Math.random() * 0x7ffffffe), factions, spendCapUsd: limits.defaultSpendCapUsd }, false, Date.now()),
    door: (id, onward) => env.RUNNER.get(env.RUNNER.idFromName(id)).fetch(onward),
    match: async (id) => { const row = await rowOf(env, id); return row ? { over: row.status !== 'running', failed: row.status === 'failed', error: row.error } : null; },
    limited: () => rateLimited(request, env, limits, Date.now()),
  };
}

/** The rate limit: creations (matches and challenges) from this address in the window, refused ones included. Counts
 *  this one and answers null, or answers the refusal. */
async function rateLimited(request: Request, env: Env, limits: Limits, now: number): Promise<Response | null> {
  const ipHash = await sha256(`${env.IP_HASH_SALT ?? ''}|${request.headers.get('cf-connecting-ip') ?? 'unknown'}`);
  const recent = await env.DB.batch<{ n: number; oldest: number | null }>([
    env.DB.prepare('DELETE FROM creations WHERE at <= ?').bind(now - limits.rateWindowMs),
    env.DB.prepare('SELECT COUNT(*) AS n, MIN(at) AS oldest FROM creations WHERE ip_hash = ?').bind(ipHash),
  ]);
  const seen = recent[1].results[0];
  if (seen.n >= limits.rateMax) {
    const wait = Math.max(1, Math.ceil(((seen.oldest ?? now) + limits.rateWindowMs - now) / 1000));
    return fail(429, 'too many matches created from this address; try again later', { 'retry-after': String(wait) });
  }
  await env.DB.prepare('INSERT INTO creations (ip_hash, at) VALUES (?, ?)').bind(ipHash, now).run();
  return null;
}

function started(s: Started): Response {
  if (!s.ok) return fail(s.status, s.error, s.status === 503 ? { 'retry-after': '60' } : {});
  return json({ id: s.id, watchUrl: watchPath(s.id) } satisfies CreateMatchResponse, 201);
}

/** Runs `then` for the admin, signed in through Cloudflare Access, and refuses everyone else (admin.ts). */
async function asAdmin(request: Request, env: Env, then: () => Promise<Response>): Promise<Response> {
  const admin = await accessGate(request, env);
  if ('status' in admin) { request.body?.cancel().catch(() => {}); return fail(admin.status, admin.error); }
  return then();
}

type Started = { ok: true; id: string } | { ok: false; status: number; error: string; busy?: boolean };

/** Takes a slot and starts the match in its room: what `POST /api/matches` does once the request and its sender
 *  are accepted, and what a due fixture does. 503 when every slot is taken. */
async function startMatch(env: Env, limits: Limits, match: ReturnType<typeof validateCreate>['request'], isPublic: boolean, now: number, tournamentGame: string | null = null, startAt?: number): Promise<Started> {
  // The concurrency limit, taken and checked in one statement so two requests cannot both take the last slot.
  const id = newId();
  const canRate = rateable(match.factions, isPublic);
  // A commentary with a threshold is not the runner's: the room asks for it once the match is scored, if it scores
  // high enough (cloud/src/interest.ts). Until then the match has none.
  const later = match.commentary?.minInterest ? match.commentary : undefined;
  if (later) delete match.commentary;
  await nameSides(env, match.factions);
  // A fixture started early for its players' turns: the match itself begins at its time.
  if (startAt !== undefined && startAt > now) match.startAt = startAt;
  const factions: MatchFaction[] = match.factions.map((f) => ({ name: f.name, adapter: f.adapter, model: f.model ?? null, place: null }));
  const taken = await env.DB.prepare(
    `INSERT INTO matches (id, created, status, map, seed, ticks, tick_cap, factions, public, stop_token_hash, commentary, commentary_spend, rated)
     SELECT ?1, ?2, 'running', ?3, ?4, 0, ?5, ?6, ?7, ?8, ?11, ?12, ?13
     WHERE (SELECT COUNT(*) FROM matches WHERE status = 'running' AND created > ?9) < ?10`,
  ).bind(id, now, match.map, match.seed, match.rules?.tickCap ?? null, JSON.stringify(factions), isPublic ? 1 : 0, '' /* stop_token_hash: no stop tokens any more, only the admin stops */, liveSince(limits, now), limits.maxConcurrent,
    // Of the commentator only its model's name is kept: never its key or its base URL.
    match.commentary ? 'running' : 'none', match.commentary ? JSON.stringify({ model: match.commentary.model, usd: null }) : null, canRate ? 1 : 0).run();
  if (taken.meta.changes !== 1) return { ok: false, status: 503, error: 'the server is running as many matches as it allows; try again in a while' };

  let started;
  try {
    // The writers' room is told what each contestant did before this match.
    // And, for a tournament game, where it stands in the tournament. Only the site sets these, never the request.
    if (match.commentary) {
      match.commentary.form = await buildForm(env, match.factions, now, id).catch(() => []);
      // And the commentator and the writers what the arena and these contestants have been doing.
      const arena = await buildArena(env, match.factions, now, id).catch(() => null);
      if (arena) match.commentary.arena = arena; else delete match.commentary.arena;
      const tournament = tournamentGame ? await tournamentContextOf(env, match.factions, now, { game: tournamentGame }) : null;
      if (tournament) match.commentary.tournament = tournament; else delete match.commentary.tournament;
    }
    if (later) {
      // A commentary that waits on the interest score is started afterwards (afterword.ts), which looks the game up by the match.
      delete later.tournament;
    }
    started = await room(env, id).start({ id, created: now, request: match, public: isPublic, rateable: canRate, ...(later ? { commentaryIf: later } : {}) });
  } catch {
    started = { ok: false as const, status: 502, error: 'the match could not be started' };
    await env.DB.prepare("UPDATE matches SET status = 'failed', finished = ?, error = ?, commentary = CASE commentary WHEN 'none' THEN 'none' ELSE 'failed' END WHERE id = ? AND status = 'running'").bind(Date.now(), started.error, id).run();
  }
  if (!started.ok) {
    // Refused by the runner, or a player's box still busy with another match: it never existed.
    if (started.status === 400 || started.busy) await env.DB.prepare('DELETE FROM matches WHERE id = ?').bind(id).run();
    return { ok: false, status: started.status, error: started.error, ...(started.busy ? { busy: true } : {}) };
  }
  return { ok: true, id };
}

/** Names each model's side by its player's label where the name typed for it said nothing more ("Claude Haiku 5-5"
 *  becomes "Claude Haiku 5.5"; "red" the label too), by the pages' rule (src/model-name.ts), so the replay, the viewer
 *  and the commentary all say what the pages say. Names stay unique and within the faction name limit. */
async function nameSides(env: Env, factions: { name: string; model?: string }[]): Promise<void> {
  const models = factions.flatMap((f) => (f.model ? [f.model] : []));
  const labels = await labelsFor(env, models).catch(() => new Map<string, string>());
  const names = sideNames(factions, (m) => { const label = m ? labels.get(m)?.trim() : undefined; return label && label.length <= 40 ? label : null; });
  factions.forEach((f, i) => { f.name = names[i]; });
}

/** A match between teams (a person and their own agent each, playing from their own machines) is hidden while it is
 *  played: from its live view, or its replay so far, either team could see where the other is (Nick, 2026-12-16).
 *  Once its replay is saved it is a match like any other. */
const hiddenNow = (row: Pick<Row, 'status' | 'factions' | 'replay_key'>): boolean => row.status === 'running' && !row.replay_key && row.factions.includes('"adapter":"team"');
const HIDDEN = 'this match is between two teams, and is hidden until it ends: either could see the other from here';

async function getMatch(env: Env, id: string): Promise<Response> {
  const row = await rowOf(env, id);
  if (!row) return fail(404, 'no such match');
  if (row.status === 'running') {
    const live = await room(env, id).info();
    if (live) return json(live);
  }
  return json({ ...infoOf(row), ...(hiddenNow(row) ? { hidden: true } : {}) });
}

async function live(request: Request, env: Env, id: string): Promise<Response> {
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return fail(426, 'expected a WebSocket');
  const row = await rowOf(env, id);
  if (!row) return fail(404, 'no such match');
  if (hiddenNow(row)) return fail(403, HIDDEN);
  const from = new URL(request.url).searchParams.get('from');
  return room(env, id).fetch(new Request(`http://room/live${from !== null ? `?from=${encodeURIComponent(from)}` : ''}`, { headers: { upgrade: 'websocket' } }));
}

async function replay(env: Env, id: string): Promise<Response> {
  const row = await rowOf(env, id);
  if (!row) return fail(404, 'no such match');
  if (row.replay_key) {
    const object = await env.REPLAYS.get(row.replay_key);
    if (!object) return fail(404, 'the replay is gone');
    // The file is a gzip of JSON lines and the viewer unpacks it itself, so it is served as a file, not as an encoding.
    return new Response(object.body, {
      headers: {
        'content-type': 'application/gzip', 'content-length': String(object.size), etag: object.httpEtag,
        'content-disposition': `attachment; filename="${id}.replay.gz"`,
        'cache-control': row.status === 'done' ? 'public, max-age=31536000, immutable' : 'no-store',
      },
    });
  }
  if (row.status !== 'running') return fail(404, 'this match has no replay');
  if (hiddenNow(row)) return fail(403, HIDDEN);
  return room(env, id).fetch(new Request('http://room/replay'));
}

/** The notes or the shots of a match's commentary: JSON written by a model, served as data and never as a page. */
async function commentaryFile(env: Env, id: string, what: 'notes' | 'shots'): Promise<Response> {
  const row = await rowOf(env, id);
  if (!row) return fail(404, 'no such match');
  const key = what === 'notes' ? row.notes_key : row.shots_key;
  if (!key) return fail(404, row.commentary === 'none' ? 'this match has no commentary' : row.commentary === 'running' ? `there are no ${what} yet` : `this match has no ${what}`);
  const object = await env.REPLAYS.get(key);
  if (!object) return fail(404, `the ${what} are gone`);
  return new Response(object.body, {
    headers: {
      'content-type': 'application/json', 'content-length': String(object.size), etag: object.httpEtag, 'x-content-type-options': 'nosniff',
      // A later commentary on the match replaces the files: asked again each time, answered 304 while they stand.
      'cache-control': row.status === 'done' ? 'no-cache' : 'no-store',
    },
  });
}

/** A voiced line's clip (studio.ts). Its folder is stamped with the voicing, so a clip never changes: kept a year. */
/** One `bytes=a-b`, `a-` or `-n` range of a file of `size` bytes, inclusive; null when none was asked for (or more
 *  than one, which is answered whole); 'bad' when it lies outside the file. */
export function rangeOf(header: string | null, size: number): { start: number; end: number } | null | 'bad' {
  const m = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null;
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start: number, end: number;
  if (m[1] === '') { const n = Number(m[2]); if (n === 0) return 'bad'; start = Math.max(0, size - n); end = size - 1; }
  else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
  if (start >= size || end < start) return 'bad';
  return { start, end };
}

async function voiceClip(request: Request, env: Env, id: string, clip: string): Promise<Response> {
  const named = CLIP.exec(clip);
  if (!named) return fail(404, 'no such clip');
  const [, stamp, plain] = named;
  // A stamped name is one voicing's clip, which never changes: kept a year. A plain one (older voiced files) is the
  // current voicing's, which a later commentary replaces: asked again each time, answered 304 while it stands.
  let key: string;
  if (stamp) key = `${voicePrefixOf(id, Number(stamp))}/${plain}`;
  else {
    const row = await rowOf(env, id);
    if (!row?.voice_prefix) return fail(404, row ? 'this match has no voiced commentary' : 'no such match');
    key = `${row.voice_prefix}/${plain}`;
  }
  const object = await env.REPLAYS.get(key);
  if (!object) return fail(404, 'no such clip');
  // Ranges, so that a browser can seek in a clip it has not yet loaded whole.
  const headers = { 'content-type': 'audio/mpeg', 'accept-ranges': 'bytes', etag: object.httpEtag, 'cache-control': stamp ? 'public, max-age=31536000, immutable' : 'no-cache' };
  const asked = rangeOf(request.headers.get('range'), object.size);
  if (asked === 'bad') return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${object.size}` } });
  if (!asked) return new Response(object.body, { headers: { ...headers, 'content-length': String(object.size) } });
  const part = await env.REPLAYS.get(key, { range: { offset: asked.start, length: asked.end - asked.start + 1 } });
  if (!part) return fail(404, 'no such clip');
  return new Response(part.body, { status: 206, headers: { ...headers, 'content-length': String(asked.end - asked.start + 1), 'content-range': `bytes ${asked.start}-${asked.end}/${object.size}` } });
}

/** A cut's video (studio.ts), with ranges so a player can seek in it. `?download=1` asks the browser to save it. */
async function video(request: Request, env: Env, id: string): Promise<Response> {
  const row = await rowOf(env, id);
  if (!row?.video_key) return fail(404, row ? 'this match has no video' : 'no such match');
  const range = request.headers.get('range');
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
  const object = await env.REPLAYS.get(row.video_key, m ? { range: request.headers } : {});
  if (!object) return fail(404, 'the video is gone');
  // The page asks for `?v=<the video's stamp>` (videoUrlOf): that address never changes, so it is kept a year. Any
  // other address of it is asked again each time, since a later video of the match replaces the file.
  const current = new URL(request.url).searchParams.get('v') === videoStampOf(row.video_key);
  const headers: Record<string, string> = { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', etag: object.httpEtag, 'cache-control': current ? 'public, max-age=31536000, immutable' : 'no-cache' };
  if (new URL(request.url).searchParams.get('download') === '1') headers['content-disposition'] = `attachment; filename="ore-wars-${id}.mp4"`;
  const r = (object as R2ObjectBody & { range?: { offset?: number; length?: number } }).range;
  if (m && r && r.offset !== undefined && r.length !== undefined) {
    headers['content-range'] = `bytes ${r.offset}-${r.offset + r.length - 1}/${object.size}`;
    headers['content-length'] = String(r.length);
    return new Response(object.body, { status: 206, headers });
  }
  headers['content-length'] = String(object.size);
  return new Response(object.body, { headers });
}

/** The words of a match's video as SRT, made from its cut as the renderer makes them (subtitles.ts): beside the video
 *  for a site or a player that takes them as a file; the MP4 has them inside as well. `?download=1` saves it. */
async function subtitles(request: Request, env: Env, id: string): Promise<Response> {
  const row = await rowOf(env, id);
  if (!row?.video_key || !row.shots_key) return fail(404, row ? 'this match has no video' : 'no such match');
  const object = await env.REPLAYS.get(row.shots_key);
  if (!object) return fail(404, 'the cut is gone');
  const checked = validateShots(await object.json());
  if (!checked.ok) return fail(500, 'the cut cannot be read');
  const headers: Record<string, string> = { 'content-type': 'application/x-subrip; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' };
  if (new URL(request.url).searchParams.get('download') === '1') headers['content-disposition'] = `attachment; filename="ore-war-${id}.srt"`;
  return new Response(srt(checked.file), { headers });
}

/** Where a match's overview is kept: its own, or (rows from before it had one) beside its poster. */
const overviewKey = (row: Pick<Row, 'poster_key' | 'overview_key'>): string | null => row.overview_key ?? (row.poster_key ? overviewKeyOf(row.poster_key) : null);
/** The overview's address, stamped like the poster's; null before there is one. */
export function overviewUrlOf(row: Pick<Row, 'id' | 'poster_key' | 'overview_key'>): string | null {
  const key = overviewKey(row);
  return key ? overviewPath(row.id, overviewStamp(key)) : null;
}

/** The match's poster (studio.ts), or with ?view=overview the whole map as it opens. Its address carries the
 *  still's stamp, so it can be kept a long while. */
async function poster(request: Request, env: Env, id: string): Promise<Response> {
  const row = await rowOf(env, id);
  const view = new URL(request.url).searchParams.get('view'), overview = view === 'overview';
  const key = row && (overview ? overviewKey(row) : row.poster_key);
  if (!key) return fail(404, !row ? 'no such match' : overview ? 'this match has no overview yet' : 'this match has no poster yet');
  // The share card, where it was made; the poster itself where not (older matches), so a preview always has a picture.
  const object = (view === 'card' && row?.poster_key ? await env.REPLAYS.get(cardKeyOf(row.poster_key)) : null) ?? await env.REPLAYS.get(key);
  if (!object) return fail(404, overview ? 'this match has no overview' : 'the poster is gone');
  return new Response(object.body, { headers: { 'content-type': 'image/jpeg', 'content-length': String(object.size), etag: object.httpEtag, 'cache-control': 'public, max-age=604800' } });
}

/** The response as it is for GET; for HEAD its status and headers alone. */
function headless(method: string, res: Response): Response {
  if (method !== 'HEAD') return res;
  void res.body?.cancel();
  return new Response(null, { status: res.status, headers: res.headers });
}

/** The match's replay header, for the calls about its sides' repositories. */
async function headerOf(env: Env, id: string): Promise<{ row: Row; header: Awaited<ReturnType<typeof replayHeader>> } | Response> {
  const row = await rowOf(env, id);
  if (!row) return fail(404, 'no such match');
  const object = row.replay_key ? await env.REPLAYS.get(row.replay_key) : null;
  if (!object) return fail(404, 'this match has no replay yet');
  return { row, header: await replayHeader(object.body) };
}

/** `GET /api/matches/:id/agents`: each side's commits on its match branch (agents.ts). */
async function agents(env: Env, id: string): Promise<Response> {
  // A live match's replay is not saved yet: the room has each side's branch and start commit, which is all this needs,
  // so the match page can show the commits as they are made.
  const row = await rowOf(env, id);
  if (row?.status === 'running' && !row.replay_key) {
    const live = await room(env, id).info().catch(() => null) as { factions: RepoSides['factions'] } | null;
    if (live) return json(await agentsOf(env.ARTIFACTS, live), 200, { 'cache-control': 'no-store' });
  }
  const got = await headerOf(env, id);
  if (got instanceof Response) return got;
  if (!got.header) return fail(500, 'the replay cannot be read');
  // Debriefs commit after the match, so a finished match is asked again now and then.
  return json(await agentsOf(env.ARTIFACTS, got.header), 200, { 'cache-control': got.row.status === 'done' ? 'public, max-age=300' : 'no-store' });
}

/** `GET /api/matches/:id/code/:faction?commit=&path=`: a file (text) or folder (JSON) of a side's code at a commit. */
async function code(request: Request, env: Env, id: string, faction: number): Promise<Response> {
  const got = await headerOf(env, id);
  if (got instanceof Response) return got;
  if (!got.header) return fail(500, 'the replay cannot be read');
  const q = new URL(request.url).searchParams;
  try {
    const r = await codeAt(env.ARTIFACTS, got.header, faction, q.get('commit') ?? '', q.get('path') ?? '');
    // A commit never changes.
    const cache = { 'cache-control': 'public, max-age=86400' };
    if ('tree' in r) return json(r.tree, 200, cache);
    return new Response(r.file, { headers: { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'", ...cache } });
  } catch (e) {
    if (e instanceof CodeError) return fail(e.status, e.message);
    throw e;
  }
}

/** `GET /api/matches/:id/diff/:faction?commit=`: what a side's commit changed (JSON CodeDiff). */
async function diff(request: Request, env: Env, id: string, faction: number): Promise<Response> {
  const got = await headerOf(env, id);
  if (got instanceof Response) return got;
  if (!got.header) return fail(500, 'the replay cannot be read');
  try {
    return json(await diffAt(env.ARTIFACTS, got.header, faction, new URL(request.url).searchParams.get('commit') ?? ''), 200, { 'cache-control': 'public, max-age=86400' });
  } catch (e) {
    if (e instanceof CodeError) return fail(e.status, e.message);
    throw e;
  }
}

/** `GET /api/models/fleet?name=`: a model's designs, colours and a line of its notes, from its repository's main. */
async function fleet(env: Env, model: string): Promise<Response> {
  try { return json(await fleetOf(env.ARTIFACTS, model), 200, { 'cache-control': 'public, max-age=300' }); } catch (e) {
    if (e instanceof CodeError) return fail(e.status, e.message);
    throw e;
  }
}

/** The admin ends a running match, whoever started it (stop tokens are gone: Nick, 2026-12-16). */
async function stopMatch(env: Env, id: string): Promise<Response> {
  const row = await rowOf(env, id);
  if (!row) return fail(404, 'no such match');
  if (row.status !== 'running') return fail(409, 'the match is not running');
  const stopped = await room(env, id).stop();
  return stopped.ok ? json({ ok: true } satisfies StopReply, 202) : fail(stopped.status, stopped.error);
}

async function gallery(request: Request, env: Env): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const limit = Math.min(Math.max(Number(params.get('limit')) || GALLERY_PAGE, 1), 100);
  // `?sort=interest`: the richest first (interest score, src/commentary/interest.ts), then newest; matches not yet
  // scored come last. The cursor then carries the score too.
  const byInterest = params.get('sort') === 'interest';
  let before: [number, number, string] | null = null;
  const cursor = params.get('cursor');
  if (cursor) {
    const match = byInterest ? /^i(-1|\d{1,3})-(\d{1,16})-([a-z0-9]{16})$/.exec(cursor) : /^()(\d{1,16})-([a-z0-9]{16})$/.exec(cursor);
    if (!match) return fail(400, 'cursor: not one this server gave out');
    before = [Number(match[1] || 0), Number(match[2]), match[3]];
  }
  // `?min=<0-100>`: only matches scored at least that.
  const min = Math.min(Math.max(Math.round(Number(params.get('min')) || 0), 0), 100);
  // `?scripted=no`: only matches every faction of which a model played; the public pages leave out tests that way.
  const modelsOnly = params.get('scripted') === 'no';
  const noScripted = ` AND factions NOT LIKE '%"adapter":"scripted"%'`;
  // `?commentary=yes`: only matches whose commentary left a cut, the ones the front page may feature.
  const withCommentary = params.get('commentary') === 'yes';
  // `?void=no`: no void matches (a side's model or harness could not be used, so there was no real game); the public
  // pages ask for that, the admin's lists do not.
  const noVoid = params.get('void') === 'no';
  const where = "public = 1 AND status = 'done'" + (modelsOnly ? noScripted : '') + (noVoid ? ' AND void_reason IS NULL' : '') + (withCommentary ? ` AND shots_key IS NOT NULL AND ${VOICED}` : '') + (min > 0 ? ` AND interest >= ${min}` : '');
  const rich = 'COALESCE(interest, -1)';
  const statement = byInterest
    ? (before
      ? env.DB.prepare(`SELECT * FROM matches WHERE ${where} AND (${rich} < ?1 OR (${rich} = ?1 AND (finished < ?2 OR (finished = ?2 AND id < ?3)))) ORDER BY ${rich} DESC, finished DESC, id DESC LIMIT ?4`).bind(before[0], before[1], before[2], limit + 1)
      : env.DB.prepare(`SELECT * FROM matches WHERE ${where} ORDER BY ${rich} DESC, finished DESC, id DESC LIMIT ?1`).bind(limit + 1))
    : before
      ? env.DB.prepare(`SELECT * FROM matches WHERE ${where} AND (finished < ?1 OR (finished = ?1 AND id < ?2)) ORDER BY finished DESC, id DESC LIMIT ?3`).bind(before[1], before[2], limit + 1)
      : env.DB.prepare(`SELECT * FROM matches WHERE ${where} ORDER BY finished DESC, id DESC LIMIT ?1`).bind(limit + 1);
  const rows = (await statement.all<Row>()).results;
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const more = rows.length > limit && last;
  const body: GalleryPage = { matches: page.map(infoOf), cursor: !more ? null : byInterest ? `i${last.interest ?? -1}-${last.finished}-${last.id}` : `${last.finished}-${last.id}` };
  if (!before) {
    // The first page also says what is on now: few rows (the concurrency limit), each asked of its room.
    const limits = limitsOf(env);
    const running = (await env.DB.prepare(`SELECT * FROM matches WHERE public = 1 AND status = 'running' AND created > ?${modelsOnly ? noScripted : ''} ORDER BY created DESC LIMIT 20`).bind(liveSince(limits, Date.now())).all<Row>()).results;
    body.running = (await Promise.all(running.map(async (row) => (await room(env, row.id).info().catch(() => null)) ?? infoOf(row))))
      .filter((m) => m.status !== 'done' && m.status !== 'failed' && !(noVoid && m.void));
  }
  return json(body);
}

/** The ratings, worked out afresh from the matches and series: a few numbers per match, so thousands of rows are
 *  quick. The rated table counts series only; the tentative one adds every finished public match (tentativeCounts).
 *  The answer may be a minute old (`cache-control`), which is what keeps a busy page from asking again and again. */
async function ratings(env: Env): Promise<Standings> {
  // A void match (a side was not really in it) counts in neither table, even one voided after it finished and was
  // marked rated.
  const [matches, series] = await env.DB.batch<{ id: string; finished: number; factions: string; public: number; rated: number } & SeriesRow>([
    env.DB.prepare("SELECT id, finished, factions, public, rated FROM matches WHERE status = 'done' AND finished IS NOT NULL AND void_reason IS NULL ORDER BY finished, id"),
    env.DB.prepare('SELECT id, created, summary FROM series ORDER BY created, id'),
  ]);
  const singles = matches.results.map((row) => ({ row, m: { id: row.id, finished: row.finished, factions: JSON.parse(row.factions) as MatchFaction[] } satisfies RatedMatch }));
  const pairs = series.results.flatMap((row) => seriesMatches(row.id, row.created, JSON.parse(row.summary) as SeriesSummary));
  const s = standingsOf(singles.filter(({ row, m }) => tentativeCounts({ status: 'done', public: row.public === 1, factions: m.factions })).map(({ m }) => m), pairs);
  // Rows marked rated before single matches stopped counting are passed over, not rewritten.
  return RATE_SINGLE_MATCHES ? { ...s, rated: rateAll([...singles.filter(({ row }) => row.rated === 1).map(({ m }) => m), ...pairs]) } : s;
}
const RATINGS_CACHE = { 'cache-control': 'public, max-age=60' };

/** `GET /api/admin/gateway-cap` (the admin only): the gateway's spend cap per match. Never fails: a cap that cannot be
 *  read is null, with the reason. */
async function gatewayCap(env: Env): Promise<Response> {
  try { return json({ matchUsd: await new Endpoints(env).matchCap() } satisfies GatewayCap); }
  catch (e) { return json({ matchUsd: null, error: e instanceof EndpointError ? e.message : 'the gateway could not be asked' } satisfies GatewayCap); }
}

/** `GET /api/admin/suggestions` (the admin only): pairs of enabled players worth a match next (src/server/suggest.ts),
 *  from every finished match's places and the rated table. */
async function suggestions(env: Env): Promise<Response> {
  const [players, done] = await env.DB.batch<{ model: string; label: string } & { id: string; finished: number; factions: string }>([
    env.DB.prepare('SELECT model, label FROM players WHERE enabled = 1 ORDER BY model'),
    env.DB.prepare("SELECT id, finished, factions FROM matches WHERE status = 'done' AND finished IS NOT NULL ORDER BY finished, id"),
  ]);
  const history = done.results.map((row): RatedMatch => ({ id: row.id, finished: row.finished, factions: JSON.parse(row.factions) as MatchFaction[] }));
  const page: SuggestionsPage = { suggestions: suggestMatches(players.results, history, (await ratings(env)).rated.table, Date.now()) };
  return json(page);
}

async function ratingsApi(request: Request, env: Env, path: string): Promise<Response> {
  if (path !== '/api/ratings' && path !== '/api/ratings/model') return fail(404, 'not found');
  if (request.method !== 'GET') return fail(405, 'method not allowed', { allow: 'GET' });
  if (path === '/api/ratings') return json(ratingsPage(await ratings(env)), 200, RATINGS_CACHE);
  const name = new URL(request.url).searchParams.get('name');
  if (!name || name.length > 120) return fail(400, 'name: the model to look up');
  const [s, player, spend, cut] = await Promise.all([ratings(env), playerFor(env, name), spendOf(env, name),
    env.DB.prepare(`SELECT id FROM matches WHERE status = 'done' AND shots_key IS NOT NULL AND ${VOICED}`).all<{ id: string }>()]);
  const found = modelRatingPage(s, name, player, spend);
  if (!found) return fail(404, 'no matches for this model');
  // Commentaries are few (the playoffs), so the whole list of them is read and kept to this model's matches.
  const mine = new Set(found.matches.map((c) => c.match));
  return json({ ...found, commentated: cut.results.map((r) => r.id).filter((id) => mine.has(id)) } satisfies ModelRatingPage, 200, RATINGS_CACHE);
}

/** What a model spent over its finished matches that were not void, for its model page. */
async function spendOf(env: Env, model: string): Promise<ModelSpend | null> {
  // LIKE only narrows the rows down (an _ in the name matches any one character); modelSpend matches the name exactly.
  const rows = await env.DB.prepare("SELECT spend FROM matches WHERE status = 'done' AND void_reason IS NULL AND spend LIKE ?")
    .bind(`%"model":${JSON.stringify(model)}%`).all<{ spend: string }>();
  return modelSpend(rows.results.map((r) => { try { return JSON.parse(r.spend) as FactionSpend[]; } catch { return null; } }), model);
}

async function matchRatings(env: Env, id: string): Promise<Response> {
  const row = await rowOf(env, id);
  if (!row) return fail(404, 'no such match');
  if (!RATE_SINGLE_MATCHES || row.rated !== 1 || row.status !== 'done') return json(matchRatingsPage({ table: [], changes: [] }, id));
  return json(matchRatingsPage((await ratings(env)).rated, id), 200, RATINGS_CACHE);
}

// ---- Rated series (src/server/series.ts) ----

interface SeriesRow { id: string; created: number; summary: string }
const seriesInfo = (row: SeriesRow): SeriesInfo => ({ id: row.id, created: row.created, summary: JSON.parse(row.summary) as SeriesSummary, fileUrl: seriesFilePath(row.id) });
const seriesKey = (id: string): string => `series/${id}.json`;

/** `POST /api/admin/series`: the admin only (asAdmin). */
async function createSeries(request: Request, env: Env): Promise<Response> {
  let file: SeriesFile;
  try { file = parseSeries(await readLimitedJson(request, SERIES_LIMITS.bytes)); }
  catch (e) { if (e instanceof BadRequest) throw e; return fail(400, (e as Error).message); }
  const id = newId(), summary = summaryOf(file);
  // The file first: a row always has its file.
  await env.REPLAYS.put(seriesKey(id), JSON.stringify(file), { httpMetadata: { contentType: 'application/json' } });
  await env.DB.prepare('INSERT INTO series (id, created, summary, file_key) VALUES (?, ?, ?, ?)').bind(id, Date.now(), JSON.stringify(summary), seriesKey(id)).run();
  return json({ id, url: seriesPath(id), rated: summary.pairs.filter((p) => p.rated).length } satisfies CreateSeriesResponse, 201);
}

/** `DELETE /api/admin/series/:id`: the admin only (asAdmin). */
async function removeSeries(env: Env, id: string): Promise<Response> {
  const row = SERIES_ID.test(id) ? await env.DB.prepare('SELECT id FROM series WHERE id = ?').bind(id).first<{ id: string }>() : null;
  if (!row) return fail(404, 'no such series');
  // The row first: the ratings stop counting it at once, and a file without a row is only clutter.
  await env.DB.prepare('DELETE FROM series WHERE id = ?').bind(id).run();
  await env.REPLAYS.delete(seriesKey(id));
  return json({ ok: true });
}

async function seriesApi(request: Request, env: Env, path: string): Promise<Response> {
  const method = request.method;
  if (path === ADMIN_SERIES_PATH) {
    if (method !== 'POST') return fail(405, 'method not allowed', { allow: 'POST' });
    return asAdmin(request, env, () => createSeries(request, env));
  }
  const removing = /^\/api\/admin\/series\/([^/]+)$/.exec(path);
  if (removing) {
    if (method !== 'DELETE') return fail(405, 'method not allowed', { allow: 'DELETE' });
    return asAdmin(request, env, () => removeSeries(env, removing[1]));
  }
  if (path === '/api/series') {
    if (method === 'POST') return fail(405, `a series is added by the admin, at ${ADMIN_SERIES_PATH}`, { allow: 'GET' });
    if (method !== 'GET') return fail(405, 'method not allowed', { allow: 'GET' });
    const rows = (await env.DB.prepare('SELECT id, created, summary FROM series ORDER BY created DESC, id LIMIT 50').all<SeriesRow>()).results;
    return json({ series: rows.map(seriesInfo) } satisfies SeriesListPage, 200, RATINGS_CACHE);
  }
  const found = /^\/api\/series\/([^/]+)(\/[a-z]+)?$/.exec(path);
  if (!found) return fail(404, 'not found');
  const [, id, action] = found;
  const row = SERIES_ID.test(id) ? await env.DB.prepare('SELECT id, created, summary FROM series WHERE id = ?').bind(id).first<SeriesRow>() : null;
  if (!row) return fail(404, 'no such series');
  if (method !== 'GET') return fail(405, action === undefined && method === 'DELETE' ? `a series is removed by the admin, at ${ADMIN_SERIES_PATH}/${id}` : 'method not allowed', { allow: 'GET' });
  if (action === undefined) return json(seriesInfo(row), 200, RATINGS_CACHE);
  if (action === '/ratings') return json(seriesRatingsPage((await ratings(env)).rated, id) satisfies MatchRatingsPage, 200, RATINGS_CACHE);
  if (action === '/file') {
    const file = await env.REPLAYS.get(seriesKey(id));
    return file ? new Response(file.body, { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' } }) : fail(404, 'the file is gone');
  }
  return fail(404, 'not found');
}

// ---- Custom endpoints (endpoints.ts), the admin's only (behind Cloudflare Access) ----

async function endpointsApi(request: Request, env: Env, path: string): Promise<Response> {
  const admin = await accessGate(request, env);
  if ('status' in admin) { request.body?.cancel().catch(() => {}); return fail(admin.status, admin.error); }
  const method = request.method;
  try {
    const endpoints = () => new Endpoints(env);
    if (path === '/api/admin/endpoints') {
      if (method === 'GET') return json({ endpoints: await endpoints().list() } satisfies EndpointList);
      if (method === 'POST') return json(await endpoints().create(parseCreate(await readLimitedJson(request, 8192))), 201);
      return fail(405, 'method not allowed', { allow: 'GET, POST' });
    }
    const slug = /^\/api\/admin\/endpoints\/([^/]+)$/.exec(path)?.[1];
    if (!slug || !SLUG.test(slug)) return fail(404, 'no such endpoint');
    if (method === 'GET') return json(await endpoints().get(slug));
    if (method === 'PATCH') return json(await endpoints().update(slug, parseUpdate(await readLimitedJson(request, 8192))));
    if (method === 'DELETE') { await endpoints().remove(slug); return json({ ok: true }); }
    return fail(405, 'method not allowed', { allow: 'GET, PATCH, DELETE' });
  } catch (e) {
    if (e instanceof EndpointError) return fail(e.status, e.message);
    throw e;
  }
}

async function api(request: Request, env: Env, path: string): Promise<Response> {
  const method = request.method;
  if (path === '/api/admin/endpoints' || path.startsWith('/api/admin/endpoints/')) return endpointsApi(request, env, path);
  if (path === AUTH_GITHUB_PATH || path === AUTH_DEVICE_PATH || path === AUTH_TOKEN_PATH || path === AUTH_LOGOUT_PATH || path === TEAM_PATH) {
    const limits = limitsOf(env);
    return accountsApi(request, path, {
      store: d1Accounts(env.DB), maxBodyBytes: limits.maxBodyBytes, now: () => Date.now(),
      github: env.GITHUB_CLIENT_ID ? githubOf(env.GITHUB_CLIENT_ID) : null, moderate: env.AI ? llamaGuard(env.AI) : null,
      limited: () => rateLimited(request, env, limits, Date.now()),
    });
  }
  if (path === CHALLENGES_PATH || path.startsWith(`${CHALLENGES_PATH}/`)) return challengesApi(request, env, path, challengeHost(request, env));
  if (path === LOBBY_PATH || path === LOBBY_WAIT_PATH || path === LOBBY_LEAVE_PATH) {
    if (env.CHALLENGES !== 'open') { await request.body?.cancel().catch(() => {}); return fail(503, 'ranked matches are not open on this server'); }
    const ladder = d1Ladder(env.DB);
    return lobbyApi(request, path, {
      store: d1Lobby(env.DB), challenges: depsOf(challengeHost(request, env)), accounts: d1Accounts(env.DB), maxBodyBytes: limitsOf(env).maxBodyBytes, now: () => Date.now(),
      ladder: async () => { const results = await ladder.results(); return ladderOf(results, await ladder.teams([...new Set(results.flatMap((r) => r.teams))])); },
    });
  }
  if (path === LADDER_PATH || path.startsWith('/api/teams/')) return ladderApi(request, path, d1Ladder(env.DB), d1Accounts(env.DB));
  const reported = /^\/api\/matches\/([^/]+)\/report$/.exec(path);
  if (reported) {
    if (method !== 'POST') return fail(405, 'method not allowed', { allow: 'POST' });
    const ipHash = await sha256(`${env.IP_HASH_SALT ?? ''}|${request.headers.get('cf-connecting-ip') ?? 'unknown'}`);
    return reportMatch(request, env, reported[1], ipHash, Date.now());
  }
  if (path === '/api/admin/reports') {
    if (method !== 'GET') return fail(405, 'method not allowed', { allow: 'GET' });
    return asAdmin(request, env, () => reportsPage(env));
  }
  const listing = /^\/api\/admin\/matches\/([^/]+)\/listing$/.exec(path);
  if (listing) {
    if (method !== 'POST') return fail(405, 'method not allowed', { allow: 'POST' });
    if (!ID.test(listing[1])) return fail(404, 'no such match');
    return asAdmin(request, env, () => setListing(request, env, listing[1]));
  }
  if (path === '/api/matches') {
    if (method === 'POST') return createMatch(request, env, false);
    if (method === 'GET') return gallery(request, env);
    return fail(405, 'method not allowed', { allow: 'GET, POST' });
  }
  if (path === ADMIN_MATCHES_PATH) {
    if (method !== 'POST') return fail(405, 'method not allowed', { allow: 'POST' });
    return asAdmin(request, env, () => createMatch(request, env, true));
  }
  const after = /^\/api\/admin\/matches\/([^/]+)\/commentary$/.exec(path);
  if (after) {
    if (method !== 'POST' && method !== 'GET') return fail(405, 'method not allowed', { allow: 'GET, POST' });
    if (!ID.test(after[1])) return fail(404, 'no such match');
    return asAdmin(request, env, () => afterword(request, env, after[1]));
  }
  if (path === ADMIN_ME_PATH) {
    if (method !== 'GET') return fail(405, 'method not allowed', { allow: 'GET' });
    return asAdmin(request, env, async () => json({ admin: true }));
  }
  if (path === ADMIN_GATEWAY_CAP_PATH) {
    if (method !== 'GET') return fail(405, 'method not allowed', { allow: 'GET' });
    return asAdmin(request, env, () => gatewayCap(env));
  }
  if (path === ADMIN_SUGGESTIONS_PATH) {
    if (method !== 'GET') return fail(405, 'method not allowed', { allow: 'GET' });
    return asAdmin(request, env, () => suggestions(env));
  }
  const voiding = /^\/api\/admin\/matches\/([^/]+)\/void$/.exec(path);
  if (voiding) {
    if (method !== 'POST') return fail(405, 'method not allowed', { allow: 'POST' });
    if (!ID.test(voiding[1])) return fail(404, 'no such match');
    return asAdmin(request, env, async () => {
      // `{ reason }` voids the match: it counts in no rating and no ladder, and shows as void. `{ reason: null }` stands it again.
      const body = await readLimitedJson(request, 4096) as { reason?: unknown };
      const reason = body?.reason === null ? null : typeof body?.reason === 'string' && body.reason.trim() ? `Void: ${body.reason.trim().replace(/^void:\s*/i, '').slice(0, 200)}` : undefined;
      if (reason === undefined) return fail(400, 'reason: why the match is void (text), or null to stand it again');
      const done = await env.DB.prepare('UPDATE matches SET void_reason = ? WHERE id = ?').bind(reason, voiding[1]).run();
      return done.meta.changes ? json({ id: voiding[1], void: reason }) : fail(404, 'no such match');
    });
  }
  const halt = /^\/api\/admin\/matches\/([^/]+)\/stop$/.exec(path);
  if (halt) {
    if (method !== 'POST') return fail(405, 'method not allowed', { allow: 'POST' });
    if (!ID.test(halt[1])) return fail(404, 'no such match');
    return asAdmin(request, env, () => stopMatch(env, halt[1]));
  }
  const again = /^\/api\/admin\/matches\/([^/]+)\/video$/.exec(path);
  if (again) {
    if (method !== 'POST') return fail(405, 'method not allowed', { allow: 'POST' });
    if (!ID.test(again[1])) return fail(404, 'no such match');
    return asAdmin(request, env, async () => {
      const row = await rowOf(env, again[1]);
      if (!row) return fail(404, 'no such match');
      if (row.status !== 'done' || !row.shots_key) return fail(409, 'only a finished match with a commentary can have a video');
      const queued = await env.STUDIO.get(env.STUDIO.idFromName(row.id)).rerender(row.id, row.shots_key);
      return queued ? json({ ok: true }, 202) : fail(409, 'the commentary is being voiced or its video made: wait for that to finish');
    });
  }
  const remake = /^\/api\/admin\/matches\/([^/]+)\/poster$/.exec(path);
  if (remake) {
    if (method !== 'POST') return fail(405, 'method not allowed', { allow: 'POST' });
    if (!ID.test(remake[1])) return fail(404, 'no such match');
    return asAdmin(request, env, async () => {
      const row = await rowOf(env, remake[1]);
      if (!row) return fail(404, 'no such match');
      if (row.status !== 'done' || !row.replay_key) return fail(409, 'only a finished match with a replay can have a poster');
      await makePoster(env, row.id);
      return json({ ok: true }, 202);
    });
  }
  if (path === '/api/ratings' || path.startsWith('/api/ratings/')) return ratingsApi(request, env, path);
  if (path === '/api/models/fleet') return method === 'GET' ? fleet(env, new URL(request.url).searchParams.get('name') ?? '') : fail(405, 'method not allowed');
  if (path === '/api/players' || path === '/api/admin/players' || path.startsWith('/api/admin/players/')) return playersApi(request, env, path);
  if (path === '/api/fixtures' || path === '/api/admin/fixtures' || path.startsWith('/api/admin/fixtures/')) return fixturesApi(request, env, path);
  if (path === '/api/tournaments' || path.startsWith('/api/tournaments/') || path === '/api/admin/tournaments' || path.startsWith('/api/admin/tournaments/')) return tournamentsApi(request, env, path);
  if (path === '/api/series' || path.startsWith('/api/series/') || path === ADMIN_SERIES_PATH || path.startsWith(`${ADMIN_SERIES_PATH}/`)) return seriesApi(request, env, path);
  if (path === '/api/oembed') return method === 'GET' ? oembed(env, request) : fail(405, 'method not allowed', { allow: 'GET' });
  const clip = /^\/api\/matches\/([^/]+)\/voice\/([^/]+)$/.exec(path);
  if (clip && method === 'GET') return ID.test(clip[1]) ? voiceClip(request, env, clip[1], clip[2]) : fail(404, 'no such match');
  const codeAsk = /^\/api\/matches\/([^/]+)\/(code|diff)\/(\d{1,2})$/.exec(path);
  if (codeAsk) return !ID.test(codeAsk[1]) ? fail(404, 'no such match') : method !== 'GET' ? fail(405, 'method not allowed') : (codeAsk[2] === 'code' ? code : diff)(request, env, codeAsk[1], Number(codeAsk[3]));
  const match = /^\/api\/matches\/([^/]+)(\/[a-z]+)?$/.exec(path);
  if (!match) return fail(404, 'not found');
  const [, id, action] = match;
  if (!ID.test(id)) return fail(404, 'no such match');
  if (action === undefined && method === 'GET') return getMatch(env, id);
  if (action === '/live' && method === 'GET') return live(request, env, id);
  if (action === '/replay' && method === 'GET') return replay(env, id);
  if ((action === '/notes' || action === '/shots') && method === 'GET') return commentaryFile(env, id, action === '/notes' ? 'notes' : 'shots');
  if (action === '/stop') return fail(410, `only the admin stops a match, at ${adminStopPath(id)} (behind a Cloudflare Access sign-in)`);
  // Link-preview fetchers ask some files with HEAD first (size and type): the poster and the video answer it.
  if (action === '/video' && (method === 'GET' || method === 'HEAD')) return headless(method, await video(request, env, id));
  if (action === '/subtitles' && method === 'GET') return subtitles(request, env, id);
  if (action === '/poster' && (method === 'GET' || method === 'HEAD')) return headless(method, await poster(request, env, id));
  if (action === '/ratings' && method === 'GET') return matchRatings(env, id);
  if (action === '/agents' && method === 'GET') return agents(env, id);
  if (action === undefined || ['/live', '/replay', '/notes', '/shots', '/ratings', '/video', '/subtitles', '/poster', '/agents'].includes(action)) return fail(405, 'method not allowed');
  return fail(404, 'not found');
}

/** `POST /api/admin/matches/:id/commentary` (the admin only): a commentary on a finished match, body as a match
 *  request's `commentary`. `GET` there says how the latest one stands. Answers 202 once the runner has it. */
async function afterword(request: Request, env: Env, id: string): Promise<Response> {
  const job = env.JOBS.get(env.JOBS.idFromName(id));
  if (request.method === 'GET') { const s = await job.status(); return s ? json(s) : fail(404, 'no commentary has been asked for on this match afterwards'); }
  const limits = limitsOf(env);
  const c = validateCommentary(await readLimitedJson(request, limits.maxBodyBytes), limits);
  const started = await startAfterword(env, id, c);
  if (!started.ok) return fail(started.status, started.error);
  return json({ ok: true, model: c.model }, 202);
}


/** The pages: see routes.ts for which built file answers which address. */
async function page(request: Request, env: Env, path: string): Promise<Response> {
  if (!env.ASSETS) return fail(404, 'not found');
  if (request.method !== 'GET' && request.method !== 'HEAD') return env.ASSETS.fetch(request);
  const url = new URL(request.url);
  const moved = movedTo(path, url.searchParams);
  if (moved) return Response.redirect(new URL(moved, url).href, 301);
  // The assets serve index.html at `/` (and redirect `/index.html` there), home.html at `/home`, and the other
  // pages under their own names (`/matches`, `/new`).
  const to = pagePath(path, url.searchParams, env.WATCH_PAGE ?? '/', env.HOME_PAGE ?? '/home');
  const asked = new URL(request.url);
  if (to === path) return withMeta(env, asked, await env.ASSETS.fetch(request));
  url.pathname = to;
  return withMeta(env, asked, await env.ASSETS.fetch(new Request(url, request)));
}

/** Whether a match would begin with a setup or update turn for at least one of its dev-box players. */
const needsTurn = (env: Env) => async (match: Pick<MatchRequest, 'factions'>): Promise<boolean> =>
  (await Promise.all(match.factions.filter((f) => f.adapter === 'devbox' && f.model).map((f) => turnBeforeMatch(env, f.model!)))).some((t) => t !== null);

/** One cron run: start the fixtures that are due, and, while slots are free, those coming up within the longest
 *  setup or update turn whose players need one (Nick, 2026-12-17): their turns are done by their time, and the match
 *  itself waits until then. `turns` stands in for the boxes' answer in tests. */
export async function runFixtures(env: Env, now = Date.now(), turns: EarlyStart['needsTurn'] = needsTurn(env)): ReturnType<typeof runDueFixtures> {
  const limits = limitsOf(env);
  return runDueFixtures(env, now, async (match, isPublic, tournamentGame, startAt) => {
    // Running matches, the ones started earlier in this run among them; the fixtures queued ahead are runDueFixtures' to keep in order.
    const clash = await findClash(env, limits, match, Date.now());
    if (clash) return { ok: false, status: 409, error: clashMessage(clash), busy: true };
    return startMatch(env, limits, match, isPublic, Date.now(), tournamentGame ?? null, startAt);
  }, { lead: beforeMatchMs(), needsTurn: turns });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url), path = url.pathname;
    // One address for the site: 301 for pages, 308 (method and body kept) for the rest.
    const moved = canonicalUrl(url, env.CANONICAL_ORIGIN);
    if (moved) return Response.redirect(moved, request.method === 'GET' || request.method === 'HEAD' ? 301 : 308);
    try {
      if (path === '/api' || path.startsWith('/api/')) return await api(request, env, path);
      // Every player's repository, read-only to anyone: `git clone https://orewars.ai/git/<repo>.git` (see /data).
      if (path.startsWith(PUBLIC_GIT_PREFIX)) {
        const artifacts = env.ARTIFACTS;
        if (!artifacts) return fail(503, 'repositories are not set up on this server');
        return await publicGitFetch(request, (repo) => artifacts.get(repo));
      }
      return await page(request, env, path);
    } catch (e) {
      if (e instanceof BadRequest) return fail(e.status, e.message);
      console.error(`${request.method} ${path}: ${e instanceof Error ? e.message : String(e)}`); // never the request: it may carry keys
      return fail(500, 'something went wrong');
    }
  },
  async queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    await consumeRenders(batch as MessageBatch<RenderJob>, env, RENDER_LIFE_S * 1000 + 10 * 60_000);
  },
  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    // Tournaments first: a game queued now is a fixture the run below starts.
    try {
      const ran = await runTournaments(env, Date.now(), beforeMatchMs()); // games queued ahead, for turns started early
      if (ran.queued.length || ran.finished.length) console.log(`tournaments: queued ${ran.queued.length}, finished ${ran.finished.length}`);
    } catch (e) {
      console.error(`tournaments: ${e instanceof Error ? e.message : String(e)}`);
    }
    try {
      const read = await moderateFinished(env);
      if (read.listed.length || read.refused.length) console.log(`moderation: listed ${read.listed.length}, not listed ${read.refused.length}`);
    } catch (e) {
      console.error(`moderation: ${e instanceof Error ? e.message : String(e)}`);
    }
    try {
      const ran = await runFixtures(env);
      if (ran.started.length || ran.failed.length || ran.waiting) console.log(`fixtures: started ${ran.started.length}${ran.early ? ` (${ran.early.length} early, for setup or update turns)` : ''}, failed ${ran.failed.length}, waiting ${ran.waiting}`);
    } catch (e) {
      console.error(`fixtures: ${e instanceof Error ? e.message : String(e)}`);
    }
  },
} satisfies ExportedHandler<Env>;
