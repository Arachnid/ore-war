// The coding agents `orewar play` can run for a team (src/devbox/play.ts): one run a turn, not interactive, with the
// turn's report on stdin and one session kept through a match, so it remembers the match and its prompt cache holds.
// Each is the person's own, signed in as they left it, on their plan or their machine; nothing here holds a key.
//
// What each may do unasked is kept to the game: its team's repository, `orewar` and the git a commit takes (Claude Code
// and OpenCode by the commands they may run, Codex by its sandbox). The other side's words reach it, so none is run with
// its checks switched off. A command of the person's own is run as it is.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as zlib from 'node:zlib';

/** What a run has used. `tokens`: input not read from a cache, and output, as the game counts its own players'
 *  (src/harness/spend.ts budgetTokens); null when the agent does not say. `plan`: how much of the person's plan is
 *  used, by them and by everything of theirs, in percent: the fuller of its windows; null when not known. */
export interface Used { tokens: number | null; plan: number | null }
export interface Run { session: string | null; prompt: string; cwd: string; env: NodeJS.ProcessEnv; model?: string; signal: AbortSignal; onUsed(u: Used): void }
export interface Ran { ok: boolean; session: string | null; used: Used; why?: string }
export interface Agent { name: string; /** Whether it says what it uses. */ tokens: boolean; plan: boolean; run(r: Run): Promise<Ran> }

