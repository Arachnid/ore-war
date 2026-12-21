// The runner service's wire contract: what POST /match takes and what GET /events sends.
// Types and constants only, with nothing from Node, so the Worker and the viewer can import this file.
import type { Budgets, CommentaryBudgets } from '../config';
import type { Form, TournamentContext } from '../commentary/form';
import type { ArenaContext } from '../commentary/scouting';
import type { AgentActivity } from '../harness/live';
import type { PrepFile } from '../harness/prep-file';
import type { Usage } from '../harness/spend';
import type { ReplayLine } from '../replay/format';

/** `gateway`: a model, called through the server's AI Gateway. `scripted`: the built-in baseline. `devbox`: an agent
 *  in its own dev box (OpenCode), playing through the `orewar` command line. `team`: a person and the agent they
 *  bring, playing from their own machine through the same command line (`orewar wait`; src/harness/team.ts). */
export type AdapterName = 'gateway' | 'scripted' | 'devbox' | 'team';
/** The faction model of a team's side, in the replay and wherever a model is named: a team's model is its own
 *  business, and the game sees only the team. */
export const TEAM = 'team';
/** A team's faction: the token its `orewar` commands reach the door with, as the hosted app passes them on (a hash
 *  of the team's own token, which never comes here). Filled in by the hosted app, never by a caller. */
/** A team faction: the token its `orewar` commands carry (the hash of its seat's, as the hosted app keeps it), and
 *  `dms: false` when it takes no direct messages from the other side (`orewar team --dms off`). `repo`: where the
 *  runner reads its programs, `?commit=&path=`: only what is committed on the match's branch of the team's own
 *  repository can play (cloud/src/team-repo.ts). `model`: the model it says it plays with, or null for none, for its
 *  first report to ask whether that is still so; absent when not known. */
export interface TeamRef { token: string; repo: string; model?: string | null; dms?: false }
/** Where a dev-box faction's harness is, the token its `orewar` commands carry, and its setup (read from the
 *  player's repository at the commit it starts from). Filled in by the hosted app, never by a caller. */
export interface DevBoxRef {
  url: string; token: string; setup: BoxSetup; directory?: string;
  /** The branch the box has checked out for this match. Named to the agent when the match is over, in its debrief. */
  branch?: string;
  /** Where the box's model calls are counted as the hosted app makes them (a GET answering a Usage). */
  meter?: string;
  /** Where the runner reads the player's repository: GET <repo>?commit=<id>&path=<path> answers the file at that
   *  commit, once the commit is on the match's branch. With it, designs are saved from the repository only. */
  repo?: string;
  /** The commit of main the setup was read from. */
  commit?: string;
  /** A new player: before its first match it gets a setup turn (its prep), after which the runner reads its setup
   *  again, at the head of its match branch, from `head`. */
  firstMatch?: boolean;
  /** A returning player: the newest release (src/harness/releases.ts) it has seen. Behind AGENT_VERSION, it gets an
   *  update turn before the match with the release notes since, after which its setup is read again from `head`. */
  seenVersion?: number;
  /** GET answers { commit, setup }: the match branch's head and the setup in it. */
  head?: string;
  /** POST restarts the box, when its OpenCode stops answering health checks during a turn. */
  restart?: string;
  /** A returning player whose last match was void, so had no debrief: that match's branch, whose work was never
   *  merged into main. It is told so before this match, which starts from main. */
  strandedBranch?: string;
}
/** A setup as a repository holds it. (A prep file's transcript is never in one; leaving it out of the type keeps this
 *  request serialisable for Durable Object calls.) */
export type BoxSetup = Omit<PrepFile, 'transcript'>;

export interface FactionRequest {
  name: string;
  adapter: AdapterName;
  /** The model's name in Cloudflare's catalogue ("anthropic/claude-opus-5.5"), or "custom-{slug}/{model}". */
  model?: string;
  vision?: boolean; effort?: string;
  /** Only for adapter "devbox". */
  box?: DevBoxRef;
  /** Only for adapter "team". */
  team?: TeamRef;
}
/** The commentator for a match: a model called through the gateway, as a faction's is, with what it may use. */
export interface CommentaryRequest {
  /** Its name in Cloudflare's catalogue. */
  model: string;
  effort?: string;
  /** What the session may use. Left out: LIMITS.commentary.defaults. Each is clamped to LIMITS.commentary.max. */
  budgets?: Partial<CommentaryCaps>;
  /** Each contestant's history, for the writers' room. Set by the site from its own records, never taken from a request. */
  form?: Form[];
  /** For a tournament game: which tournament, which game, and the contestants' records in it. Set by the site, as `form` is. */
  tournament?: TournamentContext;
  /** What the arena and each contestant did before this match, for the commentator and the writers. Set by the
   *  site, as `form` is. */
  arena?: ArenaContext;
  /** On a match request: write the commentary only if the finished match's interest score (0-100,
   *  src/commentary/interest.ts) reaches this. Left out or 0: always, as the match ends. The site handles it; the
   *  runner never sees it. */
  minInterest?: number;
}
/** The budgets a request may set for its commentary. `maxUsd` acts only where the model has a list price. */
export type CommentaryCaps = Pick<CommentaryBudgets, 'toolCalls' | 'outputTokens' | 'maxUsd'>;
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
  /** When the match itself may begin (ms since the epoch): a scheduled match started early, so its players' setup or
   *  update turns are done by its time, waits in prep until then. Never later than the longest setup or update turn
   *  from now. Set by the site for a fixture it starts early, never taken from a request. */
  startAt?: number;
  /** Left out: no commentary. Given: once the match has ended a commentator studies the replay and writes notes
   *  and shots for it (`GET /notes`, `GET /shots`). Its spend is its own, outside `spendCapUsd`. */
  commentary?: CommentaryRequest;
}

