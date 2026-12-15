// While a live match waits on its agents, watchers see what each is doing: the dev box's OpenCode session read as
// the turn runs, carried by runMatch and the runner, relayed to the viewer, and shown in its feed.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { OpenCodeHarness, liveSteps } from '../src/devbox/opencode';
import type { Agent, WakeRecord } from '../src/harness/agent';
import { LIVE, callText, newest, tail, type AgentActivity } from '../src/harness/live';
import { runMatch } from '../src/harness/match';
import { OutsideAgent, type OutsideHarness } from '../src/harness/outside';
import { ScriptedAgent } from '../src/harness/scripted';
import { TurnDoor } from '../src/harness/door';
import { Runner } from '../src/server/runner';
import type { ReplayLine } from '../src/replay/format';
import { parseReplayLines } from '../src/replay/reader';
import { busyFor, doingNow, elapsed, waitingOn, waitingText } from '../viewer/src/activity-view';
import type { LiveState } from '../viewer/src/controller';
import { DevSource, LiveSession, SocketSource, recordedActivity, replayEvents, stepsOf, type SocketLike } from '../viewer/src/live';
import { liveText } from '../viewer/src/live-view';
import { agentMatch } from './fixtures/agent-match';

const faultline = () => JSON.parse(readFileSync(join(__dirname, '../maps/faultline.json'), 'utf8'));
let agents: ReplayLine[];
beforeAll(async () => { agents = parseReplayLines(await agentMatch(400)); });
afterEach(() => { vi.useRealTimers(); });

describe('live steps', () => {
  it('keeps the newest steps, the end of long text and the start of a long call', () => {
    expect(tail('  short  ', 10)).toBe('short');
    expect(tail('abcdefghij', 5)).toBe('…ghij');
    expect(callText('bash', { command: 'orewar status' })).toBe('orewar status');
    expect(callText('read', { filePath: '/work/NOTES.md' })).toBe('/work/NOTES.md');
    expect(callText('x', {})).toBe('');
    expect(callText('x', { a: 1 })).toBe('{"a":1}');
    expect(callText('bash', { command: 'x'.repeat(500) })).toHaveLength(LIVE.call);
    const many = Array.from({ length: 10 }, (_x, i) => ({ kind: 'say' as const, text: `s${i}` }));
    expect(newest([...many, { kind: 'think', text: '' }]).map((s) => s.text)).toEqual(['s4', 's5', 's6', 's7', 's8', 's9']);
  });

  it('reads OpenCode parts as steps: text, reasoning and each tool as it runs, finishes or fails', () => {
    const steps = liveSteps([{ info: { id: 'a', role: 'assistant' }, parts: [
      { type: 'step-start' }, { type: 'reasoning', text: 'hmm' },
      { type: 'tool', tool: 'bash', state: { status: 'running', input: { command: 'orewar status' } } },
      { type: 'tool', tool: 'bash', state: { status: 'completed', input: { command: 'ls' }, output: 'a\nb' } },
      { type: 'tool', tool: 'edit', state: { status: 'error', input: { filePath: 'x.ts' }, error: 'no such file' } },
      { type: 'tool', state: { status: 'pending' } },
      { type: 'text', text: 'done' },
    ] }]);
    expect(steps).toEqual([
      { kind: 'think', text: 'hmm' },
      { kind: 'tool', tool: 'bash', text: 'orewar status', state: 'running' },
      { kind: 'tool', tool: 'bash', text: 'ls', state: 'done', out: 'a\nb' },
      { kind: 'tool', tool: 'edit', text: 'x.ts', state: 'error', out: 'no such file' },
      { kind: 'tool', tool: 'tool', text: '', state: 'running' },
      { kind: 'say', text: 'done' },
    ]);
  });
});

