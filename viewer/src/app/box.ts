// A match's box score and each side's figures over time (base hit points, stores, bots, bot value), read from the replay.
import type { ReplayModel } from '../model';

export interface BoxRow { name: string; model: string; colour: number; baseHp: number; bots: number; built: number; lost: number; ore: number }

/** The figures the chart can show, in the order it offers them. */
export const STATS = [
  { key: 'hp', label: 'Base hit points' },
  { key: 'ore', label: 'Base ore' },
  { key: 'crystal', label: 'Base crystal' },
  { key: 'bots', label: 'Bots' },
  { key: 'value', label: 'Bot value' },
  { key: 'destroyed', label: 'Bot value destroyed' },
] as const;
export type StatKey = (typeof STATS)[number]['key'];

export interface Box {
  rows: BoxRow[];
  /** A base's full hit points. */
  baseMax: number;
  /** The ticks sampled, and per figure each faction's reading at them. `hp`, `ore`, `crystal`: the base's (0 once it is
   *  gone). `value`: the ore its bots on the map cost. `destroyed`: the ore enemy bots it shot down had cost, so far. */
  ticks: number[];
  stats: Record<StatKey, number[][]>;
}

/** Per frame where a bot died: the ore it cost, credited to each other faction that shot it in that tick. */
function kills(model: ReplayModel, sides: number): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (const e of model.events) {
    if (e.type !== 'died' || e.id === undefined) continue;
    const dead = model.known(e.id);
    if (dead?.kind !== 'bot') continue;
    const by = new Set<number>();
    for (const [from, to] of model.frame(e.frame).shots ?? []) {
      const f = to === e.id ? model.known(from)?.faction : undefined;
      if (f !== undefined && f !== dead.faction && f < sides) by.add(f);
    }
    if (!by.size) continue;
    const cost = model.costOf(dead.partsDesign);
    let at = out.get(e.frame);
    if (!at) out.set(e.frame, (at = new Array<number>(sides).fill(0)));
    for (const f of by) at[f] += cost;
  }
  return out;
}

/** The figures at the last frame, counts of bots built and lost over the match, and at most `samples` readings of each figure. */
export function boxScore(model: ReplayModel, samples = 240): Box {
  const last = Math.max(model.length - 1, 0);
  const rows: BoxRow[] = model.length ? model.standing(last).map((s) => ({ name: s.name, model: s.model, colour: s.colour, baseHp: s.baseHp, bots: s.bots, built: 0, lost: 0, ore: s.ore, })) : [];
  for (const e of model.events) {
    const row = rows[e.faction ?? -1];
    if (!row) continue;
    if (e.type === 'built') row.built++;
    else if (e.type === 'died' && e.id !== undefined && model.known(e.id)?.kind === 'bot') row.lost++;
  }
  const frames: number[] = [];
  const step = Math.max(1, Math.ceil(model.length / Math.max(samples - 1, 1)));
  for (let f = 0; f < last; f += step) frames.push(f);
  if (model.length) frames.push(last);
  const n = rows.length, empty = (): number[][] => rows.map(() => []);
  const stats: Record<StatKey, number[][]> = { hp: empty(), ore: empty(), crystal: empty(), bots: empty(), value: empty(), destroyed: empty() };
  const credits = [...kills(model, n)].sort((a, b) => a[0] - b[0]), total = new Array<number>(n).fill(0);
  let next = 0;
  for (const f of frames) {
    const standing = model.standing(f), value = new Array<number>(n).fill(0);
    for (const u of model.frame(f).units) if (!u[1] && u[2] < n) value[u[2]] += model.costOf(u[13]);
    for (; next < credits.length && credits[next][0] <= f; next++) credits[next][1].forEach((c, i) => (total[i] += c));
    for (let i = 0; i < n; i++) {
      const s = standing[i];
      stats.hp[i].push(s.baseHp); stats.ore[i].push(s.ore); stats.crystal[i].push(s.crystal); stats.bots[i].push(s.bots);
      stats.value[i].push(value[i]); stats.destroyed[i].push(total[i]);
    }
  }
  return { rows, baseMax: model.replay.header.rules.base.hp, ticks: frames.map((f) => model.tickOf(f)), stats };
}

export interface StatChart {
  width: number; height: number;
  /** One line per faction, "x,y" pairs, earliest first. */
  lines: string[];
  /** Horizontal rules: where, and the value each marks. */
  rules: { y: number; value: number }[];
  /** Tick labels along the bottom. */
  marks: { x: number; tick: number }[];
  /** Where each line ends, for its label. */
  ends: { x: number; y: number }[];
}

const round = (n: number): number => Math.round(n * 10) / 10;

/** The smallest of 1, 2, 4, 6, 8 or 10 times a power of ten that is at least `n` (and at least 2), so its half is whole. */
export function niceTop(n: number): number {
  const v = Math.max(n, 2), p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 4, 6, 8, 10].find((m) => m * p >= v)! * p; // p <= v < 10p, so 10p always fits
}

/** Lays one figure out in a `width` × `height` box, with `left` for the labels and `foot` for the ticks. Base hit
 *  points run from none to full; the rest from zero to a round number at or above the highest reading. */
export function statChart(box: Box, key: StatKey = 'hp', width = 760, height = 220, left = 48, pad = 12, foot = 24): StatChart {
  const series = box.stats[key], n = box.ticks.length, high = Math.max(0, ...series.flat());
  const top = key === 'hp' ? Math.max(box.baseMax, high, 1) : niceTop(high);
  const first = box.ticks[0] ?? 0, span = Math.max((box.ticks[n - 1] ?? 0) - first, 1);
  const x = (tick: number) => round(left + pad + ((tick - first) * (width - left - 2 * pad)) / span);
  const y = (v: number) => round(pad + ((top - v) * (height - foot - 2 * pad)) / top);
  const lastTick = box.ticks[n - 1] ?? 0;
  return {
    width, height,
    lines: series.map((s) => s.map((v, i) => `${x(box.ticks[i])},${y(v)}`).join(' ')),
    rules: [0, top / 2, top].map((v) => ({ y: y(v), value: Math.round(v) })),
    marks: n ? [first, Math.round((first + lastTick) / 2), lastTick].filter((t, i, all) => all.indexOf(t) === i).map((t) => ({ x: x(t), tick: t })) : [],
    ends: series.map((s) => ({ x: n ? x(lastTick) : left, y: y(s[n - 1] ?? 0) })),
  };
}
