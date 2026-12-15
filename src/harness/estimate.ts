// What a dev-box match, and its commentary, will likely cost and can cost at most, from list prices and the caps.
//
// "Likely" prices a typical session, measured from the gateway's logs of 18 dev-box sides and 6 Opus commentaries on
// 13-14 Dec 2026 (thread "Cut AI Gateway spend"). Their cost was mostly prompt tokens read again from the cache on every
// call (contexts of 35K-185K tokens), then output; uncached prompt tokens were few. A side's spend varied about 0.6x to
// 2x around the typical one, so "likely" is that band. "At most" is a side that spends every token of its budgets,
// with the match part stopped at its hidden dollar ceiling, and the match as a whole stopped by its spend cap.
import { HARNESS } from '../config';
import { PRICES, usd, type Price, type Usage } from './spend';

/** One typical dev-box side over a whole match and its debrief, no setup turn: for a model whose prompt is cached only
 *  where the request marks it (Anthropic's), which writes to the cache what is new on each call... */
export const TYPICAL_SIDE: Usage = { calls: 90, input: 4_750_000, cacheRead: 4_500_000, cacheWrite: 200_000, output: 30_000 };
/** ...and for one that caches on its own, which misses the cache more often (Gemini's, Kimi's, GLM's and the rest). */
export const TYPICAL_SIDE_IMPLICIT: Usage = { calls: 110, input: 4_750_000, cacheRead: 4_300_000, cacheWrite: 0, output: 35_000 };
/** Whether a model's prompt is cached only where marked. */
export const marksCache = (model: string): boolean => model.startsWith('anthropic/');
/** A typical setup turn: a new player's first prep in its repository, before its first match. */
export const TYPICAL_SETUP: Usage = { calls: 40, input: 2_000_000, cacheRead: 1_900_000, cacheWrite: 90_000, output: 15_000 };
/** A typical commentary session with its writers' room. */
export const TYPICAL_COMMENTARY: Usage = { calls: 50, input: 2_600_000, cacheRead: 2_500_000, cacheWrite: 90_000, output: 35_000 };
/** The likely band around a typical session. */
export const BAND = { low: 0.6, high: 2 } as const;
/** In a session that spends its whole token budget: output's share of the budget, and how many tokens are read again
 *  from the cache for each budget token (seen: 3 to 43). The rest of the budget is prompt written to the cache. */
export const WORST = { outputShare: 0.15, cacheReadsPerToken: 30 } as const;

export interface Range { low: number; high: number }
export interface SideEstimate {
  model: string;
  /** Dollars, or null when the model has no list price. */
  likely: Range | null;
  most: number | null;
  /** What a setup turn adds, for a model's first match. */
  setup: { likely: Range; most: number } | null;
}
export interface Estimate {
  sides: SideEstimate[];
  /** Models with no list price: their spend is not counted, by these figures or by the spend cap. */
  unpriced: string[];
  /** The priced sides together, setup turns left out. `most` is held to the spend cap. */
  match: { likely: Range; most: number; capped: boolean } | null;
  /** What setup turns add if every model is new. */
  setup: { likely: Range; most: number } | null;
  commentary: { model: string; likely: Range | null; most: number | null } | null;
}

const band = (v: number): Range => ({ low: v * BAND.low, high: v * BAND.high });
const add = (a: Range, b: Range): Range => ({ low: a.low + b.low, high: a.high + b.high });

/** The cost of a session that spends all of `tokens` (counted as budgetTokens counts them). */
export function spentAll(tokens: number, p: Price): number {
  const output = tokens * WORST.outputShare, written = tokens - output, read = tokens * WORST.cacheReadsPerToken;
  return usd({ calls: 0, input: written + read, cacheRead: read, cacheWrite: written, output }, p)!;
}

export interface EstimateInput {
  /** The model of each dev-box side. */
  models: readonly string[];
  /** The match's spend cap, all sides together, in dollars. */
  spendCapUsd?: number;
  commentary?: { model: string; maxUsd: number } | null;
  prices?: Record<string, Price>;
}

