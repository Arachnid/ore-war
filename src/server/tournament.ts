// Tournaments: a Swiss stage then a knockout playoff, between models, run by the site's cron (cloud/src/tournaments.ts)
// one match at a time through the fixtures queue. This file is the pure part, shared by the Worker and the pages:
// names, standings, pairings, what to play next, places, and the time and cost a tournament is expected to take.
//
// The format, as the first bracket was run by hand (2026-12-14/15) and Nick approved for the site (2026-12-15):
// - Swiss rounds: each round pairs models on the same record (wins, a draw half), never the same pair twice. Each
//   model plays `rounds` Swiss games in all; matches already played between entrants may be counted as some of them
//   ("prior" games), and a model whose priors cover a round sits it out. An odd one out gets a bye, scored as a win.
// - Standings: points, then head-to-head among the tied, then enemy bot value destroyed or captured over the
//   counted games (src/replay/tally.ts), then seed (the order the entrants were given in).
// - Playoffs: the top 2, 4 or 8 by standings, 1 v 8, 4 v 5, 2 v 7, 3 v 6 (1 v 4, 2 v 3 for four), winners on to
//   the final. A drawn playoff game is played again. No playoffs: the Swiss leader wins.
// - A void match (a side's model could not play, src/server/ratings.ts voidReason), or one that failed or never
//   started, is played again with the same pairing. A withdrawn model plays no more: its unplayed games are dropped
//   and its opponent is given the game.

import type { TournamentContext, TournamentGame, TournamentSide } from '../commentary/form';
export type TournamentStatus = 'scheduled' | 'running' | 'paused' | 'done' | 'cancelled';
export type Stage = 'prior' | 'swiss' | 'playoff';
/** `waiting`: known, not yet started. `scheduled`: its fixture is queued. `live`: its match is under way.
 *  `done`: decided (`winner` null for a draw). `void`: did not count, and is played again. `dropped`: never played (a
 *  model withdrew); `winner` is the other side. */
export type GameStatus = 'waiting' | 'scheduled' | 'live' | 'done' | 'void' | 'dropped';
export type CommentaryPlan = 'playoffs' | 'seam' | 'all' | 'none';
export const PLAYOFF_SIZES = [0, 2, 4, 8] as const;
export type PlayoffSize = (typeof PLAYOFF_SIZES)[number];

/** The interest a Swiss match must reach to get a commentary under `seam` (the "Seam" tier, viewer/src/app/format.ts RICHNESS). */
export const SEAM_INTEREST = 40;
/** Every commentary is written by Opus (Nick, 2026-12-15). */
export const TOURNAMENT_COMMENTATOR = 'anthropic/claude-opus-5.5';

export interface Game {
  id: string;
  stage: Stage;
  /** Swiss: 1 on (0 for prior games). Playoff: 1 for the first playoff round, and so on to the final. */
  round: number;
  /** Its place in the round: in a playoff round, slots 2k and 2k+1 feed slot k of the next. */
  slot: number;
  a: string;
  /** Null for a bye. */
  b: string | null;
  status: GameStatus;
  /** Null for a draw, or while undecided. */
  winner: string | null;
  matchId: string | null;
  fixtureId: string | null;
  /** The void game this one plays again. */
  replayOf: string | null;
  /** When its fixture was queued. */
  started: number | null;
  note: string | null;
}

export interface ScheduleSettings {
  /** The most of its matches under way at once. */
  concurrent: number;
  /** The least time between one of its matches starting and the next. */
  gapMinutes: number;
  /** Matches start only between these local times ("08:00", "23:00"); null: at any time. `to` before `from` runs past midnight. */
  window: { from: string; to: string } | null;
  timeZone: string;
}

export interface TournamentConfig {
  /** Models by catalogue id, in seed order. */
  entrants: string[];
  rounds: number;
  playoff: PlayoffSize;
  commentary: CommentaryPlan;
  schedule: ScheduleSettings;
  /** The match settings every game is played with. */
  match: { map: string; tickCap: number | null; spendCapUsd: number | null };
  /** Matches already played that count as Swiss games, chosen when the tournament was made. */
  earlier: { since: number; matchIds: string[] } | null;
}

