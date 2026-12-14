// When an agent is woken. Each agent sets its own rhythm when it ends a turn: how many ticks until its next wake-up,
// and the happenings that wake it sooner. Both stay until it changes them. Nick, 2026-12-14: "When ending its turn
// the agent should be able to specify when it next wants to be woken, and a set of triggers that should wake it early."
import { HARNESS } from '../config';
import type { Match } from '../sim/sim';
import { KIND } from '../sim/vision';

/** What can wake an agent early, and what each means, as the agent is told. */
export const TRIGGERS = {
  base_hit: 'your base takes damage',
  enemy_near_base: `an enemy bot comes within ${HARNESS.wake.nearBase} cells of your base, in sight`,
  enemy_seen: 'one of your bots sights an enemy unit for the first time',
  enemy_base_found: 'an enemy base is found',
  bot_lost: 'one of your bots is destroyed or taken over',
  deposit_found: 'a deposit your side has not seen before comes into sight',
  wreck_delivered: 'a wreck is delivered to your base',
  queue_empty: 'your factory queue runs out',
  dm: 'a direct message arrives',
} as const;
export type Trigger = keyof typeof TRIGGERS;
export const TRIGGER_NAMES = Object.keys(TRIGGERS) as Trigger[];
/** What wakes an agent early until it says otherwise: nothing it chose. It is woken on the clock until it asks for more,
 *  except that a hit on its base always wakes it (ALWAYS_TEXT). */
export const DEFAULT_TRIGGERS: readonly Trigger[] = [];
/** How the agent is told that base_hit is always on. */
export const ALWAYS_TEXT = `A hit on your base always wakes you, even when base_hit is not in your wake_on, but no sooner than ${HARNESS.wake.baseHitGap} ticks after your last wake-up (${HARNESS.wake.minGap} if you list base_hit yourself).`;

export interface WakePlan { every: number; on: Trigger[] }

/** Reads end_turn's next_wake and wake_on. Answers the plan they make from `now`, or an error to tell the agent. */
export function parsePlan(a: { next_wake?: unknown; wake_on?: unknown }, now: WakePlan, wakeInterval: number): WakePlan | string {
  const W = HARNESS.wake;
  let every = now.every, on = now.on;
  if (a.next_wake !== undefined && a.next_wake !== null) {
    const n = typeof a.next_wake === 'string' && /^\d+$/.test(a.next_wake.trim()) ? Number(a.next_wake) : a.next_wake;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < W.minTicks || n > W.maxTicks) return `next_wake: a whole number of ticks from ${W.minTicks} to ${W.maxTicks} (usual: ${wakeInterval})`;
    every = n;
  }
  if (a.wake_on !== undefined && a.wake_on !== null) {
    // The dev box's command line passes a list as text: "base_hit,dm" is taken as well as ["base_hit","dm"].
    const list = typeof a.wake_on === 'string' ? a.wake_on.split(',').map((s) => s.trim()).filter(Boolean) : a.wake_on;
    if (!Array.isArray(list)) return `wake_on: a list of triggers, from ${TRIGGER_NAMES.join(', ')}`;
    const bad = list.filter((t) => !(TRIGGER_NAMES as unknown[]).includes(t));
    if (bad.length) return `wake_on: no such trigger ${bad.map((b) => JSON.stringify(b)).join(', ')}. Triggers: ${TRIGGER_NAMES.join(', ')}`;
    on = [...new Set(list as Trigger[])];
  }
  return { every, on };
}

export const planText = (p: WakePlan): string => `in ${p.every} ticks${p.on.length ? `, or sooner on ${p.on.join(', ')}` : ''}`;

/**
 * One faction's wake-ups: when the next is due, and what has happened since the last that its triggers ask to be
 * woken for. Call afterTick() after every tick and due() before each.
 */
export class WakeSchedule {
  plan: WakePlan;
  nextAt = 0;
  lastAt = 0;
  /** Triggers that fired since the last wake-up, each with what happened, first first. */
  fired: { trigger: Trigger; text: string; /** fired without being asked for: a base hit */ always?: boolean }[] = [];
  private eventsSeen = 0;
  private deposits: Set<number> | null = null;
  private near = new Set<number>();
  private queued = false;

