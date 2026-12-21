// The box's way to its own repository (http://git.internal/repo.git): the Worker adds a short-lived token on the way
// out, and keeps branches from being lost. No Workers-only imports here, so it can be tried against a real repository.
import type { ArtifactsRepo } from './artifacts';

const refuse = (status: number, message: string) => new Response(message, { status });
/** How far back a commit may be on a branch and still be found there. */
const DEPTH = 1000;

/** Forwards a box's git request to its repository with a write token. */
export async function gitFetch(request: Request, repo: ArtifactsRepo, fetcher: typeof fetch = fetch): Promise<Response> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/repo.git/') && url.pathname !== '/repo.git') return refuse(404, 'the repository is at http://git.internal/repo.git');
  const [{ remote }, t] = await Promise.all([repo.info(), repo.createToken('write', 3600)]);
  const token = (typeof t === 'string' ? t : t.plaintext).split('?')[0];
  const headers = new Headers(request.headers);
  headers.set('authorization', `Basic ${btoa(`x:${token}`)}`);
  const target = remote + url.pathname.slice('/repo.git'.length) + url.search;
  if (request.method !== 'POST' || !url.pathname.endsWith('/git-receive-pack')) {
    return fetcher(new Request(target, { method: request.method, headers, body: request.body, ...(request.body ? { duplex: 'half' } : {}) } as RequestInit));
  }
  // A push. Branches are the record of what was played: none of main or match/* may be deleted, and a head of a match
  // branch that a forced push would drop is kept under refs/keep/.
  const body = new Uint8Array(await request.arrayBuffer());
  const updates = refUpdates(body);
  const deleted = updates.find((u) => u.next === ZERO && KEPT_BRANCH.test(u.ref));
  if (deleted) return refuse(403, `${deleted.ref} cannot be deleted: main and match branches are kept for good`);
  const res = await fetcher(new Request(target, { method: 'POST', headers, body }));
  if (!res.ok) return res;
  const text = await res.text();
  for (const u of updates) {
    if (!u.ref.startsWith('refs/heads/match/') || u.old === ZERO || u.next === ZERO) continue;
    let kept = false;
    try { kept = ((await repo.log?.({ ref: u.next, limit: DEPTH })) ?? []).some((c) => c.hash === u.old); } catch { /* treated as dropped */ }
    if (!kept) await keepRef(target, headers, `refs/keep/${u.ref.slice('refs/heads/'.length)}/${u.old}`, u.old, fetcher).catch((e) => console.error(`git: could not keep ${u.old} of ${u.ref}: ${(e as Error).message}`));
  }
  return new Response(text, { status: res.status, headers: res.headers });
}

const ZERO = '0'.repeat(40);
/** Branches that can never be deleted through the box. */
const KEPT_BRANCH = /^refs\/heads\/(main|match\/.+)$/;

/** The ref updates at the start of a receive-pack request: pkt-lines "<old> <new> <ref>[\0caps]", up to a flush. */
export function refUpdates(body: Uint8Array): { old: string; next: string; ref: string }[] {
  const out: { old: string; next: string; ref: string }[] = [];
  const text = new TextDecoder('latin1');
  for (let at = 0; at + 4 <= body.length;) {
    const len = parseInt(text.decode(body.subarray(at, at + 4)), 16);
    if (!Number.isFinite(len) || len < 4) break; // 0000: the end of the commands
    const line = text.decode(body.subarray(at + 4, at + len)).split('\0')[0].replace(/\n$/, '');
    const [old, next, ref] = line.split(' ');
    if (old && next && ref) out.push({ old, next, ref });
    at += len;
  }
  return out;
}

/** Points `ref` at a commit the repository already holds: a receive-pack with that one update and an empty pack. */
async function keepRef(target: string, headers: Headers, ref: string, commit: string, fetcher: typeof fetch): Promise<void> {
  const line = `${ZERO} ${commit} ${ref}\0report-status\n`;
  const pkt = (len: number) => len.toString(16).padStart(4, '0');
  const head = new TextEncoder().encode(`${pkt(line.length + 4)}${line}0000`);
  const pack = new Uint8Array([0x50, 0x41, 0x43, 0x4b, 0, 0, 0, 2, 0, 0, 0, 0]); // "PACK", version 2, no objects
  const sum = new Uint8Array(await crypto.subtle.digest('SHA-1', pack));
  const body = new Uint8Array(head.length + pack.length + sum.length);
  body.set(head); body.set(pack, head.length); body.set(sum, head.length + pack.length);
  const h = new Headers(headers);
  h.set('content-type', 'application/x-git-receive-pack-request'); h.delete('content-length'); h.delete('content-encoding');
  const res = await fetcher(new Request(target, { method: 'POST', headers: h, body }));
  const answer = await res.text();
  if (!res.ok || !answer.includes(`ok ${ref}`)) throw new Error(`${res.status}: ${answer.slice(0, 200)}`);
}


