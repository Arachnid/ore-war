// Orewar@home (src/devbox/home.ts, idle.ts, local-model.ts; cloud/src/lobby.ts, ladder.ts): idle machines play ranked
// matches with local models, in a pool of their own, rated on a board of their own.
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { TeamRow } from '../cloud/src/accounts';
import { ladderOf, ladderPage } from '../cloud/src/ladder';
import { IDLE_DEFAULTS, idleNow, linuxMains, macGpuBusy, macIdle, macMains, nvidiaBusy, rocmBusy, systemProbes, type Probes } from '../src/devbox/idle';
import { findModel } from '../src/devbox/local-model';
import { loadTeam } from '../src/devbox/kit';
import { homeKey, type LadderPage } from '../src/server/api';
import { parseReplay } from '../src/replay/reader';
import { player, site } from './team-site';

const closers: (() => void)[] = [];
afterEach(() => { for (const c of closers.splice(0)) c(); });

/** Probes that say what they are told. */
const probes = (s: { input?: number | null; gpu?: number | null; mains?: boolean | null }): Probes => ({
  inputIdle: async () => ({ value: s.input === undefined ? 3600 : s.input, how: 'test' }),
  gpuBusy: async () => ({ value: s.gpu === undefined ? 0 : s.gpu, how: 'test' }),
  onMains: async () => ({ value: s.mains === undefined ? true : s.mains, how: 'test' }),
});

describe('whether a machine is idle', () => {
  it('reads each system\'s own report', () => {
    expect(macIdle('| |   "HIDIdleTime" = 734012345678\n')).toBeCloseTo(734.01, 1);
    expect(macIdle('nothing')).toBeNull();
    expect(nvidiaBusy('3\n87\n')).toBe(87);
    expect(nvidiaBusy('')).toBeNull();
    expect(rocmBusy('device,GPU use (%)\ncard0,12\ncard1,40\n')).toBe(40);
    expect(macGpuBusy('"PerformanceStatistics" = {"Device Utilization %"=31,"Renderer Utilization %"=9}')).toBe(31);
    expect(macMains("Now drawing from 'AC Power'\n -InternalBattery-0")).toBe(true);
    expect(macMains("Now drawing from 'Battery Power'")).toBe(false);
  });

  it('reads Linux\'s power supplies: mains online, a battery discharging, or none at all', () => {
    const dir = mkdtempSync(join(tmpdir(), 'power-'));
    const supply = (name: string, files: Record<string, string>): void => { mkdirSync(join(dir, name)); for (const [f, v] of Object.entries(files)) writeFileSync(join(dir, name, f), `${v}\n`); };
    expect(linuxMains(join(dir, 'none'))).toBe(true);
    expect(linuxMains(dir)).toBe(true); // a desktop: no battery
    supply('BAT0', { type: 'Battery', status: 'Discharging' });
    supply('AC', { type: 'Mains', online: '0' });
    expect(linuxMains(dir)).toBe(false);
    writeFileSync(join(dir, 'AC', 'online'), '1\n');
    expect(linuxMains(dir)).toBe(true);
  });

  it('is idle only with nobody at it, its GPU free and on mains; its own thinking is not counted against it', async () => {
    expect(await idleNow(probes({}), IDLE_DEFAULTS)).toMatchObject({ idle: true, why: 'idle' });
    expect((await idleNow(probes({ input: 30 }), IDLE_DEFAULTS)).why).toBe('in use (input 30 s ago, waiting for 10 min)');
    expect((await idleNow(probes({ gpu: 95 }), IDLE_DEFAULTS)).why).toBe('GPU busy (95%)');
    expect((await idleNow(probes({ gpu: 95 }), IDLE_DEFAULTS, true)).idle).toBe(true);
    expect((await idleNow(probes({ mains: false, input: 5 }), IDLE_DEFAULTS)).why).toBe('in use (input 5 s ago, waiting for 10 min); on battery');
    // What a machine cannot read does not keep it waiting.
    expect((await idleNow(probes({ input: null, gpu: null }), IDLE_DEFAULTS)).idle).toBe(true);
  });

  it('asks each system its own way', async () => {
    const asked: string[] = [];
    const exec = async (cmd: string, args: string[]) => {
      asked.push([cmd, ...args].join(' '));
      if (cmd === 'ioreg' && args.includes('IOHIDSystem')) return '"HIDIdleTime" = 900000000000';
      if (cmd === 'pmset') return "Now drawing from 'AC Power'";
      if (cmd === 'powershell.exe') return args.join(' ').includes('GetLastInputInfo') ? '12000\r\n' : '1\r\n';
      return null;
    };
    const mac = systemProbes('darwin', exec);
    expect((await mac.inputIdle()).value).toBe(900);
    expect(await mac.onMains()).toEqual({ value: true, how: 'pmset' });
    expect((await mac.gpuBusy()).how).toMatch(/no GPU tool found/);
    const win = systemProbes('win32', exec);
    expect((await win.inputIdle()).value).toBe(12);
    expect((await win.onMains()).value).toBe(false); // BatteryStatus 1: discharging
    const linux = systemProbes('linux', exec);
    expect((await linux.inputIdle()).how).toMatch(/xprintidle|logind|no screen session/);
    expect(asked).toContain('nvidia-smi --query-gpu=utilization.gpu --format=csv,noheader,nounits');
  });
});

