import { dist2, lineOfSight } from './geometry';
import type { State, Unit } from './types';

export const KIND = { BOT: 1, BASE: 2, WRECK: 3, ORE: 4, FUEL: 5 } as const;
export interface Seen { kind: number; id: number; faction: number; x: number; y: number; hp: number; d2: number }

/** Everything visible from a cell within a radius, nearest first. Walls block sight. */
export function visibleFrom(state: State, openCell: (x: number, y: number) => boolean, x: number, y: number, radius: number, selfId: number): Seen[] {
  const r2 = radius * radius;
  const out: Seen[] = [];
  const consider = (kind: number, id: number, faction: number, tx: number, ty: number, hp: number) => {
    const d2 = dist2(x, y, tx, ty);
    if (d2 > r2) return;
    if (!lineOfSight(openCell, x, y, tx, ty)) return;
    out.push({ kind, id, faction, x: tx, y: ty, hp, d2 });
  };
  for (const u of state.units) if (u.id !== selfId) consider(u.kind === 'base' ? KIND.BASE : KIND.BOT, u.id, u.faction, u.x, u.y, u.hp);
  for (const w of state.wrecks) if (!w.carriedBy) consider(KIND.WRECK, w.id, w.faction, w.x, w.y, 0);
  for (const d of state.deposits) consider(d.kind === 'ore' ? KIND.ORE : KIND.FUEL, 0, -1, d.x, d.y, d.amount);
  out.sort((a, b) => a.d2 - b.d2 || a.kind - b.kind || a.id - b.id || a.x - b.x || a.y - b.y);
  return out;
}

/** Ids of the units with a chain of radio range back to their base. A hop needs to be within both ends' range. */
export function linkedIds(base: Unit, baseRange: number, units: Unit[], rangeOf: (u: Unit) => number): Set<number> {
  const linked = new Set<number>([base.id]);
  const frontier: { u: Unit; range: number }[] = [{ u: base, range: baseRange }];
  const rest = units.filter((u) => u.faction === base.faction && u.id !== base.id);
  while (frontier.length) {
    const { u, range } = frontier.pop()!;
    for (const v of rest) {
      if (linked.has(v.id)) continue;
      const hop = Math.min(range, rangeOf(v));
      if (dist2(u.x, u.y, v.x, v.y) <= hop * hop) { linked.add(v.id); frontier.push({ u: v, range: rangeOf(v) }); }
    }
  }
  return linked;
}
