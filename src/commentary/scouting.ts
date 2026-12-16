// The arena coming into a match: what the commentator and the writers' room are told of the matches before it, so
// that a match is not studied in a vacuum. Three parts, all from the site's own records of matches that ended before
// this one began (cloud/src/scouting.ts builds it):
//
//   digest   the latest commented matches arena-wide: who played, who won, the film's tagline and the first
//            paragraph of its summary. What the arena has already seen.
//   scouts   per contestant: its latest commented matches (summary and the notes about its side), what its agent
//            said in its last debrief, and the designs it ended its last match with.
//   diff     computed here, against this replay: which designs a side brings that are new, changed (with the
//            lines), unchanged or dropped since its last match. Replays name the repository blob a design came from,
//            so "unchanged" is exact.
//
// None of it is the interest score, its tagline or its story (src/commentary/interest.ts): those are never read.
// Every string in it came from a model at some point, so it is checked and cut to size here, and it goes into a
// prompt as material, not instruction.
import type { DesignLine, Replay } from '../replay/format';
import type { PastMatch } from './form';

/** An earlier commented match, as the digest lists it. */
export interface DigestFilm {
  id: string;
  /** When it finished, ms since the epoch. */
  when: number;
  /** Each side's name. */
  sides: string[];
  /** The winner's name; null for a draw. */
  winner: string | null;
  tagline?: string;
  /** The first paragraph of the film's summary. */
  lede?: string;
}
/** An earlier commented match of one contestant, with what the commentary found about its side. */
export interface ScoutFilm extends PastMatch {
  tagline?: string;
  summary?: string;
  /** The notes that name this contestant's side (or no side), turning points first. */
  notes: { title: string; text: string }[];
}
/** A design as a side ended its last match with it. */
export interface PastDesign {
  name: string;
  kind: 'bot' | 'base';
  /** The repository blob it was read from, when it came from a repository. */
  blob?: string;
  source: string;
}
/** A contestant's last match: what it said after it and what it ended it with. */
export interface LastMatch {
  id: string;
  when: number;
  /** The last thing its agent said in its debrief: what it learned and changed, in its own words. */
  debrief?: string;
  designs: PastDesign[];
}
/** One contestant, coming in. */
export interface Scout {
  /** Its faction name in this match. */
  faction: string;
  model: string;
  films: ScoutFilm[];
  last?: LastMatch;
}
export interface ArenaContext {
  digest: DigestFilm[];
  scouts: Scout[];
}

export const SCOUTING_LIMITS = {
  digest: 15, tagline: 80, lede: 500, name: 80, sides: 8,
  scouts: 8, films: 3, summary: 1200, notes: 6, title: 120, text: 400,
  debrief: 2000, designs: 24, source: 40_000,
  /** In the text: how many changed lines of one design are shown, and of one side's designs in all. */
  diffLines: 40, diffLinesPerSide: 120,
} as const;

