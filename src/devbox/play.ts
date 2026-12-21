// `orewar play`: matches back to back with the person's own agent, as often as they like and within what they set
// aside for it (docs/decisions-centaur.md, "Back to back"). It is the loop an agent would otherwise spend tokens
// running for itself: it queues, waits, starts the agent once for each wake-up with the report, and keeps count.
// Nothing here plays: every decision in a match is the agent's, through `orewar` commands as in any centaur match, and
// the site sees an ordinary team.
//
// A limit reached in the middle of a match stops the agent, not the match: its bots play on by their programs, each
// wake-up let go at once so the other side is never kept waiting.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { HARNESS } from '../config';
import type { WaitReply } from '../harness/team';
import { agentOf, installed, type Agent, type Used } from './agents';
import { forgetMatch, kit, loadAccount, loadPlay, loadTeam, savePlay, teamFilePath, type KitEnv, type KitOptions, type PlaySettings } from './kit';
import { pushMain, repoDir, selfCommand, setupRepo } from './team-git';

type Out = (text: string) => void;

export interface PlayOptions {
  note?: Out;
  /** Asks the person a question, with the answer an empty line gives; absent where nobody is there to ask. */
  ask?: (question: string, otherwise: string) => Promise<string>;
  /** Fires when the person asks it to stop: the agent is stopped, and a match under way is played out without it. */
  stop?: AbortSignal;
  /** For tests. */
  agent?: Agent; pause?: KitOptions['pause']; sleep?: (ms: number, signal?: AbortSignal) => Promise<void>; pingMs?: number;
}

export const PLAY_HELP = [
  'orewar play: matches back to back, with your own agent. It queues, waits and runs your agent once for each turn, so no tokens go on waiting.',
  '',
  '  --matches <n|all>   how many to play, one after another (1 unless set; "all": until another limit is reached)',
  '  --plan <percent>    stop once this much of your Claude or Codex plan is used, counting everything you use it for',
  '  --tokens <n>        stop after this many tokens (500k, 2m): input not read from a cache, and output',
  '  --every <period>    do it again every period: 6h, 1d, 1w. The matches and tokens above are then for each time',
  '  --agent <agent>     claude, codex, opencode, or a shell command that reads the turn on stdin (default: the one you have)',
  '  --model <model>     the model it uses, as that agent names it (default: its own)',
  '',
  'With none of these, at a terminal, it asks; your answers are kept for next time. Run it in your team\'s repository.',
  'When a limit is reached during a match your agent is stopped and your bots play the match out. Ctrl-C does the same; a second Ctrl-C quits at once.',
].join('\n');

/** 500k, 2m, 1.5M or plain digits; null when it is none of them. */
export function tokensOf(text: string): number | null {
  const m = /^(\d+(?:\.\d+)?)\s*([km]?)$/i.exec(text.trim().replaceAll(',', ''));
  const n = m ? Math.round(Number(m[1]) * ({ k: 1e3, m: 1e6 }[m[2].toLowerCase()] ?? 1)) : 0;
  return n > 0 ? n : null;
}
const HOUR = 3_600_000;
/** 6h, 1d, 1w in ms: at least an hour, at most three weeks (a timer's reach); null when it is none of them. */
export function periodOf(text: string): number | null {
  const m = /^(\d+)\s*([hdw])$/i.exec(text.trim());
  const ms = m ? Number(m[1]) * { h: HOUR, d: 24 * HOUR, w: 168 * HOUR }[m[2].toLowerCase()]! : 0;
  return ms >= HOUR && ms <= 504 * HOUR ? ms : null;
}
const count = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/** The settings as given, or the first thing wrong with them. */
export function settingsOf(named: Record<string, string>): PlaySettings | string {
  const s: PlaySettings = {};
  for (const k of Object.keys(named)) if (!['matches', 'plan', 'tokens', 'every', 'agent', 'model'].includes(k)) return `--${k} is not a setting of orewar play (orewar play --help)`;
  if (named.matches !== undefined) {
    if (named.matches === 'all') s.matches = 'all';
    else if (/^[1-9]\d{0,3}$/.test(named.matches)) s.matches = Number(named.matches);
    else return '--matches: a number, or "all" to go on until another limit is reached';
  }
  if (named.plan !== undefined) { const n = Number(named.plan.replace(/%$/, '')); if (!(n > 0 && n <= 100)) return '--plan: a percentage of your plan, 1 to 100'; s.plan = n; }
  if (named.tokens !== undefined) { const n = tokensOf(named.tokens); if (!n) return '--tokens: how many, such as 500k or 2m'; s.tokens = n; }
  if (named.every !== undefined) { if (!periodOf(named.every)) return '--every: how often, such as 6h, 1d or 1w (one hour to three weeks)'; s.every = named.every.trim(); }
  if (named.agent !== undefined) { if (!named.agent.trim()) return '--agent: claude, codex, opencode, or a shell command'; s.agent = named.agent.trim(); }
  if (named.model !== undefined) { if (!/^[^\s-]\S*$/.test(named.model)) return '--model: a model\'s name'; s.model = named.model; }
  return s;
}
/** What the limits come to when they cannot be kept; null when they can. */
function unkept(s: PlaySettings, agent: Agent): string | null {
  if (s.plan !== undefined && !agent.plan) return `--plan: ${agent.name} does not say how much of a plan is used. ${agent.tokens ? 'Use --tokens' : 'Use --matches'} instead.`;
  if (s.tokens !== undefined && !agent.tokens) return '--tokens: a command of your own does not say how many tokens it used. Use --matches instead.';
  if (s.matches === 'all' && s.plan === undefined && s.tokens === undefined) return '--matches all needs a limit to stop at: --plan or --tokens.';
  return null;
}

