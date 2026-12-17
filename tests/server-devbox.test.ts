import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { orewar } from '../src/devbox/orewar';
import { Library } from '../src/harness/library';
import { AGENT_VERSION } from '../src/harness/releases';
import { repoFiles, starterSetup } from '../src/harness/repo';
import { parseReplay } from '../src/replay/reader';
import { verifyReplay } from '../src/replay/verify';
import { strandedNote } from '../src/devbox/debrief';
import { serve } from '../src/server/http';
import type { StatusEvent } from '../src/server/protocol';
import { validateMatchRequest } from '../src/server/validate';

const closers: (() => void)[] = [];
afterAll(() => { for (const c of closers.splice(0)) c(); });
const TOKEN = 'box-token-0123456789abcdef';

/** OpenCode's session API, answering each prompt by running `orewar` against the runner, as an agent in a box would. */
async function fakeBox(door: string, made?: { commit: string; setup: unknown }) {
  const work = mkdtempSync(join(tmpdir(), 'box-'));
  for (const [path, body] of repoFiles(starterSetup())) { mkdirSync(dirname(join(work, path)), { recursive: true }); writeFileSync(join(work, path), body); }
  const prompts: string[] = [], said: string[] = [];
  let n = 0;
  const messages: unknown[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', async () => {
      const send = (v: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
      const path = req.url!.split('?')[0];
      if (path === '/session') return send({ id: 'ses_1' });
      if (path === '/head') return made ? send(made) : (res.writeHead(404), res.end('no branch'));
      if (req.method === 'GET') return send(messages);
      if (path.endsWith('/abort')) return send(true);
      const text = JSON.parse(raw).parts[0].text as string;
      prompts.push(text);
      // Practice matches are played in the box from its working tree: here, one holding the starter setup.
      const sh = async (...argv: string[]) => { const lines: string[] = []; await orewar(argv, { OREWAR_GAME_URL: door, OREWAR_TOKEN: TOKEN }, (t) => lines.push(t), work); return lines.join('\n'); };
      if (text.includes('this is your setup turn')) said.push(await sh('simulate_match', '--ticks', '20', '--opponent', 'mirror'));
      else if (n === 0) { said.push(await sh('rules')); said.push(await sh('queue_build', '--design', 'miner')); }
      if (n === 1) said.push(await sh('simulate_match', '--ticks', '20', '--opponent', 'mirror'));
      if (text.startsWith('The match is over')) said.push(await sh('simulate_match', '--ticks', '20', '--opponent', 'mirror'));
      const m = { info: { id: `a${n++}`, role: 'assistant' }, parts: [{ type: 'text', text: `turn ${n}` }, { type: 'step-finish', tokens: { input: 1000, output: 100, reasoning: 0, cache: { read: 0, write: 0 } } }] };
      messages.push(m);
      send(m);
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  closers.push(() => server.close());
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, prompts, said };
}

describe('dev-box factions', () => {
  it('play through orewar commands at the runner\'s door, from the setup they were sent, and their spend counts', async () => {
    const s = await serve(0, { keepAliveSeconds: 1 }, '127.0.0.1');
    closers.push(() => { s.server.closeAllConnections(); s.server.close(); });
    const runner = `http://127.0.0.1:${s.port}`;
    const box = await fakeBox(`${runner}/door`);
    const setup = (await Library.withExamples()).toFile('anthropic/claude-haiku-5.5');
    const res = await fetch(`${runner}/match`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      map: 'faultline', seed: 2, rules: { tickCap: 300 },
      factions: [{ name: 'red', adapter: 'devbox', model: 'anthropic/claude-haiku-5.5', box: { url: box.url, token: TOKEN, setup, branch: 'match/m1' } }, { name: 'blue', adapter: 'scripted' }],
    }) });
    expect(res.status, await res.clone().text()).toBe(202);
    await s.runner.done;
    expect(s.runner.phase).toBe('done');
    expect(box.prompts[0]).toMatch(/also at `orewar rules`/);
    expect(box.prompts[1]).not.toMatch(/orewar rules/);
    // Once the match is over: the debrief, the last prompt, with the result and the match's branch.
    const debrief = box.prompts.at(-1)!;
    expect(debrief).toMatch(/^The match is over after 300 ticks\./);
    expect(debrief).toContain('`match/m1`');
    expect(debrief).toContain('NOTES.md');
    expect(box.said[0].length).toBeGreaterThan(1000);
    expect(box.said[1]).toMatch(/queued 1 × "miner"/);
    // Practice matches during the match and in the debrief, each with runs of its own.
    // Played in the box, by the match's rules (asked of the game), with no ration.
    expect(box.said[2]).toMatch(/^Practice match against mirror, seed 1, starting at site 0, played here from your working tree in [\d.]+ s\.\n/);
    expect(box.said[2]).toContain('The match ran 20 ticks.');
    expect(debrief).toContain('orewar simulate_match');
    // The match record is offered in the debrief.
    expect(debrief).toContain('orewar sim events --type died --match');
    expect(box.said[3]).toMatch(/^Practice match against mirror/);
    const spend = (s.runner.events.filter((e) => e.type === 'status').at(-1) as StatusEvent).spend[0];
    expect(spend.usage.calls).toBe(box.prompts.length);
    expect(spend.usage.input).toBe(1000 * box.prompts.length);
    expect(spend.ms).toBeGreaterThanOrEqual(0); // wall-clock time of its turns, recorded beside the cost
    const replay = parseReplay(s.runner.replay()!);
    const red = replay.wakes.filter((w) => w.faction === 0);
    expect(red[0].commands.some((c) => c.t === 'build')).toBe(true);
    expect(JSON.stringify(red[0].transcript)).toContain('turn 1');
    expect(JSON.stringify(replay)).not.toContain(TOKEN);
    // The debrief is kept in the replay, after its end: the prompt, then what the agent said and did.
    expect(replay.debriefs).toHaveLength(1);
    const [d] = replay.debriefs!;
    expect(d.faction).toBe(0);
    expect(JSON.stringify(d.transcript[0])).toContain('The match is over after 300 ticks');
    expect(JSON.stringify(d.transcript)).toContain(`turn ${box.prompts.length}`);
    expect(d.usage).toMatchObject({ calls: 1, input: 1000 });
    // It went out to watchers as well, after the end line.
    const streamed = s.runner.events.flatMap((e) => (e.type === 'lines' ? e.lines : []));
    expect(streamed.findIndex((l) => l.k === 'debrief')).toBeGreaterThan(streamed.findIndex((l) => l.k === 'end'));
  });

  it('give a new player a setup turn before its first match, and play the setup that turn left on its branch', async () => {
    const s = await serve(0, { keepAliveSeconds: 1 }, '127.0.0.1');
    closers.push(() => { s.server.closeAllConnections(); s.server.close(); });
    const runner = `http://127.0.0.1:${s.port}`;
    const lib = await Library.withExamples();
    const setup = lib.toFile('anthropic/claude-haiku-5.5');
    // What the setup turn left: the same designs, new notes, at a later commit.
    const made = { commit: 'b'.repeat(40), setup: { ...setup, notes: 'made in the setup turn' } };
    const box = await fakeBox(`${runner}/door`, made);
    const res = await fetch(`${runner}/match`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      map: 'faultline', seed: 2, rules: { tickCap: 100 },
      factions: [{ name: 'red', adapter: 'devbox', model: 'anthropic/claude-haiku-5.5', box: { url: box.url, token: TOKEN, setup, branch: 'match/m1', commit: 'a'.repeat(40), firstMatch: true, head: `${box.url}/head` } }, { name: 'blue', adapter: 'scripted' }],
    }) });
    expect(res.status, await res.clone().text()).toBe(202);
    await s.runner.done;
    expect(s.runner.phase).toBe('done');
    // The setup turn came first, with prep's rules and its practice runs.
    expect(box.prompts[0]).toContain('this is your setup turn');
    // It kept the starter's looks, so it was sent back twice to make its own; then it was let go.
    expect(box.prompts[1]).toContain('Before your match can start, give your faction a look of its own');
    expect(box.prompts[1]).toContain('- your livery');
    expect(box.prompts[2]).toBe(box.prompts[1]);
    expect(JSON.stringify(parseReplay(s.runner.replay()!).setups![0].transcript)).toContain('give your faction a look of its own');
    box.prompts.splice(1, 2);
    // Its first wake-up then says plainly that the match has begun, at the commit it plays.
    expect(box.prompts[1]).toContain(`The match has begun, playing your setup at commit ${made.commit.slice(0, 12)}`);
    expect(box.prompts[0]).toContain('`match/m1`');
    expect(box.said[0]).toMatch(/^Practice match against mirror/);
    // Then the match: in the same session as the setup turn, so only the rule lines that differ, not the whole rulebook again.
    expect(box.prompts[1]).toMatch(/^The match's rules are the ones you were given at your setup turn, except/);
    expect(box.prompts[1]).toContain('There is no ration of game commands: use as many as you need, up to a safety cap of 200 a wake-up');
    expect(box.prompts[1].length).toBeLessThan(box.prompts[0].length / 4);
    const replay = parseReplay(s.runner.replay()!);
    expect(replay.header.factions[0].repo).toEqual({ branch: 'match/m1', commit: made.commit });
    expect(replay.setups).toHaveLength(1);
    expect(replay.setups![0]).toMatchObject({ faction: 0, commit: made.commit });
    expect(JSON.stringify(replay.setups![0].transcript[0])).toContain('this is your setup turn');
    expect(replay.wakes.find((w) => w.faction === 0)!.notes).toBe('made in the setup turn');
    expect((await verifyReplay(replay)).ok).toBe(true); // a setup line changes nothing in the match
  });

  it('give a returning player behind on release notes an update turn with the notes it missed, then play what it left', async () => {
    const s = await serve(0, { keepAliveSeconds: 1 }, '127.0.0.1');
    closers.push(() => { s.server.closeAllConnections(); s.server.close(); });
    const runner = `http://127.0.0.1:${s.port}`;
    const setup = (await Library.withExamples()).toFile('anthropic/claude-haiku-5.5');
    const made = { commit: 'c'.repeat(40), setup: { ...setup, notes: 'adapted in the update turn' } };
    const box = await fakeBox(`${runner}/door`, made);
    const res = await fetch(`${runner}/match`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      map: 'faultline', seed: 2, rules: { tickCap: 100 },
      factions: [{ name: 'red', adapter: 'devbox', model: 'anthropic/claude-haiku-5.5', box: { url: box.url, token: TOKEN, setup, branch: 'match/m1', commit: 'a'.repeat(40), seenVersion: AGENT_VERSION - 1, head: `${box.url}/head`, strandedBranch: 'match/m0' } }, { name: 'blue', adapter: 'scripted' }],
    }) });
    expect(res.status, await res.clone().text()).toBe(202);
    await s.runner.done;
    expect(s.runner.phase).toBe('done');
    // The update turn came first: only the release it missed, no rulebook.
    expect(box.prompts[0]).toContain('this is your update turn');
    expect(box.prompts[0]).toContain(`## Version ${AGENT_VERSION} (`);
    expect(box.prompts[0]).not.toContain(`## Version ${AGENT_VERSION - 1} (`);
    expect(box.prompts[0]).not.toContain('# Tests');
    // Its last match was void: the update turn says where that work is, and the match does not say it again.
    expect(box.prompts[0]).toContain(strandedNote('match/m0'));
    expect(box.prompts[1]).not.toContain('was void');
    // Then the match, with the whole rulebook (they changed), saying the update turn is over and what it plays.
    expect(box.prompts[1]).toContain('(These rules are also at `orewar rules`.)');
    expect(box.prompts[1]).toContain(`Your update turn is over. The match has begun, playing your setup at commit ${made.commit.slice(0, 12)}`);
    const replay = parseReplay(s.runner.replay()!);
    expect(replay.header.factions[0].repo).toEqual({ branch: 'match/m1', commit: made.commit });
    expect(replay.setups).toHaveLength(1);
    expect(replay.setups![0]).toMatchObject({ faction: 0, update: AGENT_VERSION, commit: made.commit });
    expect(replay.wakes.find((w) => w.faction === 0)!.notes).toBe('adapted in the update turn');
  });

  it('hold a match started early for its turns until its scheduled start, and no longer than the longest turn', async () => {
    const run = async (startIn: number, o: { setupMs?: number; updateMs?: number } = {}) => {
      const s = await serve(0, { keepAliveSeconds: 1, ...o }, '127.0.0.1');
      closers.push(() => { s.server.closeAllConnections(); s.server.close(); });
      const runner = `http://127.0.0.1:${s.port}`;
      const setup = (await Library.withExamples()).toFile('anthropic/claude-haiku-5.5');
      const box = await fakeBox(`${runner}/door`, { commit: 'c'.repeat(40), setup });
      const startAt = Date.now() + startIn;
      const res = await fetch(`${runner}/match`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        map: 'faultline', seed: 2, rules: { tickCap: 100 }, startAt,
        factions: [{ name: 'red', adapter: 'devbox', model: 'anthropic/claude-haiku-5.5', box: { url: box.url, token: TOKEN, setup, branch: 'match/m1', commit: 'a'.repeat(40), seenVersion: AGENT_VERSION - 1, head: `${box.url}/head` } }, { name: 'blue', adapter: 'scripted' }],
      }) });
      expect(res.status, await res.clone().text()).toBe(202);
      return { s, box, startAt };
    };
    // The update turn runs at once; the match's first wake-up waits for its time.
    const { s, box, startAt } = await run(1500);
    expect(s.runner.phase).toBe('prep');
    await expect.poll(() => box.prompts.length).toBe(1);
    await new Promise((ok) => setTimeout(ok, 300));
    expect(s.runner.phase).toBe('prep');
    expect(box.prompts).toHaveLength(1);
    await s.runner.done;
    expect(s.runner.phase).toBe('done');
    expect(box.prompts[0]).toContain('this is your update turn');
    expect(parseReplay(s.runner.replay()!).wakes[0].at).toBeGreaterThanOrEqual(startAt);
    // A start further off than the longest turn is not waited for past it.
    const far = await run(3_600_000, { setupMs: 1000, updateMs: 1000 });
    await far.s.runner.done;
    expect(far.s.runner.phase).toBe('done');
    // A stop while it is held ends it before it begins.
    const held = await run(3_600_000);
    await expect.poll(() => held.box.prompts.length).toBe(1);
    await new Promise((ok) => setTimeout(ok, 100));
    held.s.runner.stop();
    await held.s.runner.done;
    expect(held.s.runner.phase).toBe('failed');
    expect(held.s.runner.events.some((e) => e.type === 'status' && /stopped before it began/.test(e.message ?? ''))).toBe(true);
  });

  it('check a start time as a time', () => {
    const o = { mapsDir: `${__dirname}/../maps`, models: false };
    const req = (startAt: unknown) => ({ map: 'faultline', startAt, factions: [{ name: 'a', adapter: 'scripted' }, { name: 'b', adapter: 'scripted' }] });
    expect(validateMatchRequest(req(1_800_000_000_000), o).startAt).toBe(1_800_000_000_000);
    expect(validateMatchRequest(req(undefined), o)).not.toHaveProperty('startAt');
    for (const v of ['soon', 1.5, -1]) expect(() => validateMatchRequest(req(v), o)).toThrow(/startAt/);
  });

  it('give a returning player that is up to date no update turn', async () => {
    const s = await serve(0, { keepAliveSeconds: 1 }, '127.0.0.1');
    closers.push(() => { s.server.closeAllConnections(); s.server.close(); });
    const runner = `http://127.0.0.1:${s.port}`;
    const setup = (await Library.withExamples()).toFile('anthropic/claude-haiku-5.5');
    const box = await fakeBox(`${runner}/door`, { commit: 'c'.repeat(40), setup });
    const res = await fetch(`${runner}/match`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      map: 'faultline', seed: 2, rules: { tickCap: 100 },
      factions: [{ name: 'red', adapter: 'devbox', model: 'anthropic/claude-haiku-5.5', box: { url: box.url, token: TOKEN, setup, branch: 'match/m1', commit: 'a'.repeat(40), seenVersion: AGENT_VERSION, head: `${box.url}/head`, strandedBranch: 'match/m0' } }, { name: 'blue', adapter: 'scripted' }],
    }) });
    expect(res.status, await res.clone().text()).toBe(202);
    await s.runner.done;
    expect(box.prompts[0]).not.toContain('update turn');
    // Its last match was void, with no debrief: its first wake-up says where that work is.
    expect(box.prompts[0]).toContain(strandedNote('match/m0'));
    expect(box.prompts[0]).toContain('`git merge origin/match/m0`');
    expect(box.prompts[0]).toContain('(These rules are also at `orewar rules`.)');
    expect(parseReplay(s.runner.replay()!).setups ?? []).toEqual([]);
  });

  it('play the setup they were sent when the one a setup turn made cannot be read', async () => {
    const s = await serve(0, { keepAliveSeconds: 1 }, '127.0.0.1');
    closers.push(() => { s.server.closeAllConnections(); s.server.close(); });
    const runner = `http://127.0.0.1:${s.port}`;
    const setup = (await Library.withExamples()).toFile('anthropic/claude-haiku-5.5');
    const box = await fakeBox(`${runner}/door`);
    const res = await fetch(`${runner}/match`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      map: 'faultline', seed: 2, rules: { tickCap: 100 },
      factions: [{ name: 'red', adapter: 'devbox', model: 'anthropic/claude-haiku-5.5', box: { url: box.url, token: TOKEN, setup, branch: 'match/m1', commit: 'a'.repeat(40), firstMatch: true, head: `${box.url}/head` } }, { name: 'blue', adapter: 'scripted' }],
    }) });
    expect(res.status).toBe(202);
    await s.runner.done;
    expect(s.runner.phase).toBe('done');
    const replay = parseReplay(s.runner.replay()!);
    expect(replay.header.factions[0].repo).toEqual({ branch: 'match/m1', commit: 'a'.repeat(40) });
    expect(replay.setups![0].error).toMatch(/could not be read after its setup turn.*404/);
    expect(s.runner.events.some((e) => e.type === 'error' && /could not be read/.test(e.message))).toBe(true);
  });

  it('are checked: a box only for a dev-box faction, with an address, a token and a setup', () => {
    const o = { mapsDir: `${__dirname}/../maps`, models: false };
    const req = (f: object) => ({ map: 'faultline', factions: [{ name: 'a', adapter: 'devbox', model: 'anthropic/claude-haiku-5.5', ...f }, { name: 'b', adapter: 'scripted' }] });
    const setup = { version: 1, designs: [] };
    expect(validateMatchRequest(req({ box: { url: 'http://box.internal/1/0', token: TOKEN, setup } }), o).factions[0].box?.url).toBe('http://box.internal/1/0');
    expect(validateMatchRequest(req({ box: { url: 'http://x', token: TOKEN, setup, strandedBranch: 'match/m0' } }), o).factions[0].box?.strandedBranch).toBe('match/m0');
    for (const [box, msg] of [[undefined, /needs one/], [7, /must be an object/], [{ url: 'ftp://x', token: TOKEN, setup }, /url/], [{ url: 'http://x', token: 'short', setup }, /token/],
      [{ url: 'http://x', token: TOKEN, setup: {} }, /setup/], [{ url: 'http://x', token: TOKEN, setup, directory: 'rel' }, /directory/], [{ url: 'http://x', token: TOKEN, setup, extra: 1 }, /extra/], [{ url: 'http://x', token: TOKEN, setup, branch: 'a b' }, /branch/], [{ url: 'http://x', token: TOKEN, setup, meter: 'nope' }, /meter/], [{ url: 'http://x', token: TOKEN, setup, strandedBranch: 'a b' }, /strandedBranch/]] as const)
      expect(() => validateMatchRequest(req({ box }), o)).toThrow(msg);
    expect(() => validateMatchRequest({ map: 'faultline', factions: [{ name: 'a', adapter: 'scripted', box: {} }, { name: 'b', adapter: 'scripted' }] }, o)).toThrow(/only a dev-box faction/);
  });

  it('may be named by their players\' labels, dots and all, but nothing like a path or markup', () => {
    const o = { mapsDir: `${__dirname}/../maps`, models: false };
    const named = (name: string) => validateMatchRequest({ map: 'faultline', factions: [{ name, adapter: 'scripted' }, { name: 'b', adapter: 'scripted' }] }, o);
    for (const name of ['GLM 5.3', 'DeepSeek V4.1 Flash', 'MiniMax M3.1 Flash', 'x'.repeat(40)]) expect(named(name).factions[0].name).toBe(name);
    for (const name of ['.hidden', '../up', 'a/b', '<b>', 'x'.repeat(41), '']) expect(() => named(name)).toThrow(/name/);
  });
});
