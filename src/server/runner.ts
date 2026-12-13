// One match, from request to replay: prep for the model factions, then the match, then (if asked for) a commentary
// on the finished replay, with everything that happens kept as a numbered list of events that watchers read from
// wherever they left off.
import { randomUUID } from 'node:crypto';
import { warmCompiler } from '../bot/compile';
import { runCommentary } from '../commentary/commentator';
import type { NotesFile } from '../commentary/notes';
import type { ShotsFile } from '../commentary/shots';
import { HARNESS, type Budgets } from '../config';
import { makeAdapter, type GatewayConfig } from '../harness/adapters/gateway';
import type { CompleteRequest, Completion, ModelAdapter } from '../harness/adapters/types';
import { LlmAgent } from '../harness/agent';
import { debriefPrompt } from '../devbox/debrief';
import { OpenCodeHarness } from '../devbox/opencode';
import { TurnDoor, type RepoReader } from '../harness/door';
import { RepoError } from '../harness/repo';
import { OutsideAgent, type OutsideHarness } from '../harness/outside';
import { Library, type PrepFile } from '../harness/library';
import { runMatch, type FactionSetup } from '../harness/match';
import { runPrep } from '../harness/prep';
import { systemPrompt } from '../harness/prompt';
import { ScriptedAgent } from '../harness/scripted';
import { ToolExecutor } from '../harness/tools';
import { PRICES, addUsage, noUsage, usd, type Price, type Usage } from '../harness/spend';
import type { ReplayLine } from '../replay/format';
import { packLines } from '../replay/writer';
import { LIMITS, type CommentaryRequest, type CommentaryStatus, type FactionRequest, type FactionSpend, type MatchSummary, type Phase, type RunnerEvent, type StatusEvent, type StopReason } from './protocol';
import type { ValidMatch } from './validate';

export interface RunnerOptions {
  /** The AI Gateway every model call goes through. Without one only scripted factions can play. */
  gateway?: GatewayConfig | null;
  log?: (line: string) => void;
  /** The prep session's budget. Default: the command line's. */
  prep?: Partial<typeof HARNESS.prep>;
  /** List prices by model name, dollars per million tokens. Default: the built-in table. */
  prices?: Record<string, Price>;
  batchTicks?: number; batchBytes?: number;
  /** Stands in for the model endpoints. For tests. */
  adapterFor?: (faction: FactionRequest) => ModelAdapter;
  /** Stands in for the commentator's model endpoint. For tests. */
  commentatorFor?: (commentary: CommentaryRequest) => ModelAdapter;
  /** How long a commentary may take before it is ended with what it has. Default: LIMITS.commentary.wallClockMs. */
  commentaryMs?: number;
  /** How long a dev-box agent's debrief may take. Default: HARNESS.devbox.debriefMs. */
  debriefMs?: number;
}

/** A failure whose message may be shown to anyone. Anything else that is thrown is reported without its text. */
class Failure extends Error {}

/** Counts what a faction's model calls cost, and refuses calls the runner no longer wants made. */
class Metered implements ModelAdapter {
  readonly usage = noUsage();
  constructor(private inner: ModelAdapter | null, private refuse: () => string | null) {}
  /** Let go of the adapter, and the token inside it. */
  close(): void { this.inner = null; }
  async complete(req: CompleteRequest): Promise<Completion> {
    const why = this.inner ? this.refuse() : 'the match is over';
    if (why) throw new Error(why);
    const res = await this.inner!.complete(req);
    addUsage(this.usage, { calls: 1, input: res.usage.input, cacheRead: res.usage.cacheRead ?? 0, cacheWrite: res.usage.cacheWrite ?? 0, output: res.usage.output });
    return res;
  }
}

// A rough size, cheap to work out: only the lines that carry a program or a memory image are big.
function sizeOf(l: ReplayLine): number {
  if (l.k === 'mem') return l.data.length + 200;
  if (l.k === 'design') return l.wasm.length + l.source.length + 200;
  if (l.k === 'wake' || l.k === 'header') return JSON.stringify(l).length;
  return 1500;
}

