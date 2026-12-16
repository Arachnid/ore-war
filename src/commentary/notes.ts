// Commentary notes: findings about a match, each tied to ticks, units and places, kept in a file of their own
// beside the replay (`<match>.notes.json`) and shown over it in the viewer. The file names its replay by the
// SHA-256 of the replay's uncompressed bytes, so notes are never shown over a match they were not written for.
// A notes file is untrusted (a model wrote it): `validateNotes` checks every field against the bounds here and
// gives back a fresh copy with nothing in it but the known fields. Works in Node and in a browser.
// Format: docs/superpowers/specs/2026-12-13-m4-commentary.md, section 3.1.
import { TAGLINE_LIMITS } from './tagline';

export const NOTE_KINDS = ['tactic', 'protocol', 'deception', 'diplomacy', 'economy', 'combat', 'bug', 'turning-point', 'other'] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];
/** seen: read straight from the record. inferred: follows from it. guess: the author's reading. */
export const CONFIDENCES = ['seen', 'inferred', 'guess'] as const;
export type Confidence = (typeof CONFIDENCES)[number];
/** Whether a finding is news, set against what the arena's earlier films showed (scouting.ts): new to the arena, new
 *  for this side though seen elsewhere, or familiar. Only a commentator that was told of earlier matches sets it. */
export const NOVELTIES = ['new', 'new-for-side', 'familiar'] as const;
export type Novelty = (typeof NOVELTIES)[number];

export interface NotesFile {
  version: 1;
  /** SHA-256 (hex) of the uncompressed replay: see `replayDigest`. */
  replay: string;
  /** A model's name, or "hand". */
  author: string;
  /** The match in a paragraph. */
  summary: string;
  /** The match in a few words, for lists (e.g. "Lone raider topples idle base"). Older files have none. */
  tagline?: string;
  /** Sorted by tick, then id. */
  notes: Note[];
}
export interface Note {
  /** Unique in the file, from 1. */
  id: number;
  /** The tick it starts at (the simulator's tick number, as the replay's tick lines have it). */
  tick: number;
  /** The last tick it covers, inclusive. Left out, the note is about one tick. */
  endTick?: number;
  kind: NoteKind;
  title: string;
  text: string;
  factions?: number[];
  /** Unit ids. */
  units?: number[];
  cells?: { x: number; y: number }[];
  /** What the note rests on. */
  evidence?: string[];
  confidence?: Confidence;
  novelty?: Novelty;
}

/** The bounds a notes file is held to. Lengths are in characters (code points); the rest are counts.
 *  The first five are the spec's; the others keep a hostile or broken file small. */
export const NOTES_LIMITS = {
  summary: 2000, tagline: TAGLINE_LIMITS.chars, taglineWords: TAGLINE_LIMITS.words, title: 80, text: 1200, cells: 16, evidence: 300,
  author: 100, notes: 1000, factions: 16, units: 64, evidenceItems: 16,
} as const;

export type NotesResult = { ok: true; file: NotesFile; warnings: string[] } | { ok: false; errors: string[] };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const chars = (s: string) => [...s].length;
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const show = (v: unknown) => { const s = JSON.stringify(v) ?? String(v); return s.length > 40 ? s.slice(0, 40) + '…' : s; };

const FILE_FIELDS = ['version', 'replay', 'author', 'summary', 'tagline', 'notes'];
const NOTE_FIELDS = ['id', 'tick', 'endTick', 'kind', 'title', 'text', 'factions', 'units', 'cells', 'evidence', 'confidence', 'novelty'];

/**
 * Check something read from a notes file. Every fault gets a message of its own in `errors`, and one fault is
 * enough to refuse the file. A file that passes comes back as a fresh copy: unknown fields dropped, repeated
 * factions, units and cells dropped, empty lists left out, the digest in lower case, and the notes sorted by
 * tick then id. `warnings` says what was changed.
 */
