// OpenCode (https://opencode.ai), the standard harness agents run in their dev boxes, driven through its HTTP server
// (`opencode serve`). One OpenCode session lasts the whole match: each wake-up is one message in it, so the harness
// keeps its own context and compacts it as it sees fit. Model calls go wherever OpenCode's provider sends them; in a
// dev box that is our AI Gateway, through the box's outbound handler.
import { Agent, fetch as undiciFetch } from 'undici';
import type { HarnessTurn, OutsideHarness } from '../harness/outside';
import { LIVE, callText, newest, tail, type LiveStep } from '../harness/live';
import { budgetTokens, noUsage, type Usage } from '../harness/spend';

export interface OpenCodeOptions {
  /** Where `opencode serve` listens. */
  url: string;
  /** The working copy the agent works in. */
  directory: string;
  /** The model, as OpenCode's provider names it: for the gateway, `anthropic/claude-opus-5.5` and the like. */
  model: string;
  /** Default `orewar`: the chat-completions provider a dev box sets up for its own model (cloud/devbox/start.sh). */
  provider?: string;
  /** OPENCODE_SERVER_PASSWORD, when the server has one. */
  password?: string;
  /** Where the box's model calls are counted as they are made (a GET answering a Usage, the match's total so far). With
   *  it, a turn's usage is what that count grew by. Without it, or when it does not answer, the usage is what OpenCode
   *  recorded, which leaves out a call that was stopped half way (as when the game ends the turn during a tool). */
  meter?: string;
  /** How often the meter is read while a turn with a token limit runs, default 2 s. For tests. A turn with a token
   *  limit also POSTs `{ cap }` to the meter first: the count at which the Worker refuses the box's model calls. */
  pollMs?: number;
  /** How often the session is read while a turn runs, for those watching (`live`), default LIVE.pollMs. For tests. */
  livePollMs?: number;
  /** Where to POST to restart the box (the hosted app's RESTART_PATH). With it, the box's OpenCode is health-checked
   *  while a turn runs, and the box restarted when it stops answering (see HEALTH). */
  restart?: string;
  /** Told why, each time the box is restarted. */
  onRestart?: (why: string) => void;
  /** HEALTH, for tests. */
  health?: Partial<typeof HEALTH>;
  /** REJOIN, for tests. */
  rejoin?: Partial<typeof REJOIN>;
  /** For tests. */
  fetch?: typeof fetch;
}

/**
 * While a turn runs, the box's OpenCode is asked for its health (GET /global/health) every `everyMs`. After `fails`
 * checks in a row that go unanswered within `timeoutMs` or answer anything but healthy, the box is restarted (its
 * disk saved and put back), and the turn carries on in the same conversation with RESTARTED. At most `restarts` times
 * a turn. Nick, 2026-12-15, after DeepSeek's turn sat silent for an hour in match 8wc4qfh0d0xwt6iv.
 */
export const HEALTH = { everyMs: 30_000, timeoutMs: 10_000, fails: 3, restarts: 2, abortMs: 30_000 };
/** How long a restart may take: stopping the box (up to 2 min to save its disk) and starting it again. */
const RESTART_WAIT_MS = 6 * 60_000;

/**
 * When the turn's request to the box drops before OpenCode answers it ("fetch failed": a deploy of the hosted app cuts
 * every open connection), the agent is usually still at work in the box. Rather than fail the wake-up, the turn asks
 * the box every `pollMs` whether the session is still busy, and waits for it to finish, as if the request had stayed
 * open. If the prompt never reached the box, it is sent again, `resends` times at most. Gives up when the box has not
 * answered for `giveUpMs` (health checks, when on, restart a box long before that). Match r42o9ylvv7w5zu1b lost Grok
 * 4.7's wake-up at tick 868 this way, to deploy a32e20b.
 */
/**
 * A connection dropped on the way to the box, as Cloudflare's Containers proxy reports it: an HTTP 500 that is its own
 * words, not OpenCode's ("Error proxying request to container: Container port connection closed unexpectedly"). Match
 * ht2vzvzx1x4fuz9l (2026-12-17) lost Gemini 4 Neon's first wake-up to one while the box went on working, and was void.
 */
export const proxyDropped = (e: Error & { status?: number }): boolean => (e.status ?? 0) >= 500 && /answered \d+: Error proxying request to container/.test(e.message);

