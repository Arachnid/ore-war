// An agent whose loop runs outside this process: a standard coding-agent harness in the faction's dev box. Each
// wake-up becomes one prompt to that harness; while it works, the faction's door is open and its `orewar` commands
// reach the game. The turn ends when the harness is done, when the agent ends it, when its game commands are spent,
// when the match's time or tokens for it are spent, or when its model has said nothing for too long, whichever comes
// first.
import { STANDING_PERMISSION } from '../devbox/debrief';
import type { Budgets } from '../config';
import type { Agent, Toolbox, WakeRecord, WakeWatcher } from './agent';
import type { LiveStep } from './live';
import type { DoorSlot } from './door';
import { BUDGET_WARNINGS, duration, type Observation } from './observe';
import { budgetTokens, type Usage } from './spend';

const addUsageTo = (a: Usage | undefined, b: Usage): Usage => (a ? { calls: a.calls + b.calls, input: a.input + b.input, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite, output: a.output + b.output } : { ...b });

/** What a harness reports of one turn. `error`: the turn was lost (the harness or its model failed). */
export interface HarnessTurn {
  transcript?: unknown[]; usage?: Usage; error?: string;
  /** It compacted the conversation during the turn. */
  compacted?: boolean;
  /** How long its conversation is at the end of the turn, in tokens, where the harness can say. */
  context?: number;
  /** How long the harness's box was down and being restarted during the turn (ms). */
  downMs?: number;
}

/** A harness session that lasts the whole match: one prompt per wake-up, in one conversation. */
export interface OutsideHarness {
  /**
   * Send one prompt and resolve when the harness has finished with it. `signal` aborts the turn: stop promptly.
   * `tokens`: what the turn may spend (the rest of the match's budget); a harness that can count as it goes stops there.
   * `live`: told the turn's newest steps as they change, where the harness can be read while it works.
   */
  turn(prompt: string, signal: AbortSignal, tokens?: number, onSpent?: (spent: number) => void, live?: (steps: LiveStep[]) => void): Promise<HarnessTurn>;
}

/** How a turn outside the match (setup or debrief) keeps its agent told of what it has left, and what it must have done. */
export interface ExtraTurnOptions {
  /** What the turn is called to the agent: "setup turn", "debrief". */
  label: string;
  /** Said once when the turn is nearly spent (time or tokens), in place of whatever the agent was doing; given what is
   *  left in words ("about 40,000 tokens and 2 minutes"). */
  lastCall: (left: string) => string;
  /** Asked when the agent finishes of its own accord: a prompt sending it back to work (something it must still do),
   *  or null when it may stop. Asked at most twice, and only while there is time and tokens to spare. */
  finish?: () => Promise<string | null>;
}

/** The share of an extra turn's tokens kept back for its last call, and the most of its time. */
export const LAST_CALL = { tokens: 0.15, ms: 120_000, share: 0.2 } as const;
/** Below this share of either tokens or time, every `orewar` answer says the turn is running low. */
export const LOW = 0.3;

export interface OutsideAgentOptions {
  model: string; harness: OutsideHarness; slot: DoorSlot;
  budgets: Pick<Budgets, 'toolCallsPerWake'>;
  /** Wall-clock limit of one turn when its report gives none (a match with a time budget gives what is left of it). */
  turnMs: number;
  /** A wake-up whose model has not answered once, nor run a game command, by this time is stopped and counts as failed:
   *  a hung provider must not hold the game for a side's whole time. Left out, only the turn's limit stops it. */
  silentMs?: number;
  /** When the game ends the turn (end_turn, or the command budget spent), how long the harness is given to finish what
   *  it is doing before it is stopped: long enough for the command that ended it to return its answer, so the agent
   *  sees "turn ended" rather than its command cut off. Default 0. */
  endGraceMs?: number;
  /** The rules (the built-in loop's system prompt). Sent ahead of the first wake-up's report, and served to `orewar rules`. */
  system?: string;
  /** Said once, between the rules and the first wake-up's report: what came before the match, such as a setup turn. */
  opening?: string;
  /** Rules this harness session was already sent (a setup turn's). The first wake-up then sends only the lines of
   *  `system` that are not among them, instead of the whole rulebook a second time in the same conversation. */
  rulesSeen?: string;
  /** Said ahead of the first wake-up's report in place of the rules and what goes with them, for an agent that has
   *  the rules already and is no dev box: a team's (`orewar rules` is in its kit). */
  preface?: string;
}

