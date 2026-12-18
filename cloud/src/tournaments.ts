// Tournaments on the site: the public and admin API, and the cron run that plays them. The format and the pure logic
// (standings, pairings, places, expected times) are src/server/tournament.ts; this file keeps them in D1
// (migration 0017) and plays each game as a fixture (fixtures.ts), one at a time as the schedule settings allow, so
// a game waits while one of its models is busy exactly as any fixture does (busy.ts).
import {
  ADMIN_TOURNAMENTS_PATH, TOURNAMENTS_PATH, type ApiError, type CreateTournamentBody, type EarlierMatch, type EarlierPage, type MatchStatus,
  type MatchTournamentPage, type ModelTournamentsPage, type TournamentSeries, type TournamentView, type TournamentsPage,
} from '../../src/server/api';
import type { MatchRequest } from '../../src/server/protocol';
import type { TournamentContext } from '../../src/commentary/form';
import {
  HHMM, MONTH_KEY, PLAYOFF_SIZES, SERIES_SLUG, advance, commentaryFor, matchContext, monthOf, nextStart, slugOf, stageLabel, startable, tournamentName,
  type CommentaryPlan, type Game, type GameStatus, type PlayoffSize, type ScheduleSettings, type Stage, type Tournament, type TournamentConfig, type TournamentStatus, type Withdrawal,
} from '../../src/server/tournament';
import { fittingCap } from '../../src/harness/estimate';
import { labelsFor, matchEntry, modelEntry, summaryOf, viewOf, type MatchFacts } from '../../src/server/tournament-view';
import { tournamentPagePath } from '../../src/pages';
import { accessGate } from './admin';
import { limitsOf, type Env } from './env';
import { MAX_AHEAD_MS } from './fixtures';
import { MATCH_ID } from './routes';
import { BadRequest, readLimitedJson, validateCreate } from './validate';

interface TRow { id: string; series: string; month: string; status: TournamentStatus; start_at: number; created: number; config: string; withdrawn: string; winner: string | null; finished: number | null }
interface GRow { id: string; tournament: string; stage: Stage; round: number; slot: number; a: string; b: string | null; status: GameStatus; winner: string | null; match_id: string | null; fixture_id: string | null; replay_of: string | null; started: number | null; note: string | null; created: number }
interface SRow { slug: string; name: string; description: string | null; created: number }
interface MRow { id: string; status: 'running' | 'done' | 'failed'; finished: number | null; map: string; factions: string; void_reason: string | null; tally: string | null; shots_key: string | null; tagline: string | null; auto_tagline: string | null; public: number }

/** The most entrants, rounds and earlier matches a tournament may have. */
export const LIMITS = { entrants: 32, rounds: 9, earlier: 100, concurrent: 4, gapMinutes: 24 * 60, seriesName: 60, description: 200 } as const;
/** How long a match is taken to last when expected times are worked out (most take 40-120 minutes). */

const json = (body: unknown, status = 200): Response => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const fail = (status: number, error: string, headers: Record<string, string> = {}): Response =>
  Response.json({ error } satisfies ApiError, { status, headers: { 'cache-control': 'no-store', ...headers } });
const newId = (): string => crypto.randomUUID().replace(/-/g, '').slice(0, 16);

const gameOf = (r: GRow): Game => ({ id: r.id, stage: r.stage, round: r.round, slot: r.slot, a: r.a, b: r.b, status: r.status, winner: r.winner, matchId: r.match_id, fixtureId: r.fixture_id, replayOf: r.replay_of, started: r.started, note: r.note });
function tournamentOf(r: TRow, series: SRow | undefined, games: GRow[]): Tournament {
  return {
    id: r.id, series: { slug: r.series, name: series?.name ?? r.series, description: series?.description ?? null }, month: r.month,
    name: tournamentName(series?.name ?? r.series, r.month), status: r.status, startAt: r.start_at, created: r.created,
    config: JSON.parse(r.config) as TournamentConfig, withdrawn: JSON.parse(r.withdrawn) as Withdrawal[],
    games: games.filter((g) => g.tournament === r.id).sort((x, y) => x.created - y.created || x.round - y.round || x.slot - y.slot).map(gameOf),
    winner: r.winner, finished: r.finished,
  };
}

