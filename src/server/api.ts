// The hosted app's API: what the Worker (cloud/) and its local stand-in (scripts/dev-hosted.ts) serve under /api,
// and what the app pages and the viewer's live mode expect. Types and constants only, with nothing from Node or
// Workers, like protocol.ts beside it, so every side imports this file and there is one description of the wire.
import type { AdapterName, ErrorReply, FactionSpend, MatchRequest, RunnerEvent } from './protocol';

/** `POST /api/matches` body: a MatchRequest plus `public` (default true: listed in the gallery when finished). */
export type CreateMatchBody = MatchRequest & { public?: boolean };
/** `POST /api/matches` answers 201 with this. The stop token is shown this once. */
export interface CreateMatchResponse { id: string; /** `/m/<id>` */ watchUrl: string; stopToken: string }

/** `starting`: created, the runner not yet begun. Then the runner's phases. */
export type MatchStatus = 'starting' | 'prep' | 'running' | 'done' | 'failed';

export interface MatchFaction {
  name: string; adapter: AdapterName;
  /** `scripted` for a scripted faction once the match has begun; null before. */
  model: string | null;
  /** 0 best, as in the runner's result; shared by factions that drew. Null until the match is done. */
  place: number | null;
}

/** `GET /api/matches/:id`, and one entry of the gallery. */
export interface MatchInfo {
  id: string;
  status: MatchStatus;
  /** Milliseconds since 1970. */
  created: number;
  finished: number | null;
  map: string;
  seed: number;
  /** Ticks run so far; the final count once finished. */
  ticks: number;
  tickCap: number | null;
  factions: MatchFaction[];
  /** As the runner last reported it, one entry per faction; null before its first report. */
  spend: FactionSpend[] | null;
  public: boolean;
  /** Counts towards the model ratings (ratings.ts); while the match is live, whether it still can. */
  rated: boolean;
  /** Set while the match is live (the replay so far) and once a replay is saved. */
  replayUrl: string | null;
  /** Why a failed match failed. */
  error: string | null;
}

/** `GET /api/matches?cursor=`: finished public matches, newest first; `cursor` is null on the last page.
 *  `running`: on the first page only, the public matches in progress. */
export interface GalleryPage { matches: MatchInfo[]; cursor: string | null; running?: MatchInfo[] }

/** Sent on the live socket in place of history the server no longer holds: the next `lines` event the watcher gets
 *  is number `from`, and its first line is line `line` of the replay (counting from 0). The lines before it are in
 *  the replay so far, at `replayUrl`. It has no `seq` of its own. */
export interface GapMessage { type: 'gap'; from: number; line: number; replayUrl: string }

/** One text message on `GET /api/matches/:id/live?from=<n>` (a WebSocket): the runner's events from sequence number
 *  `n` on (the first one wanted; default: all the server holds), as JSON, then live ones as they happen. Only the
 *  latest `status` is kept for late joiners. The socket closes after the last `status` (done or failed). Once the
 *  server has let go of a finished match's events the request is answered 410 instead: load the replay. */
export type LiveMessage = RunnerEvent | GapMessage;

/** `POST /api/matches/:id/stop` with `Authorization: Bearer <stopToken>` answers 202 with this. */
export interface StopReply { ok: true }
export type ApiError = ErrorReply;

export const watchPath = (id: string): string => `/m/${id}`;
export const matchPath = (id: string): string => `/api/matches/${id}`;
export const replayPath = (id: string): string => `/api/matches/${id}/replay`;

/** Spend caps for hosted matches, in dollars: what a request without one gets, and the most one may ask for.
 *  (The Worker's vars can change them; these are its defaults and what the setup form assumes.) */
export const SPEND_CAPS = { defaultUsd: 5, maxUsd: 50 } as const;
