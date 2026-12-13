// A rated series: the unit of comparison between two prepared setups.
//
// One match says little: with the same two setups, the seed and the starting corner alone move a game from an early
// base kill to a draw. But a setup that plays with nobody awake (a base program and its blueprints, as prep leaves
// them) can be played against another as often as wanted at no cost. So two setups are compared over a schedule of
// games: every map, several seeds on each, each seed from both starting sites. The answer is a win rate with an
// interval, a margin in base hit points, and a verdict that only names a winner when the interval clears one half.
//
// Nothing here calls a model. `arena rate` (src/cli.ts) reads the prep files and writes the result.
import type { Rules } from '../config';
import { RULES } from '../config';
import type { MapFile } from '../sim/types';
import type { Library } from './library';
import { exampleSide, simulateMatch, type SimSide } from './simulate';

/** The numbers of the format. */
export const SERIES = {
  /** Seeds per map; each is played from both sites, so a pair plays `2 × seeds × maps` games. */
  seeds: 8,
  /** What a series needs before its verdict can count towards a rating: see `qualifies`. */
  minGames: 20, minMaps: 2,
  /** Two-sided confidence of the intervals, as a normal quantile: 1.96 is 95%. */
  z: 1.96,
} as const;

/** One competitor: a setup that plays a whole match by itself. `side` may depend on the map and the starting site
 *  (the example setup's opening does). */
export interface SeriesEntry {
  /** Unique in the series, and how reports name it: `<model>#<n>`. */
  id: string;
  /** The model that prepared it; `examples` for the built-in example setup. */
  model: string;
  /** Where it came from: a prep file's name, or `examples`. */
  prep: string;
  /** SHA-256 of the prep file, so a result can be tied to the exact setup; left out for the built-in one. */
  hash?: string;
  side: (map: MapFile, site: number) => Omit<SimSide, 'name'>;
}

/** An entry from a library as prep left it: its base program and that program's blueprints. Nobody queues an
 *  opening by hand, so a library with no base program fields a base that does nothing. */
export function prepEntry(lib: Library, e: Pick<SeriesEntry, 'id' | 'model' | 'prep' | 'hash'>): SeriesEntry {
  const side = { designs: lib.designs, base: lib.baseProgram, blueprints: [...lib.blueprints] };
  return { ...e, side: () => side };
}
/** The built-in example setup (`Library.withExamples()`), as a fixed opponent every model can be measured against. */
export function exampleEntry(examples: Library, id = 'examples#1'): SeriesEntry {
  return { id, model: 'examples', prep: 'examples', side: (map, site) => exampleSide(examples.designs, examples.blueprints, map, site) };
}

/** One game of the schedule. `site` is where the pair's first entry starts; the other gets the other site. */
export interface Fixture { map: number; seed: number; site: 0 | 1 }
export interface SeriesGame {
  map: string; seed: number; site: 0 | 1; ticks: number;
  /** For the pair's first entry: 1 won, 0 drew, -1 lost. */
  result: 1 | 0 | -1;
  /** Base hit points at the end, first entry then second. */
  hp: [number, number];
  /** The tick a base fell, or -1 if both stood at the cap. */
  killedAt: number;
}

export interface Interval { lo: number; hi: number }
/** A run of games seen from one side. */
export interface Tally {
  n: number; wins: number; draws: number; losses: number;
  /** Win rate, a draw counting half: 0..1. */
  score: number;
  /** The interval on `score` (Wilson). */
  interval: Interval;
  /** Mean of own base hit points minus the other's at the end, and its interval. */
  margin: { mean: number } & Interval;
  /** `ahead`: the whole interval is above one half. `behind`: all of it is below. `even`: it spans one half, so
   *  the games do not separate the two. */
  verdict: 'ahead' | 'behind' | 'even';
}
export interface PairResult extends Tally {
  /** Entry ids. The tally is the first entry's. */
  a: string; b: string;
  games: SeriesGame[];
}

const round = (x: number, places = 4): number => { const k = 10 ** places; return Math.round(x * k) / k; };

