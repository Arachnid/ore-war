// Following a match in progress. A source hands over batches of replay lines as the runner writes them, and
// says how the match is doing; a LiveSession grows the viewer's model, timeline, agent feed and re-simulation
// from them, a batch at a time, and tells the controller. Pure (no DOM), so Node tests drive it as the page does.
//
// Two sources: the hosted API's WebSocket (`SocketSource`), and a recorded replay played back at a chosen rate
// (`DevSource`), which needs no server and is what the tests use.
import type { HeaderLine, ReplayLine } from '../../src/replay/format';
import { emptyReplay, parseReplayLines } from '../../src/replay/reader';
import { resimPart, type ResimPart } from '../../src/replay/resim';
import { PRICES, addUsage, noUsage, usd } from '../../src/harness/spend';
import type { Controller, LiveState } from './controller';
import { AgentFeed, transcriptItems, type FeedItem } from './feed';
import { LIVE, newest, tail, type AgentActivity, type LiveStep } from '../../src/harness/live';
import { ReplayModel } from './model';
import { TimelineBuilder } from './timeline';

import type { GapMessage, LiveMessage } from '../../src/server/api';
import type { RunnerEvent, StatusEvent } from '../../src/server/protocol';

export type { RunnerEvent };

/** What a source says besides lines: the runner's status, with the spend as dollars per faction (null: no list price). */
export interface SourceStatus { phase: StatusEvent['phase']; tick: number; tickCap: number; spend: (number | null)[]; message?: string; commentary?: StatusEvent['commentary'] }
export interface LiveSource {
  /** Each batch of lines, in order, each line once. */
  onLines(cb: (lines: ReplayLine[]) => void): void;
  onStatus(cb: (s: SourceStatus) => void): void;
  /** What an agent the match is waiting on is doing (only the newest of each faction counts). */
  onActivity(cb: (a: AgentActivity) => void): void;
  /** Something went wrong: the runner's error, or the connection's. `fatal`: nothing more will come. */
  onError(cb: (message: string, fatal: boolean) => void): void;
  /** The connection came up or went down. */
  onConnection(cb: (up: boolean) => void): void;
  close(): void;
}

export abstract class Source implements LiveSource {
  private lines: ((lines: ReplayLine[]) => void)[] = [];
  private statuses: ((s: SourceStatus) => void)[] = [];
  private errors: ((message: string, fatal: boolean) => void)[] = [];
  private connections: ((up: boolean) => void)[] = [];
  private activities: ((a: AgentActivity) => void)[] = [];
  onActivity(cb: (a: AgentActivity) => void): void { this.activities.push(cb); }
  onLines(cb: (lines: ReplayLine[]) => void): void { this.lines.push(cb); }
  onStatus(cb: (s: SourceStatus) => void): void { this.statuses.push(cb); }
  onError(cb: (message: string, fatal: boolean) => void): void { this.errors.push(cb); }
  onConnection(cb: (up: boolean) => void): void { this.connections.push(cb); }
  abstract close(): void;
  protected error(message: string, fatal = false): void { for (const cb of this.errors) cb(message, fatal); }
  protected connection(up: boolean): void { for (const cb of this.connections) cb(up); }
  /** Hand one runner event to whoever listens. Anything that is not one is ignored. */
  protected emit(e: RunnerEvent): void {
    if (e.type === 'lines') { if (Array.isArray(e.lines) && e.lines.length) for (const cb of this.lines) cb(e.lines); }
    else if (e.type === 'status') {
      const s: SourceStatus = { phase: e.phase, tick: e.tick, tickCap: e.tickCap, spend: (Array.isArray(e.spend) ? e.spend : []).map((f) => f.usd), message: e.message, ...(e.commentary && typeof e.commentary === 'object' ? { commentary: e.commentary } : {}) };
      for (const cb of this.statuses) cb(s);
    }
    else if (e.type === 'error') this.error(String(e.message), false);
    else if (e.type === 'activity' && !('stale' in e) && Number.isInteger(e.faction) && Array.isArray(e.steps)) {
      const { seq: _s, type: _t, ...a } = e;
      for (const cb of this.activities) cb(a);
    }
  }
}

