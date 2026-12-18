// Dev boxes: the three hosts a box may reach, the runner's way to its OpenCode, and starting one for a player.
import { describe, expect, it } from 'vitest';
import { E } from './helpers';
import { repoFiles, starterSetup } from '../../src/harness/repo';
import { AGENT_VERSION } from '../../src/harness/releases';
import { BASELINE_VERSION, CAP_REFUSED, artifactsSnapshot, capReached, bootBox, boxEnv, playerState, turnBeforeMatch, boxFetch, withThoughtsShown, headRead, refUpdates, repoRead, DISK_MAX_BYTES, gitFetch, modelFetch, GOOGLE_REFUSED, releaseBox, repoName, storeFetch, type ArtifactsNamespace, type ArtifactsRepo } from '../src/devbox';
import type { Env } from '../src/env';

function recorder() {
  const seen: Request[] = [];
  const fetcher = (async (input: RequestInfo, init?: RequestInit) => { seen.push(new Request(input, init)); return new Response('ok'); }) as typeof fetch;
  return { seen, fetcher };
}
const C1 = 'a'.repeat(40), C2 = 'b'.repeat(40);
/** A repository holding `files` at every commit; `branches` gives each branch's commits, newest first. */
function fakeRepo(files: Map<string, string> | null, branches: Record<string, string[]> = { main: [C1], 'match/m1': [C1] }): ArtifactsRepo {
  return {
    info: async () => ({ remote: 'https://acct.artifacts.cloudflare.net/git/players/m.git' }),
    createToken: async () => ({ plaintext: 'art_v2_secret?expires=1' }),
    readFile: async ({ path }) => (files?.has(path) ? new Blob([files.get(path)!]) : null),
    log: async ({ ref, limit } = {}) => (branches[ref ?? 'main'] ?? []).slice(0, limit).map((hash) => ({ hash })),
  };
}

