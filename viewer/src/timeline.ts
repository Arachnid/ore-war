// The timeline's events: objective things the simulator recorded, gathered from a replay so they can be
// marked on the scrub bar, filtered and jumped to. Pure (no DOM), so Node tests and a script can use it.
// Every event is a fact the replay holds or that follows from it by arithmetic (who was within sight of
// whom); nothing here says what anything meant.
import { dist2, lineOfSight } from '../../src/sim/geometry';
import type { ReplayModel, UnitView } from './model';

export const TIMELINE_KINDS = ['wake', 'contact', 'reflashed', 'seized', 'delivered', 'studied', 'baseHit', 'destroyed', 'eliminated'] as const;
export type TimelineKind = (typeof TIMELINE_KINDS)[number];
export const KIND_LABELS: Record<TimelineKind, string> = {
  wake: 'agent wake-ups', contact: 'first contact', reflashed: 'reflashed by own side', seized: 'seized (changed side)',
  delivered: 'wrecks hauled in', studied: 'captured wreck read', baseHit: 'base hit', destroyed: 'bot destroyed', eliminated: 'base destroyed',
};
/** Rows of the strip, top to bottom, and the kinds drawn in each. A base destroyed is drawn across every row. */
export const LANES: readonly { name: string; kinds: readonly TimelineKind[] }[] = [
  { name: 'agents', kinds: ['wake'] },
  { name: 'contact', kinds: ['contact'] },
  { name: 'flashing', kinds: ['reflashed', 'seized'] },
  { name: 'hauling', kinds: ['delivered', 'studied'] },
  { name: 'bases hit', kinds: ['baseHit'] },
  { name: 'bots destroyed', kinds: ['destroyed'] },
];
/** Shots at one base no more than this many ticks apart are one burst. */
export const BURST_GAP = 100;

export interface TimelineEvent {
  /** Position in the full, unfiltered list: a stable handle for scripts. */
  index: number;
  kind: TimelineKind;
  frame: number;
  /** For a burst of shots at a base: the frame of its last shot. */
  endFrame?: number;
  /** The faction it happened to or that did it: the marker's colour, and what the faction filter tests. */
  faction: number;
  /** The other faction involved, when there is one: who shot, whose bot was seized or hauled in, who was seen.
   *  A first contact is shown when either faction is. */
  other?: number[];
  /** The unit at the centre of it (the one seen first, for a contact), and where. */
  id?: number; x?: number; y?: number;
  /** For a burst: how many shots and how much damage. */
  shots?: number; damage?: number;
  text: string;
}
/** What to leave out. Empty means everything is shown. */
export interface TimelineFilter { hideKinds?: readonly TimelineKind[]; hideFactions?: readonly number[] }

export function matches(e: TimelineEvent, f: TimelineFilter): boolean {
  if (f.hideKinds?.includes(e.kind)) return false;
  const hidden = f.hideFactions ?? [];
  if (!hidden.includes(e.faction)) return true;
  return e.kind === 'contact' && !!e.other?.some((o) => !hidden.includes(o));
}
export function filterEvents(events: readonly TimelineEvent[], f: TimelineFilter): TimelineEvent[] { return events.filter((e) => matches(e, f)); }

/** Horizontal position of a frame on a strip `width` pixels wide whose ends are `pad` pixels in (the range input's thumb). */
export function frameToX(frame: number, length: number, width: number, pad: number): number {
  return pad + (frame / Math.max(1, length - 1)) * Math.max(0, width - 2 * pad);
}
export function xToFrame(x: number, length: number, width: number, pad: number): number {
  const f = ((x - pad) / Math.max(1, width - 2 * pad)) * Math.max(0, length - 1);
  return Math.max(0, Math.min(length - 1, Math.round(f)));
}

export interface Bucket { lane: number; px: number; events: TimelineEvent[]; factions: number[] }
/** Events grouped per lane and per whole pixel, so that thousands of events on a long match draw as at most one
 *  mark per pixel per row. A burst covers every pixel from its first to its last shot. Base-destroyed events
 *  get lane -1. Factions are listed in the order they first appear in the bucket. */
