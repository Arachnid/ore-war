// When an agent is woken. Each agent sets its own rhythm when it ends a turn: how many ticks until its next wake-up.
// Its base program wakes it sooner by calling wake(code). Nick, 2026-12-14: "When ending its turn the agent should be
// able to specify when it next wants to be woken", then "can we simplify the wake stuff a lot? What if we just let
// the base script wake the agent with an API call?" That replaced the list of wake_on triggers: whatever the agent
// wants to be woken for, its base program watches for and calls wake().
import { HARNESS } from '../config';
import type { Match } from '../sim/sim';

/** How the agent is told what wakes it early. */
export const WAKE_TEXT = `Your base program wakes you sooner by calling wake(code), with any code of its choosing: you are woken no sooner than ${HARNESS.wake.minGap} ticks after your last wake-up, and the report begins with each call and its code (calls before then are kept and woken for together). So put what matters to you in your base program: a hit point drop, an enemy in survey(), a radio word your bots send, a queue run dry. Each wake-up spends your token budget, so a base program that calls wake() too often spends it for you.`;
/** How the agent is told that a base hit always wakes it. */
/** What end_turn's answer ends with in a match. Muse Spark Open, told only "turn ended", went on running `echo wait`
 *  in the same turn until it was stopped, at every wake-up (match tp670z6jttybpggo, 2026-12-15). */
export const STOP_NOW = 'Your turn is over: stop now, with no more commands of any kind (shell ones included). There is nothing to wait for: your next wake-up comes to you as a new message.';
/** What it ends with instead in a dev box, whose harness is stopped within a second of it (HARNESS.devbox.endGraceMs).
 *  GLM 5.3 ran `git push` after end_turn and was stopped mid-push; commands sent in the same reply as end_turn were
 *  cut off the same way (trace review of 2026-12-15). */
export const STOP_NOW_BOX = 'Call nothing more, shell commands included: your harness is stopped within a second. Commit and push before end_turn, not after. Your next wake-up comes to you as a new message.';

export const ALWAYS_TEXT = `A hit on your base always wakes you, even if your base program does not call wake(), but no sooner than ${HARNESS.wake.baseHitGap} ticks after your last wake-up.`;

export interface WakePlan { every: number }

/** Reads end_turn's next_wake. Answers the plan it makes from `now`, or an error to tell the agent. */
export function parsePlan(a: { next_wake?: unknown; wake_on?: unknown }, now: WakePlan, wakeInterval: number): WakePlan | string {
  const W = HARNESS.wake;
  if (a.wake_on !== undefined && a.wake_on !== null) return 'wake_on is gone: nothing but next_wake is set here. Your base program wakes you sooner by calling wake(code).';
  let every = now.every;
  if (a.next_wake !== undefined && a.next_wake !== null) {
    const n = typeof a.next_wake === 'string' && /^\d+$/.test(a.next_wake.trim()) ? Number(a.next_wake) : a.next_wake;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < W.minTicks || n > W.maxTicks) return `next_wake: a whole number of ticks from ${W.minTicks} to ${W.maxTicks} (usual: ${wakeInterval})`;
    every = n;
  }
  return { every };
}

export const planText = (p: WakePlan): string => `in ${p.every} ticks, or sooner if your base program calls wake()`;

/** Most wake() calls listed in one report; the rest are counted. */
export const MAX_LISTED = 5;

/**
 * One faction's wake-ups: when the next is due, and what has happened since the last that wakes it early: its base
 * program's wake() calls and hits on its base. Call afterTick() after every tick and due() before each.
 */
export class WakeSchedule {
  plan: WakePlan;
  nextAt = 0;
  lastAt = 0;
  /** The first wake() calls since the last wake-up (MAX_LISTED at most), the tick and the code of each; and how many
   *  there were in all, and the tick of the last. */
  calls: { tick: number; code: number }[] = [];
  called = 0;
  lastCall = -1;
  /** The first hit on the base since the last wake-up. */
  hit: number | null = null;
  private eventsSeen = 0;

  constructor(readonly faction: number, wakeInterval: number) { this.plan = { every: wakeInterval }; }

  /** Woken now when its time has come, when its base program asked and its last wake-up is far enough back, or when
   *  its base was hit and the longer gap has passed. */
  due(tick: number): boolean {
    if (tick >= this.nextAt) return true;
    if (this.calls.length) return tick - this.lastAt >= HARNESS.wake.minGap;
    return this.hit !== null && tick - this.lastAt >= HARNESS.wake.baseHitGap;
  }

  /** It was woken at `tick` and ended the turn with `plan`. */
  woke(tick: number, plan: WakePlan): void {
    this.plan = plan;
    this.lastAt = tick;
    this.nextAt = tick + plan.every;
    this.calls = [];
    this.called = 0;
    this.hit = null;
  }

  /** The reasons this wake-up came early, for the report; empty for a wake-up on schedule. */
  reasons(tick: number): string[] {
    if (tick >= this.nextAt) return [];
    const out = this.calls.map((c) => `your base program called wake(${c.code}) at tick ${c.tick}`);
    if (this.called > this.calls.length) out.push(`and ${this.called - this.calls.length} more wake() calls, the last at tick ${this.lastCall}`);
    // Review of 2026-12-15: "took damage at tick 560" read at a later wake-up as a hit just now.
    if (this.hit !== null) out.push(`your base took damage at tick ${this.hit}, the first hit since your last wake-up (a hit wakes you no sooner than ${HARNESS.wake.baseHitGap} ticks after your last wake-up)`);
    return out;
  }

  /** Looks at what the tick just played did to this faction. */
  afterTick(m: Match): void {
    const f = m.state.factions[this.faction];
    if (!f) return;
    for (; this.eventsSeen < f.events.length; this.eventsSeen++) {
      const e = f.events[this.eventsSeen];
      if (e.type === 'wake') {
        if (this.calls.length < MAX_LISTED) this.calls.push({ tick: e.tick, code: e.amount ?? 0 });
        this.called++;
        this.lastCall = e.tick;
      }
      else if (e.type === 'base_hit' && this.hit === null) this.hit = e.tick;
    }
  }
}
