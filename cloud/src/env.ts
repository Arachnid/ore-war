// Bindings and settings. Every limit is a var in wrangler.jsonc so the owner can change it without a code change;
// limits.ts reads them.
import type { LimitVars } from './limits';
import type { MatchRoom } from './room';

export { limitsOf, type Limits } from './limits';

export interface Env extends LimitVars {
  DB: D1Database;
  REPLAYS: R2Bucket;
  ROOM: DurableObjectNamespace<MatchRoom>;
  /** The runner Container's Durable Object namespace (a fake runner in tests). */
  RUNNER: DurableObjectNamespace;
  ASSETS?: Fetcher;

  /** The owner's secret. A request that sends it (`Authorization: Bearer <token>`) may do what only the owner may:
   *  add or remove a rated series. Unset, nobody can. */
  ADMIN_TOKEN?: string;
  /** Mixed into the hash of a creator's address. Set it as a secret in production. */
  IP_HASH_SALT?: string;
  /** The asset served for `/m/:id` (the viewer) and for `/` (the standings). */
  WATCH_PAGE?: string;
  HOME_PAGE?: string;
}
