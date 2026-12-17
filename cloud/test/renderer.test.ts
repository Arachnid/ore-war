// What the render service's Container may fetch from the site (renderer.ts): a match's own files, by GET, only.
import { describe, expect, it } from 'vitest';
import { siteFetch } from '../src/renderer';
import { E, create, play } from './helpers';

describe("the render service's way to the site", () => {
  it('lets through a match, its replay, cut, notes and clips, the list of players, and nothing else', async () => {
    const made = await create({ map: 'faultline', factions: [{ name: 'Red', adapter: 'scripted' }, { name: 'Blue', adapter: 'scripted' }] });
    await play(made.id);
    const at = (path: string, method = 'GET') => siteFetch(new Request(`http://site.internal${path}`, { method }), E as never);
    expect((await at(`/api/matches/${made.id}`)).status).toBe(200);
    expect((await at(`/api/matches/${made.id}/replay`)).status).toBe(200);
    expect((await at(`/api/matches/${made.id}/shots`)).status).toBe(404); // let through: this match has no cut
    expect((await at(`/api/matches/${made.id}/voice/s01-l01.mp3`)).status).toBe(404);
    expect((await at(`/api/matches/${made.id}/voice/v1797461564702-s01-l01.mp3`)).status).toBe(404); // a voicing's own clip name
    expect((await at(`/api/matches/${made.id}/voice/x-s01-l01.mp3`)).status).toBe(403);
    expect((await at('/api/players')).status).toBe(200); // the players' names, for the share card
    expect((await at('/api/players/x')).status).toBe(403);
    expect((await at('/api/ratings')).status).toBe(200); // the standings, for the card's places
    expect((await at('/api/models/fleet?name=anthropic%2Fclaude-test')).status).not.toBe(403); // a model's robots
    expect((await at('/api/ratings/model?name=x')).status).toBe(403);
    for (const path of ['/api/admin/matches', `/api/matches/${made.id}/stop`, '/api/matches', '/', `/api/matches/${made.id}/video`])
      expect((await at(path)).status, path).toBe(403);
    expect((await at(`/api/matches/${made.id}`, 'POST')).status).toBe(403);
  });
});
