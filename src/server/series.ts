// A rated series as data: the games two prepared setups played, and what they add up to. Pure code with nothing
// from Node or Workers, so the command line (src/harness/rate.ts plays the games), the Worker (cloud/), the local
// stand-in and the pages all use the same sums. What a series is, and why, is at the top of src/harness/rate.ts.

/** The numbers of the format. */
export const SERIES = {
  /** Seeds per map; each is played from both sites, so a pair plays `2 × seeds × maps` games. */
  seeds: 8,
  /** What a series needs before its verdict can count towards a rating: see `qualifies`. */
  minGames: 20, minMaps: 2,
  /** Two-sided confidence of the intervals, as a normal quantile: 1.96 is 95%. */
  z: 1.96,
  /** A game both bases survived with equal hit points is decided by a tiebreak (value of enemy bots destroyed). For the
   *  series' sums such a win scores `tiebreakWin` (the loser the rest), not a whole win, and one whose two values are
   *  within `tiebreakDrawPct`% of the larger is a draw: at that margin the tiebreak says little about the setups. */
  tiebreakWin: 0.75, tiebreakDrawPct: 15,
} as const;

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
  /** Ore value of the other side's bots each destroyed, first entry then second: the tiebreak at the cap. Missing in
   *  series played before it was recorded. */
  destroyed?: [number, number];
}

/** What a game scores for the pair's first entry, 0..1: 1 a win, 0.5 a draw, 0 a loss, except that a win on the
 *  tiebreak (both bases standing at the cap with equal hit points) scores SERIES.tiebreakWin, or is a draw when the two
 *  values destroyed are close (SERIES.tiebreakDrawPct). */
