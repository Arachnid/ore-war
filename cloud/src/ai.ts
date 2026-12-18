// The model endpoint the runner's Container calls. The Container asks http://ai.internal/v1/chat/completions, as it
// would ask any chat-completions server; that request never leaves the machine: it is handed to this code, which
// makes the call with the Worker's AI binding. So the Container holds no token, and every model call goes through
// the account's AI Gateway and is paid for from its credits.
export const AI_HOST = 'ai.internal';
/** What the runner is told to use as its gateway (`AI_GATEWAY_URL`). */
export const AI_URL = `http://${AI_HOST}/v1`;

export interface AiEnv {
  /** The Workers AI binding. Declared loosely: its own types list model names, and the catalogue grows faster. */
  AI?: { run(model: string, input: Record<string, unknown>, options?: Record<string, unknown>): Promise<unknown> };
  /** The gateway the calls are logged and billed under. Left out: `default`. */
  AI_GATEWAY_ID?: string;
  /** For custom endpoints ("custom-{slug}/{model}") and Anthropic models, which the binding cannot serve: a token that may run the gateway,
   *  and the account. Without them such a model is refused. See endpoints.ts. */
  GATEWAY_ADMIN_TOKEN?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
}

/** The gateway's own chat-completions address, the one route that reaches a custom provider. */
export const compatUrl = (account: string, gateway: string): string => `https://gateway.ai.cloudflare.com/v1/${account}/${gateway}/compat/chat/completions`;

/**
 * Models called at the gateway's own chat-completions address rather than through the binding: custom endpoints,
 * which the binding cannot reach, and Anthropic's. Through the binding an Anthropic model takes no system message (any
 * request with one fails "7003: User Input Error", checked 2026-12-13) and gets no prompt cache.
 */
export const viaCompat = (model: string): boolean => model.startsWith('custom-') || model.startsWith('anthropic/');

/**
 * The most output tokens a model may be asked for, where its own ceiling is too high to be safe here. The Worker asks
 * for each answer whole (not streamed), and the provider gives up on a whole answer at about 600 s: Gemini 4 Neon thinks
 * at length and then writes tool calls of 12K to 32K tokens at 36-80 a second, so every big call of its first match
 * (dj46bmgluxaqpn6e, 2026-12-16) failed 500 after 626 s. The same call capped at 8,000 answered in 111 s. Capped at
 * 16,000 (ht2vzvzx1x4fuz9l, 2026-12-17) one call still took 617 s for 12,359 tokens (20 a second), a whisker under the
 * limit, so 8,000. A turn cut off at the cap is resumed by the harness (OpenCodeHarness).
 */
export const OUTPUT_CAPS: Readonly<Record<string, number>> = { 'google/gemini-4-neon': 8_000 };

/**
 * The only provider a model's calls may go to, where the gateway's multi-provider routing would otherwise pick among
 * several (cf-aig-allowed-providers). Gemini 4 Carbon: Vertex answered about 10% of its calls 500 ("Failed to parse
 * model output") on 16-18 Dec, and the gateway's fallback to Google AI Studio after ~2 minutes refused our thoughts
 * field, losing wake-ups in matches 4nhhhcz3oe4g9rir and y9308rm09g0e15x3. AI Studio serves it at the same price, with
 * implicit caching, tools and thought summaries (checked 2026-12-18). Nick, 2026-12-18: "force it to always use AI studio".
 */
export const PROVIDERS: Readonly<Record<string, string>> = { 'google/gemini-4-carbon': 'google-ai-studio' };

/** The request with its output ceiling held to the model's cap, if it has one (max_tokens or max_completion_tokens; set when neither is). */
export function withOutputCap(body: Record<string, unknown>): Record<string, unknown> {
  const cap = typeof body.model === 'string' ? OUTPUT_CAPS[body.model] : undefined;
  if (cap === undefined) return body;
  const out = { ...body };
  let set = false;
  for (const k of ['max_tokens', 'max_completion_tokens'] as const) {
    if (out[k] === undefined || out[k] === null) continue;
    set = true;
    if (typeof out[k] !== 'number' || (out[k] as number) > cap) out[k] = cap;
  }
  if (!set) out.max_tokens = cap;
  return out;
}

/**
 * A capped model's empty answer that used its whole output allowance, marked as cut off ("length"), which it was.
 * Gemini 4 Neon, out of room while still thinking, answers "stop" with no text and no tool calls (10 of its 121 calls in
 * gmiqzrdtvcu80xju, 2026-12-17, at 8,000 to 13,610 completion tokens): OpenCode then ends the turn with nothing done,
 * where a "length" is taken up again by the harness (CUT_OFF in src/devbox/opencode.ts).
 */
