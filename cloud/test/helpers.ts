import { env, exports } from 'cloudflare:workers';
import { SignJWT, importJWK, type JWK } from 'jose';
import type { CreateMatchResponse, MatchInfo } from '../../src/server/api';
import type { TestEnv } from './worker';

export const E = env as unknown as TestEnv;
export const app = (exports as unknown as { default: { fetch(request: Request): Promise<Response> } }).default;
export const BASE = 'https://ore.example';

/** A token as Cloudflare Access would add it to a request it let through, signed with this run's stand-in key.
 *  `claims` replaces or adds claims; `key` signs with another key, as a forger would. */
export async function accessToken(claims: Record<string, unknown> = {}, key?: CryptoKey): Promise<string> {
  const signer = key ?? await importJWK(JSON.parse(E.TEST_ACCESS_KEY) as JWK, 'RS256');
  return new SignJWT({ email: 'admin@example.com', type: 'app', ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer(typeof claims.iss === 'string' ? claims.iss : 'https://test-team.cloudflareaccess.com')
    .setAudience(Array.isArray(claims.aud) || typeof claims.aud === 'string' ? claims.aud as string | string[] : ['test-audience-tag'])
    .setIssuedAt().setExpirationTime(typeof claims.exp === 'number' ? claims.exp : '1h').sign(signer);
}
/** A key that is not Access's, as a forger would sign with. */
export const forgersKey = async (): Promise<CryptoKey> => ((await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])) as CryptoKeyPair).privateKey;
/** The header an admin request carries once Access has signed the admin in. */
export const asAdmin = async (): Promise<Record<string, string>> => ({ 'cf-access-jwt-assertion': await accessToken() });

let address = 0;
export const created: string[] = [];

export function matchBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    map: 'faultline',
    rules: { tickCap: 300 },
    factions: [
      { name: 'Red', adapter: 'devbox', model: 'anthropic/claude-test' },
      { name: 'Blue', adapter: 'scripted' },
    ],
    ...over,
  };
}

/** A match's factions with a dev-box player on another model: one model plays one match at a time. */
export const playedBy = (model: string): Record<string, unknown> => ({ factions: [{ name: 'Red', adapter: 'devbox', model }, { name: 'Blue', adapter: 'scripted' }] });

/** A POST; to an /api/admin address it goes as the admin, signed in through Access, unless `headers` say otherwise. */
export async function post(path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return app.fetch(new Request(`${BASE}${path}`, {
    method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': `203.0.113.${++address % 250}`, ...(path.startsWith('/api/admin/') ? await asAdmin() : {}), ...headers },
  }));
}
export const get = (path: string): Promise<Response> => app.fetch(new Request(`${BASE}${path}`));
/** Signs a team in (with a token the test GitHub reads as the account it names) and answers its team token. */
export async function signIn(login: string): Promise<string> {
  const r = await (await post('/api/auth/token', { github_token: `gho_${login}`, label: 'test' })).json() as { token?: string; error?: string };
  if (!r.token) throw new Error(`not signed in: ${r.error}`);
  return r.token;
}
/** A POST with a team token. */
export const postAs = (token: string, path: string, body: unknown = {}, headers: Record<string, string> = {}): Promise<Response> => post(path, body, { authorization: `Bearer ${token}`, ...headers });

/** Starts a match: one that spends AI credits (a model faction, a commentary) as the admin, any other as anyone. */
export async function create(over: Record<string, unknown> = {}, headers: Record<string, string> = {}): Promise<CreateMatchResponse> {
  const body = matchBody(over) as { factions: { adapter: string }[]; commentary?: unknown };
  const spends = body.factions.some((f) => f.adapter !== 'scripted') || !!body.commentary;
  const response = await post(spends ? '/api/admin/matches' : '/api/matches', body, headers);
  if (response.status !== 201) throw new Error(`create: ${response.status} ${await response.text()}`);
  const made = (await response.json()) as CreateMatchResponse;
  created.push(made.id);
  return made;
}

