// The runner image as a Container-backed Durable Object: one instance per match, named by the match id.
// Kept apart from the room so the room has its own alarms and can be tested without a Container.
import { Container } from '@cloudflare/containers';
import { AI_HOST, AI_URL, aiFetch } from './ai';
import { BOX_HOST, boxFetch } from './devbox';
import { limitsOf, type Env } from './env';
import type { RunnerTarget } from './runner';

export const RUNNER_PORT = 8080;

export class RunnerContainer extends Container<Env> implements RunnerTarget {
  defaultPort = RUNNER_PORT;
  enableInternet = false; // the runner calls nothing but its models, and those through the Worker (below)
  pingEndpoint = 'runner/health';
  envVars = { PORT: String(RUNNER_PORT), HOST: '0.0.0.0', AI_GATEWAY_URL: AI_URL };

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    // The room destroys the Container when the match is over. `sleepAfter` is only the backstop if the room never
    // does: a little longer than the longest match the room allows.
    const limits = limitsOf(env);
    super(ctx, env, { sleepAfter: Math.ceil((limits.wallClockMs + limits.stopGraceMs) / 1000) + 600 });
  }

  async boot(): Promise<void> {
    await this.startAndWaitForPorts({ ports: RUNNER_PORT, cancellationOptions: { instanceGetTimeoutMS: 60_000, portReadyTimeoutMS: 60_000 } });
  }

  async alive(): Promise<boolean> {
    const state = await this.getState();
    return state.status === 'running' || state.status === 'healthy';
  }

  async halt(): Promise<void> {
    await this.destroy();
  }
}

// The runner's model calls: plain HTTP to a name that exists only here, answered by the Worker with its AI binding.
// (`ContainerProxy`, exported from index.ts, is what carries the request out of the Container to this handler.)
// And its dev-box factions' harnesses: http://box.internal/<match>/<faction>/ is that faction's OpenCode.
RunnerContainer.outboundByHost = { [AI_HOST]: (request, env) => aiFetch(request, env as Env), [BOX_HOST]: (request, env) => boxFetch(request, env as Env) };
