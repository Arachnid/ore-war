// Strangers' text on the Worker (cloud/src/listing.ts, cloud/src/moderation.ts): a team that takes no direct
// messages carries that into its match, a finished ranked match is listed once moderation has read it, and anyone
// can report a match's text for the admin, who lists or hides a match by hand.
import { afterEach, describe, expect, it } from 'vitest';
import type { ChallengeInfo, GalleryPage, LobbyReply } from '../../src/server/api';
import { sha256Hex } from '../src/challenge';
import { moderateFinished } from '../src/listing';
import type { Env } from '../src/env';
import { BASE, CLOSING, E, app, asAdmin, cleanUp, created, fake, get, info, post, postAs, push, signIn, until } from './helpers';

afterEach(async () => { await cleanUp(); await E.DB.exec('DELETE FROM challenges'); await E.DB.exec('DELETE FROM lobby'); await E.DB.exec('DELETE FROM reports'); });

// Version 6 or later: the test runner's replay is then its lines as they are.
const HEADER = { k: 'header', version: 6, seed: 7, factions: [{ name: 'List-A', site: 0, model: 'team' }, { name: 'List-B', site: 1, model: 'team' }] };
const WAKE = { k: 'wake', tick: 0, faction: 0, observation: { text: '' }, transcript: [], commands: [], dms: [{ to: 1, text: 'a nasty word' }], notes: '' };

/** Two teams queued, paired and playing their ranked match to its end. */
async function rankedMatch(a: string, b: string, quiet = false): Promise<string> {
  const ta = await signIn(a), tb = await signIn(b);
  if (quiet) await postAs(tb, '/api/team', { dms: false });
  const seat = async (n: string) => ({ token: `seat-${n}-${'x'.repeat(30)}`, hash: await sha256Hex(`seat-${n}-${'x'.repeat(30)}`) });
  const sa = await seat(a), sb = await seat(b);
  await postAs(ta, '/api/lobby', { seat: sa.hash });
  await postAs(tb, '/api/lobby', { seat: sb.hash });
  const code = (await (await postAs(ta, '/api/lobby/wait')).json() as LobbyReply).code!;
  const door = (t: string) => app.fetch(new Request(`${BASE}/api/challenges/${code}/door/wait`, { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' }, body: '{}' }));
  await door(sa.token);
  await door(sb.token);
  const id = (await (await get(`/api/challenges/${code}`)).json() as ChallengeInfo).matchId!;
  created.push(id);
  return id;
}
const listed = async (id: string): Promise<boolean> => ((await (await get('/api/matches')).json()) as GalleryPage).matches.some((m) => m.id === id);

describe('a team match\'s text', () => {
  it('carries a team\'s refusal of direct messages into its match', async () => {
    const id = await rankedMatch('Quiet-A', 'Quiet-B', true);
    const asked = (await fake(id).look()).request!;
    expect(asked.factions.map((f) => f.team?.dms)).toEqual(expect.arrayContaining([false, undefined]));
  });

  it('is listed once moderation has read it and found it fit, and stays unlisted when not', async () => {
    const id = await rankedMatch('List-A', 'List-B');
    await push(id, [{ type: 'lines', lines: [HEADER, WAKE] }, ...CLOSING]);
    await until(() => info(id), (m) => m.status === 'done' && !!m.replayUrl, 'the ranked match to finish with its replay');
    expect(await listed(id)).toBe(false);
    // No moderation model: nothing is read, nothing listed.
    expect(await moderateFinished({ ...E, AI: undefined } as unknown as Env)).toEqual({ listed: [], refused: [] });
    const read: string[][] = [];
    expect(await moderateFinished(E as unknown as Env, async (t) => { read.push(t); return t.includes('a nasty word') ? { ok: false, why: 'hate' } : { ok: true }; })).toEqual({ listed: [], refused: [id] });
    expect(read[0]).toEqual(expect.arrayContaining(['List-A', 'List-B', 'a nasty word']));
    expect((await E.DB.prepare('SELECT moderation, public FROM matches WHERE id = ?').bind(id).first())).toEqual({ moderation: 'flagged: hate', public: 0 });
    // Read once: the job does not read it again.
    expect(await moderateFinished(E as unknown as Env, async () => ({ ok: true }))).toEqual({ listed: [], refused: [] });
    // The admin lists it by hand, or hides it.
    expect((await post(`/api/admin/matches/${id}/listing`, {})).status).toBe(400);
    expect(await (await post(`/api/admin/matches/${id}/listing`, { listed: true })).json()).toEqual({ id, listed: true });
    expect(await listed(id)).toBe(true);
    await post(`/api/admin/matches/${id}/listing`, { listed: false, reason: 'reported' });
    expect(await listed(id)).toBe(false);
    expect((await E.DB.prepare('SELECT moderation FROM matches WHERE id = ?').bind(id).first<{ moderation: string }>())!.moderation).toBe('hidden: reported');
    // A clean one is listed by the job itself.
    await E.DB.prepare('UPDATE matches SET moderation = NULL WHERE id = ?').bind(id).run();
    expect(await moderateFinished(E as unknown as Env, async () => ({ ok: true }))).toEqual({ listed: [id], refused: [] });
    expect(await listed(id)).toBe(true);
  });

  it('is reported by anyone, a few times an hour from one address, for the admin to read', async () => {
    const id = await rankedMatch('Rep-A', 'Rep-B');
    const from = { 'cf-connecting-ip': '198.51.100.9' };
    expect((await post(`/api/matches/${id}/report`, {}, from)).status).toBe(400);
    expect((await post('/api/matches/nosuchmatch00000/report', { reason: 'x' }, from)).status).toBe(404);
    for (let i = 0; i < 5; i++) expect((await post(`/api/matches/${id}/report`, { reason: `slur in a\u0007 name ${i}` }, from)).status).toBe(201);
    expect((await post(`/api/matches/${id}/report`, { reason: 'again' }, from)).status).toBe(429);
    expect((await get('/api/admin/reports')).status).toBe(401);
    const page = await (await app.fetch(new Request(`${BASE}/api/admin/reports`, { headers: await asAdmin() }))).json() as { reports: { match: string; reason: string; listed: boolean }[] };
    expect(page.reports).toHaveLength(5);
    expect(page.reports[0]).toMatchObject({ match: id, reason: 'slur in a  name 4', listed: false });
  });
});
