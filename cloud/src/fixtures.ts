// Scheduled matches: the admin API that queues and cancels them, the public list of those to come, and the cron
// run that starts the ones that are due. A fixture is a validated match request and a time; when it is due it is
// started exactly as `POST /api/matches` starts one, without the per-address rate limit.
import { type ApiError, type Fixture, type FixtureStatus, type FixturesPage } from '../../src/server/api';
import type { MatchRequest } from '../../src/server/protocol';
import { freshMap } from '../../src/server/map-pick';
import { accessGate } from './admin';
import { fixtureTournaments } from './tournaments';
import { clashMessage, playersOf } from './busy';
import { limitsOf, type Env } from './env';
import { MATCH_ID } from './routes';
import { BadRequest, readLimitedJson, validateCreate } from './validate';

type Request_ = MatchRequest & { seed: number; spendCapUsd: number };
/** How the Worker starts a match: the id on success; otherwise the status and words `POST /api/matches` would answer.
 *  `startAt`: a fixture started early, whose match itself waits for its time (MatchRequest.startAt). */
export type StartMatch = (match: Request_, isPublic: boolean, tournamentGame?: string | null, startAt?: number) => Promise<{ ok: true; id: string } | { ok: false; status: number; error: string; busy?: boolean }>;

interface Row {
  id: string; created: number; run_at: number; status: FixtureStatus; request: string; public: number;
  claimed: number | null; match_id: string | null; error: string | null; tournament_game?: string | null;
}

/** The most fixtures that may wait at once, how far ahead one may be set, and how many one cron run starts. */
export const MAX_SCHEDULED = 200;
export const MAX_AHEAD_MS = 90 * 86_400_000;
const PER_RUN = 4;
/** A fixture taken by a cron run that never finished starting it is failed after this long. */
const CLAIM_STALE_MS = 600_000;
const RECENT = 30;

const json = (body: unknown, status = 200): Response => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const fail = (status: number, error: string, headers: Record<string, string> = {}): Response =>
  Response.json({ error } satisfies ApiError, { status, headers: { 'cache-control': 'no-store', ...headers } });

function fixtureOf(row: Row, games: Map<string, { name: string; path: string; label: string }> = new Map()): Fixture {
  const match = JSON.parse(row.request) as Request_;
  return {
    id: row.id, created: row.created, runAt: row.run_at, status: row.status, map: match.map, tickCap: match.rules?.tickCap ?? null,
    factions: match.factions.map((f) => ({ name: f.name, adapter: f.adapter, model: f.model ?? null })),
    commentary: match.commentary?.model ?? null, public: row.public === 1, matchId: row.match_id, error: row.error,
    tournament: row.tournament_game ? games.get(row.tournament_game) ?? null : null,
  };
}

const upcoming = (env: Env) => env.DB.prepare("SELECT * FROM fixtures WHERE status IN ('scheduled', 'starting') ORDER BY run_at, id LIMIT ?").bind(MAX_SCHEDULED).all<Row>();

async function schedule(request: Request, env: Env): Promise<Response> {
  const limits = limitsOf(env);
  const body = await readLimitedJson(request, limits.maxBodyBytes);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new BadRequest('the body must be a JSON object');
  const { runAt, match, ...rest } = body as Record<string, unknown>;
  const extra = Object.keys(rest)[0];
  if (extra !== undefined) throw new BadRequest(`fixture: unknown field "${extra.slice(0, 40)}"`);
  const now = Date.now();
  if (typeof runAt !== 'number' || !Number.isSafeInteger(runAt)) throw new BadRequest('runAt: must be a time in milliseconds since 1970');
  if (runAt > now + MAX_AHEAD_MS) throw new BadRequest('runAt: at most 90 days ahead');
  if (typeof match !== 'object' || match === null || Array.isArray(match)) throw new BadRequest('match: the match to play, as POST /api/matches takes it');
  const { request: valid, isPublic } = validateCreate(match, limits);
  // A model has one dev box: a fixture whose model is busy when it falls due waits its turn (runDueFixtures).
  const fixture = await enqueue(env, valid, isPublic, runAt, now);
  return fixture ? json(fixture, 201) : fail(409, `there are already ${MAX_SCHEDULED} matches scheduled`);
}