/** The lines of `rules` that `seen` lacks, in order; blank lines and lines `seen` also has are left out. */
export function newRuleLines(seen: string, rules: string): string[] {
  const old = new Set(seen.split('\n').map((l) => l.trim()));
  return rules.split('\n').filter((l) => l.trim() && !old.has(l.trim()));
}

/** What a harness is sent ahead of its first wake-up's report. */
export function rulesPreface(system: string, seen?: string): string {
  if (seen === undefined) return `${system}\n\n(These rules are also at \`orewar rules\`.)`;
  const lines = newRuleLines(seen, system);
  return `The match's rules are the ones you were given at your setup turn${lines.length ? ', except that these lines now replace or add to them' : ''}. The whole text is at \`orewar rules\`.${lines.length ? `\n\n${lines.join('\n')}` : ''}`;
}

/** The warning a match wake-up's `orewar` answer ends with when its token budget falls below `share`. */
export function budgetWarning(left: number, total: number, share: number, spentThisWake: number): string {
  const n = (v: number) => Math.round(v).toLocaleString('en-US');
  return `[TOKEN BUDGET LOW: about ${n(left)} of ${n(total)} tokens left for this match (under ${Math.round(share * 100)}%); this wake-up has spent ${n(spentThisWake)} so far. When it runs out your turn stops where it is and you are woken no more. Write your notes and leave your base program set now.]`;
}

/**
 * A failure that trying again will not mend: the model's maker or the gateway refused the request itself (HTTP 4xx
 * other than 408 and 429, or the gateway's 7003 "user input error"). Anything else that loses a wake-up before the
 * model has answered (5xx, 429, timeouts, a dropped connection, no reply at all) is taken for an outage.
 */
export const permanent = (error: string): boolean => !NO_CREDIT.test(error) && /\(HTTP 4(?!08|29)\d\d\)|\banswered 4(?!08|29)\d\d\b|\b7003\b/.test(error);
/** The gateway's 402 when the account's Unified Billing credit has run out (its 2052, or 2021's "Insufficient balance"):
 *  not the request's fault, and mended by a top-up, so it holds the game like an outage. On 2026-12-23 it lost Claude
 *  Opus 5.5 two wake-ups and voided match 7dw01qy30rzzq508. */
export const NO_CREDIT = /\b2052\b|insufficient unified billing balance|insufficient balance; add money/i;

/** The same warning for the match's time budget (ms of real time). */
export function clockWarning(left: number, total: number, share: number, tookThisWake: number): string {
  return `[TIME BUDGET LOW: about ${duration(left)} of ${duration(total)} left for this match (under ${Math.round(share * 100)}%); this wake-up has taken ${duration(tookThisWake)} so far. When it runs out your turn stops where it is and you are woken no more. Write your notes and leave your base program set now.]`;
}

export class OutsideAgent implements Agent {
  readonly model: string;
  readonly keepsContext = true;
  private woken = false;
  constructor(private o: OutsideAgentOptions) { this.model = o.model; if (o.system) o.slot.rulebook = o.system; }