/** Tournaments, with their series and games: those named by `where` (an SQL condition on `tournaments`). */
async function load(env: Env, where = '1 = 1', ...binds: unknown[]): Promise<Tournament[]> {
  const rows = (await env.DB.prepare(`SELECT * FROM tournaments WHERE ${where} ORDER BY start_at DESC, id`).bind(...binds).all<TRow>()).results;
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const games = (await env.DB.prepare(`SELECT * FROM tournament_games WHERE tournament IN (${ids.map(() => '?').join(', ')})`).bind(...ids).all<GRow>()).results;
  const series = new Map((await env.DB.prepare('SELECT * FROM tournament_series').all<SRow>()).results.map((s) => [s.slug, s]));
  return rows.map((r) => tournamentOf(r, series.get(r.series), games));
}

/** The matches of these tournaments' games, by id. */
async function matchesOf(env: Env, ts: Tournament[]): Promise<Map<string, MRow>> {
  const ids = [...new Set(ts.flatMap((t) => t.games.map((g) => g.matchId)).filter((x): x is string => !!x))];
  const out = new Map<string, MRow>();
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const rows = (await env.DB.prepare(`SELECT id, status, finished, map, factions, void_reason, tally, shots_key, tagline, auto_tagline, public FROM matches WHERE id IN (${part.map(() => '?').join(', ')})`).bind(...part).all<MRow>()).results;
    for (const r of rows) out.set(r.id, r);
  }
  return out;
}
const factionsOf = (m: MRow): { model: string | null; place: number | null }[] => JSON.parse(m.factions) as { model: string | null; place: number | null }[];
/** Per match, the value each model took (destroyed + captured), from the match's tally. */
function valuesOf(matches: Map<string, MRow>): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const m of matches.values()) {
    if (!m.tally) continue;
    const t = JSON.parse(m.tally) as { destroyed: number[]; captured: number[] };
    out.set(m.id, new Map(factionsOf(m).map((f, i) => [f.model ?? '', (t.destroyed[i] ?? 0) + (t.captured[i] ?? 0)])));
  }
  return out;
}
/** A finished match's winning model, null for a draw. */
function winnerOf(m: MRow): string | null {
  const f = factionsOf(m), best = f.filter((x) => x.place === 0);
  return best.length === 1 ? best[0].model : null;
}
/** Each model's label: its player's, else (a model no longer listed) the faction name it played under. */
async function labelsOf(env: Env, matches: Map<string, MRow> = new Map()): Promise<Map<string, string>> {
  const labels = new Map((await env.DB.prepare('SELECT model, label FROM players').all<{ model: string; label: string }>()).results.map((p) => [p.model, p.label]));
  for (const m of matches.values()) {
    for (const f of JSON.parse(m.factions) as { model?: string | null; name?: string }[]) if (f.model && f.name && !labels.has(f.model)) labels.set(f.model, f.name);
  }
  return labels;
}

const matchesAndLabels = async (env: Env, ts: Tournament[]): Promise<[Map<string, MRow>, Map<string, string>]> => {
  const matches = await matchesOf(env, ts);
  return [matches, await labelsOf(env, matches)];
};

/** What each game's match shows on the pages. */
function factsOf(matches: Map<string, MRow>): MatchFacts {
  return new Map([...matches].map(([id, m]) => [id, { status: (m.status === 'running' ? 'running' : m.status) as MatchStatus, commentary: !!m.shots_key, tagline: m.tagline ?? m.auto_tagline ?? null, void: m.void_reason }]));
}
const viewWith = (t: Tournament, now: number, matches: Map<string, MRow>, labels: Map<string, string>): TournamentView => viewOf(t, now, valuesOf(matches), factsOf(matches), labels);

// ---- Making one -------------------------------------------------------------------------------------------------

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
function onlyKeys(v: Record<string, unknown>, keys: readonly string[], where: string): void {
  const extra = Object.keys(v).find((k) => !keys.includes(k));
  if (extra !== undefined) throw new BadRequest(`${where}: unknown field "${extra.slice(0, 40)}"`);
}
const whole = (v: unknown, where: string, lo: number, hi: number): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi) throw new BadRequest(`${where}: must be a whole number from ${lo} to ${hi}`);
  return v;
};
const text = (v: unknown, where: string, max: number): string => {
  if (typeof v !== 'string' || !v.trim() || v.length > max || /[\u0000-\u001f\u007f]/.test(v)) throw new BadRequest(`${where}: must be text of 1 to ${max} characters`);
  return v.trim();
};

