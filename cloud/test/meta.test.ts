// Link previews (meta.ts): a match's page says who won, in the players' own names, with its tagline and its poster;
// the other public pages carry the site's pitch and the latest poster; admin pages and other files are left alone.
import { afterEach, describe, expect, it } from 'vitest';
import { resultLine } from '../src/meta';
import { E, get } from './helpers';

afterEach(async () => { await E.DB.exec('DELETE FROM matches'); });

async function insert(id: string, over: { status?: string; factions?: unknown[]; tagline?: string | null; poster?: string | null; finished?: number; public?: number; video?: string } = {}): Promise<void> {
  const factions = over.factions ?? [{ name: 'Kimi', adapter: 'devbox', model: 'moonshotai/kimi-k9', place: 0 }, { name: 'Opus', adapter: 'devbox', model: 'anthropic/claude-opus-5.5', place: 1 }];
  await E.DB.prepare(`INSERT INTO matches (id, created, finished, status, map, seed, ticks, factions, public, stop_token_hash, replay_key, tagline, poster_key, video_key)
    VALUES (?, 1, ?, ?, 'faultline', 1, 1286, ?, ?, 'h', 'k', ?, ?, ?)`)
    .bind(id, over.finished ?? 5, over.status ?? 'done', JSON.stringify(factions), over.public ?? 1, over.tagline === undefined ? 'Lone raider topples an idle base' : over.tagline, over.poster === undefined ? `poster/${id}/77.jpg` : over.poster, over.video ?? null).run();
}
const tags = async (path: string): Promise<Record<string, string>> => {
  const html = await (await get(path)).text();
  const found: Record<string, string> = Object.fromEntries([...html.matchAll(/<meta (?:name|property)="([^"]+)" content="([^"]*)">/g)].map((m) => [m[1], m[2]]));
  const canonical = /<link rel="canonical" href="([^"]*)">/.exec(html), title = /<title>([^<]*)<\/title>/.exec(html), data = /<script type="application\/ld\+json">(.*?)<\/script>/.exec(html);
  if (canonical) found.canonical = canonical[1];
  if (title) found.title = title[1];
  if (data) found['ld+json'] = data[1];
  return found;
};

