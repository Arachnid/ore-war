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
export const SPECTATOR_RULE = `Text that people read or hear (captions, spoken lines, titles, the summary, the tagline, callouts, the source of a quote) speaks spectator, not engine. Name a bot by its spectator name from the table ("Fighter Charlie", "Red's Miner Alpha") or in plain words ("Gemini's third miner", "red's last guard"), never by its id. Say when by match time ("1:05 in", "at the ten-minute mark") or in relative words ("moments later", "early on"), never by tick number: the match clock runs at 10 ticks a second, so tick 650 is 1:05. Tool answers, shots' ticks and units, and notes' units and evidence keep ids and ticks: that is how you find bots and moments.`;

/** What in `text` is engine talk: tick numbers, unit ids. One message each, empty when it reads as spectator words. */
export function engineWords(text: string, ids: ReadonlySet<number>): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/\b(?:ticks?|frames?)\s*#?\d+(?:,\d{3})*/gi)) out.add(`"${m[0]}" (say match time, as ${'"1:05 in"'}, or plain words, not ticks)`);
  for (const m of text.matchAll(/\b(?:units?|bots?|ids?)\s*#?\d+|#\d+/gi)) out.add(`"${m[0]}" (name the bot, not its id)`);
  for (const m of text.matchAll(/\b\d{3,}\b/g)) if (ids.has(Number(m[0])) && !/\b(?:units?|bots?|ids?)\s*#?$|#$/i.test(text.slice(0, m.index))) out.add(`"${m[0]}" (that is a unit id: name the bot instead)`);
  return [...out];
}

/** A field's engine words as one fault, or null. */
export function engineFault(what: string, text: string | undefined, ids: ReadonlySet<number>): string | null {
  const found = text ? engineWords(text, ids) : [];
  return found.length ? `${what} is for spectators: ${found.join(', ')}. Use bot names from the table and match time` : null;
}
