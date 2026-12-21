// The centaur ladder: a rating per team, worked out from its ranked matches (docs/decisions-centaur.md). The same
// fold as the models' (src/server/ratings.ts rateAll), over teams in place of models, and never mixed with it: nobody
// can check which model a team used, or how much of the play was the person's.
//
// Beside it, the @home board: a rating per local model, from the ranked matches idle machines play with them
// (`orewar home`: docs/decisions-centaur.md, "Orewar@home"). The same fold again, over local models as their machines
// report them (homeKey), and in neither of the other two tables. Its matches count for no team.
//
// Nothing from Workers or Node is used here, so the Worker and its stand-in (scripts/dev-hosted.ts) run the same rules.
import { LADDER_PATH, homeKey, teamApiPath, watchPath, type ApiError, type HomeModel, type HomeStanding, type LadderPage, type LadderTeam, type TeamPage } from '../../src/server/api';
import { RATING, rateAll, type RatedMatch } from '../../src/server/ratings';
import type { AccountStore, TeamRow } from './accounts';

export const LADDER = {
  /** Ranked matches before a team's rating is shown: until then it is "in placement". */
  placementMatches: 5,
} as const;

/** A finished ranked match that counts: its teams in faction order and their places (0 best). A match with a place
 *  missing, void or failed is not one of these. `home`: an @home match, and the local model each side played with. */
export interface RankedResult { id: string; finished: number; teams: [string, string]; places: [number, number]; home?: [HomeModel, HomeModel] }

/** A finished match as the ladder counts it, or nothing when a side has no place. */
export function rankedResult(id: string, finished: number, teams: [string, string], factions: { place?: number | null }[], home?: [HomeModel, HomeModel] | null): RankedResult[] {
  const places = factions.map((f) => f.place);
  if (places.length !== 2 || places.some((p) => typeof p !== 'number')) return [];
  return [{ id, finished, teams, places: places as [number, number], ...(home ? { home } : {}) }];
}

/** Where the ladder reads: its results, and the teams. */
export interface LadderSource {
  results(): Promise<RankedResult[]>;
  teams(ids: string[]): Promise<TeamRow[]>;
  /** How many teams are in the queue now. */
  queued(): Promise<number>;
}

export interface Standing extends LadderTeam { id: string; mu: number; sigma: number; placed: boolean; created: number }
export interface HomeRow extends HomeStanding { key: string; mu: number; sigma: number }
export interface Ladder {
  /** Every team that has played, by id. */
  byId: Map<string, Standing>;
  changes: ReturnType<typeof rateAll>['changes'];
  /** Every local model played at home, by homeKey. */
  home: Map<string, HomeRow>;
}

/** The fold. Teams are rated by id, so a handle can change without losing its rating; local models by homeKey. */
export function ladderOf(all: RankedResult[], teams: TeamRow[]): Ladder {
  const results = all.filter((r) => !r.home);
  const rated = rateAll(results.map((r): RatedMatch => ({ id: r.id, finished: r.finished, factions: r.teams.map((t, i) => ({ name: t, model: t, place: r.places[i] })) })));
  const info = new Map(teams.map((t) => [t.id, t]));
  const byId = new Map<string, Standing>();
  for (const row of rated.table) {
    const t = info.get(row.model);
    if (!t) continue;
    const placed = row.matches >= LADDER.placementMatches;
    byId.set(row.model, {
      id: row.model, handle: t.handle, model: t.model, created: t.created, mu: row.mu, sigma: row.sigma, placed,
      rating: placed ? row.rating : null, spread: placed ? row.spread : null,
      matches: row.matches, wins: row.wins, draws: row.draws, losses: row.losses, lastPlayed: row.lastPlayed,
    });
  }
  return { byId, changes: rated.changes, home: homeBoard(all.filter((r) => r.home)) };
}

/** The @home board's fold. A match between two machines with the same local model rates nothing (rateAll leaves a
 *  match between one competitor out), but still counts that the model was played. */
function homeBoard(results: RankedResult[]): Map<string, HomeRow> {
  const named = new Map<string, HomeModel>(), machines = new Map<string, Set<string>>();
  for (const r of results) r.home!.forEach((m, i) => {
    const k = homeKey(m);
    named.set(k, m);
    if (!machines.has(k)) machines.set(k, new Set());
    machines.get(k)!.add(r.teams[i]);
  });
  const rated = rateAll(results.map((r): RatedMatch => ({ id: r.id, finished: r.finished, factions: r.home!.map((m, i) => ({ name: r.teams[i], model: homeKey(m), place: r.places[i] })) })));
  const out = new Map<string, HomeRow>();
  for (const row of rated.table) {
    const m = named.get(row.model)!, placed = row.matches >= LADDER.placementMatches;
    out.set(row.model, {
      key: row.model, model: m.model, digest: m.digest, mu: row.mu, sigma: row.sigma,
      rating: placed ? row.rating : null, spread: placed ? row.spread : null,
      matches: row.matches, wins: row.wins, draws: row.draws, losses: row.losses, machines: machines.get(row.model)?.size ?? 0, lastPlayed: row.lastPlayed,
    });
  }
  // Played only against itself: on the board, unrated.
  for (const [k, m] of named) if (!out.has(k)) out.set(k, { key: k, model: m.model, digest: m.digest, mu: RATING.mu0, sigma: RATING.sigma0, rating: null, spread: null, matches: 0, wins: 0, draws: 0, losses: 0, machines: machines.get(k)?.size ?? 0, lastPlayed: null });
  return out;
}

