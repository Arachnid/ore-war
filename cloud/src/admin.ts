// Who may do what costs money or changes the standings. Models are paid for from the account's AI Gateway credits, so
// a match with a model faction or a commentary is the admin's to start; a match of scripted factions is free and open.
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { MatchRequest } from '../../src/server/protocol';

export const spendsCredits = (match: Pick<MatchRequest, 'factions' | 'commentary'>): boolean =>
  match.factions.some((f) => f.adapter !== 'scripted') || !!match.commentary;

export interface Refusal { status: number; error: string }

// ---- The admin: Cloudflare Access ----
// The admin pages and /api/admin sit behind a Cloudflare Access application (Zero Trust). Access signs the visitor in
// and adds a signed token to each request it lets through; the Worker checks that token itself, so a request that
// reached the Worker some other way is still refused.

/** The two settings the check needs: the team's address (`https://<team>.cloudflareaccess.com`) and the
 *  application's audience tag. Plain vars, not secrets. */
export interface AccessVars { ACCESS_TEAM_DOMAIN?: string; ACCESS_AUD?: string }

// One key set per team address, so the keys are fetched once and reused; jose fetches again when a token names a key it does not have.
const keySets = new Map<string, JWTVerifyGetKey>();

/** Who the admin is (their email, or the token's subject for a service token), or why the request is refused:
 *  403 on a server with Access not set up, 401 without a valid token for this application. */
export async function accessGate(request: Request, env: AccessVars): Promise<{ email: string } | Refusal> {
  const team = env.ACCESS_TEAM_DOMAIN?.replace(/\/+$/, ''), audience = env.ACCESS_AUD;
  if (!team || !audience || !/^https:\/\/[a-z0-9.-]+$/.test(team)) return { status: 403, error: 'the admin interface is switched off on this server (Cloudflare Access is not set up)' };
  const token = request.headers.get('cf-access-jwt-assertion');
  if (!token) return { status: 401, error: 'sign in through Cloudflare Access to use the admin interface' };
  let keys = keySets.get(team);
  if (!keys) keySets.set(team, keys = createRemoteJWKSet(new URL(`${team}/cdn-cgi/access/certs`)));
  try {
    // Signature, issuer, audience and the token's times are all checked here; the key comes only from the team's own address.
    const { payload } = await jwtVerify(token, keys, { issuer: team, audience, algorithms: ['RS256'] });
    const email = typeof payload.email === 'string' && payload.email ? payload.email : typeof payload.common_name === 'string' && payload.common_name ? payload.common_name : String(payload.sub ?? '');
    return { email };
  } catch {
    return { status: 401, error: 'the Cloudflare Access sign-in is not valid for the admin interface; sign in again' };
  }
}
