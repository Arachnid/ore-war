// Model ratings: a skill estimate per model, worked out from the finished matches. Pure code with nothing from Node
// or Workers, so the Worker (cloud/), the local stand-in (scripts/dev-hosted.ts) and the pages can all use it.
//
// The system is the Weng-Lin Bayesian rating with the Plackett-Luce model (the "OpenSkill" default): each model has
// a mean `mu` and an uncertainty `sigma`; one match of any number of factions, draws included, moves every model in
// it at once. Why this and not Elo is in docs/decisions.md ("Model ratings"). tests/ratings.test.ts holds this file
// to the `openskill` package's numbers.
//
// What is rated is a pair of a rated series (see `seriesMatches`), not a single match (see RATE_SINGLE_MATCHES).
// Ratings are never stored: they are a fold over those results, oldest first, so they cannot drift from the
// match list, two matches ending together cannot race, and a change to the numbers below re-rates everything.

/** The numbers of the system. `mu0`, `sigma0`: a model nobody has seen. `beta`: how much one match's result varies
 *  around skill. `tau`: uncertainty added before every match, so a rating never freezes. */
export const RATING = {
  mu0: 25,
  sigma0: 25 / 3,
  beta: 25 / 6,
  tau: 25 / 300,
  /** A match can shrink a variance to no less than this fraction of itself. */
  minShrink: 0.0001,
  /** The number shown is `base + scale × (mu − 3 sigma)`: a model starts at `base` and has to earn the rest. */
  base: 1000,
  scale: 40,
} as const;

export interface Skill { mu: number; sigma: number }

/** The one number to show and sort by: the skill the model is very likely to have at least, on the scale people know
 *  from Elo. It rises with wins and with certainty, so two lucky matches do not top the table. */
export const shown = (s: Skill): number => Math.round(RATING.base + RATING.scale * (s.mu - 3 * s.sigma));
/** The spread to show beside it ("± n"): three sigma on the shown scale. */
export const spread = (s: Skill): number => Math.round(RATING.scale * 3 * s.sigma);

/** One match's update. `ranks[i]` is competitor i's rank: lower is better, equal is a draw; only the order counts. */
export function rate(skills: Skill[], ranks: number[]): Skill[] {
  const before = skills.map((s) => ({ mu: s.mu, sigma: Math.sqrt(s.sigma * s.sigma + RATING.tau * RATING.tau) }));
  const c = Math.sqrt(before.reduce((sum, s) => sum + s.sigma * s.sigma + RATING.beta * RATING.beta, 0));
  const strength = before.map((s) => Math.exp(s.mu / c));
  // For each competitor q: the strength of everyone who did no better than q, and how many share q's rank.
  const field = ranks.map((r) => strength.reduce((sum, e, i) => (ranks[i] >= r ? sum + e : sum), 0));
  const shared = ranks.map((r) => ranks.filter((x) => x === r).length);
  return before.map((s, i) => {
    let omega = 0, delta = 0;
    ranks.forEach((r, q) => {
      if (r > ranks[i]) return;
      const share = strength[i] / field[q];
      omega += ((q === i ? 1 : 0) - share) / shared[q];
      delta += (share * (1 - share)) / shared[q];
    });
    const variance = s.sigma * s.sigma;
    return {
      mu: s.mu + (variance / c) * omega,
      sigma: s.sigma * Math.sqrt(Math.max(1 - (variance / (c * c)) * (s.sigma / c) * delta, RATING.minShrink)),
    };
  });
}

// ---- Which matches count ----

/** What a rating needs to know of a finished match. */
export interface RatedMatch {
  id: string;
  /** Set when this is not a match but one pair of a rated series (series.ts): the series' id. */
  series?: string;
  /** Milliseconds since 1970. */
  finished: number;
  /** In faction order. `model`: the name the runner reported (`scripted` for a scripted faction). */
  factions: { name: string; model: string | null; place: number | null }[];
}