/** A team's skill as the lobby pairs by it: its own, or a new team's. */
export const skillOf = (l: Ladder, team: string): { mu: number; sigma: number } => l.byId.get(team) ?? { mu: RATING.mu0, sigma: RATING.sigma0 };
/** A local model's skill as the @home pool pairs by it. */
export const homeSkillOf = (l: Ladder, m: HomeModel): { mu: number; sigma: number } => l.home.get(homeKey(m)) ?? { mu: RATING.mu0, sigma: RATING.sigma0 };

const line = (s: Standing): LadderTeam => ({ handle: s.handle, model: s.model, rating: s.rating, spread: s.spread, matches: s.matches, wins: s.wins, draws: s.draws, losses: s.losses, lastPlayed: s.lastPlayed });

export function ladderPage(l: Ladder, queued: number): LadderPage {
  const all = [...l.byId.values()];
  const teams = all.filter((s) => s.placed).sort((a, b) => b.rating! - a.rating! || b.mu - a.mu || (a.handle < b.handle ? -1 : 1)).map(line);
  const placement = all.filter((s) => !s.placed).sort((a, b) => b.matches - a.matches || (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0)).map(line);
  const models = new Map<string, number>();
  for (const s of all) if (s.model) models.set(s.model, (models.get(s.model) ?? 0) + 1);
  // Rated models by rating; the rest (in placement) by what the fold makes of them so far.
  const home = [...l.home.values()].sort((a, b) => (b.rating ?? -Infinity) - (a.rating ?? -Infinity) || b.mu - a.mu || b.matches - a.matches || (a.key < b.key ? -1 : 1))
    .map(({ key: _k, mu: _m, sigma: _s, ...h }) => h);
  return {
    teams, placement, placementMatches: LADDER.placementMatches, queued, home,
    models: [...models].map(([model, n]) => ({ model, teams: n })).sort((a, b) => b.teams - a.teams || (a.model < b.model ? -1 : 1)),
  };
}

export function teamPage(l: Ladder, team: TeamRow, handles: Map<string, string>): TeamPage {
  const s = l.byId.get(team.id);
  const base: LadderTeam = s ? line(s) : { handle: team.handle, model: team.model, rating: null, spread: null, matches: 0, wins: 0, draws: 0, losses: 0, lastPlayed: null };
  const mine = l.changes.filter((c) => c.model === team.id).reverse();
  return {
    team: { ...base, created: team.created }, placementMatches: LADDER.placementMatches,
    matches: mine.map((c) => ({ id: c.match, url: watchPath(c.match), finished: c.finished, opponent: handles.get(c.opponents[0]) ?? 'a team', result: c.result, before: c.before, after: c.after })),
  };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response => Response.json(body, { status, headers });
const fail = (status: number, error: string): Response => Response.json({ error } satisfies ApiError, { status, headers: { 'cache-control': 'no-store' } });

/** `GET /api/ladder` and `GET /api/teams/:handle`: open to all, a minute old at most. */
export async function ladderApi(request: Request, path: string, source: LadderSource, accounts: AccountStore): Promise<Response> {
  if (request.method !== 'GET') return fail(405, 'method not allowed');
  const read = async (): Promise<Ladder> => { const results = await source.results(); return ladderOf(results, await source.teams([...new Set(results.flatMap((r) => r.teams))])); };
  const cache = { 'cache-control': 'public, max-age=60' };
  if (path === LADDER_PATH) return json(ladderPage(await read(), await source.queued()), 200, cache);
  const m = /^\/api\/teams\/([^/]+)$/.exec(path);
  if (!m) return fail(404, 'not found');
  let handle: string;
  try { handle = decodeURIComponent(m[1]); } catch { return fail(404, 'no such team'); }
  const team = await accounts.teamByHandle(handle);
  if (!team || teamApiPath(team.handle).toLowerCase() !== teamApiPath(handle).toLowerCase()) return fail(404, 'no such team');
  const l = await read();
  return json(teamPage(l, team, new Map([...l.byId.values()].map((s) => [s.id, s.handle]))), 200, cache);
}
