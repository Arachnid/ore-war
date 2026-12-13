import Anthropic from '@anthropic-ai/sdk';
import { HARNESS } from '../../config';
import type { Block, CompleteRequest, Completion, ModelAdapter, Msg, Stop } from './types';

export interface AnthropicOptions {
  model: string; apiKey: string; baseUrl?: string; effort?: string; thinking?: boolean; refusalFallback?: boolean; timeoutMs?: number;
  /** In place of the global fetch: a server uses one that refuses private addresses. */
  fetch?: typeof fetch;
}
type Effort = NonNullable<Anthropic.OutputConfig['effort']>;
const PROVIDER = 'anthropic';
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/** The Anthropic Messages API, through the official SDK (which does the retrying). */
export class AnthropicAdapter implements ModelAdapter {
  private client: Anthropic;
  constructor(private o: AnthropicOptions) {
    this.client = new Anthropic({
      apiKey: o.apiKey, ...(o.baseUrl ? { baseURL: o.baseUrl } : {}), ...(o.fetch ? { fetch: o.fetch } : {}),
      maxRetries: HARNESS.attempts - 1, timeout: o.timeoutMs ?? HARNESS.timeoutMs,
    });
  }

  async complete(req: CompleteRequest): Promise<Completion> {
    const effort = this.o.effort ?? 'high';
    const params: Anthropic.MessageCreateParamsNonStreaming = {
      model: this.o.model,
      max_tokens: req.maxTokens,
      system: req.system,
      tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema as Anthropic.Tool.InputSchema })),
      messages: req.messages.map(toWire),
      // The conversation only ever grows, so everything before the newest turn is read from cache.
      cache_control: { type: 'ephemeral' },
      ...(this.o.thinking === false ? {} : { thinking: { type: 'adaptive' as const, display: 'summarized' as const } }),
      ...(effort === 'none' ? {} : { output_config: { effort: effort as Effort } }),
    };
    let msg;
    try {
      msg = this.o.refusalFallback
        ? await this.client.beta.messages.create({ ...(params as object), betas: [FALLBACK_BETA], fallbacks: 'default' } as Anthropic.Beta.MessageCreateParamsNonStreaming)
        : await this.client.messages.create(params);
    } catch (e) {
      // An endpoint may echo the key back in its error. It must not travel on in the message.
      const text = String((e as Error)?.message ?? e);
      throw new Error(this.o.apiKey ? text.split(this.o.apiKey).join('[key]') : text);
    }

    const content: Block[] = (msg.content as { type: string }[]).map((b): Block => {
      if (b.type === 'text') return { type: 'text', text: (b as Anthropic.TextBlock).text };
      if (b.type === 'tool_use') { const t = b as Anthropic.ToolUseBlock; return { type: 'tool_use', id: t.id, name: t.name, input: t.input }; }
      return { type: 'opaque', provider: PROVIDER, data: b }; // thinking and anything else goes back as it came
    });
    const stop: Stop = msg.stop_reason === 'tool_use' ? 'tool_use'
      : msg.stop_reason === 'refusal' ? 'refusal'
      : msg.stop_reason === 'max_tokens' || msg.stop_reason === 'model_context_window_exceeded' ? 'max_tokens' : 'end';
    const u = msg.usage;
    return {
      content, stop,
      usage: { input: u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), output: u.output_tokens, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 },
    };
  }
}

function toWire(m: Msg): Anthropic.MessageParam {
  const content: Anthropic.ContentBlockParam[] = [];
  for (const b of m.content) {
    if (b.type === 'text') content.push({ type: 'text', text: b.text });
    else if (b.type === 'image') content.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: b.pngBase64 } });
    else if (b.type === 'tool_use') content.push({ type: 'tool_use', id: b.id, name: b.name, input: b.input ?? {} });
    else if (b.type === 'tool_result') content.push({
      type: 'tool_result', tool_use_id: b.id, ...(b.isError ? { is_error: true } : {}),
      content: b.pngBase64 ? [{ type: 'text', text: b.text }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: b.pngBase64 } }] : b.text,
    });
    else if (b.provider === PROVIDER) content.push(b.data as Anthropic.ContentBlockParam);
  }
  return { role: m.role, content };
}
