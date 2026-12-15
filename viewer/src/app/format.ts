// Small pure helpers for what the gallery shows.
import type { FactionSpend, MatchInfo } from './api';
import { modelLabel } from './names';
import { TICKS_PER_SECOND } from '../controller';
import { parseRandomMapName } from '../../../src/sim/mapgen';

export function ordinal(n: number): string {
  const t = n % 100, u = n % 10;
  return `${n}${t >= 11 && t <= 13 ? 'th' : u === 1 ? 'st' : u === 2 ? 'nd' : u === 3 ? 'rd' : 'th'}`;
}

/** A place as the API gives it (0 best) in words: "1st", or "1st=" when another faction shares it (a draw).
 *  Empty when the faction has no place yet. */
export function placeLabel(place: number | null | undefined, all: readonly (number | null | undefined)[]): string {
  if (typeof place !== 'number' || !Number.isInteger(place) || place < 0) return '';
  return ordinal(place + 1) + (all.filter((p) => p === place).length > 1 ? '=' : '');
}
export const placeLabels = (places: readonly (number | null | undefined)[]): string[] => places.map((p) => placeLabel(p, places));

/** Places in a table sorted best first: equal ratings share a place, shown "=1", and the next place skips past them. */
export function standingPlaces(ratings: readonly number[]): string[] {
  return ratings.map((r) => {
    const first = ratings.indexOf(r), shared = ratings.lastIndexOf(r) !== first;
    return `${shared ? '=' : ''}${first + 1}`;
  });
}

/** Adds up the factions' list-price spend. `partial`: some faction's cost is not known (its model has no list price). */
export function spendTotal(spend: readonly FactionSpend[] | null | undefined): { usd: number | null; partial: boolean } {
  const known = (spend ?? []).map((s) => s.usd).filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0); // below nothing is a miscount, not a refund
  if (!known.length) return { usd: null, partial: false };
  return { usd: known.reduce((a, b) => a + b, 0), partial: known.length < spend!.length };
}

export function formatUsd(usd: number): string { return `$${usd.toFixed(2)}`; }

/** A wall-clock time, short: "40 s", "12 min", "1 h 5 min". */
export function durationText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const min = Math.round(s / 60);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
}