/** The questions, for a person who gave no settings: each with what they answered last time. */
async function askAll(ask: NonNullable<PlayOptions['ask']>, was: PlaySettings, have: string[], out: Out): Promise<PlaySettings> {
  const put = async (key: keyof PlaySettings, question: string, otherwise: string): Promise<Partial<PlaySettings>> => {
    for (;;) {
      const said = (await ask(question, otherwise)).trim();
      if (!said || said === 'no' || said === 'none') return {};
      const s = settingsOf({ [key]: said });
      if (typeof s !== 'string') return s;
      out(s);
    }
  };
  const s: PlaySettings = { ...(was.model ? { model: was.model } : {}) };
  Object.assign(s, await put('agent', `Which agent plays?${have.length ? ` Installed here: ${have.join(', ')}.` : ''} (or a command of your own)`, was.agent ?? have[0] ?? ''));
  if (s.agent !== was.agent) delete s.model;
  const agent = agentOf(s.agent ?? '');
  for (;;) {
    Object.assign(s, { matches: 1 }, await put('matches', 'How many matches, one after another? ("all": until a limit below is reached)', String(was.matches ?? 1)));
    delete s.plan; delete s.tokens;
    if (agent.plan) Object.assign(s, await put('plan', 'Stop when how much of your plan is used, in percent? ("none": no limit)', was.plan ? String(was.plan) : 'none'));
    if (agent.tokens) Object.assign(s, await put('tokens', 'Stop after how many tokens? (500k, 2m, or "none")', was.tokens ? count(was.tokens) : 'none'));
    const wrong = unkept(s, agent);
    if (!wrong) break;
    out(wrong);
  }
  return Object.assign(s, await put('every', 'Do it again every so often? (1d, 1w, or "no")', was.every ?? 'no'));
}

const HELD = '(You are run by `orewar play`, once for each wake-up. Never run `orewar wait`, `orewar queue` or `orewar accept`: where a report says to run `orewar wait`, just finish your reply, which ends the turn. `orewar end_turn --next_wake <ticks>`, last, also says when to wake you next. Only committed work can be saved.)';
const PREPARE = `A match is about to be found for your Ore Wars team. No clock is running yet.

Read AGENTS.md and NOTES.md, then make sure your bots are ready: they compile (\`orewar check\`), orewar.json lists them, and everything you mean to play is committed. If you have something to fix or try from last time, do it now and test it with \`orewar run_test\` or \`orewar simulate_match\`. If all is ready, say so and finish: do not work for its own sake, since every token is the person's.

${HELD}`;
const DEBRIEF = 'Write what you learned into NOTES.md, short enough to be read before every match, fix what you can fix quickly, and commit both. `orewar play` pushes main for you.';

