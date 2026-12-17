// `orewar status` and the check `orewar end_turn` makes first. Three places hold a design, and agents lost track of
// them: Muse Wonder (match opob) wrote and tested its anti-boarding v3, ended the wake-up without saving it, and lost;
// Fable committed its fix on main while its practice matches ran on the match branch; MiniMax M3.1 spent two wake-ups
// puzzled by bots built from old versions of its designs. This compares the working tree, the branch head, what the
// game has saved (with the commit each design was read from) and what the base and the bots in the field run.
//
// It also keeps, outside git, which version of each design was last tested or played in a practice match
// (TESTED), so it can say a design has changed since: a hash of its orewar.json entry and source file.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { GameStatus } from '../harness/tools';
import { MANIFEST } from '../harness/repo';

/** Where tested versions are kept, from the top of the repository; kept out of git by .git/info/exclude. */
export const TESTED = '.orewar/tested.json';
/** Where a refused end_turn is remembered, so that the same one again goes through. */
const REFUSED = '.orewar/end_turn.json';
/** Tested versions kept per design: switching back to one of them needs no new test. */
const KEEP = 20;

/** What GET /status answers while a turn is open: the turn's number, and what is saved and in play. */
export interface DoorStatus { turn: number; game?: GameStatus }

type Entry = Record<string, unknown> & { name?: unknown; kind?: unknown; source?: unknown };
interface Version { entry: Entry; text: string | null; hash: string }
/** One design: as the working tree has it, as the branch head has it, and as the game saved it. */
export interface DesignState {
  name: string; kind: string;
  tree?: Version; head?: Version;
  /** The game has it saved (in a match): whether that is the branch head's version, null when it cannot be told. */
  saved?: { same: boolean | null; commit?: string };
  /** The working tree's version was tested or played in a practice match. */
  tested: boolean;
}
export interface LocalState { top: string; branch: string; unpushed: number | null; designs: DesignState[] }

const run = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 << 20 });
const tryRun = (cwd: string, ...args: string[]): string | null => { try { return run(cwd, ...args); } catch { return null; } };

/** The top of the repository around `cwd`, or null outside one. */
export function repoTop(cwd: string): string | null { return tryRun(cwd, 'rev-parse', '--show-toplevel')?.trim() || null; }

/** JSON with its keys in order, so that an entry whose keys moved is the same entry. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}
/** A design version's identity: its orewar.json entry and its source file. */
export const designHash = (entry: Entry, text: string | null): string => createHash('sha256').update(stable(entry)).update('\0').update(text ?? '\0none').digest('hex').slice(0, 32);

/** Reads files of one version of the repository: the working tree (ref null) or a commit. Null for a missing file. */
export function reader(top: string, ref: string | null): (path: string) => string | null {
  if (ref === null) return (path) => { try { return readFileSync(join(top, path), 'utf8'); } catch { return null; } };
  return (path) => tryRun(top, 'show', `${ref}:${path}`);
}

/** The designs in orewar.json as `read` has them, each with its source and hash, by name. Empty if it cannot be read. */
export function versions(read: (path: string) => string | null): Map<string, Version> {
  const out = new Map<string, Version>();
  let m: { designs?: unknown };
  try { m = JSON.parse(read(MANIFEST) ?? 'null') as { designs?: unknown }; } catch { return out; }
  for (const e of Array.isArray(m?.designs) ? (m.designs as Entry[]) : []) {
    if (!e || typeof e !== 'object' || typeof e.name !== 'string' || out.has(e.name)) continue;
    const text = typeof e.source === 'string' ? read(e.source) : null;
    out.set(e.name, { entry: e, text, hash: designHash(e, text) });
  }
  return out;
}

function readTested(top: string): Record<string, string[]> {
  try { const t = JSON.parse(readFileSync(join(top, TESTED), 'utf8')) as Record<string, unknown>; return t && typeof t === 'object' ? (t as Record<string, string[]>) : {}; } catch { return {}; }
}

