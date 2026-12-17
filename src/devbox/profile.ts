// `orewar profile`: a practice match or a test, played here as `orewar simulate_match` and `orewar run_test` play
// them, with each design's steps counted by the source line they were spent on (src/bot/profile.ts). Agents guessed
// their code's cost by hand (MiniMax M4, match v75r, spent four long reasoning blocks on it); this measures it.
//
// A command of its own rather than a --profile flag: one word to remember, it can profile a test or a match with the
// same output, and the match report and test output it would otherwise print are long and beside the point (its
// first line, or the test's verdict, is kept).
import { BOT_TARGET, compileProgram } from '../bot/compile';
import { PROFILE_KEY, prepareProfiling, profileJson, profileText, startProfiling, type DesignProfile, type ProfileTarget } from '../bot/profile';
import type { Rules } from '../config';
import { prepFromRepo } from '../harness/repo';
import { parseArgs } from './orewar';
import { runTestHere } from './runtest';
import { localSimulateDef, simulateHere, topOf, tree, workingTree } from './simulate';

type Out = (text: string) => void;

export const PROFILE_HELP = [
  'orewar profile [design,...] [--test <test>] [--json] [simulate_match arguments: --opponent, --seed, --ticks, ...]',
  '',
  'Count where your designs spend their steps, line by line: plays a practice match (as orewar simulate_match does,',
  'with the same arguments) or, with --test, runs a test (as orewar run_test does), from your working tree, and prints',
  'each design\'s steps per run (mean, p95, max, against its budget) and its busiest lines. Library code and host',
  'calls such as pathDir count to the line that called them. Steps and play are exactly as without profiling; it',
  'runs a little slower. Default: every design in orewar.json that ran. --json prints every line, for scripts.',
].join('\n');

/**
 * Runs `orewar profile <args>` on the working tree around `cwd`. `rules` asks the game for the match's rules
 * (undefined: standard rules). Exit 0 profiled, 1 not run, 2 bad arguments.
 */
export async function profileHere(args: string[], cwd: string, out: Out, rules: () => Promise<Partial<Rules> | undefined>, pictures?: string): Promise<number> {
  if (args.includes('--help')) { out(PROFILE_HELP); return 0; }
  const rest = [...args];
  const take = (flag: string, valued: boolean): string | true | undefined => {
    const i = rest.findIndex((a) => a === flag || a.startsWith(flag + '='));
    if (i < 0) return undefined;
    const [a] = rest.splice(i, 1);
    if (!valued) return true;
    if (a.includes('=')) return a.slice(a.indexOf('=') + 1);
    return rest.splice(i, 1)[0];
  };
  const json = take('--json', false) === true;
  const test = take('--test', true);
  const named = rest[0] && !rest[0].startsWith('--') ? rest.shift()!.split(',').map((s) => s.trim()).filter(Boolean) : [];
  if (test === '' || (test !== undefined && typeof test !== 'string')) { out(`--test needs a test name or file\n${PROFILE_HELP.split('\n')[0]}`); return 2; }
  let simArgs: Record<string, unknown> = {};
  if (test === undefined) {
    const schema = localSimulateDef().schema as { properties?: Record<string, unknown> };
    try { simArgs = parseArgs(rest, schema as never); } catch (e) { out(`${(e as Error).message}\n${PROFILE_HELP.split('\n')[0]}`); return 2; }
    const odd = Object.keys(simArgs).filter((k) => !(k in (schema.properties ?? {})));
    if (odd.length) { out(`simulate_match takes no ${odd.map((k) => `--${k}`).join(', ')} (orewar help simulate_match)\n${PROFILE_HELP.split('\n')[0]}`); return 2; }
  } else if (rest.length) { out(`with --test, only designs and --json are taken; not: ${rest.join(' ')}`); return 2; }

  // Kept before anything compiles, so that the profiled builds need no second compile.
  prepareProfiling();
  const top = topOf(cwd);
  let prep;
  try { prep = await prepFromRepo(workingTree(top), test === undefined ? 'practice' : 'test'); } catch (e) {
    out(`not run: your setup cannot be used: ${tree((e as Error).message.replace(/^prep file: /, ''))}`);
    return 1;
  }
  const unknown = named.filter((n) => !prep.designs.some((d) => d.name === n));
  if (unknown.length) { out(`no design ${unknown.map((n) => `"${n}"`).join(', ')} in orewar.json. Designs: ${prep.designs.map((d) => d.name).join(', ')}.`); return 2; }
  const targets: ProfileTarget[] = [];
  const broken: string[] = [];
  for (const d of prep.designs) {
    if (named.length && !named.includes(d.name)) continue;
    const c = await compileProgram(d.source, BOT_TARGET);
    if (c.ok) targets.push({ name: d.name, source: d.source, file: d.origin?.path, wasm: c.wasm });
    else broken.push(d.name);
  }

  // In a match only your side is counted: the opponent may play the same designs (mirror, or the examples).
  const p = await startProfiling(targets, test === undefined ? 0 : undefined);
  const said: string[] = [];
  let code: number, found: DesignProfile[] = [];
  try {
    const r = await rules();
    code = test === undefined ? await simulateHere(simArgs, cwd, (t) => said.push(t), r) : await runTestHere({ name: test }, cwd, (t) => said.push(t), r, pictures);
  } finally { found = p.stop(); }
  const text = said.join('\n');
  const ran = found.filter((f) => f.steps.length);
  if (code !== 0 && !ran.length) { out(text); return 1; }
  // The run's own first line (a match) or last (a test's verdict, and where its whole output is).
  const lines = text.split('\n');
  const head = test === undefined ? lines[0] : lines.at(-1)!;
  const idle = found.filter((f) => !f.steps.length).map((f) => f.name), unmade = [...broken, ...p.missing];
  if (json) {
    out(JSON.stringify({ run: head, designs: ran.map(profileJson), neverRan: idle, notProfiled: unmade }));
    return 0;
  }
  out([
    head,
    PROFILE_KEY,
    ...ran.map((f) => profileText(f, ran.length === 1 ? 20 : ran.length === 2 ? 10 : 6)),
    ...(idle.length ? [`Never ran: ${idle.join(', ')}.`] : []),
    ...(unmade.length ? [`Not profiled (does not compile here): ${unmade.join(', ')}.`] : []),
  ].join('\n'));
  return 0;
}