/** A folder with only `orewar` in it, for the agent's PATH: this kit, however it was started. Kept beside the team's
 *  sign-in, where an agent in a sandbox cannot change it. */
function binDir(env: KitEnv): string {
  const dir = join(dirname(teamFilePath(env)), 'bin');
  mkdirSync(dir, { recursive: true });
  const self = selfCommand();
  if (self === 'orewar') { rmSync(join(dir, 'orewar'), { force: true }); return dir; } // installed: it is on the PATH already
  writeFileSync(join(dir, 'orewar'), `#!/bin/sh\nexec ${self} "$@"\n`);
  chmodSync(join(dir, 'orewar'), 0o755);
  return dir;
}

/** .git/config and .git/hooks as they are now; the answer puts them back. An agent may write to .git (to commit), and
 *  what those two files say is run by the next git outside its sandbox, this one's and the person's. */
export function guardGit(dir: string): () => string[] {
  const git = join(dir, '.git'), hooks = join(git, 'hooks');
  const read = (): Map<string, string> => {
    const files = new Map<string, string>();
    const add = (f: string): void => { try { files.set(f, readFileSync(f, 'latin1')); } catch { /* not a file */ } };
    add(join(git, 'config')); add(join(git, 'config.worktree'));
    try { for (const n of readdirSync(hooks)) add(join(hooks, n)); } catch { /* none */ }
    return files;
  };
  const was = read();
  return () => {
    const now = read(), changed: string[] = [];
    for (const f of now.keys()) if (!was.has(f)) { rmSync(f, { force: true }); changed.push(f); }
    for (const [f, text] of was) if (now.get(f) !== text) { writeFileSync(f, text, 'latin1'); changed.push(f); }
    return changed;
  };
}

const sleepFor = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((ok) => {
  if (signal?.aborted) return ok();
  const done = (): void => { clearTimeout(t); signal?.removeEventListener('abort', done); ok(); };
  const t = setTimeout(done, ms);
  signal?.addEventListener('abort', done, { once: true });
});