describe('OpenCode read while a turn runs', () => {
  let open: http.Server | undefined;
  afterEach(() => { open?.close(); open = undefined; });

  it('tells the watcher the turn\'s newest steps as they change, from the newest messages only', async () => {
    const messages: { info: { id: string; role: string }; parts: unknown[] }[] = [{ info: { id: 'old', role: 'assistant' }, parts: [{ type: 'text', text: 'an earlier turn' }] }];
    const gets: string[] = [];
    let release: () => void = () => {};
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', async () => {
        const send = (v: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
        const path = req.url!.split('?')[0];
        if (req.method === 'POST' && path === '/session') return send({ id: 'ses_1' });
        if (req.method === 'GET' && path === '/session/ses_1/message') { gets.push(req.url!); return send(messages); }
        if (req.method === 'POST' && path === '/session/ses_1/message') {
          const mine = { info: { id: 'now', role: 'assistant' }, parts: [{ type: 'reasoning', text: 'thinking' }] as unknown[] };
          messages.push({ info: { id: 'u', role: 'user' }, parts: [{ type: 'text', text: JSON.parse(raw).parts[0].text }] }, mine);
          await new Promise<void>((ok) => { release = ok; });
          return send(mine);
        }
        send({});
      });
    });
    open = server;
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const h = new OpenCodeHarness({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, directory: '/work', model: 'm', livePollMs: 20 });
    const seen: string[][] = [];
    const turn = h.turn('go', new AbortController().signal, undefined, undefined, (steps) => seen.push(steps.map((s) => s.text)));
    await vi.waitFor(() => expect(seen).toEqual([['thinking']]));
    messages[messages.length - 1].parts.push({ type: 'tool', tool: 'bash', state: { status: 'running', input: { command: 'orewar status' } } });
    await vi.waitFor(() => expect(seen).toEqual([['thinking'], ['thinking', 'orewar status']]));
    await new Promise((ok) => setTimeout(ok, 80));
    expect(seen).toHaveLength(2); // nothing new, nothing said
    release();
    await turn;
    const n = seen.length;
    await new Promise((ok) => setTimeout(ok, 80));
    expect(seen).toHaveLength(n); // stops with the turn
    expect(gets.some((u) => u.includes(`limit=${LIVE.steps}`))).toBe(true);
  });
});

describe('runMatch while it waits on an agent', () => {
  it('says each agent is at work as it is woken, what it is doing, and that its turn is over', async () => {
    const seen: AgentActivity[] = [];
    let now = 1000;
    const busy: Agent = {
      model: 'm',
      async wake(_obs, tools, live): Promise<WakeRecord> {
        live?.([{ kind: 'think', text: 'plan' }]);
        await tools.call('end_turn', {});
        live?.([{ kind: 'think', text: 'plan' }, { kind: 'tool', tool: 'bash', text: 'orewar end_turn', state: 'done' }]);
        return { transcript: [], calls: 1, tokens: { input: 0, output: 0 } };
      },
    };
    await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 150 }, clock: () => (now += 10), onActivity: (a) => seen.push(a),
      secrets: ['sekrit-key'],
      factions: [{ name: 'a', model: 'm', prep: null, makeAgent: () => busy }, { name: 'b', model: 'scripted', prep: null, makeAgent: () => new ScriptedAgent(async () => {}) }] });
    const a0 = seen.filter((a) => a.faction === 0 && a.tick === 0);
    expect(a0.map((a) => [a.state, a.steps.length, a.commands])).toEqual([['working', 0, 0], ['working', 1, 0], ['working', 2, 1], ['done', 2, 1]]);
    expect(a0[0]).toMatchObject({ budget: expect.any(Number), since: expect.any(Number) });
    expect(a0.every((a) => a.since === a0[0].since && a.at >= a.since)).toBe(true);
    expect(seen.filter((a) => a.faction === 0).map((a) => a.tick)).toContain(100);
    // A side that says nothing while it works is still said to be at work and then done.
    expect(seen.filter((a) => a.faction === 1 && a.tick === 0).map((a) => a.state)).toEqual(['working', 'done']);
  });

  it('a dev box agent passes its harness\'s steps on', async () => {
    const harness: OutsideHarness = { turn: async (_p, _s, _t, _o, live) => { live?.([{ kind: 'say', text: 'hello sekrit-key' }]); return {}; } };
    const slot = new TurnDoor().slot('t');
    const seen: AgentActivity[] = [];
    await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 50 }, onActivity: (a) => seen.push(a), secrets: ['sekrit-key'],
      factions: [{ name: 'a', model: 'm', prep: null, makeAgent: () => new OutsideAgent({ model: 'm', harness, slot, budgets: { toolCallsPerWake: 12 }, turnMs: 5000 }) },
        { name: 'b', model: 'scripted', prep: null, makeAgent: () => new ScriptedAgent(async () => {}) }] });
    expect(seen.filter((a) => a.faction === 0).map((a) => a.steps.map((s) => s.text))).toEqual([[], ['hello [key]'], ['hello [key]']]);
  });
});

