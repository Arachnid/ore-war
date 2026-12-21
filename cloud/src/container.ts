// The runner image as a Container-backed Durable Object: one instance per match, named by the match id.
// Kept apart from the room so the room has its own alarms and can be tested without a Container.
import { Container } from '@cloudflare/containers';
import { AI_HOST, AI_URL, aiFetch } from './ai';
import { BOX_HOST, boxFetch, type DevBoxEnv } from './devbox';
import { TEAM_REPO_HOST, teamRepoRead } from './team-repo';
import { limitsOf, type Env } from './env';
import { HARNESS } from '../../src/config';
import type { RunnerTarget } from './runner';

export const RUNNER_PORT = 8080;

export class RunnerContainer extends Container<Env> implements RunnerTarget {
  defaultPort = RUNNER_PORT;
  enableInternet = false; // the runner calls nothing but its models, and those through the Worker (below)
  pingEndpoint = 'runner/health';
  envVars = { PORT: String(RUNNER_PORT), HOST: '0.0.0.0', AI_GATEWAY_URL: AI_URL };

  /** The longest a runner may live: a little longer than the longest match the room allows. */
  private readonly lifeS: number;

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    // The room destroys the Container when the match is over. `sleepAfter` and the deadline set at boot are the
    // backstops if it never does. `sleepAfter` alone is not enough: a request in flight that never ends holds it off.
    const limits = limitsOf(env);
    // The room's deadline can be later by a dev-box match's allowance for its setup or update turn and debriefs, and
    // for pauses while a model's provider is down.
    const lifeS = Math.ceil((limits.wallClockMs + limits.stopGraceMs + Math.max(HARNESS.devbox.setupMs, HARNESS.devbox.updateMs) + HARNESS.devbox.debriefMs + HARNESS.devbox.outage.ms) / 1000) + 600;
    super(ctx, env, { sleepAfter: lifeS });
    this.lifeS = lifeS;
  }

  async boot(): Promise<void> {
    // Before anything that can hang: however this goes, the Container is destroyed at its deadline.
    await this.schedule(this.lifeS, 'deadline');
    await this.startAndWaitForPorts({ ports: RUNNER_PORT, cancellationOptions: { instanceGetTimeoutMS: 60_000, portReadyTimeoutMS: 60_000 } });
  }

  async alive(): Promise<boolean> {
    const state = await this.getState();
    return state.status === 'running' || state.status === 'healthy';
  }

  async halt(): Promise<void> {
    await this.destroy();
  }

  /** Scheduled at boot. */
  async deadline(): Promise<void> {
    if (!this.ctx.container?.running) return;
    console.warn(`runner ${this.ctx.id}: passed its deadline; destroying it`);
    await this.destroy();
  }
}

// The runner's model calls: plain HTTP to a name that exists only here, answered by the Worker with its AI binding.
// (`ContainerProxy`, exported from index.ts, is what carries the request out of the Container to this handler.)
// And its teams' programs, read at a commit of their repositories (team-repo.ts).
// And its dev-box factions' harnesses: http://box.internal/<match>/<faction>/ is that faction's OpenCode.
RunnerContainer.outboundByHost = { [AI_HOST]: (request, env) => aiFetch(request, env as Env), [BOX_HOST]: (request, env) => boxFetch(request, env as Env), [TEAM_REPO_HOST]: (request, env) => teamRepoRead(new URL(request.url), (env as Env & DevBoxEnv).ARTIFACTS) };
