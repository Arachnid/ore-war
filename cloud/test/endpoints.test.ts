// Custom endpoints: the admin API, and the Cloudflare calls behind it, against a stand-in for the Cloudflare API.
import { describe, expect, it } from 'vitest';
import { aiFetch, AI_URL, compatUrl } from '../src/ai';
import { Endpoints, EndpointError, matchCapOf, parseCreate, parseUpdate, type EndpointsEnv } from '../src/endpoints';
import { BASE, app, asAdmin } from './helpers';

const ENV: EndpointsEnv = { GATEWAY_ADMIN_TOKEN: 'gw-token-123', CLOUDFLARE_ACCOUNT_ID: 'acct1', SECRETS_STORE_ID: 'store1' };

/** The parts of the Cloudflare API that endpoints.ts uses, kept in memory, as they behaved when checked live:
 *  a new secret is pending for a moment, and a provider config needs its secret by name. */
function cloudflare(opts: { failProvider?: boolean; failConfig?: boolean } = {}) {
  const providers: Record<string, unknown>[] = [], configs: Record<string, unknown>[] = [], secrets: Record<string, unknown>[] = [];
  const log: string[] = [];
  let n = 0;
  const ok = (result: unknown, status = 200) => Response.json({ success: true, result, errors: [] }, { status });
  const no = (status: number, message: string) => Response.json({ success: false, result: null, errors: [{ code: 1000, message }] }, { status });
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input)), method = init?.method ?? 'GET';
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer gw-token-123');
    const path = url.pathname.replace('/client/v4/accounts/acct1', '');
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    log.push(`${method} ${path}`);
    let m: RegExpExecArray | null;
    if (path === '/ai-gateway/custom-providers') {
      if (method === 'GET') { const page = Number(url.searchParams.get('page') ?? 1), per = Number(url.searchParams.get('per_page') ?? 20); return ok(providers.slice((page - 1) * per, page * per)); }
      if (opts.failProvider) return no(400, 'base_url is not allowed');
      const p = { id: `p${++n}`, slug: body.slug, name: body.name, base_url: body.base_url, enable: body.enable, created_at: 1_700_000_000_000 + n };
      providers.push(p); return ok(p);
    }
    if ((m = /^\/ai-gateway\/custom-providers\/(\w+)$/.exec(path))) {
      const i = providers.findIndex((p) => p.id === m![1]);
      if (i < 0) return no(404, 'not found');
      if (method === 'PATCH') { Object.assign(providers[i], body); return ok(providers[i]); }
      if (method === 'DELETE') { providers.splice(i, 1); return ok(null); }
    }
    if (path === '/ai-gateway/gateways/default/provider_configs') {
      if (method === 'GET') return ok(configs);
      const s = secrets.find((x) => x.id === body.secret_id);
      if (!s || s.status !== 'active') return no(400, `Secret default_${body.provider_slug}_default was not found`);
      if (opts.failConfig) return no(400, 'no');
      const c = { id: `c${++n}`, provider_slug: body.provider_slug, alias: body.alias, secret_id: body.secret_id };
      configs.push(c); return ok(c);
    }
    if ((m = /^\/ai-gateway\/gateways\/default\/provider_configs\/(\w+)$/.exec(path)) && method === 'DELETE') {
      configs.splice(configs.findIndex((c) => c.id === m![1]), 1); return ok(null);
    }
    if (path === '/secrets_store/stores/store1/secrets') {
      if (method === 'GET') return ok(secrets.filter((s) => String(s.name).includes(url.searchParams.get('search') ?? '')));
      const made = body.map((b: Record<string, unknown>) => ({ id: `s${++n}`, name: b.name, value: b.value, scopes: b.scopes, status: 'pending', reads: 0 }));
      secrets.push(...made); return ok(made.map(({ value: _v, ...rest }: Record<string, unknown>) => rest));
    }
    if ((m = /^\/secrets_store\/stores\/store1\/secrets\/(\w+)$/.exec(path))) {
      const s = secrets.find((x) => x.id === m![1]);
      if (!s) return no(404, 'not found');
      if (method === 'GET') { s.status = 'active'; const { value: _v, ...rest } = s; return ok(rest); }
      if (method === 'PATCH') { s.value = body.value; return ok({ id: s.id }); }
      if (method === 'DELETE') { secrets.splice(secrets.indexOf(s), 1); return ok(null); }
    }
    return no(404, `no route ${method} ${path}`);
  }) as typeof fetch;
  return { fetcher, providers, configs, secrets, log, endpoints: new Endpoints(ENV, fetcher, async () => {}) };
}

