// Custom endpoints: model servers of the owner's own (any chat-completions server) that matches can use as
// "custom-{slug}/{model}". Nothing about them is kept here. Each is an AI Gateway custom provider, and its key, if it
// has one, is a Secrets Store secret that the gateway attaches to every call (a "provider config"); so a key is
// written once and never read back, by this Worker or anyone. This file is the admin API's half: it manages them
// through the Cloudflare API with the Worker's own token (GATEWAY_ADMIN_TOKEN: AI Gateway Edit and Run, Secrets
// Store Edit). ai.ts is the other half, which calls them.
//
// What the gateway wants, checked live (docs/decisions.md has the rest): the secret is named
// `{gateway}_{slug}_{alias}`, scoped to `ai_gateway`, and must exist before the provider config that names it; the
// provider config takes the bare slug (no `custom-`); a provider is changed with PATCH.

export interface EndpointsEnv {
  /** A Cloudflare API token, a secret: AI Gateway Edit and Run, and Secrets Store Edit. Unset: no custom endpoints. */
  GATEWAY_ADMIN_TOKEN?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  /** The Secrets Store that keys are kept in; it must be the gateway's own store. */
  SECRETS_STORE_ID?: string;
  AI_GATEWAY_ID?: string;
}

/** One custom endpoint, as the admin API shows it. Its key is never shown, only whether it has one. */
export interface Endpoint {
  slug: string;
  name: string;
  baseUrl: string;
  enabled: boolean;
  hasKey: boolean;
  /** When it was made, in ms since 1970, or null when the gateway did not say. */
  created: number | null;
}
export interface EndpointList { endpoints: Endpoint[] }

export class EndpointError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const ALIAS = 'default';
const API = 'https://api.cloudflare.com/client/v4/accounts';
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (message: string): never => { throw new EndpointError(400, message); };

function baseUrlOf(v: unknown): string {
  if (typeof v !== 'string' || v.length > 300) return bad('baseUrl must be a web address of at most 300 characters');
  let u: URL;
  try { u = new URL(v); } catch { return bad('baseUrl must be a web address'); }
  if (u.protocol !== 'https:') bad('baseUrl must be an https address');
  if (u.username || u.password) bad('baseUrl must not hold a user name or password; give the key as `key`');
  if (u.search || u.hash) bad('baseUrl must not have a query or a fragment');
  return u.href.replace(/\/+$/, '');
}
function nameOf(v: unknown): string {
  if (typeof v !== 'string' || !v.trim() || v.length > 60) return bad('name must be text of 1 to 60 characters');
  return v.trim();
}
function keyOf(v: unknown): string {
  if (typeof v !== 'string' || !/^[\x21-\x7e]{1,2000}$/.test(v)) return bad('key must be printable text without spaces, at most 2000 characters');
  return v;
}

export interface CreateEndpoint { slug: string; name: string; baseUrl: string; enabled: boolean; key?: string }
/** A change: only what is given changes. `key: null` removes the key. */
export interface UpdateEndpoint { name?: string; baseUrl?: string; enabled?: boolean; key?: string | null }

export function parseCreate(body: unknown): CreateEndpoint {
  if (!isObject(body)) return bad('the body must be an object');
  for (const k of Object.keys(body)) if (!['slug', 'name', 'baseUrl', 'enabled', 'key'].includes(k)) bad(`unknown field: ${k}`);
  if (typeof body.slug !== 'string' || !SLUG.test(body.slug)) bad('slug must be 1 to 40 lowercase letters, digits and "-", not starting or ending with "-"');
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') bad('enabled must be true or false');
  return {
    slug: body.slug as string, name: nameOf(body.name), baseUrl: baseUrlOf(body.baseUrl), enabled: body.enabled !== false,
    ...(body.key !== undefined ? { key: keyOf(body.key) } : {}),
  };
}
export function parseUpdate(body: unknown): UpdateEndpoint {
  if (!isObject(body)) return bad('the body must be an object');
  const out: UpdateEndpoint = {};
  for (const k of Object.keys(body)) if (!['name', 'baseUrl', 'enabled', 'key'].includes(k)) bad(`unknown field: ${k}${k === 'slug' ? ' (a slug cannot change: remove the endpoint and add it again)' : ''}`);
  if (body.name !== undefined) out.name = nameOf(body.name);
  if (body.baseUrl !== undefined) out.baseUrl = baseUrlOf(body.baseUrl);
  if (body.enabled !== undefined) { if (typeof body.enabled !== 'boolean') bad('enabled must be true or false'); out.enabled = body.enabled as boolean; }
  if (body.key !== undefined) out.key = body.key === null ? null : keyOf(body.key);
  if (!Object.keys(out).length) bad('nothing to change');
  return out;
}

