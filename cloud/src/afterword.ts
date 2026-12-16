// A commentary on a match that is already over, asked for by the admin afterwards. One Durable Object per match
// (named by its id): it boots a runner of its own, hands it the saved replay and the commentary asked for, watches
// it through its health answer, and when it is over saves the notes and shots beside the replay and writes the
// commentary's columns of the match's row. The match itself is not touched: its replay, result and rating stand.
import { DurableObject } from 'cloudflare:workers';
import type { CommentaryRequest, CommentaryStatus } from '../../src/server/protocol';
import { LIMITS } from '../../src/server/protocol';
import type { Env } from './env';
import { makePoster, produce } from './studio';
import { taglineOf } from '../../src/commentary/tagline';
import { HttpRunnerClient, RunnerError, type RunnerTarget } from './runner';
import { buildForm } from './form';
import { buildArena } from './scouting';
import { tournamentContextOf } from './tournaments';
import type { MatchFaction } from '../../src/server/api';

/** How often the runner is asked how the commentary stands. */
const POLL_MS = 10_000;
/** Time beyond the runner's own limit on a commentary before the job gives up on it. */
const SPARE_MS = 5 * 60_000;
/** A notes or shots file larger than this is not kept (as for a match's own commentary). */
const FILE_MAX_CHARS = 4 * 1024 * 1024;

interface Job {
  id: string; model: string; started: number; deadline: number;
  state: 'running' | 'done' | 'failed'; last: CommentaryStatus | null; error: string | null;
  stopAsked: boolean;
  /** The row's commentary columns before this one began: put back if it fails and an earlier one left files. */
  before: { commentary: string; spend: string | null; error: string | null };
}

export type AfterwordStart = { ok: true } | { ok: false; status: number; error: string };

/** Where an afterword's files go: a key of their own each time, so a later commentary never meets a cached one. */
export const afterwordKeyOf = (id: string, what: 'notes' | 'shots', started: number): string => `replays/${id}.${what}.${started}.json`;
/** The runner an afterword runs on: not the match's own, which is gone. */
export const afterwordRunnerName = (id: string): string => `commentary:${id}`;

/** Starts a commentary on finished match `id`: the admin's ask afterwards, or the room's when the match scored above
 *  its commentary threshold. The writers' room gets the contestants' form and both get the arena, as at a match's start. */
export async function startAfterword(env: Env, id: string, c: CommentaryRequest): Promise<AfterwordStart> {
  const row = await env.DB.prepare('SELECT status, replay_key, commentary, factions, created FROM matches WHERE id = ?').bind(id)
    .first<{ status: string; replay_key: string | null; commentary: string; factions: string; created: number }>();
  if (!row) return { ok: false, status: 404, error: 'no such match' };
  if (row.status !== 'done' || !row.replay_key) return { ok: false, status: 409, error: 'only a finished match with a replay can have a commentary afterwards' };
  if (row.commentary === 'running') return { ok: false, status: 409, error: 'a commentary on this match is already being written' };
  delete c.minInterest;
  const factions = JSON.parse(row.factions) as MatchFaction[];
  c.form = await buildForm(env, factions, row.created, id).catch(() => []);
  // The commentator and the writers get the arena as it stood when the match began.
  const arena = await buildArena(env, factions, row.created, id).catch(() => null);
  if (arena) c.arena = arena; else delete c.arena;
  // A tournament game's commentary knows where it stood in the tournament as the match began, not what came after.
  const tournament = await tournamentContextOf(env, factions, row.created, { match: id });
  if (tournament) c.tournament = tournament; else delete c.tournament;
  return env.JOBS.get(env.JOBS.idFromName(id)).start(id, row.replay_key, c);
}