/** The Wilson score interval for a rate of `score` over `n` games. A draw counts as half a win, which varies less
 *  than a win or a loss does, so with draws the interval is a little wider than it need be: the safe side. */
export function wilson(score: number, n: number, z: number = SERIES.z): Interval {
  if (n <= 0) return { lo: 0, hi: 1 };
  const z2 = z * z, d = 1 + z2 / n;
  const centre = (score + z2 / (2 * n)) / d;
  const half = (z * Math.sqrt((score * (1 - score)) / n + z2 / (4 * n * n))) / d;
  return { lo: Math.max(0, centre - half), hi: Math.min(1, centre + half) };
}

/** The mean of `xs` and a normal interval around it. One value (or none) has no spread to measure: the interval is the mean. */
export function meanInterval(xs: number[], z: number = SERIES.z): { mean: number } & Interval {
  const n = xs.length;
  if (!n) return { mean: 0, lo: 0, hi: 0 };
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { mean, lo: mean, hi: mean };
  const sd = Math.sqrt(xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1));
  const half = (z * sd) / Math.sqrt(n);
  return { mean, lo: mean - half, hi: mean + half };
}

/** Sum up games from the first entry's side (`flip`: from the second's). */
export function tally(games: Pick<SeriesGame, 'result' | 'hp'>[], flip = false): Tally {
  const sign = flip ? -1 : 1;
  const n = games.length;
  const wins = games.filter((g) => g.result * sign > 0).length, losses = games.filter((g) => g.result * sign < 0).length, draws = n - wins - losses;
  const score = n ? (wins + draws / 2) / n : 0.5;
  const interval = wilson(score, n);
  const m = meanInterval(games.map((g) => (g.hp[0] - g.hp[1]) * sign));
  return {
    n, wins, draws, losses, score: round(score), interval: { lo: round(interval.lo), hi: round(interval.hi) },
    margin: { mean: round(m.mean, 1), lo: round(m.lo, 1), hi: round(m.hi, 1) },
    verdict: !n ? 'even' : interval.lo > 0.5 ? 'ahead' : interval.hi < 0.5 ? 'behind' : 'even',
  };
}

/** Every map, `seeds` seeds on each from `firstSeed` up, each seed from both sites. Maps do not share seeds, so no
 *  two games of a series roll the same dice. */
export function schedule(maps: number, seeds: number = SERIES.seeds, firstSeed = 1): Fixture[] {
  const out: Fixture[] = [];
  for (let m = 0; m < maps; m++) for (let k = 0; k < seeds; k++) for (const site of [0, 1] as const) out.push({ map: m, seed: firstSeed + m * seeds + k, site });
  return out;
}

export interface SeriesOptions {
  maps: MapFile[];
  /** Seeds per map. Default SERIES.seeds. */
  seeds?: number; firstSeed?: number;
  rules?: Partial<Rules>;
  /** Length of every game. Default: the rules' tick cap. */
  ticks?: number;
}

/** Play one pair through the schedule. Throws if a setup cannot be put into a match: that is a broken entry, not a result. */
export function playPair(a: SeriesEntry, b: SeriesEntry, o: SeriesOptions, onGame?: (g: SeriesGame, index: number, of: number) => void): PairResult {
  const fixtures = schedule(o.maps.length, o.seeds, o.firstSeed);
  const ticks = o.ticks ?? o.rules?.tickCap ?? RULES.tickCap;
  const games: SeriesGame[] = [];
  fixtures.forEach((f, i) => {
    const map = o.maps[f.map];
    const r = simulateMatch([{ name: a.id, ...a.side(map, f.site) }, { name: b.id, ...b.side(map, 1 - f.site) }], { map, rules: o.rules, seed: f.seed, site: f.site, ticks, maxTicks: ticks });
    if ('error' in r) throw new Error(`${a.id} against ${b.id} on ${map.name}: ${r.error.replace('your setup', a.id).replace('the opponent\'s setup', b.id)}`);
    const [fa, fb] = r.factions;
    const game: SeriesGame = {
      map: map.name, seed: f.seed, site: f.site, ticks: r.ticks,
      result: r.places[0] < r.places[1] ? 1 : r.places[0] > r.places[1] ? -1 : 0,
      hp: [fa.baseHp, fb.baseHp], killedAt: Math.max(fa.eliminatedAt, fb.eliminatedAt),
    };
    games.push(game);
    onGame?.(game, i, fixtures.length);
  });
  return { a: a.id, b: b.id, ...tally(games), games };
}

