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

export async function aiFetch(request: Request, env: AiEnv): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== '/v1/chat/completions') return answer(404, 'only /v1/chat/completions is served here');
  if (request.method !== 'POST') return answer(405, 'use POST');
  if (!env.AI) return answer(503, 'this Worker has no AI binding');
  let body: unknown;
  try { body = await request.json(); } catch { return answer(400, 'the body must be JSON'); }
  if (!isObject(body) || typeof body.model !== 'string' || !body.model) return answer(400, 'the body must name a model');
  if (body.stream) return answer(400, 'streaming is not served here');
  const { model, ...input } = body;
  const metadata = metadataOf(request.headers.get('cf-aig-metadata'));
  try {
    const out = await env.AI.run(model as string, input, { gateway: { id: env.AI_GATEWAY_ID || 'default', ...(metadata ? { metadata } : {}) } });
    return out instanceof Response ? out : Response.json(out);
  } catch (e) {
    // The binding throws for a refusal by the gateway or the model's maker alike. What it says is for the runner's
    // log and the match's error; a bad request (the gateway's 7003, or a model it does not know) is not worth a retry.
    const message = String((e as Error)?.message ?? e).slice(0, 500);
    return answer(/\b(7003|400|404|not found|invalid|unsupported)\b/i.test(message) ? 400 : 502, message);
  }
}
