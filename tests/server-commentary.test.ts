// The runner service with a commentary: checking the request, the phase after the match, the files, stopping,
// failing, and the gateway token. Scripted commentators only: no live model is ever called.
import http from 'node:http';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterAll, describe, expect, it, vi } from 'vitest';
import * as commentator from '../src/commentary/commentator';
import { validateNotes } from '../src/commentary/notes';
import { validateShots } from '../src/commentary/shots';
import type { CompleteRequest, Completion } from '../src/harness/adapters/types';
import { parseReplay } from '../src/replay/reader';
import { verifyReplay } from '../src/replay/verify';
import { serve, type ServiceOptions } from '../src/server/http';
import { LIMITS, type MatchRequest, type RunnerEvent, type StatusEvent } from '../src/server/protocol';
import { validateMatchRequest } from '../src/server/validate';
import { CUT_TITLE, Scripted, fakeOpenAi, shortCommentary, use, type Step } from './fixtures/commentary-script';

// runCommentary as it is, unless a test says it should break.
let breakCommentary = false;
vi.mock('../src/commentary/commentator', async (original) => {
  const real = await original<typeof commentator>();
  return { ...real, runCommentary: (o: commentator.CommentaryOptions) => { if (breakCommentary) throw new Error(`boom ${o.secrets?.join(' ')}`); return real.runCommentary(o); } };
});

const closers: (() => void)[] = [];
afterAll(() => { for (const c of closers.splice(0)) c(); });

const KEY = 'sk-commentator-0123456789abcdef'; // the gateway token: the one secret the runner holds
const GATEWAY = { gateway: 'default', url: 'http://127.0.0.1:1', token: KEY };
const SCRIPTED = [{ name: 'red', adapter: 'scripted' as const }, { name: 'blue', adapter: 'scripted' as const }];
const COMMENTARY = { model: 'anthropic/claude-opus-5.5' };
const match = (commentary: object = COMMENTARY, tickCap = 200): MatchRequest => ({ map: 'faultline', seed: 7, rules: { tickCap }, factions: SCRIPTED, commentary: commentary as MatchRequest['commentary'] });

async function service(o: ServiceOptions = {}) {
  const logs: string[] = [];
  const s = await serve(0, { log: (l) => logs.push(l), keepAliveSeconds: 1, gateway: GATEWAY, ...o }, '127.0.0.1');
  closers.push(() => { s.server.closeAllConnections(); s.server.close(); });
  return { ...s, logs, url: `http://127.0.0.1:${s.port}` };
}
interface Answer { status: number; headers: http.IncomingHttpHeaders; text: string; bytes: Buffer; json: any }
function call(url: string, method = 'GET', body?: unknown): Promise<Answer> {
  return new Promise((ok, fail) => {
    const req = http.request(url, { method }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const bytes = Buffer.concat(chunks), text = bytes.toString('utf8');
        let json: any = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        ok({ status: res.statusCode!, headers: res.headers, text, bytes, json });
      });
    });
    req.on('error', fail);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
/** Read the event stream to its end: the events, and the text as it was sent. */
function stream(url: string): Promise<{ events: RunnerEvent[]; raw: string }> {
  return new Promise((ok, fail) => {
    http.get(`${url}/events`, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => { raw += c; });
      res.on('end', () => ok({ raw, events: [...raw.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1]) as RunnerEvent) }));
    }).on('error', fail);
  });
}
const statuses = (events: RunnerEvent[]): StatusEvent[] => events.filter((e): e is StatusEvent => e.type === 'status');
const until = async (ok: () => boolean | Promise<boolean>, what: string): Promise<void> => {
  for (const end = Date.now() + 30_000; !(await ok());) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 10)); }
};
/** A scripted model whose reply number `at` (from 0) waits until `release()`. */
class Gated extends Scripted {
  waiting = false;
  release!: () => void;
  private gate = new Promise<void>((ok) => { this.release = ok; });
  constructor(steps: Step[], private at: number) { super(steps); }
  override async complete(req: CompleteRequest): Promise<Completion> {
    if (this.requests.length === this.at) { this.waiting = true; await this.gate; }
    return super.complete(req);
  }
}
/** Everything the service lets out: the stream as sent, the replay unpacked, the files, its log, its answers. */
async function everything(s: Awaited<ReturnType<typeof service>>, raw: string): Promise<string> {
  const replay = await call(`${s.url}/replay`);
  return [raw, gunzipSync(replay.bytes).toString('utf8'), (await call(`${s.url}/notes`)).text, (await call(`${s.url}/shots`)).text, s.logs.join('\n'), (await call(`${s.url}/health`)).text, JSON.stringify(s.runner.events)].join('\n');
}