/** Adds a fixture; null when the queue is full. Also how a match started now whose model is busy is queued. */
export async function enqueue(env: Env, valid: Request_, isPublic: boolean, runAt: number, now = Date.now(), waiting: string | null = null): Promise<Fixture | null> {
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  // Counted and added in one statement, so two requests cannot both take the last place.
  const added = await env.DB.prepare(
    `INSERT INTO fixtures (id, created, run_at, status, request, public, error)
     SELECT ?1, ?2, ?3, 'scheduled', ?4, ?5, ?7 WHERE (SELECT COUNT(*) FROM fixtures WHERE status = 'scheduled') < ?6`,
  ).bind(id, now, runAt, JSON.stringify(valid), isPublic ? 1 : 0, MAX_SCHEDULED, waiting).run();
  if (added.meta.changes !== 1) return null;
  return fixtureOf((await env.DB.prepare('SELECT * FROM fixtures WHERE id = ?').bind(id).first<Row>())!);
}

async function cancel(env: Env, id: string): Promise<Response> {
  if (!MATCH_ID.test(id)) return fail(404, 'no such fixture');
  const game = await env.DB.prepare('SELECT tournament_game FROM fixtures WHERE id = ?').bind(id).first<{ tournament_game: string | null }>();
  if (game?.tournament_game) return fail(409, 'this fixture plays a tournament game: pause, withdraw from or cancel the tournament instead');
  const done = await env.DB.prepare("UPDATE fixtures SET status = 'cancelled' WHERE id = ? AND status = 'scheduled'").bind(id).run();
  if (done.meta.changes === 1) return new Response(null, { status: 204 });
  const row = await env.DB.prepare('SELECT status FROM fixtures WHERE id = ?').bind(id).first<{ status: FixtureStatus }>();
  return row ? fail(409, `this fixture is ${row.status}, not scheduled`) : fail(404, 'no such fixture');
}

/** `/api/fixtures` and everything under `/api/admin/fixtures`. */
export async function fixturesApi(request: Request, env: Env, path: string): Promise<Response> {
  const method = request.method;
  if (path === '/api/fixtures') {
    if (method !== 'GET') return fail(405, 'method not allowed', { allow: 'GET' });
    const rows = (await upcoming(env)).results.filter((r) => r.public === 1);
    const games = await fixtureTournaments(env, rows.map((r) => r.tournament_game).filter((x): x is string => !!x));
    const page: FixturesPage = { fixtures: rows.map((r) => fixtureOf(r, games)) };
    return json(page);
  }
  const admin = await accessGate(request, env);
  if ('status' in admin) return fail(admin.status, admin.error);
  if (path === '/api/admin/fixtures') {
    if (method === 'POST') return schedule(request, env);
    if (method !== 'GET') return fail(405, 'method not allowed', { allow: 'GET, POST' });
    const past = await env.DB.prepare("SELECT * FROM fixtures WHERE status NOT IN ('scheduled', 'starting') ORDER BY run_at DESC, id DESC LIMIT ?").bind(RECENT).all<Row>();
    const rows = [...(await upcoming(env)).results, ...past.results];
    const games = await fixtureTournaments(env, rows.map((r) => r.tournament_game).filter((x): x is string => !!x));
    const page: FixturesPage = { fixtures: rows.map((r) => fixtureOf(r, games)) };
    return json(page);
  }
  const one = /^\/api\/admin\/fixtures\/([^/]+)$/.exec(path);
  if (!one) return fail(404, 'not found');
  if (method !== 'DELETE') return fail(405, 'method not allowed', { allow: 'DELETE' });
  return cancel(env, one[1]);
}

/** How the cron starts fixtures early (Nick, 2026-12-17): `lead`, how long before its time a fixture may start, so its
 *  players' setup or update turns are done by then (the longest such turn); `needsTurn`, whether a match would begin
 *  with such a turn for at least one of its players. Without them none starts early. */
export interface EarlyStart { lead: number; needsTurn: (match: Request_) => Promise<boolean> }

/** Starts the fixtures that are due, oldest first, a few per run. One that finds the server full waits for the
 *  next run, and so do those after it. One whose model is still in another match waits, and so does every later one
 *  that shares a model with a waiting one: each model plays its matches in the order they were due (first come, first
 *  served), and the others go ahead. A waiting fixture keeps what it waits for in `error`. One that cannot start is
 *  marked failed with the reason.
 *
 *  Then, while slots are free, a fixture due within `early.lead` whose players need a setup or update turn starts now:
 *  the turns run at once and the match itself waits in prep for its time. Only when its players are free and no
 *  fixture before it shares one of them, so none jumps a model's queue. Returns what it did, for the log and the tests. */
