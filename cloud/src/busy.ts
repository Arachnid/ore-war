// One dev box per model: a model in a match cannot be in another until that one is over, setup or update turn and debrief
// included. A match that would need a box another match holds is queued, not refused: it waits as a fixture and starts
// when its models are free, each model's matches in the order they were asked for (docs/decisions.md, "One match at a
// time per model").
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
  if (c.kind === 'fixture') return `waiting behind fixture ${c.id} (due ${when(c.from)}), queued earlier for ${c.model}; one model plays one match at a time`;
  return `waiting for ${c.model} to finish match ${c.id} (started ${when(c.from)}; with its debrief it may hold the dev box until ${when(c.until)}); one model plays one match at a time`;
}

/**
 * The first running match that holds one of `request`'s players now. A match holds its boxes until its row leaves
 * 'running', for as long as it may run, outage pauses included (HARNESS.devbox.outage); older rows are leftovers.
 * Fixtures do not book anything ahead: one whose model is busy when it falls due waits its turn (runDueFixtures).
 */
export async function findClash(env: Env, limits: Limits, request: Pick<MatchRequest, 'factions'>, now: number): Promise<Clash | null> {
  const players = playersOf(request.factions);
  if (players.size === 0) return null;
  const held = matchSpanMs(limits, request) + outageAllowanceMs(request);
  const live = await env.DB.prepare("SELECT id, created, factions FROM matches WHERE status = 'running' AND created > ? ORDER BY created, id")
    .bind(now - held).all<{ id: string; created: number; factions: string }>();
  for (const row of live.results) {
    const model = sharedModel(players, JSON.parse(row.factions) as { adapter: string; model: string | null }[]);
    if (model) return { model, kind: 'match', id: row.id, from: row.created, until: row.created + held };
  }
  return null;
}

/** The model of `players` (by repository name) that `factions` also need, if any. */
export function sharedModel(players: Map<string, string>, factions: readonly { adapter: string; model?: string | null }[]): string | undefined {
  for (const name of playersOf(factions).keys()) if (players.has(name)) return players.get(name);
  return undefined;
}

/** The first fixture already due (and so waiting for a box) that shares a player with `request`: a match started now
 *  goes in the queue behind it, so each model plays its matches in the order they were asked for. */
export async function queuedAhead(env: Env, request: Pick<MatchRequest, 'factions'>, now: number): Promise<Clash | null> {
  const players = playersOf(request.factions);
  if (players.size === 0) return null;
  const due = await env.DB.prepare("SELECT id, run_at, request FROM fixtures WHERE status IN ('scheduled', 'starting') AND run_at <= ? ORDER BY run_at, id")
    .bind(now).all<{ id: string; run_at: number; request: string }>();
  for (const row of due.results) {
    const model = sharedModel(players, (JSON.parse(row.request) as Pick<MatchRequest, 'factions'>).factions);
    if (model) return { model, kind: 'fixture', id: row.id, from: row.run_at, until: row.run_at };
  }
  return null;
}
