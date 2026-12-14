// A rated series: two prepared setups compared over many free games (src/harness/rate.ts, `arena rate`).
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { Library } from '../src/harness/library';
import {
  SERIES, describeSeries, exampleEntry, meanInterval, pairings, playPair, playSeries, prepEntry, qualifies, schedule, summarise, tally, wilson,
  type SeriesEntry, type SeriesFile, type SeriesGame,
} from '../src/harness/rate';
import type { MapFile } from '../src/sim/types';
import { open } from './helpers';

const root = join(__dirname, '..');
const small = (name: string): MapFile => ({
  name, width: 32, height: 14, rows: open(32, 14),
  deposits: [{ x: 7, y: 4, kind: 'ore', amount: 1500 }, { x: 24, y: 9, kind: 'ore', amount: 1500 }, { x: 5, y: 8, kind: 'crystal', amount: 400 }, { x: 26, y: 5, kind: 'crystal', amount: 400 }],
  sites: [{ x: 2, y: 2 }, { x: 29, y: 11 }],
});
const game = (result: 1 | 0 | -1, hp: [number, number] = [400, 400], o: Partial<SeriesGame> = {}): SeriesGame => ({ map: 'm', seed: 1, site: 0, ticks: 100, result, hp, killedAt: -1, ...o });

describe('series statistics', () => {
  it('the Wilson interval narrows with games and never leaves 0..1', () => {
    expect(wilson(0.5, 0)).toEqual({ lo: 0, hi: 1 });
    const ten = wilson(0.5, 10), forty = wilson(0.5, 40);
    expect(ten.lo).toBeCloseTo(0.2366, 3);
    expect(ten.hi).toBeCloseTo(0.7634, 3);
    expect(forty.hi - forty.lo).toBeLessThan(ten.hi - ten.lo);
    const sweep = wilson(1, 20);
    expect(sweep.hi).toBe(1);
    expect(sweep.lo).toBeCloseTo(0.8389, 3);
    expect(wilson(0, 20).lo).toBe(0);
    expect(wilson(0, 20).hi).toBeCloseTo(1 - sweep.lo, 6);
  });

  it('the mean interval is the mean alone for fewer than two values', () => {
    expect(meanInterval([])).toEqual({ mean: 0, lo: 0, hi: 0 });
    expect(meanInterval([7])).toEqual({ mean: 7, lo: 7, hi: 7 });
    const m = meanInterval([0, 10, 20]);
    expect(m.mean).toBe(10);
    expect(m.hi - m.mean).toBeCloseTo((SERIES.z * 10) / Math.sqrt(3), 6);
    expect(m.mean - m.lo).toBeCloseTo(m.hi - m.mean, 9);
  });

  it('a tally counts a draw as half a win and names a side only when the interval clears one half', () => {
    const mixed = tally([game(1, [400, 0]), game(1, [400, 100]), game(0), game(-1, [0, 400])]);
    expect(mixed).toMatchObject({ n: 4, wins: 2, draws: 1, losses: 1, score: 0.625, verdict: 'even' });
    expect(mixed.margin.mean).toBe(75);
    const sweep = tally(Array.from({ length: 20 }, () => game(1, [400, 0])));
    expect(sweep).toMatchObject({ verdict: 'ahead', score: 1, margin: { mean: 400, lo: 400, hi: 400 } });
    // The same games from the other side.
    const lost = tally(Array.from({ length: 20 }, () => game(1, [400, 0])), true);
    expect(lost).toMatchObject({ verdict: 'behind', wins: 0, losses: 20, score: 0, margin: { mean: -400 } });
    expect(tally([])).toMatchObject({ n: 0, score: 0.5, verdict: 'even', interval: { lo: 0, hi: 1 } });
    // Twenty draws separate nobody.
    expect(tally(Array.from({ length: 20 }, () => game(0))).verdict).toBe('even');
  });

  it('the schedule plays every seed from both sites and shares no seed between maps', () => {
    const s = schedule(2, 3, 10);
    expect(s.length).toBe(12);
    expect(s.filter((f) => f.site === 0).length).toBe(6);
    expect(new Set(s.map((f) => `${f.map}/${f.seed}/${f.site}`)).size).toBe(12);
    const seedsOf = (m: number) => new Set(s.filter((f) => f.map === m).map((f) => f.seed));
    expect([...seedsOf(0)]).toEqual([10, 11, 12]);
    expect([...seedsOf(1)]).toEqual([13, 14, 15]);
    expect(schedule(2).length).toBe(2 * 2 * SERIES.seeds);
    expect(schedule(2).length).toBeGreaterThanOrEqual(SERIES.minGames);
  });

  it('pairs setups of different models, and one model\'s own only when asked', () => {
    const es = [{ id: 'a#1', model: 'a' }, { id: 'a#2', model: 'a' }, { id: 'b#1', model: 'b' }];
    expect(pairings(es)).toEqual([[0, 2], [1, 2]]);
    expect(pairings(es, true)).toEqual([[0, 1], [0, 2], [1, 2]]);
  });

  it('a pair qualifies for a rating with enough games on enough maps from both sites', () => {
    const full = schedule(2).map((f) => game(1, [400, 0], { map: `m${f.map}`, seed: f.seed, site: f.site }));
    expect(qualifies({ games: full })).toBe(true);
    expect(qualifies({ games: full.slice(0, SERIES.minGames - 1) })).toBe(false);
    expect(qualifies({ games: full.map((g) => ({ ...g, map: 'one' })) })).toBe(false);
    expect(qualifies({ games: full.map((g) => (g.map === 'm1' ? { ...g, site: 0 as const } : g)) })).toBe(false);
  });
});