/** As much of a WebSocket as the source uses, so that a test can stand in for one. */
export interface SocketLike {
  onopen: ((e: unknown) => void) | null; onmessage: ((e: { data: unknown }) => void) | null;
  onclose: ((e: unknown) => void) | null; onerror: ((e: unknown) => void) | null;
  close(): void;
}
export interface SocketOptions {
  /** Makes the connection; the browser's WebSocket by default. */
  connect?: (url: string) => SocketLike;
  /** Milliseconds before the first try at reconnecting; doubles with each failure up to `retryMaxMs`. */
  retryMs?: number; retryMaxMs?: number;
  /** After this many tries in a row that never connected, give up (a fatal error). Default: never. */
  giveUpAfter?: number;
  /** Fetches the replay so far, to fill a gap; the browser's fetch by default. */
  fetchReplay?: (url: string) => Promise<Uint8Array>;
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(String(res.status));
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * The hosted API's live stream (`LiveMessage` in src/server/api.ts): a WebSocket whose messages are the runner's
 * events as JSON, each with a sequence number counted from 1. If the connection drops it is made again with
 * `?from=<the next number wanted>`, and events numbered at or below the last one seen are dropped, so each line is
 * delivered once. A `gap` message says the server no longer holds the lines up to some point: those are read from
 * the replay so far, and the stream carries on after them. Stops for good once the match is done or failed.
 */
export class SocketSource extends Source {
  /** The last sequence number seen; 0 before the first. */
  seq = 0;
  /** The sequence number of the last status handed on; 0 before the first. */
  private statusSeq = 0;
  /** The sequence number of each faction's last activity handed on. */
  private activitySeq = new Map<number, number>();
  /** Replay lines handed on so far. */
  lineCount = 0;
  private socket: SocketLike | null = null;
  private closed = false;
  private finished = false;
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Messages held back, in order, while a gap is being filled from the replay; null when none is. */
  private held: LiveMessage[] | null = null;

  constructor(private url: string, private opts: SocketOptions = {}) {
    super();
    // Not at once: whoever made this has not had the chance to listen yet.
    this.timer = setTimeout(() => this.open(), 0);
  }

  private open(): void {
    this.timer = null;
    if (this.closed) return;
    const url = this.seq < 1 ? this.url : `${this.url}${this.url.includes('?') ? '&' : '?'}from=${this.seq + 1}`;
    let s: SocketLike;
    try { s = (this.opts.connect ?? ((u) => new WebSocket(u) as unknown as SocketLike))(url); }
    catch (e) { this.dropped(`could not connect: ${(e as Error).message}`); return; }
    this.socket = s;
    let up = false;
    s.onopen = () => { if (this.socket !== s) return; up = true; this.failures = 0; this.connection(true); };
    s.onmessage = (m) => {
      if (this.socket !== s) return;
      let e: LiveMessage;
      try { e = JSON.parse(String(m.data)); } catch { return; }
      if (typeof e !== 'object' || e === null) return;
      if (this.held) this.held.push(e); else this.take(e);
    };
    s.onerror = () => {}; // a close always follows, and says no more than this would
    s.onclose = () => {
      if (this.socket !== s) return;
      this.socket = null;
      if (up) this.connection(false);
      // While a gap is being filled the stream is not needed; it is asked for again afterwards if there is more to come.
      if (!this.held) this.dropped(up ? 'the connection was lost' : 'could not connect');
    };
  }

