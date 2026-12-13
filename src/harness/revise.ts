// The revision round: after a series, a model is shown how its setup did against real opponents and may change it.
//
// In prep a model only ever plays the example setup or itself. A series is the first time its setup meets another
// model's. A revision session hands that back: the results against every setup it met, a full report of its worst
// game against each, and practice matches against those same setups (it never sees what is in them, only how a
// game went). What it saves is a new prep file, which plays the next series. Whether a model gets better from
// reading its own results is itself something to measure.
import type { Rules } from '../config';
import type { MapFile } from '../sim/types';
import type { PairResult, SeriesFile, SeriesGame } from '../server/series';
import type { Library } from './library';
import type { SeriesEntry } from './rate';
import { describeSimulation, simulateMatch, type SimReport } from './simulate';
import type { Practice } from './tools';

/** How many games are reported in full: the worst against each rival, up to this many rivals (the hardest first). */
export const REVISION = {
  reports: 4,
  /** Room for the turn updates of each full report: a quarter of what a practice match's answer gets, so the four
   *  together are one practice match's worth of reading. */
  reportChars: 15_000,
} as const;

/** One of the series' pairs seen from the setup being revised. `flip`: it was the pair's second entry. */
interface Met { rival: string; label: string; pair: PairResult; flip: boolean }

/** The pairs `id` played, hardest opponent first (lowest win rate, then worst margin), labelled rival-1, rival-2, … */
export function met(series: SeriesFile, id: string): Met[] {
  const mine = series.pairs.filter((p) => p.a === id || p.b === id).map((pair) => ({ pair, flip: pair.b === id, rival: pair.a === id ? pair.b : pair.a }));
  const score = (m: { pair: PairResult; flip: boolean }) => (m.flip ? 1 - m.pair.score : m.pair.score);
  const margin = (m: { pair: PairResult; flip: boolean }) => (m.flip ? -m.pair.margin.mean : m.pair.margin.mean);
  mine.sort((x, y) => score(x) - score(y) || margin(x) - margin(y) || (x.rival < y.rival ? -1 : 1));
  return mine.map((m, i) => ({ ...m, label: `rival-${i + 1}` }));
}

/** A game's result and margin for the setup being revised. */
const own = (g: SeriesGame, flip: boolean) => ({ result: (flip ? -g.result : g.result) as number, margin: flip ? g.hp[1] - g.hp[0] : g.hp[0] - g.hp[1] });
/** The game to report in full: the worst result, then the worst margin, then the earliest end. */
export function worstGame(games: SeriesGame[], flip: boolean): SeriesGame {
  return [...games].sort((x, y) => own(x, flip).result - own(y, flip).result || own(x, flip).margin - own(y, flip).margin || x.ticks - y.ticks)[0];
}

/** The same report with the two sides exchanged, so the second side reads it as "you". Its turn updates must
 *  already be the second side's (`viewer: 1`): they are not exchanged, there being only one side's. */
export function turnedReport(r: SimReport): SimReport {
  return { ...r, places: [r.places[1], r.places[0]], factions: [r.factions[1], r.factions[0]] };
}

const record = (games: SeriesGame[], flip: boolean): string => {
  const rs = games.map((g) => own(g, flip));
  const w = rs.filter((r) => r.result > 0).length, l = rs.filter((r) => r.result < 0).length;
  return `${w}-${rs.length - w - l}-${l}`;
};
const signed = (x: number): string => (x > 0 ? `+${x}` : `${x}`);

export interface RevisionInput {
  series: SeriesFile;
  /** The setup being revised: an entry id of the series. */
  id: string;
  /** Every setup of the series, as played, by id. */
  entries: Map<string, SeriesEntry>;
  /** The series' maps, by name. */
  maps: Map<string, MapFile>;
  /** The library being revised, for the summary of what the agent starts with. */
  lib: Library;
}

/** What the agent reads at the start of a revision session, and the rivals its practice matches can name. Games are
 *  played again here to get their full reports: a series is deterministic, so they are the same games. */