  constructor(readonly faction: number, wakeInterval: number) { this.plan = { every: wakeInterval, on: [...DEFAULT_TRIGGERS] }; }

  /** Woken now when its time has come, or when a trigger it set has fired and its last wake-up is far enough back. */
  due(tick: number): boolean {
    if (tick >= this.nextAt || !this.fired.length) return tick >= this.nextAt;
    // Only the base hit it did not ask for: that waits out the longer gap.
    const gap = this.fired.every((f) => f.always) ? HARNESS.wake.baseHitGap : HARNESS.wake.minGap;
    return tick - this.lastAt >= gap;
  }

  /** It was woken at `tick` and ended the turn with `plan`. */
  woke(tick: number, plan: WakePlan): void {
    this.plan = plan;
    this.lastAt = tick;
    this.nextAt = tick + plan.every;
    this.fired = [];
  }

  /** The reasons this wake-up came early, for the report; empty for a wake-up on schedule. */
  reasons(tick: number): string[] { return tick >= this.nextAt ? [] : this.fired.map((f) => `${f.trigger}: ${f.text}`); }

  private fire(trigger: Trigger, text: string): void {
    if (this.fired.some((f) => f.trigger === trigger)) return;
    if (this.plan.on.includes(trigger)) this.fired.push({ trigger, text });
    else if (trigger === 'base_hit') this.fired.push({ trigger, text, always: true });
  }

  dm(from: string, tick: number): void { this.fire('dm', `a message from ${from} at tick ${tick}`); }

  /** Looks at what the tick just played did to this faction. */
  afterTick(m: Match): void {
    const s = m.state, fi = this.faction, f = s.factions[fi];
    if (!f) return;
    for (; this.eventsSeen < f.events.length; this.eventsSeen++) {
      const e = f.events[this.eventsSeen];
      if (e.type === 'base_hit') this.fire('base_hit', `your base took damage at tick ${e.tick}`);
      else if (e.type === 'sighted' && e.kind === 'base') this.fire('enemy_base_found', `the base of ${s.factions[e.faction!]?.name ?? '?'} is at (${e.x},${e.y})`);
      else if (e.type === 'sighted' && e.by !== f.baseId) this.fire('enemy_seen', `your unit ${e.by} sighted unit ${e.id} at (${e.x},${e.y}) at tick ${e.tick}`);
      else if (e.type === 'lost') this.fire('bot_lost', `unit ${e.id} lost at (${e.x},${e.y}) at tick ${e.tick}`);
      else if (e.type === 'captured') this.fire('wreck_delivered', `wreck ${e.id} delivered at tick ${e.tick}`);
    }
    const base = m.unit(f.baseId);
    const seen = this.plan.on.includes('enemy_near_base') || this.plan.on.includes('deposit_found') ? m.sightOf(fi) : [];
    if (base && this.plan.on.includes('enemy_near_base')) {
      const r = HARNESS.wake.nearBase, now = new Set<number>();
      for (const v of seen) {
        if (v.kind !== KIND.BOT || v.faction === fi || Math.max(Math.abs(v.x - base.x), Math.abs(v.y - base.y)) > r) continue;
        now.add(v.id);
        if (!this.near.has(v.id)) this.fire('enemy_near_base', `an enemy bot, unit ${v.id}, at (${v.x},${v.y}) at tick ${s.tick}`);
      }
      this.near = now;
    }
    if (this.plan.on.includes('deposit_found')) {
      const known = this.deposits ?? new Set(m.recall(fi).deposits.keys());
      for (const v of seen) {
        if (v.kind !== KIND.ORE && v.kind !== KIND.CRYSTAL) continue;
        const key = v.y * m.map.width + v.x;
        if (known.has(key)) continue;
        known.add(key);
        if (this.deposits) this.fire('deposit_found', `${v.kind === KIND.CRYSTAL ? 'crystal' : 'ore'} at (${v.x},${v.y}) at tick ${s.tick}`);
      }
      this.deposits = known;
    }
    const queued = f.queue.length > 0;
    if (this.queued && !queued) this.fire('queue_empty', `the factory queue ran out at tick ${s.tick}`);
    this.queued = queued;
  }
}