export function estimate(o: EstimateInput): Estimate {
  const prices = o.prices ?? PRICES;
  const sides: SideEstimate[] = [], unpriced: string[] = [];
  for (const model of o.models) {
    const p = prices[model];
    if (!p) { if (model && !unpriced.includes(model)) unpriced.push(model); sides.push({ model, likely: null, most: null, setup: null }); continue; }
    const most = Math.min(spentAll(HARNESS.matchTokens, p), HARNESS.matchUsd) + spentAll(HARNESS.devbox.debriefTokens, p);
    sides.push({ model, likely: band(usd(marksCache(model) ? TYPICAL_SIDE : TYPICAL_SIDE_IMPLICIT, p)!), most, setup: { likely: band(usd(TYPICAL_SETUP, p)!), most: spentAll(HARNESS.devbox.setupTokens, p) } });
  }
  const priced = sides.filter((s) => s.likely);
  let match: Estimate['match'] = null, setup: Estimate['setup'] = null;
  if (priced.length) {
    const likely = priced.reduce((a, s) => add(a, s.likely!), { low: 0, high: 0 });
    const sum = priced.reduce((a, s) => a + s.most!, 0);
    const capped = o.spendCapUsd !== undefined && o.spendCapUsd < sum;
    match = { likely, most: capped ? o.spendCapUsd! : sum, capped };
    setup = { likely: priced.reduce((a, s) => add(a, s.setup!.likely), { low: 0, high: 0 }), most: priced.reduce((a, s) => a + s.setup!.most, 0) };
  }
  let commentary: Estimate['commentary'] = null;
  if (o.commentary) {
    const p = prices[o.commentary.model];
    commentary = { model: o.commentary.model, likely: p ? band(usd(TYPICAL_COMMENTARY, p)!) : null, most: p ? o.commentary.maxUsd : null };
  }
  return { sides, unpriced, match, setup, commentary };
}

/** A spend cap that lets every priced side spend its whole token budget (match and debrief), so the token budget, not
 *  the cap, is what ends a normal match: whole dollars, no less than `floor`, no more than `ceiling`. */
export function fittingCap(models: readonly string[], floor: number, ceiling: number, prices: Record<string, Price> = PRICES): number {
  const most = estimate({ models, prices }).sides.reduce((a, s) => a + (s.most ?? 0), 0);
  return Math.min(ceiling, Math.max(floor, Math.ceil(most)));
}

/** Dollars as the estimate shows them: cents below $10, whole dollars from there. */
export const dollars = (v: number): string => (v < 10 ? `$${v.toFixed(2)}` : `$${Math.round(v)}`);
/** A likely band, "$a to $b". */
export const range = (r: Range): string => `${dollars(r.low)} to ${dollars(r.high)}`;

/** The match and its commentary together, setup turns left out: the cost the New match page puts first. Null when
 *  neither has a price. */
export function estimateTotal(e: Estimate): { likely: Range; most: number } | null {
  const parts: { likely: Range; most: number }[] = [];
  if (e.match) parts.push(e.match);
  if (e.commentary?.likely) parts.push({ likely: e.commentary.likely, most: e.commentary.most ?? 0 });
  if (!parts.length) return null;
  // A likely figure past the most it can cost (the spend cap) is held to that.
  const likely = parts.reduce((a, p) => add(a, { low: Math.min(p.likely.low, p.most), high: Math.min(p.likely.high, p.most) }), { low: 0, high: 0 });
  return { likely, most: parts.reduce((a, p) => a + p.most, 0) };
}

