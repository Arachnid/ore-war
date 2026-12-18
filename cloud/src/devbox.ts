// Dev boxes: one Container per player (one per model), kept for good. Its disk is saved when it stops and put back
// when it next starts, so from match to match the agent finds the machine as it left it; its repository lives in
// Artifacts. Each match it is on a branch of its own, made from main. The box has no internet. Four hosts are
// answered here instead, so it holds no secret:
//   ai.internal                its model calls, made with the Worker's AI binding as the runner's are (ai.ts)
//   game.internal              its `orewar` commands, to the runner's door for its current match
//   git.internal               the player's repository in Artifacts, with a short-lived token added
//   store.internal             where its disk is saved (R2)
// The runner reaches the box's OpenCode at http://box.internal/<player>/<match>/ (an outbound handler of the
// runner's Container, in container.ts).
//
// A box costs money while it runs, so it is stopped however its match goes: the room stops it when the match is over;
// it stops itself at its deadline (a schedule set before it starts, which a hung request cannot hold off, unlike
// `sleepAfter`); and a box that ignores the stop signal is killed a few minutes later.
import { Container, type OutboundHandlerContext } from '@cloudflare/containers';
import { COMMIT, checkPath, prepFromRepo, type RepoSnapshot } from '../../src/harness/repo';
import type { PrepFile } from '../../src/harness/prep-file';
import type { ThinkingEffort } from '../../src/server/api';
import { AGENT_VERSION } from '../../src/harness/releases';
import { budgetTokens } from '../../src/harness/spend';
import { AI_HOST, PROVIDERS, aiFetch, type CompletionUsage } from './ai';
import type { Env } from './env';

export const BOX_PORT = 4096;
export const BOX_HOST = 'box.internal';
export const GAME_HOST = 'game.internal';
export const GIT_HOST = 'git.internal';
export const STORE_HOST = 'store.internal';
/** How long a stopped box may take to save its disk before it is killed. */
export const KILL_AFTER_S = 300;
/** The most a saved disk may weigh. */
export const DISK_MAX_BYTES = 1024 ** 3;
/** The Artifacts namespace players' repositories live in. */
export const PLAYERS = 'players';

/** What a box needs to know about its current match, kept in its Durable Object for its outbound handlers. `deadline`
 *  (ms since the epoch): when it is stopped whatever is going on; 0 once the match has let it go. */
/** `fresh`: its repository was made just now, so the player starts over (a deleted repository resets a player).
 *  `version`: the newest release (src/harness/releases.ts) when the match began; the player has seen it once the match
 *  has been played (a setup turn or an update turn shows it everything up to it). */
export interface BoxConfig { matchId: string; repo: string; model: string; token: string; branch: string; deadline: number; fresh?: boolean; version?: number; /** Asked to summarise its thinking (players.narrate). */ narrate?: boolean; /** The reasoning effort its calls ask for (players.effort). */ effort?: ThinkingEffort | null }

/** The release a player that has played before release notes were kept is taken to have seen: the baseline. */
export const BASELINE_VERSION = 1;

/**
 * What a box remembers of its player, as boot answers it. A player that has never played a match here is new: its
 * first match begins with a setup turn. (Boxes from before `played` was kept have counted usage, so they are not new.)
 * A returning player answers the newest release it has seen, for an update turn if it is behind, and `stranded`, the
 * branch of its last match if that match was void: it had no debrief, so nothing on it was merged into main.
 */
export function playerState(kept: { played?: boolean; usage?: unknown; seen?: number; stranded?: string }): { first: boolean; seen?: number; stranded?: string } {
  if (!kept.played && !kept.usage) return { first: true };
  return { first: false, seen: kept.seen ?? BASELINE_VERSION, ...(kept.stranded ? { stranded: kept.stranded } : {}) };
}