  private take(e: LiveMessage): void {
    if (this.closed) return;
    if (e.type === 'gap') { if (e.line > this.lineCount) void this.fill(e); return; }
    if (e.type === 'activity') {
      // Only the newest of each faction counts, and it says nothing of where the lines have got to.
      const f = Number(e.faction);
      if (typeof e.seq !== 'number' || e.seq <= (this.activitySeq.get(f) ?? 0)) return;
      this.activitySeq.set(f, e.seq);
      this.emit(e);
      return;
    }
    if (typeof e.seq === 'number') {
      // A status says how things stand, so the newest one seen counts even when it is numbered below lines already
      // taken: a late joiner is sent the latest status with the lines still held, and when the match is waiting on
      // a model that status is older than those lines (and than the gap that was filled to reach them).
      if (e.type === 'status' ? e.seq <= this.statusSeq : e.seq <= this.seq) return;
      if (e.type === 'status') this.statusSeq = e.seq;
      this.seq = Math.max(this.seq, e.seq);
    }
    if (e.type === 'lines' && Array.isArray(e.lines)) this.lineCount += e.lines.length;
    if (e.type === 'status' && (e.phase === 'done' || e.phase === 'failed')) this.finished = true;
    this.emit(e);
    if (this.finished) this.close();
  }

  /** Hand on the lines the server no longer holds, read from the replay so far; then whatever arrived meanwhile. */
  private async fill(gap: GapMessage): Promise<void> {
    this.held = [];
    for (let next: LiveMessage | undefined = gap; next && !this.closed; next = this.held.shift()) {
      if (next.type !== 'gap') { this.take(next); continue; }
      if (next.line <= this.lineCount) continue;
      try {
        const all = parseReplayLines(await (this.opts.fetchReplay ?? fetchBytes)(next.replayUrl));
        if (all.length < next.line) throw new Error('the replay is shorter than the stream');
        const missing = all.slice(this.lineCount, next.line);
        this.lineCount = next.line;
        this.seq = Math.max(this.seq, next.from - 1);
        if (!this.closed) this.emit({ seq: this.seq, type: 'lines', lines: missing });
      } catch {
        this.error('the earlier part of this match could not be loaded; reload the page to try again', true);
        this.close();
      }
    }
    this.held = null;
    // The connection may have gone meanwhile; if there is more to come, ask again from where this got to.
    if (!this.closed && !this.socket && this.timer === null) this.dropped('the connection was lost');
  }

  private dropped(why: string): void {
    if (this.closed) return;
    this.failures++;
    const giveUp = this.opts.giveUpAfter !== undefined && this.failures >= this.opts.giveUpAfter;
    this.error(giveUp ? why : `${why}; trying again`, giveUp);
    if (giveUp) { this.close(); return; }
    const first = this.opts.retryMs ?? 500, most = this.opts.retryMaxMs ?? 5000;
    this.timer = setTimeout(() => this.open(), Math.min(most, first * 2 ** (this.failures - 1)));
  }