export class CommentaryJob extends DurableObject<Env> {
  private job: Job | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => { this.job = await ctx.storage.get<Job>('job'); });
  }

  private client(): HttpRunnerClient {
    return new HttpRunnerClient(this.env.RUNNER.get(this.env.RUNNER.idFromName(afterwordRunnerName(this.job!.id))) as unknown as RunnerTarget);
  }
  private async save(): Promise<void> { await this.ctx.storage.put('job', this.job); }

  /** Begins one; refused while another is running for this match. `replayKey`: the finished match's replay in R2. */
  async start(id: string, replayKey: string, c: CommentaryRequest): Promise<AfterwordStart> {
    if (this.job?.state === 'running') return { ok: false, status: 409, error: 'a commentary on this match is already being written' };
    const row = await this.env.DB.prepare('SELECT commentary, commentary_spend, commentary_error FROM matches WHERE id = ?').bind(id)
      .first<{ commentary: string; commentary_spend: string | null; commentary_error: string | null }>();
    if (!row) return { ok: false, status: 404, error: 'no such match' };
    const object = await this.env.REPLAYS.get(replayKey);
    if (!object) return { ok: false, status: 409, error: 'the replay of this match is gone' };
    const now = Date.now();
    this.job = { id, model: c.model, started: now, deadline: now + LIMITS.commentary.wallClockMs + SPARE_MS, state: 'running', last: null, error: null, stopAsked: false,
      before: { commentary: row.commentary, spend: row.commentary_spend, error: row.commentary_error } };
    await this.save();
    try {
      await this.client().commentary(await object.arrayBuffer(), c);
    } catch (e) {
      await this.client().shutdown().catch(() => {});
      this.job = undefined;
      await this.ctx.storage.deleteAll();
      if (e instanceof RunnerError && e.status >= 400 && e.status < 500) return { ok: false, status: 400, error: e.message };
      return { ok: false, status: 502, error: `the runner did not start: ${(e as Error).message}` };
    }
    await this.env.DB.prepare('UPDATE matches SET commentary = ?, commentary_spend = ?, commentary_error = NULL WHERE id = ?')
      .bind('running', JSON.stringify({ model: c.model, usd: null, toolCalls: 0, outputTokens: 0 }), id).run();
    await this.ctx.storage.setAlarm(Date.now() + POLL_MS);
    return { ok: true };
  }

  /** How it stands, for the admin. */
  async status(): Promise<{ state: Job['state']; model: string; started: number; last: CommentaryStatus | null; error: string | null } | null> {
    const j = this.job;
    return j ? { state: j.state, model: j.model, started: j.started, last: j.last, error: j.error } : null;
  }

  async alarm(): Promise<void> {
    const j = this.job;
    if (!j || j.state !== 'running') return;
    const runner = this.client();
    let phase: string;
    try {
      const h = await runner.health();
      phase = h.phase;
      if (h.commentary) j.last = h.commentary;
    } catch (e) {
      return this.end('failed', `the runner was lost: ${(e as Error).message}`.slice(0, 300));
    }
    if (phase === 'done' || phase === 'failed') {
      const c = j.last;
      if (phase === 'failed' || !c || c.state !== 'done') return this.end('failed', (c?.message ?? 'the commentary failed').slice(0, 300));
      return this.end('done', c.message ?? null);
    }
    if (Date.now() >= j.deadline) {
      if (!j.stopAsked) {
        // Ask once for a clean end (what was written is kept), then give it a last minute.
        j.stopAsked = true;
        j.deadline = Date.now() + 60_000;
        await runner.stop().catch(() => {});
      } else {
        return this.end('failed', 'the commentary did not end in time');
      }
    }
    await this.save();
    await this.ctx.storage.setAlarm(Date.now() + POLL_MS);
  }

  /** Saves what the runner has, writes the row, and stops the runner. */
  private async end(outcome: 'done' | 'failed', error: string | null): Promise<void> {
    const j = this.job!, runner = this.client(), keys: { notes: string | null; shots: string | null } = { notes: null, shots: null };
    let tagline: string | null = null;
    if (outcome === 'done') {
      try {
        for (const what of ['notes', 'shots'] as const) {
          if (!(what === 'notes' ? j.last?.hasNotes : j.last?.hasShots)) continue;
          const response = await runner.file(what);
          if (!response.ok) throw new Error(`the runner answered ${response.status} for the ${what}`);
          const text = await response.text();
          if (text.length > FILE_MAX_CHARS) throw new Error(`the ${what} file is too large`);
          JSON.parse(text);
          if (what === 'notes') tagline = taglineOf(text);
          const key = afterwordKeyOf(j.id, what, j.started);
          await this.env.REPLAYS.put(key, text, { httpMetadata: { contentType: 'application/json' }, customMetadata: { match: j.id } });
          keys[what] = key;
        }
      } catch (e) {
        error = `the commentary could not be saved: ${(e as Error).message}`.slice(0, 300);
        if (!keys.notes && !keys.shots) outcome = 'failed';
      }
    }
    j.state = outcome;
    j.error = error;
    await this.save();
    const spend = JSON.stringify({ model: j.model, usd: j.last?.usd ?? null, toolCalls: j.last?.toolCalls ?? 0, outputTokens: j.last?.outputTokens ?? 0 });
    // A failed afterword leaves the files of an earlier commentary, if there were any, where they were.
    if (outcome === 'done') {
      await this.env.DB.prepare('UPDATE matches SET commentary = ?, commentary_spend = ?, commentary_error = ?, notes_key = ?, shots_key = ?, tagline = ? WHERE id = ?')
        .bind('done', spend, error, keys.notes, keys.shots, tagline, j.id).run();
      if (keys.shots) await produce(this.env, j.id, keys.shots);
      // The share card leads with the tagline: made again now there is one.
      if (tagline) await makePoster(this.env, j.id);
    } else {
      const b = j.before;
      await this.env.DB.prepare(`UPDATE matches SET
          commentary = CASE WHEN notes_key IS NULL AND shots_key IS NULL THEN 'failed' ELSE ? END,
          commentary_spend = CASE WHEN notes_key IS NULL AND shots_key IS NULL THEN ? ELSE ? END,
          commentary_error = CASE WHEN notes_key IS NULL AND shots_key IS NULL THEN ? ELSE ? END WHERE id = ?`)
        .bind(b.commentary, spend, b.spend, error, b.error, j.id).run();
    }
    await runner.shutdown().catch((e) => console.error(`afterword ${j.id}: the runner did not shut down: ${(e as Error).message}`));
  }
}