export const REJOIN = { pollMs: 2000, giveUpMs: 5 * 60_000, resends: 2 };

/** Told to the agent when its box was restarted in the middle of its turn. `lost`: its conversation did not survive. */
export function restartedText(why: string, lost: boolean): string {
  return `[Your dev box stopped answering (${why}) and was restarted. Whatever was running then was stopped, and /tmp is empty again; /work is as it was last saved, so check \`git status\`. ${lost ? 'Your conversation could not be kept: the wake-up report you were working on follows again.' : 'Your conversation is kept.'} The time the box was down is not charged to your time budget. Carry on with your turn.]`;
}

/**
 * A turn is one synchronous request that answers when the agent is done. Node's own fetch gives up on an answer that
 * has not begun within 300 s ("fetch failed"), which cut Opus 5.5's 10-minute setup turn off at 5 minutes, before it
 * had pushed its work. Here no timeout applies but our own: the turn's signal, which the game aborts when time is up.
 */
const patient = new Agent({ headersTimeout: 0, bodyTimeout: 0 });
export const patientFetch = ((input: string | URL | Request, init?: RequestInit) =>
  undiciFetch(input as Parameters<typeof undiciFetch>[0], { ...(init as Parameters<typeof undiciFetch>[1]), dispatcher: patient })) as unknown as typeof fetch;

/** The parts of OpenCode's message format this reads. */
interface Part { type: string; text?: string; callID?: string; tool?: string; state?: { status?: string; input?: unknown; output?: string; error?: string }; tokens?: { total?: number; input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } } }
/** OpenCode's errors are `{ name, data: { message, ... } }`; older shapes carry `message` or `type` directly. */
interface MessageError { name?: string; message?: string; type?: string; data?: { message?: string; statusCode?: number } }
interface Message { info: { id: string; role: string; error?: MessageError; finish?: string; summary?: boolean }; parts: Part[] }
const errorText = (e: MessageError): string => {
  const what = e.data?.message ?? e.message ?? e.type ?? e.name ?? 'error';
  return e.data?.statusCode ? `${what} (HTTP ${e.data.statusCode})` : what;
};

/** How much of one tool's output is kept for the replay. */
const KEEP = 4000;

/**
 * A reply that ran into the output limit ends OpenCode's turn at once, with nothing done (its `finish` is "length").
 * GLM 5.3 does this: it can think for 16,000 tokens and more before its first tool call, and so lost its whole setup
 * turn in match 8m851ntukbaadc0l. Such a turn is taken up again with this, at most CUT_RETRIES times.
 */
export const CUT_OFF = 'Your last reply was cut off at the output limit before you did anything. Think less: take your next step now, and keep any file you write short.';
export const CUT_RETRIES = 2;

export class OpenCodeHarness implements OutsideHarness {
  private session: string | null = null;
  private metered: Usage = noUsage();
  /** A cap is set on the meter (setCap), to be lifted before a turn with no token limit. */
  private capped = false;
  private readonly http: typeof fetch;
  constructor(private o: OpenCodeOptions) { this.http = o.fetch ?? patientFetch; }

