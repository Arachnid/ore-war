// The site's page addresses, as paths: what names the thing shown is in the path, and only real options (a moment
// `?t=`, a viewer size `?frame=`, test handles, list filters) are queries.
//   /m/<id>                                   a match's page
//   /m/<id>/code/<side>/<commit>[/<path>]     a side's code at a commit of its match branch (a folder or a file)
//   /m/<id>/commit/<side>/<commit>            what that commit changed
//   /models/<name>                            one model; a name's own slashes stay slashes (`/models/openai/gpt-6-luna`)
//   /series/<id>                              one rated series
//   /tournaments[/<series>/<month>]           every tournament, or one
// The old query addresses (`/match?id=`, `/models?name=`, `/series?id=`, `/code?match=&side=&commit=&path=&diff=1`)
// are answered with a redirect to these (`movedPage`), so links already shared keep working.
// Used by the pages, the Worker and the local stand-in alike, so it imports nothing.

const ID = /^[a-z0-9]{16}$/;
const COMMIT = /^[0-9a-f]{40}$/;

/** Each part of a path made safe for an address; its slashes kept. */
const segments = (path: string): string => path.split('/').filter(Boolean).map(encodeURIComponent).join('/');
/** A path's parts as they were; null when one cannot be decoded. */
function decoded(rest: string): string | null {
  try { return rest.split('/').filter(Boolean).map(decodeURIComponent).join('/'); } catch { return null; }
}

/** Where anyone can clone a player's repository (read-only), on the site's own address: `/git/<repo>.git`. */
export const repoGitPath = (repo: string): string => `/git/${encodeURIComponent(repo)}.git`;
/** The page that says how to get and read the match records and the repositories. */
export const DATA_PAGE = '/data';
export const matchPagePath = (id: string): string => `/m/${id}`;
export const modelPagePath = (name: string): string => `/models/${segments(name)}`;
export const seriesPagePath = (id: string): string => `/series/${encodeURIComponent(id)}`;
/** Every tournament, and one: `/tournaments/open-weights-cup/2026-12`. */
export const TOURNAMENTS_PAGE = '/tournaments';
export const tournamentPagePath = (series: string, month: string): string => `/tournaments/${encodeURIComponent(series)}/${encodeURIComponent(month)}`;
/** The page that shows a side's code at a commit: the top of its repository, or the folder or file at `path`. */
export const codePagePath = (id: string, faction: number, commit: string, path = ''): string =>
  `/m/${id}/code/${faction}/${commit}${path ? `/${segments(path)}` : ''}`;
/** The page that shows what a side's commit changed; it links on to the code at that commit. */
export const diffPagePath = (id: string, faction: number, commit: string): string => `/m/${id}/commit/${faction}/${commit}`;

/** What a code page's address asks for. */
export interface CodeAddress { match: string; side: number; commit: string; path: string; diff: boolean }

/** The code page an address names (`/m/<id>/code/...` or `/m/<id>/commit/...`), or null when it does not name a
 *  match, a side and a whole commit. */
export function codeAddressOf(pathname: string): CodeAddress | null {
  const m = /^\/m\/([^/]+)\/(code|commit)\/([^/]+)\/([^/]+)(?:\/(.*))?$/.exec(pathname);
  if (!m) return null;
  const [, match, kind, sideText, commit, rest = ''] = m, side = Number(sideText), path = decoded(rest);
  if (!ID.test(match) || !/^\d+$/.test(sideText) || !COMMIT.test(commit) || path === null) return null;
  if (kind === 'commit' && path) return null;
  return { match, side, commit, path, diff: kind === 'commit' };
}

/** The model a model page's address names (`/models/<name>`), or null. */
export function modelNameOf(pathname: string): string | null {
  const m = /^\/models\/(.+)$/.exec(pathname);
  return m ? decoded(m[1]) || null : null;
}

/** The series a series page's address names (`/series/<id>`), or null. */
export function seriesIdOf(pathname: string): string | null {
  const m = /^\/series\/([^/]+)\/?$/.exec(pathname);
  return m ? decoded(m[1]) || null : null;
}

/** The tournament a tournament page's address names (`/tournaments/<series>/<month>`), or null. */
export function tournamentOf(pathname: string): { series: string; month: string } | null {
  const m = /^\/tournaments\/([a-z0-9-]{1,40})\/(\d{4}-\d{2}(?:-\d)?)\/?$/.exec(pathname);
  return m ? { series: m[1], month: m[2] } : null;
}

/** The match a match page's address names (`/m/<id>`), or null. */
export function matchIdOf(pathname: string): string | null {
  const m = /^\/m\/([a-z0-9]{16})\/?$/.exec(pathname);
  return m ? m[1] : null;
}

/** Where an old query address of a page now lives (path and whatever query is left), or null when it is not one. */
export function movedPage(pathname: string, query: URLSearchParams): string | null {
  const path = pathname.replace(/\/$/, '').replace(/\.html$/, '');
  const rest = (...used: string[]): string => {
    const left = new URLSearchParams(query);
    for (const k of used) left.delete(k);
    const s = left.toString();
    return s ? `?${s}` : '';
  };
  if (path === '/match') {
    const id = query.get('id') ?? '';
    return ID.test(id) ? matchPagePath(id) + rest('id') : null;
  }
  if (path === '/models') {
    const name = query.get('name');
    return name ? modelPagePath(name) + rest('name') : null;
  }
  if (path === '/series') {
    const id = query.get('id');
    return id ? seriesPagePath(id) + rest('id') : null;
  }
  if (path === '/code') {
    const match = query.get('match') ?? '', sideText = query.get('side') ?? '', commit = query.get('commit') ?? '';
    if (!ID.test(match) || !/^\d+$/.test(sideText) || !COMMIT.test(commit)) return null;
    const side = Number(sideText), used = ['match', 'side', 'commit', 'path', 'diff'];
    if (query.get('diff') === '1') return diffPagePath(match, side, commit) + rest(...used);
    return codePagePath(match, side, commit, (query.get('path') ?? '').replace(/^\/+|\/+$/g, '')) + rest(...used);
  }
  return null;
}