export async function runDueFixtures(env: Env, now: number, start: StartMatch, early?: EarlyStart): Promise<{ started: string[]; failed: string[]; waiting: number; early?: string[] }> {
  const out = { started: [] as string[], failed: [] as string[], waiting: 0 } as { started: string[]; failed: string[]; waiting: number; early?: string[] };
  // A run that died between taking a fixture and starting it leaves it 'starting': say so rather than start it late or twice.
  await env.DB.prepare("UPDATE fixtures SET status = 'failed', error = 'the start was interrupted' WHERE status = 'starting' AND claimed < ?").bind(now - CLAIM_STALE_MS).run();
  // All that are due, so a queue of waiting ones cannot hide those behind it; at most PER_RUN start. And those that may start early, after them.
  const until = now + Math.max(0, early?.lead ?? 0);
  const rows = (await env.DB.prepare("SELECT * FROM fixtures WHERE status = 'scheduled' AND run_at <= ? ORDER BY run_at, id LIMIT ?").bind(until, MAX_SCHEDULED).all<Row>()).results;
  const dueCount = rows.filter((r) => r.run_at <= now).length;
  /** Players (by repository name) with a fixture waiting for them in this run, and that fixture. */
  const queued = new Map<string, { id: string; model: string }>();
  const hold = (row: Row): void => {
    for (const [name, model] of playersOf((JSON.parse(row.request) as Request_).factions)) if (!queued.has(name)) queued.set(name, { id: row.id, model });
  };
  const wait = async (row: Row, why: string): Promise<void> => {
    await env.DB.prepare("UPDATE fixtures SET status = 'scheduled', claimed = NULL, error = ? WHERE id = ?").bind(why.slice(0, 300), row.id).run();
    hold(row);
    out.waiting++;
  };
  let tried = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const soon = row.run_at > now; // not due yet: it may start early
    const ahead = [...playersOf((JSON.parse(row.request) as Request_).factions).keys()].map((name) => queued.get(name)).find(Boolean);
    if (ahead) {
      hold(row);
      if (soon) continue; // not due, so not waiting: it is simply not started early
      const why = `waiting behind fixture ${ahead.id}, queued earlier for ${ahead.model}; one model plays one match at a time`;
      if (row.error !== why) await env.DB.prepare("UPDATE fixtures SET error = ? WHERE id = ? AND status = 'scheduled'").bind(why, row.id).run();
      out.waiting++;
      continue;
    }
    if (tried >= PER_RUN) { if (soon) hold(row); else out.waiting++; continue; }
    if (soon) {
      // Early only for a match that begins with a turn; one that does not keeps its players for its own time.
      const asked = JSON.parse(row.request) as Request_;
      const needed = playersOf(asked.factions).size > 0 && await early!.needsTurn(asked).catch(() => false);
      if (!needed) { hold(row); continue; }
    }
    tried++;
    const taken = await env.DB.prepare("UPDATE fixtures SET status = 'starting', claimed = ? WHERE id = ? AND status = 'scheduled'").bind(now, row.id).run();
    if (taken.meta.changes !== 1) continue; // cancelled, or another run has it
    let result: Awaited<ReturnType<StartMatch>>;
    try {
      // Checked again: the limits may have changed since it was scheduled.
      // A fixture on "random-2p" plays a random map picked now, with a seed of its own.
      const asked = JSON.parse(row.request) as Request_;
      const { request, isPublic } = validateCreate({ ...asked, map: freshMap(asked.map), public: row.public === 1 }, limitsOf(env));
      result = await start(request, isPublic, row.tournament_game ?? null, soon ? row.run_at : undefined);
    } catch (e) {
      result = { ok: false, status: e instanceof BadRequest ? 400 : 500, error: e instanceof BadRequest ? e.message : 'the match could not be started' };
    }
    if (result.ok) {
      await env.DB.prepare("UPDATE fixtures SET status = 'started', match_id = ?, error = NULL WHERE id = ?").bind(result.id, row.id).run();
      out.started.push(row.id);
      if (soon) (out.early ??= []).push(row.id);
      // Its players are taken: later fixtures of theirs wait for the next run, whatever the match rows say yet.
      hold(row);
    } else if (soon && (result.busy || result.status === 503)) {
      // Not due yet: it stays as it was, and is tried again at the next run or when it falls due.
      await env.DB.prepare("UPDATE fixtures SET status = 'scheduled', claimed = NULL WHERE id = ?").bind(row.id).run();
      hold(row);
      if (result.status === 503) break;
    } else if (result.busy) {
      // A player is still in another match: this one waits for it, and so do later ones that share a model with it.
      await wait(row, result.error);
    } else if (result.status === 503) {
      // No free slot: it, and those after it, wait their turn; none starts early.
      await env.DB.prepare("UPDATE fixtures SET status = 'scheduled', claimed = NULL WHERE id = ?").bind(row.id).run();
      out.waiting += Math.max(0, dueCount - i);
      break;
    } else {
      await env.DB.prepare("UPDATE fixtures SET status = 'failed', error = ? WHERE id = ?").bind(result.error.slice(0, 300), row.id).run();
      out.failed.push(row.id);
    }
  }
  return out;
}
