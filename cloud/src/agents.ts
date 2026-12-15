// What each side's agent did in its repository during a match, for the match page: the commits on its match branch
// since the commit it started from, and its code at any of them, read-only. The player repositories stay private;
// only what was on a match branch is shown, and only through these two calls.
import type { AgentRepo, AgentsPage, CodeDiff, CodeTree, FileDiff, RepoCommit } from '../../src/server/api';
import { countChanges, hunksOf } from '../../src/server/line-diff';
import type { HeaderLine } from '../../src/replay/format';
import { COMMIT, RepoError, checkPath, fleetAt, type Fleet } from '../../src/harness/repo';
import { artifactsSnapshot, headOf, repoName, type ArtifactsNamespace } from './devbox';

/** A commit as Artifacts describes it (`log`, `readCommit`). */
export interface CommitMeta { hash?: string; treeHash?: string; message?: string; committedAt?: number }
/** The parts of a repository these calls use. */
export interface ReadableRepo {
  log?(o?: { ref?: string; limit?: number }): Promise<CommitMeta[]>;
  readCommit?(hash: string): Promise<CommitMeta | null>;
  readTree?(hash: string): Promise<{ name: string; hash: string; type: string }[] | null>;
  readBlob?(hash: string): Promise<Blob | null>;
}

/** How far back a match branch is read. */
export const LOG_LIMIT = 500;
/** The largest file shown. */
export const MAX_FILE_BYTES = 256 * 1024;
/** Longest commit message kept. */
const MESSAGE_CHARS = 2000;

/** The first line of a gzipped replay: its header, or null if it cannot be read. Reads no further than that line. */
export async function replayHeader(body: ReadableStream<Uint8Array>): Promise<HeaderLine | null> {
  const reader = body.pipeThrough(new DecompressionStream('gzip')).pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (value) text += value;
      const nl = text.indexOf('\n');
      if (nl >= 0) { text = text.slice(0, nl); break; }
      if (done || text.length > 16 << 20) break;
    }
  } catch { return null; } finally { reader.cancel().catch(() => {}); }
  try { const h = JSON.parse(text) as HeaderLine; return h?.k === 'header' && Array.isArray(h.factions) ? h : null; } catch { return null; }
}

/** The commits of a branch since `start` (not counting it), oldest first, from a log newest first. A log that never
 *  reaches `start` (cut short) gives every commit it has. */
export function commitsSince(log: readonly CommitMeta[], start: string): RepoCommit[] {
  const out: RepoCommit[] = [];
  for (const c of log) {
    if (!c.hash || c.hash === start) break;
    out.push({ hash: c.hash, message: String(c.message ?? '').trim().slice(0, MESSAGE_CHARS), at: Number(c.committedAt ?? 0) * 1000 });
  }
  return out.reverse();
}

/** The sides as agentsOf reads them: a replay's header, or a live match's factions (the room has each side's
 *  branch and start commit before the replay is saved). */
export interface RepoSides { factions: readonly { model?: string | null; repo?: { branch: string; commit: string } }[] }

/** Each side that played from its repository, with its commits since the start of the match. A repository that
 *  cannot be read gives no commits rather than failing the rest. */
export async function agentsOf(ns: ArtifactsNamespace | undefined, header: RepoSides): Promise<AgentsPage> {
  const agents: AgentRepo[] = [];
  for (const [faction, f] of header.factions.entries()) {
    if (!f.repo || !f.model) continue;
    let commits: RepoCommit[] = [];
    try {
      const repo = (await ns?.get(repoName(f.model))) as ReadableRepo | undefined;
      commits = commitsSince((await repo?.log?.({ ref: f.repo.branch, limit: LOG_LIMIT })) ?? [], f.repo.commit);
    } catch { /* shown with none */ }
    agents.push({ faction, branch: f.repo.branch, start: f.repo.commit, commits });
  }
  return { agents };
}

export class CodeError extends Error { constructor(readonly status: number, message: string) { super(message); } }