/** Runs `orewar play`. Exit status: 0 played as asked, 1 stopped by a failure (said why), 2 nothing was run. */
export async function play(named: Record<string, string>, env: KitEnv & NodeJS.ProcessEnv, out: Out, cwd: string, o: PlayOptions = {}): Promise<number> {
  const note = o.note ?? (() => {}), nap = o.sleep ?? sleepFor;
  const account = loadAccount(env);
  if (!account) { out('Sign your team in first: `orewar login` (with GitHub).'); return 2; }
  const have = installed(env.PATH), was = loadPlay(env) ?? {};
  let s = settingsOf(named);
  if (typeof s === 'string') { out(s); return 2; }
  if (!Object.keys(named).length) {
    s = o.ask ? await askAll(o.ask, was, have, out) : { ...was };
  } else {
    // Limits are never carried over unseen: only who plays is.
    if (!s.agent && was.agent) s = { ...s, agent: was.agent, ...(was.model && !s.model ? { model: was.model } : {}) };
    if (s.matches === undefined && (s.plan !== undefined || s.tokens !== undefined)) s = { ...s, matches: 'all' };
  }
  s = { matches: 1, ...s, agent: s.agent ?? have[0] };
  if (!s.agent) { out('No agent found: install Claude Code, Codex or OpenCode, or say what to run with --agent "<command>".'); return 2; }
  const agent = o.agent ?? agentOf(s.agent), wrong = unkept(s, agent);
  if (wrong) { out(wrong); return 2; }
  if (!o.agent && ['claude', 'codex', 'opencode'].includes(s.agent) && !(have as string[]).includes(s.agent)) { out(`${s.agent} is not installed here (not on your PATH).`); return 2; }
  savePlay(env, s);

  // The team's repository: here if this is it, and otherwise the one `orewar repo` clones.
  let dir = cwd;
  const top = (at: string): string | null => { try { const t = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: at, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); return existsSync(join(t, 'orewar.json')) ? t : null; } catch { return null; } };
  const here = top(cwd);
  if (here) dir = here;
  else {
    dir = repoDir(cwd);
    if (!top(dir)) { try { note(await setupRepo(account, dir)); } catch (e) { out((e as Error).message); return 2; } }
  }

  const agentEnv: NodeJS.ProcessEnv = { ...env, OREWAR_PLAY: '1', PATH: `${binDir(env)}${process.platform === 'win32' ? ';' : ':'}${env.PATH ?? ''}` };
  const period = s.every ? periodOf(s.every)! : 0;
  let plan: number | null = null, bad = 0;
  for (;;) {
    const began = Date.now();
    const code = await round();
    if (!period || o.stop?.aborted) return code;
    // One bad round does not end the schedule; three in a row do.
    bad = code ? bad + 1 : 0;
    if (bad >= 3) { out('Three rounds in a row failed: stopping.'); return code; }
    const next = began + period * Math.max(1, Math.ceil((Date.now() - began) / period));
    note(`Next: ${new Date(next).toISOString().slice(0, 16).replace('T', ' ')} UTC (every ${(s as PlaySettings).every}). Leave this running, or Ctrl-C to stop.`);
    await nap(next - Date.now(), o.stop);
    if (o.stop?.aborted) return 0;
    plan = null; // its windows have moved on: read again with the first turn
  }

  /** One round: matches until a limit, each limit counted from nothing. */
  async function round(): Promise<number> {
    const set = s as PlaySettings;
    let tokens = 0, played = 0, unread = false, prepared: string | null = null, missed = 0;
    /** Why the agent is not to be run any more in this round, once it is not. */
    let over: string | null = null, broke = false;
    let largest = 0;
    const spent = (): string => [agent.tokens ? `${count(tokens)} tokens` : '', plan !== null ? `plan ${Math.round(plan)}% used` : ''].filter(Boolean).join(', ');
    const limit = (t = tokens, p = plan): string | null => (o.stop?.aborted ? 'you stopped it'
      : set.tokens !== undefined && t >= set.tokens ? `the limit of ${count(set.tokens)} tokens is reached`
      : set.plan !== undefined && p !== null && p >= set.plan ? `${Math.round(p)}% of your plan is used, and the limit is ${set.plan}%` : null);
    let failures = 0;
    /** One run of the agent, its turn kept open while it thinks. The session it ran in, for the next. */
    const run = async (session: string | null, prompt: string, open: boolean): Promise<string | null> => {
      const halt = new AbortController(), stop = (): void => halt.abort();
      if (o.stop?.aborted) stop(); else o.stop?.addEventListener('abort', stop, { once: true });
      let quiet = 0;
      const ping = open ? setInterval(() => {
        void kit('ping', [], env, (t) => {
          // The turn is over from the game's side (it ended it, or its clock is spent): it has a minute or two to finish.
          quiet = /^heard: (no turn|the match is over)/.test(t) ? quiet + 1 : 0;
          if (quiet > 2) stop();
        }, dir).catch(() => {});
      }, o.pingMs ?? 45_000) : undefined;
      const restore = guardGit(dir);
      const reading = (u: Used): void => { if (u.plan !== null) plan = u.plan; if (limit(tokens + (u.tokens ?? 0))) stop(); };
      try {
        const r = await agent.run({ session, prompt, cwd: dir, env: agentEnv, ...(set.model ? { model: set.model } : {}), signal: halt.signal, onUsed: reading });
        tokens += r.used.tokens ?? 0;
        if (r.used.plan !== null) plan = r.used.plan;
        // A limit nobody can read is no limit: no match is begun on it.
        unread = set.plan !== undefined && plan === null;
        over ??= limit();
        failures = r.ok || halt.signal.aborted ? 0 : failures + 1;
        if (!r.ok && !halt.signal.aborted) note(`${agent.name} failed: ${r.why}`);
        if (failures >= 2 || (failures && !open)) { over ??= `${agent.name} failed`; broke = true; }
        return r.session;
      } finally {
        clearInterval(ping);
        o.stop?.removeEventListener('abort', stop);
        const changed = restore();
        if (changed.length) note(`(put back what the agent changed in .git: ${changed.map((f) => f.slice(dir.length + 1)).join(', ')})`);
      }
    };

    /** Waits for the next wake-up, ending the turn in hand. Null when there is nothing more to wait for. */
    const wait = async (...args: string[]): Promise<{ reply: WaitReply | null; said: string }> => {
      let reply: WaitReply | null = null;
      const said: string[] = [];
      await kit('wait', args, env, (t) => said.push(t), dir, { note, answered: (r) => { reply = r; }, ...(o.pause ? { pause: o.pause } : {}) });
      return { reply, said: said.join('\n') };
    };

    for (;;) {
      const spentBefore = tokens;
      // A match this machine is in already is played first; its clock may be running, so with no getting ready.
      if (prepared === null && loadTeam(env)) prepared = '';
      // Before the queue: its bots looked over with no clock running, and an agent that cannot run never takes a place.
      if (prepared === null) { note(`Getting ready for match ${played + 1}.`); prepared = await run(null, PREPARE, false) ?? ''; }
      if (over || o.stop?.aborted) break;
      if (unread) { out(`Stopping: ${agent.name} did not say how much of your plan is used, so --plan cannot be kept. --tokens can.`); return 1; }
      if (!loadTeam(env)) {
        const said: string[] = [];
        if (await kit('queue', [], env, (t) => said.push(t), dir, { note })) { out(said.join('\n')); return 1; }
        note('In the queue for a ranked match.');
      }
      let session = prepared || null, turns = 0, end = '', lost = false, idle = false;
      const stopQueue = (): void => { if (loadTeam(env)?.queued) void kit('leave', [], env, () => {}, dir).catch(() => {}); };
      o.stop?.addEventListener('abort', stopQueue, { once: true });
      for (let next: string[] = []; ;) {
        const { reply, said } = await wait(...next);
        next = [];
        if (!reply) {
          end = said;
          // The site could not be reached: the match may well be on, and is kept to come back to.
          lost = turns > 0 || /run `orewar wait` again\.$/i.test(said);
          break;
        }
        if (reply.over !== undefined) { end = reply.over; break; }
        turns++;
        if (over) {
          // Out of budget: this wake-up is let go, and the ones after it asked for as seldom as they may be.
          if (!idle) { note(`Your agent is stopped (${over}): your bots play the match out.`); idle = true; if (!reply.debrief) next = ['--next_wake', String(HARNESS.wake.maxTicks)]; }
          continue;
        }
        const was = tokens;
        session = await run(session, `${reply.text ? `${reply.text}\n\n` : ''}${reply.report ?? ''}\n\n${reply.debrief ? `${DEBRIEF}\n\n` : ''}${HELD}`, true);
        note(`${reply.debrief ? 'Debrief' : `Turn ${reply.turn}`}: ${agent.tokens ? `${count(tokens - was)} tokens` : 'done'}${plan !== null ? `, plan ${Math.round(plan)}% used` : ''}`);
      }
      o.stop?.removeEventListener('abort', stopQueue);
      if (lost) { out(end); return 1; }
      if (!loadTeam(env)?.queued) forgetMatch(env); // so the next is looked for
      if (o.stop?.aborted && !turns) break;
      if (!turns) {
        // No match came of it (the other side never came, or the challenge had lapsed): nothing is counted, and the
        // agent is ready still.
        note(end);
        prepared ||= null;
        if (++missed >= 5) { out('Five matches in a row did not begin: stopping.'); return 1; }
        continue;
      }
      missed = 0; played++; prepared = null;
      largest = Math.max(largest, tokens - spentBefore);
      out(`Match ${played}: ${end}${spent() ? ` (${spent()})` : ''}`);
      try { const left = await pushMain(dir, account!); if (left) note(left); } catch (e) { note((e as Error).message); }
      if (over) break;
      if (set.matches !== 'all' && played >= (set.matches ?? 1)) break;
      if (set.tokens !== undefined && set.tokens - tokens < largest) { over = `${count(set.tokens - tokens)} tokens are left, and a match has taken ${count(largest)}`; break; }
    }
    out([`Played ${played} match${played === 1 ? '' : 'es'}`, spent()].filter(Boolean).join(', ') + (over ? `. Stopped: ${over}.` : '.'));
    return broke ? 1 : 0;
  }
}
