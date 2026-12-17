// The challenge API: its addresses, over the rules in challenge.ts. The Worker serves it with its rows in D1
// (challenge-store.ts), the local stand-in (scripts/dev-hosted.ts) with its rows in memory; nothing from Workers is
// used here, so both run this file.
//
//   POST /api/challenges                 make one: { name, invite? } -> 201 { code, url, token, expires }
//   GET  /api/challenges/:code           how it stands (ChallengeInfo): open to whoever has the link
//   POST /api/challenges/:code/accept    the other team takes it up: { name } -> { code, token, expires }
//   GET  /api/challenges/:code/view      a team's own viewer: what its side knows, with its view key as a Bearer
//                                        (challenge.ts challengeView; the key is the kit's `orewar view`)
//   *    /api/challenges/:code/door/...  a team's `orewar` commands, with its token as a Bearer: answered by the
//                                        challenge before the match, and by the match's door once it has begun
//
// CHALLENGES=open switches them on (off unless set: a team's match holds a runner for up to three hours).
// CHALLENGE_INVITE, a secret, is asked of whoever makes one when it is set, for an invite-only trial; accepting needs
// only the link.
import { CHALLENGES_PATH, type ApiError } from '../../src/server/api';
import type { FactionRequest } from '../../src/server/protocol';
import { acceptChallenge, challengeDoor, challengeInfo, challengeView, createChallenge, type ChallengeDeps, type ChallengeStore, type StartedMatch } from './challenge';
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
  start(factions: FactionRequest[], map: string): Promise<StartedMatch>;
  door(matchId: string, request: Request): Promise<Response>;
  match: ChallengeDeps['match'];
  limited(): Promise<Response | null>;
  maxBodyBytes: number;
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

export async function challengesApi(request: Request, vars: ChallengeVars, path: string, host: ChallengeHost): Promise<Response> {
  const method = request.method;
  const deps: ChallengeDeps = { store: host.store, now: () => Date.now(), start: host.start, door: host.door, match: host.match };
  const open = vars.CHALLENGES === 'open';
  if (path === CHALLENGES_PATH) {
    if (method !== 'POST') return fail(405, 'make a challenge with POST', { allow: 'POST' });
    if (!open) { await request.body?.cancel().catch(() => {}); return fail(503, 'challenges are not open on this server'); }
    const body = await readLimitedJson(request, host.maxBodyBytes);
    if (vars.CHALLENGE_INVITE) {
      const invite = typeof body === 'object' && body !== null ? (body as { invite?: unknown }).invite : undefined;
      if (typeof invite !== 'string' || !sameText(invite, vars.CHALLENGE_INVITE)) return fail(403, 'challenges are by invitation for now: making one needs an invite code (`orewar challenge --invite <code>`)');
    }
    const limited = await host.limited();
    if (limited) return limited;
    return json(await createChallenge(deps, body), 201);
  }
  const m = /^\/api\/challenges\/([^/]+)(\/accept|\/view|\/door\/[a-z]+)?$/.exec(path);
  if (!m) return fail(404, 'not found');
  const [, code, rest] = m;
  if (rest === undefined) {
    if (method !== 'GET') return fail(405, 'method not allowed', { allow: 'GET' });
    const info = await challengeInfo(deps, code);
    return info ? json(info) : fail(404, 'no such challenge');
  }
  if (rest === '/accept') {
    if (method !== 'POST') return fail(405, 'accept a challenge with POST', { allow: 'POST' });
    const answer = await acceptChallenge(deps, code, await readLimitedJson(request, host.maxBodyBytes));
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