const RESULTS = new Set(['won', 'lost', 'drew', 'shared']);
const str = (v: unknown, n: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, n) : null);
/** Like str, but keeps line breaks (for a debrief, which is laid out in lines). */
const para = (v: unknown, n: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').slice(0, n) : null);
const time = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const optional = <K extends string>(k: K, v: string | null): { [P in K]?: string } => (v ? { [k]: v } as { [P in K]?: string } : {});

function filmOf(v: unknown): ScoutFilm | null {
  const p = v as Partial<ScoutFilm> | null;
  if (!p || typeof p !== 'object') return null;
  const id = str(p.id, 64), map = str(p.map, SCOUTING_LIMITS.name), when = time(p.when);
  if (!id || !map || when === null || !RESULTS.has(p.result as string)) return null;
  const opponents = (Array.isArray(p.opponents) ? p.opponents : []).slice(0, SCOUTING_LIMITS.sides).map((o) => str(o, SCOUTING_LIMITS.name)).filter((o): o is string => !!o);
  const notes = (Array.isArray(p.notes) ? p.notes : []).slice(0, SCOUTING_LIMITS.notes)
    .map((n) => ({ title: str(n?.title, SCOUTING_LIMITS.title), text: str(n?.text, SCOUTING_LIMITS.text) }))
    .filter((n): n is { title: string; text: string } => !!n.title && !!n.text);
  return { id, when, map, result: p.result as PastMatch['result'], opponents, ...optional('tagline', str(p.tagline, SCOUTING_LIMITS.tagline)), ...optional('summary', str(p.summary, SCOUTING_LIMITS.summary)), notes };
}

function lastOf(v: unknown): LastMatch | null {
  const l = v as Partial<LastMatch> | null;
  if (!l || typeof l !== 'object') return null;
  const id = str(l.id, 64), when = time(l.when);
  if (!id || when === null) return null;
  const designs: PastDesign[] = [];
  for (const d of (Array.isArray(l.designs) ? l.designs : []).slice(0, SCOUTING_LIMITS.designs)) {
    const name = str(d?.name, SCOUTING_LIMITS.name);
    if (!name || (d.kind !== 'bot' && d.kind !== 'base') || typeof d.source !== 'string') continue;
    const blob = typeof d.blob === 'string' && /^[0-9a-f]{4,64}$/i.test(d.blob) ? d.blob.toLowerCase() : null;
    designs.push({ name, kind: d.kind, ...optional('blob', blob), source: d.source.slice(0, SCOUTING_LIMITS.source) });
  }
  return { id, when, ...optional('debrief', para(l.debrief, SCOUTING_LIMITS.debrief)), designs };
}

/** An arena context from untrusted JSON: whatever does not fit is left out, never refused. */
export function readArenaContext(input: unknown): ArenaContext {
  const c = input as Partial<ArenaContext> | null;
  const digest: DigestFilm[] = [], scouts: Scout[] = [];
  if (!c || typeof c !== 'object') return { digest, scouts };
  for (const v of (Array.isArray(c.digest) ? c.digest : []).slice(0, SCOUTING_LIMITS.digest)) {
    const id = str(v?.id, 64), when = time(v?.when);
    const sides = (Array.isArray(v?.sides) ? v.sides : []).slice(0, SCOUTING_LIMITS.sides).map((s: unknown) => str(s, SCOUTING_LIMITS.name)).filter((s: string | null): s is string => !!s);
    if (!id || when === null || sides.length < 2) continue;
    const winner = str(v.winner, SCOUTING_LIMITS.name);
    digest.push({ id, when, sides, winner: winner && sides.includes(winner) ? winner : null, ...optional('tagline', str(v.tagline, SCOUTING_LIMITS.tagline)), ...optional('lede', str(v.lede, SCOUTING_LIMITS.lede)) });
  }
  for (const v of (Array.isArray(c.scouts) ? c.scouts : []).slice(0, SCOUTING_LIMITS.scouts)) {
    const faction = str(v?.faction, SCOUTING_LIMITS.name), model = str(v?.model, SCOUTING_LIMITS.name);
    if (!faction || !model) continue;
    const films = (Array.isArray(v.films) ? v.films : []).slice(0, SCOUTING_LIMITS.films).map(filmOf).filter((f): f is ScoutFilm => !!f);
    const last = v.last ? lastOf(v.last) : null;
    scouts.push({ faction, model, films, ...(last ? { last } : {}) });
  }
  return { digest, scouts };
}

export const isEmptyContext = (c: ArenaContext | undefined): boolean => !c || (!c.digest.length && !c.scouts.some((s) => s.films.length || s.last));

// ---- Design diff -------------------------------------------------------------------------------------------------

/** One design of a side, set against what it ended its last match with. */
export interface DesignChange {
  name: string;
  kind: 'bot' | 'base';
  status: 'new' | 'changed' | 'unchanged' | 'dropped';
  /** For `changed`: lines added and removed, and the changed lines themselves ("+ x", "- y"), up to the limit. */
  added?: number; removed?: number; lines?: string[];
}

/** The lines of `a` and `b` that differ, in order, by a longest-common-subsequence diff. */
export function diffLines(a: string[], b: string[]): { added: number; removed: number; lines: string[] } {
  // Common head and tail first: most edits are small, and this keeps the table small.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const A = a.slice(head, a.length - tail), B = b.slice(head, b.length - tail);
  const n = A.length, m = B.length;
  if (n * m > 4_000_000) return { added: m, removed: n, lines: [...A.map((l) => `- ${l}`), ...B.map((l) => `+ ${l}`)] };
  const w = m + 1, L = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i * w + j] = A[i] === B[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
  const lines: string[] = [];
  let i = 0, j = 0, added = 0, removed = 0;
  while (i < n || j < m) {
    if (i < n && j < m && A[i] === B[j]) { i++; j++; }
    else if (j < m && (i === n || L[i * w + j + 1] >= L[(i + 1) * w + j])) { lines.push(`+ ${B[j++]}`); added++; }
    else { lines.push(`- ${A[i++]}`); removed++; }
  }
  return { added, removed, lines };
}

const codeLines = (s: string): string[] => s.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());

