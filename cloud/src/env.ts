// Bindings and settings. Every limit is a var in wrangler.jsonc so the owner can change it without a code change.
import type { MatchRoom } from './room';

export interface Env {
  DB: D1Database;
  REPLAYS: R2Bucket;
  ROOM: DurableObjectNamespace<MatchRoom>;
  /** The runner Container's Durable Object namespace (a fake runner in tests). */
  RUNNER: DurableObjectNamespace;
  ASSETS?: Fetcher;

  MAX_CONCURRENT_MATCHES?: string;
  MAX_TICK_CAP?: string;
  WALL_CLOCK_LIMIT_S?: string;
  STOP_GRACE_S?: string;
  DEFAULT_SPEND_CAP_USD?: string;
  MAX_SPEND_CAP_USD?: string;
  MAX_BODY_BYTES?: string;
  MAX_FACTIONS?: string;
  RATE_LIMIT_MAX?: string;
  RATE_LIMIT_WINDOW_S?: string;
  ROOM_BUFFER_MAX_BYTES?: string;
  WATCHDOG_S?: string;
  RUNNER_RETRIES?: string;
  RUNNER_RETRY_MS?: string;
  LIVE_TAIL_S?: string;
  /** Mixed into the hash of a creator's address. Set it as a secret in production. */
  IP_HASH_SALT?: string;
  /** The asset served for `/m/:id` (the viewer) and for `/` (the gallery). */
  WATCH_PAGE?: string;
  HOME_PAGE?: string;
}

export interface Limits {
  maxConcurrent: number;
  maxTickCap: number;
  wallClockMs: number;
  stopGraceMs: number;
  defaultSpendCapUsd: number;
  maxSpendCapUsd: number;
  maxBodyBytes: number;
  maxFactions: number;
  rateMax: number;
  rateWindowMs: number;
  bufferMaxBytes: number;
  watchdogMs: number;
  runnerRetries: number;
  runnerRetryMs: number;
  liveTailMs: number;
}

function num(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return value !== undefined && value !== '' && Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function limitsOf(env: Env): Limits {
  return {
    maxConcurrent: num(env.MAX_CONCURRENT_MATCHES, 4),
    maxTickCap: Math.min(num(env.MAX_TICK_CAP, 9000), 9000), // the spec's ceiling; a var can only lower it
    wallClockMs: num(env.WALL_CLOCK_LIMIT_S, 5400) * 1000,
    stopGraceMs: num(env.STOP_GRACE_S, 180) * 1000,
    defaultSpendCapUsd: num(env.DEFAULT_SPEND_CAP_USD, 5),
    maxSpendCapUsd: num(env.MAX_SPEND_CAP_USD, 50),
    maxBodyBytes: num(env.MAX_BODY_BYTES, 16384),
    maxFactions: num(env.MAX_FACTIONS, 8),
    rateMax: num(env.RATE_LIMIT_MAX, 6),
    rateWindowMs: num(env.RATE_LIMIT_WINDOW_S, 3600) * 1000,
    bufferMaxBytes: num(env.ROOM_BUFFER_MAX_BYTES, 256 * 1024 * 1024),
    watchdogMs: num(env.WATCHDOG_S, 20) * 1000,
    runnerRetries: num(env.RUNNER_RETRIES, 5),
    runnerRetryMs: num(env.RUNNER_RETRY_MS, 2000),
    liveTailMs: num(env.LIVE_TAIL_S, 600) * 1000,
  };
}
