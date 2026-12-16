// A player's bots kept in a git repository: the layout, reading a setup out of one commit, and the files to write.
// Nothing here needs Node, so the Worker reads repositories with it too; repo-git.ts works with git on a machine.
// The game reads sources at a commit and compiles them itself (through Library.fromFile), so whatever a player's
// box built never reaches a match, and nothing that is not committed can play.
import { HARNESS } from '../config';
import type { Parts } from '../config';
import type { Livery, Look } from '../look/types';
import { repairLivery, repairLook } from '../look/repair';
import { EXAMPLE_LIVERY, EXAMPLE_LOOKS } from '../look/examples';
import { EXAMPLES } from './examples';
import type { DesignOrigin, PrepFile } from './prep-file';
export type { DesignOrigin } from './prep-file';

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
  /** `slots`, for a base: the bot design it expects at each blueprint slot (its program builds by number). */
  designs: { name: string; kind: 'bot' | 'base'; source: string; parts?: Parts | null; look?: Look; slots?: string[] }[];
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
    return { name: d.name, kind: d.kind, source, ...(d.kind === 'bot' ? { parts: d.parts } : {}), ...(d.look ? { look: d.look } : {}), ...(d.kind === 'base' && d.slots?.length ? { slots: [...d.slots] } : {}) };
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
  const m = await manifestAt(snap);
  if (m.designs.length > HARNESS.maxDesigns) throw new RepoError(`${MANIFEST} lists ${m.designs.length} designs; at most ${HARNESS.maxDesigns}`);
  const designs: PrepFile['designs'] = [];
  for (const [i, d] of m.designs.entries()) designs.push(await readDesign(snap, d, d && typeof d === 'object' ? `design "${String(d.name)}"` : `${MANIFEST}: designs[${i}]`));
  const source = async (path: unknown, what: string): Promise<string> => {
    const body = await snap.read(checkPath(path, what));
    if (body === null) throw new RepoError(`${what}: ${String(path)} is not in commit ${short(snap.commit)}`);
    return body;
  };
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

/** A file's git blob hash (what `git hash-object` prints), so a source can be matched to the repository. */
export async function blobHash(text: string): Promise<string> {
  const body = new TextEncoder().encode(text);
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head); all.set(body, head.length);
  const digest = await crypto.subtle.digest('SHA-1', all);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** A full commit id. */
export const COMMIT = /^[0-9a-f]{40}$/;

/**
 * One design as the repository holds it at a commit: its entry in the manifest and its source file. Throws RepoError,
 * saying what to fix.
 */
export async function designFromRepo(snap: RepoSnapshot, name: string): Promise<PrepFile['designs'][number] & { origin: DesignOrigin }> {
  const m = await manifestAt(snap);
  const d = m.designs.find((x) => x && x.name === name);
  if (!d) throw new RepoError(`${MANIFEST} at ${short(snap.commit)} has no design named "${name}". It lists: ${m.designs.map((x) => x?.name).join(', ') || 'none'}. Add it there (name, kind, source, parts) and commit.`);
  return readDesign(snap, d, `design "${name}"`);
}

/** The livery and base look a repository holds at a commit (either may be absent). Throws RepoError, saying what to fix. */
export async function liveryFromRepo(snap: RepoSnapshot): Promise<{ livery?: Livery; baseLook?: Look }> {
  const m = await manifestAt(snap);
  return { ...(m.livery ? { livery: m.livery } : {}), ...(m.baseLook ? { baseLook: m.baseLook } : {}) };
}

/** A player's fleet as a commit of its repository holds it, for its model page: the base program it plays with and
 *  the bots that base builds (parts and look, no sources), its colours, and one line of its notes. The bots are the
 *  ones the base's `slots` name, in slot order; a base with no slots falls back to the manifest's blueprints, and a
 *  repository with neither lists every bot design. Throws RepoError for a repository with no readable manifest. */
export interface Fleet { commit: string; livery?: Livery; designs: { name: string; kind: 'bot' | 'base'; parts: Parts | null; look?: Look }[]; notes: string }
export async function fleetAt(snap: RepoSnapshot): Promise<Fleet> {
  const m = await manifestAt(snap);
  const all = m.designs.filter((d) => d && typeof d === 'object' && (d.kind === 'bot' || d.kind === 'base'));
  const base = all.find((d) => d.kind === 'base' && d.name === m.base);
  const wanted = [base?.slots, m.blueprints].find((l) => Array.isArray(l) && l.length && l.every((s) => typeof s === 'string'));
  const picked = wanted
    ? [...(base ? [base] : []), ...[...new Set(wanted)].flatMap((n) => all.filter((d) => d.kind === 'bot' && d.name === n).slice(0, 1))]
    : all.filter((d) => d.kind === 'bot' || d === base);
  // A base is drawn in the faction's base look (orewar.json "baseLook"), not a look of its own.
  const baseLook = repairLook(m.baseLook, 'base', false).look;
  const lookOf = (d: (typeof picked)[number]) => (d.kind === 'base' ? baseLook : d.look);
  const designs = picked.map((d) => { const look = lookOf(d); return { name: String(d.name), kind: d.kind, parts: d.kind === 'bot' ? (d.parts ?? null) : null, ...(look ? { look } : {}) }; });
  let notes = '';
  try { notes = notesLine((await snap.read(checkPath(m.notes ?? NOTES, 'notes'))) ?? ''); } catch { /* no notes to show */ }
  return { commit: snap.commit, ...(m.livery ? { livery: m.livery } : {}), designs, notes };
}

