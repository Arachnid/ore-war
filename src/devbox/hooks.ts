// The default git hooks of a player's repository, and what they run (`orewar hook <name>`). They live in the
// repository at hooks/ (git config core.hooksPath hooks), versioned with the player's code: the agent's own, to change,
// replace or remove. Fast checks only, and only what can be refused without harm:
//   pre-commit  the designs and tests a commit changes must compile (orewar check, on what is staged)
//   pre-push    a push to main must hold designs that compile and were tested or simulated as they are
// The warning that a design changed since its last test or sim is not in pre-commit: agents read a commit's output
// with `| tail -1`, so a warning there goes unseen. `orewar status` and end_turn say it.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TEST_TARGET } from '../bench/testbench';
import { BOT_TARGET, compileProgram } from '../bot/compile';
import { MANIFEST } from '../harness/repo';
import { reader, repoTop, versions, wasTested } from './status';

type Out = (text: string) => void;

/** The hooks a repository starts with, by path. They do nothing where there is no `orewar` (outside a dev box). */
export const HOOK_FILES: Record<string, string> = {
  'hooks/pre-commit': `#!/bin/sh
# Ore Wars' default pre-commit hook. It is yours: change, replace or delete it (git config --unset core.hooksPath
# turns all of hooks/ off). It refuses a commit whose designs or tests do not compile, checking only those the commit
# changes. git commit --no-verify skips it.
command -v orewar >/dev/null 2>&1 || exit 0
exec orewar hook pre-commit
`,
  'hooks/pre-push': `#!/bin/sh
# Ore Wars' default pre-push hook. It is yours: change, replace or delete it. On a push to main it refuses designs and
# tests that do not compile, and designs changed since their last test or simulate_match, naming them. Other branches
# are not checked. git push --no-verify skips it.
command -v orewar >/dev/null 2>&1 || exit 0
exec orewar hook pre-push "$@"
`,
};

const ZERO = /^0+$/;
const git = (top: string, ...args: string[]): string => execFileSync('git', args, { cwd: top, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 << 20 });
const tryGit = (top: string, ...args: string[]): string | null => { try { return git(top, ...args); } catch { return null; } };

/** `orewar hook <name>`: exit 0 to let git go on, 1 to refuse. */
export async function runHook(args: string[], cwd: string, out: Out, stdin: () => string): Promise<number> {
  const top = repoTop(cwd);
  if (!top) { out('orewar hook: not in a git repository'); return 2; }
  if (args[0] === 'pre-commit') return preCommit(top, out);
  if (args[0] === 'pre-push') { let lines = ''; try { lines = stdin(); } catch { /* nothing pushed */ } return prePush(top, lines, out); }
  out('usage: orewar hook pre-commit | orewar hook pre-push (run by the hooks in hooks/)');
  return 2;
}

interface Program { name: string; path: string; test: boolean; text: string | null }

/** The designs and tests one version of the repository holds (`ref` a commit, ":" the index), with their sources. */
function programs(top: string, ref: string): Map<string, Program> {
  const read = ref === ':' ? (p: string) => tryGit(top, 'show', `:${p}`) : reader(top, ref);
  const out = new Map<string, Program>();
  for (const [name, v] of versions(read)) if (typeof v.entry.source === 'string') out.set(`design ${name}`, { name, path: v.entry.source, test: false, text: v.text });
  let tests: unknown;
  try { tests = (JSON.parse(read(MANIFEST) ?? 'null') as { tests?: unknown })?.tests; } catch { /* none */ }
  for (const t of Array.isArray(tests) ? tests : []) {
    if (t && typeof t.name === 'string' && typeof t.source === 'string') out.set(`test ${t.name}`, { name: t.name, path: t.source, test: true, text: read(t.source) });
  }
  return out;
}

