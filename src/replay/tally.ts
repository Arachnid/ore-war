// What each side took from its enemies over a match: the part cost of the enemy bots its shots destroyed, and of the
// enemy bots it took over by flashing them. The tournament tiebreak (src/server/tournament.ts) adds the two, so a side
// that wins by capturing bots is credited as one that wins by shooting them. Kills are credited as the viewer's
// scoreboard credits them (viewer/src/model.ts): to every other side that shot the bot in the tick it died.
import type { Replay } from './format';

export interface ValueTally {
  /** Per faction: the part cost of the enemy bots its shots destroyed. */
  destroyed: number[];
  /** Per faction: the part cost of the enemy bots it took over. */
  captured: number[];
}

/** A unit row: [id, kind (0 bot, 1 base), faction, x, y, hp, charge, ore, cargoCrystal, facing, towing, linked, programDesign, partsDesign, ...]. */
const KIND = 1, FACTION = 2, PARTS = 13;

export function valueTally(r: Replay): ValueTally {
  const n = r.header.factions.length;
  const destroyed = new Array<number>(n).fill(0), captured = new Array<number>(n).fill(0);
  const table = r.header.parts as Record<string, { cost?: number[] }> | undefined;
  const costs = new Map<number, number>();
  for (const d of r.designs) {
    let c = 0;
    if (d.parts && table) for (const [part, level] of Object.entries(d.parts)) c += table[part]?.cost?.[level as number] ?? 0;
    costs.set(d.id, c);
  }
  // Each unit as it was last on the map: a bot that dies or changes hands in a tick is known by the tick before.
  const last = new Map<number, readonly number[]>();
  for (const t of r.ticks) {
    const here = new Map<number, readonly number[]>();
    for (const row of t.units) here.set(row[0], row);
    for (const e of t.ev) {
      if (e.id === undefined) continue;
      const was = last.get(e.id);
      if (!was || was[KIND] !== 0) continue;
      const cost = costs.get(was[PARTS]) ?? 0;
      if (e.type === 'died') {
        const by = new Set<number>();
        for (const [from, to] of t.shots ?? []) {
          if (to !== e.id) continue;
          const f = last.get(from)?.[FACTION] ?? here.get(from)?.[FACTION];
          if (f !== undefined && f !== was[FACTION] && f < n) by.add(f);
        }
        for (const f of by) destroyed[f] += cost;
      } else if (e.type === 'flashed' && e.faction !== undefined && e.from !== undefined && e.from !== e.faction && e.faction < n) {
        captured[e.faction] += cost;
      }
    }
    for (const [id, row] of here) last.set(id, row);
  }
  return { destroyed, captured };
}