export function bucket(events: readonly TimelineEvent[], length: number, width: number, pad: number): Bucket[] {
  const laneOf = new Map<TimelineKind, number>();
  LANES.forEach((l, i) => l.kinds.forEach((k) => laneOf.set(k, i)));
  const out = new Map<string, Bucket>();
  for (const e of events) {
    const lane = laneOf.get(e.kind) ?? -1;
    const a = Math.floor(frameToX(e.frame, length, width, pad)), b = Math.floor(frameToX(e.endFrame ?? e.frame, length, width, pad));
    for (let px = a; px <= b; px++) {
      const key = `${lane}:${px}`;
      let k = out.get(key);
      if (!k) out.set(key, (k = { lane, px, events: [], factions: [] }));
      k.events.push(e);
      for (const f of e.kind === 'contact' ? [e.faction, ...(e.other ?? [])] : [e.faction]) if (!k.factions.includes(f)) k.factions.push(f);
    }
  }
  return [...out.values()].sort((p, q) => p.lane - q.lane || p.px - q.px);
}
/** The events under a pixel, within `slack` pixels either side: from the nearest bucket in that lane. */
export function eventsNear(buckets: readonly Bucket[], lane: number, px: number, slack = 2): TimelineEvent[] {
  let best: Bucket | undefined;
  for (const b of buckets) if ((b.lane === lane || b.lane === -1) && Math.abs(b.px - px) <= slack && (!best || Math.abs(b.px - px) < Math.abs(best.px - px) || (b.lane === -1 && b.px === best.px))) best = b;
  return best ? best.events : [];
}

/** Every timeline event in a replay, in frame order (ties keep the order the simulator recorded them). */
export function timelineEvents(model: ReplayModel): TimelineEvent[] { return [...new TimelineBuilder(model).events()]; }

type Raw = Omit<TimelineEvent, 'index'>;
/** An event with its place among those of the same frame: wake-ups (0, in the replay's order), then what the
 *  simulator recorded and bursts of shots (1, in the order they were recorded or ended), then first contacts (2). */
interface Keyed { e: TimelineEvent; cls: number; seq: number }
const before = (a: Keyed, b: Keyed) => a.e.frame - b.e.frame || a.cls - b.cls || a.seq - b.seq;
const LATER = 2 ** 40; // sorts what is not settled yet after everything that is

/**
 * The timeline's events, kept up to date as the model grows. `update()` reads only the wake-ups and ticks that
 * have arrived since the last call, so following a match in progress costs what the new lines cost. For the
 * same lines the list is the same however they arrived, in one piece or many.
 *
 * Two kinds of event are not settled while a match runs, and are worked out afresh at each call from what there
 * is: a wake-up whose tick has not been recorded yet (it stands at the last frame), and a burst of shots at a
 * base that may still go on. Because a burst is filed at the frame of its first shot once it ends, `index` is a
 * stable handle only for a finished match.
 */
export class TimelineBuilder {
  private fixed: Keyed[] = []; // in order
  private list: TimelineEvent[] = [];
  private seq = 0;
  private wakesDone = 0; // wake-ups whose frame is settled
  private ticksDone = 0;
  private open = new Map<number, Raw & { from: Set<number> }>(); // base id -> burst in progress
  private bases = new Map<number, number>(); // base id -> faction
  private found = new Set<string>(); // pairs of factions that have met
  private sightOf = new Map<string, number>();
  private seenVersion = -1;

  constructor(private model: ReplayModel) { this.update(); }

  /** The events, in order. The array is replaced, not changed, by an `update` that finds something new. */
  events(): readonly TimelineEvent[] { return this.list; }

  private name(f: number | undefined): string { return this.model.factions[f ?? -1]?.name ?? 'unknown'; }
  private names(fs: number[]): string { return fs.map((f) => this.name(f)).join(' and '); }
  private unitName(id: number): string { const k = this.model.known(id); return k?.kind === 'bot' ? this.model.botName(id) : k ? `base #${id}` : `#${id}`; }
  /** Which faction a unit was on at a frame (a unit that died this tick is still in the previous frame). */
  private factionAt(frame: number, id: number): number | undefined {
    const ticks = this.model.replay.ticks;
    for (const f of [frame, frame - 1]) { const row = ticks[f]?.units.find((r) => r[0] === id); if (row) return row[2]; }
    return this.model.known(id)?.faction;
  }