function scheduleOf(v: unknown): ScheduleSettings {
  if (!isObject(v)) throw new BadRequest('schedule: must be an object');
  onlyKeys(v, ['concurrent', 'gapMinutes', 'window', 'timeZone'], 'schedule');
  const timeZone = v.timeZone === undefined ? 'Europe/London' : text(v.timeZone, 'schedule.timeZone', 60);
  try { new Intl.DateTimeFormat('en-GB', { timeZone }); } catch { throw new BadRequest('schedule.timeZone: not a time zone'); }
  let window: ScheduleSettings['window'] = null;
  if (v.window !== null && v.window !== undefined) {
    if (!isObject(v.window) || typeof v.window.from !== 'string' || typeof v.window.to !== 'string' || !HHMM.test(v.window.from) || !HHMM.test(v.window.to) || v.window.from === v.window.to) {
      throw new BadRequest('schedule.window: must be null or { from, to } as two different times like "08:00"');
    }
    window = { from: v.window.from, to: v.window.to };
  }
  return { concurrent: whole(v.concurrent, 'schedule.concurrent', 1, LIMITS.concurrent), gapMinutes: whole(v.gapMinutes, 'schedule.gapMinutes', 0, LIMITS.gapMinutes), window, timeZone };
}

/** The match request a game is played with: the players' own dev boxes, named by their labels. */
function requestFor(t: Pick<Tournament, 'config'>, g: Pick<Game, 'a' | 'b' | 'stage'>, labels: Map<string, string>, env: Env): MatchRequest & { seed: number; spendCapUsd: number } {
  const limits = limitsOf(env), c = t.config;
  const name = (m: string) => (labels.get(m) ?? m.split('/').pop() ?? m).replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 40).trim() || m.slice(0, 40);
  let [na, nb] = [name(g.a), name(g.b!)];
  if (na === nb) nb = `${nb.slice(0, 38)} 2`;
  const commentary = commentaryFor(c.commentary, g.stage);
  const body: Record<string, unknown> = {
    map: c.match.map, factions: [{ name: na, adapter: 'devbox', model: g.a }, { name: nb, adapter: 'devbox', model: g.b }], public: true,
    spendCapUsd: c.match.spendCapUsd ?? fittingCap([g.a, g.b!], limits.defaultSpendCapUsd, limits.maxSpendCapUsd),
    ...(c.match.tickCap ? { rules: { tickCap: c.match.tickCap } } : {}), ...(commentary ? { commentary } : {}),
  };
  return validateCreate(body, limits).request;
}

/** Earlier matches that may count as Swiss games between `models`: finished, public, not void, two sides both among them. */
async function earlierMatches(env: Env, models: readonly string[], since: number, ids?: readonly string[]): Promise<EarlierMatch[]> {
  const set = new Set(models);
  const rows = ids
    ? (await Promise.all(ids.map((id) => env.DB.prepare("SELECT id, status, finished, map, factions, void_reason, tally, shots_key, tagline, auto_tagline, public FROM matches WHERE id = ?").bind(id).first<MRow>()))).filter((r): r is MRow => !!r)
    : (await env.DB.prepare("SELECT id, status, finished, map, factions, void_reason, tally, shots_key, tagline, auto_tagline, public FROM matches WHERE status = 'done' AND public = 1 AND void_reason IS NULL AND finished >= ? ORDER BY finished DESC LIMIT 500").bind(since).all<MRow>()).results;
  const out: EarlierMatch[] = [];
  for (const r of rows) {
    if (r.status !== 'done' || r.public !== 1 || r.void_reason || (r.finished ?? 0) < since) continue;
    const f = factionsOf(r);
    if (f.length !== 2 || !f[0].model || !f[1].model || !set.has(f[0].model) || !set.has(f[1].model) || f[0].model === f[1].model) continue;
    out.push({ id: r.id, finished: r.finished!, map: r.map, a: f[0].model, b: f[1].model, winner: winnerOf(r) });
  }
  return out;
}

