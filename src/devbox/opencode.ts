// OpenCode (https://opencode.ai), the standard harness agents run in their dev boxes, driven through its HTTP server
// (`opencode serve`). One OpenCode session lasts the whole match: each wake-up is one message in it, so the harness
// keeps its own context and compacts it as it sees fit. Model calls go wherever OpenCode's provider sends them; in a
// dev box that is our AI Gateway, through the box's outbound handler.
import { Agent, fetch as undiciFetch } from 'undici';
import type { HarnessTurn, OutsideHarness, TurnKind } from '../harness/outside';
import { noUsage, type Usage } from '../harness/spend';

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
  /**
   * Model calls one turn may make (HARNESS.devbox.steps). OpenCode's own cap (its agents' `steps`) only tells the model
   * to stop and answer; a model that calls tools all the same goes on. So with a meter the turn is also watched, and
   * stopped once it has made STEP_GRACE calls more than its cap.
   */
  steps?: Record<TurnKind, number>;
  /** How often the meter is read during a turn, default 2 s. For tests. */
  pollMs?: number;
  /** For tests. */
  fetch?: typeof fetch;
}

/** Model calls a turn may make past its cap (its answer, and a call or two already under way) before it is stopped. */
export const STEP_GRACE = 3;

/**
 * A turn is one synchronous request that answers when the agent is done. Node's own fetch gives up on an answer that
 * has not begun within 300 s ("fetch failed"), which cut Opus 5.5's 10-minute setup turn off at 5 minutes, before it
 * had pushed its work. Here no timeout applies but our own: the turn's signal, which the game aborts when time is up.
 */
const patient = new Agent({ headersTimeout: 0, bodyTimeout: 0 });
export const patientFetch = ((input: string | URL | Request, init?: RequestInit) =>
  undiciFetch(input as Parameters<typeof undiciFetch>[0], { ...(init as Parameters<typeof undiciFetch>[1]), dispatcher: patient })) as unknown as typeof fetch;

/** The parts of OpenCode's message format this reads. */
interface Part { type: string; text?: string; callID?: string; tool?: string; state?: { status?: string; input?: unknown; output?: string; error?: string }; tokens?: { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } } }
/** OpenCode's errors are `{ name, data: { message, ... } }`; older shapes carry `message` or `type` directly. */
interface MessageError { name?: string; message?: string; type?: string; data?: { message?: string; statusCode?: number } }
interface Message { info: { id: string; role: string; error?: MessageError }; parts: Part[] }
const errorText = (e: MessageError): string => {
  const what = e.data?.message ?? e.message ?? e.type ?? e.name ?? 'error';
  return e.data?.statusCode ? `${what} (HTTP ${e.data.statusCode})` : what;
};

/**
 * The box's OpenCode agents (written by cloud/devbox/start.sh): the same as its usual one, with a cap on model steps,
 * HARNESS.devbox.steps, one for wake-ups and a larger one for setup and debrief turns.
 */
export const AGENTS: Record<TurnKind, string> = { wake: 'orewar-wake', extra: 'orewar-extra' };

/** How much of one tool's output is kept for the replay. */
const KEEP = 4000;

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

  async turn(prompt: string, signal: AbortSignal, kind: TurnKind = 'wake'): Promise<HarnessTurn> {
    this.session ??= (await this.call<{ id: string }>('POST', '/session', {})).id;
    const id = this.session;
    const before = new Set((await this.call<Message[]>('GET', `/session/${id}/message`)).map((m) => m.info.id));
    const [providerID, modelID] = [this.o.provider ?? 'orewar', this.o.model];
    const stop = () => { void this.call('POST', `/session/${id}/abort`).catch(() => undefined); };
    if (signal.aborted) return {};
    signal.addEventListener('abort', stop, { once: true });
    let failed: string | undefined, capped = false;
    const watch = this.watchSteps(kind, () => { capped = true; stop(); });
    try { await this.call('POST', `/session/${id}/message`, { model: { providerID, modelID }, agent: AGENTS[kind], parts: [{ type: 'text', text: prompt }] }); }
    catch (e) { if (!signal.aborted && !capped) failed = (e as Error).message; }
    finally { signal.removeEventListener('abort', stop); watch(); }

    const fresh = (await this.call<Message[]>('GET', `/session/${id}/message`)).filter((m) => !before.has(m.info.id));
    const recorded = noUsage();
    const transcript = fresh.flatMap((m) => forReplay(m, recorded));
    if (capped) transcript.push({ role: 'system', content: [{ type: 'text', text: `turn stopped: its ${this.o.steps![kind]} model steps are used` }] });
    const usage = (await this.meterSince()) ?? recorded;
    const last = fresh.filter((m) => m.info.role === 'assistant').at(-1);
    const error = failed ?? (last?.info.error && !signal.aborted && !capped ? errorText(last.info.error) : undefined);
    return { transcript, usage, ...(error ? { error } : {}) };
  }

  /**
   * Reads the meter every pollMs while a turn runs, and calls `over` once the turn has made its cap of model calls and
   * STEP_GRACE more. Nothing without a meter or a cap. Answers the function that stops watching.
   */
  private watchSteps(kind: TurnKind, over: () => void): () => void {
    const cap = this.o.steps?.[kind];
    if (!this.o.meter || !cap) return () => undefined;
    const from = this.metered.calls;
    let done = false, busy = false;
    const timer = setInterval(() => {
      if (busy || done) return;
      busy = true;
      void this.readMeter().then((now) => {
        if (!done && typeof now?.calls === 'number' && now.calls - from >= cap + STEP_GRACE) { done = true; over(); }
      }).finally(() => { busy = false; });
    }, this.o.pollMs ?? 2000);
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