  private async call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const url = `${this.o.url.replace(/\/$/, '')}${path}${path.includes('?') ? '&' : '?'}directory=${encodeURIComponent(this.o.directory)}`;
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.o.password) headers.authorization = `Basic ${Buffer.from(`opencode:${this.o.password}`).toString('base64')}`;
    const res = await this.http(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(signal ? { signal } : {}) });
    if (!res.ok) throw Object.assign(new Error(`OpenCode ${method} ${path.split('?')[0]} answered ${res.status}: ${(await res.text()).slice(0, 200)}`), { status: res.status });
    return (await res.json()) as T;
  }

  async turn(prompt: string, signal: AbortSignal, tokens?: number, onSpent?: (spent: number) => void, live?: (steps: LiveStep[]) => void): Promise<HarnessTurn> {
    this.session ??= (await this.call<{ id: string }>('POST', '/session', {})).id;
    const first = this.session;
    const before = new Set((await this.call<Message[]>('GET', `/session/${first}/message`)).map((m) => m.info.id));
    const [providerID, modelID] = [this.o.provider ?? 'orewar', this.o.model];
    const stop = () => { void this.call('POST', `/session/${this.session}/abort`).catch(() => undefined); };
    if (signal.aborted) return {};
    signal.addEventListener('abort', stop, { once: true });
    let failed: string | undefined, spent = false;
    await this.setCap(tokens);
    const watch = this.watchTokens(tokens, () => { spent = true; stop(); }, onSpent);
    const follow = this.follow(before, live);
    // The turn's request is let go here when the box is to be restarted (it may never answer), or a while after the
    // turn is aborted if OpenCode has not answered it by then.
    let cut = new AbortController();
    const letGo = () => setTimeout(() => cut.abort(), this.health.abortMs);
    signal.addEventListener('abort', letGo, { once: true });
    const health = this.watchHealth(() => cut.abort());
    const rejoined: { why: string; ms: number; resent: boolean }[] = [];
    try {
      for (let tries = 0, resends = 0, text = prompt, seen = before; ;) {
        let reply: Message | null = null;
        try { reply = await this.call<Message | null>('POST', `/session/${this.session}/message`, { model: { providerID, modelID }, parts: [{ type: 'text', text }] }, cut.signal); }
        catch (e) {
          if (health.down()) { /* restarted below */ }
          // OpenCode's own answer (an HTTP error) is the turn's answer; only a dropped connection is waited out.
          else if (cut.signal.aborted || signal.aborted || spent || ((e as { status?: number }).status && !proxyDropped(e as Error))) throw e;
          else {
            // The request dropped, but the box may well still be at work on it: wait for that instead (REJOIN).
            const began = Date.now();
            let back: { reply: Message | null; arrived: boolean } | null = null;
            try { back = await this.rejoin(seen, cut.signal, e as Error); }
            catch (e2) { if (!health.down()) throw e2; }
            if (back) {
              rejoined.push({ why: (e as Error).message, ms: Date.now() - began, resent: !back.arrived });
              if (!back.arrived) {
                if (resends++ >= this.rejoinOptions.resends) throw e;
                continue;
              }
              reply = back.reply;
            }
          }
        }
        const down = health.down();
        if (down) {
          cut = new AbortController();
          if (signal.aborted || spent) break;
          const r = await this.restartBox(down, health.restarts);
          if (signal.aborted || spent) break;
          text = restartedText(down, r.lost) + (r.lost ? `\n\n${prompt}` : '');
          health.resume();
          seen = await this.messageIds();
          continue;
        }
        if (signal.aborted || spent || reply?.info?.finish !== 'length' || reply.info.error || tries++ >= CUT_RETRIES) break;
        text = CUT_OFF;
        seen = await this.messageIds();
      }
    }
    catch (e) { if (!signal.aborted && !spent) failed = (e as Error).message; }
    finally { signal.removeEventListener('abort', stop); signal.removeEventListener('abort', letGo); watch(); follow(); health.stop(); }

    // After a restart that lost the conversation, the new session's messages are all this turn's.
    const fresh = (await this.call<Message[]>('GET', `/session/${this.session}/message`)).filter((m) => this.session !== first || !before.has(m.info.id));
    const recorded = noUsage();
    const transcript = fresh.flatMap((m) => forReplay(m, recorded));
    const usage = (await this.meterSince()) ?? recorded;
    // The Worker refuses a model call at the cap (setCap) before the meter's watch sees it: that too is the budget spent.
    if (tokens !== undefined && budgetTokens(usage) >= tokens) spent = true;
    if (spent) transcript.push({ role: 'system', content: [{ type: 'text', text: 'turn stopped: the token budget is spent' }] });
    const last = fresh.filter((m) => m.info.role === 'assistant').at(-1);
    const error = failed ?? (last?.info.error && !signal.aborted && !spent ? errorText(last.info.error) : undefined);
    // OpenCode compacts a long conversation into a summary (a "compaction" part, then a summary message): what the
    // reports before it showed in full may be gone, so the next report shows it again.
    const compacted = fresh.some((m) => m.info.summary === true || m.parts.some((p) => p.type === 'compaction'));
    const context = conversationSize(fresh);
    if (health.restarts.length) transcript.push(...health.restarts.map((r) => ({ role: 'system', content: [{ type: 'text', text: `dev box restarted: ${r.why} (down ${Math.round(r.ms / 1000)} s)` }] })));
    if (rejoined.length) transcript.push(...rejoined.map((r) => ({ role: 'system', content: [{ type: 'text', text: `connection to the dev box dropped (${r.why}); ${r.resent ? 'the report had not arrived, so it was sent again' : `the turn went on in the box and was waited for (${Math.round(r.ms / 1000)} s)`}` }] })));
    const downMs = health.restarts.reduce((a, r) => a + r.ms, 0);
    return { transcript, usage, ...(error ? { error } : {}), ...(compacted ? { compacted } : {}), ...(context ? { context } : {}), ...(downMs ? { downMs } : {}) };
  }

  private get health(): typeof HEALTH { return { ...HEALTH, ...this.o.health }; }
  private get rejoinOptions(): typeof REJOIN { return { ...REJOIN, ...this.o.rejoin }; }

  private async messageIds(): Promise<Set<string>> {
    return new Set((await this.call<Message[]>('GET', `/session/${this.session}/message`)).map((m) => m.info.id));
  }

  /**
   * After the turn's request dropped (`lost`), waits until the box's session is no longer busy (GET /session/status
   * lists only the busy ones), then answers its last reply. `arrived` is false when no message came in after `seen`:
   * the prompt never reached the box. Throws `lost` when the box does not answer for REJOIN.giveUpMs, and stops when
   * `cut` is aborted.
   */
  private async rejoin(seen: Set<string>, cut: AbortSignal, lost: Error): Promise<{ reply: Message | null; arrived: boolean }> {
    const o = this.rejoinOptions;
    let answered = Date.now();
    for (;;) {
      if (cut.aborted) throw lost;
      try {
        const status = await this.call<Record<string, { type?: string }>>('GET', '/session/status', undefined, AbortSignal.any([cut, AbortSignal.timeout(this.health.timeoutMs)]));
        answered = Date.now();
        if (!status?.[this.session!] || status[this.session!].type === 'idle') {
          const fresh = (await this.call<Message[]>('GET', `/session/${this.session}/message`, undefined, cut)).filter((m) => !seen.has(m.info.id));
          return { reply: fresh.filter((m) => m.info.role === 'assistant').at(-1) ?? null, arrived: fresh.length > 0 };
        }
      } catch { if (cut.aborted || Date.now() - answered >= o.giveUpMs) throw lost; }
      await new Promise((ok) => setTimeout(ok, o.pollMs));
    }
  }

  /**
   * Health checks while a turn runs (HEALTH). `down()` says why the box is taken for down once it is, and `cutOff` is
   * called then; `resume()` checks again after a restart. Nothing without `restart`, or after `restarts` restarts.
   */
  private watchHealth(cutOff: () => void): { down: () => string | null; resume: () => void; stop: () => void; restarts: { why: string; ms: number }[] } {
    const h = this.health, restarts: { why: string; ms: number }[] = [];
    let why: string | null = null, fails = 0, busy = false, done = false, last = '';
    const timer = this.o.restart ? setInterval(() => {
      if (busy || done || why) return;
      busy = true;
      void this.http(`${this.o.url.replace(/\/$/, '')}/global/health`, { signal: AbortSignal.timeout(h.timeoutMs) })
        .then(async (res) => { const b = res.ok ? await res.json().catch(() => null) as { healthy?: boolean } | null : null; if (b?.healthy !== true) throw new Error(res.ok ? 'not healthy' : `HTTP ${res.status}`); })
        .then(() => { fails = 0; }, (e) => {
          last = (e as Error)?.name === 'TimeoutError' ? `no answer within ${Math.round(h.timeoutMs / 1000)} s` : String((e as Error)?.message ?? e).slice(0, 100);
          if (++fails >= h.fails && !done && restarts.length < h.restarts) { why = `${fails} health checks failed, the last: ${last}`; cutOff(); }
        })
        .finally(() => { busy = false; });
    }, h.everyMs) : undefined;
    return { down: () => why, resume: () => { why = null; fails = 0; }, stop: () => { done = true; clearInterval(timer); }, restarts };
  }

  /**
   * Restarts the box (`why` it is taken for down) and waits for its OpenCode. The conversation is on the box's disk,
   * which the restart saves and puts back; when the session is gone after all (the box could not save it), a new one
   * is started. Records the restart in `restarts`.
   */
  private async restartBox(why: string, restarts: { why: string; ms: number }[]): Promise<{ lost: boolean }> {
    const began = Date.now();
    this.o.onRestart?.(why);
    let lost = false;
    try {
      const res = await this.http(this.o.restart!, { method: 'POST', signal: AbortSignal.timeout(RESTART_WAIT_MS) });
      if (!res.ok) throw new Error(`restart answered ${res.status}`);
      try { await this.call<Message[]>('GET', `/session/${this.session}/message?limit=1`, undefined, AbortSignal.timeout(this.health.timeoutMs)); }
      catch { lost = true; }
    } catch (e) { restarts.push({ why, ms: Date.now() - began }); throw new Error(`the dev box stopped answering (${why}) and could not be restarted: ${(e as Error).message}`); }
    if (lost) this.session = (await this.call<{ id: string }>('POST', '/session', {})).id;
    restarts.push({ why, ms: Date.now() - began });
    return { lost };
  }


  /**
   * Tells the meter the most this turn's model calls may spend (`limit`, past what it had counted when last read), so
   * the Worker refuses any call begun after that (cloud/src/devbox.ts DevBox.setCap); lifts it for a turn with none.
   * The meter's watch below stops the turn only once the call that crossed the limit is counted, and by then OpenCode
   * may have begun the next one (Gemini 4 Carbon's debrief in match onjo spent 492K of its 300K). Nothing without a
   * meter; a meter that does not take it leaves the watch alone to stop the turn.
   */
  private async setCap(limit: number | undefined): Promise<void> {
    if (!this.o.meter || (limit === undefined && !this.capped)) return;
    this.capped = limit !== undefined;
    try { await this.http(this.o.meter, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cap: limit === undefined ? null : budgetTokens(this.metered) + limit }), signal: AbortSignal.timeout(HEALTH.timeoutMs) }); }
    catch { /* the watch still stops the turn */ }
  }

  /**
   * While a turn with a token limit runs, reads the meter every pollMs and calls `over` once the turn has spent its
   * limit, counted as the match budget is (budgetTokens: uncached prompt tokens plus output), and tells `onSpent` what
   * the turn has spent at each reading. Nothing without a meter, or with neither a limit nor `onSpent`. Answers the
   * function that stops it.
   */
  private watchTokens(limit: number | undefined, over: () => void, onSpent?: (spent: number) => void): () => void {
    if (!this.o.meter || (limit === undefined && !onSpent)) return () => undefined;
    const from = budgetTokens(this.metered);
    let done = false, busy = false;
    const timer = setInterval(() => {
      if (busy || done) return;
      busy = true;
      void this.readMeter().then((now) => {
        if (done || typeof now?.input !== 'number' || typeof now.output !== 'number') return;
        const n = budgetTokens({ input: now.input, cacheRead: now.cacheRead ?? 0, output: now.output }) - from;
        onSpent?.(n);
        if (limit !== undefined && n >= limit) { done = true; over(); }
      }).finally(() => { busy = false; });
    }, this.o.pollMs ?? 2000);
    return () => { done = true; clearInterval(timer); };
  }

  /**
   * While a turn runs, reads the newest messages of the session every livePollMs and tells `live` the turn's newest
   * steps whenever they change: text and reasoning as they stream in, tools as they start and finish. Only the last
   * few messages are read (`limit`), so a long match's session costs no more to read than a short one's. Answers
   * the function that stops it. Nothing without `live`.
   */
  private follow(before: Set<string>, live?: (steps: LiveStep[]) => void): () => void {
    if (!live) return () => undefined;
    let done = false, busy = false, said = '';
    const timer = setInterval(() => {
      if (busy || done) return;
      busy = true;
      void this.call<Message[]>('GET', `/session/${this.session}/message?limit=${LIVE.steps}`, undefined, AbortSignal.timeout(HEALTH.timeoutMs)).then((list) => {
        if (done || !Array.isArray(list)) return;
        const steps = liveSteps(list.filter((m) => !before.has(m.info?.id) && m.info?.role === 'assistant'));
        const key = JSON.stringify(steps);
        if (key === said) return;
        said = key;
        live(steps);
      }).catch(() => undefined).finally(() => { busy = false; });
    }, this.o.livePollMs ?? LIVE.pollMs);
    return () => { done = true; clearInterval(timer); };
  }

  private async readMeter(): Promise<Partial<Usage> | null> {
    try {
      const res = await this.http(this.o.meter!);
      return res.ok ? ((await res.json()) as Partial<Usage>) : null;
    } catch { return null; }
  }

  /** What the meter grew by since it was last read; null without a meter, or when it does not answer sensibly. */
  private async meterSince(): Promise<Usage | null> {
    if (!this.o.meter) return null;
    const now = await this.readMeter();
    if (!now) return null;
    const keys = ['calls', 'input', 'cacheRead', 'cacheWrite', 'output'] as const;
    if (!keys.every((k) => typeof now[k] === 'number' && now[k]! >= this.metered[k])) return null;
    const grew = noUsage();
    for (const k of keys) grew[k] = now[k]! - this.metered[k];
    this.metered = now as Usage;
    return grew;
  }
}

