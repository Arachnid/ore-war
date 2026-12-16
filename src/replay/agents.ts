// What each side's agent made in a match, for the match page's "Inside the agents": its bot designs (with how many
// of each it built), its wake-ups and model calls, one line in its own words, and the commits it pushed to its
// match branch, each placed at the wake-up it was made by. Reads the replay, and the commits the site's API lists.
// Pure: the page and its tests use it alike.
import { PARTS, type Parts } from '../config';
import type { Look } from '../look/types';
import { plain } from '../commentary/quotes';
import type { DesignLine, Replay, WakeLine } from './format';
import type { RepoCommit } from '../server/api';

/** A commit placed in the match. `tick`: the wake-up it was made by (or, between wake-ups, the next one); null when
 *  the replay has no times, or after the match (`after`: in the debrief). `flashed`: designs saved from it. */
export interface PlacedCommit extends RepoCommit { tick: number | null; after: boolean; flashed: string[] }

/** One design as it last stood in the match, and how many bots were built from any version of it. */
export interface AgentDesign { name: string; kind: 'bot' | 'base'; parts: Parts | null; look?: Look; built: number; commit?: string }

export interface AgentWork {
  faction: number;
  designs: AgentDesign[];
  /** Its base as it stood at the end: the base program it last saved (named "base" when none) in the base look it
   *  last set (left out: the default look). */
  base: AgentDesign;
  /** Wake-ups it had, how many it asked for early (a trigger fired), and how many failed. */
  wakes: number; early: number; failed: number;
  /** Model calls in the match: setup turn, wake-ups and debrief. */
  calls: number;
  quote: { text: string; tick: number; source: string } | null;
}

/** The first line of a commit message, cut to `n` characters. */
export const subject = (message: string, n = 120): string => {
  const line = message.split('\n').find((l) => l.trim())?.trim() ?? '';
  return line.length > n ? `${line.slice(0, n - 1)}…` : line;
};

/** Places a faction's commits in its match: each at the first of its wake-ups that ended at or after it was made. */
export function placeCommits(replay: Replay, faction: number, commits: readonly RepoCommit[]): PlacedCommit[] {
  const wakes = replay.wakes.filter((w) => w.faction === faction && typeof w.at === 'number');
  const end = replay.end?.at, last = wakes[wakes.length - 1];
  return commits.map((c) => {
    const flashed = [...new Set(replay.designs.filter((d) => d.faction === faction && d.origin?.commit === c.hash).map((d) => d.name))];
    const after = typeof end === 'number' && c.at > end;
    const by = after ? undefined : wakes.find((w) => w.at! >= c.at);
    // Made after its last wake-up but before the end: still in the match, after that wake-up.
    const tick = by ? by.tick : !after && last ? last.tick : null;
    return { ...c, tick, after, flashed };
  });
}

/** The designs a faction played with, the latest version of each, most built first. */
export function designsOf(replay: Replay, faction: number): AgentDesign[] {
  const byName = new Map<string, DesignLine>(), ids = new Map<number, string>();
  for (const d of replay.designs) if (d.faction === faction) { byName.set(d.name, d); ids.set(d.id, d.name); }
  const built = new Map<string, number>();
  for (const t of replay.ticks) for (const e of t.ev) {
    if (e.type !== 'built') continue;
    const name = ids.get((e as { designId?: number }).designId ?? -1);
    if (name !== undefined) built.set(name, (built.get(name) ?? 0) + 1);
  }
  return [...byName.values()].map((d) => ({ name: d.name, kind: d.kind, parts: d.parts, ...(d.look ? { look: d.look } : {}), built: built.get(d.name) ?? 0, ...(d.origin ? { commit: d.origin.commit } : {}) }))
    .sort((a, b) => b.built - a.built || (a.kind === b.kind ? 0 : a.kind === 'bot' ? -1 : 1) || a.name.localeCompare(b.name));
}

const PART_WORDS: [keyof Parts, string][] = [['weapon', 'gun'], ['armour', 'armour'], ['drive', 'drive'], ['cargo', 'cargo'], ['hitch', 'hitch'], ['antenna', 'antenna'], ['sensor', 'sensor'], ['cpu', 'cpu'], ['plant', 'plant'], ['battery', 'battery']];
/** A design's parts in a few words: those above the least every bot has, with their levels ("gun 2 · armour 1 · drive 3"). */
export function partsLine(parts: Parts | null): string {
  if (!parts) return '';
  // drive 1 is the ordinary drive (it costs nothing); drive 0, a bot that cannot move, is worth saying
  return PART_WORDS.filter(([k]) => (k === 'drive' ? parts[k] !== 1 : parts[k] > PARTS[k].min)).map(([k, word]) => `${word} ${parts[k]}`).join(' · ');
}

