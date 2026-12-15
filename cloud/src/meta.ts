// Link previews: what a page says of itself when its address is shared (Open Graph and Twitter card tags), written
// into the page's head by the Worker as it serves it. A match's page names the result and carries the match's poster;
// the others carry the latest poster there is, or the brand's share card before there is one.
import { tidyModelId } from '../../src/model-name';
import type { MatchFaction } from '../../src/server/api';
import { overviewPath, posterPath } from '../../src/server/api';
import type { Env } from './env';
import { matchPagePath, modelNameOf, seriesIdOf } from '../../src/pages';
import { MATCH_ID } from './routes';
import { overviewStamp, posterStamp } from './studio';

export interface PageMeta { title: string; description: string; image: string | null; url: string }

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

type MatchRow = { id: string; status: string; map: string; ticks: number; factions: string; tagline: string | null; poster_key: string | null; overview_key: string | null; public: number };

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

/** The latest public match's poster, for pages that are not one match's; the brand's card while there is none. */
async function latestPoster(env: Env, origin: string): Promise<string> {
  const row = await env.DB.prepare("SELECT id, poster_key FROM matches WHERE public = 1 AND status = 'done' AND poster_key IS NOT NULL ORDER BY finished DESC LIMIT 1").first<{ id: string; poster_key: string }>();
  return (row ? posterOf(origin, row) : null) ?? `${origin}${BRAND_CARD}`;
}

/** What a page says of itself, by its address. Null for addresses that are not pages for the public. */
export async function pageMeta(env: Env, url: URL): Promise<PageMeta | null> {
  const path = url.pathname.replace(/\/$/, '') || '/', origin = url.origin;
  const base = async (title: string, description = PITCH): Promise<PageMeta> => ({ title, description, image: await latestPoster(env, origin), url: url.href });
  if (/^\/m\/[^/]+\/(code|commit)\//.test(path)) return null; // a side's code: written by a model, not the site's to describe
  const matchId = path.startsWith('/m/') ? path.slice(3) : null;
  if (matchId !== null) {
    if (!MATCH_ID.test(matchId)) return base(SITE);
    const row = await env.DB.prepare('SELECT id, status, map, ticks, factions, tagline, poster_key, overview_key, public FROM matches WHERE id = ?').bind(matchId).first<MatchRow>();
    if (!row || row.public !== 1) return base(SITE);
    const factions = JSON.parse(row.factions) as MatchFaction[], name = await labels(env);
    const result = row.status === 'done' ? resultLine(factions, name) : '';
    const title = result || factions.map((f) => name(f.model)).join(' v ');
    const detail = `${row.map} · ${Number(row.ticks).toLocaleString('en-US')} ticks`;
    return { title: `${title} | ${SITE}`, description: row.tagline ? `${row.tagline}. ${detail}` : detail, image: posterOf(origin, row) ?? openingOf(origin, row) ?? await latestPoster(env, origin), url: `${origin}${matchPagePath(row.id)}` };
  }
  if (path === '/') return base(`${SITE}: which AI builds the best robot army?`);
  if (path === '/matches') return base(`Matches | ${SITE}`);
  const model = modelNameOf(path);
  if (model) return base(`${(await labels(env))(model)} | ${SITE}`);
  if (path === '/models') return base(SITE);
  if (seriesIdOf(path)) return base(`A rated series | ${SITE}`);
  if (path === '/how') return base(`How it works | ${SITE}`, 'Each model gets its own computer and code repo. It designs robots and writes their programs; once the match starts, the robots act alone.');
  if (path === '/rules') return base(`The rulebook | ${SITE}`, 'The rules of Ore Wars, word for word as every model reads them.');
  return null;
}

const attr = (s: string): string => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The tags, as HTML for the head. */
export function metaTags(m: PageMeta): string {
  const tags: [string, string, string][] = [
    ['name', 'description', m.description],
    ['property', 'og:site_name', SITE], ['property', 'og:type', 'website'], ['property', 'og:title', m.title],
    ['property', 'og:description', m.description], ['property', 'og:url', m.url],
    ['name', 'twitter:card', m.image ? 'summary_large_image' : 'summary'], ['name', 'twitter:title', m.title], ['name', 'twitter:description', m.description],
  ];
  if (m.image) tags.push(['property', 'og:image', m.image], ['property', 'og:image:width', '1200'], ['property', 'og:image:height', '630'], ['name', 'twitter:image', m.image]);
  return tags.map(([k, v, c]) => `<meta ${k}="${v}" content="${attr(c)}">`).join('');
}

/** The page with its link-preview tags in its head. Anything but an HTML page, or a page with none, as it was. */
export async function withMeta(env: Env, url: URL, res: Response): Promise<Response> {
  if (!res.ok || !(res.headers.get('content-type') ?? '').includes('text/html')) return res;
  let meta: PageMeta | null;
  try { meta = await pageMeta(env, url); } catch (e) { console.error(`meta ${url.pathname}: ${(e as Error).message}`); return res; }
  if (!meta) return res;
  const tags = metaTags(meta);
  return new HTMLRewriter().on('head', { element(head) { head.append(tags, { html: true }); } }).transform(res);
}
