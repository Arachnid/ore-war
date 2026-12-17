// `orewar simulate_match` in a dev box: a whole practice match played here, on the box's own CPU, with the game's own
// simulator and compiler, on the setup as the working tree has it. It used to be a game command, played on the match
// runner from a pushed commit and rationed (12 runs a match, 12 in the debrief), so models committed and pushed
// half-finished work to try it and saved runs they would have learned from. A whole match takes 10 to 50 s on a dev box
// (one CPU; median 10.6 s, p90 22 s in real matches, where "about a second" had been guessed from a fast machine); the
// runs are paid for in the match's time budget, like everything else the agent does while it is awake (Nick,
// 2026-12-15: "give the VM a compiler and the ability to run simulations locally").
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Rules } from '../config';
import { Library } from '../harness/library';
import { prepFromRepo, type RepoSnapshot } from '../harness/repo';
import { playPractice, ToolExecutor } from '../harness/tools';
import type { ToolDef } from '../harness/adapters/types';
import type { SimReport } from '../harness/simulate';
import { boxText, saveSim, simSummary, type SavedSim, type SimSetup } from './sims';

type Out = (text: string) => void;

/** What a working tree is called in the messages repo.ts writes about a commit (it cuts a commit id to 12). */
const TREE = 'working tree';

/** The game's simulate_match, as the box runs it: the same arguments, a description for here, and --full. */
export function localSimulateDef(): ToolDef {
  const d = new ToolExecutor(new Library()).defs().find((t) => t.name === 'simulate_match')!;
  const args = d.description.slice(Math.max(0, d.description.indexOf('updates_every:')));
  const schema = d.schema as { properties: Record<string, unknown> };
  return {
    ...d,
    description: 'Play a whole practice match here in your dev box, with nobody awake, and read what happened: your setup as your working tree has it (orewar.json and the source files it names, uncommitted changes included, so there is no need to commit to try a change) against an opponent\'s, on a random practice map (each seed is a different map, made the way match maps are; none is a map you will play on), from tick 0 to the end. base, blueprints and opponent_base name designs in your orewar.json; left out, your setup is its "base" and "blueprints". Costs no ore and no game command, and there is no limit on runs: a whole match takes 10 to 50 seconds of real time, which your match\'s time budget pays while you are awake, and the answer costs the tokens it takes to read. Your box has one CPU and 6 GB: runs side by side finish no sooner than one after another, so play them one at a time. ' +
      'The answer is short: the result, both sides over time, your fleet by design (shots landed and why the others missed), your programs\' trouble by source line and the most steps they used, and the biggest events. Every match is saved (the last 50), and `orewar sim` asks it more without playing it again: events, one unit\'s life tick by tick, the wake-up report at any tick, the map (orewar help sim). --full prints the whole match as your wake-up reports would have shown it (up to about 60,000 characters). ' + args,
    schema: { ...d.schema, properties: { ...schema.properties, full: { type: 'boolean', description: 'print the whole report, every turn update, instead of the short answer' } } },
  };
}

/** A repository's working tree, read as repo.ts reads a commit. */
export function workingTree(top: string): RepoSnapshot {
  return { commit: TREE, read: async (path) => { const f = join(top, path); return existsSync(f) ? readFileSync(f, 'utf8') : null; } };
}

/** The top of the repository around `cwd`, or `cwd` itself outside one. */
export function topOf(cwd: string): string {
  try { return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() || cwd; } catch { return cwd; }
}

/** repo.ts speaks of "commit <id>": here that is the working tree. */
export const tree = (msg: string): string => msg.replace(/(?:in|at) commit working tree/g, 'in your working tree').replace(/ at working tree/g, ' in your working tree').replace(/commit working tree/g, 'your working tree');

/**
 * Plays one practice match on the working tree around `cwd`, by `rules` (the match's, from the game; undefined: the
 * standard rules). Exit 0 played, 1 not played (the text says why).
 */
export async function simulateHere(input: Record<string, unknown>, cwd: string, out: Out, rules: Partial<Rules> | undefined): Promise<number> {
  const began = Date.now();
  const top = topOf(cwd);
  let lib: Library;
  try { lib = await Library.fromFile(await prepFromRepo(workingTree(top), 'practice')); } catch (e) {
    out(`not played: your setup cannot be used: ${tree((e as Error).message.replace(/^prep file: /, ''))}`);
    return 1;
  }
  const { commit: _commit, full, ...a } = input;
  const r = await playPractice(a, lib, rules ? { rules } : {}, () => Library.withExamples(), true);
  if ('error' in r) { out(r.error); return 1; }
  const secs = (Date.now() - began) / 1000;
  const head = `Practice match ${r.against}, played here from your working tree in ${secs.toFixed(1)} s${rules ? '' : ' (the game could not be asked for this match\'s rules: standard rules)'}.`;
  const sim: Omit<SavedSim, 'name'> = { when: Date.now(), secs, against: r.against, args: a, setup: setupOf(top, lib), result: withoutUpdates(r.report), reports: r.report.kept!.reports, replay: r.report.kept!.replay };
  let name: string | undefined, saveError = '';
  try { name = saveSim(top, sim); } catch (e) { saveError = `(not saved: ${(e as Error).message})`; }
  if (full || !name) out(`${head}\n${boxText(r.text)}${name ? `\nSaved as sim ${name}: \`orewar sim\` asks it more (orewar help sim).` : `\n${saveError}`}`);
  else out(`${head}\n${simSummary({ ...sim, name })}`);
  return 0;
}

/** A report without its turn updates or kept record: what a saved match keeps of it. */
const withoutUpdates = (r: SimReport): SavedSim['result'] => { const { updates: _u, kept: _k, ...rest } = r; return rest; };

/** What a practice match played: the commit and whether the tree had changes, and each design's file and blob hash. */
export function setupOf(top: string, lib: Library): SimSetup {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: top, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  let head: string | undefined, dirty: boolean | undefined;
  try { head = git('rev-parse', 'HEAD'); dirty = git('status', '--porcelain').length > 0; } catch { /* not a repository, or no commit yet */ }
  return {
    ...(head ? { head, dirty } : {}), base: lib.baseProgram, blueprints: [...lib.blueprints],
    designs: [...lib.designs.values()].map((d) => ({ name: d.name, kind: d.kind, ...(d.origin ? { file: d.origin.path, blob: d.origin.blob } : {}) })),
  };
}
