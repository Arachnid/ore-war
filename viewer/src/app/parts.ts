// The parts table for How it works: each part, what it does, and the levels a new design can have, from the game's own settings.
import { PARTS, PART_NAMES } from '../../../src/config';

/** What each part does, in a few words. */
export const PART_ROLE: Record<string, string> = {
  drive: 'Moves', plant: 'Makes power', battery: 'Stores power', armour: 'Hit points', weapon: 'Shoots',
  cargo: 'Carries ore and crystal', hitch: 'Tows wrecks home', antenna: 'Radio', sensor: 'Sight', cpu: 'Thinks',
};

const STAT: Record<string, (v: number) => string> = {
  moveEvery: (v) => (v === 1 ? 'a step a tick' : `a step per ${v} ticks`), watts: (v) => `${v} W`, capacity: (v) => `${v}`, hp: (v) => `${v} hp`,
  range: (v) => `range ${v}`, radius: (v) => `sees ${v}`, steps: (v) => `${v.toLocaleString('en-US')} steps`,
};

export interface PartRow { name: string; role: string; levels: string; ore: string; crystal: string }

/** One row per part: the levels a new design can have, what each gives, and their ore and crystal prices. */
export function partRows(parts = PARTS): PartRow[] {
  return PART_NAMES.map((name) => {
    const p = parts[name] as unknown as { min: number; top?: number; cost: readonly number[]; crystal: readonly number[] } & Record<string, unknown>;
    const top = p.top ?? p.cost.length - 1, from = Math.max(1, p.min);
    const levels = Array.from({ length: top - from + 1 }, (_, i) => from + i);
    const key = Object.keys(p).find((k) => STAT[k] && Array.isArray(p[k]));
    const unit = name === 'battery' ? ' Wt' : name === 'cargo' ? ' held' : '';
    const at = (k: string, l: number): number => (p[k] as readonly number[])[l];
    const stat = name === 'antenna' ? 'the whole map'
      : name === 'weapon' ? levels.map((l) => `range ${at('range', l)}, ${at('damage', l)} dmg`).join(' · ')
      : key ? levels.map((l) => STAT[key](at(key, l)) + unit).join(' · ') : 'one level';
    const crystal = Math.max(...levels.map((l) => p.crystal[l] ?? 0));
    return { name, role: PART_ROLE[name] ?? '', levels: stat, ore: levels.map((l) => p.cost[l]).join(' · '), crystal: crystal ? String(crystal) : '–' };
  });
}
