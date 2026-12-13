// Keeps the faction view the map draws in step with playback. The view is worked out by the re-simulation (in a
// worker), so it arrives a little after the tick it is for: one request is in flight at a time, always for the
// newest tick wanted, and until it lands the last view received is held. A view more than HOLD frames from the
// tick shown is not drawn at all (the map shows fog only) rather than show what the faction saw at another time.
// During playback it asks ahead: each request covers the next AHEAD_SECONDS of playback, and the next goes out
// when half of that is used up, so the view drawn is normally the one for the very tick shown.
import { TICKS_PER_SECOND, type Controller } from './controller';
import type { FactionSight } from './resim-client';

/** A held view this many frames from the one shown is still drawn; further, the map waits under fog. */
export const HOLD = 20;
export const AHEAD_SECONDS = 0.4;
const MAX_AHEAD = 64; // MAX_AHEAD: no more than the protocol's MAX_VIEWS
const KEEP = 600; // views remembered, so stepping and scrubbing nearby does not ask again

export interface SightNow {
  /** The faction whose view is wanted; null for the truth. */
  faction: number | null;
  /** The view to draw: for the tick shown, or held from at most HOLD frames away. Null: none close enough yet. */
  sight: FactionSight | null;
  /** How many frames the drawn view is from the tick shown (0: exact). */
  lag: number;
  /** A faction's view is wanted and nothing close enough has arrived. */
  waiting: boolean;
  /** Why the view cannot be had, if it cannot. */
  error: string | null;
}

export class SightFeed {
  private cache = new Map<string, FactionSight>();
  /** Views asked for ahead of need (`warm`): kept whatever else comes and goes. */
  private warmed = new Map<string, FactionSight>();
  private held: FactionSight | null = null;
  private flying = false;
  private failed: string | null = null; // the request that failed, so it is not asked again and again
  private error: string | null = null;
  private listeners = new Set<() => void>();
  /** Requests sent to the re-simulation, for tests and measurement. */
  asked = 0;

  constructor(private ctl: Controller) { ctl.onChange(() => this.want()); }

  /** Called when a new view is ready to draw. */
  onUpdate(cb: () => void): () => void { this.listeners.add(cb); return () => this.listeners.delete(cb); }

  private got(key: string): FactionSight | undefined { return this.cache.get(key) ?? this.warmed.get(key); }

  /** Work out a faction's view of `count` frames from `frame` (at most the protocol's MAX_VIEWS) before it is
   *  wanted, and keep it: a cut that goes there later draws it at once. Rejects if it cannot be had. */
  async warm(faction: number, frame: number, count = 1): Promise<void> {
    const source = this.ctl.resimSource;
    if (!source) throw new Error('re-simulation is not available');
    for (const s of await source.factionViews(frame, faction, count)) this.warmed.set(`${s.faction}:${s.frame}`, s);
    this.want(); // it may be the view that is waited for now
  }

  private want(): void {
    const { view: v, tick: frame, playing, speed } = this.ctl.state, source = this.ctl.resimSource;
    if (v === 'truth') { this.held = null; this.error = null; return; }
    if (!source) { this.error = 're-simulation is not available'; return; }
    if (!(this.held?.faction === v && this.held.frame === frame)) {
      const hit = this.got(`${v}:${frame}`);
      if (hit) { this.held = hit; this.tell(); }
    }
    if (this.flying) return;
    // The first frame not yet had, from the one shown on: at once if it is the one shown, and during playback
    // as soon as it is within half the distance asked ahead.
    const ahead = playing ? Math.max(1, Math.min(MAX_AHEAD, Math.ceil(speed * TICKS_PER_SECOND * AHEAD_SECONDS))) : 1;
    let first = frame;
    while (first < this.ctl.length && first - frame <= ahead / 2 && this.got(`${v}:${first}`)) first++;
    if (first >= this.ctl.length || first - frame > ahead / 2) return;
    const key = `${v}:${first}`;
    if (this.failed === key) return;
    this.flying = true;
    this.asked++;
    source.factionViews(first, v, ahead).then((list) => {
      this.flying = false;
      this.error = null;
      for (const s of list) {
        this.cache.delete(`${s.faction}:${s.frame}`);
        this.cache.set(`${s.faction}:${s.frame}`, s);
      }
      while (this.cache.size > KEEP) this.cache.delete(this.cache.keys().next().value!);
      const now = this.ctl.state;
      if (now.view === v && !(this.held?.faction === v && this.held.frame === now.tick)) {
        // The view for the tick shown now, or failing that the nearest of those that came.
        const best = this.got(`${v}:${now.tick}`) ?? list.reduce<FactionSight | null>((b, s) => (!b || Math.abs(s.frame - now.tick) < Math.abs(b.frame - now.tick) ? s : b), null);
        if (best && (!this.held || this.held.faction !== v || Math.abs(best.frame - now.tick) <= Math.abs(this.held.frame - now.tick))) { this.held = best; this.tell(); }
      }
      this.want(); // playback has moved on meanwhile
    }, (e: Error) => { this.flying = false; this.failed = key; this.error = e.message; this.tell(); });
  }
  private tell(): void { for (const l of this.listeners) l(); }

  now(): SightNow {
    const v = this.ctl.state.view;
    if (v === 'truth') return { faction: null, sight: null, lag: 0, waiting: false, error: null };
    const lag = this.held && this.held.faction === v ? Math.abs(this.held.frame - this.ctl.state.tick) : Infinity;
    const sight = lag <= HOLD ? this.held : null;
    return { faction: v, sight, lag: sight ? lag : 0, waiting: !sight, error: this.error };
  }
}
