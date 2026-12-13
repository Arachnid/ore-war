// The runner's HTTP contract, as the Worker and the room use it, and the Worker's own API shapes.
//
// NOTE (unify after merge): the runner service declares the runner's half in `src/server/protocol.ts`, written at
// the same time from docs/superpowers/specs/2026-12-13-m3-hosted.md. The shapes below mirror it. Once both are
// on master, import the runner's types here (type-only; that file has nothing from Node) and delete the copies.

export type Adapter = 'anthropic' | 'openai' | 'scripted';

export interface FactionRequest {
  name: string;
  adapter: Adapter;
  model?: string;
  baseUrl?: string;
  /** Used in memory only; never logged, stored, or written to a replay. */
  apiKey?: string;
  vision?: boolean;
  effort?: string;
}

export interface MatchRequest {
  map: string;
  seed?: number;
  rules?: { tickCap?: number };
  budgets?: Record<string, number>;
  factions: FactionRequest[];
  spendCapUsd?: number;
}

export type Phase = 'prep' | 'running' | 'done' | 'failed';

/** One entry per faction, in faction order. The room keeps it as the runner sent it. */
export interface FactionSpend { name: string; model: string; usage?: unknown; usd: number | null }

/** One Server-Sent Event from the runner's `GET /events`: `id:` is the sequence number (from 1), `event:` the type. */
export interface StatusEvent {
  seq: number; type: 'status'; phase: Phase; tick?: number; tickCap?: number;
  spend?: FactionSpend[]; spendUsd?: number;
  /** With phase `done`. */
  result?: { ticks?: number; ranking?: number[]; places?: number[]; skippedWakeUps?: number; stopped?: string };
  /** With phase `failed`: why, safe to show. */
  message?: string;
}
export interface LinesEvent { seq: number; type: 'lines'; lines: unknown[] }
/** `fatal`: a `failed` status follows. Otherwise a warning; the match goes on. */
export interface ErrorEvent { seq: number; type: 'error'; message?: string; fatal?: boolean }
export type RunnerEvent = StatusEvent | LinesEvent | ErrorEvent;

// ---- The Worker API ----

/** `POST /api/matches` body: a MatchRequest plus `public` (default true: listed in the gallery when finished). */
export type CreateMatchBody = MatchRequest & { public?: boolean };

export interface CreateMatchResponse { id: string; watchUrl: string; stopToken: string }

export type MatchStatus = 'starting' | 'prep' | 'running' | 'done' | 'failed';

export interface MatchFaction { name: string; adapter: Adapter; model: string | null; /** 0 best; shared by factions that drew. */ place: number | null }

/** `GET /api/matches/:id`, and one entry of the gallery. */
export interface MatchInfo {
  id: string;
  status: MatchStatus;
  created: number;            // ms since the epoch
  finished: number | null;
  map: string;
  seed: number;
  ticks: number;              // ticks run so far; the final count once finished
  tickCap: number | null;
  factions: MatchFaction[];
  spend: FactionSpend[] | null; // as the runner last reported it
  public: boolean;
  replayUrl: string | null;   // set while live (proxied) and when a replay was saved
  error: string | null;
}

/** `running`: on the first page only, the public matches in progress. */
export interface GalleryResponse { matches: MatchInfo[]; cursor: string | null; running?: MatchInfo[] }

/** Sent on the live WebSocket in place of history the room no longer has: the next `lines` event the watcher gets is
 *  number `from`, and its first line is line `line` of the replay (counting from 0). The lines before it are in the
 *  replay so far, at `replayUrl`. It has no `seq` of its own. See cloud/README.md, "Late joiners". */
export interface GapMessage { type: 'gap'; from: number; line: number; replayUrl: string }

export interface ApiError { error: string }