describe('dev boxes', () => {
  it('make model calls with the Worker\'s AI binding, for their own model only, tagged with the match', async () => {
    const calls: { model: string; options?: Record<string, unknown> }[] = [];
    const env = { AI: { run: async (model: string, _input: unknown, options?: Record<string, unknown>) => { calls.push({ model, options }); return { choices: [] }; } } } as unknown as Env;
    const cfg = { matchId: 'm1', repo: 'google-gemini-3-5-flash', model: 'google/gemini-3.5-flash' };
    const ask = (model: string) => modelFetch(new Request('http://ai.internal/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model, messages: [] }) }), env, cfg);
    expect((await ask('google/gemini-3.5-flash')).status).toBe(200);
    expect(calls).toEqual([{ model: 'google/gemini-3.5-flash', options: { gateway: { id: 'default', metadata: { app: 'ore-war', match: 'm1', player: 'google-gemini-3-5-flash', via: 'devbox' } } } }]);
    expect((await ask('anthropic/claude-opus-5.5')).status).toBe(403);
    expect(calls).toHaveLength(1);
  });

  it('refuse a model call once the turn\'s token cap is reached, before it is made, in words OpenCode does not retry', async () => {
    let calls = 0;
    const env = { AI: { run: async () => { calls++; return { choices: [] }; } } } as unknown as Env;
    const cfg = { matchId: 'm1', repo: 'google-gemini-4-carbon', model: 'google/gemini-4-carbon' };
    const ask = (capped: boolean) => modelFetch(new Request('http://ai.internal/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: cfg.model, messages: [] }) }), env, cfg, undefined, async () => capped);
    expect((await ask(false)).status).toBe(200);
    const refused = await ask(true);
    expect(refused.status).toBe(402);
    expect(await refused.json()).toEqual({ error: { message: CAP_REFUSED } });
    expect(calls).toBe(1);
  });

  it('reach a turn\'s cap as the match budget counts tokens (uncached prompt plus output), in the match it was set for', () => {
    const used = { matchId: 'm1', calls: 3, input: 1000, cacheRead: 700, cacheWrite: 0, output: 200 }; // 500
    expect(capReached('m1', undefined, used)).toBe(false);
    expect(capReached('m1', { matchId: 'm1', cap: 501 }, used)).toBe(false);
    expect(capReached('m1', { matchId: 'm1', cap: 500 }, used)).toBe(true);
    expect(capReached('m2', { matchId: 'm1', cap: 0 }, used)).toBe(false);
    // Usage kept from an earlier match counts nothing in this one.
    expect(capReached('m2', { matchId: 'm2', cap: 1 }, used)).toBe(false);
    expect(capReached('m2', { matchId: 'm2', cap: 0 }, used)).toBe(true);
  });

  it('leave out the harness\'s sampling settings, and count each call\'s tokens where it is made', async () => {
    const inputs: Record<string, unknown>[] = [];
    const env = { AI: { run: async (_m: string, input: Record<string, unknown>) => {
      inputs.push(input);
      return { choices: [{ message: { role: 'assistant', content: 'hi' } }], usage: { prompt_tokens: 100, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 80 } } };
    } } } as unknown as Env;
    const counted: unknown[] = [];
    const cfg = { matchId: 'm1', repo: 'openai-gpt-5-5', model: 'openai/gpt-5.5' };
    const body = { model: cfg.model, messages: [], temperature: 0.5, top_p: 1, top_k: 3, max_tokens: 9, stream: true };
    const res = await modelFetch(new Request('http://ai.internal/v1/chat/completions', { method: 'POST', body: JSON.stringify(body) }), env, cfg, async (u) => { counted.push(u); });
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(await res.text()).toContain('"content":"hi"');
    expect(inputs).toEqual([{ messages: [], max_tokens: 9 }]);
    expect(counted).toEqual([{ input: 100, output: 7, cacheRead: 80, cacheWrite: 0 }]);
  });

  it('ask for the player\'s thinking effort, and Gemini for its thoughts, which they hide otherwise', async () => {
    const inputs: Record<string, unknown>[] = [];
    const env = { AI: { run: async (_m: string, input: Record<string, unknown>) => { inputs.push(input); return { choices: [] }; } } } as unknown as Env;
    const cfg = { matchId: 'm1', repo: 'google-gemini-4-carbon', model: 'google/gemini-4-carbon' };
    await modelFetch(new Request('http://ai.internal/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: cfg.model, messages: [] }) }), env, cfg);
    // Carbon goes to Google AI Studio only (PROVIDERS), which takes the ask inside extra_body; Vertex takes it bare.
    expect(inputs).toEqual([{ messages: [], extra_body: { google: { thinking_config: { include_thoughts: true } } } }]);
    expect(withThoughtsShown({ model: 'google/gemini-4-neon' })).toEqual({ model: 'google/gemini-4-neon', google: { thinking_config: { include_thoughts: true } } });
    inputs.length = 0;
    await modelFetch(new Request('http://ai.internal/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: cfg.model, messages: [] }) }), env, cfg);
    // The player's effort, whatever its model: what makes Claude return a summary.
    await modelFetch(new Request('http://ai.internal/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'xai/grok-4.7', messages: [] }) }), env, { ...cfg, model: 'xai/grok-4.7', effort: 'medium' });
    expect(inputs.at(-1)).toEqual({ messages: [], reasoning_effort: 'medium' });
    expect(withThoughtsShown({ model: 'anthropic/claude-opus-5.5', messages: [] }, 'high')).toEqual({ model: 'anthropic/claude-opus-5.5', messages: [], reasoning_effort: 'high' });
    expect(withThoughtsShown({ model: 'xai/grok-4.7' }, 'low')).toEqual({ model: 'xai/grok-4.7', reasoning_effort: 'low' });
    // What the caller set itself stands.
    expect(withThoughtsShown({ model: 'anthropic/claude-opus-5.5', reasoning_effort: 'low' }, 'high')).toEqual({ model: 'anthropic/claude-opus-5.5', reasoning_effort: 'low' });
    expect(withThoughtsShown({ model: 'google/gemini-4-carbon', google: { x: 1 } })).toEqual({ model: 'google/gemini-4-carbon', google: { x: 1 } });
    for (const model of ['anthropic/claude-opus-5.5', 'openai/gpt-6.3-astra', 'xai/grok-4.7', 'z-ai/glm-5.3', 'custom-lab/llama-4']) expect(withThoughtsShown({ model }, null)).toEqual({ model });
  });

  it('send a Gemini call again without its thoughts field when Google AI Studio refuses the field', async () => {
    const inputs: Record<string, unknown>[] = [];
    // What the binding threw in match y9308rm09g0e15x3, when the gateway sent the call on to AI Studio.
    const studio = 'Model execution failed (User Input Error): [{\n  "error": {\n    "code": 400,\n    "message": "Invalid JSON payload received. Unknown name \\"google\\": Cannot find field.",\n    "status": "INVALID_ARGUMENT"\n  }\n}\n]';
    let refuse = 1;
    const env = { AI: { run: async (_m: string, input: Record<string, unknown>) => {
      inputs.push(input);
      if ('google' in input && refuse-- > 0) throw new Error(studio);
      return { choices: [{ message: { role: 'assistant', content: 'hi' } }] };
    } } } as unknown as Env;
    const cfg = { matchId: 'm1', repo: 'google-gemini-4-argon', model: 'google/gemini-4-argon' };
    const ask = (extra: Record<string, unknown> = {}) => modelFetch(new Request('http://ai.internal/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: cfg.model, messages: [], ...extra }) }), env, cfg);
    const res = await ask();
    expect(res.status).toBe(200);
    expect(inputs).toEqual([{ messages: [], google: { thinking_config: { include_thoughts: true } } }, { messages: [] }]);
    expect(GOOGLE_REFUSED.test(studio)).toBe(true);
    // A field the caller set itself is its own: not dropped. Nor is any other bad request sent twice.
    inputs.length = 0; refuse = 1;
    expect((await ask({ google: { x: 1 } })).status).toBe(400);
    expect(inputs).toHaveLength(1);
    const other = { AI: { run: async (_m: string, input: Record<string, unknown>) => { inputs.push(input); throw new Error('7003: User Input Error: messages must not be empty'); } } } as unknown as Env;
    inputs.length = 0;
    expect((await modelFetch(new Request('http://ai.internal/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: cfg.model, messages: [] }) }), other, cfg)).status).toBe(400);
    expect(inputs).toHaveLength(1);
  });

  it('tell a box whose player thinks out loud so, and no other', () => {
    const cfg = { token: 't', branch: 'match/m1', model: 'openai/gpt-6.2-sol' };
    expect(boxEnv(cfg)).toEqual({ OREWAR_TOKEN: 't', OREWAR_BRANCH: 'match/m1', OREWAR_MODEL: 'openai/gpt-6.2-sol' });
    expect(boxEnv({ ...cfg, narrate: true })).toMatchObject({ OREWAR_NARRATE: '1' });
  });

  it('reach the player\'s repository with a token added on the way out, and nothing else there', async () => {
    const { seen, fetcher } = recorder();
    await gitFetch(new Request('http://git.internal/repo.git/info/refs?service=git-upload-pack'), fakeRepo(null), fetcher);
    expect(seen[0].url).toBe('https://acct.artifacts.cloudflare.net/git/players/m.git/info/refs?service=git-upload-pack');
    expect(seen[0].headers.get('authorization')).toBe(`Basic ${btoa('x:art_v2_secret')}`);
    expect((await gitFetch(new Request('http://git.internal/other.git/info/refs'), fakeRepo(null), fetcher)).status).toBe(404);
  });

  it('never let a push delete main or a match branch, and keep a match branch head that a forced push drops', async () => {
    const Z = '0'.repeat(40), C3 = 'c'.repeat(40);
    const pkt = (line: string) => `${(line.length + 4).toString(16).padStart(4, '0')}${line}`;
    const push = (...lines: string[]) => new Request('http://git.internal/repo.git/git-receive-pack', { method: 'POST', body: lines.map((l, i) => pkt(`${l}${i === 0 ? '\0report-status' : ''}\n`)).join('') + '0000PACK' });
    expect(refUpdates(new Uint8Array(await push(`${C1} ${C2} refs/heads/match/m1`, `${Z} ${C1} refs/heads/x`).arrayBuffer()))).toEqual([{ old: C1, next: C2, ref: 'refs/heads/match/m1' }, { old: Z, next: C1, ref: 'refs/heads/x' }]);
    const sent: string[] = [];
    const fetcher = (async (input: RequestInfo, init?: RequestInit) => {
      const r = new Request(input, init); const body = await r.text(); sent.push(body);
      return new Response(body.includes('refs/keep/') ? '0030ok refs/keep/match/m1/' + C1 + '\n0000' : 'ok');
    }) as typeof fetch;
    for (const ref of ['refs/heads/main', 'refs/heads/match/m1']) {
      const r = await gitFetch(push(`${C1} ${Z} ${ref}`), fakeRepo(null), fetcher);
      expect([r.status, await r.text()]).toEqual([403, `${ref} cannot be deleted: main and match branches are kept for good`]);
    }
    expect(sent).toEqual([]);
    // A fast-forward: nothing more. C1 is on C2's history.
    await gitFetch(push(`${C1} ${C2} refs/heads/match/m1`), fakeRepo(null, { [C2]: [C2, C1] }), fetcher);
    expect(sent).toHaveLength(1);
    // Forced: C1 is not on C3's history, so it is kept under refs/keep/.
    expect((await gitFetch(push(`${C1} ${C3} refs/heads/match/m1`), fakeRepo(null, { [C3]: [C3] }), fetcher)).status).toBe(200);
    expect(sent).toHaveLength(3);
    expect(sent[2]).toContain(`${Z} ${C1} refs/keep/match/m1/${C1}`);
    expect(sent[2]).toContain('PACK');
  });

  it('are reached by the runner by player, and only for the match they are playing', async () => {
    const names: string[] = [], paths: string[] = [], caps: [string, number | null][] = [];
    const DEVBOX = { idFromName: (n: string) => (names.push(n), n), get: () => ({
      config: async () => ({ matchId: 'm 1' }),
      setCap: async (m: string, cap: number | null) => { caps.push([m, cap]); },
      usage: async (m: string) => (m === 'm 1' ? { calls: 2, input: 9, output: 1, cacheRead: 0, cacheWrite: 0 } : null),
      restart: async (m: string) => { if (m !== 'm 1') throw new Error('that box is not playing this match'); return { ms: 5 }; },
      fetch: async (r: Request) => (paths.push(new URL(r.url).pathname + new URL(r.url).search), new Response('hi')),
    }) } as unknown as DurableObjectNamespace;
    expect(await (await boxFetch(new Request('http://box.internal/p1/m%201/session/ses_1/message?directory=%2Fwork'), { DEVBOX })).text()).toBe('hi');
    expect(names).toEqual(['player:p1']);
    expect(paths).toEqual(['/session/ses_1/message?directory=%2Fwork']);
    expect((await boxFetch(new Request('http://box.internal/p1/m2/session'), { DEVBOX })).status).toBe(409);
    // The meter is answered by the box's Durable Object, not by the box.
    expect(await (await boxFetch(new Request('http://box.internal/p1/m%201/_orewar/usage'), { DEVBOX })).json()).toEqual({ calls: 2, input: 9, output: 1, cacheRead: 0, cacheWrite: 0 });
    expect(paths).toHaveLength(1);
    // A turn's token cap is set there too, or lifted.
    const cap = (body: string) => boxFetch(new Request('http://box.internal/p1/m%201/_orewar/usage', { method: 'POST', body }), { DEVBOX });
    expect((await cap('{"cap":300000}')).status).toBe(200);
    expect((await cap('{"cap":null}')).status).toBe(200);
    for (const bad of ['{"cap":-1}', '{"cap":"x"}', '{}', 'nope']) expect((await cap(bad)).status).toBe(400);
    expect(caps).toEqual([['m 1', 300000], ['m 1', null]]);
    expect(paths).toHaveLength(1);
    // So is a restart, asked for when the box's OpenCode stops answering; only by POST.
    expect(await (await boxFetch(new Request('http://box.internal/p1/m%201/_orewar/restart', { method: 'POST' }), { DEVBOX })).json()).toEqual({ ms: 5 });
    expect((await boxFetch(new Request('http://box.internal/p1/m%201/_orewar/restart'), { DEVBOX })).status).toBe(405);
    expect(paths).toHaveLength(1);
    expect((await boxFetch(new Request('http://box.internal/nope'), { DEVBOX })).status).toBe(404);
  });

  it('keep their disk in R2 between matches, one per player, within a size limit', async () => {
    const kept = new Map<string, string>();
    const bucket = {
      get: async (k: string) => (kept.has(k) ? { body: kept.get(k), size: kept.get(k)!.length } : null),
      put: async (k: string, body: ReadableStream) => { kept.set(k, await new Response(body).text()); },
    } as unknown as R2Bucket;
    const put = (body: string, length = String(body.length)) => new Request('http://store.internal/home.tgz', { method: 'PUT', body, headers: { 'content-length': length } });
    expect((await storeFetch(new Request('http://store.internal/home.tgz'), bucket, 'p1')).status).toBe(404);
    expect((await storeFetch(put('disk'), bucket, 'p1')).status).toBe(201);
    expect(kept.get('devbox/p1/home.tgz')).toBe('disk');
    expect(await (await storeFetch(new Request('http://store.internal/home.tgz'), bucket, 'p1')).text()).toBe('disk');
    expect((await storeFetch(put('x', String(DISK_MAX_BYTES + 1)), bucket, 'p1')).status).toBe(413);
    expect((await storeFetch(new Request('http://store.internal/home.tgz', { method: 'PUT' }), bucket, 'p1')).status).toBe(411);
    expect((await storeFetch(new Request('http://store.internal/home.tgz', { method: 'DELETE' }), bucket, 'p1')).status).toBe(405);
    expect((await storeFetch(new Request('http://store.internal/other'), bucket, 'p1')).status).toBe(404);
    expect((await storeFetch(new Request('http://store.internal/home.tgz'), undefined, 'p1')).status).toBe(503);
  });

  it('name a player\'s repository after its model', () => {
    expect(repoName('anthropic/claude-opus-5.5')).toBe('anthropic-claude-opus-5-5');
    expect(repoName('///')).toBe('player');
  });

  it('start a match on its own branch from the setup on main, making the repository for a new player', async () => {
    const files = repoFiles(starterSetup());
    const created: string[] = [], booted: unknown[] = [], released: string[] = [];
    let exists = false;
    const ARTIFACTS: ArtifactsNamespace = {
      get: async () => { if (!exists) throw new Error('not found'); return fakeRepo(files); },
      create: async (name) => { created.push(name); exists = true; },
    };
    const DEVBOX = { idFromName: (n: string) => n, get: (n: string) => ({ boot: async (cfg: unknown) => { booted.push(cfg); return booted.length === 1 ? { first: true } : { first: false, seen: 3 }; }, release: async (m: string, played: boolean, voided: boolean) => { released.push(`${n} ${m} ${played}${voided ? ' void' : ''}`); } }) } as unknown as DurableObjectNamespace;
    const deleted: string[] = [];
    const REPLAYS = { delete: async (k: string) => { deleted.push(k); } } as unknown as R2Bucket;
    const box = await bootBox({ ARTIFACTS, DEVBOX, REPLAYS }, { matchId: 'm1', model: 'anthropic/claude-haiku-5.5', token: 'tok', deadline: 99 });
    expect(created).toEqual(['anthropic-claude-haiku-5-5']);
    // A new repository: the box forgets any earlier player of that name, and its old saved disk goes.
    expect(booted).toEqual([{ matchId: 'm1', repo: 'anthropic-claude-haiku-5-5', model: 'anthropic/claude-haiku-5.5', token: 'tok', branch: 'match/m1', deadline: 99, version: AGENT_VERSION, fresh: true }]);
    expect(deleted).toEqual(['devbox/anthropic-claude-haiku-5-5/home.tgz']);
    // The repository is there now: the next match is an ordinary one.
    const again = await bootBox({ ARTIFACTS, DEVBOX, REPLAYS }, { matchId: 'm2', model: 'anthropic/claude-haiku-5.5', token: 'tok', deadline: 99 });
    expect(booted[1]).not.toHaveProperty('fresh');
    expect(booted[1]).not.toHaveProperty('narrate');
    await bootBox({ ARTIFACTS, DEVBOX, REPLAYS }, { matchId: 'm3', model: 'anthropic/claude-haiku-5.5', token: 'tok', deadline: 99, narrate: true, effort: 'high' });
    expect(booted[2]).toMatchObject({ matchId: 'm3', narrate: true, effort: 'high' });
    // A returning player: the newest release it has seen goes to the runner, which gives it an update turn if behind.
    expect(again).toMatchObject({ first: false, seen: 3 });
    expect(deleted).toHaveLength(1);
    expect(box.url).toBe('http://box.internal/anthropic-claude-haiku-5-5/m1');
    expect(box.repo).toBe('http://box.internal/anthropic-claude-haiku-5-5/m1/_orewar/repo');
    expect(box.branch).toBe('match/m1');
    // A new player: it gets a setup turn, and the runner reads what it made at the head of the branch.
    expect(box.first).toBe(true);
    expect(box).not.toHaveProperty('seen');
    expect(box.head).toBe('http://box.internal/anthropic-claude-haiku-5-5/m1/_orewar/head');
    // The setup is the commit the match's branch starts from, and each design says where in it it came from.
    expect(box.commit).toBe(C1);
    expect(box.setup.commit).toBe(C1);
    expect(box.setup.designs[0].origin).toEqual({ commit: C1, path: expect.stringMatching(/^(bots|base)\/.+\.ts$/), blob: expect.stringMatching(/^[0-9a-f]{40}$/) });
    expect(box.setup.baseProgram).toBe('foreman');
    expect(box.setup.designs.map((d) => d.name)).toEqual(starterSetup().designs.map((d) => d.name));
    await releaseBox({ DEVBOX }, 'anthropic/claude-haiku-5.5', 'm1');
    await releaseBox({ DEVBOX }, 'anthropic/claude-haiku-5.5', 'm1', false); // refused before it began: still new
    await releaseBox({ DEVBOX }, 'anthropic/claude-haiku-5.5', 'm1', true, true); // void: no debrief
    expect(released).toEqual(['player:anthropic-claude-haiku-5-5 m1 true', 'player:anthropic-claude-haiku-5-5 m1 false', 'player:anthropic-claude-haiku-5-5 m1 true void']);
    await releaseBox({}, 'x', 'm1');
    await expect(bootBox({}, { matchId: 'm1', model: 'x', token: 't', deadline: 1 })).rejects.toThrow(/not set up/);
    expect(await artifactsSnapshot(fakeRepo(files), 'main').read('nope')).toBeNull();
  });

  it('let the runner read the player\'s repository at a commit on the match\'s branch, and nothing else', async () => {
    const files = new Map([['bots/a.ts', 'source a']]);
    const repo = fakeRepo(files, { 'match/m1': [C2, C1], main: [C1] });
    const read = (q: string) => repoRead(new URL(`http://box.internal/p/m1/_orewar/repo?${q}`), repo, 'match/m1');
    const ok = await read(`commit=${C1}&path=bots/a.ts`);
    expect([ok.status, await ok.text()]).toEqual([200, 'source a']);
    expect((await read(`commit=${C2}&path=bots/none.ts`)).status).toBe(404);
    const off = await read(`commit=${'c'.repeat(40)}&path=bots/a.ts`);
    expect([off.status, await off.text()]).toEqual([409, expect.stringMatching(/not on your branch match\/m1: push it first/)]);
    expect((await read('commit=main&path=bots/a.ts')).status).toBe(400);
    expect((await read(`commit=${C1}&path=../etc/passwd`)).status).toBe(400);
  });

  it('let the runner read the setup at the head of the match\'s branch, after a setup turn', async () => {
    const files = repoFiles(starterSetup());
    const head = await headRead(fakeRepo(files, { 'match/m1': [C2, C1], main: [C1] }), 'match/m1', 'anthropic/claude-haiku-5.5');
    const v = await head.json() as { commit: string; setup: { commit: string; baseProgram: string; designs: { origin: { commit: string } }[] } };
    expect(v.commit).toBe(C2);
    expect(v.setup.baseProgram).toBe('foreman');
    expect(v.setup.designs[0].origin.commit).toBe(C2);
    expect((await headRead(fakeRepo(files, { main: [C1] }), 'match/m1', 'x')).status).toBe(404);
    expect((await headRead(fakeRepo(new Map(), { 'match/m1': [C1] }), 'match/m1', 'x')).status).toBe(422);
  });
});

describe('a match with dev-box players', () => {
  it('refuses one player on both sides: it has one box and one repository', async () => {
    const stub = E.ROOM.get(E.ROOM.idFromName('mirror')) as unknown as { start(init: unknown): Promise<{ ok: boolean; status?: number; error?: string }> };
    const f = { adapter: 'devbox', model: 'anthropic/claude-haiku-5.5' };
    const r = await stub.start({ id: 'mirror', created: Date.now(), public: false, rateable: false, request: { map: 'faultline', seed: 1, factions: [{ name: 'a', ...f }, { name: 'b', ...f }] } });
    expect(r).toMatchObject({ ok: false, status: 400, error: expect.stringMatching(/only one faction/) });
  });
});

describe('what a box remembers of its player', () => {
  it('is new until it has played, and then answers the newest release it has seen, the baseline if none was kept', () => {
    expect(playerState({})).toEqual({ first: true });
    expect(playerState({ usage: { calls: 1 } })).toEqual({ first: false, seen: BASELINE_VERSION });
    expect(playerState({ played: true })).toEqual({ first: false, seen: BASELINE_VERSION });
    expect(playerState({ played: true, seen: AGENT_VERSION })).toEqual({ first: false, seen: AGENT_VERSION });
    // Its last match was void: the branch it left unmerged goes to the runner, which tells it before the next match.
    expect(playerState({ played: true, seen: AGENT_VERSION, stranded: 'match/m0' })).toEqual({ first: false, seen: AGENT_VERSION, stranded: 'match/m0' });
  });
});

describe('the turn a player would begin a match with', () => {
  const boxes = (state: { first: boolean; seen?: number }, missing = false) => ({
    ARTIFACTS: { get: async () => { if (missing) throw new Error('no such repository'); return {} as ArtifactsRepo; }, create: async () => ({}) } as ArtifactsNamespace,
    DEVBOX: { idFromName: (n: string) => n, get: () => ({ player: async () => state }) } as unknown as DurableObjectNamespace,
  });
  it('is a setup turn for a new player or a deleted repository, an update turn for one behind, and none for one up to date', async () => {
    expect(await turnBeforeMatch(boxes({ first: true }), 'anthropic/claude-test')).toBe('setup');
    expect(await turnBeforeMatch(boxes({ first: false, seen: AGENT_VERSION }, true), 'anthropic/claude-test')).toBe('setup');
    expect(await turnBeforeMatch(boxes({ first: false, seen: AGENT_VERSION - 1 }), 'anthropic/claude-test')).toBe('update');
    expect(await turnBeforeMatch(boxes({ first: false }), 'anthropic/claude-test')).toBe(AGENT_VERSION > BASELINE_VERSION ? 'update' : null);
    expect(await turnBeforeMatch(boxes({ first: false, seen: AGENT_VERSION }), 'anthropic/claude-test')).toBeNull();
    expect(await turnBeforeMatch({}, 'anthropic/claude-test')).toBeNull(); // no boxes on this server
  });
});
