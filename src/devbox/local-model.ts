// The local model `orewar home` plays with: any server that speaks the chat-completions protocol on this machine or
// its network (Ollama, llama.cpp's server, LM Studio, vLLM). The game's own adapter talks to it, as it talks to the
// AI Gateway for the site's models.
//
// What the site is told of it is the model's name and, where the server says (Ollama does), the digest of its weights:
// enough to tell `qwen3:32b` from a fine-tune of it called the same. Both are this machine's word: nothing the site
// can check, and the @home board says so.

/** Ollama's address, which most people running a local model have. */
export const DEFAULT_ENDPOINT = 'http://127.0.0.1:11434/v1';

export interface LocalModel {
  /** The name the endpoint knows it by. */
  model: string;
  /** The weights' digest (sha256, hex), where the server gives one. */
  digest: string | null;
  endpoint: string;
}

/** The endpoint's origin and path, without a trailing slash: `http://host:port/v1`. */
export const endpointOf = (url: string): string => url.replace(/\/+$/, '');

/**
 * The model at the endpoint, checked: the server answers, and lists it. Throws with what is wrong, in words that say
 * what to do. `fetcher`: in place of the global fetch.
 */
export async function findModel(endpoint: string, model: string, fetcher: typeof fetch = fetch): Promise<LocalModel> {
  const base = endpointOf(endpoint);
  let listed: string[];
  try {
    const r = await fetcher(`${base}/models`, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`it answered ${r.status}`);
    listed = (((await r.json()) as { data?: { id?: unknown }[] }).data ?? []).map((m) => String(m.id));
  } catch (e) {
    throw new Error(`no model server answers at ${base} (${(e as Error).message}). Start one (\`ollama serve\`, llama.cpp's \`llama-server\`, LM Studio's server), or say where it is with --endpoint.`);
  }
  if (!listed.includes(model)) {
    throw new Error(listed.length ? `${base} has no model "${model}". It has: ${listed.slice(0, 20).join(', ')}.` : `${base} lists no models: pull one first (\`ollama pull <model>\`).`);
  }
  return { model, digest: await ollamaDigest(base, model, fetcher), endpoint: base };
}

/** Ollama's digest for a model it has (its own API, beside the OpenAI-compatible one), or null from any other server. */
async function ollamaDigest(base: string, model: string, fetcher: typeof fetch): Promise<string | null> {
  try {
    const r = await fetcher(`${new URL(base).origin}/api/tags`, { signal: AbortSignal.timeout(5_000) });
    if (!r.ok) return null;
    const tags = ((await r.json()) as { models?: { name?: string; model?: string; digest?: string }[] }).models ?? [];
    const m = tags.find((t) => t.name === model || t.model === model);
    return m?.digest && /^[0-9a-f]{64}$/.test(m.digest) ? m.digest : null;
  } catch { return null; }
}
