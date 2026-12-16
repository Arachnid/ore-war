// The arena coming into a match (src/commentary/scouting.ts), from this site's records: the latest commented matches
// arena-wide, and for each contestant its latest commented matches, its last debrief and the designs it ended its last
// match with. Only finished, public, unvoided matches that ended before `before` count.
//
// What is read: the matches table, each commentary's notes and shots files, and the last match's replay (streamed,
// only its design and debrief lines parsed). Never the interest score, its tagline or its story: the commentator
// must not see them.
import { SCOUTING_LIMITS, ledeOf, lastMatchOf, notesAbout, readArenaContext, type ArenaContext, type DigestFilm, type Scout, type ScoutFilm } from '../../src/commentary/scouting';
import type { MatchFaction } from '../../src/server/api';
import type { Env } from './env';
import { resultOf, type Contestant } from './form';

/** At most this many earlier matches are read for one contestant. */
const MAX_ROWS = 200;

interface Row { id: string; finished: number; map: string; factions: string; notes_key: string | null; shots_key: string | null; replay_key: string | null }

const COUNTED = `status = 'done' AND finished IS NOT NULL AND finished < ? AND id != ? AND public = 1 AND void_reason IS NULL`;
const modelOf = (f: Contestant): string | null => (f.model && f.model !== 'scripted' && f.adapter !== 'scripted' ? f.model : null);
const parse = (row: Row): MatchFaction[] => { try { const f = JSON.parse(row.factions); return Array.isArray(f) ? f : []; } catch { return []; } };

async function readJson(env: Pick<Env, 'REPLAYS'>, key: string | null): Promise<Record<string, unknown> | null> {
  if (!key) return null;
  try { return (await (await env.REPLAYS.get(key))?.json<Record<string, unknown>>()) ?? null; } catch { return null; }
}

/** The design and debrief lines of a gzipped replay, parsed; every other line is passed over unparsed, so a long
 *  replay costs time but little memory. */
export async function designAndDebriefLines(body: ReadableStream<Uint8Array>): Promise<Record<string, unknown>[]> {
  const reader = body.pipeThrough(new DecompressionStream('gzip')).pipeThrough(new TextDecoderStream()).getReader();
  const out: Record<string, unknown>[] = [];
  let rest = '';
  const take = (line: string) => {
    if (!line.startsWith('{"k":"design"') && !line.startsWith('{"k":"debrief"')) return;
    try { out.push(JSON.parse(line)); } catch { /* a broken line is left out */ }
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (value) {
        rest += value;
        let nl: number;
        while ((nl = rest.indexOf('\n')) >= 0) { take(rest.slice(0, nl)); rest = rest.slice(nl + 1); }
      }
      if (done) break;
    }
    take(rest);
  } finally { reader.cancel().catch(() => {}); }
  return out;
}

/** The arena context for a match between `factions`, from the matches that ended before `before`. */
export async function buildArena(env: Pick<Env, 'DB' | 'REPLAYS'>, factions: Contestant[], before: number, exclude?: string): Promise<ArenaContext> {
  const notesCache = new Map<string, Promise<Record<string, unknown> | null>>();
  const notesOf = (row: Row) => { if (!notesCache.has(row.id)) notesCache.set(row.id, readJson(env, row.notes_key)); return notesCache.get(row.id)!; };

  // The arena's latest films.
  const { results: films } = await env.DB.prepare(
    `SELECT id, finished, map, factions, notes_key, shots_key, replay_key FROM matches WHERE ${COUNTED} AND notes_key IS NOT NULL
     ORDER BY finished DESC LIMIT ${SCOUTING_LIMITS.digest}`,
  ).bind(before, exclude ?? '').all<Row>();
  const digest: DigestFilm[] = [];
  for (const row of films) {
    const fs = parse(row), notes = await notesOf(row);
    const won = fs.findIndex((_, i) => resultOf(fs, i) === 'won');
    digest.push({ id: row.id, when: row.finished, sides: fs.map((f) => f.name), winner: won >= 0 ? fs[won].name : null,
      ...(typeof notes?.tagline === 'string' ? { tagline: notes.tagline } : {}), ...(ledeOf(notes?.summary) ? { lede: ledeOf(notes?.summary) } : {}) });
  }

  // Each contestant, by its model.
  const scouts: Scout[] = [];
  for (const f of factions) {
    const model = modelOf(f);
    if (!model) continue;
    const { results } = await env.DB.prepare(
      `SELECT id, finished, map, factions, notes_key, shots_key, replay_key FROM matches WHERE ${COUNTED} AND instr(factions, ?) > 0
       ORDER BY finished DESC LIMIT ${MAX_ROWS}`,
    ).bind(before, exclude ?? '', JSON.stringify(model)).all<Row>();
    const played = results.flatMap((row) => {
      const fs = parse(row), me = fs.findIndex((x) => x.model === model), result = me < 0 ? null : resultOf(fs, me);
      return result ? [{ row, fs, me, result }] : [];
    });
    const scout: Scout = { faction: f.name, model, films: [] };
    for (const p of played.filter((p) => p.row.notes_key).slice(0, SCOUTING_LIMITS.films)) {
      const notes = await notesOf(p.row);
      if (!notes) continue;
      const film: ScoutFilm = { id: p.row.id, when: p.row.finished, map: p.row.map, result: p.result,
        opponents: p.fs.filter((_, j) => j !== p.me).map((x) => x.name),
        ...(typeof notes.tagline === 'string' ? { tagline: notes.tagline } : {}),
        ...(typeof notes.summary === 'string' ? { summary: notes.summary } : {}),
        notes: notesAbout(notes.notes, p.me) };
      scout.films.push(film);
    }
    const last = played[0];
    if (last?.row.replay_key) {
      try {
        const object = await env.REPLAYS.get(last.row.replay_key);
        if (object) scout.last = { id: last.row.id, when: last.row.finished, ...lastMatchOf(await designAndDebriefLines(object.body), last.me) };
      } catch { /* an unreadable replay leaves the side without its last match */ }
    }
    scouts.push(scout);
  }
  // Through the reader, as anything from a request would go: cut to size and checked.
  return readArenaContext({ digest, scouts });
}
