// The runner image as a Container-backed Durable Object: one instance per match, named by the match id.
// Kept apart from the room so the room has its own alarms and can be tested without a Container.
import { Container } from '@cloudflare/containers';
import { limitsOf, type Env } from './env';
import type { RunnerTarget } from './runner';

export const RUNNER_PORT = 8080;

export class RunnerContainer extends Container<Env> implements RunnerTarget {
  defaultPort = RUNNER_PORT;
  enableInternet = true; // the runner calls the model endpoints
  pingEndpoint = 'runner/health';
  envVars = { PORT: String(RUNNER_PORT), HOST: '0.0.0.0' }; // RUNNER_ALLOW_PRIVATE stays unset: public https endpoints only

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
