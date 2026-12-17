// The render service as a Container-backed Durable Object: one per slot of the render queue (or per match, named
// `render:<id>`, for posters), booted by the match's studio (studio.ts) for each job, destroyed when the video is taken. Its image is
// Dockerfile.render (Chromium, ffmpeg, a viewer build). It has no internet: it fetches the match's files from the
// site at http://site.internal, which the handler below answers from the Worker's own API, for those files only.
import { Container } from '@cloudflare/containers';
import type { Env } from './env';
import { RENDER_LIFE_S, type RenderTarget } from './studio';
import worker from './worker';

export const RENDER_PORT = 8080;
export const SITE_HOST = 'site.internal';

/** What the render service may fetch: a match, its replay, cut, notes and voiced clips; and, for a share card, the
 *  public list of players (their names), the standings and a model's fleet (its robots). Nothing else, and only GET. */
const ALLOWED = /^(?:\/api\/matches\/[a-z0-9]{1,40}(?:\/(?:replay|shots|notes)|\/voice\/(?:v\d{1,16}-)?s\d{2}-l\d{2}\.mp3)?|\/api\/players|\/api\/ratings|\/api\/models\/fleet)$/;

export async function siteFetch(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== 'GET' || !ALLOWED.test(url.pathname)) return new Response('not here', { status: 403 });
  // The query only where it names a fleet's model.
  const query = url.pathname === '/api/models/fleet' ? `?name=${encodeURIComponent(url.searchParams.get('name') ?? '')}` : '';
  return worker.fetch(new Request(`https://${SITE_HOST}${url.pathname}${query}`), env);
}

export class RendererContainer extends Container<Env> implements RenderTarget {
  defaultPort = RENDER_PORT;
  enableInternet = false;
  pingEndpoint = 'health';
  envVars = { PORT: String(RENDER_PORT), HOST: '0.0.0.0', ORE_WAR_SITE: `http://${SITE_HOST}` };

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    super(ctx, env, { sleepAfter: RENDER_LIFE_S });
  }

  async boot(): Promise<void> {
    // A renderer is named for a slot of the render queue and boots once a job, so the deadline is this job's
    // alone: one left from an earlier job would destroy the Container in the middle of this one.
    this.deleteSchedules('deadline');
    await this.schedule(RENDER_LIFE_S, 'deadline');
    await this.startAndWaitForPorts({ ports: RENDER_PORT, cancellationOptions: { instanceGetTimeoutMS: 120_000, portReadyTimeoutMS: 120_000 } });
  }

  async halt(): Promise<void> { this.deleteSchedules('deadline'); await this.destroy(); }

  /** Scheduled at boot. */
  async deadline(): Promise<void> {
    if (!this.ctx.container?.running) return;
    console.warn(`renderer ${this.ctx.id}: passed its deadline; destroying it`);
    await this.destroy();
  }
}

RendererContainer.outboundByHost = { [SITE_HOST]: (request, env) => siteFetch(request, env as Env) };