describe('custom endpoints', () => {
  it('calls its fetch on its own, as the Workers fetch insists (a method call is an "Illegal invocation")', async () => {
    const cf = cloudflare();
    const strict = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
      if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation: function called with incorrect `this` reference.');
      return cf.fetcher(input, init);
    } as typeof fetch;
    expect(await new Endpoints(ENV, strict, async () => {}).list()).toEqual([]);
  });
  it('adds one with a key: the key is stored and active before the provider exists, and is never shown', async () => {
    const cf = cloudflare();
    const made = await cf.endpoints.create(parseCreate({ slug: 'my-llm', name: 'My LLM', baseUrl: 'https://llm.example/v1/', key: 'sk-secret-1' }));
    expect(made).toEqual({ slug: 'my-llm', name: 'My LLM', baseUrl: 'https://llm.example/v1', enabled: true, hasKey: true, created: expect.any(Number) });
    expect(cf.secrets).toMatchObject([{ name: 'default_my-llm_default', value: 'sk-secret-1', scopes: ['ai_gateway'] }]);
    expect(cf.configs).toMatchObject([{ provider_slug: 'my-llm', alias: 'default', secret_id: cf.secrets[0].id }]);
    const order = cf.log.filter((l) => !l.startsWith('GET'));
    expect(order).toEqual(['POST /secrets_store/stores/store1/secrets', 'POST /ai-gateway/gateways/default/provider_configs', 'POST /ai-gateway/custom-providers']);
    expect(JSON.stringify(await cf.endpoints.list())).not.toContain('sk-secret-1');
    expect(await cf.endpoints.get('my-llm')).toEqual(made);
  });

  it('adds one without a key, refuses a second with the same slug, and lists them in order', async () => {
    const cf = cloudflare();
    await cf.endpoints.create(parseCreate({ slug: 'zed', name: 'Zed', baseUrl: 'https://zed.example' }));
    await cf.endpoints.create(parseCreate({ slug: 'alpha', name: 'Alpha', baseUrl: 'https://alpha.example', enabled: false }));
    await expect(cf.endpoints.create(parseCreate({ slug: 'zed', name: 'Again', baseUrl: 'https://x.example' }))).rejects.toMatchObject({ status: 409 });
    expect((await cf.endpoints.list()).map((e) => [e.slug, e.enabled, e.hasKey])).toEqual([['alpha', false, false], ['zed', true, false]]);
    expect(cf.secrets).toEqual([]);
  });

  it('takes the key away again when the provider cannot be made, or the key cannot be attached', async () => {
    const a = cloudflare({ failProvider: true });
    await expect(a.endpoints.create(parseCreate({ slug: 'x', name: 'X', baseUrl: 'https://x.example', key: 'k1' }))).rejects.toThrow(/base_url is not allowed/);
    expect([a.secrets, a.configs, a.providers]).toEqual([[], [], []]);
    const b = cloudflare({ failConfig: true });
    await expect(b.endpoints.create(parseCreate({ slug: 'x', name: 'X', baseUrl: 'https://x.example', key: 'k1' }))).rejects.toBeInstanceOf(EndpointError);
    expect([b.secrets, b.configs, b.providers]).toEqual([[], [], []]);
  });

  it('changes the name, address and switch, replaces or removes the key, and adds one later', async () => {
    const cf = cloudflare();
    await cf.endpoints.create(parseCreate({ slug: 'e1', name: 'E1', baseUrl: 'https://e1.example', key: 'old' }));
    const changed = await cf.endpoints.update('e1', parseUpdate({ name: 'Renamed', baseUrl: 'https://e2.example/v1', enabled: false, key: 'new' }));
    expect(changed).toMatchObject({ name: 'Renamed', baseUrl: 'https://e2.example/v1', enabled: false, hasKey: true });
    expect(cf.secrets.map((s) => s.value)).toEqual(['new']);
    expect(await cf.endpoints.update('e1', parseUpdate({ key: null }))).toMatchObject({ hasKey: false });
    expect([cf.secrets, cf.configs]).toEqual([[], []]);
    expect(await cf.endpoints.update('e1', parseUpdate({ key: 'again' }))).toMatchObject({ hasKey: true });
    await expect(cf.endpoints.update('nope', { name: 'x' })).rejects.toMatchObject({ status: 404 });
  });

  it('a leftover secret under the same name is replaced', async () => {
    const cf = cloudflare();
    cf.secrets.push({ id: 'old1', name: 'default_e1_default', value: 'stale', status: 'active' });
    await cf.endpoints.create(parseCreate({ slug: 'e1', name: 'E1', baseUrl: 'https://e1.example', key: 'fresh' }));
    expect(cf.secrets.map((s) => s.value)).toEqual(['fresh']);
  });

  it('removes one: the provider first, then its key', async () => {
    const cf = cloudflare();
    await cf.endpoints.create(parseCreate({ slug: 'gone', name: 'Gone', baseUrl: 'https://g.example', key: 'k' }));
    cf.log.length = 0;
    await cf.endpoints.remove('gone');
    expect(cf.log.filter((l) => l.startsWith('DELETE'))).toEqual([
      expect.stringMatching(/^DELETE \/ai-gateway\/custom-providers\//), expect.stringMatching(/provider_configs\//), expect.stringMatching(/secrets\//)]);
    expect([cf.secrets, cf.configs, cf.providers]).toEqual([[], [], []]);
    await expect(cf.endpoints.remove('gone')).rejects.toMatchObject({ status: 404 });
  });

  it('pages through many providers', async () => {
    const cf = cloudflare();
    for (let i = 0; i < 120; i++) cf.providers.push({ id: `q${i}`, slug: `s${String(i).padStart(3, '0')}`, name: 'n', base_url: 'https://a.example', enable: true, created_at: 'not a date' });
    const all = await cf.endpoints.list();
    expect(all).toHaveLength(120);
    expect(all[0].created).toBeNull();
  });

  it('checks what it is given', () => {
    const good = { slug: 'ok-1', name: 'Ok', baseUrl: 'https://a.example' };
    for (const [body, why] of [
      [null, /object/], [{ ...good, slug: 'Bad' }, /slug/], [{ ...good, slug: '-x' }, /slug/], [{ ...good, slug: 'x'.repeat(41) }, /slug/],
      [{ ...good, name: '' }, /name/], [{ ...good, baseUrl: 'http://a.example' }, /https/], [{ ...good, baseUrl: 'nope' }, /web address/],
      [{ ...good, baseUrl: 'https://u:p@a.example' }, /password/], [{ ...good, baseUrl: 'https://a.example/?k=1' }, /query/],
      [{ ...good, key: 'has space' }, /key/], [{ ...good, enabled: 'yes' }, /enabled/], [{ ...good, extra: 1 }, /unknown field: extra/],
    ] as const) expect(() => parseCreate(body), JSON.stringify(body)).toThrow(why);
    expect(() => parseUpdate({})).toThrow(/nothing to change/);
    expect(() => parseUpdate({ slug: 'x' })).toThrow(/cannot change/);
    expect(() => parseUpdate({ enabled: 1 })).toThrow(/enabled/);
    expect(() => parseUpdate([])).toThrow(/object/);
    expect(parseUpdate({ key: null, name: ' N ' })).toEqual({ key: null, name: 'N' });
  });

  it('needs its settings, and reports what Cloudflare says without the request', async () => {
    expect(() => new Endpoints({ ...ENV, GATEWAY_ADMIN_TOKEN: undefined })).toThrow(/not set up/);
    const refusing = new Endpoints(ENV, (async () => new Response('oops', { status: 500 })) as unknown as typeof fetch);
    await expect(refusing.list()).rejects.toMatchObject({ status: 502, message: expect.stringMatching(/status 500/) });
  });
});

describe('the admin API for custom endpoints', () => {
  const call = async (path: string, init: RequestInit = {}, admin = true) =>
    app.fetch(new Request(`${BASE}${path}`, { ...init, headers: { 'content-type': 'application/json', ...(admin ? await asAdmin() : {}) } }));

  it('is the admin\'s only, signed in through Cloudflare Access', async () => {
    for (const [path, method] of [['/api/admin/endpoints', 'GET'], ['/api/admin/endpoints', 'POST'], ['/api/admin/endpoints/x', 'DELETE']] as const)
      expect((await call(path, { method, ...(method === 'POST' ? { body: '{}' } : {}) }, false)).status).toBe(401);
  });

  it('says so when the server has no token for it, and refuses bad addresses and methods', async () => {
    const res = await call('/api/admin/endpoints');
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: expect.stringMatching(/not set up/) });
    expect((await call('/api/admin/endpoints/Not_A_Slug')).status).toBe(404);
    expect((await call('/api/admin/endpoints', { method: 'PUT' })).status).toBe(405);
    expect((await call('/api/admin/endpoints/abc', { method: 'PUT' })).status).toBe(405);
  });
});

