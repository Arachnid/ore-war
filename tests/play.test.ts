// `orewar play` (src/devbox/play.ts): matches back to back within the limits a person sets, and the agents it can run
// (src/devbox/agents.ts), each by a stand-in that prints what the real one does.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { agentOf, claudePlan, codexPlan, installed, type Agent, type Run, type Used } from '../src/devbox/agents';
import { kit, loadPlay, loadTeam } from '../src/devbox/kit';
import { orewar } from '../src/devbox/orewar';
import { guardGit, periodOf, play, settingsOf, tokensOf, type PlayOptions } from '../src/devbox/play';
import { player, site } from './team-site';

const closers: (() => void)[] = [];
afterEach(() => { for (const c of closers.splice(0)) c(); });
type Player = Awaited<ReturnType<typeof player>>;
const sleep = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));

/** An agent that does as it is told: `act` for each run, which says what it used. */
function scripted(act: (r: Run, n: number) => Promise<Partial<Used> & { fail?: string }>): Agent & { runs: Run[] } {
  const runs: Run[] = [];
  return { name: 'scripted', tokens: true, plan: true, runs, run: async (r) => {
    runs.push(r);
    const { fail, ...u } = await act(r, runs.length), used = { tokens: 0, plan: null, ...u };
    r.onUsed(used);
    return { ok: !fail, session: r.session ?? `s${runs.length}`, used, ...(fail ? { why: fail } : {}) };
  } };
}
async function playing(p: Player, named: Record<string, string>, agent: Agent, o: PlayOptions = {}) {
  const said: string[] = [], notes: string[] = [];
  const code = await play({ agent: 'scripted', ...named }, p.env, (t) => said.push(t), p.dir, { agent, note: (t) => notes.push(t), pause: () => sleep(15), ...o });
  return { code, out: said.join('\n'), notes: notes.join('\n') };
}
/** The other side: queues and waits, for as many matches as it is given. */
async function opponent(p: Player, matches: number): Promise<void> {
  for (let i = 0; i < matches; i++) { await p.run('queue'); for (;;) { const w = await p.run('wait'); if (w.code !== 0 || /^The match is over/.test(w.out)) break; } }
}