/** What faction `f` of this replay brought, design by design, against what it ended its last match with. A design
 *  is set against its first version in this match: what the side came in with, before any edit during the match. */
export function designChanges(replay: Replay, f: number, last: LastMatch): DesignChange[] {
  const first = new Map<string, DesignLine>();
  for (const d of replay.designs) if (d.faction === f && !first.has(d.name)) first.set(d.name, d);
  const before = new Map(last.designs.map((d) => [d.name, d]));
  const out: DesignChange[] = [];
  for (const [name, d] of first) {
    const was = before.get(name);
    if (!was) { out.push({ name, kind: d.kind, status: 'new' }); continue; }
    const blob = d.origin?.blob?.toLowerCase();
    if ((blob && was.blob && blob === was.blob) || d.source === was.source) { out.push({ name, kind: d.kind, status: 'unchanged' }); continue; }
    const diff = diffLines(codeLines(was.source), codeLines(d.source));
    if (!diff.added && !diff.removed) { out.push({ name, kind: d.kind, status: 'unchanged' }); continue; }
    out.push({ name, kind: d.kind, status: 'changed', ...diff });
  }
  for (const [name, d] of before) if (!first.has(name)) out.push({ name, kind: d.kind, status: 'dropped' });
  return out;
}

// ---- As the prompts read it --------------------------------------------------------------------------------------

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const RESULT_WORDS: Record<PastMatch['result'], string> = { won: 'won', lost: 'lost', drew: 'drew', shared: 'shared first place' };
const indent = (text: string, by: string) => text.split('\n').map((l) => by + l).join('\n');

function digestText(digest: DigestFilm[], withLede: boolean): string {
  return digest.map((d) => {
    const result = d.winner ? `${d.winner} beat ${d.sides.filter((s) => s !== d.winner).join(', ')}` : `${d.sides.join(' and ')} drew`;
    return `- ${day(d.when)}, ${result}${d.tagline ? `: "${d.tagline}"` : ''}${withLede && d.lede ? `\n  ${d.lede}` : ''}`;
  }).join('\n');
}

function changesText(changes: DesignChange[], withLines: boolean): string {
  const s: string[] = [];
  let budget = SCOUTING_LIMITS.diffLinesPerSide;
  const order = { new: 0, changed: 1, dropped: 2, unchanged: 3 };
  for (const c of [...changes].sort((a, b) => order[a.status] - order[b.status] || a.name.localeCompare(b.name))) {
    const what = c.status === 'changed' ? `changed: ${c.added} line(s) added, ${c.removed} removed` : c.status === 'new' ? 'new: not among its designs last match' : c.status === 'dropped' ? 'dropped: not used in this match' : 'unchanged';
    s.push(`  - ${c.name} (${c.kind}): ${what}`);
    if (withLines && c.lines?.length && budget > 0) {
      const shown = c.lines.slice(0, Math.min(SCOUTING_LIMITS.diffLines, budget));
      budget -= shown.length;
      s.push(indent(shown.map((l) => l.slice(0, 160)).join('\n'), '      '));
      if (shown.length < c.lines.length) s.push(`      (${c.lines.length - shown.length} more changed line(s): read the source with design_source)`);
    }
  }
  return s.join('\n');
}

/** Which faction of the replay a scout is, by name, else by model; -1 when none. */
function factionOf(replay: Replay, s: Scout): number {
  const fs = replay.header.factions;
  const byName = fs.findIndex((f) => f.name === s.faction);
  return byName >= 0 ? byName : fs.findIndex((f) => f.model === s.model);
}

/**
 * The arena context as one of the two readers reads it. The commentator gets all of it, the changed lines of
 * designs included; the writers get the digest's taglines, each side's films in brief, the design changes by name
 * and the debrief. Empty when there is nothing to say.
 */
