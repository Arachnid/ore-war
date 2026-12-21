// Players' and teams' repositories in Artifacts, read through its binding (no git). No Workers-only imports here, so
// the stand-in (scripts/dev-git.ts) and the tests can lend repositories of their own.
import { COMMIT, checkPath, type RepoSnapshot } from '../../src/harness/repo';

const refuse = (status: number, message: string) => new Response(message, { status });

/** The Artifacts binding, declared as loosely as this file uses it. */
export interface ArtifactsRepo {
  createToken(scope?: 'read' | 'write', ttl?: number): Promise<{ plaintext: string } | string>;
  info(): Promise<{ remote: string }>;
  readFile(o: { ref: string; path: string }): Promise<Blob | null>;
  log?(o?: { ref?: string; limit?: number }): Promise<{ hash?: string; treeHash?: string }[]>;
}
export interface ArtifactsNamespace {
  get(name: string): Promise<ArtifactsRepo>;
  create(name: string, opts?: { description?: string; setDefaultBranch?: string }): Promise<unknown>;
}
/** A commit of a player's repository, read through the binding (no git). */
export function artifactsSnapshot(repo: ArtifactsRepo, commit: string): RepoSnapshot {
  return { commit, read: async (path) => { const b = await repo.readFile({ ref: commit, path }); return b ? b.text() : null; } };
}

/** The commit a branch is at, or null when it has none (or the binding cannot say). */
export async function headOf(repo: ArtifactsRepo, ref: string): Promise<string | null> {
  try { const [c] = (await repo.log?.({ ref, limit: 1 })) ?? []; return c?.hash && COMMIT.test(c.hash) ? c.hash : null; } catch { return null; }
}

/** How far back a commit may be on a match's branch and still be read for it. */
export const BRANCH_DEPTH = 1000;

/**
 * The runner reading a player's repository during a match: GET ?commit=&path= answers the file at that commit, if the
 * commit is on the match's branch (so it is pushed, and kept). 404 for a file not in that commit.
 */
export async function repoRead(url: URL, repo: ArtifactsRepo, branch: string): Promise<Response> {
  const commit = url.searchParams.get('commit') ?? '', path = url.searchParams.get('path') ?? '';
  if (!COMMIT.test(commit)) return refuse(400, 'commit must be a full commit id');
  try { checkPath(path, 'path'); } catch (e) { return refuse(400, (e as Error).message); }
  let onBranch = false;
  try { onBranch = ((await repo.log?.({ ref: branch, limit: BRANCH_DEPTH })) ?? []).some((c) => c.hash === commit); } catch { /* not pushed yet */ }
  if (!onBranch) return refuse(409, `commit ${commit.slice(0, 12)} is not on your branch ${branch}: push it first (orewar does, when it fills in the commit)`);
  const b = await repo.readFile({ ref: commit, path });
  return b ? new Response(await b.text()) : refuse(404, `${path} is not in commit ${commit.slice(0, 12)}`);
}
