// An agent whose loop runs outside this process: a standard coding-agent harness in the faction's dev box. Each
// wake-up becomes one prompt to that harness; while it works, the faction's door is open and its `orewar` commands
// reach the game. The turn ends when the harness is done, when the agent ends it, when its game commands are spent,
// or when time is up, whichever comes first.
import { STANDING_PERMISSION } from '../devbox/debrief';
import type { Budgets } from '../config';
import type { Agent, Toolbox, WakeRecord } from './agent';
import type { DoorSlot } from './door';
import type { Observation } from './observe';
import type { Usage } from './spend';

/** What a harness reports of one turn. `error`: the turn was lost (the harness or its model failed). */
export interface HarnessTurn { transcript?: unknown[]; usage?: Usage; error?: string }

/** A harness session that lasts the whole match: one prompt per wake-up, in one conversation. */
export interface OutsideHarness {
  /**
   * Send one prompt and resolve when the harness has finished with it. `signal` aborts the turn: stop promptly.
   * `tokens`: what the turn may spend (the rest of the match's budget); a harness that can count as it goes stops there.
   */
  turn(prompt: string, signal: AbortSignal, tokens?: number): Promise<HarnessTurn>;
}

export interface OutsideAgentOptions {
  model: string; harness: OutsideHarness; slot: DoorSlot;
  budgets: Pick<Budgets, 'toolCallsPerWake'>;
  /** Wall-clock limit of one turn. */
  turnMs: number;
  /** When the game ends the turn (end_turn, or the command budget spent), how long the harness is given to finish what
   *  it is doing before it is stopped: long enough for the command that ended it to return its answer, so the agent
   *  sees "turn ended" rather than its command cut off. Default 0. */
  endGraceMs?: number;
  /** The rules (the built-in loop's system prompt). Sent ahead of the first wake-up's report, and served to `orewar rules`. */
  system?: string;
  /** Said once, between the rules and the first wake-up's report: what came before the match, such as a setup turn. */
  opening?: string;
}

export class OutsideAgent implements Agent {
  readonly model: string;
  private woken = false;
  constructor(private o: OutsideAgentOptions) { this.model = o.model; if (o.system) o.slot.rulebook = o.system; }

  async wake(obs: Observation, tools: Toolbox): Promise<WakeRecord> {
    const stop = new AbortController();
    const why = { reason: '' };
    let grace: ReturnType<typeof setTimeout> | undefined;
    const over = (reason: string) => {
      if (stop.signal.aborted || (why.reason && reason !== 'time')) return;
      why.reason = reason;
      if (reason === 'game' && this.o.endGraceMs) grace = setTimeout(() => stop.abort(reason), this.o.endGraceMs);
      else stop.abort(reason);
    };
    const timer = setTimeout(() => over('time'), this.o.turnMs);
    this.o.slot.open(tools, this.o.budgets.toolCallsPerWake, () => over('game'));
    let r: HarnessTurn;
    // A harness has no system prompt of ours: the rules come first in the conversation, and stay at `orewar rules`.
    const opening = this.o.opening ? `${this.o.opening}\n\n` : '';
    const prompt = !this.woken && this.o.system ? `${this.o.system}\n\n(These rules are also at \`orewar rules\`.)\n\n${STANDING_PERMISSION}\n\n---\n\n${opening}${obs.text}` : `${!this.woken ? opening : ''}${obs.text}`;
    this.woken = true;
    try { r = await this.o.harness.turn(prompt, stop.signal, obs.tokensLeft); }
    catch (e) { r = { error: String((e as Error)?.message ?? e).slice(0, 300) }; }
    finally { clearTimeout(timer); clearTimeout(grace); this.o.slot.close(); }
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

  /**
   * A turn outside the match: its debrief once the match is over, or a new player's setup before its first. The
   * game's commands are closed, the agent's own shell and repository are not. `practice`: tools it may call meanwhile (prep's: simulate_match and the rest), up to `limit` calls; spending
   * them does not end the turn. Ends when the harness is done, at `ms`, when `stop` aborts, or once it has spent
   * `tokens` (counted by budgetTokens, where the harness can count). Never throws.
   */
  async extraTurn(prompt: string, ms: number, stop?: AbortSignal, practice?: { tools: Toolbox; limit: number }, tokens?: number): Promise<HarnessTurn & { late: boolean }> {
    if (stop?.aborted) return { error: 'stopped before it began', late: false };
    const ctl = new AbortController();
    let late = false;
    const timer = setTimeout(() => { late = true; ctl.abort('time'); }, ms);
    const onStop = () => ctl.abort('stopped');
    stop?.addEventListener('abort', onStop, { once: true });
    if (practice) this.o.slot.open(practice.tools, practice.limit);
    try { return { ...(await this.o.harness.turn(prompt, ctl.signal, tokens)), late }; }
    catch (e) { return { error: String((e as Error)?.message ?? e).slice(0, 300), late }; }
    finally { clearTimeout(timer); stop?.removeEventListener('abort', onStop); if (practice) this.o.slot.close(); }
  }
}
