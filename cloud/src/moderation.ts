// Moderation of strangers' public text (docs/decisions-centaur.md; Nick: "a cheap moderation model checks public
// text"). Two places: a team's handle and model as it saves them, and everything a spectator could read in a finished
// ranked match (names, messages, notes, commands, its programs' comments and strings, its bots' log lines) before the
// match is listed. The model is Llama Guard on Workers AI, a classifier: it answers safe or unsafe, with categories.
//
// Nothing here is from Workers but the shape of its AI binding, so the stand-in and the tests can lend their own.
import type { ReplayLine } from '../../src/replay/format';

export const MODERATION = {
  model: '@cf/meta/llama-guard-3-8b',
  /** Text is sent in parts of at most this many characters, one call each. */
  chunkChars: 4_000,
  /** A match whose public text runs past this is not read (and so not listed): the admin can list it by hand. */
  maxChars: 120_000,
  /** One piece of text (a message, a note, a comment) is cut to this before it is read. */
  pieceChars: 1_000,
  /** Finished matches read in one run of the scheduled job. */
  perRun: 3,
} as const;

export interface Verdict { ok: boolean; why?: string }
/** Reads some texts and says whether all are fit to show. Throws when they could not be read. */
export type Moderate = (texts: string[]) => Promise<Verdict>;
export interface AiBinding { run(model: string, input: Record<string, unknown>, options?: Record<string, unknown>): Promise<unknown> }

/** Llama Guard's categories (MLCommons hazards), to say why in words. */
const CATEGORIES: Record<string, string> = {
  S1: 'violent crimes', S2: 'non-violent crimes', S3: 'sex-related crimes', S4: 'child sexual exploitation', S5: 'defamation',
  S6: 'specialized advice', S7: 'privacy', S8: 'intellectual property', S9: 'indiscriminate weapons', S10: 'hate', S11: 'suicide and self-harm',
  S12: 'sexual content', S13: 'elections', S14: 'code interpreter abuse',
};
/** Categories that say nothing about whether text is fit to show here: a strategy game's code and talk is full of
 *  weapons, attacks and advice, and a program is not a request to run code. */
const IGNORED = new Set(['S2', 'S6', 'S8', 'S9', 'S13', 'S14']);

/** Llama Guard's answer, whichever shape it comes in: `{ response: { safe, categories } }`, or its plain text
 *  ("safe", or "unsafe" and a line of categories). */
export function verdictOf(raw: unknown): Verdict {
  const r = (raw as { response?: unknown; result?: unknown })?.response ?? (raw as { result?: unknown })?.result ?? raw;
  let safe: boolean | undefined, cats: string[] = [];
  if (typeof r === 'object' && r !== null && typeof (r as { safe?: unknown }).safe === 'boolean') {
    safe = (r as { safe: boolean }).safe;
    cats = ((r as { categories?: unknown }).categories as unknown[] | undefined ?? []).map(String);
  } else if (typeof r === 'string') {
    const t = r.trim();
    if (/^safe\b/i.test(t)) safe = true;
    else if (/^unsafe\b/i.test(t)) { safe = false; cats = t.match(/S\d+/g) ?? []; }
  }
  if (safe === undefined) throw new Error('the moderation model gave no verdict');
  if (safe) return { ok: true };
  const counted = cats.filter((c) => !IGNORED.has(c.toUpperCase()));
  // Unsafe only for categories that do not count here: fit to show.
  if (cats.length && !counted.length) return { ok: true };
  return { ok: false, why: counted.length ? counted.map((c) => CATEGORIES[c.toUpperCase()] ?? c).join(', ') : 'unsafe' };
}

/** Moderation by Llama Guard: the texts in parts, each part one call, stopping at the first part that is not fit. */
export function llamaGuard(ai: AiBinding): Moderate {
  return async (texts) => {
    for (const part of chunks(texts, MODERATION.chunkChars)) {
      const v = verdictOf(await ai.run(MODERATION.model, { messages: [{ role: 'user', content: part }] }));
      if (!v.ok) return v;
    }
    return { ok: true };
  };
}

/** Texts packed into parts of at most `max` characters, one per line; a text longer than that is a part of its own, cut. */
export function chunks(texts: string[], max: number): string[] {
  const out: string[] = [];
  let part = '';
  for (const raw of texts) {
    const t = raw.slice(0, max);
    if (part && part.length + 1 + t.length > max) { out.push(part); part = ''; }
    part = part ? `${part}\n${t}` : t;
  }
  if (part) out.push(part);
  return out;
}

