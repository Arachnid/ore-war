// The room's view of the runner: a handful of calls and a shutdown. The real client speaks the runner's HTTP API to
// the Container's Durable Object; tests bind a fake runner in its place (or hand the room another RunnerClient).
import type { CommentaryRequest, HealthReply, MatchRequest, RunnerEvent } from '../../src/server/protocol';

export interface RunnerClient {
  /** Boots the runner if needed and starts the match. The request carries the API keys; it is not kept. */
  start(request: MatchRequest): Promise<{ id: string }>;
  /** The event stream from sequence number `from`. Ends when the runner closes it; throws if it cannot connect. */
  events(from: number, signal?: AbortSignal): AsyncIterable<RunnerEvent>;
  /** The gzip replay so far (complete once the match is done). */
  replay(): Promise<Response>;
  /** The commentary's notes file, or its shots file, as JSON: there once the runner's last status says so; 404 otherwise. */
  file(what: 'notes' | 'shots'): Promise<Response>;
  /** Asks the match to end at the next wake-up (or its commentary, after the model call in hand). */
  stop(): Promise<void>;
  /** Shuts the runner down for good. */
  shutdown(): Promise<void>;
}

/** The runner answered a call with an error status. 4xx on start means the request was refused, not that the runner is broken. */
export class RunnerError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
/** The runner is no longer there (its Container exited or was evicted): the match cannot continue. */
export class RunnerGone extends Error {}

/** What the Container's Durable Object offers: HTTP to the runner inside, and three calls over RPC. */
export interface RunnerTarget {
  fetch(request: Request): Promise<Response>;
  boot(): Promise<void>;
  alive(): Promise<boolean>;
  halt(): Promise<void>;
}

const BASE = 'http://runner';

async function errorText(response: Response): Promise<string> {
  const body = (await response.text()).slice(0, 500);
  try {
    const parsed = JSON.parse(body) as { error?: unknown; message?: unknown };
    const message = parsed.error ?? parsed.message;
    if (typeof message === 'string') return message;
  } catch { /* not JSON: the text is the message */ }
  return body || `status ${response.status}`;
}

/** Parses a Server-Sent Events body into runner events. The sequence number is the `id:` field (or `seq` in the
 *  data), the type is the `event:` field (or `type` in the data), the rest is the JSON data. */
export async function* parseSse(body: ReadableStream<Uint8Array>): AsyncGenerator<RunnerEvent> {
  const reader = body.getReader(), decoder = new TextDecoder();
  let buffer = '';
  let id: string | undefined, event: string | undefined, data: string[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).replace(/\r$/, '');
        buffer = buffer.slice(nl + 1);
        if (line === '') {
          if (data.length > 0) {
            const parsed = toEvent(id, event, data.join('\n'));
            if (parsed) yield parsed;
          }
          id = event = undefined; data = [];
          continue;
        }
        if (line.startsWith(':')) continue; // a comment, used as a keep-alive
        const colon = line.indexOf(':');
        const field = colon < 0 ? line : line.slice(0, colon);
        const rest = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
        if (field === 'id') id = rest;
        else if (field === 'event') event = rest;
        else if (field === 'data') data.push(rest);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function toEvent(id: string | undefined, event: string | undefined, data: string): RunnerEvent | null {
  let parsed: unknown;
  try { parsed = JSON.parse(data); } catch { return null; }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const fields = parsed as Record<string, unknown>;
  const seq = id !== undefined && id !== '' ? Number(id) : Number(fields.seq);
  const type = event ?? fields.type;
  if (!Number.isInteger(seq) || seq < 0) return null;
  if (type !== 'status' && type !== 'lines' && type !== 'error' && type !== 'activity') return null;
  if (type === 'activity' && !Number.isInteger(fields.faction)) return null;
  if (type === 'lines' && !Array.isArray(fields.lines)) return null;
  return { ...fields, seq, type } as RunnerEvent;
}

/** JSON with everything past ASCII escaped, for a header (which carries bytes, not text); JSON.parse reads it back. */
export const asciiJson = (v: unknown): string => JSON.stringify(v).replace(/[\u007f-\uffff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);

export class HttpRunnerClient implements RunnerClient {
  private booted = false;
  constructor(private readonly target: RunnerTarget) {}

  async start(request: MatchRequest): Promise<{ id: string }> {
    await this.target.boot();
    this.booted = true;
    const response = await this.target.fetch(new Request(`${BASE}/match`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request),
    }));
    if (!response.ok) throw new RunnerError(response.status, await errorText(response));
    return (await response.json()) as { id: string };
  }

  /** Boots the runner and starts a commentary on a finished match, whose replay (gzip) is sent to it. The commentary
   *  asked for goes first in the body, its length in `x-commentary-bytes`: with the arena context it is too big for a
   *  header. */
  async commentary(replay: ArrayBuffer, c: CommentaryRequest): Promise<{ id: string }> {
    await this.target.boot();
    this.booted = true;
    const asked = new TextEncoder().encode(JSON.stringify(c));
    const body = new Uint8Array(asked.length + replay.byteLength);
    body.set(asked); body.set(new Uint8Array(replay), asked.length);
    const response = await this.target.fetch(new Request(`${BASE}/commentary`, {
      method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-commentary-bytes': String(asked.length) }, body,
    }));
    if (!response.ok) throw new RunnerError(response.status, await errorText(response));
    return (await response.json()) as { id: string };
  }

  /** How the runner stands: its phase, and its commentary's status once there is one. */
  async health(): Promise<HealthReply> {
    if (!(await this.target.alive())) throw new RunnerGone('the runner is not running');
    const response = await this.target.fetch(new Request(`${BASE}/health`));
    if (!response.ok) throw new RunnerError(response.status, await errorText(response));
    return (await response.json()) as HealthReply;
  }

  async *events(from: number, signal?: AbortSignal): AsyncGenerator<RunnerEvent> {
    // A Container that has exited would be started afresh by a request, with no match in it. Ask first.
    if (!(await this.target.alive())) throw new RunnerGone('the runner is not running');
    const response = await this.target.fetch(new Request(`${BASE}/events?from=${from}`, { headers: { accept: 'text/event-stream' }, signal }));
    if (!response.ok || !response.body) throw new RunnerError(response.status, await errorText(response));
    yield* parseSse(response.body);
  }

  async replay(): Promise<Response> {
    if (!(await this.target.alive())) throw new RunnerGone('the runner is not running');
    return this.target.fetch(new Request(`${BASE}/replay`));
  }

  async file(what: 'notes' | 'shots'): Promise<Response> {
    if (!(await this.target.alive())) throw new RunnerGone('the runner is not running');
    return this.target.fetch(new Request(`${BASE}/${what}`));
  }

  async stop(): Promise<void> {
    if (!(await this.target.alive())) throw new RunnerGone('the runner is not running');
    const response = await this.target.fetch(new Request(`${BASE}/stop`, { method: 'POST' }));
    if (!response.ok) throw new RunnerError(response.status, await errorText(response));
  }

  async shutdown(): Promise<void> {
    await this.target.halt();
  }
}