/** Whether a single match can count towards the ratings at all. It cannot (the owner's decision, 2026-12-13): one
 *  match between two models is close to noise, so only the pairs of a rated series (series.ts) move a rating, and
 *  matches are for watching. With this off no match is marked rated and none is folded in, whatever its row says.
 *  The rules below are what would apply to matches again if it were turned on. */
export const RATE_SINGLE_MATCHES: boolean = false;

/** Whether a new match would be fit to count, from its request. Models are called through the gateway by their
 *  catalogue names, so a faction is the model it says it is; the exception is a custom endpoint ("custom-…"), which
 *  answers as whatever its owner points it at, so such a match never is. Nor is one kept out of the gallery, so
 *  every rating can be checked against matches anyone can watch. */
export function eligible(factions: { model?: string | null }[], isPublic: boolean): boolean {
  return isPublic && factions.every((f) => !f.model?.startsWith('custom-'));
}
/** Whether a new match can count: never while single matches are not rated. */
export function rateable(factions: { model?: string | null }[], isPublic: boolean): boolean {
  return RATE_SINGLE_MATCHES && eligible(factions, isPublic);
}
/** Whether a match that could count does, now that it is over: it finished with a result, and nobody stopped it
 *  (stopping a match you are winning must not be a way to bank it; the spend cap, set beforehand, is fine). */
export function counts(m: { rateable: boolean; done: boolean; stopped?: string | null; places: (number | null)[] | null }): boolean {
  return m.rateable && m.done && m.stopped !== 'stop-requested' && !!m.places?.length && m.places.every((p) => typeof p === 'number');
}

/** A series as things to rate: one result for each pair whose verdict counts (`rated`: enough games on enough maps,
 *  setups of different models). The pair's verdict is the whole result: the setup that is ahead wins, and a pair the
 *  games do not separate is a draw. However many games a pair played it moves the ratings once, because the games
 *  are not independent samples of two models: they are one prep of each, measured well.
 *  `finished`: when the series was added, which is its place in the order of the fold. */
export function seriesMatches(id: string, finished: number, s: { entries: { id: string; model: string }[]; pairs: { a: string; b: string; verdict: 'ahead' | 'behind' | 'even'; rated: boolean }[] }): RatedMatch[] {
  const modelOf = new Map(s.entries.map((e) => [e.id, e.model]));
  return s.pairs.flatMap((p, k): RatedMatch[] => (!p.rated ? [] : [{
    id: `${id}.${k + 1}`, series: id, finished,
    factions: [{ name: p.a, model: modelOf.get(p.a) ?? null, place: p.verdict === 'behind' ? 1 : 0 }, { name: p.b, model: modelOf.get(p.b) ?? null, place: p.verdict === 'ahead' ? 1 : 0 }],
  }]));
}

/** The competitors of a match: its models, each once. A model playing several factions is one competitor placed at
 *  the average of its factions' places. Null when nothing can be learned: an unknown model or place, or one model
 *  against itself. */
export function competitors(m: RatedMatch): { model: string; rank: number; factions: string[] }[] | null {
  const by = new Map<string, { places: number[]; factions: string[] }>();
  for (const f of m.factions) {
    if (!f.model || typeof f.place !== 'number') return null;
    const entry = by.get(f.model) ?? { places: [], factions: [] };
    entry.places.push(f.place);
    entry.factions.push(f.name);
    by.set(f.model, entry);
  }
  if (by.size < 2) return null;
  return [...by].map(([model, e]) => ({ model, rank: e.places.reduce((a, b) => a + b, 0) / e.places.length, factions: e.factions }));
}

// ---- The table ----

/** One model's line of the table, and what `GET /api/ratings` lists. */
export interface ModelRating extends Skill {
  model: string;
  /** `shown(mu, sigma)`: the number to display and the order of the table. */
  rating: number;
  /** "± this" beside it. */
  spread: number;
  matches: number;
  /** Alone in first place; sharing first place; anything else. */
  wins: number; draws: number; losses: number;
  /** When its last rated match finished. */
  lastPlayed: number;
}

