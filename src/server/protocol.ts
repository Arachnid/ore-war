// The runner service's wire contract: what POST /match takes and what GET /events sends.
// Types and constants only, with nothing from Node, so the Worker and the viewer can import this file.
import type { Budgets } from '../config';
import type { Usage } from '../harness/spend';
import type { ReplayLine } from '../replay/format';

/** `gateway`: a model, called through the server's AI Gateway. `scripted`: the built-in baseline. */
export type AdapterName = 'gateway' | 'scripted';

export interface FactionRequest {
  name: string;
  adapter: AdapterName;
  /** The model's name in Cloudflare's catalogue ("anthropic/claude-opus-5.5"), or "custom-{slug}/{model}". */
  model?: string;
  vision?: boolean; effort?: string;
}
export interface MatchRequest {
  /** Name of a map in maps/, with or without ".json". */
  map: string;
  seed?: number;
  /** Only whitelisted rule overrides. */
  rules?: { tickCap?: number };
  /** Clamped to the server's maxima. */
  budgets?: Partial<Budgets>;
  factions: FactionRequest[];
  /** The match stops at the next wake-up once list-price spend passes this. */
  spendCapUsd?: number;
}

/** `idle` is the runner before any match; it is reported by /health only, never in an event. */
export type Phase = 'idle' | 'prep' | 'running' | 'done' | 'failed';
/** Why a match ended at a wake-up before the rules ended it. Also written to the replay's end line. */
export type StopReason = 'stop-requested' | 'spend-cap';

export interface FactionSpend {
  name: string; model: string;
  /** Tokens so far, prep included. */
  usage: Usage;
  /** List-price cost so far, prep included. 0 for a scripted faction; null when the model has no known price. */
  usd: number | null;
}
export interface MatchSummary {
  ticks: number;
  /** Faction numbers, best first. */
  ranking: number[];
  /** Each faction's place, 0 best; factions that drew share one. */
  places: number[];
  /** Wake-ups lost to failed model calls. */
  skippedWakeUps: number;
  stopped?: StopReason;
}

/** Sent at every change of phase and after every wake-up. */
export interface StatusEvent {
  seq: number; type: 'status';
  phase: Exclude<Phase, 'idle'>;
  /** Ticks run so far. */
  tick: number; tickCap: number;
  /** One entry per faction, in faction order. */
  spend: FactionSpend[];
  /** Sum of the known costs. */
  spendUsd: number;
  /** With phase `done`. */
  result?: MatchSummary;
  /** With phase `failed`: why, safe to show. */
  message?: string;
}
/** A batch of replay lines, in file order. All the batches in order, one line each, are the replay file. */
export interface LinesEvent { seq: number; type: 'lines'; lines: ReplayLine[] }
/** `fatal`: the match has failed and a `failed` status follows. Otherwise a warning; the match goes on. */
export interface ErrorEvent { seq: number; type: 'error'; message: string; fatal: boolean }
export type RunnerEvent = StatusEvent | LinesEvent | ErrorEvent;

export interface MatchAccepted { id: string }
export interface HealthReply { ok: true; phase: Phase; id: string | null; tick: number }
/** Every 4xx and 5xx answer. */
export interface ErrorReply { error: string }

export const LIMITS = {
  /** Highest tick cap a request may ask for; the lowest is one wake interval. */
  tickCap: 9000,
  /** Largest request body, in bytes. */
  bodyBytes: 64 * 1024,
  /** What `budgets` is clamped to. The per-wake numbers are the command line's defaults. */
  budgets: { toolCallsPerWake: 12, outputTokensPerWake: 12_000, maxTokensPerCall: 6_000, contextTokens: 1_000_000 } satisfies Budgets,
  /** Ticks per `lines` event at most, and about how many bytes of JSON (one line alone may be bigger). */
  batchTicks: 10, batchBytes: 256 * 1024,
} as const;