async function create(request: Request, env: Env, now: number): Promise<Response> {
  const body = await readLimitedJson(request, limitsOf(env).maxBodyBytes);
  if (!isObject(body)) throw new BadRequest('the body must be a JSON object');
  onlyKeys(body, ['series', 'startAt', 'entrants', 'rounds', 'playoff', 'commentary', 'schedule', 'match', 'earlier'], 'tournament');
  // The series: one that exists, or a new one by name.
  if (!isObject(body.series)) throw new BadRequest('series: must be { slug } or { name, description }');
  let series: SRow | null;
  if (body.series.slug !== undefined) {
    onlyKeys(body.series, ['slug'], 'series');
    series = await env.DB.prepare('SELECT * FROM tournament_series WHERE slug = ?').bind(String(body.series.slug)).first<SRow>();
    if (!series) throw new BadRequest('series.slug: no such series');
  } else {
    onlyKeys(body.series, ['name', 'description'], 'series');
    const name = text(body.series.name, 'series.name', LIMITS.seriesName), slug = slugOf(name);
    if (!SERIES_SLUG.test(slug)) throw new BadRequest('series.name: needs a letter or digit');
    const description = body.series.description === undefined || body.series.description === null ? null : text(body.series.description, 'series.description', LIMITS.description);
    series = await env.DB.prepare('SELECT * FROM tournament_series WHERE slug = ?').bind(slug).first<SRow>();
    if (series) throw new BadRequest(`series.name: there is already a series "${series.name}"; name it by its slug "${slug}"`);
    series = { slug, name, description, created: now };
  }
  const startAt = body.startAt;
  if (typeof startAt !== 'number' || !Number.isSafeInteger(startAt)) throw new BadRequest('startAt: must be a time in milliseconds since 1970');
  if (startAt > now + MAX_AHEAD_MS) throw new BadRequest('startAt: at most 90 days ahead');
  if (!Array.isArray(body.entrants) || body.entrants.length < 2 || body.entrants.length > LIMITS.entrants) throw new BadRequest(`entrants: must list 2 to ${LIMITS.entrants} models`);
  const entrants = body.entrants.map((m, i) => text(m, `entrants.${i}`, 100));
  if (new Set(entrants).size !== entrants.length) throw new BadRequest('entrants: a model may enter once');
  const enabled = new Set((await env.DB.prepare('SELECT model FROM players WHERE enabled = 1').all<{ model: string }>()).results.map((p) => p.model));
  const missing = entrants.find((m) => !enabled.has(m));
  if (missing) throw new BadRequest(`entrants: ${missing} is not an enabled player`);
  const rounds = whole(body.rounds, 'rounds', 1, LIMITS.rounds);
  if (!PLAYOFF_SIZES.includes(body.playoff as PlayoffSize)) throw new BadRequest(`playoff: must be one of ${PLAYOFF_SIZES.join(', ')}`);
  const playoff = body.playoff as PlayoffSize;
  if (playoff > entrants.length) throw new BadRequest('playoff: more places than entrants');
  if (!['playoffs', 'seam', 'all', 'none'].includes(body.commentary as string)) throw new BadRequest('commentary: must be playoffs, seam, all or none');
  const schedule = scheduleOf(body.schedule);
  const m = body.match === undefined ? {} : body.match;
  if (!isObject(m)) throw new BadRequest('match: must be an object');
  onlyKeys(m, ['tickCap', 'spendCapUsd'], 'match');
  const limits = limitsOf(env);
  const match = {
    map: 'random-2p',
    tickCap: m.tickCap === undefined || m.tickCap === null ? null : whole(m.tickCap, 'match.tickCap', 1, limits.maxTickCap),
    spendCapUsd: m.spendCapUsd === undefined || m.spendCapUsd === null ? null : (() => {
      if (typeof m.spendCapUsd !== 'number' || !(m.spendCapUsd > 0) || m.spendCapUsd > limits.maxSpendCapUsd) throw new BadRequest(`match.spendCapUsd: must be above 0 and at most ${limits.maxSpendCapUsd}`);
      return m.spendCapUsd;
    })(),
  };
  let earlier: TournamentConfig['earlier'] = null, priors: EarlierMatch[] = [];
  if (body.earlier !== undefined && body.earlier !== null) {
    if (!isObject(body.earlier)) throw new BadRequest('earlier: must be null or { since, matchIds }');
    onlyKeys(body.earlier, ['since', 'matchIds'], 'earlier');
    const since = body.earlier.since;
    if (typeof since !== 'number' || !Number.isSafeInteger(since)) throw new BadRequest('earlier.since: must be a time in milliseconds since 1970');
    if (!Array.isArray(body.earlier.matchIds) || body.earlier.matchIds.length > LIMITS.earlier || body.earlier.matchIds.some((id) => typeof id !== 'string' || !MATCH_ID.test(id))) throw new BadRequest(`earlier.matchIds: at most ${LIMITS.earlier} match ids`);
    const ids = [...new Set(body.earlier.matchIds as string[])];
    priors = await earlierMatches(env, entrants, since, ids);
    const bad = ids.find((id) => !priors.some((p) => p.id === id));
    if (bad) throw new BadRequest(`earlier.matchIds: ${bad} is not a finished public match between two entrants since then`);
    const pairs = new Set<string>(), count = new Map<string, number>();
    for (const p of priors) {
      const key = [p.a, p.b].sort().join('\n');
      if (pairs.has(key)) throw new BadRequest(`earlier.matchIds: ${p.a} and ${p.b} met more than once; count one of them`);
      pairs.add(key);
      for (const x of [p.a, p.b]) count.set(x, (count.get(x) ?? 0) + 1);
    }
    const over = [...count].find(([, n]) => n > rounds);
    if (over) throw new BadRequest(`earlier.matchIds: ${over[0]} would have more counted games than the ${rounds} Swiss rounds`);
    earlier = { since, matchIds: priors.map((p) => p.id) };
  }
  const config: TournamentConfig = { entrants, rounds, playoff, commentary: body.commentary as CommentaryPlan, schedule, match, earlier };
  // Each game must make a match request the server takes: tried now with the first pair, so a bad setting is said now.
  requestFor({ config }, { a: entrants[0], b: entrants[1], stage: 'playoff' }, new Map(), env);
  // Named by the month it starts; a second that month gets a numeral.
  const base = monthOf(startAt, schedule.timeZone);
  const taken = new Set((await env.DB.prepare('SELECT month FROM tournaments WHERE series = ? AND month LIKE ?').bind(series.slug, `${base}%`).all<{ month: string }>()).results.map((r) => r.month));
  const month = [base, ...[2, 3, 4, 5, 6, 7, 8, 9].map((k) => `${base}-${k}`)].find((x) => !taken.has(x));
  if (!month) throw new BadRequest('startAt: that series already has nine tournaments that month');
  const id = newId();
  const statements = [
    env.DB.prepare('INSERT OR IGNORE INTO tournament_series (slug, name, description, created) VALUES (?, ?, ?, ?)').bind(series.slug, series.name, series.description, series.created),
    env.DB.prepare("INSERT INTO tournaments (id, series, month, status, start_at, created, config, withdrawn) VALUES (?, ?, ?, 'scheduled', ?, ?, ?, '[]')").bind(id, series.slug, month, startAt, now, JSON.stringify(config)),
    ...priors.map((p, i) => env.DB.prepare("INSERT INTO tournament_games (id, tournament, stage, round, slot, a, b, status, winner, match_id, created) VALUES (?, ?, 'prior', 0, ?, ?, ?, 'done', ?, ?, ?)")
      .bind(newId(), id, i, p.a, p.b, p.winner, p.id, now)),
  ];
  await env.DB.batch(statements);
  const [t] = await load(env, 'id = ?', id);
  return json(viewWith(t, now, ...(await matchesAndLabels(env, [t]))), 201);
}

