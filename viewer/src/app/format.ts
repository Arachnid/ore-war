// Small pure helpers for what the gallery shows.
import type { MatchSummary, SpendJson } from './api';

export function ordinal(n: number): string {
  const t = n % 100, u = n % 10;
  return `${n}${t >= 11 && t <= 13 ? 'th' : u === 1 ? 'st' : u === 2 ? 'nd' : u === 3 ? 'rd' : 'th'}`;
}

/** "1st", or "1st=" when another faction shares the place (a draw). Empty when the faction has no place yet. */
export function placeLabel(place: number | null | undefined, all: readonly (number | null | undefined)[]): string {
  if (typeof place !== 'number' || !Number.isInteger(place) || place < 1) return '';
  return ordinal(place) + (all.filter((p) => p === place).length > 1 ? '=' : '');
}
export const placeLabels = (places: readonly (number | null | undefined)[]): string[] => places.map((p) => placeLabel(p, places));

/** Adds up a spend figure in any of the shapes the API may use. `partial`: some faction's cost is not known. */
export function spendTotal(spend: SpendJson | undefined): { usd: number | null; partial: boolean } {
  if (spend === undefined || spend === null) return { usd: null, partial: false };
  if (typeof spend === 'number') return { usd: Number.isFinite(spend) ? spend : null, partial: false };
  const parts = (Array.isArray(spend) ? spend : Object.values(spend)).map((v) => (v && typeof v === 'object' ? v.usd ?? null : v));
  const known = parts.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (!known.length) return { usd: null, partial: false };
  return { usd: known.reduce((a, b) => a + b, 0), partial: known.length < parts.length };
}

export function formatUsd(usd: number): string { return `$${usd.toFixed(2)}`; }
/** "$1.23", "$1.23+" when some of it is unknown, "–" when none of it is known. */
export function spendLabel(spend: SpendJson | undefined): string {
  const t = spendTotal(spend);
  return t.usd === null ? '–' : formatUsd(t.usd) + (t.partial ? '+' : '');
}

/** The date a match is listed under: when it finished, or else when it was made. Null when neither parses. */
export function matchDate(m: Pick<MatchSummary, 'created' | 'finished'>): Date | null {
  for (const v of [m.finished, m.created]) {
    if (v === undefined || v === null || v === '') continue;
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return null;
}

export function ticksLabel(m: Pick<MatchSummary, 'ticks' | 'tickCap'>): string {
  if (typeof m.ticks !== 'number') return '–';
  return m.ticks.toLocaleString('en-US') + (typeof m.tickCap === 'number' ? ` / ${m.tickCap.toLocaleString('en-US')}` : '');
}