/** A model server on this machine, as Ollama is: its models, a digest each, and a model that writes a line and ends
 *  its turn, every time. `calls` counts its completions. */
function ollama(models: Record<string, string>, say = 'Two miners to the north, then a relay.') {
  const state = { calls: 0 };
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith('/v1/models')) return Response.json({ object: 'list', data: Object.keys(models).map((id) => ({ id, object: 'model' })) });
    if (url.endsWith('/api/tags')) return Response.json({ models: Object.entries(models).map(([name, digest]) => ({ name, model: name, digest })) });
    if (url.endsWith('/chat/completions')) {
      state.calls++;
      const body = JSON.parse(String(init?.body)) as { tools?: { function: { name: string } }[]; messages: unknown[] };
      expect(body.tools?.map((t) => t.function.name)).toContain('end_turn');
      return Response.json({ choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: say, tool_calls: [{ id: `c${state.calls}`, type: 'function', function: { name: 'end_turn', arguments: '{}' } }] } }], usage: { prompt_tokens: 1000, completion_tokens: 20 } });
    }
    return new Response('not here', { status: 404 });
  }) as typeof fetch;
  return { fetcher, state };
}
const QWEN = 'a'.repeat(64), LLAMA = 'b'.repeat(64);

describe('a local model', () => {
  it('is found at its server, with its weights\' digest where the server gives one', async () => {
    const { fetcher } = ollama({ 'qwen3:32b': QWEN });
    expect(await findModel('http://127.0.0.1:11434/v1/', 'qwen3:32b', fetcher)).toEqual({ model: 'qwen3:32b', digest: QWEN, endpoint: 'http://127.0.0.1:11434/v1' });
    await expect(findModel('http://127.0.0.1:11434/v1', 'llama3', fetcher)).rejects.toThrow('http://127.0.0.1:11434/v1 has no model "llama3". It has: qwen3:32b.');
    const down = (async () => { throw new Error('connect ECONNREFUSED'); }) as typeof fetch;
    await expect(findModel('http://127.0.0.1:11434/v1', 'x', down)).rejects.toThrow(/^no model server answers at http:\/\/127\.0\.0\.1:11434\/v1 \(connect ECONNREFUSED\)\. Start one/);
  });
});