describe('a custom endpoint\'s model calls', () => {
  const ask = (env: Parameters<typeof aiFetch>[1], fetcher: typeof fetch, body: unknown, headers: Record<string, string> = {}) =>
    aiFetch(new Request(`${AI_URL}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }), env, fetcher);

  it('go to the gateway\'s own address with the Worker\'s token in the gateway\'s header, and come back as they are', async () => {
    const seen: { url: string; headers: Headers; body: unknown }[] = [];
    const fetcher = (async (u: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(u), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
      return Response.json({ error: { message: 'slow down' } }, { status: 429 });
    }) as typeof fetch;
    const body = { model: 'custom-my-llm/llama-9', messages: [{ role: 'user', content: 'hi' }] };
    const res = await ask({ ...ENV, AI_GATEWAY_ID: 'gw2' }, fetcher, body, { 'cf-aig-metadata': JSON.stringify({ match: 'm1' }) });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: { message: 'slow down' } });
    expect(seen[0].url).toBe(compatUrl('acct1', 'gw2'));
    expect(seen[0].headers.get('cf-aig-authorization')).toBe('Bearer gw-token-123');
    expect(seen[0].headers.get('authorization')).toBeNull();
    expect(seen[0].headers.get('cf-aig-metadata')).toBe('{"match":"m1"}');
    expect(seen[0].body).toEqual(body);
  });

  it('are refused without the token, and a gateway that cannot be reached is a 502', async () => {
    const never = (async () => { throw new Error('should not be called'); }) as typeof fetch;
    expect((await ask({}, never, { model: 'custom-x/y', messages: [] })).status).toBe(503);
    const down = (async () => { throw new Error('connection reset'); }) as typeof fetch;
    const res = await ask(ENV, down, { model: 'custom-x/y', messages: [] });
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).toMatch(/connection reset/);
  });
});

describe("the gateway's spend cap per match", () => {
  const POLICIES = [
    { enabled: true, actor: 'ore-wars:all', action: { type: 'no-limit' } },
    { enabled: true, actor: 'match:{metadata.match}', action: { type: 'limit', amount: 12, period: 'daily' } },
    { enabled: true, actor: 'm:{metadata.match}', action: { type: 'limit', amount: 20, period: 'daily' } },
    { enabled: false, actor: 'match:{metadata.match}', action: { type: 'limit', amount: 3, period: 'daily' } },
    { enabled: true, actor: 'ore-wars:all', action: { type: 'limit', amount: 1, period: 'daily' } },
  ];
  it('is the smallest enabled cap split by match', () => {
    expect(matchCapOf(POLICIES)).toBe(12);
    expect(matchCapOf(POLICIES.slice(0, 1))).toBeNull();
    expect(matchCapOf([])).toBeNull();
  });
  it("is read from the gateway's policies", async () => {
    const asked: string[] = [];
    const fetcher = (async (u: RequestInfo | URL) => { asked.push(String(u)); return Response.json({ success: true, result: POLICIES, errors: [] }); }) as typeof fetch;
    expect(await new Endpoints({ ...ENV, AI_GATEWAY_ID: 'gw2' }, fetcher).matchCap()).toBe(12);
    expect(asked).toEqual(['https://api.cloudflare.com/client/v4/accounts/acct1/ai-gateway/gateways/gw2/policies?per_page=100']);
  });
  it('answers null, with the reason, when it cannot be read', async () => {
    const res = await app.fetch(new Request(`${BASE}/api/admin/gateway-cap`, { headers: await asAdmin() }));
    expect(res.status).toBe(200);
    const body = await res.json() as { matchUsd: number | null; error?: string };
    expect(body.matchUsd).toBeNull();
    expect(body.error).toBeTruthy();
    expect((await app.fetch(new Request(`${BASE}/api/admin/gateway-cap`))).status).not.toBe(200);
    expect((await app.fetch(new Request(`${BASE}/api/admin/gateway-cap`, { method: 'POST', headers: await asAdmin() }))).status).toBe(405);
  });
});
