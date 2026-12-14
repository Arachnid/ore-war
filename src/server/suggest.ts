// Match suggestions for the admin's New match page: pairs of listed models worth a match next. A pair scores well
// when the two are close (the match is likely to be even), when they have not met (or not lately), and when little
// is known of them yet. A model's skill is its rating where a rated series gives it one, otherwise its form: the
// same rating system run over every finished match it played. Head-to-head comes from those matches too.
import { RATING, competitors, rateAll, shown, type ModelRating, type RatedMatch, type Skill } from './ratings';

export interface SuggestPlayer { model: string; label: string }
/** One suggested pairing. `a` and `b` are model ids; `record` is a's wins, b's wins and draws against each other. */
export interface Suggestion {
  a: string; b: string;
  score: number;
  /** How likely an even match is, 0 to 1 (the match quality of the rating system). */
  quality: number;
  /** Each side's skill as shown (the rating number), and whether it comes from rated series or only from form. */
  shown: [number, number]; rated: [boolean, boolean];
  met: number; record: [number, number, number]; lastMet: number | null;
  /** Why, in a few words each, best reason first. */
  reasons: string[];
}
/** `GET /api/admin/suggestions`. */
export interface SuggestionsPage { suggestions: Suggestion[] }
export const ADMIN_SUGGESTIONS_PATH = '/api/admin/suggestions';

/** How likely two skills are to draw: TrueSkill's match quality for two players. */
export function quality(a: Skill, b: Skill): number {
  const b2 = 2 * RATING.beta * RATING.beta, c2 = b2 + a.sigma * a.sigma + b.sigma * b.sigma;
  return Math.sqrt(b2 / c2) * Math.exp(-((a.mu - b.mu) ** 2) / (2 * c2));
}

const DAY = 86_400_000;
const fresh: Skill = { mu: RATING.mu0, sigma: RATING.sigma0 };

/** The best `limit` pairings of `players`, best first. `history`: finished matches with places (any, rated or not);
 *  `official`: the rated table. A model plays at most twice in the list, so it is not all one model's matches. */
export function suggestMatches(players: readonly SuggestPlayer[], history: readonly RatedMatch[], official: readonly ModelRating[], now: number, limit = 6): Suggestion[] {
  const form = new Map(rateAll([...history]).table.map((r) => [r.model, r]));
  const rated = new Map(official.map((r) => [r.model, r]));
  const skill = (m: string): Skill => rated.get(m) ?? form.get(m) ?? fresh;

  // Head-to-head, by unordered pair.
  const key = (x: string, y: string) => (x < y ? `${x}\n${y}` : `${y}\n${x}`);
  const meetings = new Map<string, { wins: Map<string, number>; draws: number; played: number; last: number }>();
  for (const m of history) {
    const field = competitors(m);
    if (!field) continue;
    for (let i = 0; i < field.length; i++) for (let j = i + 1; j < field.length; j++) {
      const [x, y] = [field[i], field[j]], k = key(x.model, y.model);
      const e = meetings.get(k) ?? { wins: new Map(), draws: 0, played: 0, last: 0 };
      e.played++; e.last = Math.max(e.last, m.finished);
      if (x.rank === y.rank) e.draws++;
      else { const w = x.rank < y.rank ? x.model : y.model; e.wins.set(w, (e.wins.get(w) ?? 0) + 1); }
      meetings.set(k, e);
    }
  }

  const all: Suggestion[] = [];
  for (let i = 0; i < players.length; i++) for (let j = i + 1; j < players.length; j++) {
    const a = players[i].model, b = players[j].model, sa = skill(a), sb = skill(b);
    const q = quality(sa, sb), e = meetings.get(key(a, b));
    const met = e?.played ?? 0, lastMet = e ? e.last : null;
    const unknown = (sa.sigma + sb.sigma) / (2 * RATING.sigma0);
    let score = q + 0.15 * unknown;
    const reasons: string[] = [];
    if (!met) { score += 0.25; reasons.push('Never met'); }
    else {
      score -= 0.06 * Math.min(met, 5);
      if (now - lastMet! < DAY) { score -= 0.3; reasons.push('Met in the last day'); }
    }
    const ra = rated.has(a), rb = rated.has(b);
    if (q >= 0.4) reasons.push(ra && rb ? 'Close ratings' : 'Close on form');
    if (unknown > 0.8) reasons.push('Little known of either');
    if (met) {
      const wa = e!.wins.get(a) ?? 0, wb = e!.wins.get(b) ?? 0;
      reasons.push(`Met ${met} time${met === 1 ? '' : 's'}: ${wa}-${wb}${e!.draws ? `-${e!.draws}` : ''}`);
    }
    all.push({
      a, b, score: Math.round(score * 1000) / 1000, quality: Math.round(q * 1000) / 1000,
      shown: [shown(sa), shown(sb)], rated: [ra, rb], met, record: [e?.wins.get(a) ?? 0, e?.wins.get(b) ?? 0, e?.draws ?? 0], lastMet, reasons,
    });
  }
  all.sort((x, y) => y.score - x.score || (x.a + x.b < y.a + y.b ? -1 : 1));
  const out: Suggestion[] = [], uses = new Map<string, number>();
  for (const s of all) {
    if (out.length >= limit) break;
    if ((uses.get(s.a) ?? 0) >= 2 || (uses.get(s.b) ?? 0) >= 2) continue;
    out.push(s);
    uses.set(s.a, (uses.get(s.a) ?? 0) + 1); uses.set(s.b, (uses.get(s.b) ?? 0) + 1);
  }
  return out;
}
