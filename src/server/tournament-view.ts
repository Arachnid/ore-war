// A tournament as the API shows it (src/server/api.ts TournamentSummary, TournamentView, ModelTournament), from the
// format's pure logic. Shared by the Worker (cloud/src/tournaments.ts) and the pages' fake API (tests/fake-api.ts).
import type { MatchTournament, MatchTournamentSide, ModelTournament, Record4, TournamentGame, TournamentSummary, TournamentView } from './api';
import { playoffLabel, playoffRounds, stageLabel, stageOrder, standings, places, upcoming, type Game, type Tournament } from './tournament';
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

/** Whether a game counts in the Swiss standings: a decided prior or Swiss game. */
const counted = (g: Game): boolean => g.stage !== 'playoff' && (g.status === 'done' || g.status === 'dropped');
/** A game no longer stands: void, or played again. */
const gone = (t: Tournament, g: Game): boolean => g.status === 'void' || t.games.some((h) => h.replayOf === g.id);

/** `model`'s record over `games`. */
function recordOf(games: readonly Game[], model: string): Record4 {
  const r: Record4 = { wins: 0, draws: 0, losses: 0, byes: 0 };
  for (const g of games) {
    if (!counted(g) || (g.a !== model && g.b !== model)) continue;
    if (g.b === null) r.byes++;
    else if (g.status === 'dropped') { if (g.winner === model) r.wins++; }
    else if (g.winner === null) r.draws++;
    else if (g.winner === model) r.wins++;
    else r.losses++;
  }
  return r;
}

/**
 * The tournament game match `matchId` plays (the latest one, if a match was counted twice), for the match's page:
 * each side's record before and after it, its seed once the Swiss rounds are over, where it goes next, and what the
 * game decides while it is undecided. Null when no game of `t` has that match.
 */
export function matchEntry(t: Tournament, matchId: string, values: Values = new Map(), labels: Map<string, string> = new Map()): MatchTournament | null {
  const game = [...t.games].reverse().find((g) => g.matchId === matchId);
  if (!game) return null;
  const size = t.config.playoff, order = stageOrder(game);
  const decided = game.status === 'done' || game.status === 'dropped';
  const standing = t.games.filter((g) => !gone(t, g) || g === game);
  // The Swiss is over once no prior or Swiss game is still to be decided and the last round (or a playoff) is paired.
  const swissLeft = t.games.some((g) => g.stage !== 'playoff' && !gone(t, g) && !counted(g));
  const lastRound = t.games.filter((g) => g.stage === 'swiss').reduce((r, g) => Math.max(r, g.round), 0);
  const swissOver = !swissLeft && (lastRound >= t.config.rounds || t.games.some((g) => g.stage === 'playoff'));
  const showSeed = swissOver && (game.stage === 'playoff' || (game.stage === 'swiss' && game.round >= lastRound));
  const seeds = showSeed ? standings({ ...t, games: standing.filter((g) => g.stage !== 'playoff') }, values) : [];
  const finalRound = playoffRounds(size);
  const sides: MatchTournamentSide[] = game.status === 'void' ? [] : [game.a, game.b].filter((m): m is string => m !== null).map((model) => {
    const earlier = standing.filter((g) => g !== game && stageOrder(g) < order);
    const before = recordOf(earlier, model);
    const after = decided && game.stage !== 'playoff' ? recordOf([...earlier, game], model) : null;
    const nextGame = standing.filter((g) => g !== game && stageOrder(g) > order && (g.a === model || g.b === model)).sort((x, y) => stageOrder(x) - stageOrder(y))[0];
    const seed = seeds.findIndex((r) => r.model === model);
    const lost = decided && game.stage === 'playoff' && game.winner !== null && game.winner !== model;
    return {
      model, before, after, seed: seed >= 0 ? seed + 1 : null,
      next: nextGame ? { label: stageLabel(nextGame, size), opponent: nextGame.a === model ? nextGame.b : nextGame.a } : null,
      out: lost, champion: decided && game.stage === 'playoff' && game.round >= finalRound && game.winner === model,
    };
  });
  let stakes: string | null = null;
  if (!decided && game.status !== 'void') {
    if (game.stage === 'playoff') {
      if (game.round >= finalRound) stakes = `The winner takes the ${t.name}.`;
      else {
        // The other game feeding the same next-round slot: who the winner meets.
        const other = standing.find((g) => g.stage === 'playoff' && g.round === game.round && g.slot === (game.slot ^ 1));
        const next = playoffLabel(game.round + 1, size).toLowerCase(), name = (m: string) => label(labels, m);
        const meets = !other ? '' : other.winner !== null && (other.status === 'done' || other.status === 'dropped') ? ` meets ${name(other.winner)} in the` : other.b !== null ? ` meets ${name(other.a)} or ${name(other.b)} in the` : '';
        stakes = meets ? `The winner${meets} ${next}.` : `The winner goes through to the ${next}.`;
      }
    } else if (game.stage === 'swiss' && game.round >= t.config.rounds) {
      stakes = size ? `The last Swiss round: the top ${size} go through to the playoffs.` : `The last round: whoever leads after it wins the ${t.name}.`;
    }
  }
  const again = game.status === 'void' ? t.games.find((h) => h.replayOf === game.id) : undefined;
  return {
    tournament: { name: t.name, path: tournamentPagePath(t.series.slug, t.month), playoff: size, rounds: t.config.rounds },
    stage: game.stage, label: stageLabel(game, size), status: game.status, sides, stakes,
    replay: game.status === 'void' ? (again ? { matchId: again.matchId, a: again.a, b: again.b, winner: again.winner, decided: again.status === 'done' || again.status === 'dropped' } : { matchId: null, a: game.a, b: game.b, winner: null, decided: false }) : null,
  };
}
