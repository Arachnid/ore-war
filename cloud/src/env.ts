// Bindings and settings. Every limit is a var in wrangler.jsonc so the owner can change it without a code change;
// limits.ts reads them.
import type { AiEnv } from './ai';
import type { AccessVars } from './admin';
import type { EndpointsEnv } from './endpoints';
import type { LimitVars } from './limits';
import type { MatchRoom } from './room';

export { limitsOf, type Limits } from './limits';

export interface Env extends LimitVars, AiEnv, AccessVars, EndpointsEnv {
  DB: D1Database;
  REPLAYS: R2Bucket;
  ROOM: DurableObjectNamespace<MatchRoom>;
  /** The runner Container's Durable Object namespace (a fake runner in tests). */
  RUNNER: DurableObjectNamespace;
  ASSETS?: Fetcher;

  /** The access code, a secret. A request that sends it (`Authorization: Bearer <code>`) may do what only the owner
   *  may: start a match that spends AI credits (a model faction, a commentary), and add or remove a rated series.
   *  Not set: both are refused. */
  ADMIN_TOKEN?: string;
  /** Mixed into the hash of a creator's address. Set it as a secret in production. */
  IP_HASH_SALT?: string;
  /** The asset served for `/m/:id` (the viewer) and for `/` (the standings). */
  WATCH_PAGE?: string;
  HOME_PAGE?: string;
}