  close(): void {
    this.closed = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const s = this.socket;
    this.socket = null;
    try { s?.close(); } catch { /* already gone */ }
  }
}

/**
 * A recorded match as the runner would have sent it (sequence numbers from 1): a 'prep' status, then the lines in file order in batches
 * that each end with the `ticksPerBatch`-th tick line since the last (and what follows it up to the next wake-up,
 * command or tick), each followed by a 'running' status, and a 'done' status after the last. Spend is worked out
 * from the wake-ups' token counts at list prices, as the agent panel does.
 */
export function replayEvents(lines: readonly ReplayLine[], ticksPerBatch = 10, activity = false): RunnerEvent[] {
  const header = lines.find((l): l is HeaderLine => l.k === 'header');
  const tickCap = header?.rules.tickCap ?? 0, n = header?.factions.length ?? 0;
  const usage = Array.from({ length: n }, noUsage);
  const status = (phase: StatusEvent['phase']): StatusEvent => {
    const spend = usage.map((u, f) => ({ name: header!.factions[f].name, model: header!.factions[f].model, usage: { ...u }, usd: u.calls ? usd(u, PRICES[header!.factions[f].model]) : 0 }));
    return { seq: ++seq, type: 'status', phase, tick, tickCap, spend, spendUsd: spend.reduce((a, s) => a + (s.usd ?? 0), 0) };
  };
  const out: RunnerEvent[] = [];
  let seq = 0, tick = 0, batch: ReplayLine[] = [], ticks = 0;
  out.push(status('prep'));
  const flush = () => {
    if (!batch.length) return;
    // With `activity`: each wake-up in the batch is first shown under way, as its agent's last steps.
    if (activity) for (const w of batch) if (w.k === 'wake') out.push({ seq: ++seq, type: 'activity', ...recordedActivity(w) });
    out.push({ seq: ++seq, type: 'lines', lines: batch });
    out.push(status('running'));
    batch = []; ticks = 0;
  };
  const per = Math.max(1, Math.floor(ticksPerBatch));
  for (const l of lines) {
    // A batch ends where the next tick's own lines begin: memory and hash lines stay with the tick they follow.
    if (ticks >= per && (l.k === 'tick' || l.k === 'wake' || l.k === 'cmd' || l.k === 'design')) flush();
    batch.push(l);
    if (l.k === 'tick') { ticks++; tick = l.t + 1; }
    if (l.k === 'wake' && usage[l.faction]) addUsage(usage[l.faction], l.usage);
  }
  flush();
  out.push(status('done'));
  return out;
}

/** A recorded wake-up as it would have looked just before its turn ended: its last steps, still at work. */
export function recordedActivity(w: Extract<ReplayLine, { k: 'wake' }>): AgentActivity {
  const at = w.at ?? Date.now();
  return { faction: w.faction, tick: w.tick, state: 'working', since: at - 30_000, at, commands: w.commands?.length ?? 0, budget: 12, steps: stepsOf(transcriptItems(w.transcript ?? [])) };
}

/** The feed's items of a transcript as live steps. */
export function stepsOf(items: readonly FeedItem[]): LiveStep[] {
  return newest(items.flatMap((it): LiveStep[] => {
    if (it.kind === 'text') return [{ kind: 'say', text: tail(it.text, LIVE.text) }];
    if (it.kind === 'reasoning') return [{ kind: 'think', text: tail(it.text, LIVE.text) }];
    if (it.kind === 'call') return [{ kind: 'tool', tool: it.name, text: tail(it.summary, LIVE.call), state: it.isError ? 'error' : it.result === undefined ? 'running' : 'done', ...(it.result ? { out: tail(it.result, LIVE.out) } : {}) }];
    return [];
  }));
}

export interface DevOptions {
  /** Ticks a second (default 50), and ticks in each batch (default a tenth of a second's worth). */
  rate?: number; batch?: number;
  /** Milliseconds spent in the prep phase before the first line (default 1000). */
  prepMs?: number;
  /** Stop before the batch that would pass this tick, until `resume()`: for looking at a match held half way. */
  holdAt?: number;
  /** Send the prep status and then nothing until `send()` is called: no timers, so a test decides what has arrived. */
  byHand?: boolean;
  /** Before each batch's wake-ups, send what those agents were doing (recordedActivity), as a dev box's runner does. */
  activity?: boolean;
  /** Join late, at this tick: the batches up to it come first with no status among them (and no prep), then the
   *  status after them, as the hosted stream sends its history to a watcher who joins a match late. */
  join?: number;
}

/** The events as a watcher who joins at `tick` is sent them (see DevOptions.join). */
export function joinedLate(events: readonly RunnerEvent[], tick: number): RunnerEvent[] {
  let cut = events.findIndex((e) => e.type === 'lines' && e.lines.some((l) => l.k === 'tick' && l.t >= tick));
  if (cut < 0) cut = events.length;
  const before = events.slice(0, cut), status = before.filter((e) => e.type === 'status').pop();
  return [...before.filter((e) => e.type === 'lines'), ...(status ? [status] : []), ...events.slice(cut)];
}

/** A recorded replay fed batch by batch at a chosen rate: live mode without a server (`?live=<replay-url>&rate=`). */
export class DevSource extends Source {
  private events: RunnerEvent[];
  private next = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private gap: number;
  /** Feeding is stopped (by `pause()` or at `holdAt`). */
  held = false;

