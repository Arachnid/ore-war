// One dev box per model: a model in a match cannot be in another until that one is over, setup or update turn and debrief
// included. These checks refuse a match or a fixture that would need a box another match holds (docs/decisions.md,
// "One match at a time per model").
import type { MatchRequest } from '../../src/server/protocol';
import { repoName } from './devbox';
import type { Env, Limits } from './env';
import { devBoxAllowanceMs, outageAllowanceMs } from './room';

/** Room for the boxes to boot and the room to finish after the deadline. */
export const SPAN_SLACK_MS = 300_000;

/** The longest a match may hold its players' boxes: the wall clock, the stop grace, a new player's setup turn (or a
 *  returning player's update turn, which is shorter), the debriefs, and boot time. A fixture is taken to need its boxes for this long from its start time. */
export const matchSpanMs = (limits: Limits, request: Pick<MatchRequest, 'factions'>): number =>
  limits.wallClockMs + limits.stopGraceMs + devBoxAllowanceMs(request) + SPAN_SLACK_MS;

/** The players (one dev box and repository each) a match needs, by repository name. */
export const playersOf = (factions: readonly { adapter: string; model?: string | null }[]): Map<string, string> =>
  new Map(factions.filter((f) => f.adapter === 'devbox' && f.model).map((f) => [repoName(f.model!), f.model!]));

/** What a model is already booked for, and until when at the latest. */
export interface Clash { model: string; kind: 'match' | 'fixture'; id: string; from: number; until: number }

const when = (ms: number): string => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** Words for the admin: what is in the way and when the model is free of it. */
export function clashMessage(c: Clash): string {
  const what = c.kind === 'match' ? `is playing match ${c.id} (started ${when(c.from)})` : `has a match scheduled at ${when(c.from)} (fixture ${c.id})`;
  return `${c.model} ${what}, which may hold its dev box until ${when(c.until)} with a setup or update turn and debrief; one model plays one match at a time`;
}

/**
 * The first booking that keeps one of `request`'s players from a match running from `start`. Live matches count
 * until they finish, however long that is within their span; scheduled fixtures count over their whole span, so
 * `fixtures: false` (a due fixture starting: the others were checked against it when they were scheduled) skips them.
 * `skip` is a fixture's own id.
 */
export async function findClash(env: Env, limits: Limits, request: Pick<MatchRequest, 'factions'>, start: number,
  o: { fixtures?: boolean; skip?: string } = {}): Promise<Clash | null> {
  const players = playersOf(request.factions);
  if (players.size === 0) return null;
  const span = matchSpanMs(limits, request);
  const clashes: Clash[] = [];
  const mine = (factions: readonly { adapter: string; model?: string | null }[]): string | undefined => {
    for (const name of playersOf(factions).keys()) if (players.has(name)) return players.get(name);
    return undefined;
  };

  // Running matches: a box is held until the match is over. Booking ahead, a match is taken to be over by the end of
  // its span; starting now, one still running blocks for as long as it may be paused for a provider's outage on top
  // (HARNESS.devbox.outage), so that a fixture falling due waits for it. Older rows are leftovers.
  const held = span + (start <= Date.now() ? outageAllowanceMs(request) : 0);
  const live = await env.DB.prepare("SELECT id, created, factions FROM matches WHERE status = 'running' AND created > ?")
    .bind(start - held).all<{ id: string; created: number; factions: string }>();
  for (const row of live.results) {
    const model = mine(JSON.parse(row.factions) as { adapter: string; model: string | null }[]);
    if (model) clashes.push({ model, kind: 'match', id: row.id, from: row.created, until: row.created + held });
  }

  if (o.fixtures !== false) {
    const waiting = await env.DB.prepare("SELECT id, run_at, request FROM fixtures WHERE status IN ('scheduled', 'starting') AND run_at < ? AND id != ?")
      .bind(start + span, o.skip ?? '').all<{ id: string; run_at: number; request: string }>();
    for (const row of waiting.results) {
      const asked = JSON.parse(row.request) as Pick<MatchRequest, 'factions'>;
      const until = row.run_at + matchSpanMs(limits, asked);
      if (until <= start) continue;
      const model = mine(asked.factions);
      if (model) clashes.push({ model, kind: 'fixture', id: row.id, from: row.run_at, until });
    }
  }
  clashes.sort((a, b) => a.from - b.from || a.id.localeCompare(b.id));
  return clashes[0] ?? null;
}
