// The timeline's events: objective things the simulator recorded, gathered from a replay so they can be
// marked on the scrub bar, filtered and jumped to. Pure (no DOM), so Node tests and a script can use it.
// Every event is a fact the replay holds or that follows from it by arithmetic (who was within sight of
// whom); nothing here says what anything meant.
import { dist2, lineOfSight } from '../../src/sim/geometry';
import type { ReplayModel, UnitView } from './model';

export const TIMELINE_KINDS = ['wake', 'contact', 'reflashed', 'seized', 'delivered', 'consumed', 'baseHit', 'destroyed', 'eliminated'] as const;
export type TimelineKind = (typeof TIMELINE_KINDS)[number];
export const KIND_LABELS: Record<TimelineKind, string> = {
  wake: 'agent wake-ups', contact: 'first contact', reflashed: 'reflashed by own side', seized: 'seized (changed side)',
  delivered: 'wrecks hauled in', consumed: 'dry bots hauled in', baseHit: 'base hit', destroyed: 'bot destroyed', eliminated: 'base destroyed',
};
/** Rows of the strip, top to bottom, and the kinds drawn in each. A base destroyed is drawn across every row. */
export const LANES: readonly { name: string; kinds: readonly TimelineKind[] }[] = [
  { name: 'agents', kinds: ['wake'] },
  { name: 'contact', kinds: ['contact'] },
  { name: 'flashing', kinds: ['reflashed', 'seized'] },
  { name: 'hauling', kinds: ['delivered', 'consumed'] },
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
export function timelineEvents(model: ReplayModel): TimelineEvent[] {
  const { replay } = model, name = (f: number | undefined) => model.factions[f ?? -1]?.name ?? 'unknown';
  const out: Omit<TimelineEvent, 'index'>[] = [];
  const unitName = (id: number) => { const k = model.known(id); return k ? `${k.kind === 'base' ? 'base' : k.design} #${id}` : `#${id}`; };
  const ticks = replay.ticks;
  // Which faction a unit was on at a frame (a unit that died this tick is still in the previous frame).
  const factionAt = (frame: number, id: number): number | undefined => {
    for (const f of [frame, frame - 1]) { const row = ticks[f]?.units.find((r) => r[0] === id); if (row) return row[2]; }
    return model.known(id)?.faction;
  };
  const bases = new Map<number, number>(); // base id -> faction
  for (const t of ticks) for (const r of t.units) if (r[1]) bases.set(r[0], r[2]);
  const list = (fs: Iterable<number | undefined>) => [...new Set([...fs].filter((f): f is number => f !== undefined))].sort((a, b) => a - b);
  const names = (fs: number[]) => fs.map(name).join(' and ');

  // Agent wake-ups.
  for (const w of replay.wakes) {
    const frame = frameOfTick(model, w.tick);
    const parts = w.skipped ? [`skipped: ${w.skipped}`] : [`${w.commands.length} command${w.commands.length === 1 ? '' : 's'}`, ...(w.dms.length ? [`${w.dms.length} message${w.dms.length === 1 ? '' : 's'} sent`] : [])];
    out.push({ kind: 'wake', frame, faction: w.faction, text: `${name(w.faction)}'s agent woke (${parts.join(', ')})` });
  }

  // Simulator events, and shots at bases gathered into bursts.
  const open = new Map<number, Omit<TimelineEvent, 'index'> & { from: Set<number> }>(); // base id -> burst in progress
  const close = (id: number) => {
    const b = open.get(id)!;
    open.delete(id);
    const other = list(b.from);
    const span = b.endFrame! > b.frame ? `ticks ${model.tickOf(b.frame)}–${model.tickOf(b.endFrame!)}` : `tick ${model.tickOf(b.frame)}`;
    out.push({ kind: 'baseHit', frame: b.frame, endFrame: b.endFrame, faction: b.faction, other, id, x: b.x, y: b.y, shots: b.shots, damage: b.damage,
      text: `${name(b.faction)}'s base hit ${b.shots} time${b.shots === 1 ? '' : 's'} for ${b.damage} damage by ${names(other)} (${span})` });
  };
  ticks.forEach((t, frame) => {
    for (const [id, b] of open) if (frame - b.endFrame! > BURST_GAP) close(id);
    for (const [from, to, damage] of t.shots) {
      const owner = bases.get(to);
      if (owner === undefined) continue;
      let b = open.get(to);
      if (!b) {
        const row = t.units.find((r) => r[0] === to) ?? ticks[frame - 1]?.units.find((r) => r[0] === to);
        open.set(to, (b = { kind: 'baseHit', frame, endFrame: frame, faction: owner, id: to, x: row?.[3], y: row?.[4], shots: 0, damage: 0, text: '', from: new Set() }));
      }
      b.endFrame = frame; b.shots!++; b.damage! += damage;
      const f = factionAt(frame, from);
      if (f !== undefined) b.from.add(f);
    }
    for (const e of t.ev) {
      const at = { frame, faction: e.faction ?? -1, id: e.id, x: e.x, y: e.y };
      switch (e.type) {
        case 'died': {
          const by = list(t.shots.filter((s) => s[1] === e.id).map((s) => factionAt(frame, s[0])));
          out.push({ kind: 'destroyed', ...at, other: by, text: `${name(e.faction)} lost ${unitName(e.id!)}${by.length ? ` (shot by ${names(by)})` : ''}` });
          break;
        }
        case 'eliminated': {
          if (open.has(e.id!)) close(e.id!);
          const row = ticks[frame - 1]?.units.find((r) => r[0] === e.id);
          out.push({ kind: 'eliminated', ...at, x: row?.[3], y: row?.[4], text: `${name(e.faction)}'s base was destroyed: ${name(e.faction)} is eliminated` });
          break;
        }
        case 'flashed':
          if (e.from !== undefined && e.from !== e.faction) out.push({ kind: 'seized', ...at, other: [e.from], text: `${name(e.faction)} flashed ${name(e.from)}'s ${unitName(e.id!)}, which changed side` });
          else out.push({ kind: 'reflashed', ...at, text: `${name(e.faction)} reflashed its own ${unitName(e.id!)} in the field` });
          break;
        case 'delivered': {
          const k = model.known(e.id!), from = k?.faction;
          out.push({ kind: 'delivered', ...at, other: from === undefined ? [] : [from], text: `${name(e.faction)} hauled in the wreck of ${from === undefined ? '' : name(from) + "'s "}${unitName(e.id!)}` });
          break;
        }
        case 'consumed':
          out.push({ kind: 'consumed', ...at, other: e.from === undefined ? [] : [e.from], text: `${name(e.faction)} hauled in ${name(e.from)}'s dry ${unitName(e.id!)}` });
          break;
      }
    }
  });
  for (const id of [...open.keys()]) close(id);
  out.push(...firstContacts(model));
  const sorted = out.map((e, i) => ({ e, i })).sort((a, b) => a.e.frame - b.e.frame || a.i - b.i);
  return sorted.map(({ e }, index) => ({ index, ...e }));
}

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
  const map = model.map, n = model.factions.length;
  const clear = (x: number, y: number) => x >= 0 && y >= 0 && x < map.width && y < map.height && map.rows[y][x] !== '#';
  const sightOf = new Map<string, number>();
  const sight = (kind: number, partsDesign: number) => {
    const key = `${kind}:${partsDesign}`;
    let r = sightOf.get(key);
    if (r === undefined) sightOf.set(key, (r = model.sight({ parts: kind ? null : model.design(partsDesign)?.parts ?? null } as UnitView)));
    return r;
  };
  const found = new Set<string>(), out: Omit<TimelineEvent, 'index'>[] = [];
  const pairs = (n * (n - 1)) / 2;
  const name = (f: number) => model.factions[f]?.name ?? 'unknown';
  for (let frame = 0; frame < model.length && found.size < pairs; frame++) {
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
  }
  return out;
}