  private put(e: Raw, cls: number, seq: number): void {
    const k: Keyed = { e: { index: -1, ...e }, cls, seq };
    let lo = 0, hi = this.fixed.length; // nearly always the end
    if (hi && before(this.fixed[hi - 1], k) <= 0) lo = hi;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (before(this.fixed[mid], k) <= 0) lo = mid + 1; else hi = mid; }
    this.fixed.splice(lo, 0, k);
  }

  /** A wake-up, and each captured enemy wreck its agent read then. */
  private wake(w: ReplayModel['replay']['wakes'][number], frame: number): Raw[] {
    const read = (w.studied ?? []).map((s): Raw => ({
      kind: 'studied', frame, faction: w.faction, other: [s.from], id: s.id,
      text: `${this.name(w.faction)}'s agent read the captured wreck of ${this.name(s.from)}'s ${s.design} #${s.id}: its memory, variables and program`,
    }));
    return [this.wakeLine(w, frame), ...read];
  }
  private wakeLine(w: ReplayModel['replay']['wakes'][number], frame: number): Raw {
    const parts = w.skipped ? [`skipped: ${w.skipped}`] : [`${w.commands.length} command${w.commands.length === 1 ? '' : 's'}`, ...(w.dms.length ? [`${w.dms.length} message${w.dms.length === 1 ? '' : 's'} sent`] : [])];
    return { kind: 'wake', frame, faction: w.faction, text: `${this.name(w.faction)}'s agent woke (${parts.join(', ')})` };
  }

  private burst(id: number): Raw {
    const { from, ...b } = this.open.get(id)!;
    const other = list(from), m = this.model;
    const span = b.endFrame! > b.frame ? `ticks ${m.tickOf(b.frame)}–${m.tickOf(b.endFrame!)}` : `tick ${m.tickOf(b.frame)}`;
    return { ...b, other, text: `${this.name(b.faction)}'s base hit ${b.shots} time${b.shots === 1 ? '' : 's'} for ${b.damage} damage by ${this.names(other)} (${span})` };
  }
  private close(id: number): void { const e = this.burst(id); this.open.delete(id); this.put(e, 1, this.seq++); }

  /** Simulator events of one frame, and shots at bases gathered into bursts. */
  private tick(frame: number): void {
    const ticks = this.model.replay.ticks, t = ticks[frame];
    for (const r of t.units) if (r[1]) this.bases.set(r[0], r[2]);
    for (const [id, b] of this.open) if (frame - b.endFrame! > BURST_GAP) this.close(id);
    for (const [from, to, damage] of t.shots) {
      const owner = this.bases.get(to);
      if (owner === undefined) continue;
      let b = this.open.get(to);
      if (!b) {
        const row = t.units.find((r) => r[0] === to) ?? ticks[frame - 1]?.units.find((r) => r[0] === to);
        this.open.set(to, (b = { kind: 'baseHit', frame, endFrame: frame, faction: owner, id: to, x: row?.[3], y: row?.[4], shots: 0, damage: 0, text: '', from: new Set() }));
      }
      b.endFrame = frame; b.shots!++; b.damage! += damage;
      const f = this.factionAt(frame, from);
      if (f !== undefined) b.from.add(f);
    }
    const push = (e: Raw) => this.put(e, 1, this.seq++);
    for (const e of t.ev) {
      const at = { frame, faction: e.faction ?? -1, id: e.id, x: e.x, y: e.y };
      switch (e.type) {
        case 'died': {
          const by = list(t.shots.filter((s) => s[1] === e.id).map((s) => this.factionAt(frame, s[0])));
          push({ kind: 'destroyed', ...at, other: by, text: `${this.name(e.faction)} lost ${this.unitName(e.id!)}${by.length ? ` (shot by ${this.names(by)})` : ''}` });
          break;
        }
        case 'eliminated': {
          if (this.open.has(e.id!)) this.close(e.id!);
          const row = ticks[frame - 1]?.units.find((r) => r[0] === e.id);
          push({ kind: 'eliminated', ...at, x: row?.[3], y: row?.[4], text: `${this.name(e.faction)}'s base was destroyed: ${this.name(e.faction)} is eliminated` });
          break;
        }
        case 'flashed':
          if (e.from !== undefined && e.from !== e.faction) push({ kind: 'seized', ...at, other: [e.from], text: `${this.name(e.faction)} flashed ${this.name(e.from)}'s ${this.unitName(e.id!)}, which changed side` });
          else push({ kind: 'reflashed', ...at, text: `${this.name(e.faction)} reflashed its own ${this.unitName(e.id!)} in the field` });
          break;
        case 'delivered': {
          const k = this.model.known(e.id!), from = k?.faction;
          push({ kind: 'delivered', ...at, other: from === undefined ? [] : [from], text: `${this.name(e.faction)} hauled in the wreck of ${from === undefined ? '' : this.name(from) + "'s "}${this.unitName(e.id!)}` });
          break;
        }
      }
    }
    const n = this.model.factions.length;
    if (this.found.size < (n * (n - 1)) / 2) for (const c of contactsAt(this.model, frame, this.found, this.sightOf)) this.put(c, 2, this.seq++);
  }

  /** Take in what the model has gained since the last call. Returns whether there was anything. */
  update(): boolean {
    const m = this.model, { wakes, ticks } = m.replay;
    if (this.seenVersion === m.version && this.ticksDone === ticks.length && this.wakesDone === wakes.length) return false;
    this.seenVersion = m.version;
    for (; this.ticksDone < ticks.length; this.ticksDone++) this.tick(this.ticksDone);
    // Wake-ups whose tick has been recorded (or passed) have their frame for good.
    const lastTick = ticks.length ? ticks[ticks.length - 1].t : -Infinity;
    while (this.wakesDone < wakes.length && wakes[this.wakesDone].tick <= lastTick) {
      const w = wakes[this.wakesDone];
      for (const e of this.wake(w, frameOfTick(m, w.tick))) this.put(e, 0, this.wakesDone);
      this.wakesDone++;
    }
    // The rest stand where a reading of the replay so far would put them.
    const loose: Keyed[] = [];
    for (let i = this.wakesDone; i < wakes.length; i++) for (const e of this.wake(wakes[i], frameOfTick(m, wakes[i].tick))) loose.push({ e: { index: -1, ...e }, cls: 0, seq: i });
    let k = 0;
    for (const id of this.open.keys()) loose.push({ e: { index: -1, ...this.burst(id) }, cls: 1, seq: LATER + k++ });
    loose.sort(before);
    const out: TimelineEvent[] = [];
    let j = 0;
    for (const f of this.fixed) {
      while (j < loose.length && before(loose[j], f) < 0) out.push(loose[j++].e);
      out.push(f.e);
    }
    while (j < loose.length) out.push(loose[j++].e);
    for (let i = 0; i < out.length; i++) out[i].index = i;
    this.list = out;
    return true;
  }
}
const list = (fs: Iterable<number | undefined>) => [...new Set([...fs].filter((f): f is number => f !== undefined))].sort((a, b) => a - b);