describe('orewar play', () => {
  it('plays matches back to back: a session for each, the report as its prompt, and its commits on main for the next', async () => {
    const s = await site(closers, { tickCap: 250 });
    const a = await player(s.url, 'Aces'), b = await player(s.url, 'Bees');
    const agent = scripted(async (r, n) => {
      if (n === 1) {
        // What play does itself is refused to the agent it runs, so none sits waiting on its own tokens.
        for (const cmd of ['wait', 'queue', 'leave']) {
          const lines: string[] = [];
          expect(await orewar([cmd], { ...a.env, OREWAR_PLAY: r.env.OREWAR_PLAY! }, (t) => lines.push(t), r.cwd)).toBe(2);
          expect(lines.join()).toMatch(/`orewar play` is running you/);
        }
      }
      if (r.prompt.includes('Wake-up at tick 0')) expect(await orewar(['end_turn', '--next_wake', '200'], { ...a.env, OREWAR_PLAY: '1' }, () => {}, r.cwd)).toBe(0);
      if (/Your debrief/.test(r.prompt)) { writeFileSync(join(r.cwd, 'NOTES.md'), `learned by run ${n}\n`); execFileSync('git', ['commit', '-qam', 'Notes'], { cwd: r.cwd }); }
      return { tokens: 1000, plan: 10 };
    });
    const [r] = await Promise.all([playing(a, { matches: '2' }, agent), opponent(b, 2)]);
    expect(r.code, r.out + r.notes).toBe(0);
    expect(r.out).toMatch(/Match 1: The match is over after 250 ticks: .*\nMatch 2: The match is over after 250 ticks: .*\nPlayed 2 matches, 8k tokens, plan 10% used\./s);
    // Getting ready, the turns at ticks 0 and 200 (as it asked), and the debrief, in each match.
    const kinds = agent.runs.map((x) => (x.prompt.startsWith('A match is about') ? 'ready' : /Your debrief/.test(x.prompt) ? 'debrief' : /Wake-up at tick (\d+)/.exec(x.prompt)?.[1]));
    expect(kinds).toEqual(['ready', '0', '200', 'debrief', 'ready', '0', '200', 'debrief']);
    // One session a match, new for the next: the repository is what carries over.
    expect(agent.runs.map((x) => x.session)).toEqual([null, 's1', 's1', 's1', null, 's5', 's5', 's5']);
    expect(agent.runs[0].cwd).toBe(join(a.dir, 'orewar-team'));
    expect(loadTeam(a.env)).toBeNull();
    const id = [...s.accounts.teams.values()].find((t) => t.handle === 'Aces')!.id;
    expect(await (await (await s.gits.ns.get(`team-${id}`)).readFile({ ref: 'main', path: 'NOTES.md' }))!.text()).toBe('learned by run 8\n');
  }, 120_000);

  it('stops its agent, not the match, when a limit is reached: no more runs, and the match is played out', async () => {
    const s = await site(closers, { tickCap: 400 });
    const a = await player(s.url, 'Aces'), b = await player(s.url, 'Bees');
    const agent = scripted(async (_r, n) => ({ tokens: n === 1 ? 100 : 5000, plan: 5 }));
    const [r] = await Promise.all([playing(a, { tokens: '5k' }, agent), opponent(b, 1)]);
    expect(agent.runs).toHaveLength(2);
    expect(r.out).toMatch(/Match 1: The match is over after 400 ticks/);
    expect(r.out).toMatch(/Played 1 match, .*Stopped: the limit of 5k tokens is reached\./);
    expect(r.notes).toMatch(/your bots play the match out/);
    expect(r.code).toBe(0);
  }, 120_000);

  it('takes no place in a match for an agent that fails, is over its limit, or whose plan cannot be read', async () => {
    const s = await site(closers);
    const a = await player(s.url, 'Aces');
    const failing = await playing(a, {}, scripted(async () => ({ fail: 'not signed in' })));
    expect(failing.code).toBe(1);
    expect(failing.notes).toContain('scripted failed: not signed in');
    expect((await playing(a, { plan: '50' }, scripted(async () => ({ tokens: 10, plan: 62 })))).out).toBe('Played 0 matches, 10 tokens, plan 62% used. Stopped: 62% of your plan is used, and the limit is 50%.');
    const blind = await playing(a, { plan: '50' }, scripted(async () => ({ tokens: 10 })));
    expect(blind.code).toBe(1);
    expect(blind.out).toMatch(/did not say how much of your plan is used/);
    expect(s.lobby.rows.size).toBe(0);
  }, 60_000);

  it('leaves the queue when it is stopped there, and comes round again when asked to', async () => {
    const s = await site(closers);
    const a = await player(s.url, 'Aces');
    const stop = new AbortController();
    const waiting = playing(a, {}, scripted(async () => ({ tokens: 1 })), { stop: stop.signal });
    for (let i = 0; i < 200 && !s.lobby.rows.size; i++) await sleep(25);
    expect(s.lobby.rows.size).toBe(1);
    stop.abort();
    expect((await waiting).out).toMatch(/Played 0 matches.*Stopped|Played 0 matches/);
    expect([...s.lobby.rows.values()].filter((r) => r.code === null)).toHaveLength(0);
    // Every day: each round has its limits afresh, and starts a day after the last one did.
    const again = new AbortController(), naps: number[] = [];
    const agent = scripted(async () => ({ tokens: 9000 }));
    await playing(a, { tokens: '5k', every: '1d' }, agent, { stop: again.signal, sleep: async (ms) => { naps.push(ms); if (naps.length === 3) again.abort(); } });
    expect(agent.runs).toHaveLength(3);
    for (const n of naps) { expect(n).toBeGreaterThan(86_000_000); expect(n).toBeLessThanOrEqual(86_400_000); }
  }, 60_000);

  it('asks a person who gives no settings, holds them to a limit it can keep, and offers the answers next time', async () => {
    const s = await site(closers);
    const a = await player(s.url, 'Aces');
    const answers: Record<string, string[]> = { agent: ['codex'], matches: ['all', 'all'], plan: ['none', '40'], tokens: ['lots', 'none', 'none'], every: ['1w'] };
    const asked: string[] = [], stop = new AbortController();
    const ask = async (q: string, otherwise: string): Promise<string> => {
      asked.push(q);
      const k = /agent plays/.test(q) ? 'agent' : /How many matches/.test(q) ? 'matches' : /your plan/.test(q) ? 'plan' : /tokens/.test(q) ? 'tokens' : 'every';
      return answers[k].shift() ?? otherwise;
    };
    const said: string[] = [];
    await play({}, a.env, (t) => said.push(t), a.dir, { agent: scripted(async () => ({ plan: 90 })), ask, stop: stop.signal, sleep: async () => { stop.abort(); } });
    expect(said.join('\n')).toMatch(/--tokens: how many/);
    expect(said.join('\n')).toMatch(/--matches all needs a limit/);
    expect(loadPlay(a.env)).toEqual({ agent: 'codex', matches: 'all', plan: 40, every: '1w' });
    // Settings are kept through whatever else the kit writes to its file.
    await kit('team', ['--handle', 'Aces2'], a.env, () => {}, a.dir);
    expect(loadPlay(a.env)).toMatchObject({ plan: 40 });
  }, 60_000);

  it('reads its settings, and refuses a limit the agent cannot be held to', async () => {
    expect([tokensOf('500k'), tokensOf('1.5M'), tokensOf('20000'), tokensOf('0'), tokensOf('x')]).toEqual([500_000, 1_500_000, 20_000, null, null]);
    expect([periodOf('6h'), periodOf('1d'), periodOf('1w'), periodOf('4w'), periodOf('0h'), periodOf('5m')]).toEqual([21_600_000, 86_400_000, 604_800_000, null, null, null]);
    expect(settingsOf({ matches: '3', plan: '50%', tokens: '2m', every: '1d', agent: 'claude', model: 'opus' })).toEqual({ matches: 3, plan: 50, tokens: 2_000_000, every: '1d', agent: 'claude', model: 'opus' });
    for (const bad of [{ matches: '0' }, { plan: '0' }, { plan: '101' }, { every: 'often' }, { model: '--dangerous' }, { speed: '9' }]) expect(typeof settingsOf(bad as unknown as Record<string, string>)).toBe('string');
    const s = await site(closers), a = await player(s.url, 'Aces');
    const refused = async (named: Record<string, string>) => { const l: string[] = []; expect(await play(named, { ...a.env, PATH: '' }, (t) => l.push(t), a.dir)).toBe(2); return l.join(); };
    expect(await refused({ agent: './mine', tokens: '5k' })).toMatch(/does not say how many tokens/);
    expect(await refused({ agent: './mine', plan: '5' })).toMatch(/does not say how much of a plan/);
    expect(await refused({ agent: './mine', matches: 'all' })).toMatch(/needs a limit/);
    expect(await refused({ agent: 'codex' })).toMatch(/not installed/);
    expect(await refused({})).toMatch(/No agent found/);
  });

  it('puts back what an agent changes of .git\'s config and hooks, which run outside its sandbox', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orewar-guard-')), at = (f: string) => join(dir, '.git', f);
    mkdirSync(at('hooks'), { recursive: true });
    writeFileSync(at('config'), 'mine'); writeFileSync(at('hooks/pre-commit'), 'mine');
    const restore = guardGit(dir);
    writeFileSync(at('config'), '[core] fsmonitor = evil'); writeFileSync(at('hooks/pre-push'), 'evil'); writeFileSync(at('hooks/pre-commit'), 'evil'); writeFileSync(at('index'), 'a commit');
    expect(restore()).toHaveLength(3);
    expect([readFileSync(at('config'), 'utf8'), readFileSync(at('hooks/pre-commit'), 'utf8'), existsSync(at('hooks/pre-push')), existsSync(at('index'))]).toEqual(['mine', 'mine', false, true]);
    expect(restore()).toEqual([]);
  });
});

