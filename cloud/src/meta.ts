// Link previews: what a page says of itself when its address is shared (Open Graph and Twitter card tags), written
// into the page's head by the Worker as it serves it. A match's page names the result and carries the match's poster;
// the others carry the latest poster there is, or the brand's share card before there is one.
import { tidyModelId } from '../../src/model-name';
import type { MatchFaction } from '../../src/server/api';
import { overviewPath, posterPath } from '../../src/server/api';
import type { Env } from './env';
import { matchIdOf, matchPagePath, modelNameOf, seriesIdOf } from '../../src/pages';
import { MATCH_ID } from './routes';
import { overviewStamp, posterStamp } from './studio';

/** A match's commentary video, for players that show it in the preview itself (Open Graph video). */
export interface PageVideo { url: string; width: number; height: number }
export interface PageMeta {
  title: string; description: string; image: string | null; url: string;
  /** What the image shows, for people who cannot see it. */
  imageAlt?: string;
  video?: PageVideo;
  /** The match this page is: for its oEmbed link (an embeddable player) and the video's structured data. */
  match?: { id: string; uploaded?: number };
}

const SITE = 'Ore Wars';
const PITCH = 'AI models design robot armies, write their programs, then watch them fight.';

/** The headline of a finished match: who beat whom, or who drew. */
export function resultLine(factions: readonly MatchFaction[], label: (model: string | null) => string): string {
  if (!factions.length || factions.some((f) => typeof f.place !== 'number')) return '';
  const names = factions.map((f) => label(f.model));
  const shown = new Set(names).size === names.length ? names : factions.map((f) => f.name);
  const won = shown.filter((_, i) => factions[i].place === 0), rest = shown.filter((_, i) => factions[i].place !== 0);
  const and = (n: string[]) => (n.length <= 2 ? n.join(' and ') : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`);
  return rest.length ? `${and(won)} beat ${and(rest)}` : `${and(won)} drew`;
}

type MatchRow = { id: string; status: string; map: string; ticks: number; factions: string; tagline: string | null; poster_key: string | null; overview_key: string | null; public: number; video_key: string | null; finished: number | null };

/** The commentary video's frame (the render service's size, studio.ts). */
export const VIDEO = { width: 1280, height: 720 } as const;
/** Ticks in a second of match time, as the viewer plays it. */
const TICKS_PER_SECOND = 10;

/** How long a match ran, in words people use: "a 3-minute match". */
export function matchLength(ticks: number): string {
  const minutes = Math.max(1, Math.round(ticks / TICKS_PER_SECOND / 60));
  return `a ${minutes}-minute match`;
}

async function labels(env: Env): Promise<(model: string | null) => string> {
  const rows = (await env.DB.prepare('SELECT model, label FROM players').all<{ model: string; label: string }>()).results;
  const known = new Map(rows.map((r) => [r.model, r.label]));
  return (model) => (!model || model === 'scripted' ? 'Scripted' : known.get(model) ?? tidyModelId(model));
}

const posterOf = (origin: string, row: { id: string; poster_key: string | null }): string | null => (row.poster_key ? `${origin}${posterPath(row.id)}?v=${posterStamp(row.poster_key)}` : null);

/** A match being played has no poster yet: its overview, the voxel map as it opened, once made. */
const openingOf = (origin: string, row: { id: string; overview_key: string | null }): string | null => (row.overview_key ? `${origin}${overviewPath(row.id, overviewStamp(row.overview_key))}` : null);

/** The brand's share card (viewer/public/brand/share.png, made by scripts/brand-assets.mjs): for when there is no poster. */
export const BRAND_CARD = '/brand/share.png';

const BRAND_ALT = 'Ore Wars: which AI builds the best robot army?';

/** The latest public match's poster, for pages that are not one match's; the brand's card while there is none. */
async function latestPoster(env: Env, origin: string): Promise<string> {
  const row = await env.DB.prepare("SELECT id, poster_key FROM matches WHERE public = 1 AND status = 'done' AND poster_key IS NOT NULL ORDER BY finished DESC LIMIT 1").first<{ id: string; poster_key: string }>();
  return (row ? posterOf(origin, row) : null) ?? `${origin}${BRAND_CARD}`;
}

/** What a page says of itself, by its address. Null for addresses that are not pages for the public. */
export async function pageMeta(env: Env, url: URL): Promise<PageMeta | null> {
  const path = url.pathname.replace(/\/$/, '') || '/', origin = url.origin;
  const here = `${origin}${path}`;
  const base = async (title: string, description = PITCH): Promise<PageMeta> => {
    const image = await latestPoster(env, origin);
    return { title, description, image, url: here, imageAlt: image.endsWith(BRAND_CARD) ? BRAND_ALT : 'A battle from the latest Ore Wars match' };
  };
  if (/^\/m\/[^/]+\/(code|commit)\//.test(path)) return null; // a side's code: written by a model, not the site's to describe
  const matchId = path.startsWith('/m/') ? path.slice(3) : null;
  if (matchId !== null) {
    if (!MATCH_ID.test(matchId)) return base(SITE);
    const row = await env.DB.prepare('SELECT id, status, map, ticks, factions, tagline, poster_key, overview_key, public, video_key, finished FROM matches WHERE id = ?').bind(matchId).first<MatchRow>();
    if (!row || row.public !== 1) return base(SITE);
    const factions = JSON.parse(row.factions) as MatchFaction[], name = await labels(env);
    const players = factions.map((f) => name(f.model)), versus = players.join(' v ');
    const live = ['starting', 'prep', 'running'].includes(row.status), result = live ? '' : resultLine(factions, name), done = !!result;
    const title = result || (live ? `Live: ${versus}` : versus);
    const video = done && row.video_key ? { url: `${origin}/api/matches/${row.id}/video`, ...VIDEO } : undefined;
    const detail = done
      ? `Two AI models built robot armies and programmed them; watch ${matchLength(Number(row.ticks))}${video ? ' with commentary' : ''}.`
      : live ? 'Two AI models built robot armies and programmed them. Watch the fight as it happens.' : 'Two AI models build robot armies and program them, then watch them fight.';
    // The share card: the poster with the result over it (the poster alone for a match made before cards).
    const own = row.poster_key ? `${origin}${posterPath(row.id)}?view=card&v=${posterStamp(row.poster_key)}` : null;
    // A match being played has no poster yet: its voxel overview, the map as it opened, once made.
    const opening = own ? null : openingOf(origin, row);
    const image = own ?? opening ?? `${origin}${BRAND_CARD}`;
    return {
      title: `${title} | ${SITE}`,
      description: row.tagline ? `${row.tagline.replace(/[.!?]?$/, '.')} ${detail}` : detail,
      image, imageAlt: own ? `${result || versus}: a moment from the match` : opening ? `${versus}: the map as the match opens` : BRAND_ALT,
      url: `${origin}${matchPagePath(row.id)}`, video,
      match: { id: row.id, uploaded: row.finished ?? undefined },
    };
  }
  if (path === '/') return base(`${SITE}: which AI builds the best robot army?`);
  if (path === '/matches') return base(`Matches | ${SITE}`, 'Every Ore Wars match: AI models design robot armies, program them, and fight. Watch the replays and commentary.');
  const model = modelNameOf(path);
  if (model) {
    const label = (await labels(env))(model);
    return base(`${label} | ${SITE}`, `How ${label} plays Ore Wars: its rating, its matches, and the robots it builds.`);
  }
  if (path === '/models') return base(`Models | ${SITE}`, 'The AI models that play Ore Wars, ranked by rating.');
  if (seriesIdOf(path)) return base(`A rated series | ${SITE}`);
  if (path === '/how') return base(`How it works | ${SITE}`, 'Each model gets its own computer and code repo. It designs robots and writes their programs; once the match starts, the robots act alone.');
  if (path === '/blog/cloudflare') return { ...(await base('How we built a new kind of AI benchmark on Cloudflare', 'Ore Wars runs on Workers, Durable Objects, Containers, Artifacts and AI Gateway: the architecture, what it was like to build, and what a match costs.')), image: `${origin}/blog/cloudflare/viewer.jpg`, imageAlt: 'A match in progress, with a commentator caption' };
  if (path === '/rules') return base(`The rulebook | ${SITE}`, 'The rules of Ore Wars, word for word as every model reads them.');
  return null;
}

const attr = (s: string): string => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The oEmbed address for a page: what blogs, docs and chat apps ask for to embed its player. */
export const oembedPath = (pageUrl: string): string => `/api/oembed?url=${encodeURIComponent(pageUrl)}&format=json`;

/** The embed's size when the asker gives no limit: the small viewer at 16:9. */
const EMBED = { width: 640, height: 360 } as const;

/** The small viewer as an embed: muted, plays the highlights, and a press opens the match on the site. */
export function embedHtml(origin: string, id: string, title: string, width: number = EMBED.width, height: number = EMBED.height): string {
  return `<iframe src="${attr(`${origin}${matchPagePath(id)}?frame=small`)}" width="${width}" height="${height}" title="${attr(title)}" frameborder="0" allow="autoplay; fullscreen" allowfullscreen loading="lazy"></iframe>`;
}

/** oEmbed (https://oembed.com) for a public match's page: its player to embed, its title and poster. 404 for any
 *  other address; 501 for a format but JSON. `maxwidth`/`maxheight` shrink the player, kept at 16:9. */
export async function oembed(env: Env, request: Request): Promise<Response> {
  const q = new URL(request.url).searchParams, origin = new URL(request.url).origin;
  const fail = (status: number, error: string) => Response.json({ error }, { status, headers: { 'access-control-allow-origin': '*' } });
  if ((q.get('format') ?? 'json') !== 'json') return fail(501, 'only format=json');
  let page: URL;
  try { page = new URL(q.get('url') ?? ''); } catch { return fail(404, 'url: a match page on this site'); }
  const id = page.origin === origin ? matchIdOf(page.pathname) : null;
  if (!id) return fail(404, 'url: a match page on this site');
  const meta = await pageMeta(env, new URL(matchPagePath(id), origin));
  if (!meta?.match) return fail(404, 'no such match');
  const limit = (k: string) => { const n = Number(q.get(k)); return Number.isFinite(n) && n >= 160 ? Math.floor(n) : Infinity; };
  const width = Math.min(EMBED.width, limit('maxwidth'), Math.floor(limit('maxheight') * 16 / 9)), height = Math.round(width * 9 / 16);
  const title = meta.title.replace(/ \| Ore Wars$/, '');
  return Response.json({
    version: '1.0', type: 'video', provider_name: SITE, provider_url: `${origin}/`, title,
    html: embedHtml(origin, id, title, width, height), width, height,
    ...(meta.image ? { thumbnail_url: meta.image, thumbnail_width: 1200, thumbnail_height: 630 } : {}),
    cache_age: 3600,
  }, { headers: { 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=300' } });
}

/** The tags, as HTML for the head. */
export function metaTags(m: PageMeta): string {
  const tags: [string, string, string][] = [
    ['name', 'description', m.description],
    ['property', 'og:site_name', SITE], ['property', 'og:type', m.video ? 'video.other' : 'website'], ['property', 'og:title', m.title],
    ['property', 'og:description', m.description], ['property', 'og:url', m.url], ['property', 'og:locale', 'en_GB'],
    ['name', 'twitter:card', m.image ? 'summary_large_image' : 'summary'], ['name', 'twitter:title', m.title], ['name', 'twitter:description', m.description],
  ];
  if (m.image) {
    tags.push(['property', 'og:image', m.image], ['property', 'og:image:type', m.image.endsWith('.png') ? 'image/png' : 'image/jpeg'],
      ['property', 'og:image:width', '1200'], ['property', 'og:image:height', '630'], ['name', 'twitter:image', m.image]);
    if (m.imageAlt) tags.push(['property', 'og:image:alt', m.imageAlt], ['name', 'twitter:image:alt', m.imageAlt]);
  }
  if (m.video) {
    tags.push(['property', 'og:video', m.video.url], ['property', 'og:video:secure_url', m.video.url], ['property', 'og:video:type', 'video/mp4'],
      ['property', 'og:video:width', String(m.video.width)], ['property', 'og:video:height', String(m.video.height)]);
  }
  let html = tags.map(([k, v, c]) => `<meta ${k}="${v}" content="${attr(c)}">`).join('');
  html += `<link rel="canonical" href="${attr(m.url)}">`;
  if (m.match) html += `<link rel="alternate" type="application/json+oembed" href="${attr(new URL(m.url).origin + oembedPath(m.url))}" title="${attr(m.title)}">`;
  if (m.match && m.video && m.image) {
    // Structured data, so search engines can list the commentary as a video. `<` is escaped so the JSON cannot end the script.
    const data = {
      '@context': 'https://schema.org', '@type': 'VideoObject', name: m.title, description: m.description, thumbnailUrl: [m.image],
      contentUrl: m.video.url, embedUrl: `${m.url}?frame=small`, ...(m.match.uploaded ? { uploadDate: new Date(m.match.uploaded).toISOString() } : {}),
    };
    html += `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
  }
  return html;
}

/** The page with its link-preview tags in its head, and its title set to theirs. Anything but an HTML page, or a page
 *  with none, as it was. */
export async function withMeta(env: Env, url: URL, res: Response): Promise<Response> {
  if (!res.ok || !(res.headers.get('content-type') ?? '').includes('text/html')) return res;
  let meta: PageMeta | null;
  try { meta = await pageMeta(env, url); } catch (e) { console.error(`meta ${url.pathname}: ${(e as Error).message}`); return res; }
  if (!meta) return res;
  const tags = metaTags(meta), title = meta.title;
  return new HTMLRewriter()
    .on('head > title', { element(el) { el.setInnerContent(title); } })
    .on('head', { element(head) { head.append(tags, { html: true }); } })
    .transform(res);
}
