// The render queue. A video is made by a renderer Container, and only a few may run at once (render_slots, one row a
// Container: max_instances in wrangler.jsonc leaves one more for posters). A finished commentary's studio puts a job
// on the queue; the consumer takes a free slot and hands it to the studio, which starts the render on it and gives
// the slot back when the render ends. With no free slot, or a render that will not start, the job goes back on the
// queue for a while: the queue keeps it, and tries it again, until a slot is free.
import type { Env } from './env';

/** A job on the queue: make the video of this match's cut. `stamp`: the studio's production it is for (a newer
 *  commentary's job replaces it). */
export interface VideoJob { kind?: 'video'; id: string; stamp: number }
/** Make the overview of a match that has just begun (studio.ts opening): on the poster's renderer, not a slot. */
export interface OverviewJob { kind: 'overview'; id: string }
export type RenderJob = VideoJob | OverviewJob;

/** How long an overview that could not be made waits before it is tried again (seconds), and the tries before the
 *  match is left without one until its poster. */
export const OVERVIEW_RETRY_S = 60, OVERVIEW_TRIES = 6;

/** Put a just-begun match's overview on the queue. Never fails: the match goes on without one. */
export async function queueOverview(env: Pick<Env, 'RENDERS'>, id: string): Promise<void> {
  try { await env.RENDERS.send({ kind: 'overview', id } satisfies OverviewJob); } catch (e) { console.error(`renders ${id}: no overview queued: ${(e as Error).message}`); }
}

/** How long a job waits on the queue when no slot is free or the render would not start (seconds). */
export const RENDER_RETRY_S = 120;
/** Tries before a job is given up: at RENDER_RETRY_S apart, over three hours. The queue's own limit (max_retries in
 *  wrangler.jsonc) is set to match. */
export const RENDER_TRIES = 100;

/** Take a free slot for match `id` until `until`: a slot nobody holds, or one whose lease ran out. Null if all are
 *  held. A slot this match already holds is its own again. */
export async function claimSlot(env: Pick<Env, 'DB'>, id: string, until: number, now = Date.now()): Promise<number | null> {
  const row = await env.DB.prepare(`UPDATE render_slots SET match = ?1, until = ?2
      WHERE slot = (SELECT slot FROM render_slots WHERE match = ?1 OR match IS NULL OR until < ?3 ORDER BY (match = ?1) DESC, slot LIMIT 1)
      RETURNING slot`).bind(id, until, now).first<{ slot: number }>();
  return row?.slot ?? null;
}

/** Give back the slot, if match `id` still holds it. */
export async function releaseSlot(env: Pick<Env, 'DB'>, slot: number, id: string): Promise<void> {
  await env.DB.prepare('UPDATE render_slots SET match = NULL, until = 0 WHERE slot = ? AND match = ?').bind(slot, id).run();
}

/** What the studio says to a job handed a slot: started on it, gone stale (nothing to render: ack), or not started. */
export type Begun = 'started' | 'stale' | 'not-started';

/** The queue's consumer: one job at a time. */
export async function consumeRenders(batch: MessageBatch<RenderJob>, env: Env, leaseMs: number): Promise<void> {
  for (const message of batch.messages) {
    const job = message.body;
    const studio = env.STUDIO.get(env.STUDIO.idFromName(job.id));
    if (job.kind === 'overview') {
      // Its renderer may be busy with a poster, or all the Containers taken: wait a minute and try again, a few times.
      let made = false;
      try { made = await studio.opening(job.id); } catch (e) { console.error(`renders ${job.id}: ${(e as Error).message}`); }
      if (!made && message.attempts < OVERVIEW_TRIES) message.retry({ delaySeconds: OVERVIEW_RETRY_S });
      else message.ack();
      continue;
    }
    const { id, stamp } = job;
    const last = message.attempts >= RENDER_TRIES;
    // A job a newer commentary replaced, or one already made, is dropped without waiting for a slot.
    if (!(await studio.waitsFor(stamp))) { message.ack(); continue; }
    const slot = await claimSlot(env, id, Date.now() + leaseMs);
    if (slot === null) {
      if (last) await studio.renderGivenUp(stamp, 'no renderer came free for three hours');
      else message.retry({ delaySeconds: RENDER_RETRY_S });
      continue;
    }
    let begun: Begun;
    try { begun = await studio.beginRender(stamp, slot, last); }
    catch (e) { console.error(`renders ${id}: ${(e as Error).message}`); begun = 'not-started'; }
    if (begun !== 'started') await releaseSlot(env, slot, id);
    if (begun === 'not-started' && !last) message.retry({ delaySeconds: RENDER_RETRY_S });
    else message.ack();
  }
}