describe('the runner', () => {
  it('sends a dev box side\'s activity and keeps only the newest of each, putting stand-ins where the older ones were', () => {
    const r = new Runner();
    (r as any).match = { factions: [{ adapter: 'devbox' }, { adapter: 'scripted' }] };
    (r as any).secrets = ['tok-secret'];
    const a = (faction: number, text: string): AgentActivity => ({ faction, tick: 0, state: 'working', since: 1, at: 2, commands: 0, budget: 12, steps: [{ kind: 'say', text }] });
    (r as any).activity(a(0, 'one tok-secret'));
    (r as any).activity(a(1, 'scripted says nothing'));
    (r as any).activity(a(0, 'two'));
    expect(r.events).toEqual([
      { seq: 1, type: 'activity', faction: 0, stale: true },
      { seq: 2, type: 'activity', ...a(0, 'two') },
    ]);
    (r as any).events.length = 0; (r as any).activityAt = [];
    (r as any).activity(a(0, 'one tok-secret'));
    expect((r.events[0] as any).steps[0].text).toBe('one [key]');
  });
});

describe('the viewer, live', () => {
  it('shows what each agent is doing until its wake-up is in the lines, and nothing once the match is over', () => {
    vi.useFakeTimers();
    const source = new DevSource(agents, { rate: 100, batch: 20, byHand: true, activity: true });
    const session = new LiveSession(source);
    vi.advanceTimersByTime(0);
    expect(session.state.agents ?? []).toEqual([]);
    // The first wake-ups' activity comes before the lines that hold them.
    expect(source.send(0)).toBe(0);
    expect(session.state.agents?.map((a) => [a.faction, a.tick, a.state])).toEqual([[0, 0, 'working'], [1, 0, 'working'], [2, 0, 'working']]);
    expect(waitingOn(session.state as LiveState).map((a) => a.faction)).toEqual([0, 1, 2]);
    expect(source.send(1)).toBe(1);
    expect(session.state.agents).toEqual([]);
    // Up to the batch holding tick 100's wake-ups: their activity has come, and their lines not yet.
    source.send(4);
    expect(session.state.agents?.map((a) => a.tick)).toEqual([100, 100, 100]);
    expect(session.state.agents![0].steps.length).toBeGreaterThan(0);
    source.send(1);
    expect(session.state.agents).toEqual([]);
    source.send(1000);
    expect(session.state.phase).toBe('done');
    expect(session.state.agents).toEqual([]);
    session.close();
  });

  it('ignores an activity for a turn already in the lines, and one that arrives once the match is over', () => {
    vi.useFakeTimers();
    const source = new DevSource(agents, { rate: 100, batch: 20, byHand: true });
    const session = new LiveSession(source);
    vi.advanceTimersByTime(0);
    source.send(3);
    const wake = agents.find((l): l is Extract<ReplayLine, { k: 'wake' }> => l.k === 'wake' && l.tick === 0)!;
    (source as any).emit({ seq: 999, type: 'activity', ...recordedActivity(wake) });
    expect(session.state.agents).toEqual([]);
    (source as any).emit({ seq: 1000, type: 'activity', faction: 0, stale: true });
    expect(session.state.agents).toEqual([]);
    session.close();
  });

  it('a recorded match shows each wake-up\'s last steps before its lines, only when asked', () => {
    const plain = replayEvents(agents, 20), shown = replayEvents(agents, 20, true);
    expect(plain.some((e) => e.type === 'activity')).toBe(false);
    const acts = shown.filter((e) => e.type === 'activity') as any[];
    expect(acts.length).toBe(agents.filter((l) => l.k === 'wake').length);
    const at = shown.findIndex((e) => e.type === 'activity');
    expect(shown[at + 3].type).toBe('lines');
    expect(stepsOf([{ kind: 'notice', text: 'x' }, { kind: 'raw', text: 'y' }, { kind: 'call', name: 'n', summary: 's', args: '' }, { kind: 'call', name: 'e', summary: 's', args: '', result: 'bad', isError: true }]))
      .toEqual([{ kind: 'tool', tool: 'n', text: 's', state: 'running' }, { kind: 'tool', tool: 'e', text: 's', state: 'error', out: 'bad' }]);
  });

  it('the socket hands on each faction\'s newest activity once, without moving where the lines resume from', () => {
    let socket: SocketLike & { send(v: unknown): void } = null as never;
    vi.useFakeTimers();
    const src = new SocketSource('ws://x/live', { connect: () => (socket = { onopen: null, onmessage: null, onclose: null, onerror: null, close() {}, send(v) { this.onmessage!({ data: JSON.stringify(v) }); } }) });
    const got: [number, string][] = [];
    src.onActivity((a) => got.push([a.faction, a.steps[0]?.text ?? '']));
    vi.advanceTimersByTime(0);
    socket.onopen!({});
    const act = (seq: number, faction: number, text: string) => ({ seq, type: 'activity', faction, tick: 0, state: 'working', since: 1, at: 2, commands: 0, budget: 12, steps: [{ kind: 'say', text }] });
    socket.send(act(5, 0, 'a')); socket.send(act(5, 0, 'again')); socket.send(act(6, 1, 'b')); socket.send(act(4, 1, 'older'));
    socket.send({ seq: 7, type: 'activity', faction: 0, stale: true }); socket.send({ seq: 8, type: 'activity', faction: 0, steps: 'no' });
    expect(got).toEqual([[0, 'a'], [1, 'b']]);
    expect(src.seq).toBe(0);
    src.close();
  });
});