/** `idle` is the runner before any match; it is reported by /health only, never in an event.
 *  `commentary`: the match is over and its replay final; the commentator is at work. `done` follows whatever comes of it. */
export type Phase = 'idle' | 'prep' | 'running' | 'commentary' | 'done' | 'failed';
/** Why a match ended at a wake-up before the rules ended it. Also written to the replay's end line. */
/** `provider-outage`: a side's model provider was down for longer than the match may pause for it (HARNESS.devbox.outage). */
export type StopReason = 'stop-requested' | 'spend-cap' | 'harness-failed' | 'provider-outage';

export interface FactionSpend {
  name: string; model: string;
  /** Tokens so far, prep included. */
  usage: Usage;
  /** List-price cost so far, prep included. 0 for a scripted faction; null when the model has no known price. */
  usd: number | null;
  /** Wall-clock time its model's match wake-ups took so far, in ms (not its setup or update turn, nor its debrief).
   *  Absent for a side with no model, and in matches played before it was recorded (2026-12-15). */
  ms?: number;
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
  /** Set when the match has no result because a side's harness failed (ratings.ts voidReason). Safe to show. */
  void?: string;
  /** Per faction: how long (ms) the game was held for outages of its model's provider. Absent when it never was. */
  pausedMs?: number[];
}

/** How a match's commentary stands. In every status from the end of the match on, when one was asked for. */
export interface CommentaryStatus {
  /** `failed`: there are no notes and no shots (see `message`). `done`: there is at least one of them. */
  state: 'running' | 'done' | 'failed';
  model: string;
  /** Rounds of the session so far, and what it has used and written. */
  round: number; toolCalls: number; outputTokens: number; notes: number; shots: number;
  /** List-price cost so far; null when the model has no known price. */
  usd: number | null;
  /** With `done`: which of the two files there are. */
  hasNotes?: boolean; hasShots?: boolean;
  /** With `done`: true when the commentator called finish; false when it was cut short and what it had was kept. */
  finished?: boolean;
  /** Why it failed, or why it was cut short. Safe to show. */
  message?: string;
  /** With `done` and shots: the spoken lines the writers' room put in the cut (0: none), and why it has none. */
  lines?: number;
  scriptMessage?: string;
}

/** Sent at every change of phase, after every wake-up, and after every round of a commentary. */
export interface StatusEvent {
  seq: number; type: 'status';
  phase: Exclude<Phase, 'idle'>;
  /** Ticks run so far. */
  tick: number; tickCap: number;
  /** One entry per faction, in faction order. */
  spend: FactionSpend[];
  /** Sum of the known costs. */
  spendUsd: number;
  /** With phase `done`, and with `commentary` (the match is over by then). */
  result?: MatchSummary;
  commentary?: CommentaryStatus;
  /** With phase `failed`: why, safe to show. */
  message?: string;
}
/** A batch of replay lines, in file order. All the batches in order, one line each, are the replay file. */
export interface LinesEvent { seq: number; type: 'lines'; lines: ReplayLine[] }
/** `fatal`: the match has failed and a `failed` status follows. Otherwise a warning; the match goes on. */
export interface ErrorEvent { seq: number; type: 'error'; message: string; fatal: boolean }
/** What an agent the match is waiting on is doing (src/harness/live.ts), as it does it: sent as it is woken, whenever
 *  its harness shows something new, and as its turn ends. Only the newest for each faction matters: the runner
 *  replaces older ones with `stale` stand-ins that carry nothing else, so a late reader skips them. */
export type ActivityEvent = { seq: number; type: 'activity' } & (AgentActivity | { faction: number; stale: true });
export type RunnerEvent = StatusEvent | LinesEvent | ErrorEvent | ActivityEvent;

export interface MatchAccepted { id: string }
/** `commentary`: how the commentary stands, once there is one (a commentary on a finished match is polled here). */
export interface HealthReply { ok: true; phase: Phase; id: string | null; tick: number; commentary?: CommentaryStatus }
/** Every 4xx and 5xx answer. */
export interface ErrorReply { error: string }

export const LIMITS = {
  /** Highest tick cap a request may ask for; the lowest is one wake interval. */
  tickCap: 9000,
  /** Largest request body, in bytes. Only the Worker reaches the runner (it caps public bodies itself), and a match
   *  with dev-box players carries each player's whole setup from its repository's main branch, ~35 KB at the start. */
  bodyBytes: 4 * 1024 * 1024,
  /** The largest replay `POST /commentary` takes (gzip bytes). */
  replayBytes: 64 * 1024 * 1024,
  /** What `budgets` is clamped to. The per-wake numbers are the command line's defaults. */
  budgets: { toolCallsPerWake: 200, outputTokensPerWake: 12_000, maxTokensPerCall: 6_000, contextTokens: 1_000_000 } satisfies Budgets,
  /** Ticks per `lines` event at most, and about how many bytes of JSON (one line alone may be bigger). */
  batchTicks: 10, batchBytes: 256 * 1024,
  /** A hosted commentary: what a request without budgets gets, the most it may ask for (the command line's own
   *  budgets), and how long the session may take before it is ended with what it has. */
  commentary: {
    defaults: { toolCalls: 200, outputTokens: 150_000, maxUsd: 5 } satisfies CommentaryCaps,
    max: { toolCalls: 200, outputTokens: 150_000, maxUsd: 15 } satisfies CommentaryCaps,
    wallClockMs: 30 * 60_000,
  },
} as const;
