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
import { SERIES, schedule, summarise, tally, type PairResult, type SeriesFile, type SeriesGame } from '../server/series';
import type { Library } from './library';
import { exampleSide, simulateMatch, type SimSide } from './simulate';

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
    const r = simulateMatch([{ name: a.id, ...a.side(map, f.site) }, { name: b.id, ...b.side(map, 1 - f.site) }], { map, rules: o.rules, seed: f.seed, site: f.site, ticks, maxTicks: ticks, viewer: false });
    if ('error' in r) throw new Error(`${a.id} against ${b.id} on ${map.name}: ${r.error.replace('your setup', a.id).replace('the opponent\'s setup', b.id)}`);
    const [fa, fb] = r.factions;
    const game: SeriesGame = {
      map: map.name, seed: f.seed, site: f.site, ticks: r.ticks,
      result: r.places[0] < r.places[1] ? 1 : r.places[0] > r.places[1] ? -1 : 0,
      hp: [fa.baseHp, fb.baseHp], killedAt: Math.max(fa.eliminatedAt, fb.eliminatedAt), destroyed: [fa.valueDestroyed, fb.valueDestroyed],
    };
    games.push(game);
    onGame?.(game, i, fixtures.length);
  });
  return { a: a.id, b: b.id, ...tally(games), games };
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
  return summarise(entries, pairs, { maps: o.maps.map((m) => m.name), seeds: o.seeds ?? SERIES.seeds, firstSeed: o.firstSeed ?? 1, ticks: o.ticks ?? o.rules?.tickCap ?? RULES.tickCap, rules: { ...o.rules } });
}

export * from '../server/series';
