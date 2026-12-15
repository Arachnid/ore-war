// Link previews (meta.ts): a match's page says who won, in the players' own names, with its tagline and its poster;
// the other public pages carry the site's pitch and the latest poster; admin pages and other files are left alone.
import { afterEach, describe, expect, it } from 'vitest';
import { resultLine } from '../src/meta';
import { E, get } from './helpers';

afterEach(async () => { await E.DB.exec('DELETE FROM matches'); });

async function insert(id: string, over: { status?: string; factions?: unknown[]; tagline?: string | null; poster?: string | null; finished?: number; public?: number } = {}): Promise<void> {
  const factions = over.factions ?? [{ name: 'Kimi', adapter: 'devbox', model: 'moonshotai/kimi-k9', place: 0 }, { name: 'Opus', adapter: 'devbox', model: 'anthropic/claude-opus-5.5', place: 1 }];
  await E.DB.prepare(`INSERT INTO matches (id, created, finished, status, map, seed, ticks, factions, public, stop_token_hash, replay_key, tagline, poster_key)
    VALUES (?, 1, ?, ?, 'faultline', 1, 1286, ?, ?, 'h', 'k', ?, ?)`)
    .bind(id, over.finished ?? 5, over.status ?? 'done', JSON.stringify(factions), over.public ?? 1, over.tagline === undefined ? 'Lone raider topples an idle base' : over.tagline, over.poster === undefined ? `poster/${id}/77.jpg` : over.poster).run();
}
const tags = async (path: string): Promise<Record<string, string>> => {
  const html = await (await get(path)).text();
  return Object.fromEntries([...html.matchAll(/<meta (?:name|property)="([^"]+)" content="([^"]*)">/g)].map((m) => [m[1], m[2]]));
};

describe('link previews', () => {
  it('names a match\'s result by its players, with its tagline and poster, at /m/<id>', async () => {
    await insert('meta000000000001');
    for (const path of ['/m/meta000000000001?html', '/m/meta000000000001/?html']) {
      expect(await tags(path)).toMatchObject({
        'og:title': 'Kimi K9 beat Claude Opus 5.5 | Ore Wars',
        'og:description': 'Lone raider topples an idle base. faultline · 1,286 ticks',
        'og:image': 'https://ore.example/api/matches/meta000000000001/poster?v=77',
        'og:url': 'https://ore.example/m/meta000000000001',
        'twitter:card': 'summary_large_image',
      });
    }
  });
  it('gives the other public pages the pitch and the latest poster; escapes what it quotes', async () => {
    await insert('meta000000000002', { finished: 9, tagline: 'Quotes " and <tags>' });
    await insert('meta000000000003', { finished: 10, poster: null });
    expect(await tags('/?html')).toMatchObject({ 'og:title': 'Ore Wars: which AI builds the best robot army?', 'og:image': 'https://ore.example/api/matches/meta000000000002/poster?v=77' });
    expect((await tags('/matches?html'))['og:title']).toBe('Matches | Ore Wars');
    expect((await tags('/how?html'))['og:title']).toBe('How it works | Ore Wars');
    expect((await tags('/rules?html'))['og:title']).toBe('The rulebook | Ore Wars');
    expect((await tags('/series/abc?html'))['og:title']).toBe('A rated series | Ore Wars');
    expect((await tags('/models/anthropic/claude-opus-5.5?html'))['og:title']).toBe('Claude Opus 5.5 | Ore Wars');
    expect((await tags('/m/meta000000000002?html'))['og:description']).toBe('Quotes &quot; and &lt;tags&gt;. faultline · 1,286 ticks');
    // A match with no poster of its own borrows the latest.
    expect((await tags('/m/meta000000000003?html'))['og:image']).toBe('https://ore.example/api/matches/meta000000000002/poster?v=77');
    // One being played shows its overview, the voxel map as it opened, once made.
    await E.DB.prepare(`UPDATE matches SET status = 'running', overview_key = 'poster/meta000000000003/88.opening.jpg' WHERE id = 'meta000000000003'`).run();
    expect((await tags('/m/meta000000000003?html'))['og:image']).toBe('https://ore.example/api/matches/meta000000000003/poster?view=overview&amp;v=88');
  });
  it('shows the brand\'s share card while no match has a poster', async () => {
    await insert('meta000000000005', { poster: null });
    expect((await tags('/?html'))['og:image']).toBe('https://ore.example/brand/share.png');
    expect(await tags('/m/meta000000000005?html')).toMatchObject({ 'og:image': 'https://ore.example/brand/share.png', 'twitter:card': 'summary_large_image' });
  });
  it('says nothing of a private or unknown match, and leaves admin pages and other files alone', async () => {
    await insert('meta000000000004', { public: 0 });
    expect((await tags('/m/meta000000000004?html'))['og:title']).toBe('Ore Wars');
    expect((await tags('/m/nonsense?html'))['og:title']).toBe('Ore Wars');
    expect(await tags('/admin?html')).toEqual({});
    expect(await tags(`/m/meta000000000004/code/0/${'a'.repeat(40)}?html`)).toEqual({});
    expect(await (await get('/matches')).text()).toBe('asset /matches');
  });
  it('words a result as the pages do', () => {
    const f = (name: string, model: string | null, place: number | null) => ({ name, adapter: 'devbox' as const, model, place });
    const label = (m: string | null) => m ?? 'Scripted';
    expect(resultLine([f('a', 'X', 0), f('b', 'X', 0)], label)).toBe('a and b drew');
    expect(resultLine([f('a', 'X', 1), f('b', 'Y', 0), f('c', 'Z', 2)], label)).toBe('Y beat X and Z');
    expect(resultLine([f('a', 'X', null)], label)).toBe('');
  });
});
