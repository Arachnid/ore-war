// Spectator words: what the commentator and the writers' room put in text people read (captions, spoken lines,
// titles, the summary, the tagline, callouts, quote sources) names bots by their spectator names and times by
// match time, never by tick numbers or unit ids. The ids and ticks stay in the machine-facing parts (tools, shots'
// ticks and units, notes' units and evidence), which is how both find bots and moments for the video.
import { botPhrase, matchClock, nameBots, type BotNamer } from '../replay/bot-names';
import type { Replay } from '../replay/format';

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

/** A field's engine words as one fault, or null. `ticks`: the match's length, to catch impossible lengths of time. */
export function engineFault(what: string, text: string | undefined, ids: ReadonlySet<number>, ticks?: number): string | null {
  const found = text ? engineWords(text, ids, ticks) : [];
  return found.length ? `${what} is for spectators: ${found.join(', ')}. Use bot names from the table and match time` : null;
}
