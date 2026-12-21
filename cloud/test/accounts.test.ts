// Teams on the Worker: signing in with a token from GitHub's device flow, which the kit runs (cloud/src/accounts.ts),
// with teams and token hashes in D1. The test GitHub (vitest.config.ts) knows `gho_<login>` as that account.
import { describe, expect, it } from 'vitest';
import type { GitHubSignIn, TeamAccount, TokenReply } from '../../src/server/api';
import { BASE, E, app, get, post, postAs, signIn } from './helpers';

const team = (token: string): Promise<Response> => app.fetch(new Request(`${BASE}/api/team`, { headers: { authorization: `Bearer ${token}` } }));

describe('teams', () => {
  it('sign in with a token from GitHub\'s device flow (run by the kit), and the site keeps no token but its own hashes', async () => {
    expect(await (await get('/api/auth/github')).json() as GitHubSignIn).toEqual({ client_id: 'Iv1.test-client', web: 'https://github.com' });
    expect((await post('/api/auth/github', {})).status).toBe(405);
    // A kit from before the kit ran the device flow itself is told to update.
    const old = await post('/api/auth/device', {});
    expect(old.status).toBe(426);
    expect((await old.json() as { error: string }).error).toMatch(/npm install -g orewar@latest/);
    // A token GitHub made for another app, or does not know, signs nobody in.
    const other = await post('/api/auth/token', { github_token: 'gho_other-app' });
    expect(other.status).toBe(401);
    expect(await other.json()).toEqual({ error: 'not signed in: that GitHub token was not made by this site\'s sign-in' });
    expect((await post('/api/auth/token', { github_token: 'gho_gone' })).status).toBe(401);
    expect((await post('/api/auth/token', { github_token: '../x' })).status).toBe(400);
    expect((await app.fetch(new Request(`${BASE}/api/auth/token`))).status).toBe(405);

    const got = await (await post('/api/auth/token', { github_token: 'gho_Octo-Cat', label: 'my\u0000laptop' })).json() as TokenReply;
    expect(got.token).toMatch(/^owt_[A-Za-z0-9_-]{43}$/);
    expect(got.team).toMatchObject({ handle: 'Octo-Cat', model: null, github: 'Octo-Cat', tokens: [{ label: 'my laptop', current: true }] });
    const stored = JSON.stringify([...(await E.DB.prepare('SELECT * FROM teams').all()).results, ...(await E.DB.prepare('SELECT * FROM team_tokens').all()).results]);
    expect(stored).not.toContain(got.token);
    expect(stored).not.toContain('gho_');
    // The same account again is the same team.
    const again = await signIn('Octo-Cat');
    expect((await (await team(again)).json() as TeamAccount).tokens).toHaveLength(2);
  });

  it('changes its handle and model, and no two teams share a handle in any case', async () => {
    const a = await signIn('Handle-A'), b = await signIn('Handle-B');
    expect((await team('nonsense')).status).toBe(401);
    const changed = await postAs(a, '/api/team', { handle: 'Night Shift', model: 'Claude Opus 5.5' });
    expect(await changed.json()).toMatchObject({ handle: 'Night Shift', model: 'Claude Opus 5.5' });
    expect((await postAs(b, '/api/team', { handle: 'night shift' })).status).toBe(409);
    expect((await postAs(b, '/api/team', { handle: '<script>' })).status).toBe(400);
    expect((await postAs(b, '/api/team', {})).status).toBe(400);
    expect((await postAs(a, '/api/team', { handle: 'NIGHT SHIFT' })).status).toBe(200);
    // A GitHub account whose login another team took as its handle is given the next free one.
    const c = await signIn('night-shift');
    expect((await (await team(c)).json() as TeamAccount).handle).toBe('night-shift');
    expect((await postAs(b, '/api/team', { handle: 'night-shift' })).status).toBe(409);
  });

  it('signs out one machine or all', async () => {
    const one = await signIn('Logout-A'), two = await signIn('Logout-A');
    expect(await (await postAs(one, '/api/auth/logout')).json()).toEqual({ revoked: 1 });
    expect((await team(one)).status).toBe(401);
    expect((await postAs(one, '/api/auth/logout')).status).toBe(401);
    const three = await signIn('Logout-A');
    expect(await (await postAs(two, '/api/auth/logout', { all: true })).json()).toEqual({ revoked: 2 });
    expect((await team(three)).status).toBe(401);
  });
});
