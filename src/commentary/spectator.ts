// Spectator words: what the commentator and the writers' room put in text people read (captions, spoken lines,
// titles, the summary, the tagline, callouts, quote sources) names bots by their spectator names and times by
// match time, never by tick numbers or unit ids. The ids and ticks stay in the machine-facing parts (tools, shots'
// ticks and units, notes' units and evidence), which is how both find bots and moments for the video.
import { botPhrase, matchClock, nameBots, type BotNamer } from '../replay/bot-names';
import type { Replay } from '../replay/format';

const clip = (text: string, n: number): string => (text.length > n ? text.slice(0, n - 1) + '…' : text);

/** The id-to-name table for a prompt: one line a bot, in the order they appeared. At most `limit` lines. */
export function botTable(replay: Replay, namer: BotNamer = nameBots(replay), limit = 400): string {
  const names = replay.header.factions.map((f) => f.name), all = namer.all();
  const rows = all.slice(0, limit).map((b) => `${b.id} = ${names[b.faction] ?? `faction ${b.faction}`}'s ${b.name} ("${botPhrase(b, names[b.faction] ?? `faction ${b.faction}`)}"), from ${matchClock(b.tick)}`);
  if (all.length > limit) rows.push(`... and ${all.length - limit} more, named the same way in the order they appeared.`);
  return rows.join('\n') || '(no bots)';
}

/** How to write for spectators: the rule both prompts give. */
export const SPECTATOR_RULE = `Text that people read or hear (captions, spoken lines, titles, the summary, the tagline, callouts, the source of a quote) speaks spectator, not engine. Name a bot by its spectator name from the table ("Fighter Charlie", "Red's Miner Alpha") or in plain words ("Gemini's third miner", "red's last guard"), never by its id. Say when by match time ("1:05 in", "at the three-minute mark") or in relative words ("moments later", "early on"), never by tick number: the match clock runs at 10 ticks a second, so tick 650 is 1:05. The same goes for how long something lasts: a stretch of ticks is a tenth as many seconds (300 ticks is 30 seconds, 1,800 ticks is 3 minutes), and no match runs past the tick cap, so nothing in it lasts more than a few minutes. Say "ten times a second", not "every tick". Tool answers, shots' ticks and units, and notes' units and evidence keep ids and ticks: that is how you find bots and moments.`;

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const TENS: Record<string, number> = { thirty: 30, forty: 40, fifty: 50, sixty: 60, ninety: 90 };
/** A count in words or digits ("15", "fifteen", "a", "half an"), or null. */
function countOf(word: string): number | null {
  const w = word.toLowerCase().replace(/,/g, '');
  if (/^\d+(\.\d+)?$/.test(w)) return Number(w);
  if (w === 'a' || w === 'an') return 1;
  if (/^half an?$/.test(w)) return 0.5;
  const i = NUMBER_WORDS.indexOf(w);
  return i >= 0 ? i : TENS[w] ?? null;
}
const COUNT = String.raw`\d+(?:,\d{3})*(?:\.\d+)?|half an?|an?|${[...NUMBER_WORDS, ...Object.keys(TENS)].join('|')}`;

/**
 * Lengths of time in `text` that no stretch of this match could have lasted: longer than the whole match (`ticks`
 * long, at 10 ticks a second). The usual cause is a stretch of ticks read as seconds. One message each.
 */
export function impossibleSpans(text: string, ticks: number): string[] {
  const out = new Set<string>(), whole = ticks / 10;
  for (const m of text.matchAll(new RegExp(String.raw`\b(${COUNT})(?:\s*-\s*|\s+)(minutes?|mins?|hours?)\b`, 'gi'))) {
    const n = countOf(m[1]);
    if (n === null) continue;
    const seconds = n * (/^h/i.test(m[2]) ? 3600 : 60);
    if (seconds > whole + 30) out.add(`"${m[0]}" is longer than the whole match, which is ${matchClock(ticks)} long (10 ticks a second: ${ticks.toLocaleString('en-US')} ticks). Work lengths out from ticks: 600 ticks is a minute`);
  }
  return [...out];
}

/** What in `text` is engine talk: tick numbers, counts of ticks, unit ids, and lengths of time longer than the match
 *  (when its length in ticks is given). One message each, empty when it reads as spectator words. */