/** The frame of the first recorded tick at or after `tick`. */
export function frameOfTick(model: ReplayModel, tick: number): number {
  const ticks = model.replay.ticks;
  let lo = 0, hi = ticks.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (ticks[mid].t < tick) lo = mid + 1; else hi = mid; }
  return Math.min(lo, Math.max(0, ticks.length - 1));
}

/** For each pair of factions, the first frame at which a unit of one stood within sight of a unit of the other:
 *  within its sensor radius (a base's sight for a base) with no mountain between, as the simulator decides sight,
 *  taken at the positions the tick record holds. Whether the faction was told (its unit linked) does not matter. */
export function firstContacts(model: ReplayModel): Omit<TimelineEvent, 'index'>[] {
  const n = model.factions.length, pairs = (n * (n - 1)) / 2;
  const found = new Set<string>(), sightOf = new Map<string, number>(), out: Omit<TimelineEvent, 'index'>[] = [];
  for (let frame = 0; frame < model.length && found.size < pairs; frame++) out.push(...contactsAt(model, frame, found, sightOf));
  return out;
}

/** The first contacts made at one frame between factions not yet in `found`, which they are added to. */
function contactsAt(model: ReplayModel, frame: number, found: Set<string>, sightOf: Map<string, number>): Omit<TimelineEvent, 'index'>[] {
  const map = model.map;
  const clear = (x: number, y: number) => x >= 0 && y >= 0 && x < map.width && y < map.height && map.rows[y][x] !== '#'
    && (map.rows[y][x] !== '^' || model.tree(y * map.width + x, frame).hp <= 0); // a standing tree blocks sight as rock does
  const sight = (kind: number, partsDesign: number) => {
    const key = `${kind}:${partsDesign}`;
    let r = sightOf.get(key);
    if (r === undefined) sightOf.set(key, (r = model.sight({ parts: kind ? null : model.design(partsDesign)?.parts ?? null } as UnitView)));
    return r;
  };
  const out: Omit<TimelineEvent, 'index'>[] = [];
  const name = (f: number) => model.factions[f]?.name ?? 'unknown';
  const units = model.replay.ticks[frame].units;
  const seen: { a: number[]; b: number[] }[] = [];
  // In the order the tick record lists units, seer first: the first pair found for two factions is the one reported.
  for (const a of units) for (const b of units) {
    if (a[2] === b[2]) continue;
    const key = `${Math.min(a[2], b[2])}:${Math.max(a[2], b[2])}`;
    if (found.has(key) || seen.some((s) => `${Math.min(s.a[2], s.b[2])}:${Math.max(s.a[2], s.b[2])}` === key)) continue;
    const r = sight(a[1], a[13]);
    if (dist2(a[3], a[4], b[3], b[4]) > r * r || !lineOfSight(clear, a[3], a[4], b[3], b[4])) continue;
    seen.push({ a, b });
  }
  for (const { a, b } of seen) {
    found.add(`${Math.min(a[2], b[2])}:${Math.max(a[2], b[2])}`);
    const what = (r: number[]) => `${name(r[2])} ${r[1] ? 'base' : model.design(r[13])?.name ?? 'bot'} #${r[0]}`;
    out.push({ kind: 'contact', frame, faction: a[2], other: [b[2]], id: b[0], x: b[3], y: b[4],
      text: `First contact between ${name(a[2])} and ${name(b[2])}: ${what(a)} at ${a[3]}, ${a[4]} had ${what(b)} at ${b[3]}, ${b[4]} within sight` });
  }
  return out;
}
