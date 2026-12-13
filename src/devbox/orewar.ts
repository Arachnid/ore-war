// `orewar`: the game's commands at a shell prompt, for an agent working in its dev box. Every command is one of the
// game tools (src/harness/tools.ts), listed by the game itself, so this file never needs to change when they do.
//
//   orewar help [command]                 what there is, or one command's arguments
//   orewar rules                          the rules of the game, as given at the first wake-up
//   orewar <command> [--arg value ...]    run one; a value is read as JSON where the argument is not text
//   orewar <command> '<json object>'      the same, with every argument at once
//
// OREWAR_GAME_URL (default http://game.internal) and OREWAR_TOKEN say where the game is and which faction this is.
// Exit status: 0 done, 1 the game refused the command (the text says why), 2 no command was run.
import { pathToFileURL } from 'node:url';
import type { ToolDef } from '../harness/adapters/types';

type Out = (text: string) => void;
interface Env { OREWAR_GAME_URL?: string; OREWAR_TOKEN?: string }
interface Schema { properties?: Record<string, { type?: string | string[]; description?: string; enum?: unknown[] }>; required?: string[] }

const USAGE = 'usage: orewar help [command] | orewar <command> [--arg value ...] | orewar <command> \'{"arg": value}\'';

export async function orewar(argv: string[], env: Env, out: Out): Promise<number> {
  const base = (env.OREWAR_GAME_URL || 'http://game.internal').replace(/\/$/, '');
  const headers = { authorization: `Bearer ${env.OREWAR_TOKEN ?? ''}`, 'content-type': 'application/json' };
  const request = async (path: string, body?: unknown): Promise<{ status: number; json: { text?: string; isError?: boolean; tools?: ToolDef[] } }> => {
    const res = await fetch(base + path, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: res.status, json: (await res.json().catch(() => ({ text: `the game answered ${res.status}`, isError: true }))) as never };
  };

  const [cmd, ...rest] = argv;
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

  if (!cmd || cmd === 'help' || cmd === '--help') {
    const name = cmd ? rest[0] : undefined;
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
  let r;
  try { r = await request('/call', { name: cmd, input }); } catch (e) { out(`cannot reach the game at ${base}: ${(e as Error).message}`); return 2; }
  out(r.json.text ?? '');
  if (r.status !== 200) return 2;
  return r.json.isError ? 1 : 0;
}

/** `--name value` pairs, or one JSON object. A value is JSON unless the argument is text; text is taken as written. */
export function parseArgs(args: string[], schema: Schema): Record<string, unknown> {
  if (args.length === 1 && args[0].trimStart().startsWith('{')) {
    let v: unknown;
    try { v = JSON.parse(args[0]); } catch (e) { throw new Error(`the arguments are not valid JSON: ${(e as Error).message}`); }
    return v as Record<string, unknown>;
  }
  const input: Record<string, unknown> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('--') || a.length < 3) throw new Error(`expected --argument, got "${a}"`);
    const eq = a.indexOf('=');
    const key = a.slice(2, eq < 0 ? undefined : eq);
    let raw: string;
    if (eq >= 0) raw = a.slice(eq + 1);
    else if (i + 1 < args.length) raw = args[++i];
    else throw new Error(`--${key} needs a value`);
    const type = schema.properties?.[key]?.type;
    const text = type === 'string' || (Array.isArray(type) && type.length === 1 && type[0] === 'string');
    if (text) { input[key] = raw; continue; }
    try { input[key] = JSON.parse(raw); } catch { input[key] = raw; }
  }
  return input;
}

const firstSentence = (s: string) => { const m = /^(.+?[.!?])(\s|$)/s.exec(s); return (m ? m[1] : s).replace(/\s+/g, ' ').slice(0, 100); };

function helpFor(d: ToolDef): string {
  const s = d.schema as Schema;
  const req = new Set(s.required ?? []);
  const args = Object.entries(s.properties ?? {}).map(([k, p]) => {
    const type = p.enum ? p.enum.map((v) => JSON.stringify(v)).join(' | ') : Array.isArray(p.type) ? p.type.join(' | ') : (p.type ?? 'JSON');
    return `  --${k} <${type}>${req.has(k) ? ' (required)' : ''}${p.description ? `\n      ${p.description}` : ''}`;
  });
  return [`orewar ${d.name}`, '', d.description, ...(args.length ? ['', 'Arguments:', ...args] : [])].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  orewar(process.argv.slice(2), process.env, (t) => process.stdout.write(t.endsWith('\n') ? t : t + '\n')).then((code) => process.exit(code));
}