export interface Withdrawal { model: string; reason: string; at: number }

export interface Tournament {
  id: string;
  series: { slug: string; name: string; description: string | null };
  /** "2026-12"; a second one started in the same month is "2026-12-2". */
  month: string;
  name: string;
  status: TournamentStatus;
  startAt: number;
  created: number;
  config: TournamentConfig;
  withdrawn: Withdrawal[];
  games: Game[];
  winner: string | null;
  finished: number | null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ROMAN = ['', '', ' II', ' III', ' IV', ' V', ' VI', ' VII', ' VIII', ' IX'];
export const MONTH_KEY = /^(\d{4})-(\d{2})(?:-(\d))?$/;
export const SERIES_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

/** "Open Weights Cup Dec 2026"; the second that month "Open Weights Cup Dec 2026 II" (Nick, 2026-12-15: short months). */
export function tournamentName(series: string, month: string): string {
  const m = MONTH_KEY.exec(month);
  if (!m) return series;
  return `${series} ${MONTHS[Number(m[2]) - 1]} ${m[1]}${ROMAN[Number(m[3] ?? 1)] ?? ` ${m[3]}`}`;
}
/** The month key of a time, in `timeZone`. */
export function monthOf(ms: number, timeZone = 'Europe/London'): string {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit' }).formatToParts(new Date(ms));
  return `${parts.find((p) => p.type === 'year')!.value}-${parts.find((p) => p.type === 'month')!.value}`;
}
/** A series slug from its name: "Open Weights Cup" -> "open-weights-cup". */
export function slugOf(name: string): string {
  return name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
}

/** A game's result for one model: 1 won, 0.5 drew, 0 lost, null not counted (undecided, void, or not its game). */
function scoreFor(g: Game, model: string): number | null {
  if (g.a !== model && g.b !== model) return null;
  if (g.status === 'dropped') return g.winner === model ? 1 : null;
  if (g.status !== 'done') return null;
  if (g.b === null) return 1; // a bye
  return g.winner === null ? 0.5 : g.winner === model ? 1 : 0;
}
const counts = (g: Game) => g.stage !== 'playoff' && (g.status === 'done' || g.status === 'dropped');
const opponent = (g: Game, model: string) => (g.a === model ? g.b : g.a);
const pairKey = (a: string, b: string) => (a < b ? `${a}\n${b}` : `${b}\n${a}`);

export interface StandingRow {
  model: string;
  /** 1 on; withdrawn models last, unranked among themselves by this order only. */
  rank: number;
  wins: number; draws: number; losses: number; byes: number;
  /** Swiss and prior games counted, byes included. */
  played: number;
  points: number;
  /** Enemy bot value destroyed or captured over its counted games. Null when no game of its has a tally. */
  value: number | null;
  /** What put it above the next row on equal points: null when points did. */
  decidedBy: 'head-to-head' | 'value' | 'seed' | null;
  withdrawn: boolean;
}

/** `values`: per match id, the value each model took ([model] -> destroyed + captured), from the matches' tallies. */
export function standings(t: Pick<Tournament, 'config' | 'games' | 'withdrawn'>, values: ReadonlyMap<string, ReadonlyMap<string, number>> = new Map()): StandingRow[] {
  const out = new Map<string, StandingRow>();
  const seed = new Map(t.config.entrants.map((m, i) => [m, i]));
  const gone = new Set(t.withdrawn.map((w) => w.model));
  for (const model of t.config.entrants) out.set(model, { model, rank: 0, wins: 0, draws: 0, losses: 0, byes: 0, played: 0, points: 0, value: null, decidedBy: null, withdrawn: gone.has(model) });
  for (const g of t.games) {
    if (!counts(g)) continue;
    for (const side of [g.a, g.b]) {
      const row = side === null ? undefined : out.get(side);
      if (!row) continue;
      const s = scoreFor(g, row.model);
      if (s === null) continue;
      row.played++; row.points += s;
      if (g.b === null) row.byes++; else if (s === 1) row.wins++; else if (s === 0.5) row.draws++; else row.losses++;
      const v = g.matchId ? values.get(g.matchId)?.get(row.model) : undefined;
      if (v !== undefined) row.value = (row.value ?? 0) + v;
    }
  }
  // Head-to-head points among a group of models on the same points.
  const h2h = (model: string, group: Set<string>) => t.games.filter((g) => counts(g) && g.b !== null && (g.a === model || g.b === model) && group.has(opponent(g, model)!)).reduce((p, g) => p + (scoreFor(g, model) ?? 0), 0);
  const rows = [...out.values()];
  const groups = new Map<number, Set<string>>();
  for (const r of rows) if (!r.withdrawn) (groups.get(r.points) ?? groups.set(r.points, new Set()).get(r.points)!).add(r.model);
  const hh = new Map(rows.map((r) => [r.model, r.withdrawn ? 0 : h2h(r.model, groups.get(r.points)!)]));
  const cmp = (x: StandingRow, y: StandingRow): number =>
    Number(x.withdrawn) - Number(y.withdrawn) || y.points - x.points || hh.get(y.model)! - hh.get(x.model)! || (y.value ?? 0) - (x.value ?? 0) || seed.get(x.model)! - seed.get(y.model)!;
  rows.sort(cmp);
  rows.forEach((r, i) => {
    r.rank = i + 1;
    const next = rows[i + 1];
    if (!next || r.withdrawn || next.withdrawn || next.points !== r.points) return;
    r.decidedBy = hh.get(r.model)! !== hh.get(next.model)! ? 'head-to-head' : (r.value ?? 0) !== (next.value ?? 0) ? 'value' : 'seed';
  });
  return rows;
}

/** Pairs `order` (best first) so no pair has met, top down, backtracking; null when no such pairing exists. */
export function pairUp(order: readonly string[], met: ReadonlySet<string>): [string, string][] | null {
  if (order.length === 0) return [];
  const [first, ...rest] = order;
  for (let i = 0; i < rest.length; i++) {
    if (met.has(pairKey(first, rest[i]))) continue;
    const tail = pairUp([...rest.slice(0, i), ...rest.slice(i + 1)], met);
    if (tail) return [[first, rest[i]], ...tail];
  }
  return null;
}

/** The playoff seeds, in bracket order, slot by slot: [1, 4], [2, 3] for four; [1, 8], [4, 5], [2, 7], [3, 6] for eight. */
export function bracketOrder(size: number): [number, number][] {
  if (size === 2) return [[1, 2]];
  if (size === 4) return [[1, 4], [2, 3]];
  if (size === 8) return [[1, 8], [4, 5], [2, 7], [3, 6]];
  return [];
}
/** How many playoff rounds a playoff of `size` has. */
export const playoffRounds = (size: number): number => (size >= 2 ? Math.round(Math.log2(size)) : 0);

/** The new games to add, and whether the tournament is over, from where it stands: replays of void games, the next
 *  Swiss round once the one before is decided, then the playoff rounds. Ids come from `newId`. */
export function advance(t: Tournament, values: ReadonlyMap<string, ReadonlyMap<string, number>> = new Map(), newId: () => string = () => crypto.randomUUID()): { add: Game[]; winner: string | null } {
  const add: Game[] = [];
  const gone = new Set(t.withdrawn.map((w) => w.model));
  const game = (stage: Stage, round: number, slot: number, a: string, b: string | null, extra: Partial<Game> = {}): Game =>
    ({ id: newId(), stage, round, slot, a, b, status: b === null ? 'done' : 'waiting', winner: b === null ? a : null, matchId: null, fixtureId: null, replayOf: null, started: null, note: b === null ? 'Bye' : null, ...extra });
  // Void games are played again, unless a side has withdrawn since.
  const replayed = new Set(t.games.map((g) => g.replayOf).filter((x) => x));
  for (const g of t.games) {
    if (g.status !== 'void' || replayed.has(g.id) || g.b === null) continue;
    if (gone.has(g.a) || gone.has(g.b)) continue;
    add.push(game(g.stage, g.round, g.slot, g.a, g.b, { replayOf: g.id, note: g.note?.startsWith('Replay after a draw') ? g.note : 'Replay of a void match' }));
  }
  if (add.length) return { add, winner: null };
  const open = t.games.some((g) => g.status === 'waiting' || g.status === 'scheduled' || g.status === 'live');
  if (open) return { add, winner: null };
  const active = t.config.entrants.filter((m) => !gone.has(m));
  const swiss = t.games.filter((g) => g.stage === 'swiss');
  let round = swiss.reduce((r, g) => Math.max(r, g.round), 0);
  const played = (m: string) => t.games.filter((g) => counts(g) && (g.a === m || g.b === m)).length;
  const met = new Set(t.games.filter((g) => g.b !== null && g.stage !== 'playoff' && g.status !== 'void').map((g) => pairKey(g.a, g.b!)));
  // The Swiss stage: the next round that has anyone owed a game.
  while (round < t.config.rounds) {
    round++;
    const table = standings(t, values).filter((r) => !r.withdrawn).map((r) => r.model);
    const owed = table.filter((m) => played(m) < round);
    if (!owed.length) continue;
    const pool = [...owed];
    if (pool.length % 2) {
      // Fill the odd place with a model ahead on games that still has one to play, nearest on the table; else a bye.
      const extra = table.filter((m) => !owed.includes(m) && played(m) < t.config.rounds);
      const odd = owed[owed.length - 1];
      const pick = extra.find((m) => !met.has(pairKey(m, odd))) ?? extra[0];
      if (pick) { pool.push(pick); pool.sort((x, y) => table.indexOf(x) - table.indexOf(y)); }
    }
    let bye: string | null = null;
    if (pool.length % 2) {
      // The lowest-placed model that has not had a bye.
      const byes = new Set(t.games.filter((g) => g.b === null).map((g) => g.a));
      bye = [...pool].reverse().find((m) => !byes.has(m)) ?? pool[pool.length - 1];
      pool.splice(pool.indexOf(bye), 1);
    }
    const pairs = pairUp(pool, met) ?? pairUp(pool, new Set())!;
    pairs.forEach(([a, b], slot) => add.push(game('swiss', round, slot, a, b)));
    if (bye) add.push(game('swiss', round, pairs.length, bye, null));
    return { add, winner: null };
  }
  // The playoffs.
  const size = Math.min(t.config.playoff, active.length >= 8 ? 8 : active.length >= 4 ? 4 : active.length >= 2 ? 2 : 0);
  const table = standings(t, values).filter((r) => !r.withdrawn).map((r) => r.model);
  if (size < 2) return { add, winner: table[0] ?? null };
  const playoff = t.games.filter((g) => g.stage === 'playoff' && g.status !== 'void');
  const last = playoff.reduce((r, g) => Math.max(r, g.round), 0);
  if (last === 0) {
    bracketOrder(size).forEach(([x, y], slot) => add.push(game('playoff', 1, slot, table[x - 1], table[y - 1])));
    return { add, winner: null };
  }
  const decided = playoff.filter((g) => g.round === last);
  // A drawn playoff game is played again.
  for (const g of decided) {
    if (g.status === 'done' && g.winner === null && g.b !== null && !replayed.has(g.id)) add.push(game('playoff', g.round, g.slot, g.a, g.b, { replayOf: g.id, note: 'Replay after a draw' }));
  }
  if (add.length) return { add, winner: null };
  const winners = [...decided].filter((g) => g.winner !== null && !playoff.some((h) => h.replayOf === g.id)).sort((x, y) => x.slot - y.slot);
  if (last >= playoffRounds(size) || winners.length < 2) return { add, winner: winners[0]?.winner ?? null };
  for (let k = 0; k + 1 < winners.length; k += 2) add.push(game('playoff', last + 1, winners[k].slot >> 1, winners[k].winner!, winners[k + 1].winner!));
  return { add, winner: null };
}

/** Each entrant's final place, 1 best, once the tournament is over: the winner, the final's loser, then each earlier
 *  playoff round's losers sharing the place after (3rd= for both semi-final losers), then the rest in Swiss order.
 *  Withdrawn models have none. Before the end: the places decided so far (playoff losers), and null for the rest. */
export function places(t: Tournament, values: ReadonlyMap<string, ReadonlyMap<string, number>> = new Map()): Map<string, { place: number; shared: boolean } | null> {
  const out = new Map<string, { place: number; shared: boolean } | null>(t.config.entrants.map((m) => [m, null]));
  const gone = new Set(t.withdrawn.map((w) => w.model));
  const decided = t.games.filter((g) => g.stage === 'playoff' && (g.status === 'done' || g.status === 'dropped') && g.winner !== null && g.b !== null);
  const size = new Set(t.games.filter((g) => g.stage === 'playoff' && g.round === 1).map((g) => g.slot)).size * 2;
  const total = playoffRounds(size);
  if (t.winner) out.set(t.winner, { place: 1, shared: false });
  for (let r = total; r >= 1; r--) {
    const losers = decided.filter((g) => g.round === r && !t.games.some((h) => h.replayOf === g.id)).map((g) => (g.winner === g.a ? g.b! : g.a)).filter((m) => !gone.has(m));
    for (const m of losers) out.set(m, { place: 2 ** (total - r) + 1, shared: losers.length > 1 });
  }
  if (t.status !== 'done') return out;
  let next = Math.max(size, t.winner ? 1 : 0) + 1;
  for (const row of standings(t, values)) {
    if (row.withdrawn || out.get(row.model)) continue;
    out.set(row.model, { place: next++, shared: false });
  }
  return out;
}

/** "08:00" -> minutes after midnight. */
const minutesOf = (hhmm: string): number => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
export const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Minutes after local midnight in `timeZone`. */
export function localMinutes(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
  return Number(parts.find((p) => p.type === 'hour')!.value) * 60 + Number(parts.find((p) => p.type === 'minute')!.value);
}
/** Whether matches may start at `ms` under the window. */
export function inWindow(ms: number, s: ScheduleSettings): boolean {
  if (!s.window) return true;
  const now = localMinutes(ms, s.timeZone), from = minutesOf(s.window.from), to = minutesOf(s.window.to);
  return from <= to ? now >= from && now < to : now >= from || now < to;
}
/** The first minute at or after `ms` inside the window (a whole day's search, by the minute's worth of steps). */
export function nextOpen(ms: number, s: ScheduleSettings): number {
  if (inWindow(ms, s)) return ms;
  for (let k = 1; k <= 24 * 4; k++) { const at = ms + k * 15 * 60_000; if (inWindow(at, s)) return at - ((localMinutes(at, s.timeZone) % 15) * 60_000); }
  return ms;
}

/** The waiting games to start now: within the window, under the number at once and the gap since the last start, and
 *  never one whose model is already in one of the tournament's matches. Lowest round and slot first. */
export function startable(t: Tournament, now: number): Game[] {
  if (t.status !== 'running' || now < t.startAt || !inWindow(now, t.config.schedule)) return [];
  const s = t.config.schedule;
  const busy = t.games.filter((g) => g.status === 'scheduled' || g.status === 'live');
  const lastStart = t.games.reduce((x, g) => Math.max(x, g.started ?? 0), 0);
  if (busy.length >= s.concurrent || now - lastStart < s.gapMinutes * 60_000) return [];
  const playing = new Set(busy.flatMap((g) => [g.a, g.b]));
  const waiting = t.games.filter((g) => g.status === 'waiting').sort((x, y) => (x.stage === y.stage ? 0 : x.stage === 'playoff' ? 1 : -1) || x.round - y.round || x.slot - y.slot);
  for (const g of waiting) if (!playing.has(g.a) && !playing.has(g.b)) return [g];
  return [];
}

/** The next game to start within `lead` of `now`, and when: the first time the schedule (start, gap, window) allows
 *  it, if that is no later than `now + lead`. So a game can be queued ahead as a fixture for that time, whose players'
 *  setup or update turns then start early (Nick, 2026-12-17). Null when none can start by then. */
export function nextStart(t: Tournament, now: number, lead: number): { at: number; game: Game } | null {
  const s = t.config.schedule;
  const lastStart = t.games.reduce((x, g) => Math.max(x, g.started ?? 0), 0);
  const at = nextOpen(Math.max(now, t.startAt, lastStart + s.gapMinutes * 60_000), s);
  if (at > now + lead) return null;
  const [game] = startable(t, at);
  return game ? { at, game } : null;
}

/** A game still to come, known or not: for the schedule and the pages. `at`: when it is expected to start. */
export interface Slot {
  stage: 'swiss' | 'playoff';
  round: number;
  slot: number;
  /** Null until paired. */
  a: string | null; b: string | null;
  /** "Round 3", "Semi-final", "Final". */
  label: string;
  /** A placeholder's words for its sides: "paired when round 2 ends", "1st v 4th", "winners of the semi-finals". */
  pending: string | null;
  gameId: string | null;
  status: 'waiting' | 'scheduled' | 'live' | 'planned';
  at: number;
}

/** "Quarter-final", "Semi-final", "Final", or "Playoff round 1" for a size this does not name. */
export function playoffLabel(round: number, size: number): string {
  const left = playoffRounds(size) - round;
  return left === 0 ? 'Final' : left === 1 ? 'Semi-final' : left === 2 ? 'Quarter-final' : `Playoff round ${round}`;
}
export const stageLabel = (g: Pick<Game, 'stage' | 'round'>, size: number): string => (g.stage === 'prior' ? 'Counted from before' : g.stage === 'swiss' ? `Round ${g.round}` : playoffLabel(g.round, size));
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;

/** What is still to come, in order, each with an expected start: the games known now, then placeholders for the rest
 *  of the Swiss rounds and the playoffs. Expected times assume each match takes `matchMs` and follow the schedule
 *  settings (number at once, gap, window). */
export function upcoming(t: Tournament, now: number, matchMs = 100 * 60_000): Slot[] {
  if (t.status === 'done' || t.status === 'cancelled') return [];
  const s = t.config.schedule, size = t.config.playoff;
  const gone = new Set(t.withdrawn.map((w) => w.model));
  const active = t.config.entrants.filter((m) => !gone.has(m)).length;
  const known = t.games.filter((g) => (g.status === 'waiting' || g.status === 'scheduled' || g.status === 'live') && g.b !== null)
    .sort((x, y) => (x.stage === y.stage ? 0 : x.stage === 'playoff' ? 1 : -1) || x.round - y.round || x.slot - y.slot);
  const slots: Slot[] = known.map((g) => ({ stage: g.stage === 'playoff' ? 'playoff' : 'swiss', round: g.round, slot: g.slot, a: g.a, b: g.b, label: stageLabel(g, size), pending: null, gameId: g.id, status: g.status as Slot['status'], at: g.started ?? 0 }));
  // Placeholders: the Swiss rounds not yet paired, then the playoff rounds not yet known.
  const swissDone = t.games.filter((g) => g.stage === 'swiss').reduce((r, g) => Math.max(r, g.round), 0);
  const perRound = Math.floor(active / 2);
  for (let r = swissDone + 1; r <= t.config.rounds; r++) for (let k = 0; k < perRound; k++) slots.push({ stage: 'swiss', round: r, slot: k, a: null, b: null, label: `Round ${r}`, pending: `paired when ${r === 1 ? 'it starts' : `round ${r - 1} ends`}`, gameId: null, status: 'planned', at: 0 });
  const po = Math.min(size, active >= 8 ? 8 : active >= 4 ? 4 : active >= 2 ? 2 : 0);
  const poKnown = t.games.filter((g) => g.stage === 'playoff').reduce((r, g) => Math.max(r, g.round), 0);
  for (let r = Math.max(1, poKnown + 1); r <= playoffRounds(po); r++) {
    const n = po >> r;
    for (let k = 0; k < n; k++) {
      const pending = r === 1 ? bracketOrder(po)[k].map(ordinal).join(' v ') : `winners of the ${playoffLabel(r - 1, po).toLowerCase()}s`;
      slots.push({ stage: 'playoff', round: r, slot: k, a: null, b: null, label: playoffLabel(r, po), pending, gameId: null, status: 'planned', at: 0 });
    }
  }
  // Expected times: a simple run of the schedule. Live and queued games end `matchMs` after they started.
  const ends: number[] = slots.filter((x) => x.status === 'scheduled' || x.status === 'live').map((x) => x.at + matchMs);
  let clock = Math.max(now, t.startAt), lastStart = t.games.reduce((x, g) => Math.max(x, g.started ?? 0), 0);
  let roundEnd = 0, roundKey = '';
  for (const x of slots) {
    if (x.status === 'scheduled' || x.status === 'live') continue;
    const key = `${x.stage}${x.round}`;
    // A new round cannot start before every match of the one before has ended.
    if (key !== roundKey) { if (roundKey) clock = Math.max(clock, roundEnd, ...ends); roundKey = key; }
    ends.sort((p, q) => p - q);
    while (ends.length >= s.concurrent) clock = Math.max(clock, ends.shift()!);
    clock = nextOpen(Math.max(clock, lastStart + s.gapMinutes * 60_000), s);
    x.at = clock; lastStart = clock;
    ends.push(clock + matchMs);
    roundEnd = Math.max(roundEnd, clock + matchMs);
  }
  return slots;
}

/** How many games the tournament will play, priors left out: Swiss games still owed plus the playoffs. */
export function gamesToPlay(entrants: number, rounds: number, playoff: number, priors: number): { swiss: number; playoff: number } {
  const size = Math.min(playoff, entrants >= 8 ? 8 : entrants >= 4 ? 4 : entrants >= 2 ? 2 : 0);
  return { swiss: Math.max(0, Math.floor((entrants * rounds) / 2) - priors), playoff: size >= 2 ? size - 1 : 0 };
}
/** A sensible number of Swiss rounds for `n` models. */
export const suggestedRounds = (n: number): number => (n <= 2 ? 1 : n <= 4 ? 2 : n <= 8 ? 3 : n <= 16 ? 4 : 5);

/** The commentary a game's match asks for under a plan: none, always, or only at the Seam tier. */
export function commentaryFor(plan: CommentaryPlan, stage: Stage): { model: string; minInterest?: number } | null {
  if (plan === 'none') return null;
  if (stage === 'playoff' || plan === 'all') return { model: TOURNAMENT_COMMENTATOR };
  return plan === 'seam' ? { model: TOURNAMENT_COMMENTATOR, minInterest: SEAM_INTEREST } : null;
}

// ---- What the commentary is told ---------------------------------------------------------------------------------

export const stageOrder = (g: Pick<Game, 'stage' | 'round'>): number => (g.stage === 'prior' ? 0 : g.stage === 'swiss' ? 1 : 2) * 1000 + g.round;

/**
 * Where game `gameId` stands in its tournament, for the writers' room (src/commentary/form.ts): the stage, what it
 * decides, the standings and each contestant's games so far. Only games decided before `before` (the match's start)
 * count, so a commentary written later still knows only what was known as the match began: a game with a match
 * counts if that match finished before then (`finishedAt`), one without (a bye, a walkover) if its round came first.
 * `factions` are the match's sides, so the contestants are named as in the match; others by `labels`.
 */
export function matchContext(
  t: Tournament, gameId: string, before: number, finishedAt: ReadonlyMap<string, number>,
  factions: readonly { name: string; model?: string | null }[], labels: ReadonlyMap<string, string> = new Map(),
  values: ReadonlyMap<string, ReadonlyMap<string, number>> = new Map(),
): TournamentContext | null {
  const game = t.games.find((g) => g.id === gameId);
  if (!game || game.b === null) return null;
  const c = t.config, size = c.playoff, label = (g: Pick<Game, 'stage' | 'round'>) => stageLabel(g, size);
  const named = new Map(factions.filter((f) => f.model).map((f) => [f.model!, f.name]));
  const nameOf = (m: string) => named.get(m) ?? labels.get(m) ?? m.split('/').pop() ?? m;
  const earlier = t.games.filter((g) => g.id !== game.id && (g.status === 'done' || g.status === 'dropped')
    && (g.matchId ? (finishedAt.get(g.matchId) ?? Infinity) < before : stageOrder(g) < stageOrder(game)));
  const table = standings({ ...t, games: earlier }, values);
  const any = table.some((r) => r.played > 0);

  const rounds = c.rounds, names = Array.from({ length: playoffRounds(size) }, (_, i) => playoffLabel(i + 1, size).toLowerCase().replace(/-final$/, '-finals').replace(/^final$/, 'the final'));
  const format = `${c.entrants.length} models. ${rounds ? `${rounds} Swiss round${rounds === 1 ? '' : 's'}: each round pairs models on the same record that have not met yet. ` : ''}`
    + (size ? `Then the top ${size} play knockout playoffs (${names.join(', then ')}); a drawn playoff game is played again.` : 'No playoffs: whoever leads after the Swiss rounds wins.');
  let stakes: string;
  if (game.stage === 'playoff') {
    const left = playoffRounds(size) - game.round;
    stakes = left <= 0 ? `The winner takes the ${t.name}.` : `Knockout: the winner goes through to the ${playoffLabel(game.round + 1, size).toLowerCase()}, the loser is out.`;
  } else if (game.stage === 'swiss') {
    const last = game.round >= rounds;
    stakes = size
      ? `${last ? 'The last Swiss round' : `Swiss round ${game.round} of ${rounds}`}: ${last ? 'after it' : `after round ${rounds}`} the top ${size} go through to the playoffs.`
      : `${last ? 'The last round' : `Round ${game.round} of ${rounds}`}: ${last ? 'whoever leads after it wins the tournament' : `whoever leads after round ${rounds} wins the tournament`}.`;
  } else stakes = 'Played before the tournament began, and counted as one of its Swiss games.';

  const sides: TournamentSide[] = [];
  for (const model of [game.a, game.b]) {
    const games: TournamentGame[] = [];
    for (const g of [...earlier].sort((x, y) => stageOrder(x) - stageOrder(y))) {
      if (g.a !== model && g.b !== model) continue;
      const other = g.a === model ? g.b : g.a;
      const result: TournamentGame['result'] | null = g.b === null ? 'bye' : g.status === 'dropped' ? (g.winner === model ? 'walkover' : null) : g.winner === null ? 'drew' : g.winner === model ? 'won' : 'lost';
      if (result) games.push({ stage: label(g), opponent: other === null ? null : nameOf(other), result });
    }
    const row = table.find((r) => r.model === model);
    sides.push({
      faction: nameOf(model), rank: any && row && row.played ? row.rank : null,
      won: games.filter((g) => g.result === 'won' || g.result === 'bye' || g.result === 'walkover').length,
      lost: games.filter((g) => g.result === 'lost').length, drew: games.filter((g) => g.result === 'drew').length, games,
    });
  }
  return {
    name: t.name, ...(t.series.description ? { description: t.series.description } : {}), stage: label(game), format, stakes,
    table: any ? table.filter((r) => !r.withdrawn).map((r) => ({ name: nameOf(r.model), won: r.wins + r.byes, lost: r.losses, drew: r.draws })) : [],
    sides,
  };
}