/** What one match did to one model. */
export interface RatingChange {
  /** The match's id; for a pair of a rated series, the series' id, a dot and the pair's number. */
  match: string;
  /** Set when the change came from a pair of a rated series, not a match: the series' id (`GET /api/series/:id`). */
  series?: string;
  finished: number;
  model: string;
  /** The factions it played in this match. */
  factions: string[];
  /** 0 best among the match's models; models that drew share one. */
  place: number;
  /** The other models in the match. */
  opponents: string[];
  before: number; after: number;
  mu: number; sigma: number;
}

export interface Ratings {
  /** Best first. */
  table: ModelRating[];
  /** Every change, in the order the matches finished. */
  changes: RatingChange[];
}

/** Rates every match that can be rated, oldest first (by finish time, then id, so the order is the same every time). */
export function rateAll(matches: RatedMatch[]): Ratings {
  const table = new Map<string, ModelRating>();
  const changes: RatingChange[] = [];
  const ordered = [...matches].sort((a, b) => a.finished - b.finished || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const m of ordered) {
    const field = competitors(m);
    if (!field) continue;
    const rows = field.map((c) => {
      let row = table.get(c.model);
      if (!row) {
        const fresh = { mu: RATING.mu0, sigma: RATING.sigma0 };
        row = { model: c.model, ...fresh, rating: shown(fresh), spread: spread(fresh), matches: 0, wins: 0, draws: 0, losses: 0, lastPlayed: m.finished };
        table.set(c.model, row);
      }
      return row;
    });
    const after = rate(rows, field.map((c) => c.rank));
    const best = Math.min(...field.map((c) => c.rank));
    const atBest = field.filter((c) => c.rank === best).length;
    field.forEach((c, i) => {
      const row = rows[i], before = row.rating;
      Object.assign(row, after[i], { rating: shown(after[i]), spread: spread(after[i]), matches: row.matches + 1, lastPlayed: m.finished });
      if (c.rank > best) row.losses++;
      else if (atBest > 1) row.draws++;
      else row.wins++;
      changes.push({
        match: m.id, ...(m.series ? { series: m.series } : {}), finished: m.finished, model: c.model, factions: c.factions,
        place: field.filter((o) => o.rank < c.rank).length,
        opponents: field.filter((o) => o !== c).map((o) => o.model),
        before, after: row.rating, mu: row.mu, sigma: row.sigma,
      });
    });
  }
  return {
    table: [...table.values()].sort((a, b) => b.rating - a.rating || b.mu - a.mu || (a.model < b.model ? -1 : 1)),
    changes,
  };
}

// ---- The API (served by the Worker and the local stand-in) ----

/** `GET /api/ratings`: the table, best first. */
export interface RatingsPage { models: ModelRating[]; /** Rated matches behind the table. */ matches: number }
/** `GET /api/ratings/model?name=<model>`: one model's line and its matches, newest first. 404 for a model with none. */
export interface ModelRatingPage { model: ModelRating; /** Its position in the table, 1 best. */ position: number; history: RatingChange[] }
/** `GET /api/matches/:id/ratings`: what the match did to each of its models; empty for a match that is not rated. */
export interface MatchRatingsPage { changes: RatingChange[] }

export const ratingsPath = '/api/ratings';
export const modelRatingPath = (model: string): string => `/api/ratings/model?name=${encodeURIComponent(model)}`;
/** What a series did to each model, pair by pair in the order of its pairs. */
export function seriesRatingsPage(r: Ratings, id: string): MatchRatingsPage {
  return { changes: r.changes.filter((c) => c.series === id) };
}
export const matchRatingsPath = (id: string): string => `/api/matches/${id}/ratings`;

export function ratingsPage(r: Ratings): RatingsPage {
  return { models: r.table, matches: new Set(r.changes.map((c) => c.match)).size };
}
export function modelRatingPage(r: Ratings, model: string): ModelRatingPage | null {
  const at = r.table.findIndex((m) => m.model === model);
  if (at < 0) return null;
  return { model: r.table[at], position: at + 1, history: r.changes.filter((c) => c.model === model).reverse() };
}
export function matchRatingsPage(r: Ratings, id: string): MatchRatingsPage {
  return { changes: r.changes.filter((c) => c.match === id) };
}