/** A token count, short: 950, 12k, 1.4M. */
export function tokensText(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

/** A model's spend per match, for its page: model calls and tokens, and cost; null with no matches. */
export function spendPerMatch(s: { matches: number; calls: number; input: number; output: number; usd: number; priced: number; ms?: number; timed?: number } | null): { calls: string; tokens: string; cost: string; time: string } | null {
  if (!s || s.matches <= 0) return null;
  const per = (n: number) => n / s.matches;
  return {
    calls: String(Math.round(per(s.calls))),
    tokens: `${tokensText(per(s.input))} in · ${tokensText(per(s.output))} out`,
    cost: s.priced > 0 ? formatUsd(s.usd / s.priced) : '–',
    time: s.timed && s.ms !== undefined ? durationText(s.ms / s.timed) : '–',
  };
}
/** "$1.23", "$1.23+" when some of it is unknown, "–" when none of it is known. */
export function spendLabel(spend: readonly FactionSpend[] | null | undefined): string {
  const t = spendTotal(spend);
  return t.usd === null ? '–' : formatUsd(t.usd) + (t.partial ? '+' : '');
}

/** The date a match is listed under: when it finished, or else when it was made. Null when neither parses. */
export function matchDate(m: Pick<MatchInfo, 'created' | 'finished'>): Date | null {
  for (const v of [m.finished, m.created]) {
    const d = typeof v === 'number' ? new Date(v) : null;
    if (d && !Number.isNaN(d.getTime())) return d;
  }
  return null;
}

/** How long a match ran, in match time, and the most it could have: "1:45 of 6:40". */
export function lengthLabel(m: Pick<MatchInfo, 'ticks' | 'tickCap'>): string {
  if (typeof m.ticks !== 'number') return '–';
  return matchClock(m.ticks) + (typeof m.tickCap === 'number' ? ` of ${matchClock(m.tickCap)}` : '');
}

/** A map's name for people: a named map's own ("highlands"); none for a generated one, whose name ("random-2p-632")
 *  only says how to make it again. */
export const mapLabel = (name: string): string => (parseRandomMapName(name) ? '' : name);

/** A finished match in a line: who beat whom, by model, or by faction name when the models are the same.
 *  `winners` are the names to set in bold. Empty when the match has no result. */
/** A share of 1 as a whole percentage. */
export const pct = (x: number): string => `${Math.round(x * 100)}%`;
/** Who a series' verdict favours, in words: `a` and `b` are the two sides, the verdict is a's. */
export const verdictWord = (v: 'ahead' | 'behind' | 'even', a: string, b: string): string => (v === 'ahead' ? a : v === 'behind' ? b : 'Not separated');
/** A series named by who played: its models, best known first as entered. */
export function seriesTitle(s: { entries: { model: string }[] }): string {
  const models = [...new Set(s.entries.map((e) => String(e.model)))];
  return models.length === 0 ? 'A series' : models.length <= 3 ? models.join(' v ') : `${models.length} models`;
}

export function resultWords(factions: MatchInfo['factions']): { text: string; winners: string[] } {
  const list = Array.isArray(factions) ? factions : [];
  if (!list.length || list.some((f) => typeof f.place !== 'number')) return { text: '', winners: [] };
  const models = list.map((f) => modelLabel(f.model));
  const labels = new Set(models).size === models.length ? models : list.map((f) => String(f.name));
  const won = labels.filter((_, i) => list[i].place === 0), rest = labels.filter((_, i) => list[i].place !== 0);
  const and = (names: string[]) => (names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
  if (!rest.length) return { text: `${and(won)} drew`, winners: [] };
  return { text: `${and(won)} beat ${and(rest)}`, winners: won };
}

/** Whether a match's game is over though the match is not yet on record as done: the agents' debriefs or the
 *  commentary still to come. Its result (each side's place) and its replay are already had, so it is shown as
 *  finished, played from its replay, not followed live. */
/** A void match's reason as the site shows it: the match has no result and counts in no ranking, so it is "Unranked". */
export function unrankedWords(reason: unknown): string {
  return `Unranked: ${String(reason).replace(/^Void:\s*/, '')}`;
}

export function wrappingUp(m: Pick<MatchInfo, 'status' | 'factions' | 'replayUrl' | 'void'>): boolean {
  if (m.status !== 'running' && m.status !== 'commentary') return false;
  const factions = Array.isArray(m.factions) ? m.factions : [];
  return !!m.replayUrl && (!!m.void || (factions.length > 0 && factions.every((f) => typeof f.place === 'number')));
}

/** Whether a finished match has a commentary to watch: its cut (the shots) is saved. Only these are featured. */
export function hasCommentary(m: Pick<MatchInfo, 'status' | 'commentary'>): boolean {
  return m.status === 'done' && !!m.commentary?.shotsUrl;
}

/** Whether a match not over yet will have a commentary: one was asked for and has not failed. */
export function commentaryComing(m: Pick<MatchInfo, 'commentary'>): boolean {
  return !!m.commentary && m.commentary.state !== 'failed';
}

/** How the front page weighs a match for the feature: its interest score halves every this many hours of age, so a
 *  match a day and a half older needs twice the interest to lead. */
export const FEATURE_HALF_LIFE_HOURS = 36;
/** The interest assumed for a match not scored yet: about the middle of what matches score. */
export const FEATURE_UNSCORED = 45;

/** How strongly a match bids to lead the front page: its interest, faded by its age. */
export function featureWeight(m: Pick<MatchInfo, 'interest' | 'created' | 'finished'>, now: number): number {
  const score = typeof m.interest?.score === 'number' && Number.isFinite(m.interest.score) ? m.interest.score : FEATURE_UNSCORED;
  const at = matchDate(m)?.getTime() ?? now;
  const hours = Math.max(0, now - at) / 3_600_000;
  return Math.max(score, 1) * 0.5 ** (hours / FEATURE_HALF_LIFE_HOURS);
}

/** The match to lead the front page with: of the finished, not void ones whose commentary left a cut, the one with
 *  the most interest for its age (featureWeight), the newest on a tie. None without one: the front page only ever
 *  features a commentated match. `matches` come newest first. */
export function matchOfTheDay(matches: readonly MatchInfo[], now = Date.now()): MatchInfo | null {
  let best: MatchInfo | null = null, bestWeight = -1;
  for (const m of matches) {
    if (!hasCommentary(m) || m.void) continue;
    const w = featureWeight(m, now);
    if (w > bestWeight) { best = m; bestWeight = w; }
  }
  return best;
}

/** What the homepage plays, muted, for the match of the day: the viewer's small frame (the cut, muted, or the match
 *  at speed when it has none), which fits any box; the commentary's video only when there is no replay to play, as
 *  the video is made upright, for phones; null with neither. */
export function autoplayOf(m: Pick<MatchInfo, 'id' | 'commentary' | 'replayUrl'>, frame: (id: string) => string): { kind: 'video' | 'frame'; src: string } | null {
  if (m.replayUrl) return { kind: 'frame', src: frame(String(m.id)) };
  if (m.commentary?.videoUrl) return { kind: 'video', src: m.commentary.videoUrl };
  return null;
}

/** Under a result: the map, the length, and the model when every faction ran the same one. */
export function resultDetail(m: Pick<MatchInfo, 'map' | 'ticks' | 'factions'>): string {
  const models = new Set((Array.isArray(m.factions) ? m.factions : []).map((f) => modelLabel(f.model)));
  const parts = [mapLabel(String(m.map))].filter(Boolean);
  if (typeof m.ticks === 'number') parts.push(matchClock(m.ticks));
  if (models.size === 1 && (m.factions?.length ?? 0) > 1) parts.push(`all ${[...models][0]}`);
  return parts.join(' · ');
}

/** When a scheduled match starts, as the front page says it: "today 14:00", "tomorrow 09:30", or "Mon 15 Dec 14:00".
 *  `zone` is for tests; the page uses the reader's own. */
export function whenNext(at: number, now: number, zone?: string): string {
  const day = (t: number) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' }).format(at);
  if (day(at) === day(now)) return `today ${time}`;
  if (day(at) === day(now + 86_400_000)) return `tomorrow ${time}`;
  return `${new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'short', day: 'numeric', month: 'short' }).format(at)} ${time}`;
}

/** A moment of a match as its clock in the viewer at normal speed shows it: "1:00", "12:05". Never ticks. */
export function matchClock(tick: number): string {
  const s = Math.max(0, Math.floor(tick / TICKS_PER_SECOND));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * A match story as short paragraphs: the writer's own, where it left blank lines; otherwise a long block is cut
 * between sentences into parts of about `size` characters, so "How it happened" is never one wall of text.
 */
export function storyParagraphs(text: string, size = 420): string[] {
  const own = text.split(/\n\s*\n/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (own.length !== 1 || own[0].length <= size * 1.25) return own;
  const sentences = own[0].match(/[^.!?]+(?:[.!?]+["'”’)]*|$)\s*/g)?.map((s) => s.trim()).filter(Boolean) ?? [own[0]];
  const parts = Math.max(1, Math.round(own[0].length / size)), target = own[0].length / parts, out: string[] = [];
  let cur = '';
  for (const s of sentences) {
    if (cur && out.length < parts - 1 && cur.length + s.length / 2 > target) { out.push(cur); cur = ''; }
    cur = cur ? `${cur} ${s}` : s;
  }
  if (cur) out.push(cur);
  return out;
}

/** A finished match's interest for the admin's list: its score, and the scoring model's tagline when there is one. */
export function interestText(i: { score: number; tagline?: string | null }): string {
  return `Interest ${i.score}${i.tagline ? ` · ${i.tagline}` : ''}`;
}

/** How rich a match is, from its interest score (0-100, src/commentary/interest.ts): ore words, never a bare number,
 *  so the score cannot read as a mark for the winner (Nick, 2026-12-15). Richest first; below the last, no tier. The
 *  cut-offs come from the 16 standing matches as first scored (2026-12-15: 16 to 74, median 46): about the top
 *  eighth a lode, the next quarter a vein, the next quarter a seam. `short` is the filter's word. */
export const RICHNESS = [
  { key: 'lode', min: 65, name: 'Mother lode', short: 'Lode' },
  { key: 'vein', min: 50, name: 'Rich vein', short: 'Vein' },
  { key: 'seam', min: 40, name: 'Good seam', short: 'Seam' },
] as const;
export type Richness = (typeof RICHNESS)[number];

/** The tier a score reaches, or null (unscored, or below every tier). */
export function richnessOf(score: number | null | undefined): Richness | null {
  return typeof score === 'number' ? RICHNESS.find((r) => score >= r.min) ?? null : null;
}