  async wake(obs: Observation, tools: Toolbox, live?: WakeWatcher): Promise<WakeRecord> {
    const stop = new AbortController();
    const why = { reason: '' };
    let grace: ReturnType<typeof setTimeout> | undefined;
    const over = (reason: string) => {
      if (stop.signal.aborted || (why.reason && reason !== 'time' && reason !== 'silent')) return;
      why.reason = reason;
      if (reason === 'game' && this.o.endGraceMs) grace = setTimeout(() => stop.abort(reason), this.o.endGraceMs);
      else stop.abort(reason);
    };
    const began = Date.now();
    // A match with a time budget: what is left of it is this wake-up's limit. Otherwise the agent's own.
    const limitMs = obs.msLeft ?? this.o.turnMs;
    const timer = setTimeout(() => over('time'), limitMs);
    this.o.slot.open(tools, this.o.budgets.toolCallsPerWake, () => over('game'));
    let r: HarnessTurn;
    // A harness has no system prompt of ours: the rules come first in the conversation, and stay at `orewar rules`.
    const opening = this.o.opening ? `${this.o.opening}\n\n` : '';
    const preface = this.o.preface ?? (this.o.system ? `${rulesPreface(this.o.system, this.o.rulesSeen)}\n\n${STANDING_PERMISSION}` : '');
    const prompt = !this.woken && preface ? `${preface}\n\n---\n\n${opening}${obs.text}` : `${!this.woken ? opening : ''}${obs.text}`;
    this.woken = true;
    // Warned once at each share of the match's budgets it falls below during this wake-up, at the end of its next
    // `orewar` answer: so it can write its notes and leave its base program set before a budget cuts it off.
    let spent = 0;
    // Nothing from its model yet: no tokens metered and no game command. Stopped as silent at silentMs.
    const silence = this.o.silentMs !== undefined && this.o.silentMs < limitMs
      ? setTimeout(() => { if (spent === 0 && this.o.slot.calls === 0) over('silent'); }, this.o.silentMs) : undefined;
    const warned = new Set<number>(), warnedTime = new Set<number>();
    const left = () => Math.max(0, (obs.tokensLeft ?? 0) - spent);
    const timeLeft = () => Math.max(0, (obs.msLeft ?? 0) - (Date.now() - began));
    const tokenTotal = obs.tokensLeft !== undefined && obs.tokenBudget ? obs.tokenBudget : 0;
    const timeTotal = obs.msLeft !== undefined && obs.msBudget ? obs.msBudget : 0;
    for (const share of BUDGET_WARNINGS) { // the report already said so
      if (tokenTotal && obs.tokensLeft! < tokenTotal * share) warned.add(share);
      if (timeTotal && obs.msLeft! < timeTotal * share) warnedTime.add(share);
    }
    if (tokenTotal || timeTotal) {
      this.o.slot.footer = () => {
        const out: string[] = [];
        const crossed = tokenTotal ? BUDGET_WARNINGS.filter((share) => !warned.has(share) && left() < tokenTotal * share) : [];
        for (const share of crossed) warned.add(share);
        if (crossed.length) out.push(budgetWarning(left(), tokenTotal, crossed[crossed.length - 1], spent));
        const late = timeTotal ? BUDGET_WARNINGS.filter((share) => !warnedTime.has(share) && timeLeft() < timeTotal * share) : [];
        for (const share of late) warnedTime.add(share);
        if (late.length) out.push(clockWarning(timeLeft(), timeTotal, late[late.length - 1], Date.now() - began));
        return out.join('\n');
      };
    }
    try { r = await this.o.harness.turn(prompt, stop.signal, obs.tokensLeft, (n) => { spent = n; }, live); }
    catch (e) { r = { error: String((e as Error)?.message ?? e).slice(0, 300) }; }
    finally { clearTimeout(timer); clearTimeout(silence); clearTimeout(grace); this.o.slot.close(); this.o.slot.footer = null; }
    const calls = this.o.slot.calls;
    // A harness stopped by the game has not failed: its turn was simply over. One stopped by the clock before its model
    // answered even once has: nothing of the side's own played that wake-up, so it counts toward voiding the match
    // (Qwen 3.8 Max timed out 48 of 52 wake-ups in the bracket of 2026-12-15 and won twice on the starter's code).
    const silent = why.reason === 'silent' || (why.reason === 'time' && calls === 0 && !(r.usage?.calls));
    const waited = Math.round((why.reason === 'silent' ? this.o.silentMs! : limitMs) / 1000);
    // Its model had answered (or it had played), then its provider failed: broken off, to be taken up again, even if it
    // had not yet sent the game a command (Opus's tick-1100 wake-up in 7dw01qy30rzzq508: one call, then the gateway's 402).
    const brokenOff = !!r.error && !why.reason && !permanent(r.error) && (calls > 0 || !!r.usage?.calls);
    const skipped = r.error && !why.reason && calls === 0 && !brokenOff ? `harness failed: ${r.error}`
      : silent ? `no reply from the model within ${waited} s` : undefined;
    // Lost before the model answered at all, and not to a request it would refuse again nor to the match's time budget
    // running out: most likely its provider is down or overloaded, and the same wake-up may work in a while (match.ts
    // pauses the match for it).
    const budgetOut = why.reason === 'time' && obs.msLeft !== undefined;
    const outage = !!skipped && !r.usage?.calls && !budgetOut && (silent || !permanent(r.error ?? ''));
    // It played, then its provider failed before the turn was over: not lost, but broken off (match.ts takes it up again).
    const broken = brokenOff ? r.error : undefined;
    const stopLine = why.reason === 'silent' ? `turn stopped: no reply from the model within ${waited} s`
      : why.reason === 'time' ? (obs.msLeft !== undefined ? 'turn stopped: the time budget for this match is spent' : `turn stopped: ${waited} s are up`) : undefined;
    const transcript = [...(r.transcript ?? []), ...(stopLine ? [{ role: 'system', content: [{ type: 'text', text: stopLine }] }] : [])];
    return {
      transcript, ...(skipped ? { skipped } : {}), ...(outage ? { outage: true } : {}), ...(broken ? { broken } : {}), calls,
      tokens: { input: r.usage?.input ?? 0, output: r.usage?.output ?? 0 },
      ...(r.usage ? { usage: r.usage } : {}),
      ...(r.compacted ? { compacted: true } : {}),
      ...(r.context ? { context: r.context } : {}),
      ...(r.downMs ? { downMs: r.downMs } : {}),
    };
  }

