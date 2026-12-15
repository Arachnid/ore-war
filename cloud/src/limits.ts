// The Worker's limits and their defaults. Nothing from Workers here, so the local stand-in (scripts/dev-hosted.ts)
// applies the same ones.
import { SPEND_CAPS } from '../../src/server/api';
import { LIMITS } from '../../src/server/protocol';

/** The vars in wrangler.jsonc that set the limits; each is optional. */
export interface LimitVars {
  MAX_CONCURRENT_MATCHES?: string;
  MAX_TICK_CAP?: string;
  WALL_CLOCK_LIMIT_S?: string;
  STOP_GRACE_S?: string;
  DEFAULT_SPEND_CAP_USD?: string;
  MAX_SPEND_CAP_USD?: string;
  MAX_COMMENTARY_USD?: string;
  MAX_BODY_BYTES?: string;
  MAX_FACTIONS?: string;
  RATE_LIMIT_MAX?: string;
  RATE_LIMIT_WINDOW_S?: string;
  ROOM_BUFFER_MAX_BYTES?: string;
  WATCHDOG_S?: string;
  RUNNER_RETRIES?: string;
  RUNNER_RETRY_MS?: string;
  LIVE_TAIL_S?: string;
}

export interface Limits {
  maxConcurrent: number;
  maxTickCap: number;
  wallClockMs: number;
  stopGraceMs: number;
  defaultSpendCapUsd: number;
  maxSpendCapUsd: number;
  maxCommentaryUsd: number;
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

export function limitsOf(env: LimitVars = {}): Limits {
  return {
    maxConcurrent: num(env.MAX_CONCURRENT_MATCHES, 4),
    maxTickCap: Math.min(num(env.MAX_TICK_CAP, LIMITS.tickCap), LIMITS.tickCap), // the runner's ceiling; a var can only lower it
    wallClockMs: num(env.WALL_CLOCK_LIMIT_S, 10800) * 1000,
    stopGraceMs: num(env.STOP_GRACE_S, 180) * 1000,
    defaultSpendCapUsd: num(env.DEFAULT_SPEND_CAP_USD, SPEND_CAPS.defaultUsd),
    maxSpendCapUsd: num(env.MAX_SPEND_CAP_USD, SPEND_CAPS.maxUsd),
    maxCommentaryUsd: Math.min(num(env.MAX_COMMENTARY_USD, LIMITS.commentary.max.maxUsd), LIMITS.commentary.max.maxUsd), // the runner's ceiling; a var can only lower it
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
