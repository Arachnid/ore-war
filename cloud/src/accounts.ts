// Teams and their sign-in (the centaur arena, docs/decisions-centaur.md). A team is one GitHub account and whatever
// agent it brings; it plays under a public handle and says which model it uses, which nothing can check.
//
// `orewar login` signs in by GitHub's device flow, run by the kit itself from the player's machine: it asks this
// server for the app's client id (`GET /api/auth/github`), asks GitHub for a code, the person enters it at
// github.com/login/device and approves the app, and the kit asks GitHub until it is approved. It then brings the
// GitHub token to this server (`POST /api/auth/token`), which reads who the account is, once, and forgets the token:
// what it keeps is the team and the hash of a team token of its own, which the kit holds and which `orewar logout`
// revokes. The app asks GitHub for no scope, so the token can read the public profile and nothing else.
//
// Why the kit and not the server talks to github.com: GitHub limits unauthenticated calls by address, and a Worker
// shares its outgoing addresses with much of Cloudflare, so the server's own device-flow calls were mostly answered
// 429. Reading the account with the token is authenticated, so it is limited by the token instead. The server checks
// GitHub's `X-OAuth-Client-Id` on that answer: only a token made for this site's app signs in, not one lent to
// another app.
//
// Nothing from Workers or Node is used here, so the Worker (rows in D1: account-store.ts) and its stand-in
// (scripts/dev-hosted.ts, rows in memory, a GitHub of its own) run the same rules.
import { AUTH_DEVICE_PATH, AUTH_GITHUB_PATH, AUTH_LOGOUT_PATH, AUTH_TOKEN_PATH, KIT_UPDATE, TEAM_HANDLE, TEAM_PATH, type ApiError, type DeviceStart, type GitHubSignIn, type TeamAccount, type TokenReply } from '../../src/server/api';
import { outdated } from './kit-version';
import type { Moderate } from './moderation';
import { BadRequest, readLimitedJson } from './validate';

export const ACCOUNT = {
  /** A token's last use is written down no more often than this. */
  usedEveryMs: 10 * 60_000,
  /** At most this many live tokens a team: a new sign-in past it revokes the one used longest ago. */
  maxTokens: 10,
  modelChars: 60,
  labelChars: 60,
} as const;

export interface TeamRow {
  id: string;
  /** GitHub's number for the account, which stays when its login is renamed; and the login, as it was at sign-in. */
  githubId: number; githubLogin: string;
  /** When the GitHub account was made: how old an account is, for the ladder's checks. */
  githubCreated: number;
  handle: string; model: string | null; created: number;
  /** Whether it takes direct messages from the other side in its matches. */
  dms: boolean;
}
export interface TokenRow { hash: string; team: string; label: string; created: number; used: number; revoked: number | null }

export interface AccountStore {
  team(id: string): Promise<TeamRow | null>;
  teamByGithub(githubId: number): Promise<TeamRow | null>;
  /** By handle, whatever its case. */
  teamByHandle(handle: string): Promise<TeamRow | null>;
  /** Adds a team; false if its handle is taken (by any case of it). */
  insertTeam(row: TeamRow): Promise<boolean>;
  /** Changes a team; false if the new handle is taken. */
  updateTeam(id: string, set: { handle?: string; model?: string | null; githubLogin?: string; dms?: boolean }): Promise<boolean>;
  insertToken(row: TokenRow): Promise<void>;
  token(hash: string): Promise<TokenRow | null>;
  /** A team's tokens that are not revoked, the one used most recently first. */
  tokens(team: string): Promise<TokenRow[]>;
  /** Revokes the team's tokens with these hashes (all of them, for 'all'); says how many it revoked. */
  revoke(team: string, hashes: string[] | 'all', at: number): Promise<number>;
  used(hash: string, at: number): Promise<void>;
}

/** GitHub, as the sign-in uses it: the app's client id, GitHub's address for the kit's device flow, and who a token
 *  is (throwing NotOurs for a token made for another app). The stand-in's own GitHub also `serve`s that device flow. */