/** One line of a notes file worth showing: the first that reads as a sentence (not a heading, a rule or a table),
 *  markdown marks taken off, cut to `n` characters. Empty when there is none. */
export function notesLine(text: string, n = 200): string {
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || /^(#|\||```|---|===|<)/.test(line)) continue;
    const plain = line.replace(/^([-*+]|\d+[.)])\s+/, '').replace(/[*_`]/g, '').trim();
    if (plain.length < 20 || !/[a-z]/i.test(plain)) continue;
    return plain.length > n ? `${plain.slice(0, n - 1)}…` : plain;
  }
  return '';
}

async function manifestAt(snap: RepoSnapshot): Promise<RepoManifest> {
  const text = await snap.read(MANIFEST);
  if (text === null) throw new RepoError(`commit ${short(snap.commit)} has no ${MANIFEST} at the top of the repository`);
  let m: RepoManifest;
  try { m = JSON.parse(text) as RepoManifest; } catch (e) { throw new RepoError(`${MANIFEST} is not valid JSON: ${(e as Error).message}`); }
  if (!m || typeof m !== 'object' || m.version !== 1) throw new RepoError(`${MANIFEST} must have "version": 1`);
  if (!Array.isArray(m.designs)) throw new RepoError(`${MANIFEST} must list "designs"`);
  return m;
}

async function readDesign(snap: RepoSnapshot, d: RepoManifest['designs'][number], what: string): Promise<PrepFile['designs'][number] & { origin: DesignOrigin }> {
  if (!d || typeof d !== 'object') throw new RepoError(`${what} must be an object`);
  if (d.kind !== 'bot' && d.kind !== 'base') throw new RepoError(`${what}: kind must be "bot" or "base"`);
  const path = checkPath(d.source, what);
  const source = await snap.read(path);
  if (source === null) throw new RepoError(`${what}: ${path} is not in commit ${short(snap.commit)}`);
  return {
    name: d.name, kind: d.kind, parts: d.kind === 'bot' ? (d.parts ?? null) : null, source, ...(d.look ? { look: d.look } : {}),
    ...(d.kind === 'base' && d.slots !== undefined ? { slots: checkSlots(d.slots, what) } : {}),
    origin: { commit: snap.commit, path, blob: await blobHash(source) },
  };
}

function checkSlots(slots: unknown, what: string): string[] {
  if (!Array.isArray(slots) || !slots.every((s) => typeof s === 'string')) throw new RepoError(`${what}: slots must be a list of bot design names, one per blueprint slot from 0`);
  return slots as string[];
}

/** Test match 4: GLM's first match played the example base program, which builds nothing, for 100 ticks. */
const STARTER_BASE = 'foreman';
const SHARED_KEY_LINE = /(\n)\/\/ working after WINDOW ticks\. Change KEY: every faction starts with this one\.\nconst KEY: u32 = 0x5EED1234;/;

/**
 * The setup a new player's repository starts with: the example designs, their looks and livery, and the example
 * base program that runs the factory (foreman, with the blueprints its slots expect, then the other example bots).
 * Written without compiling anything, so a dev box can write it with no compiler at hand. With `key`, the examples'
 * radio signing key is that number instead of the one every example library shares (test match 4: a rival forged
 * recalls with the shared key, which its owner had never changed).
 */
/** A livery of a new player's own, from its key: a hue of its own for both colours, so that two new players do not
 *  start alike (sample match tk8adwqkppibw92b: both kept the starter grey). Without a key, the examples' livery. */
export function starterLivery(key?: number): Livery {
  if (key === undefined) return { ...EXAMPLE_LIVERY };
  const hue = (key >>> 0) % 360;
  // Deep blues come out darker than the ground allows: repaired as a player's own livery would be.
  return repairLivery({ primary: hsl(hue, 70, 62), accent: hsl((hue + 25) % 360, 50, 48) }, EXAMPLE_LIVERY).livery;
}

function hsl(h: number, s: number, l: number): string {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const f = (n: number) => { const k = (n + h / 30) % 12; return Math.round(255 * (l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
  return `#${[f(0), f(8), f(4)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

export function starterSetup(key?: number): PrepFile {
  const bots = EXAMPLES.filter((e) => e.kind === 'bot').map((e) => e.name);
  const slots = EXAMPLES.find((e) => e.name === STARTER_BASE)!.slots!;
  const own = (source: string) => (key === undefined ? source : source.replace(SHARED_KEY_LINE, `$1// working after WINDOW ticks. This key was made for your repository: no other faction starts with it.
// A wreck of a bot that carries it gives it away: change it if you think it is known.
const KEY: u32 = 0x${(key >>> 0).toString(16).toUpperCase().padStart(8, '0')};`));
  return {
    version: 1, model: 'starter', notes: '', baseProgram: STARTER_BASE,
    blueprints: [...slots, ...bots.filter((b) => !slots.includes(b))],
    designs: EXAMPLES.map((e) => ({ name: e.name, kind: e.kind, parts: e.parts, source: own(e.source), ...(EXAMPLE_LOOKS[e.name] ? { look: EXAMPLE_LOOKS[e.name] } : {}), ...(e.slots ? { slots: [...e.slots] } : {}) })),
    livery: starterLivery(key), tests: [],
  };
}