/** The Artifacts binding, declared as loosely as this file uses it. */
export interface ArtifactsRepo {
  createToken(scope?: 'read' | 'write', ttl?: number): Promise<{ plaintext: string } | string>;
  info(): Promise<{ remote: string }>;
  readFile(o: { ref: string; path: string }): Promise<Blob | null>;
  log?(o?: { ref?: string; limit?: number }): Promise<{ hash?: string; treeHash?: string }[]>;
}
export interface ArtifactsNamespace {
  get(name: string): Promise<ArtifactsRepo>;
  create(name: string, opts?: { description?: string; setDefaultBranch?: string }): Promise<unknown>;
}
export { gitFetch, refUpdates } from './git';
import { gitFetch } from './git';
/** A box's model calls in one match, counted by the Worker as it makes them. */
export interface BoxUsage extends CompletionUsage { calls: number }
const noUsage = (): BoxUsage => ({ calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
/** Where the runner reads it: http://box.internal/<player>/<match>/<USAGE_PATH>, answered here, not by the box. A POST
 *  of `{ cap }` there sets the turn's cap (DevBox.setCap). */
export const USAGE_PATH = '/_orewar/usage';
/** A turn's cap as a box keeps it (DevBox.setCap). */
type KeptCap = { matchId: string; cap: number };
/** Whether a box's calls in match `matchId` (`used`, kept for the match it names) have reached `cap`, if it is that
 *  match's. */
export function capReached(matchId: string, cap: KeptCap | undefined, used: (BoxUsage & { matchId: string }) | undefined): boolean {
  if (cap?.matchId !== matchId) return false;
  return budgetTokens(used?.matchId === matchId ? used : noUsage()) >= cap.cap;
}
/** Said to the box's harness for a model call refused at its turn's cap. 402: OpenCode does not try it again. */
export const CAP_REFUSED = 'The token budget of this turn is spent, so no more model calls are made in it.';
/** Where the runner reads the player's repository (repoRead), answered here, not by the box. */
export const REPO_PATH = '/_orewar/repo';
/** Where the runner reads the setup at the head of the match's branch (after a new player's setup turn). */
export const HEAD_PATH = '/_orewar/head';
/** POST here restarts the box (its disk saved and put back): the runner asks when the box's OpenCode stops answering
 *  its health checks (src/devbox/opencode.ts). Answered here, not by the box. */
export const RESTART_PATH = '/_orewar/restart';
/** Sampling settings a harness may add on its own (OpenCode sends a temperature); some models refuse them, and every
 *  player gets its model's defaults. */
const SAMPLING = ['temperature', 'top_p', 'top_k'];

/**
 * What a box's model call adds so the model's thinking comes back to us (checked through the gateway 2026-12-16, with
 * the bodies OpenCode sends). `effort`, the player's setting: the reasoning effort asked for, which is what makes
 * Claude return a summary of its thinking (it thinks unasked but returns nothing of it); unset, none is sent and the
 * model keeps its own default. Gemini returns its summary, inline as <think>...</think> at the start of its text
 * (ai.ts moves it to `reasoning_content`), when asked to include its thoughts: a field of Google's own, sent to
 * Google's models only, which changes nothing else they do. What the caller set itself is kept.
 */
/** Gemini's ask to include its thoughts. Vertex takes it as a field of the body; Google AI Studio refuses that ("Unknown
 *  name \"google\"") and takes it inside `extra_body`, as Google's OpenAI-compatible API documents. */
const THOUGHTS = { google: { thinking_config: { include_thoughts: true } } };
export function withThoughtsShown(body: Record<string, unknown>, effort?: ThinkingEffort | null): Record<string, unknown> {
  let out = body;
  if (effort && out.reasoning_effort === undefined) out = { ...out, reasoning_effort: effort };
  if (String(out.model ?? '').startsWith('google/') && out.google === undefined && out.extra_body === undefined) out = { ...out, ...(PROVIDERS[String(out.model)] === 'google-ai-studio' ? { extra_body: THOUGHTS } : THOUGHTS) };
  return out;
}

export interface DevBoxEnv { ARTIFACTS?: ArtifactsNamespace; DEVBOX?: DurableObjectNamespace; REPLAYS?: R2Bucket }

/** A player's repository name: its model, made safe. One repository per model. */
export const repoName = (model: string): string => model.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63) || 'player';
/** The Durable Object name of a player's box. */
export const boxName = (repo: string): string => `player:${repo}`;
/** The branch a player's box works on in one match. */
export const matchBranch = (matchId: string): string => `match/${matchId}`;
/** Where a player's saved disk is kept in R2. */
export const diskKey = (repo: string): string => `devbox/${repo}/home.tgz`;

/** What start.sh is told about the match it starts for. */
export const boxEnv = (cfg: Pick<BoxConfig, 'token' | 'branch' | 'model' | 'narrate'>): Record<string, string> => ({ OREWAR_TOKEN: cfg.token, OREWAR_BRANCH: cfg.branch, OREWAR_MODEL: cfg.model, ...(cfg.narrate ? { OREWAR_NARRATE: '1' } : {}) });

export class DevBox extends Container<Env> {
  defaultPort = BOX_PORT;
  enableInternet = false;

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    // Idle for this long, it is stopped. Requests in flight hold this off, which is why there is a deadline as well.
    super(ctx, env, { sleepAfter: '30m' });
    // A box stopped in the middle of a match (a deploy rolls the image out) is started again by the next request to
    // it, with this object's envVars: without them start.sh refuses to run (match x7r27b5y4t9iwedi lost 9 wake-ups
    // so). The object itself may be new after a deploy, so they are read back from the match's config.
    void ctx.blockConcurrencyWhile(async () => {
      const cfg = await this.config();
      if (cfg && Date.now() < cfg.deadline) this.envVars = boxEnv(cfg);
    });
  }

  private get running(): boolean { return !!this.ctx.container?.running; }

  /**
   * Start the box for a match, and wait until OpenCode answers. A box still busy with another match before that
   * match's deadline refuses; one left over from an earlier match is stopped (its disk saved) and started afresh.
   */
  async boot(cfg: BoxConfig): Promise<{ first: boolean; seen?: number; stranded?: string }> {
    const prev = await this.config();
    // A new repository is a new player, whatever this box remembers of an earlier one.
    if (cfg.fresh) await this.ctx.storage.delete(['played', 'usage', 'seen', 'stranded']);
    const kept = await this.ctx.storage.get(['played', 'usage', 'seen', 'stranded']);
    const state = playerState({ played: kept.get('played') as boolean | undefined, usage: kept.get('usage'), seen: kept.get('seen') as number | undefined, stranded: kept.get('stranded') as string | undefined });
    if (prev && prev.matchId !== cfg.matchId && Date.now() < prev.deadline && this.running) throw new Error(`busy: it is playing match ${prev.matchId}`);
    await this.ctx.storage.put('config', cfg);
    // Before anything that can hang: however this goes, the box is stopped at the deadline.
    await this.schedule(new Date(cfg.deadline), 'deadline', cfg.matchId);
    if (this.running) await this.stopAndWait();
    this.envVars = boxEnv(cfg);
    await this.startAndWaitForPorts({
      ports: BOX_PORT,
      startOptions: { envVars: this.envVars },
      cancellationOptions: { instanceGetTimeoutMS: 90_000, portReadyTimeoutMS: 120_000 },
    });
    return state;
  }
  async config(): Promise<BoxConfig | undefined> { return this.ctx.storage.get<BoxConfig>('config'); }
  /** What this box remembers of its player, as boot would answer it, without starting anything. */
  async player(): Promise<{ first: boolean; seen?: number }> {
    const kept = await this.ctx.storage.get(['played', 'usage', 'seen']);
    return playerState({ played: kept.get('played') as boolean | undefined, usage: kept.get('usage'), seen: kept.get('seen') as number | undefined });
  }

  /** Counts one model call of the box in a match. */
  async addUsage(matchId: string, u: CompletionUsage | null): Promise<void> {
    const kept = await this.ctx.storage.get<BoxUsage & { matchId: string }>('usage');
    const sum = kept?.matchId === matchId ? kept : { matchId, ...noUsage() };
    sum.calls++;
    if (u) { sum.input += u.input; sum.output += u.output; sum.cacheRead += u.cacheRead; sum.cacheWrite += u.cacheWrite; }
    await this.ctx.storage.put('usage', sum);
  }
  /**
   * The most the box's model calls may have spent in a match before another is refused: its count so far, as the
   * match's budget counts it (budgetTokens), plus what its harness's current turn may spend; null for no cap. The
   * runner sets it at the start of each turn that has a token budget. Its own watch on the meter stops a turn only
   * after the call that crossed the budget is counted, and OpenCode may have begun the next by then (Gemini 4
   * Carbon's debrief in match onjo spent 492K of its 300K). Refused here, a call past the cap is never begun.
   */
  async setCap(matchId: string, cap: number | null): Promise<void> {
    if (cap === null) await this.ctx.storage.delete('cap');
    else await this.ctx.storage.put('cap', { matchId, cap });
  }
  /** Whether the box's model calls in a match have reached the cap set for its turn. */
  async capped(matchId: string): Promise<boolean> {
    const kept = await this.ctx.storage.get(['cap', 'usage']);
    return capReached(matchId, kept.get('cap') as KeptCap | undefined, kept.get('usage') as (BoxUsage & { matchId: string }) | undefined);
  }
  /** The box's model calls in a match so far. */
  async usage(matchId: string): Promise<BoxUsage> {
    const kept = await this.ctx.storage.get<BoxUsage & { matchId: string }>('usage');
    if (kept?.matchId !== matchId) return noUsage();
    const { matchId: _m, ...u } = kept;
    return u;
  }

  /** The match is over: stop the box (it saves its disk) and let the next match have it. Only that match's call counts.
   *  `voided`: the match was void, so it had no debrief: its branch is remembered until a match is played to the end,
   *  so that the next one can tell the player its work there was never merged into main. */
  async release(matchId: string, played = true, voided = false): Promise<void> {
    const cfg = await this.config();
    if (!cfg || cfg.matchId !== matchId) return;
    await this.ctx.storage.put('config', { ...cfg, deadline: 0 });
    // Only a match that began counts: one refused or failed before its first line leaves the player new.
    if (played) await this.ctx.storage.put({ played: true, seen: cfg.version ?? AGENT_VERSION });
    if (voided) await this.ctx.storage.put('stranded', cfg.branch);
    else if (played) await this.ctx.storage.delete('stranded');
    await this.shutDown(matchId);
  }

  /**
   * The runner found the box's OpenCode not answering: stop the box (it saves its disk, or is killed if it will not
   * stop) and start it again, which puts the disk back. Only for the match it is playing, before its deadline.
   * Answers how long it took.
   */
  async restart(matchId: string): Promise<{ ms: number }> {
    const cfg = await this.config();
    if (!cfg || cfg.matchId !== matchId || Date.now() >= cfg.deadline) throw new Error('that box is not playing this match');
    const began = Date.now();
    console.warn(`dev box ${this.ctx.id}: match ${matchId}: OpenCode stopped answering; restarting the box`);
    if (this.running) await this.stopAndWait();
    this.envVars = boxEnv(cfg);
    await this.startAndWaitForPorts({
      ports: BOX_PORT,
      startOptions: { envVars: this.envVars },
      cancellationOptions: { instanceGetTimeoutMS: 90_000, portReadyTimeoutMS: 120_000 },
    });
    return { ms: Date.now() - began };
  }

  /** Scheduled at boot. */
  async deadline(matchId: string): Promise<void> {
    if ((await this.config())?.matchId !== matchId || !this.running) return;
    console.warn(`dev box ${this.ctx.id}: match ${matchId} passed its deadline; stopping the box`);
    await this.shutDown(matchId);
  }
  /** Scheduled by a stop: a box that is still up this long after it was told to stop is killed. */
  async kill(matchId: string): Promise<void> {
    if ((await this.config())?.matchId !== matchId || !this.running) return;
    console.warn(`dev box ${this.ctx.id}: did not stop after ${KILL_AFTER_S} s; killing it`);
    await this.destroy();
  }
  override async onActivityExpired(): Promise<void> {
    const cfg = await this.config();
    await this.shutDown(cfg?.matchId ?? '');
  }

  /** SIGTERM (the box saves its disk on it), with the kill scheduled behind it. */
  private async shutDown(matchId: string): Promise<void> {
    if (!this.running) return;
    await this.schedule(KILL_AFTER_S, 'kill', matchId);
    await this.stop();
  }
  /** Stop a box left running and wait for it (up to the time it may take to save), killing it if it will not stop. */
  private async stopAndWait(): Promise<void> {
    await this.stop();
    const until = Date.now() + 120_000;
    while (this.running && Date.now() < until) await new Promise((ok) => setTimeout(ok, 1000));
    if (this.running) await this.destroy();
  }
}