  constructor(lines: readonly ReplayLine[], private opts: DevOptions = {}) {
    super();
    const rate = opts.rate && opts.rate > 0 ? opts.rate : 50, batch = Math.max(1, Math.floor(opts.batch && opts.batch > 0 ? opts.batch : rate / 10));
    this.events = replayEvents(lines, batch, !!opts.activity);
    if (opts.join !== undefined) this.events = joinedLate(this.events, opts.join);
    this.gap = (1000 * batch) / rate;
    this.held = !!opts.byHand;
    this.timer = setTimeout(() => { this.timer = null; this.connection(true); if (opts.byHand) this.emit(this.events[this.next++]); else this.step(); }, 0);
  }
  static async fetch(url: string, opts: DevOptions = {}): Promise<DevSource> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    return new DevSource(parseReplayLines(new Uint8Array(await res.arrayBuffer())), opts);
  }

  /** Send the next status, or the next batch of lines with the status after it, and book the one after. */
  private step(): void {
    this.timer = null;
    if (this.closed || this.held || this.next >= this.events.length) return;
    const e = this.events[this.next];
    const hold = this.opts.holdAt;
    if (hold !== undefined && e.type === 'lines' && e.lines.some((l) => l.k === 'tick' && l.t >= hold)) { this.held = true; this.opts = { ...this.opts, holdAt: undefined }; return; }
    this.next++;
    this.emit(e);
    const after = this.events[this.next];
    if (!after) return;
    // A status goes out with the lines it follows; the wait is before the next lines.
    const wait = after.type === 'status' || (after.type === 'activity' && e.type === 'activity') ? 0 : e.type === 'status' && e.phase === 'prep' ? this.opts.prepMs ?? 1000 : this.gap;
    if (wait === 0) this.step(); else this.timer = setTimeout(() => this.step(), wait);
  }
  /** Send the next `batches` batches of lines now, each with the status after it (after the last, 'done'), whether
   *  or not feeding is stopped. Returns how many were sent: fewer when the replay ran out. */
  send(batches = 1): number {
    let sent = 0;
    while (!this.closed && this.next < this.events.length && (sent < batches || this.events[this.next].type !== 'lines')) {
      const e = this.events[this.next++];
      if (e.type === 'lines') sent++;
      this.emit(e);
    }
    return sent;
  }
  pause(): void { this.held = true; if (this.timer !== null) clearTimeout(this.timer); this.timer = null; }
  resume(): void { if (!this.held) return; this.held = false; if (this.timer === null) this.step(); }
  /** Everything has been sent. */
  get finished(): boolean { return this.next >= this.events.length; }
  close(): void { this.closed = true; if (this.timer !== null) clearTimeout(this.timer); this.timer = null; }
}

/** The newest tick arrived may trail the runner's own by this many and still be at the live edge. */
const LIVE_EDGE_TICKS = 30;

/** The part of a re-simulation that a live match needs: somewhere to send what the new lines add. */
export interface Appendable { append(part: ResimPart): void }

export interface SessionHooks {
  /** The header and the first tick have arrived: `model`, `timeline` and `feed` exist from now on. Called once. */
  onReady?: (session: LiveSession) => void;
  /** Anything changed: lines arrived, or the status did. */
  onChange?: (session: LiveSession) => void;
}

/**
 * A match being followed. Holds what the source has said (`state`) and, from the first tick on, the model, the
 * timeline and the agent feed, each grown by every batch at the cost of that batch. Once `attach`ed to a
 * controller (and to a re-simulation, if there is one) it keeps those in step too.
 */
export class LiveSession {
  state: LiveState = { phase: 'connecting', tick: 0, tickCap: 0, spend: [], following: false, error: null, connected: false };
  model: ReplayModel | null = null;
  timeline: TimelineBuilder | null = null;
  feed: AgentFeed | null = null;
  /** Milliseconds the last batch took to take in, and its size: for measuring. */
  lastAppend = { ms: 0, lines: 0 };
  private waiting: ReplayLine[] = []; // lines from before the first tick
  private ctl: Controller | null = null;
  private resim: Appendable | null = null;