export function revisionBrief(input: RevisionInput): { text: string; rivals: NonNullable<Practice['rivals']> } {
  const { series, id, entries, maps, lib } = input;
  const me = entries.get(id);
  if (!me || !series.entries.some((e) => e.id === id)) throw new Error(`the series has no setup "${id}". It has: ${series.entries.map((e) => e.id).join(', ')}`);
  const faced = met(series, id);
  if (!faced.length) throw new Error(`"${id}" played nobody in this series`);
  for (const m of faced) if (!entries.has(m.rival)) throw new Error(`the series names a setup "${m.rival}" that was not given`);
  const rules = series.rules as Partial<Rules>;
  const out: string[] = [];
  out.push(`This is a revision session. Your setup has played a series with nobody awake on either side: ${series.games} games against each of ${faced.length} other setup(s), on ${series.maps.length} map(s) (${series.maps.join(', ')}), ${series.seeds} seeds a map, each seed from both starting sites, ${series.ticks} ticks a game. The other setups were prepared by other agents the way you prepared yours. Below is how yours did.`);
  out.push('', `Your setup: base program ${lib.baseProgram ? `"${lib.baseProgram}"` : 'NONE (your base built nothing)'}; blueprints ${lib.blueprints.join(', ') || 'none'}. Your library and notes are as you left them (list_designs, get_design).`);
  if (lib.notes) out.push('', 'Your notes:', lib.notes);
  out.push('', '--- results: wins-draws-losses for you; margin is your base hit points minus the other\'s at the end, averaged ---');
  for (const m of faced) {
    const games = m.pair.games, mine = (g: SeriesGame) => own(g, m.flip);
    const mean = Math.round((games.reduce((a, g) => a + mine(g).margin, 0) / games.length) * 10) / 10;
    const kills = games.filter((g) => g.killedAt >= 0 && mine(g).result > 0), deaths = games.filter((g) => g.killedAt >= 0 && mine(g).result < 0);
    const median = (gs: SeriesGame[]) => [...gs].sort((x, y) => x.killedAt - y.killedAt)[gs.length >> 1].killedAt;
    out.push(`${m.label}: ${record(games, m.flip)}, margin ${signed(mean)}. `
      + `You destroyed its base in ${kills.length} game(s)${kills.length ? ` (median tick ${median(kills)})` : ''}; it destroyed yours in ${deaths.length}${deaths.length ? ` (median tick ${median(deaths)})` : ''}; ${games.length - kills.length - deaths.length} went to the tick cap.`);
    out.push(`  by map: ${series.maps.map((name) => `${name} ${record(games.filter((g) => g.map === name), m.flip)}`).join(', ')}`);
    // `site` is the first entry's; the setup being revised started at the other one when it was the second.
    out.push(`  by your starting site: ${[0, 1].map((s) => `site ${s} ${record(games.filter((g) => (m.flip ? 1 - g.site : g.site) === s), m.flip)}`).join(', ')}`);
  }
  const shown = faced.slice(0, REVISION.reports);
  out.push('', `--- full reports: your worst game against ${shown.length === faced.length ? 'each' : `the ${shown.length} hardest`} ---`);
  for (const m of shown) {
    const g = worstGame(m.pair.games, m.flip), map = maps.get(g.map), rival = entries.get(m.rival);
    if (!map || !rival) throw new Error(`the series names a map "${g.map}" that was not given`);
    const [a, b] = m.flip ? [rival, me] : [me, rival];
    const r = simulateMatch([{ name: m.flip ? m.label : 'you', ...a.side(map, g.site) }, { name: m.flip ? 'you' : m.label, ...b.side(map, 1 - g.site) }], { map, rules, seed: g.seed, site: g.site, ticks: series.ticks, maxTicks: series.ticks, viewer: m.flip ? 1 : 0 });
    if ('error' in r) throw new Error(`could not replay the game against ${m.rival}: ${r.error}`);
    out.push(`=== against ${m.label}: map ${g.map}, seed ${g.seed}, you started at site ${m.flip ? 1 - g.site : g.site} ===`, describeSimulation(m.flip ? turnedReport(r) : r, { chars: REVISION.reportChars }));
  }
  out.push('', `--- what you can do ---`);
  out.push(`Change anything: designs, the base program, its blueprints, your notes. In this session simulate_match can also play your setup against the setups you met: opponent ${faced.map((m) => `"${m.label}"`).join(', ')}. Those games are on the practice map, not the series maps, and you see only how they went, never what is in the other setup. The other agents are revising too, so do not fit your setup to one opponent's habits alone.`);
  out.push('Your next series is played the same way on the same maps, with new seeds, by whatever your library holds when you call end_turn: the base program and blueprints set with set_base_program. Whatever you leave unused of this session\'s budget is lost.');
  return { text: out.join('\n'), rivals: faced.map((m) => ({ name: m.label, side: entries.get(m.rival)!.side })) };
}
