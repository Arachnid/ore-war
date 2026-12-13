// Who may start a match that spends money. Models are paid for from the account's AI Gateway credits, so a match
// with a model faction or a commentary needs the server's access code; a match of scripted factions is free and open.
import type { MatchRequest } from '../../src/server/protocol';

export const spendsCredits = (match: Pick<MatchRequest, 'factions' | 'commentary'>): boolean =>
  match.factions.some((f) => f.adapter !== 'scripted') || !!match.commentary;

/** Compares without stopping at the first difference, so the time taken says nothing about where it is. */
function same(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1));
  return diff === 0;
}

export interface Refusal { status: number; error: string }
/** Null when the request carries the server's access code: what every /api/admin call must pass. With no code set
 *  on the server everyone is refused: an unset secret must not mean an open admin API. */
export function adminGate(authorization: string | null, code: string | undefined): Refusal | null {
  if (!code) return { status: 403, error: 'this server has no access code set' };
  const given = /^Bearer\s+(\S{1,200})$/.exec(authorization ?? '')?.[1] ?? '';
  if (!given) return { status: 401, error: 'the access code is needed' };
  return same(given, code) ? null : { status: 401, error: 'the access code is wrong' };
}
/** Null when the match may start. `code` is the server's access code; `strict` refuses model matches when none is set
 *  (the deployed Worker), where the local stand-in lets them through. */
export function modelGate(match: Pick<MatchRequest, 'factions' | 'commentary'>, authorization: string | null, code: string | undefined, strict: boolean): Refusal | null {
  if (!spendsCredits(match)) return null;
  if (!code) return strict ? { status: 403, error: 'matches with a model are switched off on this server (no access code is set); scripted factions can still play' } : null;
  const given = /^Bearer\s+(\S{1,200})$/.exec(authorization ?? '')?.[1] ?? '';
  if (!given) return { status: 401, error: 'a match with a model or a commentary spends this server\'s AI credits, so it needs the access code' };
  return same(given, code) ? null : { status: 401, error: 'the access code is wrong' };
}