  /**
   * A turn outside the match: its debrief once the match is over, or a new player's setup before its first. The
   * game's commands are closed, the agent's own shell and repository are not. `practice`: tools it may call meanwhile
   * (prep's: simulate_match and the rest), up to `limit` calls; spending them does not end the turn. Ends when the
   * harness is done (and `finish` lets it go), at `ms`, when `stop` aborts, or once it has spent `tokens` (counted by
   * budgetTokens, where the harness can count). With `o`, every `orewar` answer says what is left, and when little is
   * left the agent is interrupted once and told to save its work. Never throws.
   */
  async extraTurn(prompt: string, ms: number, stop?: AbortSignal, practice?: { tools: Toolbox; limit: number }, tokens?: number, o?: ExtraTurnOptions): Promise<HarnessTurn & { late: boolean }> {
    if (stop?.aborted) return { error: 'stopped before it began', late: false };
    const began = Date.now(), endAt = began + ms;
    const lastCallMs = Math.min(LAST_CALL.ms, ms * LAST_CALL.share);
    let spent = 0, late = false, called = false, checks = 0;
    const transcript: unknown[] = [];
    let usage: Usage | undefined, error: string | undefined;
    const msLeft = () => Math.max(0, endAt - Date.now());
    const tokensLeft = () => (tokens === undefined ? Infinity : Math.max(0, tokens - spent));
    const left = () => `about ${tokens === undefined ? '' : `${Math.round(tokensLeft()).toLocaleString('en-US')} tokens and `}${Math.max(1, Math.round(msLeft() / 60_000))} minute${Math.round(msLeft() / 60_000) > 1 ? 's' : ''}`;
    const low = () => msLeft() < ms * LOW || (tokens !== undefined && tokensLeft() < tokens * LOW);
    const nearlyOut = () => msLeft() <= lastCallMs || (tokens !== undefined && tokensLeft() <= tokens * LAST_CALL.tokens);
    if (o) this.o.slot.footer = () => `[${o.label}: ${left()} left${low() ? '. Running low: commit and push your work now' : ''}]`;
    if (practice) this.o.slot.open(practice.tools, practice.limit);
    let next: string | null = prompt;
    try {
      while (next !== null) {
        const ctl = new AbortController();
        let why = '';
        const abort = (reason: string) => { if (!ctl.signal.aborted) { why = reason; ctl.abort(reason); } };
        const timer = setTimeout(() => { late = true; abort('time'); }, msLeft());
        // Once, when little is left: interrupt and say so, rather than let the agent be cut off mid-merge.
        const watch = o && !called ? setInterval(() => { if (nearlyOut()) abort('last call'); }, 250) : undefined;
        const onStop = () => abort('stopped');
        stop?.addEventListener('abort', onStop, { once: true });
        const from = spent;
        try {
          const r = await this.o.harness.turn(next, ctl.signal, tokens === undefined ? undefined : tokensLeft(), (n) => {
            spent = from + n;
            if (o && !called && nearlyOut()) abort('last call');
          });
          transcript.push(...(r.transcript ?? []));
          if (r.usage) { usage = addUsageTo(usage, r.usage); spent = Math.max(spent, from + budgetTokens(r.usage)); }
          if (r.error && why !== 'last call') error = r.error;
        } catch (e) { if (why !== 'last call') error = String((e as Error)?.message ?? e).slice(0, 300); }
        finally { clearTimeout(timer); clearInterval(watch); stop?.removeEventListener('abort', onStop); }
        next = null;
        if (error || why === 'time' || why === 'stopped' || (tokens !== undefined && tokensLeft() <= 0)) break;
        if (o && !called && (why === 'last call' || nearlyOut())) {
          called = true;
          next = o.lastCall(left());
          transcript.push({ role: 'user', content: [{ type: 'text', text: next }] });
        } else if (o?.finish && !why && checks < 2 && !nearlyOut()) {
          checks++;
          next = await o.finish();
          if (next !== null) transcript.push({ role: 'user', content: [{ type: 'text', text: next }] });
        }
      }
    } finally { if (practice) this.o.slot.close(); this.o.slot.footer = null; }
    return { transcript, ...(usage ? { usage } : {}), ...(error ? { error } : {}), late };
  }
}