/**
 * A side's file (its text) or folder (a CodeTree) at a commit of its match branch: the commit it started from or one
 * made since. Throws CodeError.
 */
export async function codeAt(ns: ArtifactsNamespace | undefined, header: HeaderLine, faction: number, commit: string, path: string): Promise<{ file: string } | { tree: CodeTree }> {
  const f = header.factions[faction];
  if (!f?.repo || !f.model) throw new CodeError(404, 'that side did not play from a repository');
  if (!COMMIT.test(commit)) throw new CodeError(400, 'commit must be a full commit id');
  if (path) { try { checkPath(path, 'path'); } catch (e) { throw new CodeError(400, (e as Error).message); } }
  if (!ns) throw new CodeError(503, 'repositories are not set up on this server');
  const repo = (await ns.get(repoName(f.model))) as ReadableRepo;
  if (!repo.log || !repo.readCommit || !repo.readTree || !repo.readBlob) throw new CodeError(503, 'repositories cannot be read here');
  const known = commit === f.repo.commit || commitsSince(await repo.log({ ref: f.repo.branch, limit: LOG_LIMIT }), f.repo.commit).some((c) => c.hash === commit);
  if (!known) throw new CodeError(404, `commit ${commit.slice(0, 12)} is not one of this side's commits in the match`);
  const meta = await repo.readCommit(commit);
  if (!meta?.treeHash) throw new CodeError(404, 'that commit cannot be read');
  // Down the path a folder at a time.
  let hash = meta.treeHash, type = 'tree';
  const parts = path ? path.split('/') : [];
  for (const name of parts) {
    if (type !== 'tree') throw new CodeError(404, `${path} is not in this commit`);
    const entry = (await repo.readTree(hash))?.find((e) => e.name === name);
    if (!entry) throw new CodeError(404, `${path} is not in this commit`);
    hash = entry.hash; type = entry.type;
  }
  if (type === 'tree') {
    const entries = ((await repo.readTree(hash)) ?? []).filter((e) => e.type === 'tree' || e.type === 'blob' || e.type === 'exec')
      .map((e) => ({ name: e.name, path: path ? `${path}/${e.name}` : e.name, type: e.type === 'tree' ? 'folder' as const : 'file' as const }))
      .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'folder' ? -1 : 1));
    return { tree: { commit, path, entries } };
  }
  if (type !== 'blob' && type !== 'exec') throw new CodeError(404, `${path} is not a file`);
  const blob = await repo.readBlob(hash);
  if (!blob) throw new CodeError(404, `${path} cannot be read`);
  if (blob.size > MAX_FILE_BYTES) throw new CodeError(413, `${path} is too big to show (${blob.size} bytes)`);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.includes(0)) throw new CodeError(415, `${path} is not text`);
  return { file: new TextDecoder().decode(bytes) };
}

/** The most files a diff shows, and the most changed lines in all of them together. */
export const MAX_DIFF_FILES = 60;
export const MAX_DIFF_LINES = 20_000;

type Entry = { name: string; hash: string; type: string };
const isFile = (e: Entry | undefined): boolean => e?.type === 'blob' || e?.type === 'exec';

/**
 * What a side's commit changed from the commit before it on its match branch (the one it started from, for its first).
 * Only commits made since the match began: the code before that is the side's own business. Throws CodeError.
 */
