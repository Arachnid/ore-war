// Dev boxes: one Container per dev-box faction per match, running OpenCode in the player's git repository
// (cloud/devbox/). The box has no internet. Three hosts are answered here instead, so it holds no secret:
//   gateway.ai.cloudflare.com  its model calls (HTTPS, intercepted), sent on with the Worker's gateway token
//   game.internal              its `orewar` commands, to the runner's door for this match
//   git.internal               the player's repository in Artifacts, with a short-lived token added
// The runner reaches the box's OpenCode at http://box.internal/<match>/<faction>/ (an outbound handler of the
// runner's Container, in container.ts).
import { Container, type OutboundHandlerContext } from '@cloudflare/containers';
import { prepFromRepo, type RepoSnapshot } from '../../src/harness/repo';
import type { PrepFile } from '../../src/harness/prep-file';
import type { Env } from './env';

export const BOX_PORT = 4096;
export const BOX_HOST = 'box.internal';
export const GAME_HOST = 'game.internal';
export const GIT_HOST = 'git.internal';
export const GATEWAY_HOST = 'gateway.ai.cloudflare.com';
/** The Artifacts namespace players' repositories live in. */
export const PLAYERS = 'players';

/** What a box needs to know about itself, kept in its Durable Object for its outbound handlers. */
export interface BoxConfig { matchId: string; faction: number; repo: string; token: string }

/** The Artifacts binding, declared as loosely as this file uses it. */
export interface ArtifactsRepo {
  createToken(scope?: 'read' | 'write', ttl?: number): Promise<{ plaintext: string } | string>;
  info(): Promise<{ remote: string }>;
  readFile(o: { ref: string; path: string }): Promise<Blob | null>;
  log?(o?: { ref?: string; limit?: number }): Promise<{ id?: string; hash?: string }[]>;
}
export interface ArtifactsNamespace {
  get(name: string): Promise<ArtifactsRepo>;
  create(name: string, opts?: { description?: string; setDefaultBranch?: string }): Promise<unknown>;
}
export interface DevBoxEnv { ARTIFACTS?: ArtifactsNamespace; DEVBOX?: DurableObjectNamespace; GATEWAY_ADMIN_TOKEN?: string; CLOUDFLARE_ACCOUNT_ID?: string; AI_GATEWAY_ID?: string }

/** A player's repository name: its model, made safe. One repository per model. */
export const repoName = (model: string): string => model.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63) || 'player';
/** The Durable Object name of one faction's box in one match. */
export const boxName = (matchId: string, faction: number): string => `${matchId}:${faction}`;

export class DevBox extends Container<Env> {
  defaultPort = BOX_PORT;
  enableInternet = false;
  interceptHttps = true;

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    // The room halts its boxes when the match ends; this is the backstop.
    super(ctx, env, { sleepAfter: '2h' });
  }

  /** Start the box for one faction, and wait until OpenCode answers. */
  async boot(cfg: BoxConfig): Promise<void> {
    await this.ctx.storage.put('config', cfg);
    const env = this.env as unknown as DevBoxEnv;
    await this.startAndWaitForPorts({
      ports: BOX_PORT,
      startOptions: { envVars: {
        OREWAR_TOKEN: cfg.token,
        // OpenCode's gateway provider: the real token is put in on the way out, so the box gets a stand-in.
        CLOUDFLARE_ACCOUNT_ID: env.CLOUDFLARE_ACCOUNT_ID ?? '', CLOUDFLARE_GATEWAY_ID: env.AI_GATEWAY_ID || 'default', CLOUDFLARE_API_TOKEN: 'set-by-the-worker',
      } },
      cancellationOptions: { instanceGetTimeoutMS: 90_000, portReadyTimeoutMS: 120_000 },
    });
  }
  async config(): Promise<BoxConfig | undefined> { return this.ctx.storage.get<BoxConfig>('config'); }
  async halt(): Promise<void> { await this.destroy(); }
}

async function configOf(env: Env, ctx: OutboundHandlerContext): Promise<BoxConfig> {
  const ns = (env as unknown as DevBoxEnv).DEVBOX!;
  const stub = ns.get(ns.idFromString(ctx.containerId)) as unknown as { config(): Promise<BoxConfig | undefined> };
  const cfg = await stub.config();
  if (!cfg) throw new Error('this box was never booted');
  return cfg;
}
const refuse = (status: number, message: string) => new Response(message, { status });