export class Runner {
  phase: Phase = 'idle';
  id: string | null = null;
  tick = 0;
  /** Every event so far; an event's `seq` is its place in this list, counted from 1. The `lines` events share their
   *  line objects with the replay being written, so the list costs little beyond the replay itself. */
  readonly events: RunnerEvent[] = [];
  private lines: ReplayLine[] | null = null;
  private pending: ReplayLine[] = [];
  private pendingTicks = 0;
  private pendingBytes = 0;
  private finalReplay: Uint8Array | null = null;
  private watchers = new Set<() => void>();
  private stopRequested = false;
  /** Aborted when a stop is requested: ends a dev-box debrief in hand. */
  private stopper = new AbortController();
  /** The dev-box agents of the match in hand, debriefed when it is over. */
  private boxAgents: { agent: OutsideAgent; faction: number; branch?: string; setup: PrepFile }[] = [];
  private secrets: string[] = [];
  private match: ValidMatch | null = null;
  private meters: (Metered | null)[] = [];
  /** What each dev-box faction's harness has reported spending, turn by turn. */
  private boxUsage: (Usage | null)[] = [];
  /** Where dev-box factions' `orewar` commands come in (GET/POST /door/... on the service). */
  readonly door = new TurnDoor();
  /** How the commentary stands; null when none was asked for, and until the match is over. */
  commentary: CommentaryStatus | null = null;
  private commentator: ModelAdapter | null = null;
  private notesFile: NotesFile | null = null;
  private shotsFile: ShotsFile | null = null;
  private log: (line: string) => void;

  constructor(private o: RunnerOptions = {}) { this.log = o.log ?? (() => {}); }

  get busy(): boolean { return this.phase !== 'idle'; }
  get finished(): boolean { return this.phase === 'done' || this.phase === 'failed'; }

  /** Begin a checked match. Returns at once; the match runs on, and `finishedPromise` settles when it is over. */
  start(match: ValidMatch): string {
    if (this.busy) throw new Error('the runner already has a match');
    this.match = match;
    this.id = randomUUID();
    const gateway = this.o.gateway ?? null;
    this.secrets = gateway?.token ? [gateway.token] : [];
    const c = match.commentary;
    if (c) this.commentator = this.o.commentatorFor?.(c) ?? makeAdapter({ model: c.model, effort: c.effort, metadata: { app: 'ore-war', match: this.id!, faction: 'commentator' } }, gateway);
    this.boxUsage = match.factions.map((f) => (f.adapter === 'devbox' ? noUsage() : null));
    this.meters = match.factions.map((f) => (f.adapter !== 'gateway' ? null : new Metered(
      this.o.adapterFor?.(f) ?? makeAdapter({ model: f.model!, effort: f.effort, metadata: { app: 'ore-war', match: this.id!, faction: f.name } }, gateway),
      // During prep a stop or a passed spend cap ends the session at its next model call; a match ends at a wake-up instead.
      () => (this.phase !== 'prep' ? null : this.stopRequested ? 'the match was stopped' : this.overCap() ? 'the spend cap was reached' : null))));
    // Dev-box factions have no prep here: their repository is their preparation.
    const model = this.meters.some((m) => m);
    this.setPhase(model ? 'prep' : 'running');
    this.done = this.run(match, model).catch((e) => this.fail(e));
    return this.id;
  }
  /** Settles when the match is over, however it ended. Never rejects. */
  done: Promise<void> = Promise.resolve();

  /** Ask the match to end at its next wake-up, or its commentary after the model call in hand (what it has
   *  written so far is kept). False if there is nothing to stop. */
  stop(): boolean {
    if (!this.busy || this.finished) return false;
    if (!this.stopRequested) this.log(`match ${this.id}: stop requested`);
    this.stopRequested = true;
    this.stopper.abort();
    return true;
  }

  /** The replay so far as a gzip file; null before the match itself has begun. */
  replay(): Uint8Array | null {
    if (this.finalReplay) return this.finalReplay;
    return this.lines ? packLines(this.lines) : null;
  }

  /** The commentary's files, once it is over; null when there is none (yet), or it left none. */
  notes(): NotesFile | null { return this.notesFile; }
  shots(): ShotsFile | null { return this.shotsFile; }

  /** Call `fn` whenever there are new events. Returns the way to stop being called. */
  watch(fn: () => void): () => void { this.watchers.add(fn); return () => { this.watchers.delete(fn); }; }

  spend(): FactionSpend[] {
    const prices = this.o.prices ?? PRICES;
    return (this.match?.factions ?? []).map((f, i) => {
      const usage: Usage = { ...(this.meters[i]?.usage ?? this.boxUsage[i] ?? noUsage()) };
      return { name: f.name, model: f.model ?? 'scripted', usage, usd: f.adapter === 'scripted' ? 0 : usd(usage, prices[f.model!]) };
    });
  }
  private total(): number { return this.spend().reduce((a, s) => a + (s.usd ?? 0), 0); }
  private overCap(): boolean { const cap = this.match?.spendCapUsd; return cap !== undefined && this.total() > cap; }