/** The estimate in plain words, one sentence per entry. */
export function estimateLines(e: Estimate): string[] {
  const lines: string[] = [];
  if (!e.sides.length) lines.push('Scripted factions call no model, so the match costs nothing.');
  for (const s of e.sides) if (s.likely) lines.push(`${s.model}: likely ${range(s.likely)}, at most about ${dollars(s.most!)}.`);
  if (e.match && (e.sides.length > 1 || e.match.capped)) lines.push(`The match: likely ${range(e.match.likely)}, at most about ${dollars(e.match.most)}${e.match.capped ? ', where the spend cap stops it (the last wake-up can take it a little over)' : ''}.`);
  if (e.setup) lines.push(`A model's first match also has its setup turn: ${e.sides.length > 1 ? 'for all of them, ' : ''}likely ${range(e.setup.likely)} more, at most about ${dollars(e.setup.most)}.`);
  if (e.unpriced.length) lines.push(`No list price is built in for ${e.unpriced.join(', ')}, so its spend is not counted here or towards the spend cap; the gateway's log shows what it really cost.`);
  const c = e.commentary;
  if (c) lines.push(c.likely ? `The commentary by ${c.model}: likely ${range(c.likely)}, at most ${dollars(c.most!)} (its spending limit).` : `The commentary by ${c.model}: no list price is built in, so its spending limit cannot act; the tool-call limit is what stops it.`);
  if (e.match || c?.likely) lines.push('Likely figures come from the matches and commentaries played so far, at list prices.');
  return lines;
}

/** A tournament's cost: its games to play, priced as an average pairing of its entrants, and its commentaries. */
export interface TournamentEstimate {
  swiss: { games: number; likely: Range; most: number };
  playoff: { games: number; likely: Range; most: number };
  /** `games`: commentaries likely written; `upTo`: the most there can be. */
  commentary: { games: number; upTo: number; likely: Range; most: number };
  /** Room for void matches played again: `games` at the likely rate, within `share` of the rest. */
  margin: { share: number; games: number; likely: Range; most: number };
  total: { likely: Range; most: number };
  unpriced: string[];
}
/** The share of Swiss matches guessed to reach the Seam tier and so get a commentary under that plan. */
export const SEAM_SHARE = 0.5;
export const VOID_MARGIN = 0.1;

export function estimateTournament(o: { models: readonly string[]; swiss: number; playoff: number; commentary: 'playoffs' | 'seam' | 'all' | 'none'; commentaryMaxUsd: number; prices?: Record<string, Price> }): TournamentEstimate {
  const e = estimate({ models: o.models, prices: o.prices, commentary: { model: 'anthropic/claude-opus-5.5', maxUsd: o.commentaryMaxUsd } });
  const priced = e.sides.filter((s) => s.likely);
  // An average game: two average sides. At most: the two dearest sides both spend their whole budgets.
  const side = priced.length ? { low: priced.reduce((a, s) => a + s.likely!.low, 0) / priced.length, high: priced.reduce((a, s) => a + s.likely!.high, 0) / priced.length } : { low: 0, high: 0 };
  const dearest = priced.map((s) => s.most!).sort((a, b) => b - a);
  const gameMost = (dearest[0] ?? 0) + (dearest[1] ?? dearest[0] ?? 0);
  const games = (n: number) => ({ games: n, likely: { low: 2 * side.low * n, high: 2 * side.high * n }, most: gameMost * n });
  const swiss = games(o.swiss), playoff = games(o.playoff);
  const upTo = o.commentary === 'none' ? 0 : o.commentary === 'playoffs' ? o.playoff : o.playoff + o.swiss;
  const likelyN = o.commentary === 'seam' ? o.playoff + Math.round(o.swiss * SEAM_SHARE) : upTo;
  const one = e.commentary?.likely ?? { low: 0, high: 0 };
  const commentary = { games: likelyN, upTo, likely: { low: one.low * likelyN, high: one.high * likelyN }, most: (e.commentary?.most ?? 0) * upTo };
  const all = o.swiss + o.playoff, voids = Math.ceil(all * VOID_MARGIN);
  const margin = { share: VOID_MARGIN, ...games(voids) };
  const total = {
    likely: { low: swiss.likely.low + playoff.likely.low + commentary.likely.low + margin.likely.low, high: swiss.likely.high + playoff.likely.high + commentary.likely.high + margin.likely.high },
    most: swiss.most + playoff.most + commentary.most + margin.most,
  };
  return { swiss, playoff, commentary, margin, total, unpriced: e.unpriced };
}