interface Provider { id: string; slug: string; name: string; base_url: string; enable: boolean; created_at?: number | string }
interface ProviderConfig { id: string; provider_slug: string; alias: string; secret_id: string }
interface Secret { id: string; name: string; status?: string }

/** An AI Gateway policy, as far as its spend cap goes. */
export interface Policy { enabled?: boolean; actor?: string; action?: { type?: string; amount?: number } }
/** The smallest enabled spend cap that applies to each match on its own: a policy whose actor splits by the `match`
 *  metadata that every model call of a match carries. Null when there is none. */
export function matchCapOf(policies: readonly Policy[]): number | null {
  const caps = policies.filter((p) => p.enabled !== false && typeof p.actor === 'string' && p.actor.includes('{metadata.match}')
    && p.action?.type === 'limit' && typeof p.action.amount === 'number' && p.action.amount > 0).map((p) => p.action!.amount!);
  return caps.length ? Math.min(...caps) : null;
}

/** The Cloudflare API, as far as custom endpoints need it. `fetcher` is swapped in tests. */
export class Endpoints {
  private readonly token: string;
  private readonly account: string;
  private readonly store: string;
  readonly gateway: string;

  constructor(env: EndpointsEnv, private readonly fetcher: typeof fetch = fetch, private readonly sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))) {
    if (!env.GATEWAY_ADMIN_TOKEN || !env.CLOUDFLARE_ACCOUNT_ID || !env.SECRETS_STORE_ID)
      throw new EndpointError(503, 'custom endpoints are not set up on this server (GATEWAY_ADMIN_TOKEN, CLOUDFLARE_ACCOUNT_ID and SECRETS_STORE_ID are needed)');
    this.token = env.GATEWAY_ADMIN_TOKEN; this.account = env.CLOUDFLARE_ACCOUNT_ID; this.store = env.SECRETS_STORE_ID;
    this.gateway = env.AI_GATEWAY_ID || 'default';
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    // Called on its own, not as a method of this object: the Workers fetch throws "Illegal invocation" when its
    // `this` is anything but the global scope.
    const fetcher = this.fetcher;
    const res = await fetcher(`${API}/${this.account}${path}`, {
      method, headers: { authorization: `Bearer ${this.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    let parsed: { success?: boolean; result?: T; errors?: { code?: number; message?: string }[] } = {};
    try { parsed = await res.json(); } catch { /* not JSON: reported below */ }
    if (!res.ok || parsed.success === false) {
      const why = (parsed.errors ?? []).map((e) => e.message ?? String(e.code)).join('; ') || `status ${res.status}`;
      // Never the request: it may hold a key.
      throw new EndpointError(res.status === 404 ? 404 : 502, `Cloudflare refused ${method} ${path.replace(/\/[0-9a-f-]{20,}/g, '/…')}: ${why}`);
    }
    return parsed.result as T;
  }

  /** The gateway's spend cap per match (matchCapOf its policies). */
  async matchCap(): Promise<number | null> {
    return matchCapOf(await this.call<Policy[]>('GET', `/ai-gateway/gateways/${encodeURIComponent(this.gateway)}/policies?per_page=100`));
  }

  private async providers(): Promise<Provider[]> {
    const out: Provider[] = [];
    for (let page = 1; page <= 20; page++) {
      const got = await this.call<Provider[]>('GET', `/ai-gateway/custom-providers?per_page=50&page=${page}`);
      out.push(...got);
      if (got.length < 50) break;
    }
    return out;
  }
  private configs(): Promise<ProviderConfig[]> {
    return this.call<ProviderConfig[]>('GET', `/ai-gateway/gateways/${this.gateway}/provider_configs?per_page=50`);
  }
  private secretName = (slug: string) => `${this.gateway}_${slug}_${ALIAS}`;

  private view(p: Provider, configs: ProviderConfig[]): Endpoint {
    // Milliseconds since 1970 today; a date text is read too, in case that changes.
    const created = typeof p.created_at === 'number' ? p.created_at : typeof p.created_at === 'string' ? Date.parse(p.created_at) : NaN;
    return { slug: p.slug, name: p.name, baseUrl: p.base_url, enabled: p.enable, hasKey: configs.some((c) => c.provider_slug === p.slug), created: Number.isFinite(created) ? created : null };
  }

  async list(): Promise<Endpoint[]> {
    const [providers, configs] = await Promise.all([this.providers(), this.configs()]);
    return providers.map((p) => this.view(p, configs)).sort((a, b) => a.slug.localeCompare(b.slug));
  }

  async get(slug: string): Promise<Endpoint> {
    const [providers, configs] = await Promise.all([this.providers(), this.configs()]);
    const p = providers.find((x) => x.slug === slug);
    if (!p) throw new EndpointError(404, 'no such endpoint');
    return this.view(p, configs);
  }

  /** The key first, then the provider: a provider that exists can be called at once, and must not be called
   *  without its key. If the provider cannot be made, the key is taken away again. */
  async create(e: CreateEndpoint): Promise<Endpoint> {
    if ((await this.providers()).some((p) => p.slug === e.slug)) throw new EndpointError(409, `an endpoint "${e.slug}" exists already`);
    let keyed: { secret: string; config: string } | null = null;
    if (e.key !== undefined) keyed = await this.storeKey(e.slug, e.key);
    try {
      const p = await this.call<Provider>('POST', '/ai-gateway/custom-providers', { name: e.name, slug: e.slug, base_url: e.baseUrl, enable: e.enabled });
      return this.view(p, keyed ? [{ id: keyed.config, provider_slug: e.slug, alias: ALIAS, secret_id: keyed.secret }] : []);
    } catch (err) {
      if (keyed) await this.dropKey({ id: keyed.config, secret_id: keyed.secret }).catch(() => {});
      throw err;
    }
  }

  async update(slug: string, change: UpdateEndpoint): Promise<Endpoint> {
    const p = (await this.providers()).find((x) => x.slug === slug);
    if (!p) throw new EndpointError(404, 'no such endpoint');
    const config = (await this.configs()).find((c) => c.provider_slug === slug);
    if (change.key === null && config) await this.dropKey(config);
    else if (typeof change.key === 'string') {
      if (config) await this.call('PATCH', `/secrets_store/stores/${this.store}/secrets/${config.secret_id}`, { value: change.key });
      else await this.storeKey(slug, change.key);
    }
    const patch: Record<string, unknown> = {};
    if (change.name !== undefined) patch.name = change.name;
    if (change.baseUrl !== undefined) patch.base_url = change.baseUrl;
    if (change.enabled !== undefined) patch.enable = change.enabled;
    if (Object.keys(patch).length) await this.call('PATCH', `/ai-gateway/custom-providers/${p.id}`, patch);
    return this.get(slug);
  }

  /** The provider first, so nothing can call it while its key goes. */
  async remove(slug: string): Promise<void> {
    const p = (await this.providers()).find((x) => x.slug === slug);
    if (!p) throw new EndpointError(404, 'no such endpoint');
    await this.call('DELETE', `/ai-gateway/custom-providers/${p.id}`);
    const config = (await this.configs()).find((c) => c.provider_slug === slug);
    if (config) await this.dropKey(config);
  }

  private async storeKey(slug: string, key: string): Promise<{ secret: string; config: string }> {
    const name = this.secretName(slug);
    // A secret left behind by an earlier attempt would block the name: replace it.
    const old = (await this.call<Secret[]>('GET', `/secrets_store/stores/${this.store}/secrets?search=${encodeURIComponent(name)}&per_page=50`)).find((s) => s.name === name);
    if (old) await this.call('DELETE', `/secrets_store/stores/${this.store}/secrets/${old.id}`);
    const [secret] = await this.call<Secret[]>('POST', `/secrets_store/stores/${this.store}/secrets`, [{ name, value: key, scopes: ['ai_gateway'] }]);
    try {
      // A new secret is "pending" for a few seconds, and the gateway does not find it until it is "active".
      for (let i = 0, s = secret; s.status === 'pending'; i++) {
        if (i === 20) throw new EndpointError(502, 'the key was stored but did not become active in time; try again');
        await this.sleep(500);
        s = await this.call<Secret>('GET', `/secrets_store/stores/${this.store}/secrets/${secret.id}`);
      }
      const config = await this.call<ProviderConfig>('POST', `/ai-gateway/gateways/${this.gateway}/provider_configs`,
        { provider_slug: slug, alias: ALIAS, secret_id: secret.id, default_config: true });
      return { secret: secret.id, config: config.id };
    } catch (err) {
      await this.call('DELETE', `/secrets_store/stores/${this.store}/secrets/${secret.id}`).catch(() => {});
      throw err;
    }
  }

  private async dropKey(config: Pick<ProviderConfig, 'id' | 'secret_id'>): Promise<void> {
    await this.call('DELETE', `/ai-gateway/gateways/${this.gateway}/provider_configs/${config.id}`);
    await this.call('DELETE', `/secrets_store/stores/${this.store}/secrets/${config.secret_id}`);
  }
}
