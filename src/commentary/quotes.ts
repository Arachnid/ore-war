// Quotes: a faction's own words, as a cut's quote card shows them, found in the record.
//
// A quote must be what the faction wrote, word for word: its agent's reasoning and replies at a wake-up, its notes,
// its direct messages, or the source of one of its programs. Spacing and the kind of quote marks may differ; nothing
// else may. `findQuote` says where it is, or that it is not there; `searchQuotes` finds passages with given words in
// them, for the commentator to pick from.
import type { Replay } from '../replay/format';

/** A stretch of a faction's own text, and where it is from. */
export interface Passage { faction: number; tick: number; source: string; text: string }

/** Spacing and quote marks made plain, so that a quote is matched on its words. */
export const plain = (text: string): string => text.replace(/[‘’‛]/g, "'").replace(/[“”‟]/g, '"').replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim();

/** Everything a faction wrote that the record keeps, oldest first. */
export function passages(replay: Replay, faction: number): Passage[] {
  const out: Passage[] = [], names = replay.header.factions.map((f) => f.name);
  let lastNotes = '';
  for (const w of replay.wakes) {
    if (w.faction !== faction) continue;
    const at = `wake-up at tick ${w.tick}`;
    for (const m of w.transcript as { role?: string; content?: unknown }[]) {
      if (m?.role !== 'assistant' || !Array.isArray(m.content)) continue;
      for (const b of m.content as { type?: string; text?: unknown; thinking?: unknown }[]) {
        const t = b?.type === 'text' ? b.text : b?.type === 'thinking' || b?.type === 'reasoning' ? b.thinking ?? b.text : undefined;
        // Errors the harness wrote into the transcript ("[error: ...]") are not the agent's words.
        if (typeof t === 'string' && t.trim() && !/^\[error: /.test(t.trim())) out.push({ faction, tick: w.tick, source: at, text: t });
      }
    }
    // Notes are carried from one wake-up to the next: each version once, where it was written.
    if (w.notes?.trim() && w.notes !== lastNotes) out.push({ faction, tick: w.tick, source: `notes at tick ${w.tick}`, text: w.notes });
    lastNotes = w.notes ?? '';
    for (const d of w.dms ?? []) if (d.text?.trim()) out.push({ faction, tick: w.tick, source: `message to ${names[d.to] ?? `faction ${d.to}`} at tick ${w.tick}`, text: d.text });
  }
  for (const d of replay.designs) if (d.faction === faction && d.source.trim()) out.push({ faction, tick: 0, source: `program ${d.name}`, text: d.source });
  return out;
}

/** Where a quote is in the faction's record (the first place), or null if it is not there word for word. */
export function findQuote(replay: Replay, faction: number, quote: string): Passage | null {
  const want = plain(quote).replace(/^["']|["']$/g, '');
  if (!want) return null;
  return passages(replay, faction).find((p) => plain(p.text).includes(want)) ?? null;
}

/**
 * Passages of a faction's text with all of `words` in them (any case), each cut to the sentence or line around
 * the first word. For a commentator choosing a quote.
 */
export function searchQuotes(replay: Replay, faction: number, words: string[], limit = 12): { source: string; tick: number; excerpt: string }[] {
  const ws = words.map((w) => w.toLowerCase()).filter(Boolean), out: { source: string; tick: number; excerpt: string }[] = [];
  for (const p of passages(replay, faction)) {
    const lower = p.text.toLowerCase();
    if (!ws.every((w) => lower.includes(w))) continue;
    // The pieces that hold the first word: sentences of prose, lines of a program.
    const pieces = p.source.startsWith('program ') ? p.text.split('\n') : p.text.split(/(?<=[.!?])\s+|\n+/);
    const hit = pieces.find((s) => s.toLowerCase().includes(ws[0] ?? '')) ?? pieces[0];
    out.push({ source: p.source, tick: p.tick, excerpt: plain(hit).slice(0, 280) });
    if (out.length >= limit) break;
  }
  return out;
}

/** What a faction's agent said in its debrief after the match: the text of each of its replies there, last first
 *  (the last is usually its summary of what went wrong and what it changed). Empty when it had no debrief. */
export function debriefWords(replay: Replay, faction: number): string[] {
  const out: string[] = [];
  for (const d of replay.debriefs ?? []) {
    if (d.faction !== faction) continue;
    for (const m of d.transcript as { role?: string; content?: unknown }[]) {
      if (m?.role !== 'assistant' || !Array.isArray(m.content)) continue;
      const text = (m.content as { type?: string; text?: unknown }[]).flatMap((b) => (b?.type === 'text' && typeof b.text === 'string' ? [b.text] : [])).join('\n').trim();
      if (text && !/^\[error: /.test(text)) out.push(text);
    }
  }
  return out.reverse();
}

/** Text with Markdown's marks taken out (emphasis, code, headings, list bullets), for matching words. */
const unmarked = (text: string): string => text.replace(/[*_`]+/g, '').replace(/^\s*(?:#+|[-*+]|\d+\.)\s+/gm, '');

/** Whether `text` is in the faction's debrief word for word (spacing, quote marks and Markdown aside). */
export function inDebrief(replay: Replay, faction: number, text: string): boolean {
  const want = plain(unmarked(text)).replace(/^["']|["']$/g, '');
  return !!want && debriefWords(replay, faction).some((t) => plain(unmarked(t)).includes(want));
}

