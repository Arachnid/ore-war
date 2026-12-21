// `orewar`: the game's commands at a shell prompt, for an agent working in its dev box. Every command is one of the
// game tools (src/harness/tools.ts), listed by the game itself, so this file never needs to change when they do.
//
//   orewar help [command]                 what there is, or one command's arguments (also orewar <command> --help)
//   orewar rules [api]                    the rules of the game, as given at the first wake-up (or only the API part)
//   orewar check [design|test|file ...]   compile programs as the game does, locally and free (default: all in orewar.json)
//   orewar simulate_match [--arg ...]     a whole practice match, played here from the working tree (src/devbox/simulate.ts)
//   orewar sim <query> [--match]          a saved practice match, or the real one in the debrief (src/devbox/sims.ts)
//   orewar run_test <test|file.ts>        a test program, run here from the working tree (src/devbox/runtest.ts)
//   orewar status                         your designs in the working tree, the branch, the game's library and in play
//   orewar hook <pre-commit|pre-push>     what the default git hooks in hooks/ run (src/devbox/hooks.ts)
//   orewar profile [design] [--test t]    a match or test, with steps counted by source line (src/devbox/profile.ts)
//   orewar examples [name]                the example designs' source (kept out of the rules to save tokens)
//   orewar <command> [--arg value ...]    run one; a value is read as JSON where the argument is not text, and a
//                                         --source that is the path of a .ts file is read from the file
//   orewar <command> '<json object>'      the same, with every argument at once
//
// OREWAR_GAME_URL (default http://game.internal) and OREWAR_TOKEN say where the game is and which faction this is.
// A team playing from its own machine sets neither: its game is the match of the challenge it is in, which the kit
// remembers, and it has commands of its own (challenge, accept, wait, ping, leave: src/devbox/kit.ts).
// Exit status: 0 done, 1 the game refused the command (the text says why), 2 no command was run.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEST_TARGET } from '../bench/testbench';
import { BOT_TARGET, compileProgram } from '../bot/compile';
import type { Parts } from '../config';
import type { ToolDef } from '../harness/adapters/types';
import { mergeManifest, savedLine, type RepoFile } from '../harness/captured';
import { EXAMPLES } from '../harness/examples';
import { baseChecks, botChecks } from '../harness/lint';
import { checkPath, MANIFEST } from '../harness/repo';
import { setupRulebook } from '../harness/prompt';
import { KIT_COMMANDS, KIT_HELP, doorOf, flags, kit, loadAccount, loadTeam, type KitEnv } from './kit';
import { gitCredential, pushToMatch } from './team-git';
import { PLAY_HELP, play } from './play';
import { createInterface } from 'node:readline/promises';
import { KIT_HEADER } from '../server/api';
import { AGENT_VERSION } from '../harness/releases';
import { PROFILE_HELP, profileHere } from './profile';
import { localRunTestDef, runTestHere } from './runtest';
import { localSimulateDef, simulateHere, topOf } from './simulate';
import { SIM_HELP, simCommand } from './sims';
import { runHook } from './hooks';
import { endTurnCheck, localState, statusText, type DoorStatus } from './status';

type Out = (text: string) => void;
interface Env extends KitEnv { OREWAR_GAME_URL?: string; OREWAR_TOKEN?: string; OREWAR_BRANCH?: string; OREWAR_PICTURES?: string }
interface SchemaProp { type?: string | string[]; description?: string; enum?: unknown[]; items?: { type?: string } }
interface Schema { properties?: Record<string, SchemaProp>; required?: string[] }

const USAGE = 'usage: orewar help [command] | orewar rules [api] | orewar examples [name] | orewar check [design|test|file ...] | orewar status | orewar simulate_match [--arg value ...] | orewar sim <query> | orewar run_test <test|file.ts> | orewar profile [design] [--test <test>] | orewar <command> [--arg value ...] | orewar <command> \'{"arg": value}\'';