// ---- Admin actions ----------------------------------------------------------------------------------------------

async function act(request: Request, env: Env, id: string, action: string, now: number): Promise<Response> {
  const [t] = MATCH_ID.test(id) ? await load(env, 'id = ?', id) : [];
  if (!t) return fail(404, 'no such tournament');
  const over = t.status === 'done' || t.status === 'cancelled';
  if (over) return fail(409, `this tournament is ${t.status}`);
  if (action === 'pause') {
    await env.DB.prepare("UPDATE tournaments SET status = 'paused' WHERE id = ?").bind(id).run();
  } else if (action === 'resume') {
    if (t.status !== 'paused') return fail(409, 'this tournament is not paused');
    await env.DB.prepare('UPDATE tournaments SET status = ? WHERE id = ?').bind(t.games.some((g) => g.started) || now >= t.startAt ? 'running' : 'scheduled', id).run();
  } else if (action === 'cancel') {
    await env.DB.batch([
      env.DB.prepare("UPDATE tournaments SET status = 'cancelled', finished = ? WHERE id = ?").bind(now, id),
      env.DB.prepare("UPDATE fixtures SET status = 'cancelled' WHERE status = 'scheduled' AND tournament_game IN (SELECT id FROM tournament_games WHERE tournament = ?)").bind(id),
    ]);
  } else if (action === 'withdraw') {
    const body = await readLimitedJson(request, limitsOf(env).maxBodyBytes);
    if (!isObject(body)) throw new BadRequest('the body must be { model, reason }');
    onlyKeys(body, ['model', 'reason'], 'withdraw');
    const model = text(body.model, 'model', 100), reason = text(body.reason, 'reason', LIMITS.description);
    if (!t.config.entrants.includes(model)) throw new BadRequest('model: not an entrant');
    if (t.withdrawn.some((w) => w.model === model)) return fail(409, 'that model has withdrawn already');
    const statements = [env.DB.prepare('UPDATE tournaments SET withdrawn = ? WHERE id = ?').bind(JSON.stringify([...t.withdrawn, { model, reason, at: now }]), id)];
    // Its games not yet under way are dropped, and given to the other side; a queued fixture is taken back.
    for (const g of t.games) {
      if ((g.a !== model && g.b !== model) || (g.status !== 'waiting' && g.status !== 'scheduled') || g.b === null) continue;
      if (g.fixtureId) statements.push(env.DB.prepare("UPDATE fixtures SET status = 'cancelled' WHERE id = ? AND status = 'scheduled'").bind(g.fixtureId));
      statements.push(env.DB.prepare("UPDATE tournament_games SET status = 'dropped', winner = ?, note = ? WHERE id = ?").bind(g.a === model ? g.b : g.a, 'Not played: withdrew', g.id));
    }
    await env.DB.batch(statements);
  } else {
    return fail(404, 'not found');
  }
  const [after] = await load(env, 'id = ?', id);
  return json(viewWith(after, now, ...(await matchesAndLabels(env, [after]))));
}