/** The programs that do not compile, each with its first errors. */
async function failures(list: Program[]): Promise<string[]> {
  const bad: string[] = [];
  for (const p of list) {
    if (p.text === null) { bad.push(`${p.path} (${p.name}): missing`); continue; }
    const r = await compileProgram(p.text, p.test ? TEST_TARGET : BOT_TARGET);
    if (!r.ok) bad.push(`${p.path} (${p.name}) does not compile:\n${r.errors.replace(/\bbot\.ts\(/g, `${p.path}(`).trimEnd().split('\n').slice(0, 8).join('\n')}`);
  }
  return bad;
}

/** Changed between two versions: entries whose source or orewar.json entry differ, or that are new. */
function changed(now: Map<string, Program>, before: Map<string, Program> | null, beforeHashes: Map<string, string> | null, nowHashes: Map<string, string>): Program[] {
  return [...now].filter(([key, p]) => {
    if (!before) return true;
    const was = before.get(key);
    if (!was || was.text !== p.text || was.path !== p.path) return true;
    return !p.test && beforeHashes?.get(p.name) !== nowHashes.get(p.name);
  }).map(([, p]) => p);
}

/** pre-commit: what is staged, compiled. Quiet when it all compiles. */
export async function preCommit(top: string, out: Out): Promise<number> {
  const staged = new Set((tryGit(top, 'diff', '--cached', '--name-only', '--diff-filter=ACMR') ?? '').split('\n').filter(Boolean));
  if (!staged.size) return 0;
  const now = programs(top, ':');
  const head = tryGit(top, 'rev-parse', '-q', '--verify', 'HEAD') ? programs(top, 'HEAD') : null;
  const hashes = (ref: string) => new Map([...versions(ref === ':' ? (p) => tryGit(top, 'show', `:${p}`) : reader(top, ref))].map(([n, v]) => [n, v.hash]));
  const todo = changed(now, head, head && hashes('HEAD'), hashes(':')).filter((p) => staged.has(p.path) || staged.has(MANIFEST));
  const bad = await failures(todo);
  if (!bad.length) return 0;
  out(`${bad.join('\n')}\ncommit refused by hooks/pre-commit: ${bad.length} of the programs it changes ${bad.length > 1 ? 'do' : 'does'} not compile (orewar check shows why). Fix them, or git commit --no-verify to commit anyway.`);
  return 1;
}

/**
 * pre-push: for each ref pushed to main (lines `<local ref> <local sha> <remote ref> <remote sha>` on stdin), the
 * designs and tests changed since the remote's main must compile, and those designs must have been tested or played
 * in a practice match as they are at the commit pushed.
 */
export async function prePush(top: string, lines: string, out: Out): Promise<number> {
  const errors: string[] = [], broken = new Set<string>(), untried = new Set<string>();
  for (const line of lines.split('\n')) {
    const [, local, remoteRef, remote] = line.trim().split(/\s+/);
    if (remoteRef !== 'refs/heads/main' || !local || ZERO.test(local)) continue;
    const known = !!remote && !ZERO.test(remote) && tryGit(top, 'cat-file', '-e', `${remote}^{commit}`) !== null;
    const hashes = (ref: string) => new Map([...versions(reader(top, ref))].map(([n, v]) => [n, v.hash]));
    const nowHashes = hashes(local);
    const todo = changed(programs(top, local), known ? programs(top, remote) : null, known ? hashes(remote) : null, nowHashes);
    for (const p of todo) {
      const bad = await failures([p]);
      if (bad.length) { errors.push(...bad); broken.add(p.name); }
      else if (!p.test && !wasTested(top, p.name, nowHashes.get(p.name)!)) untried.add(p.name);
    }
  }
  if (!broken.size && !untried.size) return 0;
  const why = [...(broken.size ? [`${[...broken].join(', ')} ${broken.size > 1 ? 'do' : 'does'} not compile`] : []), ...(untried.size ? [`${[...untried].join(', ')} changed since ${untried.size > 1 ? 'their' : 'its'} last test or simulate_match`] : [])];
  out(`${errors.length ? `${errors.join('\n')}\n` : ''}push to main refused by hooks/pre-push: ${why.join('; ')}. Fix and test them first, or git push --no-verify to push anyway.`);
  return 1;
}

/** Writes the default hooks into `dir` (a working copy), executable. */
export function writeHooks(dir: string): void {
  for (const [path, text] of Object.entries(HOOK_FILES)) {
    mkdirSync(join(dir, 'hooks'), { recursive: true });
    writeFileSync(join(dir, path), text);
    chmodSync(join(dir, path), 0o755);
  }
}

/**
 * At a box's start: a repository that has never had hooks/ gets the defaults, committed on the branch checked out and
 * pushed, with core.hooksPath set. One that has hooks/ is left as it is, and so is one whose history once had it (the
 * agent removed them). `cloned`: the working copy was just cloned, so its git config is new: core.hooksPath is set
 * for a hooks/ that is there. Answers what it did, for the box's log.
 */
export function ensureHooks(dir: string, cloned = false): string {
  const hooksPath = tryGit(dir, 'config', '--get', 'core.hooksPath')?.trim();
  if (existsSync(join(dir, 'hooks'))) {
    if (cloned && !hooksPath) { git(dir, 'config', 'core.hooksPath', 'hooks'); return 'hooks/ is there: core.hooksPath set'; }
    return 'hooks/ is there: left as it is';
  }
  if (tryGit(dir, 'log', '-1', '--format=%H', 'HEAD', '--', 'hooks')?.trim()) return 'hooks/ was removed: left so';
  writeHooks(dir);
  git(dir, 'add', 'hooks');
  git(dir, 'commit', '-q', '--no-verify', '-m', 'Default git hooks (hooks/): yours to change or remove');
  git(dir, 'config', 'core.hooksPath', 'hooks');
  tryGit(dir, 'push', '-q', '--no-verify', 'origin', 'HEAD');
  return 'wrote the default hooks in hooks/';
}
