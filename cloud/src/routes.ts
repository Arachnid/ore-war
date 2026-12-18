// Which built file answers which page address. Shared by the Worker and the local stand-in (scripts/dev-hosted.ts).
//   `/m/<id>/code/...`, `/m/<id>/commit/...`  a side's code, or what a commit changed (code.html): src/pages.ts;
//   `/models/<name>`, `/series/<id>`  one model (models.html), one series (series.html);
//   `/m/<id>`      the match's page (match.html: its result and story, with the viewer small on it), which shows the
//                  viewer at `/m/<id>?frame=small` in a frame; with any other query (`?frame=`, `?shots=`, `?cut=`...)
//                  the viewer itself. A bare `?t=` is the match page, at that moment. Their own files are linked
//                  relative to them, so `/m/<file>` is `/<file>`;
//   `/c/<code>`    a challenge between two teams (challenge.html); `/c/<code>/team` a team's own viewer of it (the
//                  viewer: its key follows the `#`, which no server sees), its files linked relative to it;
//   `/ladder`, `/t/<handle>`  the team ladder, and one team's page (ladder.html);
//   `/`            the standings, unless the address names something to view (`?match=`, `?replay=`, `?live=`): then the viewer;
//   `/index.html`  the viewer, as its links without a match id expect;
//   `/admin/<page>` the admin page built as `admin-<page>.html` (behind Cloudflare Access with /admin); its own files are
//                  linked relative to it, so `/admin/<file>` is `/<file>`.
// Everything else is a file's own path. The old query addresses of pages redirect to these: `movedTo`.
import { movedPage, tournamentOf } from '../../src/pages';
import { CHALLENGE_CODE } from '../../src/server/api';

export const MATCH_ID = /^[a-z0-9]{16}$/;
const ADMIN_PAGE = /^[a-z]+\/?$/;
/** Old page addresses, moved: answered with a redirect. */
export const MOVED: Readonly<Record<string, string>> = { '/admin-endpoints': '/admin/models', '/new': '/admin/new' };

/** Where an old page address now lives (a path, with any query left over), or null when it has not moved. */
export function movedTo(path: string, query: URLSearchParams): string | null {
  if (MOVED[path]) return MOVED[path] + (query.toString() ? `?${query}` : '');
  return movedPage(path, query);
}

/** Where a request to another of the site's own addresses (its workers.dev one, or `www.`) goes instead: the same
 *  path and query at `canonical` (an origin, `https://orewars.ai`). Null when it is there already, when no canonical
 *  origin is set, or for any other host (a Container's `*.internal` ones, localhost, tests). */
export function canonicalUrl(url: URL, canonical: string | undefined): string | null {
  if (!canonical) return null;
  const to = new URL(canonical);
  if (url.host === to.host) return null;
  if (!url.hostname.endsWith('.workers.dev') && url.hostname !== `www.${to.hostname}`) return null;
  return new URL(url.pathname + url.search, to).href;
}

/** The path to serve for a page request. `viewer`, `home` and `report` are where the viewer, the standings and a
 *  match's page are served from. */
export function pagePath(path: string, query: URLSearchParams, viewer: string, home: string, report = '/match'): string {
  if (path.startsWith('/m/')) {
    const rest = path.slice('/m/'.length);
    if (/^[a-z0-9]{16}\/(code|commit)\//.test(rest)) return '/code';
    if (!MATCH_ID.test(rest.replace(/\/$/, ''))) return `/${rest}`;
    return [...query.keys()].every((k) => k === 't') ? report : viewer;
  }
  // `/c/<code>`: a challenge's page (challenge.html), its own files linked relative to it as a match's are.
  // `/c/<code>/team`: a team's own viewer of the match, as its side knows it (the viewer; its key is after the `#`).
  if (path.startsWith('/c/')) {
    const rest = path.slice('/c/'.length), [code, ...more] = rest.split('/');
    if (CHALLENGE_CODE.test(code) && more.length && (more[0] !== 'team' || more.length > 2 || (more[1] ?? '') !== '')) return `/${more.join('/')}`;
    if (CHALLENGE_CODE.test(code) && more[0] === 'team') return viewer;
    return CHALLENGE_CODE.test(rest.replace(/\/$/, '')) ? '/challenge' : `/${rest}`;
  }
  if (path === '/ladder' || /^\/t\/[^/]+\/?$/.test(path)) return '/ladder';
  if (path.startsWith('/admin/')) {
    const rest = path.slice('/admin/'.length);
    return ADMIN_PAGE.test(rest) ? `/admin-${rest.replace(/\/$/, '')}` : `/${rest}`;
  }
  if (path.startsWith('/tournaments/')) return tournamentOf(path) ? '/tournament' : path;
  if (/^\/(models|series)\/./.test(path)) return path.startsWith('/models/') ? '/models' : '/series';
  if (path === '/index.html') return viewer;
  if (path === '/') return ['match', 'replay', 'live'].some((k) => query.has(k)) ? viewer : home;
  return path;
}