export function spentAsLength(completion: unknown, cap: number): unknown {
  if (!isObject(completion) || !Array.isArray(completion.choices) || completion.choices.length !== 1) return completion;
  const choice = completion.choices[0], used = isObject(completion.usage) ? completion.usage.completion_tokens : undefined;
  if (!isObject(choice) || choice.finish_reason !== 'stop' || typeof used !== 'number' || used < cap) return completion;
  const message = isObject(choice.message) ? thoughtsApart(choice.message) : {};
  const said = typeof message.content === 'string' ? message.content.trim() : '';
  if (said || (Array.isArray(message.tool_calls) && message.tool_calls.length)) return completion;
  return { ...completion, choices: [{ ...choice, finish_reason: 'length' }] };
}

/** The gateway reads Anthropic's cache marks on a message's content parts, not on the message (where OpenCode puts
 *  them): a marked message's last part carries its mark instead. */
export function withCacheMarksInParts(body: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(body.messages)) return body;
  const messages = body.messages.map((m) => {
    if (!isObject(m) || !('cache_control' in m)) return m;
    const { cache_control: mark, ...rest } = m;
    const content = typeof rest.content === 'string' ? [{ type: 'text', text: rest.content }] : Array.isArray(rest.content) ? [...rest.content] : null;
    if (!content?.length || !isObject(content[content.length - 1])) return rest;
    content[content.length - 1] = { ...(content[content.length - 1] as Record<string, unknown>), cache_control: mark };
    return { ...rest, content };
  });
  return { ...body, messages };
}

/** A custom endpoint's call: to the gateway's own address with the Worker's token, which the gateway takes in its own
 *  header (`authorization` would be read as the provider's key; the provider's key is stored in the gateway). */
async function customFetch(body: Record<string, unknown>, metadata: Record<string, string | number> | null, env: AiEnv, fetcher: typeof fetch): Promise<Response> {
  if (!env.GATEWAY_ADMIN_TOKEN || !env.CLOUDFLARE_ACCOUNT_ID) return answer(503, `${String(body.model).startsWith('custom-') ? 'custom endpoints' : 'Anthropic models'} are not set up on this server (they need GATEWAY_ADMIN_TOKEN)`);
  let res: Response;
  try {
    res = await fetcher(compatUrl(env.CLOUDFLARE_ACCOUNT_ID, env.AI_GATEWAY_ID || 'default'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-aig-authorization': `Bearer ${env.GATEWAY_ADMIN_TOKEN}`, ...(metadata ? { 'cf-aig-metadata': JSON.stringify(metadata) } : {}) },
      body: JSON.stringify(body),
    });
  } catch (e) {
    return answer(502, `the gateway could not be reached: ${String((e as Error)?.message ?? e).slice(0, 300)}`);
  }
  // Passed on as it came, status and all: the runner reads the gateway's errors as it would from the REST API.
  return new Response(res.body, { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/json' } });
}

const answer = (status: number, message: string): Response => Response.json({ error: { message } }, { status });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Tags for the gateway's log, as the runner sent them: up to five short values. Anything else is dropped. */
function metadataOf(header: string | null): Record<string, string | number> | null {
  if (!header) return null;
  try {
    const parsed: unknown = JSON.parse(header);
    if (!isObject(parsed)) return null;
    const out: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(parsed).slice(0, 5)) if (typeof v === 'string' || typeof v === 'number') out[k.slice(0, 60)] = typeof v === 'string' ? v.slice(0, 120) : v;
    return Object.keys(out).length ? out : null;
  } catch { return null; }
}

/**
 * A message's thinking, where the model put it at the start of its text as <think>...</think> (Gemini does, asked to
 * include its thoughts, through the gateway's chat completions; checked 2026-12-16; from Google AI Studio it is
 * <thought>...</thought>, 2026-12-18), moved to `reasoning_content`,
 * where OpenCode and every other model put it: so it is shown as thinking, and not sent back as the model's words.
 */
export function thoughtsApart(message: Record<string, unknown>): Record<string, unknown> {
  if (typeof message.content !== 'string' || message.reasoning_content) return message;
  const m = /^\s*<(think|thought)>([\s\S]*?)<\/\1>\s*/.exec(message.content);
  if (!m) return message;
  const rest = message.content.slice(m[0].length);
  return { ...message, content: rest || null, reasoning_content: m[2].trim() };
}

/**
 * A chat completion as a stream: a single chunk carrying the whole message (its text, its tool calls, the extra fields
 * a model adds) with the finish reason and the usage, then [DONE]. What a streaming client reads it as is the same
 * answer, all at once.
 */
export function asStream(completion: unknown): Response {
  const c = isObject(completion) ? completion : {};
  const choices = Array.isArray(c.choices) ? c.choices : [];
  const chunk = {
    id: c.id ?? 'completion', object: 'chat.completion.chunk', created: c.created ?? Math.floor(Date.now() / 1000), model: c.model,
    choices: choices.map((ch, i) => {
      const o = isObject(ch) ? ch : {};
      const message = isObject(o.message) ? thoughtsApart(o.message) : {};
      const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls.map((t, index) => ({ index, ...(isObject(t) ? t : {}) })) : undefined;
      return { index: o.index ?? i, delta: { ...message, role: message.role ?? 'assistant', ...(toolCalls ? { tool_calls: toolCalls } : {}) }, finish_reason: o.finish_reason ?? 'stop' };
    }),
    ...(c.usage ? { usage: c.usage } : {}),
  };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } });
}

