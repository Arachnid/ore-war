// One faction's view of a match at one tick: what its agent could be told, as plain data for the viewer.
//
// The memory behind it is the harness's own `FactionView` (src/harness/observe.ts): the class that builds an
// agent's wake-up report is tracked tick by tick through the re-simulation, so remembered deposits, own bots out
// of contact and what is in sight come from the very code the agent's report came from. Nothing here reads the
// true state of a unit the faction could not see.
import { FactionView, lastSeen, type EnemyRow } from '../harness/observe';
import { lineOfSight } from '../sim/geometry';
import type { Match } from '../sim/sim';
import { KIND } from '../sim/vision';

/** A unit the faction cannot see now, where and when it last knew of it: one of its own bots out of contact, or
 *  (with `faction` and `kind`) another faction's unit where it was last seen. It may have moved on, changed sides or
 *  been destroyed since; the faction has not been told. */
export interface Ghost { id: number; x: number; y: number; tick: number; design: string; faction?: number; kind?: 'bot' | 'base' }
/** A deposit the faction has seen, with the amount it last saw there. `inSight`: it is looking at it now. */
export interface KnownDeposit { x: number; y: number; kind: 'ore' | 'crystal'; amount: number; tick: number; inSight: boolean }
/** Plain data, so it can cross from a worker. Cells are row by row, index y * width + x. */
export interface FactionSight {
  faction: number;
  /** The viewer frame this is (the state after tick `frame` ran) and the simulator's tick count there (frame + 1). */
  frame: number; tick: number;
  width: number; height: number;
  /** Non-zero for each cell on the faction's map (`Match.knownTo`): 2 where it last saw a standing tree, else 1. The
   *  rest (0) is fog. */
  known: Uint8Array;
  /** 1 for each cell in sight of its base or one of its linked bots right now. */
  visible: Uint8Array;
  /** Units to draw live, ascending: its base, its linked bots, and every unit (its own unlinked ones too) in sight. */
  units: number[];
  /** Wrecks in sight, ascending. A wreck under tow is seen with the bot that tows it. */
  wrecks: number[];
  /** Its own bots out of contact and out of sight, and other factions' units out of sight, at their last known position. */
  ghosts: Ghost[];
  deposits: KnownDeposit[];
}

/** What a faction's view holds between ticks, copied so that it can be put back after a seek. */
export interface ViewSnapshot { deposits: [number, { x: number; y: number; kind: 'ore' | 'crystal'; amount: number; tick: number }][]; own: [number, FactionView['own'] extends Map<number, infer R> ? R : never][]; eventsRead: number; enemies?: [number, EnemyRow][] }
// `eventsRead` is private to FactionView (how far through the faction's events it has read). It is read and set
// here rather than adding to the harness; tests/faction-view.test.ts fails if the field is renamed.
type Internals = { eventsRead: number };

export function snapshotView(v: FactionView): ViewSnapshot {
  return {
    deposits: [...v.deposits].map(([k, d]) => [k, { ...d }]),
    own: [...v.own].map(([k, r]) => [k, { ...r }]),
    enemies: [...v.enemies].map(([k, r]) => [k, { ...r }]),
    eventsRead: (v as unknown as Internals).eventsRead,
  };
}
export function restoreView(faction: number, s: ViewSnapshot): FactionView {
  const v = new FactionView(faction);
  for (const [k, d] of s.deposits) v.deposits.set(k, { ...d });
  for (const [k, r] of s.own) v.own.set(k, { ...r });
  for (const [k, r] of s.enemies ?? []) v.enemies.set(k, { ...r });
  (v as unknown as Internals).eventsRead = s.eventsRead;
  return v;
}

/** The view of `view`'s faction of the match as it stands. `view` must have tracked every tick up to this one. */
export function factionSight(m: Match, view: FactionView): FactionSight {
  const s = m.state, fi = view.faction, W = m.map.width, H = m.map.height;
  const f = s.factions[fi], base = f ? m.unit(f.baseId) : undefined;
  const visible = new Uint8Array(W * H);
  const units = new Set<number>(), wrecks = new Set<number>();
  if (f?.alive && base) {
    const open = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H && !m.map.walls[y * W + x] && !m.map.forest[y * W + x];
    for (const u of s.units) {
      if (u.faction !== fi || (u.kind === 'bot' && !u.linked)) continue;
      units.add(u.id);
      // The same test as FactionView.cellSeen, worked out from each eye instead of for each cell.
      const r = u.kind === 'base' ? m.rules.base.sight : m.statsOf(u).sight, r2 = r * r;
      for (let y = Math.max(0, u.y - r); y <= Math.min(H - 1, u.y + r); y++)
        for (let x = Math.max(0, u.x - r); x <= Math.min(W - 1, u.x + r); x++)
          if (!visible[y * W + x] && (u.x - x) ** 2 + (u.y - y) ** 2 <= r2 && lineOfSight(open, u.x, u.y, x, y)) visible[y * W + x] = 1;
    }
    for (const v of view.sightings(m)) {
      if (v.kind === KIND.BOT || v.kind === KIND.BASE) units.add(v.id);
      else if (v.kind === KIND.WRECK) wrecks.add(v.id);
    }
    for (const w of s.wrecks) if (w.carriedBy && units.has(w.carriedBy)) wrecks.add(w.id);
  }
  const ghosts: Ghost[] = [];
  for (const row of view.own.values()) if (!units.has(row.id)) ghosts.push({ id: row.id, x: row.x, y: row.y, tick: row.tick, design: row.design });
  for (const e of lastSeen(view, s.tick)) if (!units.has(e.id)) ghosts.push({ id: e.id, x: e.x, y: e.y, tick: e.tick, design: '', faction: e.faction, kind: e.kind });
  const asc = (a: number, b: number) => a - b;
  return {
    faction: fi, frame: s.tick - 1, tick: s.tick, width: W, height: H,
    known: m.knownTo(fi).slice(), visible,
    units: [...units].sort(asc), wrecks: [...wrecks].sort(asc),
    ghosts: ghosts.sort((a, b) => a.id - b.id),
    deposits: [...view.deposits.values()].sort((a, b) => a.y - b.y || a.x - b.x).map((d) => ({ x: d.x, y: d.y, kind: d.kind, amount: d.amount, tick: d.tick, inSight: d.tick === s.tick })),
  };
}
