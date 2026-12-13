import { HARNESS } from '../../config';
import type { Block, CompleteRequest, Completion, ModelAdapter, Msg, Stop } from './types';

export interface OpenAiOptions { baseUrl: string; model: string; apiKey: string; maxTokensParam?: string; timeoutMs?: number; retryDelayMs?: number;
  /** In place of the global fetch: a server uses one that refuses private addresses. */
  fetch?: typeof fetch }

/** Any server that speaks the OpenAI chat-completions protocol. */
export class OpenAiAdapter implements ModelAdapter {
  constructor(private o: OpenAiOptions) {}

  async complete(req: CompleteRequest): Promise<Completion> {
    const body = {
      model: this.o.model,
      [this.o.maxTokensParam ?? 'max_tokens']: req.maxTokens,
      messages: [{ role: 'system', content: req.system }, ...req.messages.flatMap(toWire)],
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
    return { content, stop, usage: { input: json.usage?.prompt_tokens ?? 0, output: json.usage?.completion_tokens ?? 0, cacheRead: json.usage?.prompt_tokens_details?.cached_tokens ?? 0, cacheWrite: 0 } };
  }

  private async post(body: unknown): Promise<any> {
    const url = this.o.baseUrl.replace(/\/+$/, '') + '/chat/completions';
    let last = new Error('no attempt made');
    for (let attempt = 0; attempt < HARNESS.attempts; attempt++) {
      if (attempt) await new Promise((ok) => setTimeout(ok, (this.o.retryDelayMs ?? HARNESS.retryDelayMs) * 2 ** (attempt - 1)));
      let res: Response;
      try {
        res = await (this.o.fetch ?? fetch)(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${this.o.apiKey}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.o.timeoutMs ?? HARNESS.timeoutMs),
        });
      } catch (e) { last = new Error(`request failed: ${this.clean((e as Error).message)}`); continue; }
      if (res.ok) return res.json();
      const text = this.clean((await res.text().catch(() => '')).slice(0, 400));
      last = new Error(`endpoint answered ${res.status}: ${text}`);
      if (res.status !== 429 && res.status < 500) break;
    }
    throw last;
  }

  /** Some servers echo the key back in their error text. It must not travel any further. */
  private clean(s: string): string { return this.o.apiKey ? s.split(this.o.apiKey).join('[key]') : s; }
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