  /** Take every key out of a text that is about to leave the process. */
  private scrub(text: string): string {
    for (const s of this.secrets) text = text.split(s).join('[key]');
    return text;
  }

  private emit(e: Omit<StatusEvent, 'seq'> | { type: 'lines'; lines: ReplayLine[] } | { type: 'error'; message: string; fatal: boolean }): void {
    this.events.push({ ...e, seq: this.events.length + 1 } as RunnerEvent);
    for (const w of [...this.watchers]) w();
  }
  private status(extra: Pick<StatusEvent, 'result' | 'message'> = {}): void {
    const spend = this.spend();
    this.emit({ type: 'status', phase: this.phase as StatusEvent['phase'], tick: this.tick, tickCap: this.match!.tickCap, spend, spendUsd: spend.reduce((a, s) => a + (s.usd ?? 0), 0), ...extra, ...(this.commentary ? { commentary: { ...this.commentary } } : {}) });
  }
  private setPhase(phase: Phase, extra: Pick<StatusEvent, 'result' | 'message'> = {}): void {
    this.phase = phase;
    this.log(`match ${this.id}: ${phase}${extra.message ? `: ${extra.message}` : ''}`);
    this.status(extra);
  }
  private flush(): void {
    if (!this.pending.length) return;
    this.emit({ type: 'lines', lines: this.pending });
    this.pending = []; this.pendingTicks = 0; this.pendingBytes = 0;
  }
  private onLine(line: ReplayLine): void {
    this.lines!.push(line);
    this.pending.push(line);
    this.pendingBytes += sizeOf(line);
    if (line.k === 'tick') this.pendingTicks++;
    // The header goes out at once, so a watcher can draw the map while the first wake-up is still being thought about.
    if (line.k === 'header' || this.pendingBytes >= (this.o.batchBytes ?? LIMITS.batchBytes)) this.flush();
  }

  private async run(match: ValidMatch, model: boolean): Promise<void> {
    const preps: (PrepFile | null)[] = match.factions.map(() => null);
    if (model) {
      // A model will have programs compiled; load the compiler while its first call is out. A scripted match
      // needs none: its programs are the examples, which the image holds compiled.
      const began = Date.now();
      void warmCompiler().then((ok) => this.log(ok ? `match ${this.id}: compiler ready after ${Date.now() - began} ms` : `match ${this.id}: the compiler could not be started`));
      const P = { ...HARNESS.prep, ...this.o.prep };
      const budgets: Budgets = { toolCallsPerWake: P.toolCalls, outputTokensPerWake: P.outputTokens, maxTokensPerCall: match.budgets.maxTokensPerCall, contextTokens: P.contextTokens };
      await Promise.all(match.factions.map(async (f, i) => {
        const meter = this.meters[i];
        if (!meter) return;
        const agent = new LlmAgent(meter, { system: systemPrompt({ mode: 'prep', budgets, rules: match.rules }), model: f.model!, vision: !!f.vision, budgets });
        const { skipped, ...file } = await runPrep(agent, f.model!);
        preps[i] = file;
        this.log(`match ${this.id}: ${f.name}: prep made ${meter.usage.calls} model call(s)${skipped ? ', and was cut short' : ''}`);
        if (!skipped) return;
        // A model that never answered once will not answer in the match either: better to say so now.
        if (!meter.usage.calls && !this.stopRequested) throw new Failure(`faction "${f.name}": its model could not be used: ${this.scrub(skipped).slice(0, 300)}`);
        if (!this.stopRequested && !this.overCap()) this.emit({ type: 'error', fatal: false, message: `faction "${f.name}": prep was cut short: ${this.scrub(skipped).slice(0, 300)}` });
      }));
      if (this.stopRequested) throw new Failure('the match was stopped before it began');
      if (this.overCap()) throw new Failure('the spend cap was reached during prep, before the match began');
      this.setPhase('running');
    }

    this.lines = [];
    const batch = this.o.batchTicks ?? LIMITS.batchTicks;
    let why: StopReason | undefined;
    const factions: FactionSetup[] = match.factions.map((f, i) => {
      const meter = this.meters[i];
      if (f.adapter === 'devbox') return this.boxFaction(f, i, match);
      if (!meter) return { name: f.name, model: 'scripted', prep: null, examples: true, makeAgent: () => new ScriptedAgent() };
      return { name: f.name, model: f.model!, prep: preps[i], vision: !!f.vision, makeAgent: (system) => new LlmAgent(meter, { system, model: f.model!, vision: !!f.vision, budgets: match.budgets }) };
    });
    const r = await runMatch({
      map: match.map, seed: match.seed, factions, sites: factions.map((_f, i) => i), rules: match.rules, budgets: match.budgets, secrets: this.secrets,
      onLine: (line) => this.onLine(line),
      shouldStop: () => (why = this.stopRequested ? 'stop-requested' : this.overCap() ? 'spend-cap' : undefined),
      onProgress: (tick) => { this.tick = tick; this.flush(); this.status(); },
      // Between batches the event loop gets a turn: watchers are sent what they are owed and a stop request is heard.
      onTick: (tick) => {
        this.tick = tick;
        if (this.pendingTicks < batch) return;
        this.flush();
        return new Promise<void>((ok) => setImmediate(ok));
      },
    });
    this.flush();
    this.tick = r.ticks;
    this.finalReplay = r.replay;
    const result: MatchSummary = { ticks: r.ticks, ranking: r.ranking, places: r.places, skippedWakeUps: r.skipped, ...(why && r.stopped ? { stopped: why } : {}) };
    await this.debrief(match, result);
    this.forget();
    if (match.commentary) await this.commentate(match.commentary, r.replay, result);
    this.forgetCommentator();
    this.setPhase('done', { result });
  }