describe('playing a series', () => {
  let examples: Library;
  let strong: SeriesEntry, idle: SeriesEntry, idle2: SeriesEntry;
  const maps = [small('north'), small('south')];
  beforeAll(async () => {
    examples = await Library.withExamples();
    strong = exampleEntry(examples);
    // A library whose base has no program: it builds nothing, so it can only draw or lose.
    const none = await Library.withExamples();
    none.baseProgram = null;
    idle = prepEntry(none, { id: 'idle#1', model: 'idle', prep: 'idle.json', hash: 'abc' });
    idle2 = { ...idle, id: 'idle#2' };
  });

  it('plays the whole schedule, the same every time, and never beats a setup with one that does nothing', () => {
    const seen: number[] = [];
    const o = { maps, seeds: 2, ticks: 700 };
    const p = playPair(strong, idle, o, (_g, i, of) => seen.push(i * 100 + of));
    expect(p.games.length).toBe(8);
    expect(seen).toEqual([8, 108, 208, 308, 408, 508, 608, 708]);
    expect(p.games.map((g) => g.map)).toEqual(['north', 'north', 'north', 'north', 'south', 'south', 'south', 'south']);
    expect(p.games.map((g) => g.site)).toEqual([0, 1, 0, 1, 0, 1, 0, 1]);
    expect(p.n).toBe(8);
    expect(p.losses).toBe(0);
    expect(p.wins + p.draws).toBe(8);
    for (const g of p.games) {
      expect(g.ticks).toBeLessThanOrEqual(700);
      expect(g.hp[0]).toBeGreaterThanOrEqual(g.hp[1]);
      if (g.killedAt >= 0) expect(g.hp[1]).toBe(0);
    }
    expect(playPair(strong, idle, o)).toEqual(p);
  });

  it('a game can run longer than a practice match may', () => {
    const p = playPair(idle, idle2, { maps: [maps[0]], seeds: 1, ticks: 6500 });
    expect(p.games.map((g) => g.ticks)).toEqual([6500, 6500]);
    expect(p).toMatchObject({ draws: 2, verdict: 'even', margin: { mean: 0 } });
  });

  it('the game length defaults to the tick cap of the rules given', () => {
    const p = playPair(idle, idle2, { maps: [maps[0]], seeds: 1, rules: { tickCap: 150 } });
    expect(p.games.map((g) => g.ticks)).toEqual([150, 150]);
  });

  it('refuses a setup that cannot be put into a match, and says whose it is', () => {
    const broken: SeriesEntry = { id: 'broken#1', model: 'broken', prep: 'x', side: () => ({ designs: examples.designs, base: 'foreman', blueprints: ['nothing'] }) };
    expect(() => playPair(strong, broken, { maps, seeds: 1, ticks: 50 })).toThrow(/examples#1 against broken#1 on north: broken#1: blueprints: no design named "nothing"/);
    expect(() => playPair(broken, strong, { maps, seeds: 1, ticks: 50 })).toThrow(/broken#1 against examples#1 on north: broken#1: /);
  });

  it('sums pairs up by setup and by model, leaving a model\'s own preps out of the model table', () => {
    const pairs: number[] = [];
    let games = 0;
    const s = playSeries([strong, idle, idle2], { maps, seeds: 1, ticks: 400, sameModel: true }, { onPair: (_p, k, of) => pairs.push(k * 10 + of), onGame: () => games++ });
    expect(pairs).toEqual([3, 13, 23]);
    expect(games).toBe(12);
    expect(s).toMatchObject({ version: 1, maps: ['north', 'south'], seeds: 1, firstSeed: 1, ticks: 400, games: 4, rules: {} });
    expect(s.pairs.map((p) => `${p.a} v ${p.b}`)).toEqual(['examples#1 v idle#1', 'examples#1 v idle#2', 'idle#1 v idle#2']);
    expect(s.models.length).toBe(1);
    expect(s.models[0]).toMatchObject({ a: 'examples', b: 'idle', n: 8 });
    expect(s.models[0].wins).toBe(s.pairs[0].wins + s.pairs[1].wins);
    const [ex, i1] = s.entries;
    expect(ex).toMatchObject({ id: 'examples#1', model: 'examples', prep: 'examples', n: 8 });
    expect(ex.hash).toBeUndefined();
    // idle#1 played examples (as the second entry) and idle#2 (as the first).
    expect(i1).toMatchObject({ id: 'idle#1', hash: 'abc', n: 8 });
    expect(i1.losses).toBe(s.pairs[0].wins + s.pairs[2].losses);
    expect(i1.margin.mean).toBeLessThanOrEqual(0);
    expect(ex.series.ahead + ex.series.even + ex.series.behind).toBe(2);
    expect(qualifies(s.pairs[0])).toBe(false);

    const text = describeSeries(s);
    expect(text).toMatch(/^# Series: 3 setups, 3 pair\(s\), 4 games each/);
    expect(text).toContain('| examples v idle |');
    expect(text).toContain('| idle#1 v idle#2 | 0-4-0 | 50% (15% to 85%) | 0 (0 to 0) | not separated | 0 of 4 |');
    expect(text).toContain('Seeds 1 to 2, 1 per map');
  });

  it('without sameModel a single model has nothing to play', () => {
    expect(playSeries([idle, idle2], { maps, seeds: 1, ticks: 50 }).pairs).toEqual([]);
    expect(() => playSeries([idle, idle], { maps, seeds: 1, ticks: 50 })).toThrow(/share an id/);
    expect(() => playSeries([idle, idle2], { maps: [], seeds: 1 })).toThrow(/at least one map/);
  });

  it('the summary words a decided series by who is ahead', () => {
    const sweep = Array.from({ length: 20 }, (_x, i) => game(1, [400, 0], { killedAt: 300 + i }));
    const lost = sweep.map((g) => ({ ...g, result: -1 as const, hp: [0, 400] as [number, number] }));
    const es = [{ id: 'a#1', model: 'a', prep: 'a.json' }, { id: 'b#1', model: 'b', prep: 'b.json' }, { id: 'c#1', model: 'c', prep: 'c.json' }];
    const s = summarise(es, [{ a: 'a#1', b: 'b#1', ...tally(sweep), games: sweep }, { a: 'c#1', b: 'a#1', ...tally(sweep), games: sweep }, { a: 'b#1', b: 'c#1', ...tally(lost), games: lost }], { maps: ['m'], seeds: 10, firstSeed: 1, ticks: 6000, rules: {} });
    expect(s.models.map((m) => `${m.a} v ${m.b}: ${m.verdict} ${m.series.ahead}-${m.series.even}-${m.series.behind}`)).toEqual(['a v b: ahead 1-0-0', 'a v c: behind 0-0-1', 'b v c: behind 0-0-1']);
    expect(s.entries.find((e) => e.id === 'a#1')).toMatchObject({ n: 40, wins: 20, losses: 20, series: { ahead: 1, even: 0, behind: 1 } });
    const text = describeSeries(s);
    expect(text).toContain('| a v b | 20-0-0 | 100% (84% to 100%) | +400 (+400 to +400) | 1-0-0 | a |');
    expect(text).toContain('| a v c | 0-0-20 | 0% (0% to 16%) | -400 (-400 to -400) | 0-0-1 | c |');
    expect(text).toContain('| b#1 v c#1 | 0-0-20 | 0% (0% to 16%) | -400 (-400 to -400) | c#1 | 20 of 20 |');
  });
});

describe('arena rate', () => {
  const tmp = () => mkdtempSync(join(tmpdir(), 'arena-rate-'));
  async function cli(...argv: string[]): Promise<{ code: number; out: string }> {
    const lines: string[] = [];
    const code = await main(argv, (l) => lines.push(l));
    return { code, out: lines.join('\n') };
  }
  const maps = [join(root, 'maps/faultline.json'), join(root, 'maps/highlands.json')];
  const config = (dir: string, cfg: unknown): string => { const p = join(dir, 'series.json'); writeFileSync(p, typeof cfg === 'string' ? cfg : JSON.stringify(cfg)); return p; };

  it('plays prep files against each other and writes the result as data and as a page', async () => {
    const dir = tmp();
    const lib = await Library.withExamples();
    writeFileSync(join(dir, 'prep-a.json'), JSON.stringify(lib.toFile('model-a')));
    lib.baseProgram = null;
    writeFileSync(join(dir, 'prep-b.json'), JSON.stringify(lib.toFile('model-b')));
    const cfg = config(dir, { maps, seeds: 1, ticks: 200, out: 'results', entries: [{ model: 'model-a', preps: ['prep-a.json', 'examples'] }, { model: 'model-b', preps: ['prep-b.json'] }] });
    const r = await cli('rate', cfg);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('model-b#1 (prep-b.json) has no base program');
    expect(r.out).toMatch(/pair 1 of 2: model-a#1 v model-b#1: \d+-\d+-\d+, win rate \d+% \(\d+% to \d+%\), margin -?[\d.]+ hp: /);
    expect(r.out).toMatch(/model-a v model-b: \d+-\d+-\d+ over 8 games/);
    expect(r.out).toContain('too few games or maps for a rating');
    const s: SeriesFile = JSON.parse(readFileSync(join(dir, 'results', 'series.json'), 'utf8'));
    expect(s).toMatchObject({ maps: ['faultline', 'highlands'], seeds: 1, ticks: 200, games: 4 });
    expect(s.entries.map((e) => [e.id, e.prep])).toEqual([['model-a#1', 'prep-a.json'], ['model-a#2', 'examples'], ['model-b#1', 'prep-b.json']]);
    expect(s.entries[0].hash).toMatch(/^[0-9a-f]{64}$/);
    expect(s.pairs.length).toBe(2);
    expect(readFileSync(join(dir, 'results', 'series.md'), 'utf8')).toContain('## Model against model');

    // Flags override the config; one model's preps play each other only when asked.
    const again = await cli('rate', cfg, '--out', join(dir, 'more'), '--seeds', '1', '--ticks', '60', '--same-model', 'true');
    expect(again.code, again.out).toBe(0);
    const more: SeriesFile = JSON.parse(readFileSync(join(dir, 'more', 'series.json'), 'utf8'));
    expect(more.ticks).toBe(60);
    expect(more.pairs.length).toBe(3);
  });

  it('"random-2p" in the maps plays a random map with a seed of its own, picked for this series', async () => {
    const dir = tmp();
    const cfg = config(dir, { maps: ['random-2p', 'random-2p'], seeds: 1, ticks: 40, entries: [{ model: 'a', preps: ['examples'] }, { model: 'b', preps: ['examples'] }] });
    const r = await cli('rate', cfg);
    expect(r.code, r.out).toBe(0);
    const s: SeriesFile = JSON.parse(readFileSync(join(dir, 'out', 'series.json'), 'utf8'));
    expect(s.maps).toHaveLength(2);
    for (const m of s.maps) expect(m).toMatch(/^random-2p-\d+$/);
  });

  it('explains a config it cannot use', async () => {
    const dir = tmp();
    const entries = [{ model: 'a', preps: ['examples'] }, { model: 'b', preps: ['examples'] }];
    const bad = async (cfg: unknown, ...flags: string[]) => { const r = await cli('rate', config(dir, cfg), ...flags); expect(r.code).toBe(1); expect(existsSync(join(dir, 'out'))).toBe(false); return r.out; };
    expect((await cli('rate')).out).toContain('Usage:');
    expect((await cli('rate', join(dir, 'nothing.json'))).out).toContain('no such config file');
    expect(await bad('{')).toContain('is not valid JSON');
    expect(await bad({ maps: [], entries })).toContain('"maps" must list at least one map file');
    expect(await bad({ maps: ['nowhere.json'], entries })).toContain('no such map file');
    writeFileSync(join(dir, 'broken-map.json'), JSON.stringify({ name: 'broken' }));
    expect(await bad({ maps: ['broken-map.json'], entries })).toMatch(/map .*broken-map\.json: /);
    expect(await bad({ maps: [maps[0], maps[0]], entries })).toContain('two maps have the same name');
    expect(await bad({ maps, seeds: 0, entries })).toContain('"seeds" must be a whole number, 1 or more');
    expect(await bad({ maps, ticks: 1.5, entries })).toContain('"ticks" must be a whole number');
    expect(await bad({ maps, entries }, '--seeds', '0')).toContain('--seeds must be 1 or more');
    expect(await bad({ maps })).toContain('"entries" must list each model');
    expect(await bad({ maps, entries: [{ preps: ['examples'] }] })).toContain('every entry needs a model');
    expect(await bad({ maps, entries: [entries[0], entries[0]] })).toContain('two entries are for the model "a"');
    expect(await bad({ maps, entries: [{ model: 'a', preps: [] }] })).toContain('needs "preps"');
    expect(await bad({ maps, entries: [{ model: 'a', preps: ['gone.json'] }] })).toContain('no such prep file');
    writeFileSync(join(dir, 'not-prep.json'), '{"version":2}');
    expect(await bad({ maps, entries: [{ model: 'a', preps: ['not-prep.json'] }] })).toContain('not a prep file this version understands');
    expect(await bad({ maps, entries: [entries[0]] })).toContain('at least two setups');
    expect(await bad({ maps, ticks: 50, seeds: 1, entries: [{ model: 'a', preps: ['examples', 'examples'] }] })).toContain('every setup is from the same model');
    // A prep whose blueprints name a design that is no bot cannot be fielded... but such names are dropped on loading, so a
    // broken setup can only come from a base program the game refuses. An unknown base program is dropped too.
    const lib = await Library.withExamples();
    const file = lib.toFile('c');
    writeFileSync(join(dir, 'odd.json'), JSON.stringify({ ...file, baseProgram: 'nobody', blueprints: ['nobody'] }));
    const ok = await cli('rate', config(dir, { maps, ticks: 40, seeds: 1, out: 'odd-out', entries: [{ model: 'c', preps: ['odd.json'] }, entries[0]] }));
    expect(ok.code, ok.out).toBe(0);
    expect(ok.out).toContain('c#1 (odd.json) has no base program');
  });
});
