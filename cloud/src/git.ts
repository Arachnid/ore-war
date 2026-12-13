// The box's way to its own repository (http://git.internal/repo.git): the Worker adds a short-lived token on the way
// out, and keeps branches from being lost. No Workers-only imports here, so it can be tried against a real repository.
import type { ArtifactsRepo } from './devbox';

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

