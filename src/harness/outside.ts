// An agent whose loop runs outside this process: a standard coding-agent harness in the faction's dev box. Each
// wake-up becomes one prompt to that harness; while it works, the faction's door is open and its `orewar` commands
// reach the game. The turn ends when the harness is done, when the agent ends it, when its game commands are spent,
// or when time is up, whichever comes first.
import type { Budgets } from '../config';
import type { Agent, Toolbox, WakeRecord } from './agent';
import type { DoorSlot } from './door';
import type { Observation } from './observe';
import type { Usage } from './spend';

/** What a harness reports of one turn. `error`: the turn was lost (the harness or its model failed). */
export interface HarnessTurn { transcript?: unknown[]; usage?: Usage; error?: string }

/** A harness session that lasts the whole match: one prompt per wake-up, in one conversation. */
export interface OutsideHarness {
  /** Send one prompt and resolve when the harness has finished with it. `signal` aborts the turn: stop promptly. */
  turn(prompt: string, signal: AbortSignal): Promise<HarnessTurn>;
}

export interface OutsideAgentOptions {
  model: string; harness: OutsideHarness; slot: DoorSlot;
  budgets: Pick<Budgets, 'toolCallsPerWake'>;
  /** Wall-clock limit of one turn. */
  turnMs: number;
}

export class OutsideAgent implements Agent {
  readonly model: string;
  constructor(private o: OutsideAgentOptions) { this.model = o.model; }

  async wake(obs: Observation, tools: Toolbox): Promise<WakeRecord> {
    const stop = new AbortController();
    const why = { reason: '' };
    const over = (reason: string) => { if (!stop.signal.aborted) { why.reason = reason; stop.abort(reason); } };
    const timer = setTimeout(() => over('time'), this.o.turnMs);
    this.o.slot.open(tools, this.o.budgets.toolCallsPerWake, () => over('game'));
    let r: HarnessTurn;
    try { r = await this.o.harness.turn(obs.text, stop.signal); }
    catch (e) { r = { error: String((e as Error)?.message ?? e).slice(0, 300) }; }
    finally { clearTimeout(timer); this.o.slot.close(); }
    const calls = this.o.slot.calls;
    // A harness stopped by the game has not failed: its turn was simply over.
    const skipped = r.error && !why.reason && calls === 0 ? `harness failed: ${r.error}` : undefined;
    const transcript = [...(r.transcript ?? []), ...(why.reason === 'time' ? [{ role: 'system', content: [{ type: 'text', text: `turn stopped: ${Math.round(this.o.turnMs / 1000)} s are up` }] }] : [])];
    return {
      transcript, ...(skipped ? { skipped } : {}), calls,
      tokens: { input: r.usage?.input ?? 0, output: r.usage?.output ?? 0 },
      ...(r.usage ? { usage: r.usage } : {}),
    };
  }
}