type BoxStub = { config(): Promise<BoxConfig | undefined>; addUsage(matchId: string, u: CompletionUsage | null): Promise<void>; usage(matchId: string): Promise<BoxUsage>; setCap(matchId: string, cap: number | null): Promise<void>; capped(matchId: string): Promise<boolean>; restart(matchId: string): Promise<{ ms: number }> };
const stubOf = (env: Env, ctx: OutboundHandlerContext): BoxStub => {
  const ns = (env as unknown as DevBoxEnv).DEVBOX!;
  return ns.get(ns.idFromString(ctx.containerId)) as unknown as BoxStub;
};
async function configOf(env: Env, ctx: OutboundHandlerContext): Promise<BoxConfig> {
  const cfg = await stubOf(env, ctx).config();
  if (!cfg) throw new Error('this box was never booted');
  return cfg;
}
const refuse = (status: number, message: string) => new Response(message, { status });

/** The box's model calls: chat completions for its own model only, made with the Worker's AI binding, tagged with
 *  the match and the player in the gateway's log, and each counted with `count`. None once `capped` says the turn's
 *  token cap is reached (DevBox.setCap). */
export async function modelFetch(request: Request, env: Env, cfg: Pick<BoxConfig, 'matchId' | 'repo' | 'model' | 'effort'>, count?: (u: CompletionUsage | null) => Promise<void>, capped?: () => Promise<boolean>): Promise<Response> {
  if (await capped?.()) return Response.json({ error: { message: CAP_REFUSED } }, { status: 402 });
  let body: unknown;
  try { body = await request.clone().json(); } catch { body = null; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return aiFetch(request, env);
  if ((body as { model?: unknown }).model !== cfg.model) return refuse(403, `this box may call ${cfg.model} only`);
  const clean = withThoughtsShown(Object.fromEntries(Object.entries(body).filter(([k]) => !SAMPLING.includes(k))), cfg.effort);
  const headers = new Headers(request.headers);
  headers.set('cf-aig-metadata', JSON.stringify({ app: 'ore-war', match: cfg.matchId, player: cfg.repo, via: 'devbox' }));
  headers.delete('content-length');
  const send = (b: Record<string, unknown>) => aiFetch(new Request(request.url, { method: request.method, headers, body: JSON.stringify(b) }), env, fetch, count);
  const res = await send(clean);
  // A provider that refuses the thoughts field we add (Google AI Studio refused the `google` field, "Unknown name
  // \"google\": Cannot find field", the gateway's 7003, when the gateway fell back to it from Vertex: Gemini 4 Carbon
  // lost a wake-up and its debrief to it in match y9308rm09g0e15x3): the call is sent once more without it, so the
  // turn goes on with its thinking unshown.
  const added = (['google', 'extra_body'] as const).filter((k) => clean[k] !== undefined && (body as Record<string, unknown>)[k] === undefined);
  if (res.status === 400 && added.length && GOOGLE_REFUSED.test(await res.clone().text())) return send(Object.fromEntries(Object.entries(clean).filter(([k]) => !added.includes(k as never))));
  return res;
}
/** What Google AI Studio answers a request carrying the `google` field (withThoughtsShown). */
export const GOOGLE_REFUSED = /Unknown name \\*"(google|extra_body)\\*"/;

/** The player's repository: git's smart HTTP to Artifacts, with a token minted for this request. */
/** Where a box keeps its disk between matches: GET and PUT http://store.internal/home.tgz. */
export async function storeFetch(request: Request, bucket: R2Bucket | undefined, repo: string): Promise<Response> {
  if (!bucket) return refuse(503, 'saved disks are not set up on this server');
  if (new URL(request.url).pathname !== '/home.tgz') return refuse(404, 'the saved disk is at http://store.internal/home.tgz');
  const key = diskKey(repo);
  if (request.method === 'GET') {
    const o = await bucket.get(key);
    return o ? new Response(o.body, { headers: { 'content-length': String(o.size) } }) : refuse(404, 'nothing saved yet');
  }
  if (request.method !== 'PUT') return refuse(405, 'GET or PUT');
  const length = Number(request.headers.get('content-length'));
  if (!request.body || !Number.isFinite(length) || length <= 0) return refuse(411, 'say how long it is (content-length)');
  if (length > DISK_MAX_BYTES) return refuse(413, `a saved disk may be at most ${DISK_MAX_BYTES} bytes`);
  await bucket.put(key, request.body);
  return new Response('saved', { status: 201 });
}

DevBox.outboundByHost = {
  [AI_HOST]: async (request, env, ctx) => {
    const stub = stubOf(env as Env, ctx), cfg = await configOf(env as Env, ctx);
    return modelFetch(request, env as Env, cfg, (u) => stub.addUsage(cfg.matchId, u), () => stub.capped(cfg.matchId));
  },
  [GAME_HOST]: async (request, env, ctx) => {
    const e = env as Env, cfg = await configOf(e, ctx);
    const url = new URL(request.url);
    const runner = e.RUNNER.get(e.RUNNER.idFromName(cfg.matchId));
    return runner.fetch(new Request(`http://runner/door${url.pathname}${url.search}`, request));
  },
  [GIT_HOST]: async (request, env, ctx) => {
    const e = env as unknown as DevBoxEnv, cfg = await configOf(env as Env, ctx);
    if (!e.ARTIFACTS) return refuse(503, 'repositories are not set up on this server');
    return gitFetch(request, await e.ARTIFACTS.get(cfg.repo));
  },
  [STORE_HOST]: async (request, env, ctx) => storeFetch(request, (env as unknown as DevBoxEnv).REPLAYS, (await configOf(env as Env, ctx)).repo),
};

/** The runner's calls to a box's OpenCode: http://box.internal/<player>/<match>/<path>, while the box is that match's. */
export async function boxFetch(request: Request, env: DevBoxEnv): Promise<Response> {
  const url = new URL(request.url);
  const m = /^\/([^/]+)\/([^/]+)(\/.*)?$/.exec(url.pathname);
  if (!m || !env.DEVBOX) return refuse(404, 'no such box');
  const box = env.DEVBOX.get(env.DEVBOX.idFromName(boxName(decodeURIComponent(m[1])))) as unknown as Fetcher & BoxStub;
  if ((await box.config())?.matchId !== decodeURIComponent(m[2])) return refuse(409, 'that box is not playing this match');
  if (m[3] === USAGE_PATH) {
    if (request.method === 'POST') {
      const cap = ((await request.json().catch(() => null)) as { cap?: unknown } | null)?.cap;
      if (cap !== null && (typeof cap !== 'number' || !Number.isFinite(cap) || cap < 0)) return refuse(400, 'send { "cap": <tokens> } or { "cap": null }');
      await box.setCap(decodeURIComponent(m[2]), cap);
    }
    return Response.json(await box.usage(decodeURIComponent(m[2])));
  }
  if (m[3] === RESTART_PATH) {
    if (request.method !== 'POST') return refuse(405, 'POST to restart the box');
    try { return Response.json(await box.restart(decodeURIComponent(m[2]))); } catch (e) { return refuse(409, String((e as Error).message ?? e)); }
  }
  if (m[3] === REPO_PATH) {
    if (!env.ARTIFACTS) return refuse(503, 'repositories are not set up on this server');
    return repoRead(url, await env.ARTIFACTS.get(decodeURIComponent(m[1])), matchBranch(decodeURIComponent(m[2])));
  }
  if (m[3] === HEAD_PATH) {
    if (!env.ARTIFACTS) return refuse(503, 'repositories are not set up on this server');
    return headRead(await env.ARTIFACTS.get(decodeURIComponent(m[1])), matchBranch(decodeURIComponent(m[2])), (await box.config())!.model);
  }
  return box.fetch(new Request(`http://box${m[3] ?? '/'}${url.search}`, request));
}

/** A commit of a player's repository, read through the binding (no git). */
export function artifactsSnapshot(repo: ArtifactsRepo, commit: string): RepoSnapshot {
  return { commit, read: async (path) => { const b = await repo.readFile({ ref: commit, path }); return b ? b.text() : null; } };
}

/** The commit a branch is at, or null when it has none (or the binding cannot say). */
export async function headOf(repo: ArtifactsRepo, ref: string): Promise<string | null> {
  try { const [c] = (await repo.log?.({ ref, limit: 1 })) ?? []; return c?.hash && COMMIT.test(c.hash) ? c.hash : null; } catch { return null; }
}

/** How far back a commit may be on a match's branch and still be read for it. */
export const BRANCH_DEPTH = 1000;

/**
 * The runner reading a player's repository during a match: GET ?commit=&path= answers the file at that commit, if the
 * commit is on the match's branch (so it is pushed, and kept). 404 for a file not in that commit.
 */
export async function repoRead(url: URL, repo: ArtifactsRepo, branch: string): Promise<Response> {
  const commit = url.searchParams.get('commit') ?? '', path = url.searchParams.get('path') ?? '';
  if (!COMMIT.test(commit)) return refuse(400, 'commit must be a full commit id');
  try { checkPath(path, 'path'); } catch (e) { return refuse(400, (e as Error).message); }
  let onBranch = false;
  try { onBranch = ((await repo.log?.({ ref: branch, limit: BRANCH_DEPTH })) ?? []).some((c) => c.hash === commit); } catch { /* not pushed yet */ }
  if (!onBranch) return refuse(409, `commit ${commit.slice(0, 12)} is not on your branch ${branch}: push it first (orewar does, when it fills in the commit)`);
  const b = await repo.readFile({ ref: commit, path });
  return b ? new Response(await b.text()) : refuse(404, `${path} is not in commit ${commit.slice(0, 12)}`);
}

/** The setup at the head of a match's branch, and that commit: { commit, setup }. 404 when the branch has none. */
export async function headRead(repo: ArtifactsRepo, branch: string, model: string): Promise<Response> {
  const commit = await headOf(repo, branch);
  if (!commit) return refuse(404, `the branch ${branch} has no commit`);
  try { return Response.json({ commit, setup: await prepFromRepo(artifactsSnapshot(repo, commit), model) }); }
  catch (e) { return refuse(422, `the setup at ${commit.slice(0, 12)} cannot be read: ${(e as Error).message}`); }
}

/** What the room tells the runner about a dev-box faction. `commit`: what its match branch started from. `first`:
 *  a new player, given a setup turn before the match; `head` is where the runner reads what that turn made. */
export interface BootedBox { url: string; meter: string; repo: string; head: string; restart: string; branch: string; commit: string; setup: PrepFile; first: boolean; /** A returning player: the newest release it has seen. */ seen?: number; /** The branch of its last match, which was void. */ stranded?: string }

/**
 * Makes sure a player's repository exists, then boots its box for a match (which writes the starter setup into an
 * empty repository, and checks out the match's branch). Answers where the runner finds it, and the setup the
 * faction starts from: the repository's `main` once the box is up. `deadline`: when the box is stopped regardless.
 */
export async function bootBox(env: DevBoxEnv, o: { matchId: string; model: string; token: string; deadline: number; /** players.narrate */ narrate?: boolean; /** players.effort */ effort?: ThinkingEffort | null }): Promise<BootedBox> {
  if (!env.ARTIFACTS || !env.DEVBOX) throw new Error('dev boxes are not set up on this server');
  const repo = repoName(o.model);
  let handle: ArtifactsRepo;
  let fresh = false;
  try { handle = await env.ARTIFACTS.get(repo); } catch {
    await env.ARTIFACTS.create(repo, { description: `Ore Wars player ${o.model}`, setDefaultBranch: 'main' });
    handle = await env.ARTIFACTS.get(repo);
    fresh = true;
    // A disk saved by an earlier player of the same name would hold a clone of a repository that is gone.
    await env.REPLAYS?.delete(diskKey(repo));
  }
  const branch = matchBranch(o.matchId);
  const box = env.DEVBOX.get(env.DEVBOX.idFromName(boxName(repo))) as unknown as { boot(cfg: BoxConfig): Promise<{ first?: boolean; seen?: number; stranded?: string } | void> };
  const booted = await box.boot({ matchId: o.matchId, repo, model: o.model, token: o.token, branch, deadline: o.deadline, version: AGENT_VERSION, ...(fresh ? { fresh } : {}), ...(o.narrate ? { narrate: true } : {}), ...(o.effort ? { effort: o.effort } : {}) });
  const url = `http://${BOX_HOST}/${encodeURIComponent(repo)}/${encodeURIComponent(o.matchId)}`;
  // The box made the match's branch from main and pushed it before its server came up: that commit is the start.
  const commit = (await headOf(handle, branch)) ?? (await headOf(handle, 'main'));
  if (!commit) throw new Error(`the repository of ${o.model} has no commit on ${branch} or main`);
  return { url, meter: url + USAGE_PATH, repo: url + REPO_PATH, head: url + HEAD_PATH, restart: url + RESTART_PATH, branch, commit, setup: await prepFromRepo(artifactsSnapshot(handle, commit), o.model), first: !!booted?.first, ...(!booted?.first && booted?.seen !== undefined ? { seen: booted.seen } : {}), ...(!booted?.first && booted?.stranded ? { stranded: booted.stranded } : {}) };
}

/**
 * The turn a player would get before a match that began now: 'setup' for a new player (or one whose repository is
 * gone, so it starts over), 'update' for one behind on release notes, null for one ready to play. Starts nothing.
 */
export async function turnBeforeMatch(env: DevBoxEnv, model: string): Promise<'setup' | 'update' | null> {
  if (!env.ARTIFACTS || !env.DEVBOX) return null;
  const repo = repoName(model);
  try { await env.ARTIFACTS.get(repo); } catch { return 'setup'; }
  const box = env.DEVBOX.get(env.DEVBOX.idFromName(boxName(repo))) as unknown as { player(): Promise<{ first: boolean; seen?: number }> };
  const state = await box.player();
  if (state.first) return 'setup';
  return (state.seen ?? BASELINE_VERSION) < AGENT_VERSION ? 'update' : null;
}

/** The match is over: its player's box stops (saving its disk). Nothing is lost that was pushed or saved. `played`:
 *  the match began (its replay has lines), so the player is no longer new and gets no setup turn again. `voided`: it
 *  was void, with no debrief, so its next match tells it its branch was never merged into main. */
export async function releaseBox(env: DevBoxEnv, model: string, matchId: string, played = true, voided = false): Promise<void> {
  if (!env.DEVBOX) return;
  const box = env.DEVBOX.get(env.DEVBOX.idFromName(boxName(repoName(model)))) as unknown as { release(matchId: string, played: boolean, voided: boolean): Promise<void> };
  await box.release(matchId, played, voided);
}
