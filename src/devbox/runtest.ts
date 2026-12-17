// `orewar run_test` in a dev box: a test program run here, on the box's own CPU, against the designs as the working
// tree has them. It used to be a game command that ran "against your saved designs": to test a changed or
// instrumented bot an agent had to edit, commit, push and save_design first (MiniMax M4 spent a 20-call wake-up on
// that; others never tested), and its output was cut at the game's answer limit. Here nothing is saved or cut: the
// whole output is printed and also written to a file, and there is no limit on runs.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { runTest } from '../bench/testbench';
import { HARNESS, type Rules } from '../config';
import type { ToolDef } from '../harness/adapters/types';
import { Library } from '../harness/library';
import { MANIFEST, prepFromRepo } from '../harness/repo';
import { topOf, tree, workingTree } from './simulate';
import { recordTested, treeHashes } from './status';

type Out = (text: string) => void;

/** run_test as the box runs it. */
export function localRunTestDef(): ToolDef {
  return {
    name: 'run_test',
    description: 'Run a test program (exporting run(): void) here in your dev box, from your working tree: the test and the designs it names are compiled from orewar.json and their source files as they are now, uncommitted changes included, so there is no need to commit or save_design first. ' +
      `A test is a unit test in a private world you build (terrain, bases, bots with the charge, cargo and hit points you choose; up to ${HARNESS.test.ticks.toLocaleString('en-GB')} ticks and ${HARNESS.test.units} units; no wake-ups, no opponent) and takes about a second; simulate_match plays a whole practice match, which takes 10 to 50 s. ` +
      'Costs no ore and no game command, with no limit on runs. The whole output is printed, and also written to a file named on the last line. The test API is in orewar-test.d.ts.',
    schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'a test in orewar.json, or the path of a .ts file (may be given as a bare word first)' },
        source: { type: 'string', description: 'the test\'s text, when it is in no file' },
      },
    },
  };
}

interface Manifest { designs?: { name?: unknown }[]; tests?: { name?: unknown; source?: unknown }[] }

/** The test to run: its name and text, or what is wrong. */
function testSource(input: Record<string, unknown>, top: string, cwd: string, m: Manifest | null): { name: string; source: string; path: string } | string {
  const listed = (m?.tests ?? []).filter((t) => typeof t?.name === 'string' && typeof t.source === 'string') as { name: string; source: string }[];
  const which = `Tests in ${MANIFEST}: ${listed.map((t) => t.name).join(', ') || 'none'}.`;
  const file = (path: string): string | null => { const f = resolve(cwd, path); return /\.ts$/.test(path) && existsSync(f) ? readFileSync(f, 'utf8') : null; };
  const name = typeof input.name === 'string' ? input.name.trim() : undefined;
  if (typeof input.source === 'string' && input.source.trim()) {
    // A path of a .ts file (models passed `run_test --source test.ts`, MiMo and Kimi, 2026-12-15), or the text itself.
    const path = input.source.trim(), text = /^[^\n]+\.ts$/.test(path) ? file(path) : null;
    return { name: name || (text !== null ? basename(path, '.ts') : 'test'), source: text ?? input.source, path: text !== null ? path : 'test.ts' };
  }
  if (!name) return `name a test: orewar run_test <test or file.ts>. ${which}`;
  const t = listed.find((x) => x.name === name);
  if (t) {
    const f = join(top, t.source);
    return existsSync(f) ? { name, source: readFileSync(f, 'utf8'), path: t.source } : `test "${name}": ${t.source} is not in your working tree`;
  }
  const text = file(name);
  return text !== null ? { name: basename(name, '.ts'), source: text, path: name } : `no test "${name}" in ${MANIFEST}, and no file ${name}. ${which}`;
}

/** Quoted words in a test: the designs it can name. */
const quoted = (source: string): Set<string> => new Set([...source.matchAll(/["'`]([A-Za-z][\w-]{0,23})["'`]/g)].map((x) => x[1]));

/**
 * Runs one test on the working tree around `cwd`, by `rules` (the match's, from the game; undefined: the standard
 * rules). Writes the output under `dir` too. Exit 0 passed, 1 failed or not run (the text says why).
 */
export async function runTestHere(input: Record<string, unknown>, cwd: string, out: Out, rules: Partial<Rules> | undefined, dir = join(tmpdir(), 'orewar')): Promise<number> {
  const began = Date.now();
  const top = topOf(cwd);
  // The designs as they are when the test begins, for `orewar status`: an edit made while it runs was not tried.
  const hashes = treeHashes(top);
  let m: Manifest | null = null;
  try { m = JSON.parse(readFileSync(join(top, MANIFEST), 'utf8')) as Manifest; } catch { /* a test from a file still runs, with no designs */ }
  const t = testSource(input, top, cwd, m);
  if (typeof t === 'string') { out(`not run: ${t}`); return 1; }

  // Only the designs the test names are compiled: compiling every design would take seconds on the box's one CPU.
  const lines: string[] = [];
  const lib = new Library();
  const order: string[] = [];
  if (m) {
    let prep;
    try { prep = await prepFromRepo(workingTree(top), 'test'); } catch (e) {
      out(`not run: your setup cannot be used: ${tree((e as Error).message.replace(/^prep file: /, ''))}`);
      return 1;
    }
    const named = quoted(t.source);
    for (const d of prep.designs) {
      order.push(d.name);
      if (!named.has(d.name)) continue;
      const r = await lib.save(d.name, d.kind, d.parts, d.source, d.kind === 'bot' ? d.look : undefined, undefined, d.kind === 'base' ? d.slots : undefined);
      const path = d.origin?.path ?? 'bot.ts';
      if (!r.ok) lines.push(`design "${d.name}" does not compile, so this test cannot use it:\n${r.error.replace(/\bbot\.ts\(/g, `${path}(`).trimEnd()}`);
    }
  }
  const r = await runTest(t.source, [...lib.designs.values()], { rules, maxOutput: Infinity, maxFailures: Infinity, names: order });
  // Passed or not, the designs it ran have been tried as they are.
  if (lib.designs.size) recordTested(top, [...lib.designs.keys()], hashes);
  const secs = ((Date.now() - began) / 1000).toFixed(1);
  if (r.error && !r.output.length && !r.failures.length && !lines.length) lines.push(`test did not run.\n${r.error.replace(/\bbot\.ts\(/g, `${t.path}(`)}`);
  else {
    lines.push(...r.output, ...r.failures.map((f) => `failed: ${f}`), ...(r.error ? [`error: ${r.error}`] : []));
  }
  const verdict = r.passed ? 'PASSED' : r.failures.length ? `FAILED: ${r.failures.length} failed check${r.failures.length === 1 ? '' : 's'}${r.error ? ', and an error' : ''}` : 'FAILED';
  const head = `Test "${t.name}", run here from your working tree in ${secs} s${rules ? '' : ' (the game could not be asked for this match\'s rules: standard rules)'}.`;
  let saved = '';
  try {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `test-${t.name.replace(/[^\w-]/g, '_')}-${Date.now()}.txt`);
    writeFileSync(file, [head, ...lines, verdict, ''].join('\n'));
    saved = ` Whole output also in ${file}`;
  } catch (e) { saved = ` (the output could not be written to a file: ${(e as Error).message})`; }
  out([head, ...lines, `${verdict}.${saved}`].join('\n'));
  return r.passed ? 0 : 1;
}
