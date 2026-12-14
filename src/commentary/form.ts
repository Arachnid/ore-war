// The form guide: what each contestant brings to a match from the ones it played before. The hosted app builds it
// from its matches (cloud/src/form.ts); the writers' room (writers.ts) is given it, so the commentators can say
// "third meeting of these two" or "lost its last four". It is about the past only, so it gives nothing away.
//
// Every string in it came from a model at some point (faction names, notes), so it is checked and cut to size here
// before it goes into a prompt, and goes there as material, not instruction.

/** One earlier match, as one contestant played it. */
export interface PastMatch {
  id: string;
  /** When it finished, ms since the epoch. */
  when: number;
  map: string;
  /** How it went for this contestant: `shared` is a first place held with another. */
  result: 'won' | 'lost' | 'drew' | 'shared';
  /** Who it played, by model (or name, for a scripted faction). */
  opponents: string[];
}
/** The last meeting of two contestants, with what the commentary found in it. */
export interface LastMeeting extends PastMatch {
  /** The commentary's film title and summary, when it had them. */
  title?: string;
  summary?: string;
  /** The commentary's notes, most important first. */
  notes: { title: string; text: string }[];
}
/** A contestant's record against one opponent in this match. */
export interface Meeting {
  /** The opponent's faction name in this match. */
  opponent: string;
  played: number; won: number; lost: number; drew: number;
  last?: LastMeeting;
}
/** What one contestant brings to the match. */
export interface Form {
  /** Its faction name in this match. */
  faction: string;
  model: string;
  /** Matches played and won before this one, of those the site counts. */
  played: number; won: number;
  /** The latest, newest first. */
  recent: PastMatch[];
  meetings: Meeting[];
}

export const FORM_LIMITS = { factions: 8, recent: 5, meetings: 7, notes: 8, name: 80, title: 160, text: 400, summary: 800, opponents: 7 } as const;

const RESULTS = new Set(['won', 'lost', 'drew', 'shared']);
const str = (v: unknown, n: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, n) : null);
const count = (v: unknown): number | null => (Number.isInteger(v) && (v as number) >= 0 && (v as number) < 1e7 ? (v as number) : null);

function pastOf(v: unknown): PastMatch | null {
  const p = v as Partial<PastMatch> | null;
  if (!p || typeof p !== 'object') return null;
  const id = str(p.id, 64), map = str(p.map, FORM_LIMITS.name);
  if (!id || !map || !RESULTS.has(p.result as string) || typeof p.when !== 'number' || !Number.isFinite(p.when) || !Array.isArray(p.opponents)) return null;
  const opponents = p.opponents.slice(0, FORM_LIMITS.opponents).map((o) => str(o, FORM_LIMITS.name)).filter((o): o is string => !!o);
  return { id, when: p.when, map, result: p.result as PastMatch['result'], opponents };
}

/** A form guide from untrusted JSON: whatever does not fit is left out, never refused. */
export function readForm(input: unknown): Form[] {
  if (!Array.isArray(input)) return [];
  const out: Form[] = [];
  for (const v of input.slice(0, FORM_LIMITS.factions)) {
    const f = v as Partial<Form> | null;
    if (!f || typeof f !== 'object') continue;
    const faction = str(f.faction, FORM_LIMITS.name), model = str(f.model, FORM_LIMITS.name);
    const played = count(f.played), won = count(f.won);
    if (!faction || !model || played === null || won === null) continue;
    const recent = (Array.isArray(f.recent) ? f.recent : []).slice(0, FORM_LIMITS.recent).map(pastOf).filter((p): p is PastMatch => !!p);
    const meetings: Meeting[] = [];
    for (const m of (Array.isArray(f.meetings) ? f.meetings : []).slice(0, FORM_LIMITS.meetings)) {
      const opponent = str(m?.opponent, FORM_LIMITS.name);
      const n = [m?.played, m?.won, m?.lost, m?.drew].map(count);
      if (!opponent || n.some((x) => x === null)) continue;
      const meeting: Meeting = { opponent, played: n[0]!, won: n[1]!, lost: n[2]!, drew: n[3]! };
      const last = m.last ? pastOf(m.last) : null;
      if (last) {
        const l = m.last as LastMeeting;
        const title = str(l.title, FORM_LIMITS.title), summary = str(l.summary, FORM_LIMITS.summary);
        meeting.last = {
          ...last, ...(title ? { title } : {}), ...(summary ? { summary } : {}),
          notes: (Array.isArray(l.notes) ? l.notes : []).slice(0, FORM_LIMITS.notes)
            .map((x) => ({ title: str(x?.title, FORM_LIMITS.title), text: str(x?.text, FORM_LIMITS.text) }))
            .filter((x): x is { title: string; text: string } => !!x.title && !!x.text),
        };
      }
      meetings.push(meeting);
    }
    out.push({ faction, model, played, won, recent, meetings });
  }
  return out;
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : /(s|sh|ch|x)$/.test(w) ? 'es' : 's'}`;

/** The form guide as the writers read it. Empty when there is nothing to say. */
export function formText(form: Form[]): string {
  const parts: string[] = [];
  for (const f of form) {
    const lines = [`${f.faction} (${f.model}): ${f.played ? `${plural(f.played, 'match')} before this one, ${f.won} won` : 'its first match here'}.`];
    if (f.recent.length) {
      lines.push(`  Latest, newest first:`);
      for (const p of f.recent) lines.push(`  - ${day(p.when)}, ${p.map}: ${p.result} against ${p.opponents.join(', ') || 'nobody'}`);
    }
    for (const m of f.meetings) {
      if (!m.played) { lines.push(`  Has never played ${m.opponent} before.`); continue; }
      lines.push(`  Against ${m.opponent}: ${plural(m.played, 'meeting')} before this one: ${m.won} won, ${m.lost} lost${m.drew ? `, ${m.drew} drawn` : ''}.`);
      const l = m.last;
      if (!l) continue;
      lines.push(`  Their last meeting, ${day(l.when)} on ${l.map}: ${f.faction} ${l.result}.${l.title ? ` The film of it was called "${l.title}".` : ''}`);
      if (l.summary) lines.push(`    ${l.summary}`);
      for (const n of l.notes) lines.push(`    - ${n.title}: ${n.text}`);
    }
    parts.push(lines.join('\n'));
  }
  return parts.join('\n\n');
}