// ---- The API ----------------------------------------------------------------------------------------------------

/** `/api/tournaments...` and `/api/admin/tournaments...`. */
export async function tournamentsApi(request: Request, env: Env, path: string, now = Date.now()): Promise<Response> {
  const method = request.method, url = new URL(request.url);
  if (path === TOURNAMENTS_PATH || path === `${TOURNAMENTS_PATH}/model` || path === `${TOURNAMENTS_PATH}/match` || path.startsWith(`${TOURNAMENTS_PATH}/`)) {
    if (method !== 'GET') return fail(405, 'method not allowed', { allow: 'GET' });
    if (path === TOURNAMENTS_PATH) {
      const ts = await load(env, "status != 'cancelled'");
      const values = valuesOf(await matchesOf(env, ts));
      const series = (await env.DB.prepare('SELECT * FROM tournament_series ORDER BY name').all<SRow>()).results.map(({ slug, name, description }): TournamentSeries => ({ slug, name, description }));
      return json({ tournaments: ts.map((t) => summaryOf(t, now, values)), series } satisfies TournamentsPage);
    }
    if (path === `${TOURNAMENTS_PATH}/model`) {
      const model = url.searchParams.get('name') ?? '';
      const ts = (await load(env, "status != 'cancelled'")).filter((t) => t.config.entrants.includes(model));
      const matches = await matchesOf(env, ts), values = valuesOf(matches), labels = await labelsOf(env, matches);
      return json({ tournaments: ts.map((t) => modelEntry(t, model, now, values)), labels: labelsFor(ts, labels) } satisfies ModelTournamentsPage);
    }
    if (path === `${TOURNAMENTS_PATH}/match`) return json(await matchTournament(env, url.searchParams.get('id') ?? ''));
    const one = /^\/api\/tournaments\/([^/]+)\/([^/]+)$/.exec(path);
    if (!one || !SERIES_SLUG.test(one[1]) || !MONTH_KEY.test(one[2])) return fail(404, 'no such tournament');
    const [t] = await load(env, "series = ? AND month = ? AND status != 'cancelled'", one[1], one[2]);
    if (!t) return fail(404, 'no such tournament');
    return json(viewWith(t, now, ...(await matchesAndLabels(env, [t]))));
  }
  const admin = await accessGate(request, env);
  if ('status' in admin) return fail(admin.status, admin.error);
  if (path === ADMIN_TOURNAMENTS_PATH) {
    if (method === 'POST') return create(request, env, now);
    if (method !== 'GET') return fail(405, 'method not allowed', { allow: 'GET, POST' });
    const ts = await load(env);
    const matches = await matchesOf(env, ts), labels = await labelsOf(env, matches);
    const series = (await env.DB.prepare('SELECT * FROM tournament_series ORDER BY name').all<SRow>()).results.map(({ slug, name, description }) => ({ slug, name, description }));
    return json({ tournaments: ts.map((t) => viewWith(t, now, matches, labels)), series });
  }
  if (path === `${ADMIN_TOURNAMENTS_PATH}/earlier`) {
    if (method !== 'GET') return fail(405, 'method not allowed', { allow: 'GET' });
    const models = (url.searchParams.get('models') ?? '').split(',').filter((m) => m);
    const since = Number(url.searchParams.get('since') ?? 0);
    return json({ matches: models.length < 2 || !Number.isFinite(since) ? [] : await earlierMatches(env, models, since) } satisfies EarlierPage);
  }
  const action = /^\/api\/admin\/tournaments\/([^/]+)\/([a-z]+)$/.exec(path);
  if (!action) return fail(404, 'not found');
  if (method !== 'POST') return fail(405, 'method not allowed', { allow: 'POST' });
  return act(request, env, action[1], action[2], now);
}

