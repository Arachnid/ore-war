// Scheduled matches: the admin API that queues and cancels them, the public list of those to come, and the cron
// run that starts the ones that are due. A fixture is a validated match request and a time; when it is due it is
// started exactly as `POST /api/matches` starts one, without the per-address rate limit.
import { type ApiError, type Fixture, type FixtureStatus, type FixturesPage } from '../../src/server/api';
import type { MatchRequest } from '../../src/server/protocol';
import { freshMap } from '../../src/server/map-pick';
import { accessGate } from './admin';
import { fixtureTournaments } from './tournaments';
import { clashMessage, findClash } from './busy';
import { limitsOf, type Env } from './env';
import { MATCH_ID } from './routes';
import { BadRequest, readLimitedJson, validateCreate } from './validate';

type Request_ = MatchRequest & { seed: number; spendCapUsd: number };
/** How the Worker starts a match: the id on success; otherwise the status and words `POST /api/matches` would answer. */
export type StartMatch = (match: Request_, isPublic: boolean, tournamentGame?: string | null) => Promise<{ ok: true; id: string } | { ok: false; status: number; error: string; busy?: boolean }>;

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
  // A model has one dev box: refused, not moved, when it is booked then (the admin picks the time; say what is in the way).
  const clash = await findClash(env, limits, valid, runAt);
  if (clash) return fail(409, clashMessage(clash));
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  // Counted and added in one statement, so two requests cannot both take the last place.
  const added = await env.DB.prepare(
    `INSERT INTO fixtures (id, created, run_at, status, request, public)
     SELECT ?1, ?2, ?3, 'scheduled', ?4, ?5 WHERE (SELECT COUNT(*) FROM fixtures WHERE status = 'scheduled') < ?6`,
  ).bind(id, now, runAt, JSON.stringify(valid), isPublic ? 1 : 0, MAX_SCHEDULED).run();
  if (added.meta.changes !== 1) return fail(409, `there are already ${MAX_SCHEDULED} matches scheduled`);
  return json(fixtureOf((await env.DB.prepare('SELECT * FROM fixtures WHERE id = ?').bind(id).first<Row>())!), 201);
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

/** Starts the fixtures that are due, oldest first, a few per run. One that finds the server full waits for the
 *  next run, and so do those after it; one whose model is still in another match waits alone; one that cannot start is marked failed with the reason. Returns what it did, for the log and the tests. */
export async function runDueFixtures(env: Env, now: number, start: StartMatch): Promise<{ started: string[]; failed: string[]; waiting: number }> {
  const out = { started: [] as string[], failed: [] as string[], waiting: 0 };
  // A run that died between taking a fixture and starting it leaves it 'starting': say so rather than start it late or twice.
  await env.DB.prepare("UPDATE fixtures SET status = 'failed', error = 'the start was interrupted' WHERE status = 'starting' AND claimed < ?").bind(now - CLAIM_STALE_MS).run();
  const due = (await env.DB.prepare("SELECT * FROM fixtures WHERE status = 'scheduled' AND run_at <= ? ORDER BY run_at, id LIMIT ?").bind(now, PER_RUN).all<Row>()).results;
  for (let i = 0; i < due.length; i++) {
    const row = due[i];
    const taken = await env.DB.prepare("UPDATE fixtures SET status = 'starting', claimed = ? WHERE id = ? AND status = 'scheduled'").bind(now, row.id).run();
    if (taken.meta.changes !== 1) continue; // cancelled, or another run has it
    let result: Awaited<ReturnType<StartMatch>>;
    try {
      // Checked again: the limits may have changed since it was scheduled.
      // A fixture on "random-2p" plays a random map picked now, with a seed of its own.
      const asked = JSON.parse(row.request) as Request_;
      const { request, isPublic } = validateCreate({ ...asked, map: freshMap(asked.map), public: row.public === 1 }, limitsOf(env));
      result = await start(request, isPublic, row.tournament_game ?? null);
    } catch (e) {
      result = { ok: false, status: e instanceof BadRequest ? 400 : 500, error: e instanceof BadRequest ? e.message : 'the match could not be started' };
    }
    if (result.ok) {
      await env.DB.prepare("UPDATE fixtures SET status = 'started', match_id = ? WHERE id = ?").bind(result.id, row.id).run();
      out.started.push(row.id);
    } else if (result.busy) {
      // A player is still in a match that ran late: this one waits for it, and those after it go ahead.
      await env.DB.prepare("UPDATE fixtures SET status = 'scheduled', claimed = NULL WHERE id = ?").bind(row.id).run();
      out.waiting++;
    } else if (result.status === 503) {
      // No free slot: it, and those after it, wait their turn.
      await env.DB.prepare("UPDATE fixtures SET status = 'scheduled', claimed = NULL WHERE id = ?").bind(row.id).run();
      out.waiting += due.length - i;
      break;
    } else {
      await env.DB.prepare("UPDATE fixtures SET status = 'failed', error = ? WHERE id = ?").bind(result.error.slice(0, 300), row.id).run();
      out.failed.push(row.id);
    }
  }
  return out;
}