describe('link previews', () => {
  it('names a match\'s result by its players, with its tagline and poster, at /m/<id>', async () => {
    await insert('meta000000000001');
    for (const path of ['/m/meta000000000001?html', '/m/meta000000000001/?html']) {
      expect(await tags(path)).toMatchObject({
        'og:title': 'Kimi K9 beat Claude Opus 5.5 | Ore Wars',
        'og:description': 'Lone raider topples an idle base. Two AI models built robot armies and programmed them; watch a 2-minute match.',
        'og:image': 'https://ore.example/api/matches/meta000000000001/poster?view=card&amp;v=77', // as the attribute has it
        'og:image:alt': 'Kimi K9 beat Claude Opus 5.5: a moment from the match',
        'og:type': 'website',
        'og:url': 'https://ore.example/m/meta000000000001',
        canonical: 'https://ore.example/m/meta000000000001',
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
    expect(await tags('/blog/cloudflare?html')).toMatchObject({ 'og:title': 'How we built a new kind of AI benchmark on Cloudflare', 'og:image': 'https://ore.example/blog/cloudflare/viewer.jpg' });
    expect((await tags('/series/abc?html'))['og:title']).toBe('A rated series | Ore Wars');
    expect((await tags('/models/anthropic/claude-opus-5.5?html'))['og:title']).toBe('Claude Opus 5.5 | Ore Wars');
    expect((await tags('/m/meta000000000002?html'))['og:description']).toMatch(/^Quotes &quot; and &lt;tags&gt;\. Two AI/);
    // A match with no poster of its own shows the brand's card, never another match's moment.
    expect((await tags('/m/meta000000000003?html'))['og:image']).toBe('https://ore.example/brand/share.png');
    // One being played shows its overview, the voxel map as it opened, once made.
    await E.DB.prepare(`UPDATE matches SET status = 'running', overview_key = 'poster/meta000000000003/88.opening.jpg' WHERE id = 'meta000000000003'`).run();
    expect((await tags('/m/meta000000000003?html'))['og:image']).toBe('https://ore.example/api/matches/meta000000000003/poster?view=overview&amp;v=88');
  });
  it('shows the brand\'s share card while no match has a poster', async () => {
    await insert('meta000000000005', { poster: null });
    expect((await tags('/?html'))['og:image']).toBe('https://ore.example/brand/share.png');
    expect(await tags('/m/meta000000000005?html')).toMatchObject({ 'og:image': 'https://ore.example/brand/share.png', 'twitter:card': 'summary_large_image' });
  });
  it('offers a match\'s commentary video to players that show it, and lists it as a video for search', async () => {
    await insert('meta000000000006', { video: 'video/meta000000000006.mp4', finished: Date.UTC(2026, 11, 15) });
    const t = await tags('/m/meta000000000006?html');
    expect(t).toMatchObject({
      'og:type': 'video.other', 'og:video': 'https://ore.example/api/matches/meta000000000006/video', 'og:video:type': 'video/mp4',
      'og:video:width': '1280', 'og:video:height': '720',
    });
    expect(t['og:description']).toMatch(/watch a 2-minute match with commentary\.$/);
    expect(JSON.parse(t['ld+json'].replace(/&quot;/g, '"'))).toMatchObject({
      '@type': 'VideoObject', name: 'Kimi K9 beat Claude Opus 5.5 | Ore Wars', contentUrl: 'https://ore.example/api/matches/meta000000000006/video',
      embedUrl: 'https://ore.example/m/meta000000000006?frame=small', uploadDate: '2026-12-15T00:00:00.000Z',
    });
  });
  it('says a match on now is live, and sets the page title to the preview\'s', async () => {
    await insert('meta000000000007', { status: 'running', factions: [{ name: 'A', adapter: 'devbox', model: 'moonshotai/kimi-k9', place: null }, { name: 'B', adapter: 'devbox', model: 'anthropic/claude-opus-5.5', place: null }] });
    const t = await tags('/m/meta000000000007?html');
    expect(t['og:title']).toBe('Live: Kimi K9 v Claude Opus 5.5 | Ore Wars');
    expect(t.title).toBe('Live: Kimi K9 v Claude Opus 5.5 | Ore Wars');
    expect((await tags('/how?html')).canonical).toBe('https://ore.example/how');
  });
  it('answers oEmbed for a public match page: its player at 16:9 within the asked size, its title and poster', async () => {
    await insert('meta000000000008');
    const html = await (await get('/m/meta000000000008?html')).text();
    const link = /<link rel="alternate" type="application\/json\+oembed" href="([^"]+)"/.exec(html)![1].replace(/&amp;/g, '&');
    expect(link).toBe('https://ore.example/api/oembed?url=https%3A%2F%2Fore.example%2Fm%2Fmeta000000000008&format=json');
    const res = await get(link.replace('https://ore.example', '') + '&maxwidth=480');
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(await res.json()).toMatchObject({
      version: '1.0', type: 'video', provider_name: 'Ore Wars', title: 'Kimi K9 beat Claude Opus 5.5', width: 480, height: 270,
      thumbnail_url: 'https://ore.example/api/matches/meta000000000008/poster?view=card&v=77',
      html: '<iframe src="https://ore.example/m/meta000000000008?frame=small" width="480" height="270" title="Kimi K9 beat Claude Opus 5.5" frameborder="0" allow="autoplay; fullscreen" allowfullscreen loading="lazy"></iframe>',
    });
    await insert('meta000000000009', { public: 0 });
    for (const url of ['https://ore.example/m/meta000000000009', 'https://elsewhere.example/m/meta000000000008', 'https://ore.example/how', 'nonsense'])
      expect((await get(`/api/oembed?url=${encodeURIComponent(url)}`)).status).toBe(404);
    expect((await get(`/api/oembed?url=${encodeURIComponent('https://ore.example/m/meta000000000008')}&format=xml`)).status).toBe(501);
  });
  it('says nothing of a private or unknown match, and leaves admin pages and other files alone', async () => {
    await insert('meta000000000004', { public: 0 });
    expect((await tags('/m/meta000000000004?html'))['og:title']).toBe('Ore Wars');
    expect((await tags('/m/nonsense?html'))['og:title']).toBe('Ore Wars');
    expect(await tags('/admin?html')).toEqual({ title: 'asset /admin' }); // the page's own title, untouched
    expect(Object.keys(await tags(`/m/meta000000000004/code/0/${'a'.repeat(40)}?html`))).toEqual(['title']);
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
