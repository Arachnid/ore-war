// What each agent has left of its match budgets, for the faction cards: tokens and real time, as the harness counts
// them (src/harness/match.ts). One figure: the lower of the two shares, since whichever runs out first ends the
// agent's turns. Live, the clock of an agent at work runs down while the playhead is at the newest tick.
import type { AgentActivity } from '../../src/harness/live';
import type { HeaderLine, Replay, WakeLine } from '../../src/replay/format';

/** Under this share left, the agent itself is warned (outside.ts): the card shows it in red too. */
export const LOW_SHARE = 0.25;

export interface BudgetLeft {
  /** The lower of the two shares left, 0 to 1. */
  share: number;
  /** Which budget that is. */
  limit: 'tokens' | 'time';
  /** Tokens left, and real time left (ms); null for a budget with no limit, or no record of time spent. */
  tokens: number | null; ms: number | null;
}

/** The tokens a wake-up counts against its budget: uncached prompt tokens and all output (spend.ts budgetTokens). */
const counted = (u: NonNullable<WakeLine['usage']>) => Math.max(0, u.input - u.cacheRead) + u.output;

/**
 * What `faction` has left once its wake-ups up to `tick` are over, less `busyMs` of a wake-up still under way. Null
 * when the replay records no budget (one-shot matches and replays from before), or when it records no time and the
 * match has no token limit.
 */
export function budgetLeft(header: Pick<HeaderLine, 'budget'>, wakes: readonly WakeLine[], faction: number, tick: number, busyMs = 0): BudgetLeft | null {
  const b = header.budget;
  if (!b) return null;
  let tokens = 0, ms = 0;
  for (const w of wakes) if (w.faction === faction && w.tick <= tick) { if (w.usage) tokens += counted(w.usage); ms += w.ms ?? 0; }
  ms += busyMs;
  const t = b.tokens > 0 ? Math.max(0, b.tokens - tokens) : null, m = b.ms > 0 ? Math.max(0, b.ms - ms) : null;
  const ts = t === null ? Infinity : t / b.tokens, ms_ = m === null ? Infinity : m / b.ms;
  if (t === null && m === null) return null;
  return ts <= ms_ ? { share: ts, limit: 'tokens', tokens: t, ms: m } : { share: ms_, limit: 'time', tokens: t, ms: m };
}

/** How long an agent at work has been at it now, for a side that has not yet had this wake-up's line. */
export function busyNow(a: AgentActivity | undefined, wakes: readonly WakeLine[], now: number): number {
  if (!a || a.state !== 'working' || a.paused) return 0;
  // Its wake line arrived already: that time is counted.
  if (wakes.some((w) => w.faction === a.faction && w.tick === a.tick)) return 0;
  return Math.max(now - a.since, a.at - a.since);
}

const k = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}K` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n));
const mins = (ms: number) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/** The words on hover: both budgets, and which one the figure is. */
export function budgetTitle(b: BudgetLeft): string {
  const parts = [b.tokens !== null ? `${k(b.tokens)} tokens` : null, b.ms !== null ? `${mins(b.ms)} of time` : null].filter(Boolean);
  return `Agent budget left: ${parts.join(' and ')}. The figure is the lower share, ${b.limit}; when either runs out the agent is woken no more and its programs play on.`;
}

/**
 * What a one-off script rebuilt for a match recorded before replays kept budgets (served at
 * /api/matches/<id>/budget): the budgets the match had, and the time each wake-up took, measured from the model
 * calls in the gateway's logs. `ms` 0: the match had no time budget (only tokens counted then).
 */
export interface BudgetRecord { budget: { tokens: number; ms: number }; wakes: { faction: number; tick: number; ms: number }[] }

const count = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;

/** Puts a budget record into a replay that has none of its own; a replay that has one, or a record that is not
 *  one, is left as it was. */
export function applyBudgetRecord(replay: Pick<Replay, 'header' | 'wakes'>, record: unknown): void {
  if (replay.header.budget || !record || typeof record !== 'object') return;
  const r = record as Partial<BudgetRecord>;
  if (!r.budget || !count(r.budget.tokens) || !count(r.budget.ms) || !Array.isArray(r.wakes)) return;
  const took = new Map<string, number>();
  for (const w of r.wakes) if (w && count(w.faction) && count(w.tick) && count(w.ms)) took.set(`${w.faction}:${w.tick}`, w.ms);
  replay.header.budget = { tokens: r.budget.tokens, ms: r.budget.ms };
  for (const w of replay.wakes) { const ms = took.get(`${w.faction}:${w.tick}`); if (ms !== undefined && w.ms === undefined) w.ms = ms; }
}