export interface GitHub {
  clientId: string;
  web: string;
  user(accessToken: string): Promise<{ id: number; login: string; created_at: string }>;
  serve?(request: Request, path: string): Promise<Response>;
}
/** A GitHub token that was not made for this site's app. */
export class NotOurs extends Error {}

/** GitHub itself, for an OAuth app with the device flow switched on. Only its client id is needed: the device flow
 *  has no secret, and GitHub names the app a token was made for in the `X-OAuth-Client-Id` of its answers. */
export function githubOf(clientId: string, fetcher: typeof fetch = fetch, web = 'https://github.com', api = 'https://api.github.com'): GitHub {
  return {
    clientId, web,
    async user(token) {
      const res = await fetcher(`${api}/user`, { headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'user-agent': 'ore-war' } });
      if (res.status === 401) { await res.body?.cancel(); throw new NotOurs('GitHub does not know that token'); }
      if (!res.ok) { await res.body?.cancel(); throw new Error(`GitHub answered ${res.status} for the account`); }
      if (res.headers.get('x-oauth-client-id') !== clientId) { await res.body?.cancel(); throw new NotOurs('that GitHub token was not made by this site\'s sign-in'); }
      const u = (await res.json()) as { id?: unknown; login?: unknown; created_at?: unknown };
      if (typeof u.id !== 'number' || typeof u.login !== 'string') throw new Error('GitHub did not say who the account is');
      return { id: u.id, login: u.login, created_at: typeof u.created_at === 'string' ? u.created_at : new Date(0).toISOString() };
    },
  };
}

/** A GitHub for the stand-in and the tests, served by the site itself under `/api/fake-github`: every code is approved at
 *  once, by an account named after it. A code's account is `<code>`, with an id from its letters; `pending-…` codes
 *  stay pending and `denied-…` ones are refused. Its tokens are `fake_<login>`; any other is another app's. */