/** Two models compared over every series between a prep of one and a prep of the other. */
export interface ModelResult extends Tally { a: string; b: string; /** How many prep pairs went each way: `ahead` for model a. */ series: { ahead: number; even: number; behind: number } }
/** One entry's record over all its series. */
export interface EntryRecord extends Tally { id: string; model: string; prep: string; hash?: string; series: { ahead: number; even: number; behind: number } }

export interface SeriesFile {
  version: 1;
  maps: string[]; seeds: number; firstSeed: number; ticks: number; rules: Partial<Rules>;
  /** Games in each pair. */
  games: number;
  entries: EntryRecord[];
  pairs: PairResult[];
  /** Model against model, pooled over their prep pairs. Pairs of one model's own preps are left out. */
  models: ModelResult[];
}

/** The pairs to play: every two entries of different models; `sameModel` adds a model's own preps against each other. */
export function pairings(entries: Pick<SeriesEntry, 'id' | 'model'>[], sameModel = false): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < entries.length; i++) for (let j = i + 1; j < entries.length; j++) if (sameModel || entries[i].model !== entries[j].model) out.push([i, j]);
  return out;
}

/** Play every pair and sum up. `onPair` is told of each finished pair, `onGame` of each game. */
export function playSeries(entries: SeriesEntry[], o: SeriesOptions & { sameModel?: boolean }, hooks: { onPair?: (p: PairResult, index: number, of: number) => void; onGame?: (g: SeriesGame) => void } = {}): SeriesFile {
  const ids = new Set(entries.map((e) => e.id));
  if (ids.size !== entries.length) throw new Error('two entries share an id');
  if (!o.maps.length) throw new Error('a series needs at least one map');
  const todo = pairings(entries, o.sameModel);
  const pairs = todo.map(([i, j], k) => {
    const p = playPair(entries[i], entries[j], o, hooks.onGame);
    hooks.onPair?.(p, k, todo.length);
    return p;
  });
  return summarise(entries, pairs, o);
}

const verdicts = (vs: Tally['verdict'][]) => ({ ahead: vs.filter((v) => v === 'ahead').length, even: vs.filter((v) => v === 'even').length, behind: vs.filter((v) => v === 'behind').length });
const flipped = (v: Tally['verdict']): Tally['verdict'] => (v === 'ahead' ? 'behind' : v === 'behind' ? 'ahead' : 'even');
const turned = (g: SeriesGame): Pick<SeriesGame, 'result' | 'hp'> => ({ result: -g.result as 1 | 0 | -1, hp: [g.hp[1], g.hp[0]] });