/** `note`: progress while a command holds (`orewar wait`), apart from its answer. `stdin`: what a git hook is given. */
export async function orewar(argv: string[], env: Env, out: Out, cwd = process.cwd(), note: Out = () => {}, stdin: () => string = () => readFileSync(0, 'utf8')): Promise<number> {
  // In a dev box the game's address is set. Anywhere else this is a team's kit, and its game is its challenge's match.
  const inBox = !!env.OREWAR_GAME_URL || !!env.OREWAR_TOKEN, team = inBox ? null : loadTeam(env);
  const base = (env.OREWAR_GAME_URL || (team ? doorOf(team) : 'http://game.internal')).replace(/\/$/, '');
  // A team's kit says which release it was built at, so a site that has moved on can say what changed (cloud/src/kit-version.ts).
  const headers = { authorization: `Bearer ${env.OREWAR_TOKEN || team?.token || ''}`, 'content-type': 'application/json', ...(team ? { [KIT_HEADER]: String(AGENT_VERSION) } : {}) };
  const request = async (path: string, body?: unknown): Promise<{ status: number; json: { text?: string; isError?: boolean; tools?: ToolDef[]; png?: string; files?: RepoFile[] } }> => {
    const res = await fetch(base + path, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: res.status, json: (await res.json().catch(() => ({ text: `the game answered ${res.status}`, isError: true }))) as never };
  };

  const [cmd, ...rest] = argv;
  // Asked by git, not by a person: the password to the team's repository (src/devbox/team-git.ts).
  if (!inBox && cmd === 'git-credential') { const answer = gitCredential(rest[0], stdin(), loadAccount(env)); if (answer) out(answer); return 0; }
  if (!inBox && cmd && KIT_COMMANDS.has(cmd)) return kit(cmd, rest, env, out, cwd, { note });
  if (!inBox && cmd === 'play') {
    if (env.OREWAR_PLAY) { out('not run: `orewar play` is running you already.'); return 2; }
    if (rest.includes('--help')) { out(PLAY_HELP); return 0; }
    return playHere(rest, env, out, cwd, note);
  }
  if (!inBox && (cmd === 'help' || cmd === '--help') && rest[0] === 'play') { out(PLAY_HELP); return 0; }
  const LOCAL = inBox ? LOCAL_COMMANDS : `${LOCAL_COMMANDS}\n\n${KIT_HELP}`;
  if (cmd === 'examples') return examples(rest[0], out);
  if (cmd === 'check') return check(rest, cwd, out);
  if (cmd === 'hook') return runHook(rest, cwd, out, stdin);
  // What GET /status answers, or undefined when the game does not (not woken, or not reachable). Asked quickly: it
  // comes before end_turn, which must not wait.
  const doorStatus = async (): Promise<DoorStatus | undefined> => {
    try { const r = await request('/status'); return r.status === 200 ? (r.json as unknown as DoorStatus) : undefined; } catch { return undefined; }
  };
  if (cmd === 'status') {
    const door = await doorStatus();
    const s = localState(cwd, door?.game);
    if (!s) { out(`${cwd} is not in your repository: cd to it (/work) first`); return 2; }
    out(statusText(s, door));
    return 0;
  }
  // Saved practice matches, and in the debrief the real one (--match, asked of the game): src/devbox/sims.ts.
  if ((cmd === 'help' || cmd === '--help') && rest[0] === 'sim') { out(SIM_HELP); return 0; }
  if (cmd === 'sim') {
    return simCommand(rest, topOf(cwd), out, async (name, input) => {
      try { const r = await request('/call', { name, input }); return { text: r.json.text ?? '', isError: !!r.json.isError || r.status !== 200 }; }
      catch (e) { return { text: `cannot reach the game at ${base}: ${(e as Error).message}`, isError: true }; }
    });
  }
  if (cmd === 'profile' || ((cmd === 'help' || cmd === '--help') && rest[0] === 'profile')) {
    if (cmd !== 'profile') { out(PROFILE_HELP); return 0; }
    return profileHere(rest, cwd, out, async () => { try { const r = await request('/practice'); return r.status === 200 ? (r.json as { rules?: Record<string, unknown> }).rules ?? {} : undefined; } catch { return undefined; } }, env.OREWAR_PICTURES);
  }
  // Practice matches and tests are played here, in the box, from the working tree: not game commands.
  const local = localDef(cmd === 'help' || cmd === '--help' ? rest[0] : cmd);
  if (local) {
    if (cmd !== local.name || rest.includes('--help')) { out(helpFor(local)); return 0; }
    let input: Record<string, unknown>;
    // run_test takes its test as a bare word first: `orewar run_test hauls` or `orewar run_test test.ts`.
    const bare = cmd === 'run_test' && rest[0] && !rest[0].startsWith('--') && !rest[0].trimStart().startsWith('{') ? rest[0] : undefined;
    try { input = parseArgs(bare ? rest.slice(1) : rest, local.schema as Schema); } catch (e) { out(`${(e as Error).message}\n${USAGE}`); return 2; }
    if (bare) input.name = bare;
    // By the match's rules where the game can say, as its own practice matches are played.
    let rules: Record<string, unknown> | undefined;
    try { const r = await request('/practice'); if (r.status === 200) rules = (r.json as { rules?: Record<string, unknown> }).rules ?? {}; } catch { /* the game is not there: standard rules */ }
    return cmd === 'run_test' ? runTestHere(input, cwd, out, rules, env.OREWAR_PICTURES) : simulateHere(input, cwd, out, rules);
  }
  if (cmd === 'rules') {
    // A team has the rules in its kit, before its match and without one: the match's own once it has begun.
    if (!inBox) {
      let text = '';
      try { const r = await request('/rules'); if (r.status === 200) text = r.json.text ?? ''; } catch { /* no game to ask: the kit's */ }
      text ||= setupRulebook();
      out(rest[0] === 'api' ? apiPart(text) : text);
      return 0;
    }
    try {
      const r = await request('/rules');
      out(rest[0] === 'api' && r.status === 200 ? apiPart(r.json.text ?? '') : r.json.text ?? '');
      return r.status === 200 ? 0 : 2;
    } catch (e) { out(`cannot reach the game at ${base}: ${(e as Error).message}`); return 2; }
  }
  let defs: ToolDef[];
  const helpAsked = !cmd || ((cmd === 'help' || cmd === '--help') && !rest[0]);
  try {
    const r = await request('/tools');
    if (r.status !== 200) { out(`${helpAsked ? `${LOCAL}\n\n` : ''}${r.json.text ?? `the game answered ${r.status}`}`); return 2; }
    defs = r.json.tools ?? [];
  } catch (e) { out(`${helpAsked ? `${LOCAL}\n\n` : ''}cannot reach the game at ${base}: ${(e as Error).message}`); return 2; }

  // `orewar <command> --help` is `orewar help <command>`: it runs nothing.
  const asked = cmd && cmd !== 'help' && cmd !== '--help' && rest.includes('--help');
  if (!cmd || cmd === 'help' || cmd === '--help' || asked) {
    const name = asked ? cmd : cmd ? rest[0] : undefined;
    if (!name) {
      if (!defs.length) { out(`${LOCAL}\n\nNo game commands yet: they are listed once you have been woken.`); return 0; }
      out([USAGE, '', LOCAL, '', 'Game commands (only while you are woken):', ...defs.map((d) => `  ${d.name.padEnd(18)} ${firstSentence(d.description)}`)].join('\n'));
      return 0;
    }
    const d = defs.find((t) => t.name === name);
    if (!d) { out(`no command "${name}". Commands: ${defs.map((t) => t.name).join(', ')}`); return 2; }
    out(helpFor(d));
    return 0;
  }

  const def = defs.find((t) => t.name === cmd);
  let input: Record<string, unknown>;
  try { input = parseArgs(rest, (def?.schema ?? {}) as Schema); } catch (e) { out(`${(e as Error).message}\n${USAGE}`); return 2; }
  // A source given as the path of a .ts file is read from it: models passed `run_test --source test.ts` (MiMo, Kimi,
  // 2026-12-15), and a program's text is awkward to quote at a shell prompt.
  if (typeof input.source === 'string' && /^[^\n]+\.ts$/.test(input.source.trim()) && existsSync(resolve(cwd, input.source.trim()))) {
    try { input.source = readFileSync(resolve(cwd, input.source.trim()), 'utf8'); } catch (e) { out(`not run: ${input.source} could not be read: ${(e as Error).message}`); return 2; }
  }
  // A command that reads your repository at a commit (save_design, when designs come from the repository) is given
  // your branch head, once what it reads is committed and pushed.
  if ((def?.schema as Schema | undefined)?.properties?.commit && input.commit === undefined) {
    const account = team ? loadAccount(env) : null;
    if (team && account?.site !== team.site) { out(`not run: you are not signed in to ${team.site} on this machine, so your commit cannot be pushed: \`orewar login --site ${team.site}\``); return 2; }
    try { input.commit = pushedHead(cwd, typeof input.name === 'string' ? input.name : null, env.OREWAR_BRANCH, !!team); if (team && account) await pushToMatch(cwd, account, team.code, String(input.commit)); }
    catch (e) { out(`not run: ${(e as Error).message}`); return 2; }
  }
  // end_turn first checks that what is in play is what the agent meant (src/devbox/status.ts), and refuses once if not.
  if (cmd === 'end_turn') {
    const door = await doorStatus();
    const s = door && localState(cwd, door.game);
    const stop = s ? endTurnCheck(s, door) : null;
    if (stop) { out(stop); return 1; }
  }
  let r;
  try { r = await request('/call', { name: cmd, input }); } catch (e) { out(`cannot reach the game at ${base}: ${(e as Error).message}`); return 2; }
  // A picture (a look's preview) is written to a file for the agent to open: it cannot be printed. Said before the
  // answer, whose last line is its result (an agent may read only the end, with | tail).
  if (typeof r.json.png === 'string' && r.json.png) {
    try {
      const dir = env.OREWAR_PICTURES || join(tmpdir(), 'orewar');
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${cmd}-${typeof input.name === 'string' ? input.name.replace(/[^\w-]/g, '_') + '-' : ''}${Date.now()}.png`);
      writeFileSync(file, Buffer.from(r.json.png, 'base64'));
      out(`Picture: ${file} (open it to see the look)`);
    } catch (e) { out(`(a picture came back but could not be saved: ${(e as Error).message})`); }
  }
  out(r.json.text ?? '');
  // Files for the repository (designs read off a wreck): written into the working tree, not committed.
  if (Array.isArray(r.json.files) && r.json.files.length) {
    try { out(savedLine(writeRepoFiles(cwd, r.json.files))); } catch (e) { out(`(files came back but could not be saved: ${(e as Error).message})`); }
  }
  if (r.status !== 200) return 2;
  return r.json.isError ? 1 : 0;
}

/** A command that looks like a game command but runs here, by name. */
const localDef = (name: string | undefined): ToolDef | undefined => (name === 'simulate_match' ? localSimulateDef() : name === 'run_test' ? localRunTestDef() : undefined);

/** What `orewar help` says of the commands that need no game. */
const LOCAL_COMMANDS = [
  'Local commands (free, at any time):',
  '  rules [api]        the rules of the game; `rules api` only the bot API, its constants and helpers, and the test API',
  '  examples [name]    the example designs, or one example\'s source',
  '  check [name ...]   compile your programs as the game does (default: every design and test in orewar.json)',
  '  simulate_match     play a whole practice match here, from your working tree, as often as you like; --for 3m a batch, --compare <ref> against a commit (orewar help simulate_match)',
  '  sim <query>        ask a saved practice match more: events, a unit\'s life, a report, the map; in your debrief, --match asks the real match (orewar help sim)',
  '  run_test <test>    run a test program here, from your working tree, as often as you like (orewar help run_test)',
  '  status             your branch, and each design: committed, saved, tested since its last change, and the version in play',
  '  profile [design]   steps per source line of your designs, in a practice match or --test <test> (orewar help profile)',
  'The bot API is declared, with documentation, in orewar.d.ts at the top of your repository; the test API in orewar-test.d.ts.',
].join('\n');

/** The API part of the rulebook: the constants and helpers, the bot API, and the test API. The whole text if they cannot be found. */
export function apiPart(rules: string): string {
  const from = rules.indexOf('- Constants:'), to = rules.indexOf('\n# ', from);
  const test = rules.indexOf('Test API'), testEnd = rules.indexOf('\nExample test:', test);
  if (from < 0 || test < 0) return rules;
  return [
    'The bot API, also in orewar.d.ts at the top of your repository, with each function documented:', '',
    rules.slice(from, to < 0 ? undefined : to).trim(), '',
    'The test API (run_test), also in orewar-test.d.ts:', '',
    rules.slice(test, testEnd < 0 ? undefined : testEnd).trim(),
  ].join('\n');
}

interface Manifest { designs?: { name?: string; kind?: string; source?: string; parts?: Parts }[]; tests?: { name?: string; source?: string }[] }
interface Job { path: string; test: boolean; kind?: string; parts?: Parts }

/**
 * `orewar check [design|test|file ...]`: compiles programs with the game's own compiler, here in the box, as
 * save_design and run_test would, and prints the warnings save_design gives. Nothing is saved and no game command is
 * spent. Reads the working tree: uncommitted changes are checked too. Exit 1 if any program does not compile.
 */
export async function check(names: string[], cwd: string, out: Out): Promise<number> {
  let top = cwd;
  try { top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() || cwd; } catch { /* not in a repository: here */ }
  let m: Manifest = {};
  try { m = JSON.parse(readFileSync(join(top, MANIFEST), 'utf8')) as Manifest; } catch (e) {
    if (!names.length) { out(`cannot read ${join(top, MANIFEST)}: ${(e as Error).message}. Name the files to check.`); return 2; }
  }
  const designs = (m.designs ?? []).filter((d) => typeof d?.source === 'string');
  const tests = (m.tests ?? []).filter((t) => typeof t?.source === 'string');
  const jobs: Job[] = [];
  if (!names.length) {
    for (const d of designs) jobs.push({ path: d.source!, test: false, kind: d.kind, parts: d.parts });
    for (const t of tests) jobs.push({ path: t.source!, test: true });
  }
  for (const n of names) {
    const d = designs.find((x) => x.name === n), t = tests.find((x) => x.name === n);
    if (d) { jobs.push({ path: d.source!, test: false, kind: d.kind, parts: d.parts }); continue; }
    if (t) { jobs.push({ path: t.source!, test: true }); continue; }
    const rel = relative(top, resolve(cwd, n));
    const dd = designs.find((x) => x.source === rel), tt = tests.find((x) => x.source === rel);
    jobs.push(dd ? { path: rel, test: false, kind: dd.kind, parts: dd.parts } : { path: rel, test: !!tt });
  }
  if (!jobs.length) { out('nothing to check: orewar.json names no designs or tests'); return 2; }
  let failed = 0;
  for (const j of jobs) {
    let source: string;
    try { source = readFileSync(join(top, j.path), 'utf8'); } catch (e) { out(`${j.path}: cannot read it (${(e as Error).message})`); failed++; continue; }
    // A file orewar.json does not name: a test if it exports run() and no tick().
    const test = j.test || (j.kind === undefined && /export\s+function\s+run\s*\(/.test(source) && !/export\s+function\s+tick\s*\(/.test(source));
    const r = await compileProgram(source, test ? TEST_TARGET : BOT_TARGET);
    const what = test ? 'test' : j.kind ?? 'program';
    if (!r.ok) { failed++; out(`${j.path} (${what}): does not compile\n${r.errors.replace(/\bbot\.ts\(/g, `${j.path}(`).trimEnd()}`); continue; }
    const warn = j.kind === 'base' ? baseChecks(source) : j.kind === 'bot' && j.parts ? botChecks(j.parts, source) : [];
    out(`${j.path} (${what}): compiles, ${r.wasm.length} bytes${warn.length ? `\n${warn.map((w) => `  warning: ${w}`).join('\n')}` : ''}`);
  }
  out(failed ? `${failed} of ${jobs.length} did not compile.` : `All ${jobs.length} compile. save_design still checks against the match in play.`);
  return failed ? 1 : 0;
}

/** `orewar examples [name]`: the list, or one example design's parts and source, as the game has it now. Needs no game. */
function examples(name: string | undefined, out: Out): number {
  const e = name === undefined ? undefined : EXAMPLES.find((x) => x.name === name);
  if (!e) {
    out([...(name === undefined ? [] : [`no example "${name}".`]), 'usage: orewar examples <name>. Examples:', ...EXAMPLES.map((x) => `  ${x.name.padEnd(9)} ${x.kind}  ${x.about}`)].join('\n'));
    return name === undefined ? 0 : 2;
  }
  out([`// ${e.name} (${e.kind})${e.parts ? ` parts ${JSON.stringify(e.parts)}` : ''}${e.slots ? ` blueprint slots ${JSON.stringify(e.slots)}` : ''}`, `// ${e.about}`, e.source].join('\n'));
  return 0;
}

/**
 * Writes files into the repository around `cwd` (its top, or `cwd` itself outside one), each by its path from the top.
 * A file with `designs` is an orewar.json: they are merged into the one there. Returns what was written.
 */
export function writeRepoFiles(cwd: string, files: RepoFile[]): RepoFile[] {
  let top = cwd;
  try { top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() || cwd; } catch { /* not in a repository: here */ }
  for (const f of files) {
    const path = join(top, checkPath(f.path, 'file'));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, f.designs ? mergeManifest(existsSync(path) ? readFileSync(path, 'utf8') : null, f.designs) : f.text ?? '');
  }
  return files;
}

/**
 * The commit at the head of the repository around `cwd`, after checking that orewar.json and the named design's source
 * file have no uncommitted changes, that this is the match's branch, and pushing it (so the game can read it, and it
 * is kept). Throws, saying what to do, if any of that is not so. `team`: a team's own machine, whatever
 * branch it works on: the commit is only looked up, and its caller pushes it (src/devbox/team-git.ts pushToMatch).
 */
export function pushedHead(cwd: string, design: string | null, branch?: string, team = false): string {
  // design null: the whole setup (orewar.json and every source it names) must be committed.
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try { git('rev-parse', '--show-toplevel'); } catch { throw new Error(team ? `${cwd} is not in a git repository, and only committed work can play: \`orewar repo\` clones your team's, then run this there` : `${cwd} is not in your repository: cd to it (/work) first`); }
  const on = git('branch', '--show-current');
  if (branch && on !== branch) throw new Error(`you are on ${on ? `branch ${on}` : 'no branch'}; this match plays from ${branch}. git checkout ${branch} (and merge or cherry-pick what you need) first`);
  const files = ['orewar.json'];
  // One design's source, or with no design named (a practice match of the whole setup) every design's.
  try {
    const m = JSON.parse(git('show', 'HEAD:orewar.json')) as { designs?: { name?: string; source?: string }[] };
    for (const d of m.designs ?? []) if (typeof d?.source === 'string' && (!design || d.name === design)) files.push(d.source);
  } catch { /* the game says what is wrong with orewar.json */ }
  const dirty = git('status', '--porcelain', '--', ...files.map((f) => `:(top)${f}`));
  if (dirty) throw new Error(`these have changes that are not committed, and only committed work can play:\n${dirty}\ngit add them and git commit, then run this again`);
  if (team) return git('rev-parse', 'HEAD');
  try { git('push', '-q', 'origin', 'HEAD'); } catch (e) { throw new Error(`could not push ${on}: ${String((e as { stderr?: string }).stderr ?? (e as Error).message).trim().slice(0, 300)}`); }
  return git('rev-parse', 'HEAD');
}

/**
 * `--name value` pairs, or one JSON object. A value is JSON unless the argument is text; text is taken as written. Read
 * forgivingly, as models write them (the bracket of 2026-12-15 lost about 60 calls to these): `--next-wake` is
 * `--next_wake`; a list of names may be written `a,b,c` or `[a,b,c]`; and a command with one required argument takes
 * it as a bare word first (`get_design raider`).
 */
export function parseArgs(args: string[], schema: Schema): Record<string, unknown> {
  if (args.length === 1 && args[0].trimStart().startsWith('{')) {
    let v: unknown;
    try { v = JSON.parse(args[0]); } catch (e) { throw new Error(`the arguments are not valid JSON: ${(e as Error).message}`); }
    return v as Record<string, unknown>;
  }
  const props = schema.properties ?? {};
  const input: Record<string, unknown> = {};
  const only = bareArg(schema);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (i === 0 && only && !a.startsWith('--')) { input[only] = value(props[only], a); continue; }
    if (!a.startsWith('--') || a.length < 3) throw new Error(`expected --argument, got "${a}"`);
    const eq = a.indexOf('=');
    let key = a.slice(2, eq < 0 ? undefined : eq);
    if (!(key in props) && key.replace(/-/g, '_') in props) key = key.replace(/-/g, '_');
    let raw: string;
    if (eq >= 0) raw = a.slice(eq + 1);
    // A switch needs no value: `orewar simulate_match --full`.
    else if (props[key]?.type === 'boolean' && (i + 1 >= args.length || args[i + 1].startsWith('--'))) raw = 'true';
    else if (i + 1 < args.length) raw = args[++i];
    else throw new Error(`--${key} needs a value`);
    input[key] = value(props[key], raw);
  }
  return input;
}

/** The argument a bare word stands for: a command's one required argument, besides the commit orewar fills in. */
function bareArg(s: Schema): string | undefined {
  const need = (s.required ?? []).filter((k) => k !== 'commit');
  return need.length === 1 ? need[0] : undefined;
}

/** An argument's value as written at the prompt, read as its schema says. */
function value(p: SchemaProp | undefined, raw: string): unknown {
  const type = p?.type;
  if (type === 'string' || (Array.isArray(type) && type.length === 1 && type[0] === 'string')) return raw;
  let v: unknown = raw;
  try { v = JSON.parse(raw); } catch { /* taken as written */ }
  // A list of names not written as JSON: a,b,c or [a,b,c].
  if (type === 'array' && p?.items?.type === 'string' && !Array.isArray(v)) {
    return raw.trim().replace(/^\[([\s\S]*)\]$/, '$1').split(',').map((n) => n.trim().replace(/^["']|["']$/g, '')).filter((n) => n);
  }
  return v;
}

/** `orewar play` at a shell: its questions asked where there is a person, and Ctrl-C to stop. */
async function playHere(args: string[], env: Env, out: Out, cwd: string, note: Out): Promise<number> {
  const { named, bare } = flags(args);
  if (bare.length) { out(`orewar play takes no "${bare[0]}" (a command with spaces goes in quotes)\n\n${PLAY_HELP}`); return 2; }
  const stop = new AbortController();
  const interrupted = (): void => {
    if (stop.signal.aborted) process.exit(130);
    note('Stopping your agent. A match under way is played out by your bots; Ctrl-C again quits now.');
    stop.abort();
  };
  const ask = process.stdin.isTTY && process.stderr.isTTY ? async (question: string, otherwise: string): Promise<string> => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    rl.on('SIGINT', () => process.exit(130));
    try { return (await rl.question(`${question}${otherwise ? ` [${otherwise}]` : ''} `)).trim() || otherwise; } finally { rl.close(); }
  } : undefined;
  process.on('SIGINT', interrupted);
  process.on('SIGTERM', interrupted);
  try { return await play(named, { ...process.env, ...env }, out, cwd, { note, stop: stop.signal, ...(ask ? { ask } : {}) }); }
  finally { process.off('SIGINT', interrupted); process.off('SIGTERM', interrupted); }
}

const firstSentence = (s: string) => { const m = /^(.+?[.!?])(\s|$)/s.exec(s); return (m ? m[1] : s).replace(/\s+/g, ' ').slice(0, 100); };

function helpFor(d: ToolDef): string {
  const s = d.schema as Schema;
  const req = new Set(s.required ?? []);
  const args = Object.entries(s.properties ?? {}).map(([k, p]) => {
    const type = p.enum ? p.enum.map((v) => JSON.stringify(v)).join(' | ') : Array.isArray(p.type) ? p.type.join(' | ') : p.type === 'array' && p.items?.type === 'string' ? 'name,name,...' : (p.type ?? 'JSON');
    const about = [p.description, k === 'source' ? 'or the path of a .ts file, which orewar reads' : ''].filter(Boolean).join('; ');
    return `  --${k} <${type}>${req.has(k) ? ' (required)' : ''}${about ? `\n      ${about}` : ''}`;
  });
  const only = bareArg(s);
  return [`orewar ${d.name}`, '', d.description, ...(args.length ? ['', 'Arguments:', ...args] : []), ...(only ? ['', `--${only} may be given as a bare word first: orewar ${d.name} <${only}>`] : [])].join('\n');
}

// Run as a program: directly, or through the link npm makes for a package's command (so the path is resolved first).
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  orewar(process.argv.slice(2), process.env, (t) => process.stdout.write(t.endsWith('\n') ? t : t + '\n'), process.cwd(), (t) => process.stderr.write(`${t}\n`)).then((code) => process.exit(code));
}