/** The box's model calls: to this account's gateway only, with the Worker's token in place of the stand-in. */
export async function gatewayFetch(request: Request, env: DevBoxEnv, fetcher: typeof fetch = fetch): Promise<Response> {
  const url = new URL(request.url);
  const mine = `/v1/${env.CLOUDFLARE_ACCOUNT_ID}/${env.AI_GATEWAY_ID || 'default'}/`;
  if (!env.GATEWAY_ADMIN_TOKEN || !env.CLOUDFLARE_ACCOUNT_ID) return refuse(503, 'model calls from dev boxes are not set up on this server');
  if (!url.pathname.startsWith(mine)) return refuse(403, `only ${mine} is served`);
  const headers = new Headers(request.headers);
  headers.set('cf-aig-authorization', `Bearer ${env.GATEWAY_ADMIN_TOKEN}`);
  headers.delete('authorization');
  return fetcher(new Request(`https://${GATEWAY_HOST}${url.pathname}${url.search}`, { method: request.method, headers, body: request.body, redirect: 'manual', ...(request.body ? { duplex: 'half' } : {}) } as RequestInit));
}

/** The player's repository: git's smart HTTP to Artifacts, with a token minted for this request. */
export async function gitFetch(request: Request, repo: ArtifactsRepo, fetcher: typeof fetch = fetch): Promise<Response> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/repo.git/') && url.pathname !== '/repo.git') return refuse(404, 'the repository is at http://git.internal/repo.git');
  const [{ remote }, t] = await Promise.all([repo.info(), repo.createToken('write', 3600)]);
  const token = (typeof t === 'string' ? t : t.plaintext).split('?')[0];
  const headers = new Headers(request.headers);
  headers.set('authorization', `Basic ${btoa(`x:${token}`)}`);
  return fetcher(new Request(remote + url.pathname.slice('/repo.git'.length) + url.search, { method: request.method, headers, body: request.body, ...(request.body ? { duplex: 'half' } : {}) } as RequestInit));
}

DevBox.outboundByHost = {
  [GATEWAY_HOST]: (request, env) => gatewayFetch(request, env as unknown as DevBoxEnv),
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
};

/** The runner's calls to a box's OpenCode: http://box.internal/<match>/<faction>/<path>. */
export async function boxFetch(request: Request, env: DevBoxEnv): Promise<Response> {
  const url = new URL(request.url);
  const m = /^\/([^/]+)\/(\d+)(\/.*)?$/.exec(url.pathname);
  if (!m || !env.DEVBOX) return refuse(404, 'no such box');
  const box = env.DEVBOX.get(env.DEVBOX.idFromName(boxName(decodeURIComponent(m[1]), Number(m[2]))));
  return box.fetch(new Request(`http://box${m[3] ?? '/'}${url.search}`, request));
}

/** A commit of a player's repository, read through the binding (no git). */
export function artifactsSnapshot(repo: ArtifactsRepo, commit: string): RepoSnapshot {
  return { commit, read: async (path) => { const b = await repo.readFile({ ref: commit, path }); return b ? b.text() : null; } };
}

/**
 * Makes sure a player's repository exists, then boots its box, which writes the starter setup into an empty one.
 * Answers the setup the faction starts from: the repository's `main` once the box is up.
 */
export async function bootBox(env: DevBoxEnv, matchId: string, faction: number, model: string, token: string): Promise<PrepFile> {
  if (!env.ARTIFACTS || !env.DEVBOX) throw new Error('dev boxes are not set up on this server');
  const repo = repoName(model);
  let handle: ArtifactsRepo;
  try { handle = await env.ARTIFACTS.get(repo); } catch {
    await env.ARTIFACTS.create(repo, { description: `Ore War player ${model}`, setDefaultBranch: 'main' });
    handle = await env.ARTIFACTS.get(repo);
  }
  const box = env.DEVBOX.get(env.DEVBOX.idFromName(boxName(matchId, faction))) as unknown as { boot(cfg: BoxConfig): Promise<void> };
  await box.boot({ matchId, faction, repo, token });
  return prepFromRepo(artifactsSnapshot(handle, 'main'), model);
}

/** Ends a box; nothing is lost that was pushed. */
export async function haltBox(env: DevBoxEnv, matchId: string, faction: number): Promise<void> {
  if (!env.DEVBOX) return;
  const box = env.DEVBOX.get(env.DEVBOX.idFromName(boxName(matchId, faction))) as unknown as { halt(): Promise<void> };
  await box.halt();
}
