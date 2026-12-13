// A match's box score and its bases' hit points over time, read from the replay.
import type { ReplayModel } from '../model';

export interface BoxRow { name: string; model: string; colour: number; baseHp: number; bots: number; built: number; lost: number; ore: number }
export interface Box {
  rows: BoxRow[];
  /** A base's full hit points. */
  baseMax: number;
  /** The ticks sampled, and each faction's base hit points at them (0 once its base is gone). */
  ticks: number[];
  hp: number[][];
}

/** The figures at the last frame, counts of bots built and lost over the match, and at most `samples` readings of the bases. */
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
  const at = frames.map((f) => model.standing(f));
  return {
    rows, baseMax: model.replay.header.rules.base.hp, ticks: frames.map((f) => model.tickOf(f)),
    hp: rows.map((_, i) => at.map((s) => s[i].baseHp)),
  };
}

export interface HpChart {
  width: number; height: number;
  /** One line per faction, "x,y" pairs, earliest first. */
  lines: string[];
  /** Horizontal rules: where, and the hit points each marks. */
  rules: { y: number; hp: number }[];
  /** Tick labels along the bottom. */
  marks: { x: number; tick: number }[];
  /** Where each line ends, for its label. */
  ends: { x: number; y: number }[];
}

const round = (n: number): number => Math.round(n * 10) / 10;

/** Lays the bases' hit points out in a `width` × `height` box, with `left` for the labels and `foot` for the ticks. */
export function hpChart(box: Box, width = 760, height = 220, left = 48, pad = 12, foot = 24): HpChart {
  const n = box.ticks.length, top = Math.max(box.baseMax, ...box.hp.flat(), 1);
  const first = box.ticks[0] ?? 0, span = Math.max((box.ticks[n - 1] ?? 0) - first, 1);
  const x = (tick: number) => round(left + pad + ((tick - first) * (width - left - 2 * pad)) / span);
  const y = (hp: number) => round(pad + ((top - hp) * (height - foot - 2 * pad)) / top);
  const lastTick = box.ticks[n - 1] ?? 0;
  return {
    width, height,
    lines: box.hp.map((series) => series.map((v, i) => `${x(box.ticks[i])},${y(v)}`).join(' ')),
    rules: [0, top / 2, top].map((v) => ({ y: y(v), hp: Math.round(v) })),
    marks: n ? [first, Math.round((first + lastTick) / 2), lastTick].filter((t, i, all) => all.indexOf(t) === i).map((t) => ({ x: x(t), tick: t })) : [],
    ends: box.hp.map((series) => ({ x: n ? x(lastTick) : left, y: y(series[n - 1] ?? 0) })),
  };
}