export async function diffAt(ns: ArtifactsNamespace | undefined, header: HeaderLine, faction: number, commit: string): Promise<CodeDiff> {
  const f = header.factions[faction];
  if (!f?.repo || !f.model) throw new CodeError(404, 'that side did not play from a repository');
  if (!COMMIT.test(commit)) throw new CodeError(400, 'commit must be a full commit id');
  if (!ns) throw new CodeError(503, 'repositories are not set up on this server');
  const repo = (await ns.get(repoName(f.model))) as ReadableRepo;
  if (!repo.log || !repo.readCommit || !repo.readTree || !repo.readBlob) throw new CodeError(503, 'repositories cannot be read here');
  const since = commitsSince(await repo.log({ ref: f.repo.branch, limit: LOG_LIMIT }), f.repo.commit), i = since.findIndex((c) => c.hash === commit);
  if (i < 0) throw new CodeError(404, commit === f.repo.commit ? 'that is the commit the side started from' : `commit ${commit.slice(0, 12)} is not one of this side's commits in the match`);
  const parent = i ? since[i - 1].hash : f.repo.commit;
  const [was, now] = await Promise.all([repo.readCommit(parent), repo.readCommit(commit)]);
  if (!was?.treeHash || !now?.treeHash) throw new CodeError(404, 'that commit cannot be read');
  const r = repo as Required<ReadableRepo>;
  const files: FileDiff[] = [];
  let more = 0, lines = 0;
  const text = async (hash: string): Promise<string | { note: string }> => {
    const blob = await r.readBlob(hash);
    if (!blob) return { note: 'cannot be read' };
    if (blob.size > MAX_FILE_BYTES) return { note: 'too big to show' };
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return bytes.includes(0) ? { note: 'not text' } : new TextDecoder().decode(bytes);
  };
  const file = async (path: string, before: Entry | undefined, after: Entry | undefined): Promise<void> => {
    if (files.length >= MAX_DIFF_FILES) { more++; return; }
    const change = !before ? 'added' : !after ? 'removed' : 'changed';
    const [a, b] = await Promise.all([before ? text(before.hash) : '', after ? text(after.hash) : '']);
    if (typeof a !== 'string' || typeof b !== 'string') { files.push({ path, change, adds: 0, dels: 0, hunks: [], note: (typeof b !== 'string' ? b : a as { note: string }).note }); return; }
    const hunks = hunksOf(a, b), n = countChanges(hunks);
    if (lines + n.adds + n.dels > MAX_DIFF_LINES) { files.push({ path, change, ...n, hunks: [], note: 'too many changed lines to show' }); return; }
    lines += n.adds + n.dels;
    files.push({ path, change, ...n, hunks });
  };
  // Down both trees together, skipping whatever kept its hash.
  const walk = async (beforeTree: string | null, afterTree: string | null, prefix: string): Promise<void> => {
    const [x, y] = await Promise.all([beforeTree ? r.readTree(beforeTree) : [], afterTree ? r.readTree(afterTree) : []]);
    const olds = new Map((x ?? []).map((e) => [e.name, e])), news = new Map((y ?? []).map((e) => [e.name, e]));
    for (const name of [...new Set([...olds.keys(), ...news.keys()])].sort()) {
      const a = olds.get(name), b = news.get(name), path = `${prefix}${name}`;
      if (a && b && a.hash === b.hash && a.type === b.type) continue;
      const aDir = a?.type === 'tree', bDir = b?.type === 'tree';
      if (aDir || bDir) await walk(aDir ? a.hash : null, bDir ? b.hash : null, `${path}/`);
      if (isFile(a) || isFile(b)) await file(path, isFile(a) ? a : undefined, isFile(b) ? b : undefined);
    }
  };
  await walk(was.treeHash, now.treeHash, '');
  return { commit, parent, files, more };
}

/** A model's fleet as its repository's main branch holds it now (fleetAt). CodeError 404 when it has no repository
 *  or none the game can read. */
export async function fleetOf(ns: ArtifactsNamespace | undefined, model: string): Promise<Fleet> {
  if (!ns) throw new CodeError(503, 'repositories are not set up on this server');
  if (!model || model === 'scripted') throw new CodeError(404, 'that model has no repository');
  let repo;
  try { repo = await ns.get(repoName(model)); } catch { throw new CodeError(404, 'that model has no repository yet'); }
  const head = await headOf(repo, 'main');
  if (!head) throw new CodeError(404, 'that model has no repository yet');
  try { return await fleetAt(artifactsSnapshot(repo, head)); } catch (e) {
    if (e instanceof RepoError) throw new CodeError(404, 'its repository holds no fleet the game can read');
    throw e;
  }
}
