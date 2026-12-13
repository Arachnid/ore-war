import { dist2, lineOfSight } from './geometry';
import type { State, Unit } from './types';

export const KIND = { BOT: 1, BASE: 2, WRECK: 3, ORE: 4, CRYSTAL: 5 } as const;
export interface Seen { kind: number; id: number; faction: number; x: number; y: number; hp: number; d2: number }

/**
 * Everything visible from a cell within a radius, nearest first. Cells `openCell` refuses (mountains, standing trees)
 * block sight. The map's size is needed to
 * order things equally near: of two, the one more nearly in the direction of the middle of the map comes first,
 * and of two equally so, the one clockwise of that direction. That order is the same whichever way the map is
 * turned, so a program that takes "the first ore it sees" makes the same choice from every corner of a
 * symmetric map. (Only from the middle cell itself does it fall back on compass order.)
 */
export function visibleFrom(state: State, openCell: (x: number, y: number) => boolean, x: number, y: number, radius: number, selfId: number, size: { width: number; height: number }): Seen[] {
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
  for (const d of state.deposits) consider(d.kind === 'ore' ? KIND.ORE : KIND.CRYSTAL, 0, -1, d.x, d.y, d.amount);
  out.sort(nearestFirst(x, y, size));
  return out;
}

/** The order things are listed in from a cell: nearest first; of two equally near, by kind and id, then the one more
 *  nearly towards the middle of the map, then the one clockwise of that direction. */
export function nearestFirst(x: number, y: number, size: { width: number; height: number }): (a: Seen, b: Seen) => number {
  // Twice the vector to the middle of the map, so that it is whole.
  const cx = size.width - 1 - 2 * x, cy = size.height - 1 - 2 * y;
  const along = (s: Seen) => (s.x - x) * cx + (s.y - y) * cy, side = (s: Seen) => (s.x - x) * cy - (s.y - y) * cx;
  return (a, b) => a.d2 - b.d2 || a.kind - b.kind || a.id - b.id || along(b) - along(a) || side(b) - side(a) || a.x - b.x || a.y - b.y;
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