export function arenaText(c: ArenaContext, replay: Replay, reader: 'commentator' | 'writers'): string {
  const full = reader === 'commentator';
  const parts: string[] = [];
  if (c.digest.length) parts.push(`## The arena's latest films, newest first\n\n${digestText(c.digest, full)}`);
  for (const s of c.scouts) {
    const lines = [`## ${s.faction} (${s.model})`];
    if (s.films.length) {
      lines.push('', `Its latest films, newest first:`);
      for (const f of s.films) {
        lines.push(`- ${day(f.when)} on ${f.map}: ${RESULT_WORDS[f.result]} against ${f.opponents.join(', ') || 'nobody'}${f.tagline ? `. "${f.tagline}"` : ''}`);
        if (f.summary) lines.push(`  ${full ? f.summary : f.summary.split(/(?<=[.!?])\s+/).slice(0, 2).join(' ')}`);
        if (full) for (const n of f.notes) lines.push(`  - ${n.title}: ${n.text}`);
      }
    } else lines.push('', 'No commented match of its own before this one.');
    if (s.last) {
      const f = factionOf(replay, s);
      if (s.last.debrief) lines.push('', `What its agent said at the end of its last match (${day(s.last.when)}), in its own words:`, indent(s.last.debrief, '  '));
      if (f >= 0 && s.last.designs.length) {
        const changes = designChanges(replay, f, s.last);
        if (changes.length) lines.push('', `Its designs in this match, against those it ended its last match with:`, changesText(changes, full));
      }
    }
    parts.push(lines.join('\n'));
  }
  return parts.join('\n\n');
}

// ---- Building it (cloud/src/scouting.ts reads the records; these shape what it reads) -----------------------------

/** The notes of a commented match that concern faction `f` (or name no faction), turning points first. */
export function notesAbout(notes: unknown, f: number): { title: string; text: string }[] {
  const all = (Array.isArray(notes) ? notes : []) as { title?: unknown; text?: unknown; kind?: unknown; factions?: unknown }[];
  const mine = all.filter((n) => typeof n?.title === 'string' && typeof n?.text === 'string'
    && (!Array.isArray(n.factions) || !n.factions.length || n.factions.includes(f)));
  const ranked = [...mine.filter((n) => n.kind === 'turning-point'), ...mine.filter((n) => n.kind !== 'turning-point')];
  return ranked.slice(0, SCOUTING_LIMITS.notes).map((n) => ({ title: (n.title as string).slice(0, SCOUTING_LIMITS.title), text: (n.text as string).slice(0, SCOUTING_LIMITS.text) }));
}

/** The first paragraph of a summary. */
export const ledeOf = (summary: unknown): string | undefined =>
  typeof summary === 'string' && summary.trim() ? summary.trim().split(/\n\s*\n/)[0].slice(0, SCOUTING_LIMITS.lede) : undefined;

/** The last words of an agent's debrief: the text of its last answer that has any. */
export function debriefWords(transcript: unknown): string | undefined {
  if (!Array.isArray(transcript)) return undefined;
  for (let i = transcript.length - 1; i >= 0; i--) {
    const m = transcript[i] as { role?: unknown; content?: unknown };
    if (m?.role !== 'assistant') continue;
    const content = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : Array.isArray(m.content) ? m.content : [];
    const text = content.filter((b: { type?: unknown; text?: unknown }) => b?.type === 'text' && typeof b.text === 'string').map((b: { text: string }) => b.text).join('\n').trim();
    if (text) return text.slice(0, SCOUTING_LIMITS.debrief);
  }
  return undefined;
}

/**
 * Faction `f`'s side of a finished match, from its replay's lines (parsed JSON objects, in order): the debrief's
 * last words, and each design as the side last had it.
 */
export function lastMatchOf(lines: Iterable<Record<string, unknown>>, f: number): Pick<LastMatch, 'debrief' | 'designs'> {
  const designs = new Map<string, PastDesign>();
  let debrief: string | undefined;
  for (const l of lines) {
    if (l.k === 'design' && l.faction === f && typeof l.name === 'string' && (l.kind === 'bot' || l.kind === 'base') && typeof l.source === 'string') {
      const blob = (l.origin as { blob?: unknown } | undefined)?.blob;
      designs.set(l.name, { name: l.name, kind: l.kind, ...(typeof blob === 'string' ? { blob } : {}), source: l.source.slice(0, SCOUTING_LIMITS.source) });
    } else if (l.k === 'debrief' && l.faction === f) debrief = debriefWords(l.transcript) ?? debrief;
  }
  return { ...(debrief ? { debrief } : {}), designs: [...designs.values()].slice(0, SCOUTING_LIMITS.designs) };
}