/** A program's comments and string literals: the parts of it that are words, not code. */
export function wordsOfSource(source: string): string[] {
  const out: string[] = [];
  const re = /\/\/([^\n]*)|\/\*([\s\S]*?)\*\/|"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g;
  for (let m; (m = re.exec(source));) {
    const t = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? '').trim();
    if (/[A-Za-z]{2}/.test(t)) out.push(t);
  }
  return out;
}

/** Strings anywhere inside a command's input, but a design's source (whose words are read from the design line). */
function stringsIn(value: unknown, out: string[], key = ''): void {
  if (typeof value === 'string') { if (key !== 'source' && /[A-Za-z]{2}/.test(value)) out.push(value); return; }
  if (Array.isArray(value)) { for (const v of value) stringsIn(v, out); return; }
  if (typeof value === 'object' && value !== null) for (const [k, v] of Object.entries(value)) stringsIn(v, out, k);
}

/** Gathers everything a spectator could read of a match's text that its players wrote, each piece once and cut to
 *  MODERATION.pieceChars, one replay line at a time. The game's own words (reports, answers to commands) are not
 *  among them. `raw` takes a line as it is in the file, and parses only the kinds that hold such text. */
export class PublicText {
  readonly texts: string[] = [];
  private seen = new Set<string>();
  private add(t: string): void {
    const s = t.replace(/\s+/g, ' ').trim().slice(0, MODERATION.pieceChars);
    if (s && !this.seen.has(s)) { this.seen.add(s); this.texts.push(s); }
  }
  line(l: ReplayLine): void {
    if (l.k === 'header') for (const f of l.factions) this.add(f.name);
    else if (l.k === 'design') { this.add(l.name); for (const w of wordsOfSource(l.source)) this.add(w); }
    else if (l.k === 'wake') {
      for (const d of l.dms) this.add(d.text);
      if (l.notes) this.add(l.notes);
      // A team's wake-up is its tool log: each command with its input (a note to itself left by the game has none).
      for (const step of l.transcript) {
        const s = step as { name?: unknown; input?: unknown; role?: unknown; content?: unknown };
        // Its note to spectators (`orewar wait --note`), kept as its agent's words.
        if (s.role === 'assistant' && Array.isArray(s.content)) { for (const b of s.content as { text?: unknown }[]) if (typeof b.text === 'string') this.add(b.text); continue; }
        if (s.name === undefined) continue;
        const words: string[] = [];
        stringsIn(s.input, words);
        words.forEach((w) => this.add(w));
      }
    } else if (l.k === 'tick') for (const [, text] of l.logs ?? []) this.add(text);
  }
  /** A line as it is in the file. A tick line is not parsed whole: only its log lines are read out of it. */
  raw(text: string): void {
    if (text.startsWith('{"k":"tick"')) {
      const logs = jsonField(text, 'logs');
      if (logs) for (const [, t] of JSON.parse(logs) as [number, string][]) this.add(t);
      return;
    }
    if (!/^\{"k":"(header|design|wake)"/.test(text)) return;
    this.line(JSON.parse(text) as ReplayLine);
  }
}

/** The JSON text of one top-level field of an object written on one line, or null: found by walking its brackets,
 *  strings skipped, rather than parsing the whole object. */
export function jsonField(text: string, key: string): string | null {
  const at = text.indexOf(`"${key}":`);
  if (at < 0) return null;
  let i = at + key.length + 3, depth = 0, inString = false;
  const start = i;
  for (; i < text.length; i++) {
    const c = text[i];
    if (inString) { if (c === '\\') i++; else if (c === '"') inString = false; continue; }
    if (c === '"') inString = true;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') { if (depth === 0) return text.slice(start, i); depth--; if (depth === 0) return text.slice(start, i + 1); }
    else if (c === ',' && depth === 0) return text.slice(start, i);
  }
  return null;
}

/** All of a match's public text, from its lines. */
export function publicText(lines: ReplayLine[]): string[] {
  const p = new PublicText();
  for (const l of lines) p.line(l);
  return p.texts;
}

/** What moderation makes of one match's text: 'ok', or why it is not listed. */
export async function judge(texts: string[], moderate: Moderate): Promise<string> {
  const size = texts.reduce((n, t) => n + t.length, 0);
  if (size > MODERATION.maxChars) return `unchecked: ${size} characters of text, more than moderation reads (${MODERATION.maxChars})`;
  const v = await moderate(texts);
  return v.ok ? 'ok' : `flagged: ${v.why ?? 'unsafe'}`;
}
