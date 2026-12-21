// The challenge API: its addresses, over the rules in challenge.ts. The Worker serves it with its rows in D1
// (challenge-store.ts), the local stand-in (scripts/dev-hosted.ts) with its rows in memory; nothing from Workers is
// used here, so both run this file.
//
//   POST /api/challenges                 make one, as a signed-in team: { invite? } -> 201 { code, url, token, expires, name }
//   GET  /api/challenges/:code           how it stands (ChallengeInfo): open to whoever has the link
//   POST /api/challenges/:code/accept    another signed-in team takes it up -> { code, token, expires, name }
//   POST /api/challenges/:code/withdraw  its challenger takes it back while nobody has accepted it
//   GET  /api/challenges/:code/view      a team's own viewer: what its side knows, with its view key as a Bearer
//                                        (challenge.ts challengeView; the key is the kit's `orewar view`)
//   *    /api/challenges/:code/door/...  a team's `orewar` commands, with its token as a Bearer: answered by the
//                                        challenge before the match, and by the match's door once it has begun
//
// Making, accepting and withdrawing take a team token (cloud/src/accounts.ts: `orewar login`) as a Bearer; the token a
// challenge answers is its seat's, for the door, and is the kit's to keep until the match is over.
//
// CHALLENGES=open switches them on (off unless set: a team's match holds a runner for up to three hours).
// CHALLENGE_INVITE, a secret, is asked of whoever makes one when it is set, for an invite-only trial; accepting needs
// only the link.
import { CHALLENGES_PATH, type ApiError } from '../../src/server/api';
import type { FactionRequest } from '../../src/server/protocol';
import { SIGN_IN, signedIn, type AccountStore } from './accounts';
import { outdated } from './kit-version';
import { acceptChallenge, challengeDoor, challengeInfo, challengeView, createChallenge, withdrawChallenge, type ChallengeDeps, type ChallengeStore, type StartedMatch } from './challenge';
import { readLimitedJson } from './validate';

export interface ChallengeVars {
  /** `open`: challenges can be made. Anything else, or unset: they cannot (the API answers 503). */
  CHALLENGES?: string;
  /** When set, making a challenge needs this as `invite`. A secret. */
  CHALLENGE_INVITE?: string;
}

/** What a server lends the challenge API: where its rows are kept, and its own ways to start a match, reach a runner,
 *  read a match and hold a caller to the rate limit (null when the caller is within it). */
export interface ChallengeHost {
  store: ChallengeStore;
  /** The teams: who is signed in. */
  accounts: AccountStore;
  start(factions: FactionRequest[], map: string): Promise<StartedMatch>;
  door(matchId: string, request: Request): Promise<Response>;
  match: ChallengeDeps['match'];
  /** Where a match's runner reads a team's programs (team-repo.ts teamRepoUrl); null on a server with no repositories. */
  repo: ChallengeDeps['repo'];
  limited(): Promise<Response | null>;
  maxBodyBytes: number;
  /** The time. Default: the clock's. */
  now?: () => number;
}

const json = (body: unknown, status = 200): Response => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const fail = (status: number, error: string, headers: Record<string, string> = {}): Response => Response.json({ error } satisfies ApiError, { status, headers: { 'cache-control': 'no-store', ...headers } });

/** Compares two strings without the time taken depending on where they differ. */
function sameText(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let differ = x.length ^ y.length;
  for (let i = 0; i < x.length; i++) differ |= x[i] ^ (y[i % (y.length || 1)] ?? 0);
  return differ === 0;
}

/** The challenge rules' view of a server (challenge.ts), from what the server lends. */
export const depsOf = (host: ChallengeHost): ChallengeDeps => ({ store: host.store, now: host.now ?? (() => Date.now()), start: host.start, door: host.door, match: host.match, repo: host.repo, model: async (team) => (await host.accounts.team(team))?.model ?? null });

export async function challengesApi(request: Request, vars: ChallengeVars, path: string, host: ChallengeHost): Promise<Response> {
  const stale = outdated(request);
  if (stale) { await request.body?.cancel().catch(() => {}); return stale; }
  const method = request.method;
  const deps = depsOf(host);
  const open = vars.CHALLENGES === 'open';
  if (path === CHALLENGES_PATH) {
    if (method !== 'POST') return fail(405, 'make a challenge with POST', { allow: 'POST' });
    if (!open) { await request.body?.cancel().catch(() => {}); return fail(503, 'challenges are not open on this server'); }
    const who = await signedIn(host.accounts, request, deps.now());
    if (!who) { await request.body?.cancel().catch(() => {}); return fail(401, SIGN_IN); }
    const body = request.headers.get('content-length') === '0' ? {} : await readLimitedJson(request, host.maxBodyBytes);
    if (vars.CHALLENGE_INVITE) {
      const invite = typeof body === 'object' && body !== null ? (body as { invite?: unknown }).invite : undefined;
      if (typeof invite !== 'string' || !sameText(invite, vars.CHALLENGE_INVITE)) return fail(403, 'challenges are by invitation for now: making one needs an invite code (`orewar challenge --invite <code>`)');
    }
    const limited = await host.limited();
    if (limited) return limited;
    const made = await createChallenge(deps, who.team);
    return made instanceof Response ? made : json(made, 201);
  }
  const m = /^\/api\/challenges\/([^/]+)(\/accept|\/withdraw|\/view|\/door\/[a-z]+)?$/.exec(path);
  if (!m) return fail(404, 'not found');
  const [, code, rest] = m;
  if (rest === undefined) {
    if (method !== 'GET') return fail(405, 'method not allowed', { allow: 'GET' });
    const info = await challengeInfo(deps, code);
    return info ? json(info) : fail(404, 'no such challenge');
  }
  if (rest === '/accept' || rest === '/withdraw') {
    await request.body?.cancel().catch(() => {});
    if (method !== 'POST') return fail(405, `${rest.slice(1)} a challenge with POST`, { allow: 'POST' });
    const who = await signedIn(host.accounts, request, deps.now());
    if (!who) return fail(401, SIGN_IN);
    if (rest === '/withdraw') return withdrawChallenge(deps, code, who.team);
    if (!open) return fail(503, 'challenges are not open on this server');
    const answer = await acceptChallenge(deps, code, who.team);
    return answer instanceof Response ? answer : json(answer);
  }
  if (rest === '/view') {
    if (method !== 'GET') return fail(405, 'method not allowed', { allow: 'GET' });
    return challengeView(deps, code, (request.headers.get('authorization') ?? '').replace(/^Bearer /, ''), new URL(request.url).searchParams, request.signal);
  }
  if (method !== 'GET' && method !== 'POST') return fail(405, 'method not allowed', { allow: 'GET, POST' });
  const token = (request.headers.get('authorization') ?? '').replace(/^Bearer /, '');
  return challengeDoor(deps, code, token, rest.slice('/door'.length), request);
}