  constructor(readonly source: LiveSource, private hooks: SessionHooks = {}) {
    source.onLines((lines) => this.take(lines));
    source.onStatus(({ message, ...s }) => {
      // Once the match is over nobody is at work in it.
      if (s.phase !== 'prep' && s.phase !== 'running') this.activity.clear();
      this.set({ ...s, agents: this.agents(), ...(s.phase !== 'failed' ? { error: null } : message ? { error: message } : {}) });
    });
    source.onError((message) => this.set({ error: message }));
    source.onConnection((up) => this.set({ connected: up, ...(up ? { error: null } : {}) }));
    source.onActivity((a) => {
      // A turn already in the replay is over, whatever an activity that arrives late says of it.
      if ((this.woke.get(a.faction) ?? -1) >= a.tick) return;
      this.activity.set(a.faction, a);
      this.set({ agents: this.agents() });
    });
  }

  /** Each faction's newest activity, and the tick of its newest wake-up in the lines so far. */
  private activity = new Map<number, AgentActivity>();
  private woke = new Map<number, number>();
  private agents(): AgentActivity[] { return [...this.activity.values()].sort((a, b) => a.faction - b.faction); }
  /** Forgets the activity of turns the lines now hold; true if any went. */
  private settle(lines: readonly ReplayLine[]): boolean {
    let gone = false;
    for (const l of lines) {
      if (l.k !== 'wake') continue;
      this.woke.set(l.faction, Math.max(l.tick, this.woke.get(l.faction) ?? -1));
      const a = this.activity.get(l.faction);
      if (a && a.tick <= l.tick) { this.activity.delete(l.faction); gone = true; }
    }
    return gone;
  }

  /** Keep a controller (its length, its timeline, its `live` state) and a re-simulation in step from now on. Call
   *  it in the same turn as the re-simulation is made from `model.replay`, so that no batch falls between. */
  attach(ctl: Controller, resim: Appendable | null = null): void {
    this.ctl = ctl; this.resim = resim;
    ctl.useTimeline(this.timeline?.events() ?? []);
    ctl.setLive(this.state);
  }

  /** Whether the lines arrived so far are history the runner is well past. A late joiner is sent the lines held first
   *  and the latest status after them (cloud/src/room.ts), so lines before any status are history; so are lines
   *  that trail well behind the tick the runner last said it had reached. */
  private catchingUp(): boolean {
    const m = this.model, s = this.state;
    if (!m || !m.length) return false;
    if (s.phase === 'connecting') return true;
    return s.phase === 'running' && m.tickOf(m.length - 1) + 1 + LIVE_EDGE_TICKS < s.tick;
  }

  private set(change: Partial<LiveState>): void {
    // The controller owns `following`; everything else is as the source says.
    this.state = { ...this.state, ...change };
    this.state.catchingUp = this.catchingUp();
    if (this.ctl) { const { following: _f, ...rest } = this.state; this.ctl.setLive(rest); this.state = this.ctl.live!; }
    this.hooks.onChange?.(this);
  }

  private take(lines: ReplayLine[]): void {
    const t0 = performance.now();
    const settled = this.settle(lines);
    if (settled) this.state = { ...this.state, agents: this.agents() };
    if (!this.model) {
      this.waiting.push(...lines);
      const header = this.waiting.find((l): l is HeaderLine => l.k === 'header');
      if (!header || !this.waiting.some((l) => l.k === 'tick')) { this.hooks.onChange?.(this); return; }
      this.model = new ReplayModel(emptyReplay(header));
      this.model.append(this.waiting.filter((l) => l !== header));
      this.waiting = [];
      this.timeline = new TimelineBuilder(this.model);
      this.feed = new AgentFeed(this.model.replay);
      this.lastAppend = { ms: performance.now() - t0, lines: lines.length };
      this.state = { ...this.state, catchingUp: this.catchingUp() };
      this.hooks.onReady?.(this);
      this.hooks.onChange?.(this);
      return;
    }
    this.model.append(lines);
    this.timeline!.update();
    this.feed!.update();
    this.resim?.append(resimPart(lines));
    this.lastAppend = { ms: performance.now() - t0, lines: lines.length };
    if (this.ctl) {
      this.ctl.useTimeline(this.timeline!.events());
      this.ctl.setLength(this.model.length);
    }
    if (settled || this.catchingUp() !== !!this.state.catchingUp) { this.set({}); return; } // set() tells onChange
    this.hooks.onChange?.(this);
  }

  close(): void { this.source.close(); }
}
