// `orewar`: the game's commands at a shell prompt, for an agent working in its dev box. Every command is one of the
// game tools (src/harness/tools.ts), listed by the game itself, so this file never needs to change when they do.
//
//   orewar help [command]                 what there is, or one command's arguments (also orewar <command> --help)
//   orewar rules                          the rules of the game, as given at the first wake-up
//   orewar examples [name]                the example designs' source (kept out of the rules to save tokens)
//   orewar <command> [--arg value ...]    run one; a value is read as JSON where the argument is not text, and a
//                                         --source that is the path of a .ts file is read from the file
//   orewar <command> '<json object>'      the same, with every argument at once
//
// OREWAR_GAME_URL (default http://game.internal) and OREWAR_TOKEN say where the game is and which faction this is.
// Exit status: 0 done, 1 the game refused the command (the text says why), 2 no command was run.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ToolDef } from '../harness/adapters/types';
import { mergeManifest, savedLine, type RepoFile } from '../harness/captured';
import { EXAMPLES } from '../harness/examples';
import { checkPath } from '../harness/repo';

type Out = (text: string) => void;
interface Env { OREWAR_GAME_URL?: string; OREWAR_TOKEN?: string; OREWAR_BRANCH?: string; OREWAR_PICTURES?: string }
interface SchemaProp { type?: string | string[]; description?: string; enum?: unknown[]; items?: { type?: string } }
interface Schema { properties?: Record<string, SchemaProp>; required?: string[] }

const USAGE = 'usage: orewar help [command] | orewar rules | orewar examples [name] | orewar <command> [--arg value ...] | orewar <command> \'{"arg": value}\'';

export async function orewar(argv: string[], env: Env, out: Out, cwd = process.cwd()): Promise<number> {
  const base = (env.OREWAR_GAME_URL || 'http://game.internal').replace(/\/$/, '');
  const headers = { authorization: `Bearer ${env.OREWAR_TOKEN ?? ''}`, 'content-type': 'application/json' };
  const request = async (path: string, body?: unknown): Promise<{ status: number; json: { text?: string; isError?: boolean; tools?: ToolDef[]; png?: string; files?: RepoFile[] } }> => {
    const res = await fetch(base + path, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: res.status, json: (await res.json().catch(() => ({ text: `the game answered ${res.status}`, isError: true }))) as never };
  };

  const [cmd, ...rest] = argv;
  if (cmd === 'examples') return examples(rest[0], out);
  if (cmd === 'rules') {
    try {
      const r = await request('/rules');
      out(r.json.text ?? '');
      return r.status === 200 ? 0 : 2;
    } catch (e) { out(`cannot reach the game at ${base}: ${(e as Error).message}`); return 2; }
  }
  let defs: ToolDef[];
  try {
    const r = await request('/tools');
    if (r.status !== 200) { out(r.json.text ?? `the game answered ${r.status}`); return 2; }
    defs = r.json.tools ?? [];
  } catch (e) { out(`cannot reach the game at ${base}: ${(e as Error).message}`); return 2; }

  // `orewar <command> --help` is `orewar help <command>`: it runs nothing.
  const asked = cmd && cmd !== 'help' && cmd !== '--help' && rest.includes('--help');
  if (!cmd || cmd === 'help' || cmd === '--help' || asked) {
    const name = asked ? cmd : cmd ? rest[0] : undefined;
    if (!name) {
      if (!defs.length) { out('No commands yet: they are listed once you have been woken.'); return 0; }
      out([USAGE, '', ...defs.map((d) => `  ${d.name.padEnd(18)} ${firstSentence(d.description)}`)].join('\n'));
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
  // 2026-12-15), and a test's text is awkward to quote at a shell prompt.
  if (typeof input.source === 'string' && /^[^\n]+\.ts$/.test(input.source.trim()) && existsSync(resolve(cwd, input.source.trim()))) {
    try { input.source = readFileSync(resolve(cwd, input.source.trim()), 'utf8'); } catch (e) { out(`not run: ${input.source} could not be read: ${(e as Error).message}`); return 2; }
  }
  // A command that reads your repository at a commit (save_design, when designs come from the repository) is given
  // your branch head, once what it reads is committed and pushed.
  if ((def?.schema as Schema | undefined)?.properties?.commit && input.commit === undefined) {
    try { input.commit = pushedHead(cwd, typeof input.name === 'string' ? input.name : null, env.OREWAR_BRANCH); }
    catch (e) { out(`not run: ${(e as Error).message}`); return 2; }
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
 * is kept). Throws, saying what to do, if any of that is not so.
 */
export function pushedHead(cwd: string, design: string | null, branch?: string): string {
  // design null: the whole setup (orewar.json and every source it names) must be committed.
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try { git('rev-parse', '--show-toplevel'); } catch { throw new Error(`${cwd} is not in your repository: cd to it (/work) first`); }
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  orewar(process.argv.slice(2), process.env, (t) => process.stdout.write(t.endsWith('\n') ? t : t + '\n')).then((code) => process.exit(code));
}
