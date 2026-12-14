// Which built file answers which page address. Shared by the Worker and the local stand-in (scripts/dev-hosted.ts).
//   `/m/<id>`      the match's page (match.html: its result and story, with the viewer small on it), which shows the
//                  viewer at `/m/<id>?frame=small` in a frame; with any other query (`?frame=`, `?shots=`, `?cut=`...)
//                  the viewer itself. A bare `?t=` is the match page, at that moment. Their own files are linked
//                  relative to them, so `/m/<file>` is `/<file>`;
//   `/`            the standings, unless the address names something to view (`?match=`, `?replay=`, `?live=`): then the viewer;
//   `/index.html`  the viewer, as its links without a match id expect;
//   `/admin/<page>` the admin page built as `admin-<page>.html` (behind Cloudflare Access with /admin); its own files are
//                  linked relative to it, so `/admin/<file>` is `/<file>`.
// Everything else is a file's own path.
export const MATCH_ID = /^[a-z0-9]{16}$/;
const ADMIN_PAGE = /^[a-z]+\/?$/;
/** Old page addresses, moved: answered with a redirect. */
export const MOVED: Readonly<Record<string, string>> = { '/admin-endpoints': '/admin/models', '/new': '/admin/new' };

/** The path to serve for a page request. `viewer`, `home` and `report` are where the viewer, the standings and a
 *  match's page are served from. */
export function pagePath(path: string, query: URLSearchParams, viewer: string, home: string, report = '/match'): string {
  if (path.startsWith('/m/')) {
    const rest = path.slice('/m/'.length);
    if (!MATCH_ID.test(rest.replace(/\/$/, ''))) return `/${rest}`;
    return [...query.keys()].every((k) => k === 't') ? report : viewer;
  }
  if (path.startsWith('/admin/')) {
    const rest = path.slice('/admin/'.length);
    return ADMIN_PAGE.test(rest) ? `/admin-${rest.replace(/\/$/, '')}` : `/${rest}`;
  }
  if (path === '/index.html') return viewer;
  if (path === '/') return ['match', 'replay', 'live'].some((k) => query.has(k)) ? viewer : home;
  return path;
}
