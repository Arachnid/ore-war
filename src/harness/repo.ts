// A player's bots kept in a git repository: the layout, reading a setup out of one commit, and the files to write.
// Nothing here needs Node, so the Worker reads repositories with it too; repo-git.ts works with git on a machine.
// The game reads sources at a commit and compiles them itself (through Library.fromFile), so whatever a player's
// box built never reaches a match, and nothing that is not committed can play.
import { HARNESS } from '../config';
import type { Parts } from '../config';
import type { Livery, Look } from '../look/types';
import { EXAMPLE_LIVERY, EXAMPLE_LOOKS } from '../look/examples';
import { EXAMPLES } from './examples';
import type { PrepFile } from './prep-file';

/** The file at the top of a repository that says what is in it. */
export const MANIFEST = 'orewar.json';
const NOTES = 'NOTES.md';

/** `orewar.json`: designs, tests and the starting setup, each source named by its path in the repository. */
export interface RepoManifest {
  version: 1;
  /** The base program: the name of a design of kind "base", or null for none. */
  base: string | null;
  /** Bot designs the base starts each match holding, by slot. */
  blueprints?: string[];
  designs: { name: string; kind: 'bot' | 'base'; source: string; parts?: Parts | null; look?: Look }[];
  tests?: { name: string; source: string }[];
  livery?: Livery;
  baseLook?: Look;
  /** Path of the notes file. Default NOTES.md; a missing file is no notes. */
  notes?: string;
}

/** One commit of a repository, read a file at a time. `read` answers null for a path that is not there. */
export interface RepoSnapshot { commit: string; read(path: string): Promise<string | null> }

/** A repository that does not hold a setup the game can read. The message is for the player. */
export class RepoError extends Error {}

const PATH = /^[A-Za-z0-9_][A-Za-z0-9_.\-/]{0,199}$/;
/** A path inside the repository: relative, no "..", no hidden tricks. */
export function checkPath(path: unknown, what: string): string {
  if (typeof path !== 'string' || !PATH.test(path) || path.split('/').some((s) => s === '' || s === '.' || s === '..'))
    throw new RepoError(`${what}: "${String(path)}" is not a path in the repository (letters, digits, "_", "-", "." and "/", no ".." and no leading "/")`);
  return path;
}

/** The files that hold a setup: the manifest, one source file per design and test, and the notes. */
export function repoFiles(file: PrepFile): Map<string, string> {
  const files = new Map<string, string>();
  const designs = file.designs.map((d) => {
    const source = `${d.kind === 'base' ? 'base' : 'bots'}/${d.name}.ts`;
    files.set(source, d.source.endsWith('\n') ? d.source : d.source + '\n');
    return { name: d.name, kind: d.kind, source, ...(d.kind === 'bot' ? { parts: d.parts } : {}), ...(d.look ? { look: d.look } : {}) };
  });
  const tests = file.tests.map((t) => {
    const source = `tests/${t.name}.ts`;
    files.set(source, t.source.endsWith('\n') ? t.source : t.source + '\n');
    return { name: t.name, source };
  });
  const manifest: RepoManifest = {
    version: 1, base: file.baseProgram, ...(file.blueprints?.length ? { blueprints: [...file.blueprints] } : {}),
    designs, ...(tests.length ? { tests } : {}),
    ...(file.livery ? { livery: file.livery } : {}), ...(file.baseLook ? { baseLook: file.baseLook } : {}),
  };
  if (file.notes) files.set(NOTES, file.notes.endsWith('\n') ? file.notes : file.notes + '\n');
  files.set(MANIFEST, JSON.stringify(manifest, null, 2) + '\n');
  return files;
}

/**
 * The setup at one commit, as a prep file stamped with that commit. Only reads and checks: the designs are compiled
 * when the prep file is loaded (Library.fromFile), as every prep file is. Throws RepoError, saying what to fix.
 */
export async function prepFromRepo(snap: RepoSnapshot, model: string): Promise<PrepFile & { commit: string }> {
  const text = await snap.read(MANIFEST);
  if (text === null) throw new RepoError(`commit ${short(snap.commit)} has no ${MANIFEST} at the top of the repository`);
  let m: RepoManifest;
  try { m = JSON.parse(text) as RepoManifest; } catch (e) { throw new RepoError(`${MANIFEST} is not valid JSON: ${(e as Error).message}`); }
  if (!m || typeof m !== 'object' || m.version !== 1) throw new RepoError(`${MANIFEST} must have "version": 1`);
  if (!Array.isArray(m.designs)) throw new RepoError(`${MANIFEST} must list "designs"`);
  if (m.designs.length > HARNESS.maxDesigns) throw new RepoError(`${MANIFEST} lists ${m.designs.length} designs; at most ${HARNESS.maxDesigns}`);
  const source = async (path: unknown, what: string): Promise<string> => {
    const body = await snap.read(checkPath(path, what));
    if (body === null) throw new RepoError(`${what}: ${String(path)} is not in commit ${short(snap.commit)}`);
    return body;
  };
  const designs: PrepFile['designs'] = [];
  for (const [i, d] of m.designs.entries()) {
    if (!d || typeof d !== 'object') throw new RepoError(`${MANIFEST}: designs[${i}] must be an object`);
    const what = `design "${String(d.name)}"`;
    if (d.kind !== 'bot' && d.kind !== 'base') throw new RepoError(`${what}: kind must be "bot" or "base"`);
    designs.push({ name: d.name, kind: d.kind, parts: d.kind === 'bot' ? (d.parts ?? null) : null, source: await source(d.source, what), ...(d.look ? { look: d.look } : {}) });
  }
  const tests: PrepFile['tests'] = [];
  for (const t of Array.isArray(m.tests) ? m.tests : []) tests.push({ name: String(t?.name), source: await source(t?.source, `test "${String(t?.name)}"`) });
  const notes = (await snap.read(checkPath(m.notes ?? NOTES, 'notes'))) ?? '';
  return {
    version: 1, model, commit: snap.commit, notes, baseProgram: m.base ?? null,
    ...(Array.isArray(m.blueprints) ? { blueprints: m.blueprints.map(String) } : {}),
    designs, tests, ...(m.livery ? { livery: m.livery } : {}), ...(m.baseLook ? { baseLook: m.baseLook } : {}),
  };
}

const short = (commit: string) => commit.slice(0, 12);

/**
 * The setup a new player's repository starts with: the example designs, their looks and livery, the example base
 * program holding every example bot. The same as Library.withExamples, without compiling anything, so a dev box can
 * write it with no compiler at hand.
 */
export function starterSetup(): PrepFile {
  return {
    version: 1, model: 'starter', notes: '', baseProgram: 'base',
    blueprints: EXAMPLES.filter((e) => e.kind === 'bot').map((e) => e.name),
    designs: EXAMPLES.map((e) => ({ name: e.name, kind: e.kind, parts: e.parts, source: e.source, ...(EXAMPLE_LOOKS[e.name] ? { look: EXAMPLE_LOOKS[e.name] } : {}) })),
    livery: { ...EXAMPLE_LIVERY }, tests: [],
  };
}