export function fakeGitHub(): GitHub & { started: number } {
  const g = {
    started: 0, clientId: 'fake-client', web: '/api/fake-github',
    async user(token: string) {
      if (!token.startsWith('fake_')) throw new NotOurs('that GitHub token was not made by this site\'s sign-in');
      const login = token.replace(/^fake_/, '').replace(/[^A-Za-z0-9-]/g, '-').slice(0, 39);
      let id = 7;
      for (const c of login) id = (id * 31 + c.charCodeAt(0)) % 2_000_000_000;
      return { id, login, created_at: login.startsWith('new') ? new Date().toISOString() : '2019-01-01T00:00:00Z' };
    },
    async serve(request: Request, path: string): Promise<Response> {
      const text = await request.text();
      const fields = (request.headers.get('content-type') ?? '').includes('json') ? new Map(Object.entries(JSON.parse(text || '{}') as Record<string, string>)) : new URLSearchParams(text);
      if (fields.get('client_id') !== g.clientId) return Response.json({ error: 'incorrect_client_credentials' });
      if (path === '/api/fake-github/login/device/code') {
        const n = ++g.started;
        return Response.json({ device_code: `dev-${n}-${crypto.randomUUID().slice(0, 8)}`, user_code: `DEVC-${String(n).padStart(4, '0')}`, verification_uri: 'https://github.com/login/device', interval: 1, expires_in: 900 } satisfies DeviceStart);
      }
      if (path === '/api/fake-github/login/oauth/access_token') {
        const code = fields.get('device_code') ?? '';
        if (code.startsWith('pending')) return Response.json({ error: 'authorization_pending' });
        if (code.startsWith('denied')) return Response.json({ error: 'access_denied' });
        return Response.json({ access_token: `fake_${code}`, token_type: 'bearer', scope: '' });
      }
      return Response.json({ error: 'not found' }, { status: 404 });
    },
  };
  return g;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
export function newToken(prefix = ''): string {
  return prefix + btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const newId = (): string => [...crypto.getRandomValues(new Uint8Array(9))].map((b) => b.toString(16).padStart(2, '0')).join('');
/** A team token: `owt_` and 43 letters, so a leaked one can be recognised (and searched for) as ours. */
const TOKEN = /^owt_[A-Za-z0-9_-]{43}$/;

/** Text a person gave, without control characters or runs of spaces, cut to `max`. */
export function plain(text: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
function handleOf(value: unknown): string {
  if (typeof value !== 'string' || !TEAM_HANDLE.test(value.trim())) throw new BadRequest('handle: 1 to 40 letters, digits, spaces, ".", "_" or "-", starting with a letter or digit');
  return value.trim().replace(/\s+/g, ' ');
}
function modelOf(value: unknown): string | null {
  if (value === null || value === '') return null;
  if (typeof value !== 'string') throw new BadRequest(`model: the model your team plays with, as text (at most ${ACCOUNT.modelChars} characters), or "" to say nothing`);
  return plain(value, ACCOUNT.modelChars) || null;
}

export interface Signed { team: TeamRow; hash: string }

/** Who a request is from: the team whose live token is its Bearer, or null. */
export async function signedIn(store: AccountStore, request: Request, now: number): Promise<Signed | null> {
  const token = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!TOKEN.test(token)) return null;
  const hash = await sha256Hex(token);
  const row = await store.token(hash);
  if (!row || row.revoked !== null) return null;
  const team = await store.team(row.team);
  if (!team) return null;
  if (now - row.used >= ACCOUNT.usedEveryMs) await store.used(hash, now);
  return { team, hash };
}
export const SIGN_IN = 'sign your team in first: `orewar login` (with GitHub)';

export async function accountOf(store: AccountStore, team: TeamRow, current: string): Promise<TeamAccount> {
  const tokens = await store.tokens(team.id);
  return {
    handle: team.handle, model: team.model, github: team.githubLogin, created: team.created, dms: team.dms,
    tokens: tokens.map((t) => ({ id: t.hash.slice(0, 12), label: t.label, created: t.created, used: t.used, current: t.hash === current })),
  };
}

/** The team for a GitHub account that has just signed in: its own, or a new one named after the login (with a number
 *  after it when another team has taken that name). */
async function teamFor(store: AccountStore, user: { id: number; login: string; created_at: string }, now: number, moderate: Moderate | null): Promise<TeamRow> {
  const had = await store.teamByGithub(user.id);
  if (had) {
    if (had.githubLogin !== user.login) { await store.updateTeam(had.id, { githubLogin: user.login }); return { ...had, githubLogin: user.login }; }
    return had;
  }
  // A login moderation refuses is no public name: the team starts as "team" and can choose one. One that could not be
  // read is let through (signing in must not wait on the model); the handle is checked again when it is changed.
  const fit = !moderate || (await moderate([user.login]).catch(() => ({ ok: true }))).ok;
  const base = fit && TEAM_HANDLE.test(user.login) ? user.login.slice(0, 36) : 'team';
  const created = Date.parse(user.created_at);
  for (let n = 1; n < 50; n++) {
    const row: TeamRow = { id: newId(), githubId: user.id, githubLogin: user.login, githubCreated: Number.isFinite(created) ? created : now, handle: n === 1 && base !== 'team' ? base : `${base}-${base === 'team' ? newId().slice(0, 6) : n}`, model: null, created: now, dms: true };
    if (await store.insertTeam(row)) return row;
    const raced = await store.teamByGithub(user.id);
    if (raced) return raced;
  }
  throw new BadRequest('no free name for your team: choose one with `orewar team --handle <name>` after signing in', 409);
}

export interface AccountHost {
  store: AccountStore;
  /** GitHub, or null on a server where sign-in is not set up. */
  github: GitHub | null;
  /** The caller's rate limit (null when it is within it), for signing in. */
  limited(): Promise<Response | null>;
  maxBodyBytes: number;
  now(): number;
  /** Reads a handle and a model before they are saved (moderation.ts); absent where there is no moderation model. */
  moderate?: Moderate | null;
}

const json = (body: unknown, status = 200): Response => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const fail = (status: number, error: string, headers: Record<string, string> = {}): Response => Response.json({ error } satisfies ApiError, { status, headers: { 'cache-control': 'no-store', ...headers } });
const field = (body: unknown, key: string): unknown => (typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[key] : undefined);

/** The sign-in and team API: AUTH_GITHUB_PATH, AUTH_TOKEN_PATH, AUTH_LOGOUT_PATH and TEAM_PATH (and AUTH_DEVICE_PATH,
 *  which only tells an old kit to update). */
export async function accountsApi(request: Request, path: string, host: AccountHost): Promise<Response> {
  const stale = outdated(request);
  if (stale) { await request.body?.cancel().catch(() => {}); return stale; }
  const { store } = host, method = request.method;
  try {
    if (host.github?.serve && path.startsWith(`${host.github.web}/`)) return await host.github.serve(request, path);
    if (path === AUTH_DEVICE_PATH) {
      await request.body?.cancel().catch(() => {});
      return fail(426, `Your orewar kit signs in the old way, which this site no longer takes. Update it with \`${KIT_UPDATE}\` and run \`orewar login\` again.`);
    }
    if (path === AUTH_GITHUB_PATH || path === AUTH_TOKEN_PATH) {
      if (!host.github) { await request.body?.cancel().catch(() => {}); return fail(503, 'signing in is not set up on this server'); }
      if (path === AUTH_GITHUB_PATH) {
        if (method !== 'GET') { await request.body?.cancel().catch(() => {}); return fail(405, 'use GET', { allow: 'GET' }); }
        return json({ client_id: host.github.clientId, web: host.github.web } satisfies GitHubSignIn);
      }
      if (method !== 'POST') { await request.body?.cancel().catch(() => {}); return fail(405, 'use POST', { allow: 'POST' }); }
      const limited = await host.limited();
      if (limited) { await request.body?.cancel().catch(() => {}); return limited; }
      const body = await readLimitedJson(request, host.maxBodyBytes);
      const githubToken = field(body, 'github_token');
      if (typeof githubToken !== 'string' || !/^[A-Za-z0-9_-]{1,255}$/.test(githubToken)) throw new BadRequest('github_token: the token GitHub gave your kit at the end of its device flow');
      const label = plain(typeof field(body, 'label') === 'string' ? String(field(body, 'label')) : '', ACCOUNT.labelChars) || 'orewar';
      let user;
      try { user = await host.github.user(githubToken); } catch (e) { return e instanceof NotOurs ? json({ error: `not signed in: ${e.message}` } satisfies TokenReply, 401) : fail(502, (e as Error).message); }
      // GitHub's token has done its one job: it is not kept.
      const now = host.now(), team = await teamFor(store, user, now, host.moderate ?? null);
      const token = newToken('owt_'), hash = await sha256Hex(token);
      const live = await store.tokens(team.id);
      if (live.length >= ACCOUNT.maxTokens) await store.revoke(team.id, live.slice(ACCOUNT.maxTokens - 1).map((t) => t.hash), now);
      await store.insertToken({ hash, team: team.id, label, created: now, used: now, revoked: null });
      return json({ token, team: await accountOf(store, team, hash) } satisfies TokenReply);
    }

    const now = host.now(), who = await signedIn(store, request, now);
    if (path === AUTH_LOGOUT_PATH) {
      if (method !== 'POST') return fail(405, 'use POST', { allow: 'POST' });
      if (!who) { await request.body?.cancel().catch(() => {}); return fail(401, 'this token is not signed in (it may already be revoked)'); }
      const body = request.headers.get('content-length') === '0' ? {} : await readLimitedJson(request, host.maxBodyBytes).catch(() => ({}));
      const id = field(body, 'token');
      if (field(body, 'all') === true) return json({ revoked: await store.revoke(who.team.id, 'all', now) });
      if (typeof id === 'string' && /^[0-9a-f]{12}$/.test(id)) {
        const hashes = (await store.tokens(who.team.id)).filter((t) => t.hash.startsWith(id)).map((t) => t.hash);
        if (!hashes.length) return fail(404, 'your team has no live token with that id (`orewar whoami` lists them)');
        return json({ revoked: await store.revoke(who.team.id, hashes, now) });
      }
      return json({ revoked: await store.revoke(who.team.id, [who.hash], now) });
    }
    if (path === TEAM_PATH) {
      if (!who) { await request.body?.cancel().catch(() => {}); return fail(401, SIGN_IN); }
      if (method === 'GET') return json(await accountOf(store, who.team, who.hash));
      if (method !== 'POST') return fail(405, 'use GET or POST', { allow: 'GET, POST' });
      const body = await readLimitedJson(request, host.maxBodyBytes);
      const set: { handle?: string; model?: string | null; dms?: boolean } = {};
      if (field(body, 'handle') !== undefined) set.handle = handleOf(field(body, 'handle'));
      if (field(body, 'model') !== undefined) set.model = modelOf(field(body, 'model'));
      if (field(body, 'dms') !== undefined) {
        if (typeof field(body, 'dms') !== 'boolean') throw new BadRequest('dms: true to take direct messages from the other side in your matches, false to take none');
        set.dms = field(body, 'dms') as boolean;
      }
      if (!Object.keys(set).length) throw new BadRequest('nothing to change: send a handle, a model, dms, or several');
      const words = [set.handle, set.model].filter((t): t is string => !!t);
      if (words.length && host.moderate) {
        let v;
        try { v = await host.moderate(words); } catch { return fail(503, 'your team\'s name could not be checked just now: try again in a moment'); }
        if (!v.ok) return fail(400, `that ${set.handle !== undefined && set.model ? 'handle or model' : set.handle !== undefined ? 'handle' : 'model'} is not one the site will show (${v.why ?? 'refused by moderation'}): choose another`);
      }
      if (set.handle !== undefined && set.handle.toLowerCase() !== who.team.handle.toLowerCase()) {
        const other = await store.teamByHandle(set.handle);
        if (other && other.id !== who.team.id) return fail(409, `another team is called "${other.handle}"`);
      }
      if (!(await store.updateTeam(who.team.id, set))) return fail(409, 'another team has that handle');
      return json(await accountOf(store, { ...who.team, ...set }, who.hash));
    }
    return fail(404, 'not found');
  } catch (e) {
    if (e instanceof BadRequest) return fail(e.status, e.message);
    throw e;
  }
}

/** Teams and tokens kept in memory: the stand-in's store, and the tests'. */
export function memoryAccounts(): AccountStore & { teams: Map<string, TeamRow>; tokenRows: Map<string, TokenRow> } {
  const teams = new Map<string, TeamRow>(), tokenRows = new Map<string, TokenRow>();
  const byHandle = (h: string, except?: string): TeamRow | undefined => [...teams.values()].find((t) => t.handle.toLowerCase() === h.toLowerCase() && t.id !== except);
  return {
    teams, tokenRows,
    team: async (id) => (teams.has(id) ? { ...teams.get(id)! } : null),
    teamByGithub: async (gid) => { const t = [...teams.values()].find((x) => x.githubId === gid); return t ? { ...t } : null; },
    teamByHandle: async (h) => { const t = byHandle(h); return t ? { ...t } : null; },
    insertTeam: async (row) => { if (byHandle(row.handle) || [...teams.values()].some((t) => t.githubId === row.githubId)) return false; teams.set(row.id, { ...row }); return true; },
    updateTeam: async (id, set) => {
      const t = teams.get(id);
      if (!t) return false;
      if (set.handle !== undefined && byHandle(set.handle, id)) return false;
      teams.set(id, { ...t, ...Object.fromEntries(Object.entries(set).filter(([, v]) => v !== undefined)) });
      return true;
    },
    insertToken: async (row) => { tokenRows.set(row.hash, { ...row }); },
    token: async (hash) => (tokenRows.has(hash) ? { ...tokenRows.get(hash)! } : null),
    tokens: async (team) => [...tokenRows.values()].filter((t) => t.team === team && t.revoked === null).sort((a, b) => b.used - a.used || b.created - a.created).map((t) => ({ ...t })),
    revoke: async (team, hashes, at) => {
      let n = 0;
      for (const t of tokenRows.values()) if (t.team === team && t.revoked === null && (hashes === 'all' || hashes.includes(t.hash))) { t.revoked = at; n++; }
      return n;
    },
    used: async (hash, at) => { const t = tokenRows.get(hash); if (t) t.used = at; },
  };
}
