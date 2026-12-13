// The Worker API the app pages talk to, as docs/superpowers/specs/2026-12-13-m3-hosted.md describes it.
// NOTE: these types mirror the spec while the runner (src/server/) and the Worker (cloud/) are written in parallel.
// After those merge, import MatchRequest and friends from src/server/protocol.ts and delete the copies here.
import type { Budgets } from '../../../src/config';

export type Adapter = 'anthropic' | 'openai' | 'scripted';

export interface FactionRequest {
  name: string;
  adapter: Adapter;
  model?: string;
  baseUrl?: string;
  /** Used in memory only by the runner; never logged, stored, or written to a replay. */
  apiKey?: string;
  vision?: boolean;
  effort?: string;
}

export interface MatchRequest {
  map: string;
  seed?: number;
  rules?: { tickCap?: number };
  budgets?: Partial<Budgets>;
  factions: FactionRequest[];
  spendCapUsd?: number;
}

/** `POST /api/matches`. The stop token is shown once; only its hash is kept by the server. */
export interface CreateMatchResponse { id: string; watchUrl?: string; stopToken?: string }

export type MatchStatus = 'prep' | 'running' | 'done' | 'failed';

/** Dollars at list price. The API may give one total, or one figure per faction (by position or by name); null = no price known. */
export type SpendJson = number | null | (number | null | { usd?: number | null })[] | Record<string, number | null | { usd?: number | null }>;

/** One row of D1 `matches`, as the gallery gets it. */
export interface MatchSummary {
  id: string;
  /** ISO 8601 text, or milliseconds since 1970. */
  created?: string | number;
  finished?: string | number | null;
  status: MatchStatus;
  map: string;
  seed?: number;
  ticks?: number | null;
  tickCap?: number;
  factions: { name: string; model?: string | null; place?: number | null }[];
  spend?: SpendJson;
}

/** `GET /api/matches?cursor=`: finished matches, newest first. `cursor` is absent or null on the last page. */
export interface MatchList { matches: MatchSummary[]; cursor?: string | null; running?: MatchSummary[] }

export const API = '/api';

/** The app's own addresses, in one place. `watch` is the viewer's live and explorer page. */
export const ROUTES = {
  gallery: '/',
  newMatch: '/new',
  watch: (id: string) => `/index.html?match=${encodeURIComponent(id)}`,
};

/** The watch address to use: the server's, if it is a plain path on this site; otherwise ours. */
export function watchUrlFor(res: { id: string; watchUrl?: string }): string {
  const u = res.watchUrl;
  return typeof u === 'string' && /^\/(?![/\\])[^\s]*$/.test(u) ? u : ROUTES.watch(res.id);
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** A failed response as an error whose message is safe to show: the server's `error` text, or the status. */
async function failure(res: Response): Promise<ApiError> {
  let message = '';
  try {
    const body: unknown = await res.json();
    if (body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string') message = (body as { error: string }).error;
  } catch { /* not JSON */ }
  if (!message) message = res.status === 429 ? 'Too many matches started from this address. Try again in a while.' : `The server answered ${res.status}${res.statusText ? ' ' + res.statusText : ''}.`;
  return new ApiError(message.slice(0, 500), res.status);
}

async function json<T>(doFetch: Fetch, url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try { res = await doFetch(url, init); } catch { throw new ApiError('Could not reach the server. Check your connection and try again.', 0); }
  if (!res.ok) throw await failure(res);
  try { return await res.json() as T; } catch { throw new ApiError('The server sent an answer this page could not read.', res.status); }
}

const theFetch: Fetch = (input, init) => fetch(input, init);

export async function listMatches(cursor?: string | null, doFetch: Fetch = theFetch): Promise<MatchList> {
  const list = await json<MatchList>(doFetch, `${API}/matches${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, { headers: { accept: 'application/json' } });
  if (!list || !Array.isArray(list.matches)) throw new ApiError('The server sent an answer this page could not read.', 200);
  return list;
}

/** Starts a match. The request, key included, goes in the body only. */
export async function createMatch(request: MatchRequest, doFetch: Fetch = theFetch): Promise<CreateMatchResponse> {
  const res = await json<CreateMatchResponse>(doFetch, `${API}/matches`, {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(request),
    cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'no-referrer',
  });
  if (!res || typeof res.id !== 'string' || !res.id) throw new ApiError('The server sent an answer this page could not read.', 200);
  return res;
}

/** Ends a match at its next wake-up. The token goes in the Authorization header and in the body, never in the address. */
export async function stopMatch(id: string, stopToken: string, doFetch: Fetch = theFetch): Promise<void> {
  await json<unknown>(doFetch, `${API}/matches/${encodeURIComponent(id)}/stop`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${stopToken}` }, body: JSON.stringify({ stopToken }), cache: 'no-store',
  });
}