/**
 * How long the conversation is now, in tokens: what the turn's last model call read and wrote, as OpenCode counts it
 * when it decides to compact (its total, else the sum). Its compaction call reads about this much. 0 when no call of
 * the turn finished, or when its last was a compaction's, which read the conversation as it was before.
 */
export function conversationSize(messages: Message[]): number {
  const last = messages.filter((m) => m.info.role === 'assistant' && m.parts.some((p) => p.type === 'step-finish' && p.tokens)).at(-1);
  if (!last || last.info.summary) return 0;
  const t = last.parts.filter((p) => p.type === 'step-finish' && p.tokens).at(-1)!.tokens!;
  return t.total || (t.input ?? 0) + (t.output ?? 0) + (t.cache?.read ?? 0) + (t.cache?.write ?? 0);
}

/** The newest steps of a turn's assistant messages, oldest first, for those watching it live. */
export function liveSteps(messages: Message[]): LiveStep[] {
  const steps: LiveStep[] = [];
  for (const m of messages) for (const p of m.parts ?? []) {
    if (p.type === 'text' && p.text) steps.push({ kind: 'say', text: tail(p.text, LIVE.text) });
    else if (p.type === 'reasoning' && p.text) steps.push({ kind: 'think', text: tail(p.text, LIVE.text) });
    else if (p.type === 'tool') {
      const status = p.state?.status, out = p.state?.output ?? p.state?.error;
      steps.push({ kind: 'tool', tool: p.tool ?? 'tool', text: callText(p.tool ?? '', p.state?.input),
        state: status === 'completed' ? 'done' : status === 'error' ? 'error' : 'running', ...(out ? { out: tail(String(out), LIVE.out) } : {}) });
    }
  }
  return newest(steps);
}

