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
  /** How often the meter is read while a turn with a token limit runs, default 2 s. For tests. */
  pollMs?: number;
  /** How often the session is read while a turn runs, for those watching (`live`), default LIVE.pollMs. For tests. */
  livePollMs?: number;
  /** For tests. */
  fetch?: typeof fetch;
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
  private readonly http: typeof fetch;
  constructor(private o: OpenCodeOptions) { this.http = o.fetch ?? patientFetch; }

  private async call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const url = `${this.o.url.replace(/\/$/, '')}${path}${path.includes('?') ? '&' : '?'}directory=${encodeURIComponent(this.o.directory)}`;
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.o.password) headers.authorization = `Basic ${Buffer.from(`opencode:${this.o.password}`).toString('base64')}`;
    const res = await this.http(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(signal ? { signal } : {}) });
    if (!res.ok) throw new Error(`OpenCode ${method} ${path.split('?')[0]} answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return (await res.json()) as T;
  }

  async turn(prompt: string, signal: AbortSignal, tokens?: number, onSpent?: (spent: number) => void, live?: (steps: LiveStep[]) => void): Promise<HarnessTurn> {
    this.session ??= (await this.call<{ id: string }>('POST', '/session', {})).id;
    const id = this.session;
    const before = new Set((await this.call<Message[]>('GET', `/session/${id}/message`)).map((m) => m.info.id));
    const [providerID, modelID] = [this.o.provider ?? 'orewar', this.o.model];
    const stop = () => { void this.call('POST', `/session/${id}/abort`).catch(() => undefined); };
    if (signal.aborted) return {};
    signal.addEventListener('abort', stop, { once: true });
    let failed: string | undefined, spent = false;
    const watch = this.watchTokens(tokens, () => { spent = true; stop(); }, onSpent);
    const follow = this.follow(id, before, live);
    try {
      for (let tries = 0, text = prompt; ; text = CUT_OFF) {
        const reply = await this.call<Message | null>('POST', `/session/${id}/message`, { model: { providerID, modelID }, parts: [{ type: 'text', text }] });
        if (signal.aborted || spent || reply?.info?.finish !== 'length' || reply.info.error || tries++ >= CUT_RETRIES) break;
      }
    }
    catch (e) { if (!signal.aborted && !spent) failed = (e as Error).message; }
    finally { signal.removeEventListener('abort', stop); watch(); follow(); }

    const fresh = (await this.call<Message[]>('GET', `/session/${id}/message`)).filter((m) => !before.has(m.info.id));
    const recorded = noUsage();
    const transcript = fresh.flatMap((m) => forReplay(m, recorded));
    if (spent) transcript.push({ role: 'system', content: [{ type: 'text', text: 'turn stopped: the token budget is spent' }] });
    const usage = (await this.meterSince()) ?? recorded;
    const last = fresh.filter((m) => m.info.role === 'assistant').at(-1);
    const error = failed ?? (last?.info.error && !signal.aborted && !spent ? errorText(last.info.error) : undefined);
    // OpenCode compacts a long conversation into a summary (a "compaction" part, then a summary message): what the
    // reports before it showed in full may be gone, so the next report shows it again.
    const compacted = fresh.some((m) => m.info.summary === true || m.parts.some((p) => p.type === 'compaction'));
    const context = conversationSize(fresh);
    return { transcript, usage, ...(error ? { error } : {}), ...(compacted ? { compacted } : {}), ...(context ? { context } : {}) };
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
  private follow(id: string, before: Set<string>, live?: (steps: LiveStep[]) => void): () => void {
    if (!live) return () => undefined;
    let done = false, busy = false, said = '';
    const timer = setInterval(() => {
      if (busy || done) return;
      busy = true;
      void this.call<Message[]>('GET', `/session/${id}/message?limit=${LIVE.steps}`).then((list) => {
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
