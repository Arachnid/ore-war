// What a team's own viewer is sent while its match is played: the match cut down to what its side knows
// (src/replay/team-view.ts), how the match stands, and the team's clock. Kept as a numbered list, as the runner's own
// events are, and read by asking for what comes after a number: `GET /door/view?from=N`, with the team's slot token,
// held until there is something new (src/harness/door.ts).
import type { MatchSummary, StatusEvent } from './protocol';
import { TeamFilter, type TeamLine } from '../replay/team-view';
import type { FactionView } from '../harness/observe';
import type { ReplayLine } from '../replay/format';
import type { Match } from '../sim/sim';

/** The team's clock as the game keeps it. `usedMs` and `clockMs`: its match time spent and in all, as at `at`; while
 *  it is awake that goes on running from `at`. `heardAt`: when it was last heard from, which its keepalive runs from. */
export interface TeamClock { turn: number; awake: boolean; at: number; usedMs: number; clockMs: number; keepaliveMs: number; heardAt: number | null }
export type TeamEvent =
  | { seq: number; type: 'lines'; lines: TeamLine[] }
  | { seq: number; type: 'status'; phase: StatusEvent['phase']; tick: number; tickCap: number; result?: Pick<MatchSummary, 'ticks' | 'ranking' | 'places'> }
  | ({ seq: number; type: 'clock' } & TeamClock)
  | { seq: number; type: 'error'; message: string };
/** `GET /door/view?from=N`: the side the viewer is for, and the events after N (none when the hold ran out). `over`:
 *  nothing more will come. */
export interface TeamViewReply { faction: number; events: TeamEvent[]; over?: true }

type Unnumbered = TeamEvent extends infer E ? (E extends { seq: number } ? Omit<E, 'seq'> : never) : never;

export class TeamFeed {
  readonly events: TeamEvent[] = [];
  private pending: TeamLine[] = [];
  private filter: TeamFilter;
  private waiters = new Set<() => void>();
  private over = false;

  constructor(readonly faction: number, private holdMs: number) { this.filter = new TeamFilter(faction); }

  /** A line of the replay as it is written. */
  line(line: ReplayLine): void { this.pending.push(...this.filter.line(line)); }
  /** Every side's view has been brought up to the tick just played. */
  tracked(m: Match, views: readonly FactionView[]): void { this.pending.push(...this.filter.tracked(m, views[this.faction])); }
  /** Lines held since the last flush go out together. */
  flush(): void {
    if (!this.pending.length) return;
    this.emit({ type: 'lines', lines: this.pending });
    this.pending = [];
  }
  /** How the match stands: its phase and tick, and once it is over its result. What it has cost each side is not said. */
  status(e: Pick<StatusEvent, 'phase' | 'tick' | 'tickCap' | 'result'>): void {
    this.flush();
    const r = e.result;
    this.emit({ type: 'status', phase: e.phase, tick: e.tick, tickCap: e.tickCap, ...(r ? { result: { ticks: r.ticks, ranking: r.ranking, places: r.places } } : {}) });
    if (e.phase === 'done' || e.phase === 'failed') this.finish();
  }
  clock(c: TeamClock): void { this.emit({ type: 'clock', ...c }); }
  error(message: string): void { this.emit({ type: 'error', message }); }
  /** Nothing more will come: every reader is answered now, and from now on. */
  finish(): void { this.flush(); this.over = true; this.notify(); }

  /** The events after `from`, held up to the hold (`hold` ms, at most the feed's own) while there are none. */
  async read(from: number, hold = this.holdMs, gone?: AbortSignal): Promise<TeamViewReply> {
    const until = Date.now() + Math.min(Math.max(0, hold), this.holdMs);
    for (;;) {
      const events = this.events.slice(Math.max(0, from));
      if (events.length || this.over || gone?.aborted || Date.now() >= until) return { faction: this.faction, events, ...(this.over && !events.length ? { over: true as const } : {}) };
      await new Promise<void>((ok) => {
        const done = (): void => { clearTimeout(timer); this.waiters.delete(done); gone?.removeEventListener('abort', done); ok(); };
        const timer = setTimeout(done, until - Date.now());
        this.waiters.add(done);
        gone?.addEventListener('abort', done, { once: true });
      });
    }
  }

  private emit(e: Unnumbered): void {
    this.events.push({ ...e, seq: this.events.length + 1 } as TeamEvent);
    this.notify();
  }
  private notify(): void { for (const w of [...this.waiters]) w(); }
}
