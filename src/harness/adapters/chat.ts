import { HARNESS } from '../../config';
import type { Block, CompleteRequest, Completion, ModelAdapter, Msg, Stop } from './types';

export interface ChatOptions {
  /** The endpoint, as far as the path before /chat/completions. */
  url: string; model: string;
  /** Sent with every request: whatever credentials the endpoint wants. */
  headers?: Record<string, string>;
  /** Text that must never appear in an error message: the credentials in `headers`. */
  secrets?: string[];
  /** Name of the output-limit field. Default max_tokens. */
  maxTokensParam?: string;
  /** Sent as reasoning_effort when set. Left out by default: some models refuse it together with tools. */
  effort?: string;
  /** Mark the conversation for the provider's prompt cache (Anthropic's cache_control, which the gateway passes on
   *  and other providers ignore). The conversation only ever grows, so each call reads the one before it from cache. */
  cache?: boolean;
  timeoutMs?: number; retryDelayMs?: number;
  /** In place of the global fetch. */
  fetch?: typeof fetch;
}

/** The one model adapter: the chat-completions protocol, which the AI Gateway speaks for every model. */
export class ChatAdapter implements ModelAdapter {
  constructor(private o: ChatOptions) {}

  async complete(req: CompleteRequest): Promise<Completion> {
    const body = {
      model: this.o.model,
      [this.o.maxTokensParam ?? 'max_tokens']: req.maxTokens,
      messages: this.o.cache ? cached(req) : [{ role: 'system', content: req.system }, ...req.messages.flatMap(toWire)],
      ...(this.o.effort && this.o.effort !== 'none' ? { reasoning_effort: this.o.effort } : {}),
      tools: req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } })),
    };
    const json = await this.post(body);
    const choice = json?.choices?.[0];
    if (!choice?.message) throw new Error('endpoint returned no choices');
    const content: Block[] = [];
    if (typeof choice.message.content === 'string' && choice.message.content) content.push({ type: 'text', text: choice.message.content });
    for (const c of choice.message.tool_calls ?? []) {
      const raw = String(c.function?.arguments ?? '');
      let input: unknown = null, badJson: string | undefined;
      try { input = raw.trim() ? JSON.parse(raw) : {}; } catch { badJson = raw; }
      content.push({ type: 'tool_use', id: String(c.id), name: String(c.function?.name ?? ''), input, ...(badJson !== undefined ? { badJson } : {}) });
    }
    const stop: Stop = content.some((b) => b.type === 'tool_use') ? 'tool_use'
      : choice.finish_reason === 'length' ? 'max_tokens'
      : choice.finish_reason === 'content_filter' ? 'refusal' : 'end';
    return { content, stop, usage: { input: json.usage?.prompt_tokens ?? 0, output: json.usage?.completion_tokens ?? 0, cacheRead: json.usage?.prompt_tokens_details?.cached_tokens ?? 0, cacheWrite: json.usage?.prompt_tokens_details?.cache_write_tokens ?? 0 } };
  }

  private async post(body: unknown): Promise<any> {
    const url = this.o.url.replace(/\/+$/, '') + '/chat/completions';
    let last = new Error('no attempt made');
    for (let attempt = 0; attempt < HARNESS.attempts; attempt++) {
      if (attempt) await new Promise((ok) => setTimeout(ok, (this.o.retryDelayMs ?? HARNESS.retryDelayMs) * 2 ** (attempt - 1)));
      let res: Response;
      try {
        res = await (this.o.fetch ?? fetch)(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...this.o.headers },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.o.timeoutMs ?? HARNESS.timeoutMs),
        });
      } catch (e) { last = new Error(`request failed: ${this.clean((e as Error).message)}`); continue; }
      if (res.ok) return res.json();
      const text = this.clean((await res.text().catch(() => ''))).slice(0, 400);
      last = new Error(`endpoint answered ${res.status}: ${text}`);
      if (res.status !== 429 && res.status < 500) break;
    }
    throw last;
  }

  /** Some servers echo a key back in their error text. It must not travel any further. */
  private clean(s: string): string {
    for (const secret of this.o.secrets ?? []) if (secret) s = s.split(secret).join('[key]');
    return s;
  }
}

const CACHE = { cache_control: { type: 'ephemeral' } };
/** The messages with two cache marks: after the system prompt, and after the newest thing said. */
function cached(req: CompleteRequest): unknown[] {
  const out: any[] = [{ role: 'system', content: [{ type: 'text', text: req.system, ...CACHE }] }, ...req.messages.flatMap(toWire)];
  const last = out[out.length - 1];
  if (out.length > 1 && typeof last.content === 'string' && last.content) last.content = [{ type: 'text', text: last.content, ...CACHE }];
  else if (out.length > 1 && Array.isArray(last.content) && last.content.length) last.content[last.content.length - 1] = { ...last.content[last.content.length - 1], ...CACHE };
  return out;
}

function toWire(m: Msg): unknown[] {
  if (m.role === 'assistant') {
    const text = m.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n');
    const calls = m.content.flatMap((b) => b.type === 'tool_use'
      ? [{ id: b.id, type: 'function', function: { name: b.name, arguments: b.badJson ?? JSON.stringify(b.input ?? {}) } }] : []);
    return [{ role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls } : {}) }];
  }
  const out: unknown[] = [];
  const parts: unknown[] = [];
  for (const b of m.content) {
    if (b.type === 'tool_result') {
      out.push({ role: 'tool', tool_call_id: b.id, content: (b.isError ? 'ERROR: ' : '') + b.text });
      // A tool message carries text only here, so the picture follows in the user message after the results.
      if (b.pngBase64) parts.push({ type: 'text', text: `Picture returned by tool call ${b.id}:` }, { type: 'image_url', image_url: { url: `data:image/png;base64,${b.pngBase64}` } });
    }
    else if (b.type === 'text') parts.push({ type: 'text', text: b.text });
    else if (b.type === 'image') parts.push({ type: 'image_url', image_url: { url: `data:image/png;base64,${b.pngBase64}` } });
  }
  if (parts.length) out.push({ role: 'user', content: parts });
  return out;
}