/** The token counts of a chat completion, as this app counts them: every prompt token in `input`, cached or not. */
export interface CompletionUsage { input: number; output: number; cacheRead: number; cacheWrite: number }
export function usageOf(completion: unknown): CompletionUsage | null {
  const u = isObject(completion) && isObject(completion.usage) ? completion.usage : null;
  if (!u) return null;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  const details = isObject(u.prompt_tokens_details) ? u.prompt_tokens_details : {};
  const cacheRead = n(details.cached_tokens), cacheWrite = n(details.cache_write_tokens);
  // Some providers count only the uncached prompt tokens in prompt_tokens (Anthropic's way): a prompt smaller than
  // its own cached part says so, and the cached part is added back.
  const prompt = n(u.prompt_tokens), input = prompt < cacheRead + cacheWrite ? prompt + cacheRead + cacheWrite : prompt;
  return { input, output: n(u.completion_tokens), cacheRead, cacheWrite };
}

/**
 * How long one model call may take before it is answered 504, which OpenCode, like most clients, tries again. Neither
 * the binding nor the gateway always gives up on a provider that never answers: DeepSeek's call at 20:21Z on 15 Dec
 * hung for 17 minutes in match orp7k33riwi647ob until the match was stopped. In the gateway's log of 8,146 dev-box
 * calls (13-15 Dec), the slowest that succeeded took 625 s (MiniMax M4, MiMo, Qwen; p99 166 s), and the providers'
 * own timeouts answered 503 at 600-628 s. So nothing that would have succeeded is cut off here.
 */
export const AI_CALL_MS = 11 * 60_000;

/** `counted`, if given, hears of each answer the binding gives, with its usage: a dev box's calls are metered here,
 *  where they are made, rather than by the box's harness, which loses a call it is stopped in the middle of. */
export async function aiFetch(request: Request, env: AiEnv, fetcher: typeof fetch = fetch, counted?: (usage: CompletionUsage | null) => Promise<void>, ms = AI_CALL_MS): Promise<Response> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Response>((ok) => { timer = setTimeout(() => ok(answer(504, `the model did not answer within ${Math.round(ms / 1000)} s`)), ms); });
  try { return await Promise.race([aiCall(request, env, fetcher, counted), late]); }
  finally { clearTimeout(timer); }
}

async function aiCall(request: Request, env: AiEnv, fetcher: typeof fetch, counted?: (usage: CompletionUsage | null) => Promise<void>): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== '/v1/chat/completions') return answer(404, 'only /v1/chat/completions is served here');
  if (request.method !== 'POST') return answer(405, 'use POST');
  let body: unknown;
  try { body = await request.json(); } catch { return answer(400, 'the body must be JSON'); }
  if (!isObject(body) || typeof body.model !== 'string' || !body.model) return answer(400, 'the body must name a model');
  // A caller that asks for a stream (a dev box's OpenCode always does) gets the whole answer as one event of one.
  const { stream, stream_options: _so, ...whole } = withOutputCap(body);
  const metadata = metadataOf(request.headers.get('cf-aig-metadata'));
  if (viaCompat(body.model)) {
    // Asked for whole, like the binding, so a stream can be made of it and its usage read.
    const res = await customFetch(withCacheMarksInParts(whole), metadata, env, fetcher);
    if (!res.ok || (!stream && !counted)) return res;
    let completion: unknown;
    try { completion = await res.json(); } catch { return answer(502, 'the gateway did not answer JSON'); }
    if (counted) await counted(usageOf(completion));
    return stream ? asStream(completion) : Response.json(completion);
  }
  if (!env.AI) return answer(503, 'this Worker has no AI binding');
  const { model, ...input } = whole;
  try {
    const only = PROVIDERS[model as string];
    let out = await env.AI.run(model as string, input, { gateway: { id: env.AI_GATEWAY_ID || 'default', ...(metadata ? { metadata } : {}) }, ...(only ? { extraHeaders: { 'cf-aig-allowed-providers': only } } : {}) });
    if (OUTPUT_CAPS[model as string] !== undefined) out = spentAsLength(out instanceof Response ? await out.json() : out, OUTPUT_CAPS[model as string]);
    if (!counted) {
      if (stream) return asStream(out instanceof Response ? await out.json() : out);
      return out instanceof Response ? out : Response.json(out);
    }
    const completion: unknown = out instanceof Response ? await out.json() : out;
    await counted(usageOf(completion));
    return stream ? asStream(completion) : Response.json(completion);
  } catch (e) {
    // The binding throws for a refusal by the gateway or the model's maker alike. What it says is for the runner's
    // log and the match's error; a bad request (the gateway's 7003, or a model it does not know) is not worth a retry.
    const message = String((e as Error)?.message ?? e).slice(0, 500);
    return answer(/\b(7003|400|404|not found|invalid|unsupported)\b/i.test(message) ? 400 : 502, message);
  }
}