export function engineWords(text: string, ids: ReadonlySet<number>, ticks?: number): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(new RegExp(String.raw`\b(?:${COUNT}|every|each|per|few|many|several|hundreds? of|thousands? of)\s+ticks?\b`, 'gi'))) out.add(`"${m[0]}" (say it in seconds or plain words: the clock runs at 10 ticks a second)`);
  if (ticks !== undefined) for (const span of impossibleSpans(text, ticks)) out.add(span);
  for (const m of text.matchAll(/\b(?:ticks?|frames?)\s*#?\d+(?:,\d{3})*/gi)) out.add(`"${m[0]}" (say match time, as ${'"1:05 in"'}, or plain words, not ticks)`);
  for (const m of text.matchAll(/\b(?:units?|bots?|ids?)\s*#?\d+|#\d+/gi)) out.add(`"${m[0]}" (name the bot, not its id)`);
  for (const m of text.matchAll(/\b\d{3,}\b/g)) if (ids.has(Number(m[0])) && !/\b(?:units?|bots?|ids?)\s*#?$|#$/i.test(text.slice(0, m.index))) out.add(`"${m[0]}" (that is a unit id: name the bot instead)`);
  return [...out];
}

/** What the replay counts, for checking numbers said in text people read. */
export interface Tally {
  /** How many bots each faction had at each tick (bases and wrecks not counted). */
  bots: number[][];
  /** The tick of each time a bot changed sides (a capture), in order. */
  flips: number[];
}

/** Count the replay's bots per faction per tick, and when bots changed sides. */
export function tally(replay: Replay): Tally {
  const n = replay.header.factions.length, flips: number[] = [];
  const bots = replay.ticks.map((t, tick) => {
    const c = new Array<number>(n).fill(0);
    for (const u of t.units) if (u[1] === 0 && u[2] >= 0 && u[2] < n) c[u[2]]++;
    for (const e of t.ev ?? []) if (e.type === 'flashed' && e.from !== undefined && e.from !== e.faction) flips.push(tick);
    return c;
  });
  return { bots, flips };
}

/** How far either side of a time said in the text a count may have held, in ticks: "by 1:30" is not to the second, but it is not 1:35 either. */
const COUNT_SLACK = 30;
/** A side's bot count said as standing ("down to four bots", "had 12 bots", "five bots left"), not a part of an army. */
const STANDING = new RegExp(String.raw`\b(?:down to|left with|up to|grew to|had|has|have|fielding|fields)\s+(${COUNT})\s+bots?\b|\b(${COUNT})\s+bots?\s+(?:left|remaining|standing|alive|to (?:its|their|his|her) name)\b`, 'gi');
/** Words for bots changing sides, a stretch of seconds, and how many bots or times: a sentence with all three claims so
 *  many captures in so short a time ("eighteen bots change sides in under five seconds", "in six seconds bots changed
 *  sides 18 times"), in whatever order. */
const SIDES = /\b(?:changed? sides|changes sides|changing sides|turned|flipped|captured|boarded)\b/i;
const SECONDS = new RegExp(String.raw`\bin (?:under |less than |just |about |only |barely )?(${COUNT})\s+(?:match\s+)?seconds?\b`, 'i');
const HOW_MANY = new RegExp(String.raw`\b(${COUNT})\s+(?:(?!in\b|seconds?\b)[\w'-]+\s+){0,3}?(?:bots|units|raiders|fighters|miners|heavies|defenders|times)\b`, 'gi');

/**
 * Numbers in `text` that the match does not bear out. A bot count said as a side's standing with a match time in its
 * sentence ("By 1:30 MiniMax is down to four bots") must be some side's count within three seconds of that time. So
 * many captures in so many seconds ("eighteen bots change sides in under five seconds") must have happened in some
 * stretch that long (with a second to spare). Other numbers are not checked.
 */
export function wrongCounts(text: string, facts: Tally): string[] {
  const out = new Set<string>(), counts = facts.bots;
  if (!counts.length) return [];
  for (const sentence of text.split(/(?<=[.!?;])\s+|\n+/)) {
    const times = [...sentence.matchAll(/\b(\d{1,2}):([0-5]\d)\b/g)].map((m) => (Number(m[1]) * 60 + Number(m[2])) * 10);
    if (times.length) for (const m of sentence.matchAll(STANDING)) {
      const n = countOf(m[1] ?? m[2]);
      if (n === null || n !== Math.floor(n)) continue;
      const seen = times.map((tick) => {
        const from = Math.min(Math.max(0, tick - COUNT_SLACK), counts.length - 1), to = Math.min(counts.length - 1, tick + COUNT_SLACK);
        const lo = [...counts[from]], hi = [...lo];
        for (let t = from; t <= to; t++) counts[t].forEach((c, f) => { lo[f] = Math.min(lo[f], c); hi[f] = Math.max(hi[f], c); });
        return { tick, lo, hi };
      });
      if (seen.some(({ lo, hi }) => lo.some((l, f) => n >= l && n <= hi[f]))) continue;
      const at = seen[0], had = at.lo.map((l, f) => (l === at.hi[f] ? `${l}` : `${l} to ${at.hi[f]}`)).join(' and ');
      out.add(`"${m[0].trim()}" near ${matchClock(at.tick)}: no side had that many bots then (the sides had ${had}). Count them with the tools, or leave the number out`);
    }
    const secs = SECONDS.exec(sentence);
    if (secs && SIDES.test(sentence)) {
      const within = countOf(secs[1]), said = [...sentence.matchAll(HOW_MANY)].filter((m) => m.index !== secs.index + secs[0].indexOf(secs[1]));
      const n = said.reduce<number | null>((most, m) => { const c = countOf(m[1]); return c === null ? most : Math.max(most ?? 0, c); }, null); // the claim is the biggest number ("all three heavies: eighteen bots")
      if (within !== null && n !== null && n >= 2) {
        const span = (within + 1) * 10, f = facts.flips;
        let most = 0;
        for (let i = 0, j = 0; i < f.length; i++) { while (f[i] - f[j] > span) j++; most = Math.max(most, i - j + 1); }
        if (most < n) {
          // How long the quickest run of that many captures took, if there were that many at all.
          let fastest = Infinity;
          for (let i = n - 1; i < f.length; i++) fastest = Math.min(fastest, f[i] - f[i - n + 1]);
          out.add(`"${clip(sentence.trim(), 90)}": at most ${most} bots changed sides in any ${within} seconds${Number.isFinite(fastest) ? ` (${n} took ${Math.round(fastest / 10)} seconds at the quickest)` : ` (${f.length} changed sides in the whole match)`}. Count them with the tools, or say it without the numbers`);
        }
      }
    }
  }
  return [...out];
}

/** A field's engine words as one fault, or null. `ticks`: the match's length, to catch impossible lengths of time.
 *  `counts`: the replay's tally, to catch numbers the match does not bear out (wrongCounts). */
export function engineFault(what: string, text: string | undefined, ids: ReadonlySet<number>, ticks?: number, counts?: Tally): string | null {
  const found = text ? engineWords(text, ids, ticks) : [], wrong = text && counts ? wrongCounts(text, counts) : [];
  const parts = [...(found.length ? [`${what} is for spectators: ${found.join(', ')}. Use bot names from the table and match time`] : []), ...(wrong.length ? [`${what} miscounts: ${wrong.join('; ')}`] : [])];
  return parts.length ? parts.join('. ') : null;
}

const ROLES = new Set(['miner', 'fighter', 'tug', 'scout']);
/** How long after a shot's end a bot may come on the map and still count as there: it is being built as the shot ends. */
const BUILT_SLACK = 30;

/** When the first bot of each bot design came on the map, by the design's name (lower case): its tick and side. */
export type FirstBuilt = Map<string, { tick: number; faction: number }>;

/** When each bot design's first bot came on the map (by its parts' design), for `ahead`. */
export function firstBuilt(replay: Replay): FirstBuilt {
  // A design named for a role ("fighter", "miner") shares its word with every bot's spectator name ("Fighter Charlie"): left out.
  const names = new Map(replay.designs.filter((d) => d.kind === 'bot' && !ROLES.has(d.name.trim().toLowerCase())).map((d) => [d.id, d.name.trim().toLowerCase()]));
  const out: FirstBuilt = new Map();
  for (const t of replay.ticks) for (const u of t.units) {
    const name = u[1] === 0 ? names.get(u[13]) : undefined;
    if (name && !out.has(name)) out.set(name, { tick: t.t, faction: u[2] });
  }
  // A design that never had a bot built is named too: none of it is ever on screen.
  for (const name of names.values()) if (!out.has(name)) out.set(name, { tick: Infinity, faction: -1 });
  return out;
}

/** The words that name a design's bots in prose: "jam" is said "jammers", "jam bots"; "heavy" is "heavies". A bare
 *  name in the singular is too often a plain word ("heavy fire", "a scout's eye") to count unless "bot" follows. */
function designWords(name: string): RegExp | null {
  if (name.length < 3 || !/^[a-z][a-z-]*$/.test(name)) return null;
  const forms = [`${name}s`, `${name}es`, `${name}ers?`, `${name}${name.at(-1)}ers?`, `${name} bots?`, `${name}-bots?`];
  if (name.endsWith('y')) forms.push(`${name.slice(0, -1)}ies`);
  if (name.endsWith('er')) forms.push(name);
  return new RegExp(String.raw`\b(?:${forms.join('|')})\b`, 'i');
}
/** A sentence about a side's designs, code or plans, not about bots on the map: it may name a design not built yet. */
const ABOUT_CODE = /\b(?:designs?|code|program(?:me)?s?|blueprints?|lines?|repo(?:sitory)?|plans?|planned|prepared|will|going to|queued?|builds?|building|built|to come|soon|later|yet|pays? for|buys?|afford|rewr\w+|changed|dropped|added)\b/i;

/**
 * Bots named in `text` that are not on the map yet by tick `reach` (the last tick of the shot the text goes with):
 * "watch those jammers by GLM's base" over a shot from before the first jammer was built points at bots nobody can
 * see. A sentence about a side's designs, code or plans may name them ("two lines changed in its jammers").
 */
export function notBuiltYet(text: string, built: FirstBuilt, reach: number, names: readonly string[] = []): string[] {
  const out = new Set<string>();
  for (const sentence of text.split(/(?<=[.!?;])\s+|\n+/)) {
    if (ABOUT_CODE.test(sentence)) continue;
    for (const [name, first] of built) {
      if (first.tick <= reach + BUILT_SLACK) continue;
      const m = designWords(name)?.exec(sentence);
      if (!m) continue;
      out.add(`"${m[0]}": ${Number.isFinite(first.tick) ? `${names[first.faction] ?? 'a side'}'s first ${name} bot comes on the map at ${matchClock(first.tick)}, after this shot (which ends at ${matchClock(reach)})` : `no ${name} bot is ever built`}, so there are none on screen. Talk about what is on screen, or say it is a design or a plan`);
    }
  }
  return [...out];
}
