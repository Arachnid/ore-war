// A team's git repository on the site (docs/decisions-centaur.md, "Team repositories"): where its agent keeps its bots
// and its notes from one match to the next, and the only place a match takes its programs from. One repository a team,
// in the same Artifacts namespace as the model players', named by the team's id so a renamed team keeps it.
//
//   /api/repo.git         git over smart HTTP, for the team itself: its team token as the Basic password (any user
//                         name), or as a Bearer. The repository is made at its first use.
//   http://team.internal/<repo>/<challenge>?commit=&path=   the match's runner reading a program at a commit, which
//                         must be on the challenge's branch, match/<challenge>: so it is pushed, and kept.
//
// The proxy (git.ts gitFetch) is the one dev boxes push through: main and match branches cannot be deleted, and what a
// forced push would drop from a match branch is kept under refs/keep/. Nobody but the team can read its repository:
// what it plays is in the match's replay, once the match is over.
//
// Nothing from Workers or Node is used here, so the Worker and its stand-in run the same rules.
import { CHALLENGE_CODE, TEAM_GIT_PATH } from '../../src/server/api';
import { signedIn, type AccountStore, type TeamRow } from './accounts';
import { repoRead, type ArtifactsNamespace, type ArtifactsRepo } from './artifacts';
import { TEAM_REPO, gitFetch } from './git';

/** The host a runner reads team repositories at: a name only its container's outbound handler answers. */
export const TEAM_REPO_HOST = 'team.internal';
/** The largest push taken, as git packs it: programs and notes are small, and the Worker holds a push whole. */
export const TEAM_PUSH_BYTES = 10 * 1024 ** 2;

export const teamRepoName = (team: string): string => `team-${team}`;
/** The branch a challenge's match takes its programs from. */
export const teamBranch = (code: string): string => `match/${code}`;
/** Where the runner of a challenge's match reads the team's programs, on the Worker. */
export const teamRepoUrl = (team: string, code: string): string => `http://${TEAM_REPO_HOST}/${teamRepoName(team)}/${code}`;

/** The team's repository, made if it has none. */
async function openRepo(ns: ArtifactsNamespace, team: TeamRow): Promise<ArtifactsRepo> {
  const name = teamRepoName(team.id);
  try { return await ns.get(name); } catch {
    // Two first uses at once: one makes it, and the other's failure to is no matter.
    await ns.create(name, { description: `Ore Wars team ${team.id}`, setDefaultBranch: 'main' }).catch(() => {});
    return ns.get(name);
  }
}

const refuse = (status: number, text: string, headers: Record<string, string> = {}): Response => new Response(`${text}\n`, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers } });

/** The team token a git request carries: git sends Basic, with the token as its password. */
function asBearer(request: Request): Request {
  const auth = request.headers.get('authorization') ?? '';
  const m = /^Basic\s+(\S+)$/i.exec(auth);
  let token = auth.replace(/^Bearer\s+/i, '');
  if (m) { try { token = atob(m[1]).replace(/^[^:]*:/, ''); } catch { token = ''; } }
  return new Request(request.url, { headers: { authorization: `Bearer ${token}` } });
}

/** A body read whole, or null when it is over `max` bytes (git sends a large push in chunks, with no length). */
async function bodyWithin(request: Request, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(request.headers.get('content-length') ?? 0) > max) { await request.body?.cancel().catch(() => {}); return null; }
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { await reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** `/api/repo.git/...`: the team's own git, for the team whose token it carries. */
export async function teamGitFetch(request: Request, ns: ArtifactsNamespace | undefined, accounts: AccountStore, now: number, fetcher: typeof fetch = fetch): Promise<Response> {
  const url = new URL(request.url), rest = url.pathname.slice(TEAM_GIT_PATH.length), service = url.searchParams.get('service');
  const asks = (request.method === 'GET' && rest === '/info/refs' && (service === 'git-upload-pack' || service === 'git-receive-pack'))
    || (request.method === 'POST' && (rest === '/git-upload-pack' || rest === '/git-receive-pack'));
  if (!asks) { await request.body?.cancel().catch(() => {}); return refuse(404, 'only git (smart HTTP) is answered here: `orewar repo` clones your team\'s repository'); }
  const who = await signedIn(accounts, asBearer(request), now);
  if (!who) { await request.body?.cancel().catch(() => {}); return refuse(401, 'sign your team in first: `orewar login`', { 'www-authenticate': 'Basic realm="Ore Wars team"' }); }
  if (!ns) { await request.body?.cancel().catch(() => {}); return refuse(503, 'repositories are not set up on this server'); }
  let body: Uint8Array<ArrayBuffer> | undefined;
  if (request.method === 'POST') {
    const read = await bodyWithin(request, TEAM_PUSH_BYTES);
    if (!read) return refuse(413, `a push may be at most ${TEAM_PUSH_BYTES / 1024 ** 2} MB`);
    body = read;
  }
  // git's own headers go on, never the caller's token or cookies: the proxy adds the repository's own.
  const headers = new Headers();
  for (const name of ['accept', 'accept-encoding', 'content-type', 'content-encoding', 'git-protocol', 'user-agent']) { const v = request.headers.get(name); if (v !== null) headers.set(name, v); }
  return gitFetch(new Request(`http://git.internal/repo.git${rest}${url.search}`, { method: request.method, headers, ...(body ? { body } : {}) }), await openRepo(ns, who.team), fetcher);
}

/** The runner reading a team's program: `/<repo>/<challenge>?commit=&path=`. */
export async function teamRepoRead(url: URL, ns: ArtifactsNamespace | undefined): Promise<Response> {
  const m = /^\/([^/]+)\/([^/]+)$/.exec(url.pathname);
  if (!m || !TEAM_REPO.test(m[1]) || !CHALLENGE_CODE.test(m[2])) return refuse(404, 'no such repository');
  if (!ns) return refuse(503, 'repositories are not set up on this server');
  let repo: ArtifactsRepo;
  try { repo = await ns.get(m[1]); } catch { return refuse(409, 'your team has pushed nothing yet: `orewar repo` sets its repository up'); }
  return repoRead(url, repo, teamBranch(m[2]));
}