export function gameScore(g: Pick<SeriesGame, 'result' | 'hp' | 'killedAt' | 'destroyed'>): number {
  if (g.result === 0) return 0.5;
  const tiebreak = g.killedAt < 0 && g.hp[0] === g.hp[1];
  if (!tiebreak) return g.result > 0 ? 1 : 0;
  const [a, b] = g.destroyed ?? [0, 0], big = Math.max(a, b);
  if (!g.destroyed || Math.abs(a - b) * 100 <= SERIES.tiebreakDrawPct * big) return 0.5;
  return g.result > 0 ? SERIES.tiebreakWin : 1 - SERIES.tiebreakWin;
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
export function tally(games: Pick<SeriesGame, 'result' | 'hp' | 'killedAt' | 'destroyed'>[], flip = false): Tally {
  const sign = flip ? -1 : 1;
  const n = games.length;
  // Each game's score from this side; a close tiebreak counts as a draw here too.
  const scores = games.map((g) => (flip ? 1 - gameScore(g) : gameScore(g)));
  const wins = scores.filter((s) => s > 0.5).length, losses = scores.filter((s) => s < 0.5).length, draws = n - wins - losses;
  const score = n ? scores.reduce((a, s) => a + s, 0) / n : 0.5;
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

/** Two models compared over every series between a prep of one and a prep of the other. */
export interface ModelResult extends Tally { a: string; b: string; /** How many prep pairs went each way: `ahead` for model a. */ series: { ahead: number; even: number; behind: number } }
/** One entry's record over all its series. */
export interface EntryRecord extends Tally { id: string; model: string; prep: string; hash?: string; series: { ahead: number; even: number; behind: number } }

export interface SeriesFile {
  version: 1;
  maps: string[]; seeds: number; firstSeed: number; ticks: number;
  /** Overrides of the standard rules, as a match config gives them. */
  rules: Record<string, unknown>;
  /** Games in each pair. */
  games: number;
  entries: EntryRecord[];
  pairs: PairResult[];
  /** Model against model, pooled over their prep pairs. Pairs of one model's own preps are left out. */
  models: ModelResult[];
}

const verdicts = (vs: Tally['verdict'][]) => ({ ahead: vs.filter((v) => v === 'ahead').length, even: vs.filter((v) => v === 'even').length, behind: vs.filter((v) => v === 'behind').length });
const flipped = (v: Tally['verdict']): Tally['verdict'] => (v === 'ahead' ? 'behind' : v === 'behind' ? 'ahead' : 'even');
const turned = (g: SeriesGame): Pick<SeriesGame, 'result' | 'hp' | 'killedAt' | 'destroyed'> => ({ result: -g.result as 1 | 0 | -1, hp: [g.hp[1], g.hp[0]], killedAt: g.killedAt, ...(g.destroyed ? { destroyed: [g.destroyed[1], g.destroyed[0]] as [number, number] } : {}) });

/** What a series was played over. */
export interface SeriesHead { maps: string[]; seeds: number; firstSeed: number; ticks: number; rules: Record<string, unknown> }

/** The file for a set of played pairs: every tally worked out afresh from the games. */
export function summarise(entries: Pick<EntryRecord, 'id' | 'model' | 'prep' | 'hash'>[], played: Pick<PairResult, 'a' | 'b' | 'games'>[], head: SeriesHead): SeriesFile {
  const pairs: PairResult[] = played.map((p) => ({ a: p.a, b: p.b, ...tally(p.games), games: p.games }));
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
  return { version: 1, ...head, games: 2 * head.seeds * head.maps.length, entries: records, pairs, models };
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

// ---- A series on the hosted app: uploaded by the owner, kept, listed, and counted towards the model ratings ----

/** A series without its games: what lists, pages and the ratings need. `rated`: the pair's verdict counts towards
 *  the model ratings: it qualifies and its setups are from different models. */
export interface SeriesSummary extends Omit<SeriesFile, 'pairs'> { pairs: (Omit<PairResult, 'games'> & { rated: boolean })[] }

export function summaryOf(s: SeriesFile): SeriesSummary {
  const modelOf = new Map(s.entries.map((e) => [e.id, e.model]));
  return { ...s, pairs: s.pairs.map(({ games, ...p }) => ({ ...p, rated: qualifies({ games }) && modelOf.get(p.a) !== modelOf.get(p.b) })) };
}

/** The most an uploaded series may hold. */
export const SERIES_LIMITS = { bytes: 2_000_000, maps: 8, entries: 40, pairs: 400, gamesPerPair: 400, ticks: 100_000, text: 120 } as const;

/** Reads an uploaded series: checks every field, then works every tally out again from the games, so nothing in
 *  the upload but the games themselves is taken on trust. Throws an Error that says what is wrong. */
export function parseSeries(body: unknown): SeriesFile {
  const L = SERIES_LIMITS;
  const bad = (what: string): never => { throw new Error(`series: ${what}`); };
  const obj = (v: unknown, where: string): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : bad(`${where} must be an object`));
  const list = (v: unknown, where: string, min: number, max: number): unknown[] => (Array.isArray(v) && v.length >= min && v.length <= max ? v : bad(`${where} must be a list of ${min} to ${max}`));
  const whole = (v: unknown, where: string, min: number, max: number): number => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : bad(`${where} must be a whole number from ${min} to ${max}`));
  const text = (v: unknown, where: string): string => (typeof v === 'string' && v.length > 0 && v.length <= L.text && !/[\u0000-\u001f]/.test(v) ? v : bad(`${where} must be 1 to ${L.text} characters of text`));
  const distinct = (xs: string[], where: string): void => { if (new Set(xs).size !== xs.length) bad(`${where} must not repeat`); };

  const s = obj(body, 'the body');
  if (s.version !== 1) bad('version must be 1');
  const maps = list(s.maps, 'maps', 1, L.maps).map((m, i) => text(m, `maps[${i}]`));
  distinct(maps, 'maps');
  const head: SeriesHead = {
    maps, seeds: whole(s.seeds, 'seeds', 1, L.gamesPerPair), firstSeed: whole(s.firstSeed, 'firstSeed', 0, 2 ** 31), ticks: whole(s.ticks, 'ticks', 1, L.ticks),
    rules: s.rules === undefined ? {} : obj(s.rules, 'rules'),
  };
  if (JSON.stringify(head.rules).length > 2000) bad('rules is too long');
  const entries = list(s.entries, 'entries', 2, L.entries).map((v, i) => {
    const e = obj(v, `entries[${i}]`);
    if (e.hash !== undefined && (typeof e.hash !== 'string' || !/^[0-9a-f]{64}$/.test(e.hash))) bad(`entries[${i}].hash must be a SHA-256 in hex`);
    return { id: text(e.id, `entries[${i}].id`), model: text(e.model, `entries[${i}].model`), prep: text(e.prep, `entries[${i}].prep`), ...(e.hash === undefined ? {} : { hash: e.hash as string }) };
  });
  distinct(entries.map((e) => e.id), 'entry ids');
  const known = new Set(entries.map((e) => e.id));
  const pairs = list(s.pairs, 'pairs', 1, L.pairs).map((v, i) => {
    const where = `pairs[${i}]`, p = obj(v, where);
    const a = text(p.a, `${where}.a`), b = text(p.b, `${where}.b`);
    if (!known.has(a) || !known.has(b) || a === b) bad(`${where} must name two different entries`);
    const games = list(p.games, `${where}.games`, 1, L.gamesPerPair).map((w, k): SeriesGame => {
      const at = `${where}.games[${k}]`, g = obj(w, at);
      const map = text(g.map, `${at}.map`);
      if (!maps.includes(map)) bad(`${at}.map is not one of the series' maps`);
      const hp = list(g.hp, `${at}.hp`, 2, 2).map((x) => whole(x, `${at}.hp`, 0, 1_000_000)) as [number, number];
      const result = whole(g.result, `${at}.result`, -1, 1) as 1 | 0 | -1;
      const killedAt = whole(g.killedAt, `${at}.killedAt`, -1, head.ticks);
      const destroyed = g.destroyed === undefined ? undefined : list(g.destroyed, `${at}.destroyed`, 2, 2).map((x) => whole(x, `${at}.destroyed`, 0, 100_000_000)) as [number, number];
      // With two factions the better place is the base with more hit points left; a base that fell has none. Equal
      // hit points at the cap go to the tiebreak, which may name either.
      const tiebreak = killedAt < 0 && hp[0] === hp[1];
      if (!tiebreak && result !== Math.sign(hp[0] - hp[1])) bad(`${at}.result does not follow from its hit points`);
      return { map, seed: whole(g.seed, `${at}.seed`, 0, 2 ** 31), site: whole(g.site, `${at}.site`, 0, 1) as 0 | 1, ticks: whole(g.ticks, `${at}.ticks`, 0, head.ticks), result, hp, killedAt, ...(destroyed ? { destroyed } : {}) };
    });
    distinct(games.map((g) => `${g.map}/${g.seed}/${g.site}`), `${where}: games (map, seed and site)`);
    return { a, b, games };
  });
  distinct(pairs.map((p) => [p.a, p.b].sort().join('\u0000')), 'pairs');
  return summarise(entries, pairs, head);
}

/** One kept series, as `GET /api/series` lists it and `GET /api/series/:id` returns it. */
export interface SeriesInfo {
  id: string;
  /** When it was uploaded, in milliseconds since 1970: its place in the order the ratings are worked out in. */
  created: number;
  summary: SeriesSummary;
  /** Where the whole file is, games included. */
  fileUrl: string;
}
/** `GET /api/series`: newest first. */
export interface SeriesListPage { series: SeriesInfo[] }
/** `POST /api/admin/series` (the admin only, behind Cloudflare Access), body: a series file as `arena rate` writes it. */
export interface CreateSeriesResponse { id: string; url: string; /** How many of its pairs count towards the ratings. */ rated: number }

export const SERIES_ID = /^[a-z0-9]{16}$/;
export const seriesListPath = '/api/series';
/** `POST` adds a series, `DELETE …/:id` removes one: the admin only, behind Cloudflare Access. */
export const ADMIN_SERIES_PATH = '/api/admin/series';
export const seriesPath = (id: string): string => `/api/series/${id}`;
export const seriesFilePath = (id: string): string => `/api/series/${id}/file`;