/** The tournament game a match plays, for its page (MatchTournamentPage): by the game that names the match, else by
 *  the fixture that started it (a game's match is recorded when the cron run next looks). */
async function matchTournament(env: Env, id: string): Promise<MatchTournamentPage> {
  if (!MATCH_ID.test(id)) return { entry: null, labels: {} };
  const gameId = (await env.DB.prepare('SELECT id FROM tournament_games WHERE match_id = ? ORDER BY created DESC LIMIT 1').bind(id).first<{ id: string }>())?.id
    ?? (await env.DB.prepare('SELECT tournament_game AS id FROM fixtures WHERE match_id = ? AND tournament_game IS NOT NULL LIMIT 1').bind(id).first<{ id: string }>())?.id ?? null;
  if (!gameId) return { entry: null, labels: {} };
  const [t] = await load(env, "id = (SELECT tournament FROM tournament_games WHERE id = ?) AND status != 'cancelled'", gameId);
  if (!t) return { entry: null, labels: {} };
  // A fixture's game may not name its match yet: as far as this page goes, it does.
  for (const g of t.games) if (g.id === gameId && !g.matchId) g.matchId = id;
  const [matches, labels] = await matchesAndLabels(env, [t]);
  return { entry: matchEntry(t, id, valuesOf(matches), labels), labels: labelsFor([t], labels) };
}

/** The tournament and round a fixture plays, for the fixtures lists. */
export async function fixtureTournaments(env: Env, gameIds: readonly string[]): Promise<Map<string, { name: string; path: string; label: string }>> {
  const out = new Map<string, { name: string; path: string; label: string }>();
  if (!gameIds.length) return out;
  const rows = (await env.DB.prepare(`SELECT g.id, g.stage, g.round, t.series, t.month, t.config, s.name FROM tournament_games g JOIN tournaments t ON t.id = g.tournament LEFT JOIN tournament_series s ON s.slug = t.series WHERE g.id IN (${gameIds.map(() => '?').join(', ')})`)
    .bind(...gameIds).all<{ id: string; stage: Stage; round: number; series: string; month: string; config: string; name: string | null }>()).results;
  for (const r of rows) out.set(r.id, { name: tournamentName(r.name ?? r.series, r.month), path: tournamentPagePath(r.series, r.month), label: stageLabel(r, (JSON.parse(r.config) as TournamentConfig).playoff) });
  return out;
}

/**
 * Where a match stands in its tournament, for its commentary (src/commentary/form.ts): by the game a fixture plays
 * (`game`, as the match starts) or else by the match. Null when the match is no tournament game, or on any error.
 */