export const fake = (id: string) => E.RUNNER.get(E.RUNNER.idFromName(id));
export const roomOf = (id: string) => E.ROOM.get(E.ROOM.idFromName(id));
export const info = async (id: string): Promise<MatchInfo> => (await (await get(`/api/matches/${id}`)).json()) as MatchInfo;

export async function until<T>(read: () => Promise<T> | T, ok: (value: T) => boolean, what = 'condition', ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}; last: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export interface Watcher { messages: Record<string, any>[]; closed: Promise<number>; socket: WebSocket; isClosed(): boolean }
export async function watch(id: string, query = ''): Promise<Watcher> {
  const response = await app.fetch(new Request(`${BASE}/api/matches/${id}/live${query}`, { headers: { upgrade: 'websocket' } }));
  if (response.status !== 101 || !response.webSocket) throw new Error(`live: ${response.status} ${await response.text()}`);
  const socket = response.webSocket;
  const messages: Record<string, any>[] = [];
  let done = false;
  const closed = new Promise<number>((resolve) => socket.addEventListener('close', (event) => { done = true; resolve(event.code); }));
  socket.addEventListener('message', (event) => { messages.push(JSON.parse(event.data as string)); });
  socket.accept();
  return { messages, closed, socket, isClosed: () => done };
}

// ---- A canned match ----
export const HEADER = { k: 'header', version: 2, seed: 7, factions: [{ name: 'Red', site: 0, model: 'claude-test-20261201' }, { name: 'Blue', site: 1, model: 'scripted' }] };
export const tick = (t: number) => ({ k: 'tick', t, units: [] });
export const END = { k: 'end', tick: 120, ranking: [1, 0], places: [1, 0] };
const spend = (usd: number) => [{ name: 'Red', model: 'claude-test-20261201', usd }, { name: 'Blue', model: 'scripted', usd: 0 }];
export const SPEND = spend(0.42);

export const OPENING = [
  { type: 'status', phase: 'prep', tick: 0, tickCap: 300, spend: spend(0.1), spendUsd: 0.1 },
  { type: 'lines', lines: [HEADER, { k: 'design', id: 1, faction: 0, name: 'miner' }] },
  { type: 'status', phase: 'running', tick: 0, tickCap: 300, spend: spend(0.1), spendUsd: 0.1 },
  { type: 'lines', lines: [tick(1), tick(2)] },
] as const;
export const MIDDLE = [
  { type: 'lines', lines: [tick(3)] },
  { type: 'status', phase: 'running', tick: 3, tickCap: 300, spend: spend(0.3), spendUsd: 0.3 },
  { type: 'lines', lines: [tick(4), tick(5)] },
] as const;
export const CLOSING = [
  { type: 'lines', lines: [tick(120), END] },
  { type: 'status', phase: 'done', tick: 120, tickCap: 300, spend: SPEND, spendUsd: 0.42, result: { ticks: 120, ranking: [1, 0], places: [1, 0], skippedWakeUps: 0 } },
] as const;

export const push = (id: string, events: readonly unknown[]): Promise<void> => fake(id).push(events as any);

export async function play(id: string): Promise<void> {
  await push(id, [...OPENING, ...MIDDLE, ...CLOSING]);
  await until(() => info(id), (m) => m.status === 'done', 'the match to finish');
}

/** Ends whatever a test left running, so it holds no slot and reads no stream in the next test. */
export async function cleanUp(): Promise<void> {
  for (const id of created.splice(0)) {
    const row = await E.DB.prepare('SELECT status FROM matches WHERE id = ?').bind(id).first<{ status: string }>();
    if (row?.status !== 'running') continue;
    await fake(id).crash();
    await until(() => E.DB.prepare('SELECT status FROM matches WHERE id = ?').bind(id).first<{ status: string }>(), (r) => r?.status !== 'running', 'clean-up');
  }
  await E.DB.exec('DELETE FROM matches');
  await E.DB.exec('DELETE FROM creations');
  await E.DB.exec('DELETE FROM fixtures');
}