describe('the words', () => {
  const base: AgentActivity = { faction: 0, tick: 1570, state: 'working', since: 10_000, at: 15_000, commands: 3, budget: 12, steps: [] };
  const names = ['Opus', 'Haiku'];
  it('says who the match waits on, what it is doing and for how long', () => {
    expect(elapsed(42_500)).toBe('0:42');
    expect(elapsed(725_000)).toBe('12:05');
    expect(elapsed(-5)).toBe('0:00');
    expect(busyFor(base, 12_000)).toBe(5_000); // a clock behind the runner's still shows what the runner said
    expect(busyFor(base, 52_000)).toBe(42_000);
    expect(doingNow(base)).toBe('reading its report');
    expect(doingNow({ ...base, paused: 'no reply from the model within 300 s' })).toBe('its model provider is down, so the game is paused');
    expect(doingNow({ ...base, steps: [{ kind: 'think', text: 'x' }] })).toBe('thinking');
    expect(doingNow({ ...base, steps: [{ kind: 'say', text: 'x' }] })).toBe('writing');
    expect(doingNow({ ...base, steps: [{ kind: 'tool', tool: 'bash', text: 'orewar status\nmore', state: 'running' }] })).toBe('running orewar status');
    expect(doingNow({ ...base, steps: [{ kind: 'tool', tool: 'bash', text: 'ls', state: 'done' }] })).toBe('ran ls');
    const name = (f: number) => names[f];
    expect(waitingText([], name)).toBe('');
    expect(waitingText([base], name)).toBe('Waiting on Opus: reading its report');
    expect(waitingText([base, { ...base, faction: 1 }], name)).toBe('Waiting on Opus and Haiku');
    expect(waitingText([{ ...base, steps: [{ kind: 'tool', tool: 'bash', text: 'x'.repeat(100), state: 'running' }] }], name)).toMatch(/^Waiting on Opus: running x+…$/);
  });

  it('the live mark says who the match is waiting on, and only while it runs', () => {
    const live: LiveState = { phase: 'running', tick: 1570, tickCap: 3000, spend: [], following: true, error: null, connected: true, agents: [base, { ...base, faction: 1, state: 'done' }] };
    expect(liveText(live, names).detail).toBe('waiting on Opus · tick 1570 / 3000');
    expect(liveText(live).detail).toBe('waiting on faction 0 · tick 1570 / 3000');
    expect(waitingOn({ ...live, phase: 'done' })).toEqual([]);
    expect(waitingOn(null)).toEqual([]);
    expect(liveText({ ...live, agents: [] }, names).detail).toBe('running · tick 1570 / 3000');
  });
});