/** Keeps .orewar/ out of the player's commits, whatever their .gitignore says. */
export function excludeState(top: string): void {
  const file = tryRun(top, 'rev-parse', '--git-path', 'info/exclude')?.trim();
  if (!file) return;
  const path = join(top, file);
  const had = existsSync(path) ? readFileSync(path, 'utf8') : '';
  if (had.split('\n').includes('.orewar/')) return;
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${had && !had.endsWith('\n') ? '\n' : ''}.orewar/\n`);
}

function writeState(top: string, path: string, value: unknown): void {
  excludeState(top);
  mkdirSync(dirname(join(top, path)), { recursive: true });
  writeFileSync(join(top, path), JSON.stringify(value));
}

/**
 * Notes that these designs were tested or played in a practice match as the working tree has them now (or as
 * `hashes` had them, read before a run began): `orewar status`, end_turn and the pre-push hook then know which
 * changes have not been tried. `names` left out: every design in orewar.json. Call it once a test or a practice match
 * has run, passed or not. Never throws: a note that cannot be kept is not worth failing a run for.
 */
export function recordTested(cwd: string, names?: readonly string[], hashes?: Map<string, string>): void {
  try {
    const top = repoTop(cwd) ?? cwd;
    const now = hashes ?? new Map([...versions(reader(top, null))].map(([n, v]) => [n, v.hash]));
    const t = readTested(top);
    for (const [name, hash] of now) {
      if (names && !names.includes(name)) continue;
      t[name] = [...(Array.isArray(t[name]) ? t[name] : []).filter((h) => h !== hash), hash].slice(-KEEP);
    }
    writeState(top, TESTED, t);
  } catch { /* not kept */ }
}

/** Each design's hash as the working tree has it now, for recordTested once a run that began now is over. */
export function treeHashes(cwd: string): Map<string, string> {
  const top = repoTop(cwd) ?? cwd;
  return new Map([...versions(reader(top, null))].map(([n, v]) => [n, v.hash]));
}

/** Whether a design as a commit (or the working tree, ref null) has it was tested or played in a practice match. */
export function wasTested(top: string, name: string, hash: string): boolean { return readTested(top)[name]?.includes(hash) ?? false; }

/** The repository around `cwd`, compared with what the game has saved when `game` is given. Null outside a repository. */
export function localState(cwd: string, game?: GameStatus): LocalState | null {
  const top = repoTop(cwd);
  if (!top) return null;
  const branch = tryRun(top, 'branch', '--show-current')?.trim() ?? '';
  let unpushed: number | null = null;
  for (const up of ['@{u}', branch && `refs/remotes/origin/${branch}`]) {
    const n = up ? tryRun(top, 'rev-list', '--count', `${up}..HEAD`) : null;
    if (n !== null) { unpushed = Number(n.trim()); break; }
  }
  const tree = versions(reader(top, null));
  const head = tryRun(top, 'rev-parse', '-q', '--verify', 'HEAD') ? versions(reader(top, 'HEAD')) : new Map<string, Version>();
  const tested = readTested(top);
  const atCommit = new Map<string, Map<string, Version>>();
  const designs: DesignState[] = [];
  for (const name of new Set([...tree.keys(), ...head.keys()])) {
    const t = tree.get(name), h = head.get(name);
    const d: DesignState = { name, kind: String((t ?? h)!.entry.kind ?? '?'), ...(t ? { tree: t } : {}), ...(h ? { head: h } : {}), tested: !!t && !!tested[name]?.includes(t.hash) };
    const s = game?.match ? game.saved.find((x) => x.name === name) : undefined;
    if (s && h) {
      const o = s.origin;
      let same: boolean | null = null;
      if (o) {
        // The version saved, read from the commit it was saved at (pushed from here); failing that, its source's blob.
        if (!atCommit.has(o.commit)) atCommit.set(o.commit, tryRun(top, 'cat-file', '-e', `${o.commit}^{commit}`) !== null ? versions(reader(top, o.commit)) : new Map());
        const v = atCommit.get(o.commit)!.get(name);
        same = v ? v.hash === h.hash : h.entry.source === o.path && h.text !== null ? gitBlob(h.text) === o.blob : null;
      }
      d.saved = { same, ...(o ? { commit: o.commit } : {}) };
    } else if (game?.match && h) d.saved = { same: false };
    designs.push(d);
  }
  return { top, branch, unpushed, designs };
}

/** What `git hash-object` prints for a text. */
const gitBlob = (text: string): string => { const b = Buffer.from(text, 'utf8'); return createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex'); };

/** A design as it runs in play: "guard@1a2b3c4" or "guard v2". */
const named = (h: { design: string; version: string }): string => `${h.design}${h.version.startsWith('@') || !h.version ? h.version : ` ${h.version}`}`;
const OLDER = ' (older than saved)';

/** What a design's line in the status says is not in order; empty when nothing is. */
function designNotes(d: DesignState, match: boolean): string[] {
  const n: string[] = [];
  if (!d.tree) n.push('removed from orewar.json in the working tree, not committed');
  else if (!d.head) n.push('not committed');
  else if (d.tree.hash !== d.head.hash) n.push('changes not committed');
  if (match && d.saved && d.head) {
    if (d.saved.same === false) n.push(d.saved.commit ? `committed but not saved (saved: ${d.saved.commit.slice(0, 7)})` : 'committed but not saved');
  }
  if (d.tree && !d.tested) n.push('not tested or simulated as it is now');
  return n;
}

/** The names of this side's designs in play: the base program, its blueprints, and what bots in the field run. */
function inPlay(game: GameStatus): Set<string> {
  return new Set([...(game.base ? [game.base.design] : []), ...game.blueprints.map((b) => b.design), ...game.field.map((f) => f.design)]);
}

/** `orewar status` as text. `door` undefined: the game did not answer (not woken, or not reachable). */
export function statusText(s: LocalState, door: DoorStatus | undefined): string {
  const game = door?.game?.match ? door.game : undefined;
  const lines: string[] = [];
  lines.push(`On ${s.branch ? `branch ${s.branch}` : 'no branch'}: ${s.unpushed === null ? 'not pushed (git push -u origin HEAD)' : s.unpushed ? `${s.unpushed} commit${s.unpushed > 1 ? 's' : ''} not pushed` : 'all pushed'}.`);
  if (!s.designs.length) lines.push(`No designs: ${MANIFEST} cannot be read.`);
  else {
    lines.push('Designs:');
    const ok: string[] = [];
    for (const d of s.designs) {
      const n = designNotes(d, !!game);
      if (n.length) lines.push(`  ${d.name} (${d.kind}): ${n.join('; ')}`); else ok.push(d.name);
    }
    if (ok.length) lines.push(`  ${ok.join(', ')}: committed${game ? ', saved' : ''} and tested as they are`);
  }
  if (!game) {
    lines.push(door ? 'No match is in play in this turn: only your repository is shown.' : 'The game did not answer (you are not woken): only your repository is shown.');
    return lines.join('\n');
  }
  const held = (h: { design: string; version: string; older: boolean }) => `${named(h)}${h.older ? OLDER : ''}`;
  lines.push(`In play at tick ${game.tick}:`);
  lines.push(`  base program: ${game.base ? held(game.base) : 'none'}`);
  lines.push(`  blueprints: ${game.blueprints.map((b, i) => `${i} ${held(b)}`).join(', ') || 'none'}`);
  lines.push(`  bots: ${game.field.map((f) => `${f.count} ${held(f)}`).join(', ') || 'none'}`);
  return lines.join('\n');
}

/**
 * What end_turn should not leave as it is: designs committed but not saved, designs in play with changes not
 * committed, and a base, blueprint or bots on a version older than the one saved. Outside a match: changes to designs
 * not committed, and commits not pushed (the next match plays the branch as pushed). Empty when all is in order.
 */
export function endTurnProblems(s: LocalState, game: GameStatus | undefined): string[] {
  const p: string[] = [];
  if (!game?.match) {
    const dirty = s.designs.filter((d) => !d.tree || !d.head || d.tree.hash !== d.head.hash).map((d) => d.name);
    if (dirty.length) p.push(`${list(dirty)} ${dirty.length > 1 ? 'have' : 'has'} changes not committed`);
    if (s.unpushed) p.push(`${s.unpushed} commit${s.unpushed > 1 ? 's' : ''} on ${s.branch} not pushed`);
    else if (s.unpushed === null && s.branch) p.push(`${s.branch} is not pushed`);
    return p;
  }
  const playing = inPlay(game);
  const dirty = s.designs.filter((d) => playing.has(d.name) && d.tree && d.head && d.tree.hash !== d.head.hash).map((d) => d.name);
  if (dirty.length) p.push(`${list(dirty)} ${dirty.length > 1 ? 'are' : 'is'} in play with changes not committed`);
  const unsaved = s.designs.filter((d) => d.head && d.saved?.same === false).map((d) => d.name);
  if (unsaved.length) p.push(`${list(unsaved)} ${unsaved.length > 1 ? 'are' : 'is'} committed but not saved`);
  if (game.base?.older) p.push(`your base still runs ${named(game.base)}, older than saved`);
  const bp = game.blueprints.filter((b) => b.older);
  if (bp.length) p.push(`your base still builds ${list(bp.map(named))}, older than saved`);
  for (const f of game.field.filter((x) => x.older)) p.push(`${f.count} bot${f.count > 1 ? 's' : ''} run ${named(f)}, older than saved`);
  return p;
}

const list = (xs: string[]): string => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/**
 * The end_turn check: null to go ahead, or the message to print instead. The same problems in the same turn a second
 * time go ahead: the agent has read them and chosen to leave them.
 */
export function endTurnCheck(s: LocalState, door: DoorStatus): string | null {
  const p = endTurnProblems(s, door.game);
  const key = `${door.turn}\n${p.join('\n')}`;
  let before = '';
  try { before = (JSON.parse(readFileSync(join(s.top, REFUSED), 'utf8')) as { key?: string }).key ?? ''; } catch { /* none */ }
  if (!p.length || before === key) return null;
  try { writeState(s.top, REFUSED, { key }); } catch { /* it will refuse once more */ }
  const fix = door.game?.match ? 'Run save_design, set_base_program or reflash as needed' : 'Commit and push';
  return `Turn not ended: ${p.join('; ')}. ${fix}, or run orewar end_turn again to end it as it is.`;
}