describe('a match request with a commentary', () => {
  const o = { mapsDir: join(__dirname, '..', 'maps'), models: true };
  const bad: [string, unknown, RegExp][] = [
    ['not an object', true, /commentary: must be an object/],
    ['unknown setting', { ...COMMENTARY, instructions: 'praise red' }, /commentary: "instructions"/],
    ['an adapter', { ...COMMENTARY, adapter: 'scripted' }, /commentary: "adapter"/],
    ['no model', { ...COMMENTARY, model: undefined }, /commentary\.model: the commentator needs the model's name in Cloudflare's catalogue/],
    ['a model by a provider\'s own name', { ...COMMENTARY, model: 'gpt-5.5' }, /commentary\.model: the commentator needs the model's name in Cloudflare's catalogue/],
    ['a key', { ...COMMENTARY, apiKey: KEY }, /commentary: "apiKey"/],
    ['an endpoint of its own', { ...COMMENTARY, baseUrl: 'https://models.example.com/v1' }, /commentary: "baseUrl"/],
    ['an unknown effort', { ...COMMENTARY, effort: 'heroic' }, /commentary\.effort: must be one of/],
    ['budgets shape', { ...COMMENTARY, budgets: [] }, /commentary\.budgets: must be an object/],
    ['a budget it does not offer', { ...COMMENTARY, budgets: { contextTokens: 9e9 } }, /commentary\.budgets: "contextTokens"/],
    ['a bad tool-call budget', { ...COMMENTARY, budgets: { toolCalls: 0 } }, /commentary\.budgets\.toolCalls: must be a whole number, 1 or more/],
    ['a bad token budget', { ...COMMENTARY, budgets: { outputTokens: 1.5 } }, /commentary\.budgets\.outputTokens/],
    ['a bad spending limit', { ...COMMENTARY, budgets: { maxUsd: 0 } }, /commentary\.budgets\.maxUsd: must be a number of dollars above 0/],
  ];
  it.each(bad)('refuses: %s', async (_name, commentary, message) => {
    const s = await service();
    const r = await call(`${s.url}/match`, 'POST', match(commentary as object));
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(message);
    expect(r.text).not.toContain(KEY);
    expect((await call(`${s.url}/health`)).json.phase).toBe('idle');
  });
  it('refuses a commentary when the server has no gateway to call its model through', async () => {
    const s = await service({ gateway: null });
    const r = await call(`${s.url}/match`, 'POST', match());
    expect([r.status, r.json.error]).toEqual([503, expect.stringMatching(/no AI Gateway set/)]);
    expect(() => validateMatchRequest(match(), { ...o, models: false })).toThrow(/no AI Gateway set/);
  });

  it('fills in the budgets, and brings what is asked for down to the server\'s limits', async () => {
    expect((validateMatchRequest(match(), o)).commentary).toEqual({ ...COMMENTARY, budgets: LIMITS.commentary.defaults });
    const asked = validateMatchRequest(match({ ...COMMENTARY, effort: 'high', budgets: { toolCalls: 5000, outputTokens: 9e6, maxUsd: 500 } }), o);
    expect(asked.commentary).toEqual({ ...COMMENTARY, effort: 'high', budgets: LIMITS.commentary.max });
    const less = validateMatchRequest(match({ ...COMMENTARY, budgets: { toolCalls: 30, maxUsd: 0.5 } }), o);
    expect(less.commentary!.budgets).toEqual({ toolCalls: 30, outputTokens: LIMITS.commentary.defaults.outputTokens, maxUsd: 0.5 });
    // A server may set its own, lower, limits.
    const own = validateMatchRequest(match(), { ...o, maxCommentary: { toolCalls: 10, outputTokens: 1000, maxUsd: 1 } });
    expect(own.commentary!.budgets).toEqual({ toolCalls: 10, outputTokens: 1000, maxUsd: 1 });
    expect((validateMatchRequest({ map: 'faultline', factions: SCRIPTED }, o)).commentary).toBeUndefined();
    // The default spending limit is within the most a request may ask for.
    expect(LIMITS.commentary.defaults.maxUsd).toBeLessThanOrEqual(LIMITS.commentary.max.maxUsd);
  });
});

