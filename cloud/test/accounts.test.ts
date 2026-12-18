// Teams on the Worker: signing in with GitHub's device flow through the site (cloud/src/accounts.ts), with teams and
// token hashes in D1. The test GitHub (vitest.config.ts) approves a code at once, as the account the code names.
import { describe, expect, it } from 'vitest';
import type { DeviceStart, TeamAccount, TokenReply } from '../../src/server/api';
import { BASE, E, app, post, postAs, signIn } from './helpers';

const team = (token: string): Promise<Response> => app.fetch(new Request(`${BASE}/api/team`, { headers: { authorization: `Bearer ${token}` } }));

describe('teams', () => {
  it('sign in through GitHub\'s device flow, and the site keeps no token but its own hashes', async () => {
    const start = await post('/api/auth/device', {});
    expect(start.status).toBe(200);
    expect(await start.json() as DeviceStart).toEqual({ device_code: 'test-device', user_code: 'TEST-0001', verification_uri: 'https://github.com/login/device', interval: 5, expires_in: 900 });
    expect(await (await post('/api/auth/token', { device_code: 'pending-x' })).json()).toEqual({ pending: true });
    const denied = await post('/api/auth/token', { device_code: 'denied-x' });
    expect(denied.status).toBe(400);
    expect(await denied.json()).toEqual({ error: 'the sign-in was refused at GitHub' });
    expect((await post('/api/auth/token', { device_code: '../x' })).status).toBe(400);
    expect((await app.fetch(new Request(`${BASE}/api/auth/token`))).status).toBe(405);

    const got = await (await post('/api/auth/token', { device_code: 'Octo-Cat', label: 'my\u0000laptop' })).json() as TokenReply;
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
