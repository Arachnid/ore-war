// Small pure helpers for what the gallery shows.
import type { FactionSpend, MatchInfo } from './api';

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
  const known = (spend ?? []).map((s) => s.usd).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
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