  /** A faction played by an agent in its dev box: OpenCode there, `orewar` commands back here through the door. */
  private boxFaction(f: ValidMatch['factions'][number], i: number, match: ValidMatch): FactionSetup {
    const box = f.box!, used = this.boxUsage[i]!;
    const slot = this.door.slot(box.token);
    if (box.repo) slot.repo = httpRepo(box.repo);
    const opencode = new OpenCodeHarness({ url: box.url, directory: box.directory ?? '/work', model: f.model!, ...(box.meter ? { meter: box.meter } : {}) });
    // Spend is counted as each turn reports it, so the spend cap is checked at the next wake-up as for any faction.
    const harness: OutsideHarness = { turn: async (prompt, signal) => { const r = await opencode.turn(prompt, signal); addUsage(used, r.usage); return r; } };
    this.secrets.push(box.token);
    return {
      name: f.name, model: f.model!, prep: box.setup, simulate: true,
      ...(box.branch && box.commit ? { repo: { branch: box.branch, commit: box.commit } } : {}),
      makeAgent: (system) => {
        const agent = new OutsideAgent({ model: f.model!, harness, slot, system, budgets: match.budgets, turnMs: HARNESS.devbox.turnMs, endGraceMs: HARNESS.devbox.endGraceMs });
        this.boxAgents.push({ agent, faction: i, setup: box.setup, ...(box.branch ? { branch: box.branch } : {}) });
        return agent;
      },
    };
  }

  /**
   * Once the match is over, each dev-box agent gets one more turn, its debrief: it hears the result, and keeps what
   * it wants (merging its match branch into main) and updates its notes for later matches. All at once, each with
   * its time limit; a stop request ends them. The match's result stands whatever happens here.
   */
  private async debrief(match: ValidMatch, result: MatchSummary): Promise<void> {
    const agents = this.boxAgents;
    this.boxAgents = [];
    if (!agents.length || this.stopRequested) return;
    const ms = this.o.debriefMs ?? HARNESS.devbox.debriefMs;
    const names = match.factions.map((f) => f.name);
    await Promise.all(agents.map(async ({ agent, faction, branch, setup }) => {
      const prompt = debriefPrompt({ result, me: faction, names, ...(branch ? { branch } : {}), minutes: Math.max(1, Math.round(ms / 60_000)), practice: HARNESS.prep.toolCalls });
      // Prep's tools, with a library as the match began: practice runs of its own, and its designs read from the branch.
      let practice: { tools: ToolExecutor; limit: number } | undefined;
      try { practice = { tools: new ToolExecutor(await Library.fromFile(setup)), limit: HARNESS.prep.toolCalls }; }
      catch (e) { this.log(`match ${this.id}: ${names[faction]}: no practice in the debrief: ${(e as Error).message}`); }
      const r = await agent.debrief(prompt, ms, this.stopper.signal, practice);
      const how = r.late ? 'ran out of time' : r.error ? `failed: ${this.scrub(r.error).slice(0, 200)}` : 'finished';
      this.log(`match ${this.id}: ${names[faction]}: debrief ${how}`);
      // Kept in the replay, after its end, with the prompt first as a wake-up's report is.
      const transcript = JSON.parse(this.scrub(JSON.stringify([{ role: 'user', content: [{ type: 'text', text: prompt }] }, ...(r.transcript ?? [])]))) as unknown[];
      this.onLine({ k: 'debrief', faction, transcript, ...(r.usage ? { usage: r.usage } : {}), ...(r.error ? { error: this.scrub(r.error).slice(0, 300) } : {}), ...(r.late ? { late: true } : {}) });
    }));
    this.flush();
    if (this.lines) this.finalReplay = packLines(this.lines);
  }

