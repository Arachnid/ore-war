// Orewar@home on the Worker: machines with local models queue in a pool of their own, kept in D1, and their ranked
// matches count on the @home board, by local model, and on no team's place.
import { afterEach, describe, expect, it } from 'vitest';
import type { ChallengeInfo, LadderPage, LobbyReply } from '../../src/server/api';
import { sha256Hex } from '../src/challenge';
import { CLOSING, E, app, BASE, cleanUp, created, get, info, postAs, push, signIn, until } from './helpers';

afterEach(async () => { await cleanUp(); await E.DB.exec('DELETE FROM challenges'); await E.DB.exec('DELETE FROM lobby'); });
const HEADER = { k: 'header', version: 2, seed: 7, factions: [{ name: 'Home-A', site: 0, model: 'team' }, { name: 'Home-B', site: 1, model: 'team' }] };
const seatOf = async (n: string) => ({ token: `seat-${n}-${'x'.repeat(30)}`, hash: await sha256Hex(`seat-${n}-${'x'.repeat(30)}`) });
const QWEN = { model: 'qwen3:32b', digest: 'a'.repeat(64) }, LLAMA = { model: 'llama3.3:70b', digest: null };

describe('the @home pool', () => {
  it('pairs machines at home with each other only, keeps their models with the match, and rates the models', async () => {
    const a = await signIn('Home-A'), b = await signIn('Home-B'), c = await signIn('Home-C');
    const [sa, sb, sc] = await Promise.all([seatOf('a'), seatOf('b'), seatOf('c')]);
    expect((await postAs(a, '/api/lobby', { seat: sa.hash, home: { model: '' } })).status).toBe(400);
    expect((await postAs(a, '/api/lobby', { seat: sa.hash, home: { model: 'x', digest: 'nope' } })).status).toBe(400);
    const joined = await (await postAs(a, '/api/lobby', { seat: sa.hash, home: QWEN })).json() as LobbyReply;
    expect(joined.text).toMatch(/^Home-A is in the @home queue with qwen3:32b\. It is paired only with other @home machines\.$/);
    // A team queued for a ranked match of its own is no partner for a machine at home.
    await postAs(c, '/api/lobby', { seat: sc.hash });
    expect((await (await postAs(a, '/api/lobby/wait')).json() as LobbyReply).waiting).toBe(true);
    await postAs(b, '/api/lobby', { seat: sb.hash, home: LLAMA });
    const pa = await (await postAs(a, '/api/lobby/wait')).json() as LobbyReply;
    expect(pa.opponent).toBe('Home-B');
    const row = await E.DB.prepare('SELECT home, team_a FROM challenges WHERE code = ?').bind(pa.code).first<{ home: string; team_a: string }>();
    expect(JSON.parse(row!.home).map((m: { model: string }) => m.model).sort()).toEqual(['llama3.3:70b', 'qwen3:32b']);
    expect((await (await postAs(c, '/api/lobby/wait')).json() as LobbyReply).waiting).toBe(true);
    await postAs(b, '/api/lobby/wait');
    const door = (t: string) => app.fetch(new Request(`${BASE}/api/challenges/${pa.code}/door/wait`, { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' }, body: '{}' }));
    await door(sa.token);
    await door(sb.token);
    const id = (await (await get(`/api/challenges/${pa.code}`)).json() as ChallengeInfo).matchId!;
    created.push(id);
    await push(id, [{ type: 'lines', lines: [HEADER] }, ...CLOSING]);
    await until(() => info(id), (m) => m.status === 'done', 'the @home match to finish');
    const ladder = await (await get('/api/ladder')).json() as LadderPage;
    expect(ladder.home.map((m) => m.model).sort()).toEqual(['llama3.3:70b', 'qwen3:32b']);
    expect(ladder.home.every((m) => m.matches === 1 && m.machines === 1 && m.rating === null)).toBe(true);
    // No team's place moved.
    expect([...ladder.teams, ...ladder.placement].map((t) => t.handle)).not.toContain('Home-A');
  });
});