/**
 * Whether a sentence reads as prose worth quoting: words, not data. Notes are often lists of coordinates, amounts,
 * build formulas and radio codes ("Crystal at (34,24) [2400]."), and a line cut at the wrap ends on a comma.
 */
export function prose(s: string, minChars = 40, minWords = 6): boolean {
  if (s.length < minChars || s.length > 180 || !/^["'A-Z]/.test(s)) return false;
  // Code, brackets, formulas, coordinates, hex codes; a sentence left unfinished.
  if (/[{}[\]=<>|`\\+*/^%#@~_]|\(\s*-?\d+\s*,\s*-?\d+\s*\)|\b0x[0-9a-f]|\bticks? \d|^\w+\(|[,;:(-]$/i.test(s)) return false;
  if ((s.match(/[A-Za-z][A-Za-z'-]*/g) ?? []).length < minWords) return false;
  return (s.match(/\d/g) ?? []).length <= s.length / 12;
}

/** Sentences of a faction's own words worth quoting. A line that wraps on to the next is joined to it first, so that
 *  a sentence is read whole; a new item (a blank line, a bullet, a heading) starts afresh. */
function sentences(text: string): string[] {
  return text.split(/\n\s*\n|\n(?=\s*(?:[-*#>]|\d+[.)])\s)/).map((b) => b.replace(/\s*\n\s*/g, ' '))
    .flatMap((b) => b.split(/(?<=[.!?])\s+/)).map((s) => plain(s).replace(/^[-*#>\s]+/, '')).filter((s) => prose(s));
}

/** One line in the agent's own words: a message it sent, else a line of its notes, else something it said. */
export function quoteOf(replay: Replay, faction: number): AgentWork['quote'] {
  const wakes = replay.wakes.filter((w) => w.faction === faction);
  const names = replay.header.factions.map((f) => f.name);
  for (const w of wakes) for (const d of w.dms ?? []) {
    const s = plain(d.text ?? '');
    if (prose(s, 20, 4)) return { text: s, tick: w.tick, source: `to ${names[d.to] ?? 'another side'}` };
  }
  let notes: { text: string; tick: number } | null = null;
  for (const w of wakes) { const s = sentences(w.notes ?? '')[0]; if (s) notes = { text: s, tick: w.tick }; }
  if (notes) return { ...notes, source: 'its notes' };
  for (const w of wakes) for (const s of saidAt(w)) return { text: s, tick: w.tick, source: 'at a wake-up' };
  return null;
}

/** For a side whose own words hold no prose: the first message of a commit it made in the match that reads as a
 *  sentence. */
export function commitQuote(commits: readonly PlacedCommit[]): AgentWork['quote'] {
  for (const c of commits) {
    const s = plain(subject(c.message, 200));
    if (c.tick !== null && !c.after && prose(s, 20, 4)) return { text: s, tick: c.tick, source: 'a commit' };
  }
  return null;
}
function saidAt(w: WakeLine): string[] {
  const out: string[] = [];
  for (const m of w.transcript as { role?: string; content?: unknown }[]) {
    if (m?.role !== 'assistant' || !Array.isArray(m.content)) continue;
    for (const b of m.content as { type?: string; text?: unknown }[]) if (b?.type === 'text' && typeof b.text === 'string' && !/^\[error: /.test(b.text.trim())) out.push(...sentences(b.text));
  }
  return out;
}

/** A faction's base at the end of the match: its last base program's name, and its last base look. */
export function baseOf(replay: Replay, faction: number): AgentDesign {
  const line = replay.designs.filter((d) => d.faction === faction && d.kind === 'base').at(-1);
  const look = replay.styles.filter((s) => s.faction === faction).at(-1)?.baseLook;
  return { name: line?.name ?? 'base', kind: 'base', parts: null, ...(look ? { look } : {}), built: 0, ...(line?.origin ? { commit: line.origin.commit } : {}) };
}

/** Everything the page shows about one side's agent that the replay holds. */
export function agentWork(replay: Replay, faction: number): AgentWork {
  const wakes = replay.wakes.filter((w) => w.faction === faction);
  const calls = [...wakes, ...(replay.setups ?? []).filter((s) => s.faction === faction), ...(replay.debriefs ?? []).filter((d) => d.faction === faction)]
    .reduce((n, l) => n + (l.usage?.calls ?? 0), 0);
  return {
    faction, designs: designsOf(replay, faction), base: baseOf(replay, faction),
    wakes: wakes.length, early: wakes.filter((w) => w.woken?.length).length, failed: wakes.filter((w) => w.skipped).length,
    calls, quote: quoteOf(replay, faction),
  };
}