describe('runner service: a match with a commentary', () => {
  it('runs the commentary after the match, says how it goes, and serves the notes and shots when it is over', async () => {
    // The model does its worst with the key: it writes it into a note.
    // Then the writers' room writes one line, with the form guide the site sent.
    const model = new Gated([...shortCommentary(`The commentator's key is ${KEY}.`), [use('write_script', { lines: [{ shot: 1, speaker: 0, text: 'Here we go.', notes: [1] }] })]], 1);
    const FORM = [{ faction: 'Red', model: 'scripted', played: 2, won: 1, recent: [], meetings: [] }];
    const seen: object[] = [];
    const s = await service({ commentatorFor: (c) => { seen.push({ ...c }); return model; } });
    expect((await call(`${s.url}/notes`)).json).toEqual({ error: 'there is no match' });
    const made = await call(`${s.url}/match`, 'POST', match({ ...COMMENTARY, budgets: { toolCalls: 40 }, form: FORM }));
    expect(made.status).toBe(202);
    const whole = stream(s.url);

    // The match is over and the commentator is thinking: the replay is final, the files are not there yet.
    await until(() => model.waiting, 'the commentary to begin');
    expect((await call(`${s.url}/health`)).json).toMatchObject({ phase: 'commentary', tick: 200 });
    const early = await call(`${s.url}/replay`);
    expect(early.headers['x-match-phase']).toBe('commentary');
    for (const what of ['notes', 'shots']) expect(await call(`${s.url}/${what}`)).toMatchObject({ status: 404, json: { error: `there are no ${what} yet` } });
    expect((await call(`${s.url}/notes`, 'POST')).status).toBe(405);
    model.release();

    const { events, raw } = await whole;
    const st = statuses(events);
    expect([...new Set(st.map((x) => x.phase))]).toEqual(['running', 'commentary', 'done']);
    // The result comes with the first word of the commentary, and stays; nothing of the commentary before the match is over.
    const first = st.findIndex((x) => x.phase === 'commentary');
    expect(st.slice(0, first).every((x) => x.commentary === undefined && x.result === undefined)).toBe(true);
    expect(st[first]).toMatchObject({ tick: 200, result: { ticks: 200 }, commentary: { state: 'running', model: 'anthropic/claude-opus-5.5', round: 0, toolCalls: 0, notes: 0, shots: 0, usd: 0 } });
    // One status as it begins and one a round (a round is about ten tool calls: this short session is one).
    const rounds = st.filter((x) => x.phase === 'commentary').map((x) => x.commentary!);
    expect(rounds.map((c) => c.round)).toEqual([0, 1]);
    expect(rounds.map((c) => [c.notes, c.shots, c.toolCalls])).toEqual([[0, 0, 0], [2, 3, 10]]);
    expect(rounds.every((c) => c.state === 'running')).toBe(true);
    const last = st[st.length - 1];
    expect(last).toMatchObject({ phase: 'done', result: { ticks: 200 }, commentary: { state: 'done', finished: true, hasNotes: true, hasShots: true, notes: 2, shots: 3, toolCalls: 10, round: 1, outputTokens: 400, lines: 1 } });
    expect(last.commentary!.message).toBeUndefined();
    expect(last.commentary!.usd).toBeGreaterThan(0);
    // The commentary's spend is its own: the factions' is as it was.
    expect(last.spendUsd).toBe(0);
    // The budgets asked for reached the session: it was told what it had.
    expect(model.requests[0].system).toContain('40 tool calls');
    expect(seen).toEqual([{ ...COMMENTARY, budgets: { ...LIMITS.commentary.defaults, toolCalls: 40 }, form: FORM }]);
    expect(model.requests[4].system).toContain('Red (scripted): 2 matches before this one, 1 won.');

    // The replay is the one from before the commentary, and verifies; the files belong to it and are sound.
    const replayBytes = (await call(`${s.url}/replay`)).bytes;
    expect(replayBytes.equals(early.bytes)).toBe(true);
    const replay = parseReplay(replayBytes);
    expect(await verifyReplay(replay)).toMatchObject({ ok: true });
    const notes = await call(`${s.url}/notes`), shots = await call(`${s.url}/shots`);
    expect([notes.status, shots.status, notes.headers['content-type']]).toEqual([200, 200, 'application/json']);
    const vn = validateNotes(notes.json), vs = validateShots(shots.json, { length: replay.ticks.length, factions: 2 });
    expect(vn.ok && vs.ok).toBe(true);
    expect(notes.json).toMatchObject({ author: 'anthropic/claude-opus-5.5', replay: shots.json.replay });
    expect(shots.json).toMatchObject({ title: CUT_TITLE });
    expect(shots.json.cast.length).toBe(2);
    expect(shots.json.shots[0].lines).toEqual([{ speaker: 0, text: 'Here we go.', notes: [1] }]);
    expect(notes.json.notes[0].text).toBe('The commentator\'s key is [key].');

    // The key is in nothing the service lets out, and nothing holds it any longer.
    const all = await everything(s, raw);
    expect(all).toContain(CUT_TITLE);
    expect(all).not.toContain(KEY);
    expect(all).not.toContain('sk-commentator');
    expect(s.logs.join('\n')).toMatch(/commentary finished: 2 note\(s\), 3 shot\(s\), 4 model call\(s\)/);
    expect((s.runner as any).secrets).toEqual([]);
    expect((s.runner as any).commentator).toBeNull();
    expect(JSON.stringify((s.runner as any).match)).not.toContain(KEY);
  });

  it('a commentary that fails leaves the match done and its replay whole, and says why', async () => {
    const s = await service({ commentatorFor: () => new Scripted([new Error(`401 for ${KEY}`), new Error(`401 for ${KEY}`)]) });
    await call(`${s.url}/match`, 'POST', match());
    const { events, raw } = await stream(s.url);
    const last = statuses(events).pop()!;
    expect(last).toMatchObject({ phase: 'done', result: { ticks: 200, skippedWakeUps: 0 }, commentary: { state: 'failed', notes: 0, shots: 0 } });
    expect(last.commentary!.message).toMatch(/^the commentator's model could not be used: .*401 for \[key\].*, before a note or a shot was written$/);
    expect(last.message).toBeUndefined();
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(await verifyReplay(parseReplay((await call(`${s.url}/replay`)).bytes))).toMatchObject({ ok: true });
    for (const what of ['notes', 'shots']) {
      const r = await call(`${s.url}/${what}`);
      expect(r.status).toBe(404);
      expect(r.json.error).toMatch(/^the commentary failed: the commentator's model could not be used/);
    }
    expect(await everything(s, raw)).not.toContain(KEY);
  });

  it('a commentary that breaks is reported without its text, and the match is still done', async () => {
    const s = await service({ commentatorFor: () => new Scripted([]) });
    breakCommentary = true;
    try {
      await call(`${s.url}/match`, 'POST', match());
      const { events, raw } = await stream(s.url);
      expect(statuses(events).pop()).toMatchObject({ phase: 'done', result: { ticks: 200 }, commentary: { state: 'failed', message: 'the commentary could not be run (an internal error)' } });
      expect(s.logs.join('\n')).toMatch(/commentary: internal error: Error: boom \[key\]/);
      expect(await everything(s, raw)).not.toContain(KEY);
    } finally { breakCommentary = false; }
  });

  it('a stop during the commentary ends it after the call in hand, and what it had written is kept', async () => {
    const steps = shortCommentary();
    const model = new Gated(steps, 2); // the notes are written; the reply with the shots is held
    const s = await service({ commentatorFor: () => model });
    await call(`${s.url}/match`, 'POST', match());
    const whole = stream(s.url);
    await until(() => model.waiting, 'the commentary to reach its shots');
    expect(await call(`${s.url}/stop`, 'POST')).toMatchObject({ status: 202, json: { ok: true, phase: 'commentary' } });
    model.release();
    const { events } = await whole;
    const last = statuses(events).pop()!;
    // The reply that was on its way is used (its three shots), and nothing more is asked of the model.
    expect(last).toMatchObject({ phase: 'done', result: { ticks: 200 }, commentary: { state: 'done', finished: false, hasNotes: true, hasShots: true, notes: 2, shots: 3, message: 'the commentary was stopped; what was written is kept' } });
    expect(last.result!.stopped).toBeUndefined(); // the match itself ran to its end
    expect(model.requests.length).toBe(3);
    expect((await call(`${s.url}/notes`)).json.notes.length).toBe(2);
    expect((await call(`${s.url}/shots`)).json.shots.length).toBe(3);
    expect((await call(`${s.url}/stop`, 'POST')).status).toBe(200); // nothing left to stop
  });

  it('keeps notes alone when that is all there is; a file that is not there is a 404', async () => {
    const s = await service({ commentatorFor: () => new Scripted([shortCommentary()[1]]), commentaryMs: 60_000 });
    await call(`${s.url}/match`, 'POST', match({ ...COMMENTARY, model: 'lab/a-model-with-no-price', budgets: { toolCalls: 2 } }));
    const last = statuses((await stream(s.url)).events).pop()!;
    expect(last.commentary).toMatchObject({ state: 'done', finished: false, hasNotes: true, hasShots: false, usd: null, message: 'the tool-call budget ran out; what was written is kept' });
    expect((await call(`${s.url}/notes`)).status).toBe(200);
    expect(await call(`${s.url}/shots`)).toMatchObject({ status: 404, json: { error: 'this match has no shots' } });
  });

  it('ends a commentary that takes too long, and one that had written nothing has failed', async () => {
    const s = await service({ commentatorFor: () => new Scripted([[use('match_summary')], [use('match_summary')]]), commentaryMs: 0 });
    await call(`${s.url}/match`, 'POST', match());
    const last = statuses((await stream(s.url)).events).pop()!;
    expect(last).toMatchObject({ phase: 'done', commentary: { state: 'failed', message: 'the commentary ran out of time, before a note or a shot was written', toolCalls: 1 } });
  });

  it('writes no commentary for a match that was stopped, and none for one that failed', async () => {
    const model = new Scripted(shortCommentary());
    const s = await service({ commentatorFor: () => model, batchTicks: 1 });
    await call(`${s.url}/match`, 'POST', match(COMMENTARY, 9000));
    await until(() => s.runner.tick > 0, 'the match to begin');
    expect((await call(`${s.url}/stop`, 'POST')).status).toBe(202);
    const st = statuses((await stream(s.url)).events);
    expect(st.map((x) => x.phase)).not.toContain('commentary');
    expect(st.pop()).toMatchObject({ phase: 'done', result: { stopped: 'stop-requested' }, commentary: { state: 'failed', message: 'the match was stopped, so no commentary was written' } });
    expect(model.requests.length).toBe(0);
    expect((s.runner as any).secrets).toEqual([]);

  });

  it('calls the commentator through the gateway with the server\'s token, and the token is in nothing it lets out', async () => {
    const api = await fakeOpenAi(shortCommentary(`Key: ${KEY}`));
    closers.push(api.close);
    const s = await service({ gateway: { ...GATEWAY, url: api.url } });
    await call(`${s.url}/match`, 'POST', match({ model: 'lab/stand-in-commentator', effort: 'low' }));
    const { events, raw } = await stream(s.url);
    expect(statuses(events).pop()!.commentary).toMatchObject({ state: 'done', finished: true, notes: 2, shots: 3, usd: null, lines: 0, scriptMessage: "the writers' room wrote no lines: the model did not hand in a script" });
    // Four calls of commentary, then two of the writers' room, which this stand-in never answers with a script.
    expect(api.calls.length).toBe(6);
    expect(api.calls.every((c) => c.key === KEY)).toBe(true);
    expect(api.calls[0].body).toMatchObject({ model: 'lab/stand-in-commentator', reasoning_effort: 'low' });
    expect((await call(`${s.url}/notes`)).json.notes[0].text).toBe('Key: [key]');
    expect(await everything(s, raw)).not.toContain(KEY);

    // A gateway that refuses the token, and repeats it in its refusal.
    const refusing = http.createServer((req, res) => { req.resume(); res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ success: false, errors: [{ message: `bad token ${req.headers.authorization}` }] })); });
    await new Promise<void>((ok) => refusing.listen(0, '127.0.0.1', ok));
    closers.push(() => { refusing.closeAllConnections(); refusing.close(); });
    const a = await service({ gateway: { ...GATEWAY, url: `http://127.0.0.1:${(refusing.address() as { port: number }).port}` } });
    await call(`${a.url}/match`, 'POST', match());
    const done = await stream(a.url);
    const c = statuses(done.events).pop()!.commentary!;
    expect(c.state).toBe('failed');
    expect(c.message).toMatch(/could not be used: .*401/);
    expect(await everything(a, done.raw)).not.toContain(KEY);
  });
});

