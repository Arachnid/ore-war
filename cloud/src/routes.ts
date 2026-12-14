// Which built file answers which page address. Shared by the Worker and the local stand-in (scripts/dev-hosted.ts).
//   `/m/<id>`      the viewer, following that match; its own files are linked relative to it, so `/m/<file>` is `/<file>`;
//   `/`            the standings, unless the address names something to view (`?match=`, `?replay=`, `?live=`): then the viewer;
//   `/index.html`  the viewer, as its links without a match id expect;
//   `/admin/<page>` the admin page built as `admin-<page>.html` (behind Cloudflare Access with /admin); its own files are
//                  linked relative to it, so `/admin/<file>` is `/<file>`.
// Everything else is a file's own path.
export const MATCH_ID = /^[a-z0-9]{16}$/;
const ADMIN_PAGE = /^[a-z]+\/?$/;
/** Old page addresses, moved: answered with a redirect. */
export const MOVED: Readonly<Record<string, string>> = { '/admin-endpoints': '/admin/models', '/new': '/admin/new' };

/** The path to serve for a page request. `viewer` and `home` are where the viewer and the standings are served from. */
export function pagePath(path: string, query: URLSearchParams, viewer: string, home: string): string {
  if (path.startsWith('/m/')) {
    const rest = path.slice('/m/'.length);
    return MATCH_ID.test(rest.replace(/\/$/, '')) ? viewer : `/${rest}`;
  }
  if (path.startsWith('/admin/')) {
    const rest = path.slice('/admin/'.length);
    return ADMIN_PAGE.test(rest) ? `/admin-${rest.replace(/\/$/, '')}` : `/${rest}`;
  }
  if (path === '/index.html') return viewer;
  if (path === '/') return ['match', 'replay', 'live'].some((k) => query.has(k)) ? viewer : home;
  return path;
}
