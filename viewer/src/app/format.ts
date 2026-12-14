// Small pure helpers for what the gallery shows.
import type { FactionSpend, MatchInfo } from './api';
import { modelLabel } from './names';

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

/** Adds up the factions' list-price spend. `partial`: some faction's cost is not known (its model has no list price). */
export function spendTotal(spend: readonly FactionSpend[] | null | undefined): { usd: number | null; partial: boolean } {
  const known = (spend ?? []).map((s) => s.usd).filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0); // below nothing is a miscount, not a refund
  if (!known.length) return { usd: null, partial: false };
  return { usd: known.reduce((a, b) => a + b, 0), partial: known.length < spend!.length };
}

export function formatUsd(usd: number): string { return `$${usd.toFixed(2)}`; }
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

export function ticksLabel(m: Pick<MatchInfo, 'ticks' | 'tickCap'>): string {
  if (typeof m.ticks !== 'number') return '–';
  return m.ticks.toLocaleString('en-US') + (typeof m.tickCap === 'number' ? ` / ${m.tickCap.toLocaleString('en-US')}` : '');
}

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

/** The match to lead the front page with: the newest finished one whose commentary left a cut, or else the newest finished one. */
export function matchOfTheDay(matches: readonly MatchInfo[]): MatchInfo | null {
  const done = matches.filter((m) => m.status === 'done');
  return done.find((m) => !!m.commentary?.shotsUrl) ?? done[0] ?? null;
}

/** What the homepage plays, muted, for the match of the day: the commentary's video when it has one, else its cut
 *  in the viewer (record mode: the picture and captions alone, and no voice asked for, so silent); null without a cut. */
export function autoplayOf(m: Pick<MatchInfo, 'id' | 'commentary'>, cut: (id: string, notes: boolean) => string): { kind: 'video' | 'cut'; src: string } | null {
  const c = m.commentary;
  if (c?.videoUrl) return { kind: 'video', src: c.videoUrl };
  if (c?.shotsUrl) return { kind: 'cut', src: `${cut(String(m.id), !!c.notesUrl)}&record=1` };
  return null;
}

/** Under a result: the map, the length, and the model when every faction ran the same one. */
export function resultDetail(m: Pick<MatchInfo, 'map' | 'ticks' | 'factions'>): string {
  const models = new Set((Array.isArray(m.factions) ? m.factions : []).map((f) => modelLabel(f.model)));
  const parts = [String(m.map)];
  if (typeof m.ticks === 'number') parts.push(`${m.ticks.toLocaleString('en-US')} ticks`);
  if (models.size === 1 && (m.factions?.length ?? 0) > 1) parts.push(`all ${[...models][0]}`);
  return parts.join(' · ');
}