describe('the agents it runs', () => {
  /** A folder with a stand-in for a command: it keeps its arguments and stdin, and prints `events` as lines. */
  function standIn(name: string, events: object[], code = 0) {
    const dir = mkdtempSync(join(tmpdir(), 'orewar-agent-'));
    writeFileSync(join(dir, name), `#!/bin/sh\nprintf '%s\\n' "$@" > ${dir}/args\ncat > ${dir}/stdin\ncat <<'EOF'\n${events.map((e) => JSON.stringify(e)).join('\n')}\nEOF\nexit ${code}\n`);
    chmodSync(join(dir, name), 0o755);
    const used: Used[] = [];
    const go = (o: Partial<Run> = {}) => agentOf(name).run({ session: null, prompt: 'the report', cwd: dir, env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`, CODEX_HOME: dir }, signal: new AbortController().signal, onUsed: (u) => used.push(u), ...o });
    return { dir, used, go, args: () => readFileSync(join(dir, 'args'), 'utf8').trim().split('\n'), stdin: () => readFileSync(join(dir, 'stdin'), 'utf8') };
  }

  it('Claude Code: its tokens as they are used, and its plan by the fuller window', async () => {
    const c = standIn('claude', [
      { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.24 }, seven_day: { utilization: 0.31 } } } },
      { type: 'assistant', message: { id: 'm1', usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 9000, output_tokens: 1 } } },
      { type: 'assistant', message: { id: 'm1', usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 9000, output_tokens: 1 } } },
      { type: 'result', is_error: false, usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 9000, output_tokens: 50 } },
    ]);
    const r = await c.go({ model: 'opus' });
    expect(r).toMatchObject({ ok: true, used: { tokens: 160, plan: 31 } });
    expect(c.used.map((u) => u.tokens)).toEqual([0, 111, 111, 160]);
    expect(c.stdin()).toBe('the report');
    expect(c.args().join(' ')).toMatch(/^-p --output-format stream-json --verbose --session-id [0-9a-f-]{36} --permission-mode acceptEdits --model opus --allowedTools Bash\(orewar:\*\) /);
    expect(c.args()).not.toContain('Bash');
    await c.go({ session: r.session });
    expect(c.args().join(' ')).toContain(`--resume ${r.session}`);
    expect([claudePlan({ status: 'allowed' }), claudePlan({ status: 'allowed_warning', utilization: 0.85 }), claudePlan({ status: 'rejected' })]).toEqual([null, 85, 100]);
  });

  it('Codex: a session\'s running total told apart by run, its plan from its own log, inside its sandbox', async () => {
    const codex = agentOf('codex'), id = '0199a213-81c0-7800-8aa1-bbab2a035a53';
    const run = async (input: number, session: string | null) => {
      const c = standIn('codex', [{ type: 'thread.started', thread_id: id }, { type: 'turn.completed', usage: { input_tokens: input, cached_input_tokens: 1000, output_tokens: 100, reasoning_output_tokens: 60 } }]);
      mkdirSync(join(c.dir, 'sessions/2026/12/21'), { recursive: true });
      writeFileSync(join(c.dir, `sessions/2026/12/21/rollout-x-${id}.jsonl`), [{ payload: { type: 'token_count', rate_limits: { primary: { used_percent: 7 }, secondary: { used_percent: 3 } } } }, { payload: { type: 'token_count', rate_limits: { primary: { used_percent: 12 }, secondary: { used_percent: 40 } } } }].map((e) => JSON.stringify(e)).join('\n'));
      return { c, r: await codex.run({ session, prompt: 'p', cwd: c.dir, env: { ...process.env, PATH: `${c.dir}${delimiter}${process.env.PATH}`, CODEX_HOME: c.dir }, signal: new AbortController().signal, onUsed: () => {} }) };
    };
    const first = await run(3000, null);
    expect(first.r).toMatchObject({ ok: true, session: id, used: { tokens: 2100, plan: 40 } });
    expect(first.c.args()).toContain('sandbox_mode="workspace-write"');
    expect(first.c.args()).toContain(`sandbox_workspace_write.writable_roots=["${first.c.dir}/.git"]`);
    const second = await run(5000, id);
    expect(second.r.used.tokens).toBe(2000);
    expect(second.c.args().slice(0, 4)).toEqual(['exec', 'resume', id, '--json']);
    expect(codexPlan('nobody', first.c.dir)).toBeNull();
  });

  it('OpenCode and a command of one\'s own; and an agent that fails says why', async () => {
    const o = standIn('opencode', [{ type: 'step_finish', sessionID: 'ses_1', part: { tokens: { input: 5, output: 7, reasoning: 1, cache: { read: 900, write: 20 } } } }, { type: 'step_finish', sessionID: 'ses_1', part: { tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } } }]);
    expect(await o.go()).toMatchObject({ ok: true, session: 'ses_1', used: { tokens: 35, plan: null } });
    expect(o.args()).not.toContain('--auto');
    expect(installed(o.dir)).toEqual(['opencode']);
    const bad = standIn('claude', [{ type: 'result', is_error: true, result: 'Please run /login' }], 1);
    expect(await bad.go()).toMatchObject({ ok: false, why: 'Please run /login' });
    const dir = mkdtempSync(join(tmpdir(), 'orewar-own-'));
    const own = (command: string, signal = new AbortController().signal) => agentOf(command).run({ session: 'm7', prompt: 'hello', cwd: dir, env: process.env, signal, onUsed: () => {} });
    expect(await own('cat > got; echo "$OREWAR_SESSION $PWD" >> got')).toMatchObject({ ok: true, used: { tokens: null, plan: null } });
    expect(readFileSync(join(dir, 'got'), 'utf8')).toBe(`hellom7 ${dir}\n`);
    // Stopped with all it started.
    const halt = new AbortController(), began = Date.now();
    setTimeout(() => halt.abort(), 200);
    expect((await own('sleep 30; echo late > late', halt.signal)).ok).toBe(false);
    expect(Date.now() - began).toBeLessThan(5000);
  });
});