export function validateNotes(input: unknown): NotesResult {
  if (!isObject(input)) return { ok: false, errors: ['a notes file must be a JSON object'] };
  const errors: string[] = [], warnings: string[] = [];
  const L = NOTES_LIMITS;
  const unknown = (o: Record<string, unknown>, known: string[], where: string) => {
    for (const k of Object.keys(o)) if (!known.includes(k)) warnings.push(`${where}unknown field ${show(k)} was dropped`);
  };
  /** A string of at most `max` characters; `needed` refuses an empty or blank one. */
  const text = (v: unknown, name: string, max: number, needed: boolean): string => {
    if (typeof v !== 'string') { errors.push(`${name} must be a string`); return ''; }
    if (chars(v) > max) errors.push(`${name} is ${chars(v)} characters; at most ${max} are allowed`);
    else if (needed && !v.trim()) errors.push(`${name} must not be empty`);
    return v;
  };
  /** A list of whole numbers, none negative, repeats dropped. */
  const numbers = (v: unknown, name: string, max: number): number[] | undefined => {
    if (!Array.isArray(v)) { errors.push(`${name} must be a list of whole numbers`); return undefined; }
    if (v.length > max) errors.push(`${name} has ${v.length} entries; at most ${max} are allowed`);
    else if (!v.every(isCount)) errors.push(`${name} must be whole numbers, none negative`);
    const out = [...new Set(v as number[])];
    if (out.length < v.length) warnings.push(`${name}: repeated entries were dropped`);
    return out.length ? out : undefined;
  };

  unknown(input, FILE_FIELDS, '');
  if (input.version !== 1) errors.push(`version must be 1 (it is ${show(input.version)})`);
  const replay = typeof input.replay === 'string' ? input.replay.toLowerCase() : '';
  if (!/^[0-9a-f]{64}$/.test(replay)) errors.push('replay must be the SHA-256 of the uncompressed replay: 64 hex digits');
  const author = text(input.author, 'author', L.author, true);
  const summary = text(input.summary, 'summary', L.summary, false);
  let tagline: string | undefined;
  if (input.tagline !== undefined) {
    tagline = text(input.tagline, 'tagline', L.tagline, false).trim().replace(/\s+/g, ' ');
    if (tagline.split(' ').length > L.taglineWords) errors.push(`tagline has ${tagline.split(' ').length} words; at most ${L.taglineWords} are allowed`);
    if (!tagline) tagline = undefined;
  }

  const notes: Note[] = [];
  if (!Array.isArray(input.notes)) errors.push('notes must be a list');
  else if (input.notes.length > L.notes) errors.push(`notes has ${input.notes.length} entries; at most ${L.notes} are allowed`);
  else {
    const ids = new Set<number>();
    input.notes.forEach((n: unknown, i: number) => {
      if (!isObject(n)) { errors.push(`notes[${i}] must be an object`); return; }
      // Faults name the note by where it is in the list and, when it has one, by its id.
      const at = `notes[${i}]${isCount(n.id) ? ` (id ${n.id})` : ''}: `;
      unknown(n, NOTE_FIELDS, at);
      if (!isCount(n.id) || n.id < 1) errors.push(`${at}id must be a whole number, 1 or more`);
      else if (ids.has(n.id)) errors.push(`${at}id ${n.id} is used by an earlier note`);
      else ids.add(n.id);
      if (!isCount(n.tick)) errors.push(`${at}tick must be a whole number, 0 or more`);
      if (n.endTick !== undefined && (!isCount(n.endTick) || (isCount(n.tick) && n.endTick < n.tick))) errors.push(`${at}endTick must be a whole number, not before tick`);
      if (!NOTE_KINDS.includes(n.kind as NoteKind)) errors.push(`${at}kind must be one of ${NOTE_KINDS.join(', ')} (it is ${show(n.kind)})`);
      const note: Note = {
        id: n.id as number, tick: n.tick as number, ...(n.endTick === undefined ? {} : { endTick: n.endTick as number }), kind: n.kind as NoteKind,
        title: text(n.title, `${at}title`, L.title, true), text: text(n.text, `${at}text`, L.text, true),
      };
      if (n.factions !== undefined) { const f = numbers(n.factions, `${at}factions`, L.factions); if (f) note.factions = f; }
      if (n.units !== undefined) { const u = numbers(n.units, `${at}units`, L.units); if (u) note.units = u; }
      if (n.cells !== undefined) {
        if (!Array.isArray(n.cells)) errors.push(`${at}cells must be a list of { x, y }`);
        else if (n.cells.length > L.cells) errors.push(`${at}cells has ${n.cells.length} entries; at most ${L.cells} are allowed`);
        else if (!n.cells.every((c) => isObject(c) && isCount(c.x) && isCount(c.y))) errors.push(`${at}cells must each be { x, y }, whole numbers, none negative`);
        else {
          const seen = new Set<string>(), cells: { x: number; y: number }[] = [];
          for (const c of n.cells as { x: number; y: number }[]) {
            unknown(c, ['x', 'y'], `${at}cells: `);
            if (seen.has(`${c.x},${c.y}`)) { warnings.push(`${at}cells: repeated entries were dropped`); continue; }
            seen.add(`${c.x},${c.y}`);
            cells.push({ x: c.x, y: c.y });
          }
          if (cells.length) note.cells = cells;
        }
      }
      if (n.evidence !== undefined) {
        if (!Array.isArray(n.evidence)) errors.push(`${at}evidence must be a list of strings`);
        else if (n.evidence.length > L.evidenceItems) errors.push(`${at}evidence has ${n.evidence.length} entries; at most ${L.evidenceItems} are allowed`);
        else {
          const ev = n.evidence.map((e, k) => text(e, `${at}evidence[${k}]`, L.evidence, true));
          if (ev.length) note.evidence = ev;
        }
      }
      if (n.confidence !== undefined) {
        if (!CONFIDENCES.includes(n.confidence as Confidence)) errors.push(`${at}confidence must be one of ${CONFIDENCES.join(', ')} (it is ${show(n.confidence)})`);
        else note.confidence = n.confidence as Confidence;
      }
      if (n.novelty !== undefined) {
        if (!NOVELTIES.includes(n.novelty as Novelty)) errors.push(`${at}novelty must be one of ${NOVELTIES.join(', ')} (it is ${show(n.novelty)})`);
        else note.novelty = n.novelty as Novelty;
      }
      notes.push(note);
    });
  }
  if (errors.length) return { ok: false, errors };
  const sorted = [...notes].sort((a, b) => a.tick - b.tick || a.id - b.id);
  if (sorted.some((n, i) => n !== notes[i])) warnings.push('notes were not in order of tick, then id; they were sorted');
  return { ok: true, file: { version: 1, replay, author, summary, ...(tagline ? { tagline } : {}), notes: sorted }, warnings };
}

/** A notes file from its text: JSON, then `validateNotes`. */
export function parseNotes(text: string): NotesResult {
  let json: unknown;
  try { json = JSON.parse(text); } catch { return { ok: false, errors: ['a notes file must be JSON (this is not)'] }; }
  return validateNotes(json);
}

// The digest lives in digest.ts (shots use it too); it is offered here as well, as notes were the first to need it.
export { replayDigest } from './digest';
