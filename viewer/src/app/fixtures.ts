// The admin's fixtures: how they are grouped and named, and when a scheduled one starts.
import type { Fixture, MatchCommentary } from '../../../src/server/api';

/** Who plays, briefly: "a v b" for two sides, a count for more. Model names lose their provider. */
export function fixtureTitle(f: Pick<Fixture, 'factions'>): string {
  const who = f.factions.map((s) => (s.model ? String(s.model).split('/').pop()! : 'scripted'));
  return who.length === 2 ? `${who[0]} v ${who[1]}` : `${who.length}-way: ${who.join(', ')}`;
}

export interface Day { key: string; fixtures: Fixture[] }
const dayKey = (ms: number): string => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** Things in time order, by local day. */
export function groupByDay<T>(items: readonly T[], at: (x: T) => number): { key: string; items: T[] }[] {
  const days: { key: string; items: T[] }[] = [];
  for (const x of [...items].sort((a, b) => at(a) - at(b))) {
    const key = dayKey(at(x)), last = days[days.length - 1];
    if (last?.key === key) last.items.push(x); else days.push({ key, items: [x] });
  }
  return days;
}

/** The fixtures still to come, by local day, soonest first. */
export function byDay(fixtures: readonly Fixture[]): Day[] {
  const days: Day[] = [];
  for (const f of [...fixtures].filter((x) => x.status === 'scheduled' || x.status === 'starting').sort((a, b) => a.runAt - b.runAt || (a.id < b.id ? -1 : 1))) {
    const key = dayKey(f.runAt), last = days[days.length - 1];
    if (last?.key === key) last.fixtures.push(f); else days.push({ key, fixtures: [f] });
  }
  return days;
}
/** Those that are over, one way or another, latest first. */
export const past = (fixtures: readonly Fixture[]): Fixture[] =>
  fixtures.filter((f) => f.status !== 'scheduled' && f.status !== 'starting').sort((a, b) => b.runAt - a.runAt);

export const MAX_AHEAD_DAYS = 90;

/** When a scheduled match starts, from a datetime-local value read as local time; or why it cannot. */
export function runAtOf(when: string, now: number): { runAt: number } | { error: string } {
  const runAt = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(when) ? new Date(when).getTime() : NaN;
  if (Number.isNaN(runAt)) return { error: 'Say when it starts.' };
  if (runAt < now - 60_000) return { error: 'That time has passed.' };
  if (runAt > now + MAX_AHEAD_DAYS * 86_400_000) return { error: `At most ${MAX_AHEAD_DAYS} days ahead.` };
  return { runAt };
}

/** How a match's commentary stands, in a few words. */
export function commentaryState(c: Pick<MatchCommentary, 'state' | 'model'>): string {
  const who = String(c.model).split('/').pop();
  return c.state === 'running' ? `Commentary by ${who} being written` : c.state === 'failed' ? `Commentary by ${who} failed` : `Commentary by ${who}`;
}
