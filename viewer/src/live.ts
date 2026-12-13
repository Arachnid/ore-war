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
import { AgentFeed } from './feed';
import { ReplayModel } from './model';
import { TimelineBuilder } from './timeline';

// TODO: import RunnerEvent from src/server/protocol.ts once the runner service lands; this is the spec's shape
// (docs/superpowers/specs/2026-12-13-m3-hosted.md), declared here so the viewer does not wait on it.
export type RunnerPhase = 'prep' | 'running' | 'done' | 'failed';
export interface RunnerStatus {
  phase: RunnerPhase; tick: number; tickCap: number;
  /** List-price spend so far per faction. Read loosely (see `spendOf`): dollars, or an object with the dollars in it. */
  spend: unknown;
}
export type RunnerEvent =
  | ({ seq: number; type: 'status' } & RunnerStatus)
  /** Replay lines as JSON objects, in file order: header, design, wake, cmd, tick, mem, hash, end. */
  | { seq: number; type: 'lines'; lines: ReplayLine[] }
  | { seq: number; type: 'error'; message: string };

/** What a source says besides lines. `connected` is false while a dropped connection is being re-made. */
export interface SourceStatus { phase: RunnerPhase; tick: number; tickCap: number; spend: (number | null)[] }
export interface LiveSource {
  /** Each batch of lines, in order, each line once. */
  onLines(cb: (lines: ReplayLine[]) => void): void;
  onStatus(cb: (s: SourceStatus) => void): void;
  /** Something went wrong: the runner's error, or the connection's. `fatal`: nothing more will come. */
  onError(cb: (message: string, fatal: boolean) => void): void;
  /** The connection came up or went down. */
  onConnection(cb: (up: boolean) => void): void;
  close(): void;
}

/** Spend per faction in dollars from whatever the status holds: numbers, or objects with `usd`, `cost` or `total`. */
export function spendOf(v: unknown): (number | null)[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => {
    if (typeof x === 'number') return Number.isFinite(x) ? x : null;
    if (typeof x === 'object' && x !== null) for (const k of ['usd', 'cost', 'total']) { const n = (x as Record<string, unknown>)[k]; if (typeof n === 'number' && Number.isFinite(n)) return n; }
    return null;
  });
}

abstract class Source implements LiveSource {
  private lines: ((lines: ReplayLine[]) => void)[] = [];
  private statuses: ((s: SourceStatus) => void)[] = [];
  private errors: ((message: string, fatal: boolean) => void)[] = [];
  private connections: ((up: boolean) => void)[] = [];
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
    else if (e.type === 'status') { const s = { phase: e.phase, tick: e.tick, tickCap: e.tickCap, spend: spendOf(e.spend) }; for (const cb of this.statuses) cb(s); }
    else if (e.type === 'error') this.error(String(e.message), false);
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
}

/**
 * The hosted API's live stream: a WebSocket whose messages are RunnerEvents as JSON. Every event has a sequence
 * number. If the connection drops it is made again with `?from=<the last number seen>`, and events numbered at
 * or below that are dropped, so that each line is delivered once whether the server resumes after that number,
 * at it, or from the start. Stops for good once the match is done or failed.
 */