/** One OpenCode message in the replay's transcript shape (as the built-in loop writes it), counting its tokens. */
function forReplay(m: Message, usage: Usage): { role: string; content: unknown[] }[] {
  // The prompts are the wake-up reports, which the replay keeps already.
  if (m.info.role === 'user') return [];
  const said: unknown[] = [], results: unknown[] = [];
  for (const p of m.parts) {
    if (p.type === 'text' && p.text) said.push({ type: 'text', text: p.text });
    else if (p.type === 'reasoning' && p.text) said.push({ type: 'reasoning', text: p.text });
    else if (p.type === 'tool') {
      said.push({ type: 'tool_use', id: p.callID, name: p.tool, input: p.state?.input ?? {} });
      const text = String(p.state?.output ?? p.state?.error ?? `(${p.state?.status ?? 'no result'})`);
      results.push({ type: 'tool_result', id: p.callID, text: text.length > KEEP ? text.slice(0, KEEP) + '\n… (cut off)' : text, ...(p.state?.status === 'error' ? { isError: true } : {}) });
    } else if (p.type === 'step-finish' && p.tokens) {
      const t = p.tokens;
      usage.calls++;
      // OpenCode counts cached tokens apart from `input`; our Usage counts every prompt token in `input`.
      usage.input += (t.input ?? 0) + (t.cache?.read ?? 0) + (t.cache?.write ?? 0); usage.output += (t.output ?? 0) + (t.reasoning ?? 0);
      usage.cacheRead += t.cache?.read ?? 0; usage.cacheWrite += t.cache?.write ?? 0;
    }
  }
  // A turn the game ended is stopped on purpose: that is not an error worth showing.
  if (m.info.error && m.info.error.name !== 'MessageAbortedError') said.push({ type: 'text', text: `[error: ${errorText(m.info.error).slice(0, 300)}]` });
  return [{ role: 'assistant', content: said }, ...(results.length ? [{ role: 'user', content: results }] : [])];
}