const NAMES = ['claude', 'codex', 'opencode'] as const;
export type Known = (typeof NAMES)[number];
const isKnown = (s: string): s is Known => (NAMES as readonly string[]).includes(s);
/** The agents installed here, by the command each is. */
export function installed(path = process.env.PATH ?? ''): Known[] {
  const dirs = path.split(process.platform === 'win32' ? ';' : ':').filter(Boolean);
  return NAMES.filter((n) => dirs.some((d) => ['', '.cmd', '.exe'].some((x) => existsSync(join(d, n + x)))));
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (typeof v === 'object' && v !== null ? v as Json : {});
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Runs a command to its end, its stdout given line by line. Stopped (SIGTERM, then SIGKILL) when `signal` fires. */
function child(cmd: string, args: string[], r: Run, line: (text: string) => void, shell = false): Promise<{ code: number; err: string }> {
  return new Promise((resolve) => {
    const posix = process.platform !== 'win32';
    // A process group of its own, so what the agent started stops with it, and Ctrl-C reaches play alone.
    // PWD as a shell would set it: OpenCode works in the folder it names, whatever folder it was started in.
    const p = spawn(cmd, args, { cwd: r.cwd, env: { ...r.env, PWD: r.cwd }, shell, detached: posix, stdio: ['pipe', 'pipe', 'pipe'] });
    const kill = (sig: NodeJS.Signals): void => { try { if (posix && p.pid) process.kill(-p.pid, sig); else p.kill(sig); } catch { /* it has ended */ } };
    let err = '', rest = '', timer: NodeJS.Timeout | undefined;
    const stop = (): void => { kill('SIGTERM'); timer = setTimeout(() => kill('SIGKILL'), 5000); };
    if (r.signal.aborted) stop(); else r.signal.addEventListener('abort', stop, { once: true });
    const done = (code: number): void => { clearTimeout(timer); r.signal.removeEventListener('abort', stop); if (rest) line(rest); rest = ''; resolve({ code, err: err.trim() }); };
    p.stdout.setEncoding('utf8').on('data', (d: string) => { const parts = (rest + d).split('\n'); rest = parts.pop()!; for (const l of parts) line(l); });
    p.stderr.setEncoding('utf8').on('data', (d: string) => { err = (err + d).slice(-2000); });
    p.on('error', (e) => { err = e.message; done(127); });
    p.on('close', (code) => done(code ?? 1));
    p.stdin.on('error', () => {});
    p.stdin.end(r.prompt);
  });
}
const parsed = (each: (e: Json) => void) => (text: string): void => { if (!text.startsWith('{')) return; try { each(obj(JSON.parse(text))); } catch { /* not an event */ } };
const failed = (r: { code: number; err: string }, said: string): string => said || r.err.split('\n').slice(-3).join(' ') || `it ended with status ${r.code}`;

// ---- Claude Code ----
/** What it may run without asking: anything else is refused, since nobody is there to ask. */
const CLAUDE_TOOLS = ['Bash(orewar:*)', 'Bash(git add:*)', 'Bash(git commit:*)', 'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git show:*)', 'Read', 'Glob', 'Grep', 'Edit', 'Write'];
const claudeTokens = (u: Json): number => num(u.input_tokens) + num(u.cache_creation_input_tokens) + num(u.output_tokens);
/** The fuller of a plan's windows, from a rate_limit_event; null when it names none. */
export function claudePlan(info: Json): number | null {
  if (info.status === 'rejected') return 100;
  const seen = [info.utilization, ...Object.values(obj(info.unifiedWindows)).map((w) => obj(w).utilization)].filter((u): u is number => typeof u === 'number' && Number.isFinite(u));
  return seen.length ? Math.max(...seen) * 100 : null;
}
const claude: Agent = { name: 'claude', tokens: true, plan: true, run: async (r) => {
  const session = r.session ?? randomUUID(), used: Used = { tokens: 0, plan: null }, calls = new Map<string, number>();
  let bad = '';
  const env = { ...r.env };
  delete env.CLAUDECODE; // set when an agent started play: Claude Code will not run inside itself
  const end = await child('claude', ['-p', '--output-format', 'stream-json', '--verbose', ...(r.session ? ['--resume', session] : ['--session-id', session]), '--permission-mode', 'acceptEdits', ...(r.model ? ['--model', r.model] : []), '--allowedTools', ...CLAUDE_TOOLS], { ...r, env }, parsed((e) => {
    if (e.type === 'assistant') {
      const m = obj(e.message);
      if (typeof m.id === 'string') calls.set(m.id, claudeTokens(obj(m.usage)));
      used.tokens = [...calls.values()].reduce((a, b) => a + b, 0);
    } else if (e.type === 'rate_limit_event') {
      used.plan = claudePlan(obj(e.rate_limit_info)) ?? used.plan;
    } else if (e.type === 'result') {
      // The run's own total: what came with each message undercounts its output.
      if (e.usage) used.tokens = Math.max(used.tokens ?? 0, claudeTokens(obj(e.usage)));
      if (e.is_error) bad = String(e.result ?? e.subtype ?? 'it reported an error').slice(0, 400);
    } else return;
    r.onUsed({ ...used });
  }));
  return { ok: end.code === 0 && !bad, session, used, ...(end.code || bad ? { why: failed(end, bad) } : {}) };
} };

// ---- Codex ----
/** The newest plan reading in a session's own log: `codex exec` does not print it. */
export function codexPlan(session: string, home: string): number | null {
  const find = (dir: string, depth: number): string | null => {
    let names: string[];
    try { names = readdirSync(dir).sort().reverse(); } catch { return null; }
    for (const n of names) {
      const at = join(dir, n);
      if (n.includes(session) && /\.jsonl(\.zst)?$/.test(n)) return at;
      if (depth > 0) { try { if (statSync(at).isDirectory()) { const f = find(at, depth - 1); if (f) return f; } } catch { /* gone */ } }
    }
    return null;
  };
  const file = find(join(home, 'sessions'), 3);
  if (!file) return null;
  let text: string;
  try {
    const raw = readFileSync(file), zstd = (zlib as unknown as { zstdDecompressSync?: (b: Buffer) => Buffer }).zstdDecompressSync;
    if (file.endsWith('.zst') && !zstd) return null;
    text = (file.endsWith('.zst') ? zstd!(raw) : raw).toString('utf8');
  } catch { return null; }
  for (const l of text.split('\n').reverse()) {
    if (!l.includes('"rate_limits"')) continue;
    try {
      const limits = obj(obj(obj(JSON.parse(l)).payload).rate_limits);
      const seen = [limits.primary, limits.secondary].map((w) => obj(w).used_percent).filter((u): u is number => typeof u === 'number');
      if (seen.length) return Math.max(...seen);
    } catch { /* a line cut short */ }
  }
  return null;
}
function codex(): Agent {
  /** Codex counts a session's tokens from its start, whichever run they were in. */
  const before = new Map<string, number>();
  return { name: 'codex', tokens: true, plan: true, run: async (r) => {
    const used: Used = { tokens: 0, plan: null };
    let session = r.session, bad = '';
    // Its sandbox: the team's repository is writable, the rest of the machine is not, and `orewar` reaches the site. It
    // keeps .git read-only unless told, and only committed work can play.
    const set = ['sandbox_mode="workspace-write"', 'approval_policy="never"', 'sandbox_workspace_write.network_access=true', `sandbox_workspace_write.writable_roots=${JSON.stringify([join(r.cwd, '.git')])}`];
    const end = await child('codex', ['exec', ...(r.session ? ['resume', r.session] : []), '--json', ...set.flatMap((s) => ['-c', s]), ...(r.model ? ['-m', r.model] : []), '-'], r, parsed((e) => {
      if (e.type === 'thread.started' && typeof e.thread_id === 'string') session = e.thread_id;
      else if (e.type === 'turn.completed') {
        const u = obj(e.usage), total = Math.max(0, num(u.input_tokens) - num(u.cached_input_tokens)) + num(u.output_tokens);
        const was = session ? before.get(session) ?? 0 : 0;
        used.tokens = Math.max(0, total - was);
        if (session) before.set(session, total);
        r.onUsed({ ...used });
      } else if (e.type === 'turn.failed') bad = String(obj(e.error).message ?? 'the turn failed').slice(0, 400);
    }));
    if (session) used.plan = codexPlan(session, r.env.CODEX_HOME || join(r.env.HOME || homedir(), '.codex'));
    r.onUsed({ ...used });
    return { ok: end.code === 0 && !bad, session, used, ...(end.code || bad ? { why: failed(end, bad) } : {}) };
  } };
}

// ---- OpenCode: any provider, local models among them ----
/** The same few commands as Claude Code's, over whatever the person's own settings allow: it has no sandbox. */
const OPENCODE_PERMISSION = JSON.stringify({ bash: { '*': 'deny', ...Object.fromEntries(['orewar', 'git add', 'git commit', 'git status', 'git diff', 'git log', 'git show', 'ls', 'cat', 'head', 'tail', 'grep', 'echo'].flatMap((c) => [[c, 'allow'], [`${c} *`, 'allow']])) }, external_directory: 'deny' });
const opencode: Agent = { name: 'opencode', tokens: true, plan: false, run: async (r) => {
  const used: Used = { tokens: 0, plan: null };
  let session = r.session, bad = '';
  const end = await child('opencode', ['run', '--format', 'json', ...(r.session ? ['--session', r.session] : []), ...(r.model ? ['--model', r.model] : [])], { ...r, env: { ...r.env, OPENCODE_PERMISSION } }, parsed((e) => {
    if (typeof e.sessionID === 'string') session = e.sessionID;
    if (e.type === 'step_finish') {
      const t = obj(obj(e.part).tokens);
      used.tokens = (used.tokens ?? 0) + num(t.input) + num(obj(t.cache).write) + num(t.output) + num(t.reasoning);
      r.onUsed({ ...used });
    } else if (e.type === 'error') bad = String(obj(obj(e.error).data).message ?? obj(e.error).name ?? 'it reported an error').slice(0, 400);
  }));
  return { ok: end.code === 0 && !bad, session, used, ...(end.code || bad ? { why: failed(end, bad) } : {}) };
} };

/** Anything else, as a shell command that reads the turn on stdin: a loop of the person's own. OREWAR_SESSION names
 *  the match for one that keeps its own memory. */
const custom = (command: string): Agent => ({ name: command, tokens: false, plan: false, run: async (r) => {
  const session = r.session ?? randomUUID();
  const end = await child(command, [], { ...r, env: { ...r.env, OREWAR_SESSION: session } }, () => {}, true);
  return { ok: end.code === 0, session, used: { tokens: null, plan: null }, ...(end.code ? { why: failed(end, '') } : {}) };
} });

export const agentOf = (name: string): Agent => (!isKnown(name) ? custom(name) : name === 'claude' ? claude : name === 'codex' ? codex() : opencode);