export class SocketSource extends Source {
  /** The last sequence number seen; -1 before the first. */
  seq = -1;
  private socket: SocketLike | null = null;
  private closed = false;
  private finished = false;
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private url: string, private opts: SocketOptions = {}) {
    super();
    // Not at once: whoever made this has not had the chance to listen yet.
    this.timer = setTimeout(() => this.open(), 0);
  }

  private open(): void {
    this.timer = null;
    if (this.closed) return;
    const url = this.seq < 0 ? this.url : `${this.url}${this.url.includes('?') ? '&' : '?'}from=${this.seq}`;
    let s: SocketLike;
    try { s = (this.opts.connect ?? ((u) => new WebSocket(u) as unknown as SocketLike))(url); }
    catch (e) { this.dropped(`could not connect: ${(e as Error).message}`); return; }
    this.socket = s;
    let up = false;
    s.onopen = () => { if (this.socket !== s) return; up = true; this.failures = 0; this.connection(true); };
    s.onmessage = (m) => {
      if (this.socket !== s) return;
      let e: RunnerEvent;
      try { e = JSON.parse(String(m.data)); } catch { return; }
      if (typeof e !== 'object' || e === null) return;
      if (typeof e.seq === 'number') { if (e.seq <= this.seq) return; this.seq = e.seq; }
      if (e.type === 'status' && (e.phase === 'done' || e.phase === 'failed')) this.finished = true;
      this.emit(e);
      if (this.finished) this.close();
    };
    s.onerror = () => {}; // a close always follows, and says no more than this would
    s.onclose = () => {
      if (this.socket !== s) return;
      this.socket = null;
      if (up) this.connection(false);
      this.dropped(up ? 'the connection was lost' : 'could not connect');
    };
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
 * A recorded match as the runner would have sent it: a 'prep' status, then the lines in file order in batches
 * that each end with the `ticksPerBatch`-th tick line since the last (and what follows it up to the next wake-up,
 * command or tick), each followed by a 'running' status, and a 'done' status after the last. Spend is worked out
 * from the wake-ups' token counts at list prices, as the agent panel does.
 */
export function replayEvents(lines: readonly ReplayLine[], ticksPerBatch = 10): RunnerEvent[] {
  const header = lines.find((l): l is HeaderLine => l.k === 'header');
  const tickCap = header?.rules.tickCap ?? 0, n = header?.factions.length ?? 0;
  const usage = Array.from({ length: n }, noUsage);
  const spend = () => usage.map((u, f) => (u.calls ? usd(u, PRICES[header!.factions[f].model]) : 0));
  const out: RunnerEvent[] = [];
  let seq = 0, tick = 0, batch: ReplayLine[] = [], ticks = 0;
  out.push({ seq: seq++, type: 'status', phase: 'prep', tick: 0, tickCap, spend: spend() });
  const flush = () => {
    if (!batch.length) return;
    out.push({ seq: seq++, type: 'lines', lines: batch });
    out.push({ seq: seq++, type: 'status', phase: 'running', tick, tickCap, spend: spend() });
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
  out.push({ seq: seq++, type: 'status', phase: 'done', tick, tickCap, spend: spend() });
  return out;
}

export interface DevOptions {
  /** Ticks a second (default 50), and ticks in each batch (default a tenth of a second's worth). */
  rate?: number; batch?: number;
  /** Milliseconds spent in the prep phase before the first line (default 1000). */
  prepMs?: number;
  /** Stop before the batch that would pass this tick, until `resume()`: for looking at a match held half way. */
  holdAt?: number;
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
    this.events = replayEvents(lines, batch);
    this.gap = (1000 * batch) / rate;
    this.timer = setTimeout(() => { this.connection(true); this.step(); }, 0);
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
    const wait = after.type === 'status' ? 0 : e.type === 'status' && e.phase === 'prep' ? this.opts.prepMs ?? 1000 : this.gap;
    if (wait === 0) this.step(); else this.timer = setTimeout(() => this.step(), wait);
  }
  pause(): void { this.held = true; if (this.timer !== null) clearTimeout(this.timer); this.timer = null; }
  resume(): void { if (!this.held) return; this.held = false; if (this.timer === null) this.step(); }
  /** Everything has been sent. */
  get finished(): boolean { return this.next >= this.events.length; }
  close(): void { this.closed = true; if (this.timer !== null) clearTimeout(this.timer); this.timer = null; }
}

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
    source.onStatus((s) => this.set({ ...s, ...(s.phase === 'failed' ? {} : { error: null }) }));
    source.onError((message) => this.set({ error: message }));
    source.onConnection((up) => this.set({ connected: up, ...(up ? { error: null } : {}) }));
  }

  /** Keep a controller (its length, its timeline, its `live` state) and a re-simulation in step from now on. Call
   *  it in the same turn as the re-simulation is made from `model.replay`, so that no batch falls between. */
  attach(ctl: Controller, resim: Appendable | null = null): void {
    this.ctl = ctl; this.resim = resim;
    ctl.useTimeline(this.timeline?.events() ?? []);
    ctl.setLive(this.state);
  }

  private set(change: Partial<LiveState>): void {
    // The controller owns `following`; everything else is as the source says.
    this.state = { ...this.state, ...change };
    if (this.ctl) { const { following: _f, ...rest } = this.state; this.ctl.setLive(rest); this.state = this.ctl.live!; }
    this.hooks.onChange?.(this);
  }

  private take(lines: ReplayLine[]): void {
    const t0 = performance.now();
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
    this.hooks.onChange?.(this);
  }

  close(): void { this.source.close(); }
}