  /** The commentary on the finished replay. Whatever comes of it, the match is done and its replay stands. */
  private async commentate(c: NonNullable<ValidMatch['commentary']>, replay: Uint8Array, result: MatchSummary): Promise<void> {
    const price = (this.o.prices ?? PRICES)[c.model];
    const status: CommentaryStatus = this.commentary = { state: 'running', model: c.model, round: 0, toolCalls: 0, outputTokens: 0, notes: 0, shots: 0, usd: price ? 0 : null };
    const failed = (message: string) => { status.state = 'failed'; status.message = message; this.log(`match ${this.id}: commentary failed: ${message}`); };
    // Whoever stopped the match wants it over: a commentary is not begun after that.
    if (this.stopRequested) return failed('the match was stopped, so no commentary was written');
    this.setPhase('commentary', { result });
    const deadline = Date.now() + (this.o.commentaryMs ?? LIMITS.commentary.wallClockMs);
    let late = false;
    try {
      const r = await runCommentary({
        replay, adapter: this.commentator!, model: c.model, price, budgets: c.budgets, secrets: this.secrets,
        shouldStop: () => this.stopRequested || (late ||= Date.now() >= deadline),
        onProgress: (p) => {
          Object.assign(status, { round: p.round, toolCalls: p.toolCalls, outputTokens: p.outputTokens, notes: p.notes, shots: p.shots, usd: p.usd });
          this.status({ result });
        },
      });
      status.usd = r.usd; status.toolCalls = r.toolCalls; status.outputTokens = r.usage.output;
      const why = r.stoppedBecause === 'stopped' ? (late ? 'the commentary ran out of time' : 'the commentary was stopped')
        : r.stoppedBecause === 'model-failed' ? `the commentator's model could not be used: ${this.scrub(r.detail ?? '').slice(0, 300)}`
        : { finished: '', 'tool-calls': 'the tool-call budget ran out', 'output-tokens': 'the output-token budget ran out', spend: 'the spending limit was reached', idle: 'the commentator stopped working' }[r.stoppedBecause];
      if (r.error) return failed(`${why}, before a note or a shot was written`);
      this.notesFile = r.notes; this.shotsFile = r.shots;
      Object.assign(status, { state: 'done', hasNotes: !!r.notes, hasShots: !!r.shots, finished: r.finished, notes: r.notes?.notes.length ?? 0, shots: r.shots?.shots.length ?? 0, ...(r.finished ? {} : { message: `${why}; what was written is kept` }) });
      this.log(`match ${this.id}: commentary ${r.finished ? 'finished' : `cut short (${why})`}: ${status.notes} note(s), ${status.shots} shot(s), ${r.usage.calls} model call(s)`);
    } catch (e) {
      this.log(`match ${this.id}: commentary: internal error: ${this.scrub(String((e as Error)?.stack ?? e))}`);
      failed('the commentary could not be run (an internal error)');
    }
  }

  private fail(e: unknown): void {
    const message = e instanceof Failure ? e.message : 'the match could not be run (an internal error)';
    if (!(e instanceof Failure)) this.log(`match ${this.id}: internal error: ${this.scrub(String((e as Error)?.stack ?? e))}`);
    this.flush();
    this.emit({ type: 'error', fatal: true, message });
    this.forget();
    this.forgetCommentator();
    this.setPhase('failed', { message });
  }
  /** The factions' adapters are needed no longer. */
  private forget(): void {
    for (const m of this.meters) m?.close();
  }
  /** Nor the commentator's: the gateway token is held no longer. */
  private forgetCommentator(): void {
    this.commentator = null;
    this.secrets = [];
  }
}

/** A player's repository as the hosted app serves it to the runner (DevBoxRef.repo), read one file at a time. */
export function httpRepo(base: string, fetcher: typeof fetch = fetch): RepoReader {
  return (commit) => ({
    commit,
    read: async (path) => {
      const res = await fetcher(`${base}?commit=${encodeURIComponent(commit)}&path=${encodeURIComponent(path)}`);
      if (res.status === 404) return null;
      if (!res.ok) throw new RepoError((await res.text()).slice(0, 300) || `the repository answered ${res.status}`);
      return res.text();
    },
  });
}