/** The file for a set of played pairs. */
export function summarise(entries: Pick<SeriesEntry, 'id' | 'model' | 'prep' | 'hash'>[], pairs: PairResult[], o: SeriesOptions): SeriesFile {
  const modelOf = new Map(entries.map((e) => [e.id, e.model]));
  const records: EntryRecord[] = entries.map((e) => {
    const mine = pairs.filter((p) => p.a === e.id || p.b === e.id);
    const games = mine.flatMap((p) => (p.a === e.id ? p.games : p.games.map(turned)));
    return { id: e.id, model: e.model, prep: e.prep, ...(e.hash ? { hash: e.hash } : {}), ...tally(games), series: verdicts(mine.map((p) => (p.a === e.id ? p.verdict : flipped(p.verdict)))) };
  });
  const models: ModelResult[] = [];
  const names = [...new Set(entries.map((e) => e.model))];
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
    const a = names[i], b = names[j];
    const between = pairs.filter((p) => (modelOf.get(p.a) === a && modelOf.get(p.b) === b) || (modelOf.get(p.a) === b && modelOf.get(p.b) === a));
    if (!between.length) continue;
    const games = between.flatMap((p) => (modelOf.get(p.a) === a ? p.games : p.games.map(turned)));
    models.push({ a, b, ...tally(games), series: verdicts(between.map((p) => (modelOf.get(p.a) === a ? p.verdict : flipped(p.verdict)))) });
  }
  const seeds = o.seeds ?? SERIES.seeds;
  return {
    version: 1, maps: o.maps.map((m) => m.name), seeds, firstSeed: o.firstSeed ?? 1, ticks: o.ticks ?? o.rules?.tickCap ?? RULES.tickCap, rules: o.rules ?? {},
    games: 2 * seeds * o.maps.length, entries: records, pairs, models,
  };
}

/** Whether a pair's verdict is fit to count towards a rating: enough games, on enough maps, from both sites. */
export function qualifies(p: Pick<PairResult, 'games'>): boolean {
  const maps = new Set(p.games.map((g) => g.map));
  return p.games.length >= SERIES.minGames && maps.size >= SERIES.minMaps && [...maps].every((m) => [0, 1].every((s) => p.games.some((g) => g.map === m && g.site === s)));
}

const pct = (x: number): string => `${Math.round(x * 100)}%`;
const signed = (x: number): string => (x > 0 ? `+${x}` : `${x}`);
const line = (t: Tally): string => `${t.wins}-${t.draws}-${t.losses} | ${pct(t.score)} (${pct(t.interval.lo)} to ${pct(t.interval.hi)}) | ${signed(t.margin.mean)} (${signed(t.margin.lo)} to ${signed(t.margin.hi)})`;
const word = (v: Tally['verdict'], a: string, b: string): string => (v === 'ahead' ? a : v === 'behind' ? b : 'not separated');

/** The result as a page of Markdown. */
export function describeSeries(s: SeriesFile): string {
  const out: string[] = [];
  out.push(`# Series: ${s.entries.length} setups, ${s.pairs.length} pair(s), ${s.games} games each`, '');
  out.push(`Maps: ${s.maps.join(', ')}. Seeds ${s.firstSeed} to ${s.firstSeed + s.seeds * s.maps.length - 1}, ${s.seeds} per map, each from both sites. ${s.ticks} ticks a game.`);
  out.push('Win rate counts a draw as half. Intervals are 95%. Margin is own base hit points minus the other\'s at the end. A pair is "not separated" when its interval spans 50%.', '');
  if (s.models.length) {
    out.push('## Model against model', '', '| Models | W-D-L | Win rate | Margin | Prep pairs won-even-lost | Ahead |', '| --- | --- | --- | --- | --- | --- |');
    for (const m of s.models) out.push(`| ${m.a} v ${m.b} | ${line(m)} | ${m.series.ahead}-${m.series.even}-${m.series.behind} | ${word(m.verdict, m.a, m.b)} |`);
    out.push('');
  }
  out.push('## Setups', '', '| Setup | Prep | W-D-L | Win rate | Margin | Series won-even-lost |', '| --- | --- | --- | --- | --- | --- |');
  for (const e of [...s.entries].sort((x, y) => y.score - x.score)) out.push(`| ${e.id} | ${e.prep} | ${line(e)} | ${e.series.ahead}-${e.series.even}-${e.series.behind} |`);
  out.push('', '## Pairs', '', '| Pair | W-D-L | Win rate | Margin | Ahead | Base kills |', '| --- | --- | --- | --- | --- | --- |');
  for (const p of s.pairs) out.push(`| ${p.a} v ${p.b} | ${line(p)} | ${word(p.verdict, p.a, p.b)} | ${p.games.filter((g) => g.killedAt >= 0).length} of ${p.n} |`);
  return out.join('\n') + '\n';
}
