// A tournament as the API shows it (src/server/api.ts TournamentSummary, TournamentView, ModelTournament), from the
// format's pure logic. Shared by the Worker (cloud/src/tournaments.ts) and the pages' fake API (tests/fake-api.ts).
import type { ModelTournament, TournamentGame, TournamentSummary, TournamentView } from './api';
import { places, stageLabel, standings, upcoming, type Game, type Tournament } from './tournament';
import { tournamentPagePath } from '../pages';

/** How long a match is expected to take, for expected start times: the booking span, about (cloud/src/busy.ts). */
export const MATCH_MS = 100 * 60_000;
/** Each model's enemy value destroyed + captured, by match id. */
export type Values = Map<string, Map<string, number>>;
/** What is known of a game's match, by match id. */
export type MatchFacts = Map<string, NonNullable<TournamentGame['match']>>;

const label = (labels: Map<string, string>, m: string): string => labels.get(m) ?? m.split('/').pop() ?? m;

export function summaryOf(t: Tournament, now: number, values: Values): TournamentSummary {
  const final = t.games.find((g) => g.stage === 'playoff' && g.winner === t.winner && t.winner !== null && !t.games.some((h) => h.round > g.round && h.stage === 'playoff'));
  const runnerUp = t.status === 'done' && final && final.b ? (final.winner === final.a ? final.b : final.a) : t.status === 'done' && t.config.playoff === 0 ? standings(t, values)[1]?.model ?? null : null;
  const real = (g: Game) => g.b !== null && g.status !== 'void' && g.status !== 'dropped';
  const played = t.games.filter((g) => real(g) && g.status === 'done').length;
  const next = upcoming(t, now, MATCH_MS);
  return {
    id: t.id, series: t.series, month: t.month, name: t.name, path: tournamentPagePath(t.series.slug, t.month), status: t.status,
    startAt: t.startAt, finished: t.finished, entrants: t.config.entrants, winner: t.winner, runnerUp,
    played, total: played + t.games.filter((g) => real(g) && g.status !== 'done').length + next.filter((s) => s.status === 'planned').length,
    next: next[0] ?? null, rounds: t.config.rounds, playoff: t.config.playoff,
  };
}

export function viewOf(t: Tournament, now: number, values: Values, matches: MatchFacts, labels: Map<string, string>): TournamentView {
  const placed = places(t, values);
  const games: TournamentGame[] = t.games.map((g) => ({ ...g, label: stageLabel(g, t.config.playoff), match: (g.matchId && matches.get(g.matchId)) || null }));
  const c = t.config;
  return {
    ...summaryOf(t, now, values), created: t.created, commentary: c.commentary, schedule: c.schedule, match: c.match, earlier: c.earlier, withdrawn: t.withdrawn,
    standings: standings(t, values), places: c.entrants.map((model) => ({ model, place: placed.get(model)?.place ?? null, shared: placed.get(model)?.shared ?? false })),
    games, upcoming: upcoming(t, now, MATCH_MS), labels: Object.fromEntries(c.entrants.map((m) => [m, label(labels, m)])),
  };
}

/** One model's line for one tournament it entered: its place, Swiss record and rank, and its playoff games. */
export function modelEntry(t: Tournament, model: string, now: number, values: Values): ModelTournament {
  const row = standings(t, values).find((r) => r.model === model)!, p = places(t, values).get(model);
  const swissRank = standings({ ...t, games: t.games.filter((g) => g.stage !== 'playoff') }, values).findIndex((r) => r.model === model) + 1;
  const playoff = t.games.filter((g) => g.stage === 'playoff' && (g.a === model || g.b === model) && g.status !== 'void' && !t.games.some((h) => h.replayOf === g.id))
    .sort((x, y) => x.round - y.round).map((g) => ({ label: stageLabel(g, t.config.playoff), opponent: (g.a === model ? g.b : g.a)!, won: g.status === 'done' || g.status === 'dropped' ? g.winner === model : null }));
  const games = t.games.filter((g) => g.matchId && g.status !== 'void' && (g.a === model || g.b === model)).map((g) => ({ matchId: g.matchId!, label: stageLabel(g, t.config.playoff) }));
  return { tournament: summaryOf(t, now, values), place: p?.place ?? null, shared: p?.shared ?? false, swiss: { wins: row.wins + row.byes, draws: row.draws, losses: row.losses, rank: swissRank }, playoff, withdrawn: row.withdrawn, games };
}

/** Every entrant's name on the site, for the model page's list. */
export const labelsFor = (ts: readonly Tournament[], labels: Map<string, string>): Record<string, string> =>
  Object.fromEntries([...new Set(ts.flatMap((t) => t.config.entrants))].map((m) => [m, label(labels, m)]));