export async function tournamentContextOf(env: Env, factions: readonly { name: string; model?: string | null }[], before: number, by: { game?: string | null; match?: string }): Promise<TournamentContext | null> {
  try {
    let gameId = by.game ?? null;
    if (!gameId && by.match) {
      gameId = (await env.DB.prepare('SELECT id FROM tournament_games WHERE match_id = ? ORDER BY created DESC LIMIT 1').bind(by.match).first<{ id: string }>())?.id
        ?? (await env.DB.prepare('SELECT tournament_game AS id FROM fixtures WHERE match_id = ? AND tournament_game IS NOT NULL LIMIT 1').bind(by.match).first<{ id: string }>())?.id ?? null;
    }
    if (!gameId) return null;
    const [t] = await load(env, 'id = (SELECT tournament FROM tournament_games WHERE id = ?)', gameId);
    if (!t) return null;
    const [matches, labels] = await matchesAndLabels(env, [t]);
    const finishedAt = new Map([...matches].flatMap(([id, m]) => (m.finished === null ? [] : [[id, m.finished] as [string, number]])));
    return matchContext(t, gameId, before, finishedAt, factions, labels, valuesOf(matches));
  } catch (e) {
    console.error(`tournament context: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

// ---- The cron run -----------------------------------------------------------------------------------------------

/** Brings each live tournament up to date: games whose fixture started or whose match ended, then new games (replays,
 *  the next round, the playoffs) or the end, then a fixture for the next game the schedule lets start. Before the
 *  fixtures run, so a game queued now starts in the same run. */
/** `lead`: how far ahead a game may be queued, as a fixture due at its start, so its players' setup or update turns
 *  can start early (runDueFixtures). 0 queues each game only when its time has come. */
export async function runTournaments(env: Env, now: number, lead = 0): Promise<{ queued: string[]; finished: string[] }> {
  const out = { queued: [] as string[], finished: [] as string[] };
  const ts = await load(env, "status IN ('scheduled', 'running', 'paused')");
  if (!ts.length) return out;
  const labels = await labelsOf(env);
  for (const t of ts) {
    const updates: D1PreparedStatement[] = [];
    const set = (g: Game, change: Partial<Game>) => {
      Object.assign(g, change);
      updates.push(env.DB.prepare('UPDATE tournament_games SET status = ?, winner = ?, match_id = ?, note = ? WHERE id = ?').bind(g.status, g.winner, g.matchId, g.note, g.id));
    };
    // Queued games whose fixture has started, failed or been cancelled.
    for (const g of t.games.filter((x) => x.status === 'scheduled' && x.fixtureId)) {
      const f = await env.DB.prepare('SELECT status, match_id, error FROM fixtures WHERE id = ?').bind(g.fixtureId).first<{ status: string; match_id: string | null; error: string | null }>();
      if (!f) set(g, { status: 'void', note: 'Did not start' });
      else if (f.status === 'started' && f.match_id) set(g, { status: 'live', matchId: f.match_id });
      else if (f.status === 'failed' || f.status === 'cancelled') set(g, { status: 'void', note: `Did not start${f.error ? `: ${f.error.slice(0, 120)}` : ''}` });
    }
    // Live games whose match is over.
    const matches = await matchesOf(env, [t]);
    for (const g of t.games.filter((x) => x.status === 'live' && x.matchId)) {
      const m = matches.get(g.matchId!);
      if (!m || m.status === 'running') continue;
      if (m.status === 'failed') set(g, { status: 'void', note: 'Void: the match failed' });
      else if (m.void_reason) set(g, { status: 'void', note: (/^void:/i.test(m.void_reason) ? m.void_reason : `Void: ${m.void_reason}`).slice(0, 126) }); // reasons say "Void: ..." already (voidReason)
      else set(g, { status: 'done', winner: winnerOf(m) });
    }
    if (updates.length) await env.DB.batch(updates.splice(0));
    if (t.status === 'paused') continue;
    if (t.status === 'scheduled') {
      if (now < t.startAt) continue;
      t.status = 'running';
      await env.DB.prepare("UPDATE tournaments SET status = 'running' WHERE id = ?").bind(t.id).run();
    }
    const { add, winner } = advance(t, valuesOf(matches), newId);
    if (add.length) {
      await env.DB.batch(add.map((g) => env.DB.prepare('INSERT INTO tournament_games (id, tournament, stage, round, slot, a, b, status, winner, replay_of, note, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(g.id, t.id, g.stage, g.round, g.slot, g.a, g.b, g.status, g.winner, g.replayOf, g.note, now)));
      t.games.push(...add);
    } else if (!t.games.some((g) => g.status === 'waiting' || g.status === 'scheduled' || g.status === 'live')) {
      await env.DB.prepare("UPDATE tournaments SET status = 'done', winner = ?, finished = ? WHERE id = ?").bind(winner, now, t.id).run();
      out.finished.push(t.id);
      continue;
    }
    // A game that may start now; else the next one, queued ahead for its time when that is within `lead`.
    const due = startable(t, now).map((game) => ({ at: now, game }));
    const ahead = due.length || !lead ? null : nextStart(t, now, lead);
    for (const { at, game: g } of ahead ? [ahead] : due) {
      const fixture = newId();
      let request: ReturnType<typeof requestFor>;
      try { request = requestFor(t, g, labels, env); } catch (e) {
        // The limits changed under it: the game cannot be played as set. Paused, for the admin to see to.
        console.error(`tournament ${t.id}: game ${g.id} cannot be played: ${e instanceof Error ? e.message : String(e)}`);
        await env.DB.prepare("UPDATE tournaments SET status = 'paused' WHERE id = ?").bind(t.id).run();
        break;
      }
      await env.DB.batch([
        env.DB.prepare("INSERT INTO fixtures (id, created, run_at, status, request, public, tournament_game) VALUES (?, ?, ?, 'scheduled', ?, 1, ?)").bind(fixture, now, at, JSON.stringify(request), g.id),
        env.DB.prepare("UPDATE tournament_games SET status = 'scheduled', fixture_id = ?, started = ? WHERE id = ?").bind(fixture, at, g.id),
      ]);
      out.queued.push(g.id);
    }
  }
  return out;
}