/** Where anyone can clone a player's repository: `https://orewars.ai/git/<repo>.git` (Nick, 2026-12-17). */
export const PUBLIC_GIT_PREFIX = '/git/';
/** A player's repository, as repoName makes it. */
const PUBLIC_REPO = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** A team's repository (team-repo.ts teamRepoName), which only its team reads. */
export const TEAM_REPO = /^team-[0-9a-f]{18}$/;
/** What a public read is sent on with: git's own headers, never the caller's credentials or cookies. */
const PUBLIC_HEADERS = ['accept', 'accept-encoding', 'content-type', 'content-encoding', 'git-protocol', 'user-agent'];

/** The repository and the git path an address under /git/ names (`/git/<repo>[.git]/<path>`), or null. */
export function publicGitPath(pathname: string): { repo: string; rest: string } | null {
  const m = /^\/git\/([^/]+?)(?:\.git)?(\/.*)?$/.exec(pathname);
  if (!m || !PUBLIC_REPO.test(m[1])) return null;
  return { repo: m[1], rest: m[2] ?? '' };
}

/**
 * Read-only git over smart HTTP for anyone: `git clone https://orewars.ai/git/<repo>.git` fetches a player's whole
 * repository, every match branch with it. The Worker adds a short-lived read token on the way to Artifacts; pushing,
 * and the old "dumb" protocol, are refused. `open` finds the repository by name and throws when there is none.
 */
export async function publicGitFetch(request: Request, open: (repo: string) => Promise<ArtifactsRepo>, fetcher: typeof fetch = fetch): Promise<Response> {
  const url = new URL(request.url);
  const at = publicGitPath(url.pathname);
  // A team's repository is its own: what it plays is public in its replays, and what it is still working on is not.
  if (at && TEAM_REPO.test(at.repo)) return refuse(404, `no player's repository is called ${at.repo}`);
  if (!at) return refuse(404, 'clone a player\'s repository from https://orewars.ai/git/<repo>.git: the repos are listed at https://orewars.ai/api/players');
  const service = url.searchParams.get('service');
  const reading = (request.method === 'GET' && at.rest === '/info/refs' && service === 'git-upload-pack')
    || (request.method === 'POST' && at.rest === '/git-upload-pack');
  if (!reading) {
    request.body?.cancel().catch(() => {});
    if (at.rest.endsWith('receive-pack') || service === 'git-receive-pack') return refuse(403, 'these repositories are read-only: clone or fetch them, but only their player pushes');
    return refuse(404, 'only git clone and git fetch (smart HTTP) are answered here');
  }
  let repo: ArtifactsRepo;
  try { repo = await open(at.repo); } catch { request.body?.cancel().catch(() => {}); return refuse(404, `no player's repository is called ${at.repo}`); }
  const [{ remote }, t] = await Promise.all([repo.info(), repo.createToken('read', 600)]);
  const token = (typeof t === 'string' ? t : t.plaintext).split('?')[0];
  const headers = new Headers();
  for (const name of PUBLIC_HEADERS) { const v = request.headers.get(name); if (v !== null) headers.set(name, v); }
  headers.set('authorization', `Basic ${btoa(`x:${token}`)}`);
  const target = remote + at.rest + url.search;
  const res = await fetcher(new Request(target, { method: request.method, headers, body: request.body, ...(request.body ? { duplex: 'half' } : {}) } as RequestInit));
  const out = new Headers();
  for (const name of ['content-type', 'content-encoding', 'content-length']) { const v = res.headers.get(name); if (v !== null) out.set(name, v); }
  out.set('cache-control', 'no-store');
  out.set('access-control-allow-origin', '*');
  return new Response(res.body, { status: res.status, headers: out });
}
