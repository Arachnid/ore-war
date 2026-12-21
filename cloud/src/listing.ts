// Which team matches the site lists (docs/decisions-centaur.md). A ranked match between teams is hidden while it is
// played, and listed once a moderation model has read its public text and found it fit to show (moderation.ts): the
// scheduled job reads a few finished matches a minute. A match it refuses, or could not read, stays unlisted for the
// admin to look at. Anyone can report a match's text from its page; the admin lists or hides a match by hand.
// (A challenge's match, sent by link, is never listed: it is between two teams who know each other.)
import type { Env } from './env';
import { MATCH_ID as ID } from './routes';
import { MODERATION, PublicText, judge, llamaGuard, type Moderate } from './moderation';
import { BadRequest, readLimitedJson } from './validate';

export const REPORTS = { perAddressHour: 5, reasonChars: 500, shown: 200 } as const;

const json = (body: unknown, status = 200): Response => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const fail = (status: number, error: string): Response => Response.json({ error }, { status, headers: { 'cache-control': 'no-store' } });

/** A finished match's public text, read line by line from its replay (gzip, as the runner writes it; plain lines from
 *  a test's runner): a long replay is never held parsed. Null when the replay is gone. */
async function textOf(env: Env, key: string): Promise<string[] | null> {
  const object = await env.REPLAYS.get(key);
  if (!object) return null;
  const bytes = new Uint8Array(await object.arrayBuffer());
  const plain = new Blob([bytes]).stream();
  const stream = bytes[0] === 0x1f && bytes[1] === 0x8b ? plain.pipeThrough(new DecompressionStream('gzip')) : plain;
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader(), text = new PublicText();
  let rest = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (value) {
        rest += value;
        let nl: number;
        while ((nl = rest.indexOf('\n')) >= 0) { text.raw(rest.slice(0, nl)); rest = rest.slice(nl + 1); }
      }
      if (done) break;
    }
    if (rest.trim()) text.raw(rest);
  } finally { reader.cancel().catch(() => {}); }
  return text.texts;
}

/** The scheduled job: reads the next few finished ranked matches nobody has read, and lists those fit to show.
 *  `moderate` defaults to Llama Guard on the Worker's AI binding; with neither, nothing is read and nothing listed. */
export async function moderateFinished(env: Env, moderate: Moderate | null = env.AI ? llamaGuard(env.AI) : null): Promise<{ listed: string[]; refused: string[] }> {
  const done = { listed: [] as string[], refused: [] as string[] };
  if (!moderate) return done;
  const rows = (await env.DB.prepare(`SELECT m.id, m.replay_key FROM matches m JOIN challenges c ON c.match_id = m.id
    WHERE c.ranked = 1 AND m.status = 'done' AND m.replay_key IS NOT NULL AND m.moderation IS NULL ORDER BY m.finished LIMIT ?`).bind(MODERATION.perRun).all<{ id: string; replay_key: string }>()).results;
  for (const row of rows) {
    let verdict: string;
    try {
      const texts = await textOf(env, row.replay_key);
      verdict = texts ? await judge(texts, moderate) : 'unchecked: the replay is gone';
    } catch (e) {
      verdict = `unchecked: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`;
    }
    await env.DB.prepare('UPDATE matches SET moderation = ?, public = ? WHERE id = ? AND moderation IS NULL').bind(verdict, verdict === 'ok' ? 1 : 0, row.id).run();
    (verdict === 'ok' ? done.listed : done.refused).push(row.id);
  }
  return done;
}

/** `POST /api/matches/:id/report { reason }`: anyone reports a match's text, a few times an hour from one address. */
export async function reportMatch(request: Request, env: Env, id: string, ipHash: string, now: number): Promise<Response> {
  if (!ID.test(id)) return fail(404, 'no such match');
  let reason: string;
  try {
    const body = await readLimitedJson(request, 4096) as { reason?: unknown };
    // eslint-disable-next-line no-control-regex
    reason = typeof body?.reason === 'string' ? body.reason.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, REPORTS.reasonChars) : '';
  } catch (e) { return fail(e instanceof BadRequest ? e.status : 400, e instanceof Error ? e.message : 'bad request'); }
  if (!reason) return fail(400, 'reason: what is wrong with this match\'s text, in a few words');
  const row = await env.DB.prepare('SELECT id FROM matches WHERE id = ?').bind(id).first();
  if (!row) return fail(404, 'no such match');
  const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM reports WHERE ip_hash = ? AND at > ?').bind(ipHash, now - 3600_000).first<{ n: number }>();
  if ((recent?.n ?? 0) >= REPORTS.perAddressHour) return fail(429, 'too many reports from this address; try again later');
  await env.DB.prepare('INSERT INTO reports (match, at, ip_hash, reason) VALUES (?, ?, ?, ?)').bind(id, now, ipHash, reason).run();
  return json({ reported: id }, 201);
}

/** `GET /api/admin/reports` (the admin): the newest reports, with how each match stands. */
export async function reportsPage(env: Env): Promise<Response> {
  const rows = (await env.DB.prepare(`SELECT r.match, r.at, r.reason, m.public, m.moderation FROM reports r LEFT JOIN matches m ON m.id = r.match ORDER BY r.at DESC LIMIT ?`).bind(REPORTS.shown).all<{ match: string; at: number; reason: string; public: number | null; moderation: string | null }>()).results;
  return json({ reports: rows.map((r) => ({ match: r.match, at: r.at, reason: r.reason, listed: r.public === 1, moderation: r.moderation })) });
}

/** `POST /api/admin/matches/:id/listing { listed, reason? }` (the admin): lists a match by hand, or hides it. */
export async function setListing(request: Request, env: Env, id: string): Promise<Response> {
  const body = await readLimitedJson(request, 4096) as { listed?: unknown; reason?: unknown };
  if (typeof body?.listed !== 'boolean') return fail(400, 'listed: true to list the match, false to hide it (with a reason)');
  const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 200) : null;
  const done = await env.DB.prepare('UPDATE matches SET public = ?, moderation = ? WHERE id = ?')
    .bind(body.listed ? 1 : 0, body.listed ? 'ok: listed by the admin' : `hidden: ${reason ?? 'by the admin'}`, id).run();
  return done.meta.changes ? json({ id, listed: body.listed }) : fail(404, 'no such match');
}
