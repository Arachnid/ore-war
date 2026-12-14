// The form guide for a match's writers' room (src/commentary/form.ts), from this site's own records: each
// contestant's matches before this one, its record against each opponent in it, and what the commentary found in
// their last meeting. Only finished matches count, and only those that ended before `before`.
//
// A contestant is a model: a faction with no model (a scripted one) has no form. The site's matches are few enough
// to read in one query; the factions column is searched as text first, then checked as JSON.
import { FORM_LIMITS, type Form, type LastMeeting, type Meeting, type PastMatch } from '../../src/commentary/form';
import type { MatchFaction } from '../../src/server/api';
import type { Env } from './env';

/** At most this many earlier matches are read for one contestant. */
const MAX_ROWS = 1000;

interface PastRow { id: string; finished: number; map: string; factions: string; notes_key: string | null; shots_key: string | null }
/** A faction as a match request names it, or as a match row keeps it. */
export interface Contestant { name: string; model?: string | null; adapter?: string }

const modelOf = (f: Contestant): string | null => (f.model && f.model !== 'scripted' && f.adapter !== 'scripted' ? f.model : null);

/** How a match went for faction `i`, from the places; null when the match has none for it. */
export function resultOf(factions: MatchFaction[], i: number): PastMatch['result'] | null {
  const mine = factions[i]?.place;
  if (typeof mine !== 'number') return null;
  const places = factions.map((f) => f.place).filter((p): p is number => typeof p === 'number');
  const best = Math.min(...places);
  if (mine > best) return 'lost';
  if (places.filter((p) => p === best).length === 1) return 'won';
  return factions.length === 2 ? 'drew' : 'shared';
}

async function lastMeeting(env: Pick<Env, 'REPLAYS'>, row: PastRow, past: PastMatch): Promise<LastMeeting> {
  const last: LastMeeting = { ...past, notes: [] };
  const read = async (key: string | null): Promise<Record<string, unknown> | null> => {
    if (!key) return null;
    try { return (await (await env.REPLAYS.get(key))?.json<Record<string, unknown>>()) ?? null; } catch { return null; }
  };
  const [notes, shots] = await Promise.all([read(row.notes_key), read(row.shots_key)]);
  if (typeof shots?.title === 'string') last.title = shots.title;
  if (typeof notes?.summary === 'string') last.summary = notes.summary;
  if (Array.isArray(notes?.notes)) {
    // Turning points first, then in the order of the match.
    const all = (notes!.notes as { title?: unknown; text?: unknown; kind?: unknown }[]).filter((n) => typeof n?.title === 'string' && typeof n?.text === 'string');
    const ranked = [...all.filter((n) => n.kind === 'turning-point'), ...all.filter((n) => n.kind !== 'turning-point')];
    last.notes = ranked.slice(0, FORM_LIMITS.notes).map((n) => ({ title: n.title as string, text: n.text as string }));
  }
  return last;
}

/** The form guide for a match between `factions`, from the finished matches that ended before `before`. */
export async function buildForm(env: Pick<Env, 'DB' | 'REPLAYS'>, factions: Contestant[], before: number, exclude?: string): Promise<Form[]> {
  const models = factions.map(modelOf);
  const cache = new Map<string, PastRow[]>();
  const rowsFor = async (model: string): Promise<PastRow[]> => {
    if (!cache.has(model)) {
      const { results } = await env.DB.prepare(
        `SELECT id, finished, map, factions, notes_key, shots_key FROM matches
         WHERE status = 'done' AND finished IS NOT NULL AND finished < ? AND id != ? AND instr(factions, ?) > 0
         ORDER BY finished DESC LIMIT ${MAX_ROWS}`,
      ).bind(before, exclude ?? '', JSON.stringify(model)).all<PastRow>();
      cache.set(model, results);
    }
    return cache.get(model)!;
  };
  const parse = (row: PastRow): MatchFaction[] => { try { const f = JSON.parse(row.factions); return Array.isArray(f) ? f : []; } catch { return []; } };
  const label = (f: MatchFaction) => f.model && f.model !== 'scripted' ? f.model : f.name;

  const out: Form[] = [];
  for (let i = 0; i < factions.length; i++) {
    const model = models[i];
    if (!model) continue;
    const form: Form = { faction: factions[i].name, model, played: 0, won: 0, recent: [], meetings: [] };
    // Each earlier match, as this model played it (once, even if it played itself).
    const played: { row: PastRow; fs: MatchFaction[]; me: number; past: PastMatch }[] = [];
    for (const row of await rowsFor(model)) {
      const fs = parse(row), me = fs.findIndex((f) => f.model === model);
      const result = me < 0 ? null : resultOf(fs, me);
      if (!result) continue;
      played.push({ row, fs, me, past: { id: row.id, when: row.finished, map: row.map, result, opponents: fs.filter((_, j) => j !== me).map(label) } });
    }
    form.played = played.length;
    form.won = played.filter((p) => p.past.result === 'won').length;
    form.recent = played.slice(0, FORM_LIMITS.recent).map((p) => p.past);
    for (let j = 0; j < factions.length; j++) {
      const theirs = models[j];
      if (j === i || !theirs) continue;
      // A mirror match (the same model on both sides) has no head-to-head record worth the name.
      if (theirs === model) continue;
      const met = played.filter((p) => p.fs.some((f, k) => k !== p.me && f.model === theirs));
      const m: Meeting = { opponent: factions[j].name, played: met.length, won: 0, lost: 0, drew: 0 };
      // Who finished ahead of whom, which in a match of more than two is not the same as who won it.
      for (const p of met) {
        const mine = p.fs[p.me].place!, them = Math.min(...p.fs.filter((f, k) => k !== p.me && f.model === theirs).map((f) => f.place ?? Infinity));
        if (mine < them) m.won++;
        else if (mine > them) m.lost++;
        else m.drew++;
      }
      // The notes of the last meeting go with the first of the two to name it, not both.
      if (met[0]) m.last = j > i ? await lastMeeting(env, met[0].row, met[0].past) : { ...met[0].past, notes: [] };
      form.meetings.push(m);
    }
    out.push(form);
  }
  return out;
}
