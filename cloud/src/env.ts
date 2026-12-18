// Bindings and settings. Every limit is a var in wrangler.jsonc so the owner can change it without a code change;
// limits.ts reads them.
import type { CommentaryJob } from './afterword';
import type { AiEnv } from './ai';
import type { DevBoxEnv } from './devbox';
import type { AccessVars } from './admin';
import type { EndpointsEnv } from './endpoints';
import type { ChallengeVars } from './challenges';
import type { LimitVars } from './limits';
import type { MatchRoom } from './room';
import type { Studio } from './studio';
import type { RenderJob } from './renders';

export { limitsOf, type Limits } from './limits';

export interface Env extends LimitVars, AiEnv, AccessVars, EndpointsEnv, DevBoxEnv, ChallengeVars {
  DB: D1Database;
  REPLAYS: R2Bucket;
  ROOM: DurableObjectNamespace<MatchRoom>;
  /** The runner Container's Durable Object namespace (a fake runner in tests). */
  RUNNER: DurableObjectNamespace;
  /** Commentaries on finished matches, one object per match (afterword.ts). */
  JOBS: DurableObjectNamespace<CommentaryJob>;
  /** Voicing a commentary's lines, one object per match (studio.ts). */
  STUDIO: DurableObjectNamespace<Studio>;
  /** The render service's Container, one per video being made (renderer.ts; a fake in tests). */
  RENDERER: DurableObjectNamespace;
  /** The render queue: videos to make, taken a free renderer at a time (renders.ts). */
  RENDERS: Queue<RenderJob>;
  ASSETS?: Fetcher;

  /** The GitHub OAuth app teams sign in with (`orewar login`), with its device flow switched on. Its client id is all
   *  the device flow needs: there is no secret. Unset: signing in is off, and so are challenges. */
  GITHUB_CLIENT_ID?: string;
  /** Mixed into the hash of a creator's address. Set it as a secret in production. */
  IP_HASH_SALT?: string;
  /** The asset served for `/m/:id` (the viewer) and for `/` (the standings). */
  WATCH_PAGE?: string;
  HOME_PAGE?: string;
  /** The site's own address (`https://orewars.ai`): requests to its workers.dev address or `www.` are sent there. */
  CANONICAL_ORIGIN?: string;
}