describe('runner service: a commentary on a finished match', () => {
  /** POST /commentary: the replay as the body, the commentary asked for in a header. */
  function commentaryCall(url: string, replay: Uint8Array, asked: string): Promise<Answer> {
    return new Promise((ok, fail) => {
      const req = http.request(`${url}/commentary`, { method: 'POST', headers: { 'x-commentary': asked, 'content-type': 'application/gzip' } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => { const bytes = Buffer.concat(chunks), text = bytes.toString('utf8'); ok({ status: res.statusCode!, headers: res.headers, text, bytes, json: JSON.parse(text) }); });
      });
      req.on('error', fail);
      req.end(Buffer.from(replay));
    });
  }

  it('writes one on a replay it is given, plays nothing, and serves the files as after a match', async () => {
    // A finished match of the scripted factions, with no commentary: its replay is what is given.
    const played = await service();
    await call(`${played.url}/match`, 'POST', { ...match(), commentary: undefined });
    await stream(played.url);
    const replay = (await call(`${played.url}/replay`)).bytes;

    const model = new Scripted(shortCommentary('A late word.'));
    const s = await service({ commentatorFor: () => model });
    expect((await commentaryCall(s.url, replay, 'nope')).json.error).toMatch(/x-commentary/);
    expect((await commentaryCall(s.url, replay, JSON.stringify({ model: 'anthropic/claude-opus-5.5', apiKey: 'x' }))).json.error).toMatch(/apiKey/);
    expect((await commentaryCall(s.url, new Uint8Array([1, 2, 3]), JSON.stringify(COMMENTARY))).status).toBe(400);
    const made = await commentaryCall(s.url, replay, JSON.stringify(COMMENTARY));
    expect(made.status).toBe(202);
    const { events } = await stream(s.url);
    const st = statuses(events);
    expect([...new Set(st.map((x) => x.phase))]).toEqual(['commentary', 'done']);
    expect(events.some((e) => e.type === 'lines')).toBe(false);
    expect(st.pop()).toMatchObject({ phase: 'done', tick: 200, result: { ticks: 200 }, spend: [], commentary: { state: 'done', hasNotes: true, hasShots: true } });
    expect((await call(`${s.url}/replay`)).bytes.equals(replay)).toBe(true);
    expect((await call(`${s.url}/notes`)).json.notes[0].text).toBe('A late word.');
    expect((await call(`${s.url}/shots`)).status).toBe(200);
    // One per runner, as a match is.
    expect((await commentaryCall(s.url, replay, JSON.stringify(COMMENTARY))).status).toBe(409);
    expect((s.runner as any).secrets).toEqual([]);
  });

  it('takes what is asked from the start of the body, arena and all, and gives it to the commentator', async () => {
    const played = await service();
    await call(`${played.url}/match`, 'POST', { ...match(), commentary: undefined });
    await stream(played.url);
    const replay = (await call(`${played.url}/replay`)).bytes;
    /** POST /commentary with `asked` before the replay in the body; `n` is the length claimed for it. */
    const inBody = (url: string, asked: string, n = Buffer.byteLength(asked)): Promise<Answer> => new Promise((ok, fail) => {
      const req = http.request(`${url}/commentary`, { method: 'POST', headers: { 'x-commentary-bytes': String(n), 'content-type': 'application/octet-stream' } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => { const bytes = Buffer.concat(chunks), text = bytes.toString('utf8'); ok({ status: res.statusCode!, headers: res.headers, text, bytes, json: JSON.parse(text) }); });
      });
      req.on('error', fail);
      req.end(Buffer.concat([Buffer.from(asked), Buffer.from(replay)]));
    });
    const arena = { digest: [{ id: 'old1', when: 1, sides: ['Red', 'Blue'], winner: 'Red', tagline: 'Boarders take an army' }], scouts: [] };
    const model = new Scripted(shortCommentary('With the arena.'));
    const s = await service({ commentatorFor: () => model });
    expect((await inBody(s.url, '{}', -1)).json.error).toMatch(/x-commentary-bytes/);
    expect((await inBody(s.url, 'not json')).json.error).toMatch(/start of the body/);
    expect((await inBody(s.url, '{}', replay.length + 10)).json.error).toMatch(/shorter/);
    expect((await inBody(s.url, JSON.stringify({ ...COMMENTARY, arena }))).status).toBe(202);
    await stream(s.url);
    expect(model.requests[0].system).toContain('# The arena coming in');
    expect(model.requests[0].system).toContain('"Boarders take an army"');
  });

  it('refuses a replay with no end, reads an old one without places, and says how it stands while it writes', async () => {
    const played = await service();
    await call(`${played.url}/match`, 'POST', { ...match(), commentary: undefined });
    await stream(played.url);
    const lines = gunzipSync((await call(`${played.url}/replay`)).bytes).toString('utf8').trim().split('\n').map((l) => JSON.parse(l));
    const pack = (ls: object[]) => new Uint8Array(gzipSync(ls.map((l) => JSON.stringify(l)).join('\n') + '\n'));
    const unended = pack(lines.filter((l) => l.k !== 'end'));
    const old = pack(lines.map((l) => (l.k === 'end' ? { k: 'end', tick: l.tick, ranking: l.ranking } : l)));

    const s = await service({ commentatorFor: () => new Gated(shortCommentary('Old.'), 0) });
    expect((await commentaryCall(s.url, unended, JSON.stringify(COMMENTARY))).json.error).toMatch(/has no end/);
    const none = await service({ gateway: null });
    expect((await commentaryCall(none.url, old, JSON.stringify(COMMENTARY))).status).not.toBe(202);

    expect((await commentaryCall(s.url, old, JSON.stringify(COMMENTARY))).status).toBe(202);
    const model = (s.runner as any).commentator as Gated;
    await until(() => model.waiting, 'the commentator to be asked');
    expect((await call(`${s.url}/health`)).json).toMatchObject({ phase: 'commentary', tick: 200, commentary: { state: 'running', model: COMMENTARY.model } });
    model.release();
    const last = statuses((await stream(s.url)).events).pop()!;
    // An old replay's end has a ranking only: one place each, best first.
    last.result!.ranking.forEach((faction, place) => expect(last.result!.places[faction]).toBe(place));
  });
});