describe('orewar home', () => {
  it('says what it would play with, and whether the machine is idle, without queueing', async () => {
    const s = await site(closers);
    const a = await player(s.url, 'Aces');
    const { fetcher } = ollama({ 'qwen3:32b': QWEN });
    const r = await a.run('home', '--model', 'qwen3:32b', '--check', { home: { probes: probes({ input: 40 }), fetchModel: fetcher } });
    expect(r.code, r.out + a.notes.join('\n')).toBe(0);
    expect(a.notes.join('\n')).toContain(`Would play as Aces on ${s.url}, with qwen3:32b (weights aaaaaaaaaaaa) at http://127.0.0.1:11434/v1.`);
    expect(a.notes.join('\n')).toContain('Not idle now: in use (input 40 s ago, waiting for 10 min). It would wait.');
    expect(s.lobby.rows.size).toBe(0);
    const nobody = await player(s.url);
    expect((await nobody.run('home', '--model', 'x', { home: { fetchModel: fetcher } })).code).toBe(2);
    expect(nobody.notes).toEqual(['Sign your team in first: `orewar login`. Your machine plays as your team, in the @home pool.']);
    expect((await a.run('home')).out).toMatch(/^say which local model: orewar home --model <name>/);
    expect((await a.run('home', '--model', 'x', '--gpu-busy', 'lots')).out).toBe('--idle-minutes, --gpu-busy and --context take a positive number');
  });

  it('plays two idle machines\' local models against each other, in a pool of their own, and puts them on the @home board', async () => {
    const s = await site(closers, { tickCap: 250 });
    const a = await player(s.url, 'Aces'), b = await player(s.url, 'Bees'), c = await player(s.url, 'Cees');
    const qwen = ollama({ 'qwen3:32b': QWEN }), llama = ollama({ 'llama3.3:70b': LLAMA }, 'Hold the ridge.');
    // A team in the ranked queue is never paired with a machine at home.
    expect((await c.run('queue')).code).toBe(0);
    const [ra, rb] = await Promise.all([
      a.run('home', '--model', 'qwen3:32b', '--once', { home: { probes: probes({}), fetchModel: qwen.fetcher, pollMs: 10 } }),
      b.run('home', '--model', 'llama3.3:70b', '--once', { home: { probes: probes({}), fetchModel: llama.fetcher, pollMs: 10 } }),
    ]);
    expect(ra.code, a.notes.join('\n')).toBe(0);
    expect(rb.code, b.notes.join('\n')).toBe(0);
    expect(a.notes.join('\n')).toMatch(/Aces is in the @home queue with qwen3:32b/);
    expect(a.notes.join('\n')).toMatch(/Paired with Bees for a ranked match/);
    expect(a.notes.at(-1)).toMatch(/^The match is over after 250 ticks: (you won|you lost|a draw)\.$/);
    expect(qwen.state.calls).toBeGreaterThan(0);
    expect(llama.state.calls).toBeGreaterThan(0);
    // The team in the ranked queue is still waiting there.
    expect(s.lobby.rows.has((await s.accounts.teamByHandle('Cees'))!.id)).toBe(true);
    expect(loadTeam(c.env)!.queued).toBe(true);
    const row = [...s.store.rows.values()].find((r) => r.ranked && r.home)!;
    expect(row.home!.map((m) => m.model).sort()).toEqual(['llama3.3:70b', 'qwen3:32b']);
    expect(row.status).toBe('playing');
    // The local model's words go with each turn it ends, for spectators once the match is over.
    const runner = [...s.runners.values()][0].runner;
    await runner.done;
    const replay = parseReplay(runner.replay()!);
    const said = replay.wakes.flatMap((w) => w.transcript).filter((t) => (t as { role?: string }).role === 'assistant').map((t) => JSON.stringify(t));
    expect(said.some((t) => t.includes('Two miners to the north, then a relay.'))).toBe(true);
    expect(said.some((t) => t.includes('Hold the ridge.'))).toBe(true);

    // On the board: by local model, in no team's place.
    const [ida, idb] = [(await s.accounts.teamByHandle('Aces'))!.id, (await s.accounts.teamByHandle('Bees'))!.id];
    const sides = row.teams[0] === ida ? row.home! : [row.home![1], row.home![0]];
    for (let i = 0; i < 6; i++) s.ranked.push({ id: `h${i}`, finished: i + 1, teams: [ida, idb], places: [0, 1], home: [sides[0], sides[1]] });
    const ladder = await (await fetch(`${s.url}/api/ladder`)).json() as LadderPage;
    expect(ladder.teams).toEqual([]);
    expect(ladder.placement).toEqual([]);
    expect(ladder.home.map((h) => h.model)).toEqual(['qwen3:32b', 'llama3.3:70b']);
    expect(ladder.home[0]).toMatchObject({ digest: QWEN, matches: 6, wins: 6, machines: 1 });
    expect(ladder.home[0].rating).toBeGreaterThan(ladder.home[1].rating!);
  }, 120_000);

  it('lets the local model sleep while someone is at the machine, and leaves the queue', async () => {
    const s = await site(closers);
    const a = await player(s.url, 'Aces');
    const qwen = ollama({ 'qwen3:32b': QWEN });
    const at = { input: 3600 as number };
    const stop = new AbortController();
    const looking: Probes = { ...probes({}), inputIdle: async () => ({ value: at.input, how: 'test' }) };
    const ran = a.run('home', '--model', 'qwen3:32b', { home: { probes: looking, fetchModel: qwen.fetcher, signal: stop.signal, pollMs: 10 } });
    await expect.poll(() => s.lobby.rows.size, { timeout: 5_000 }).toBe(1);
    // Someone comes back: out of the queue.
    at.input = 1;
    await expect.poll(() => s.lobby.rows.size, { timeout: 5_000 }).toBe(0);
    expect(a.notes.join('\n')).toMatch(/Out of the queue: in use \(input 1 s ago/);
    stop.abort();
    expect((await ran).code).toBe(0);
    expect(qwen.state.calls).toBe(0);
  });
});

describe('the @home board', () => {
  const team = (id: string): TeamRow => ({ id, handle: id, model: null, githubId: 1, githubLogin: id, githubCreated: 0, created: 1, dms: true });
  it('rates local models by name and weights, never teams, and lists a model played only against itself', () => {
    const q = { model: 'Qwen3:32B', digest: QWEN }, q2 = { model: 'qwen3:32b', digest: QWEN }, l = { model: 'llama3.3:70b', digest: null };
    const results = [
      { id: 'x1', finished: 1, teams: ['t1', 't2'] as [string, string], places: [0, 1] as [number, number], home: [q, l] as [typeof q, typeof l] },
      { id: 'x2', finished: 2, teams: ['t3', 't1'] as [string, string], places: [0, 1] as [number, number], home: [q2, q] as [typeof q, typeof q] },
      { id: 'y1', finished: 3, teams: ['t1', 't2'] as [string, string], places: [0, 1] as [number, number] },
    ];
    const l8 = ladderOf(results, [team('t1'), team('t2'), team('t3')]);
    expect(homeKey(q)).toBe(homeKey(q2));
    expect(homeKey(l)).toBe('llama3.3:70b@unknown');
    const page = ladderPage(l8, 0);
    expect(page.home).toEqual([
      expect.objectContaining({ model: 'Qwen3:32B', digest: QWEN, matches: 1, wins: 1, machines: 2, rating: null }),
      expect.objectContaining({ model: 'llama3.3:70b', digest: null, matches: 1, losses: 1, machines: 1 }),
    ]);
    // The team ladder counts only the match that was not at home.
    expect(page.placement.map((t) => [t.handle, t.matches])).toEqual([['t1', 1], ['t2', 1]]);
  });
});
