// Moderation of strangers' public text (cloud/src/moderation.ts): Llama Guard's verdicts in either shape, what of a
// match's replay is read, and a handle or model refused at save.
import { describe, expect, it } from 'vitest';
import { MODERATION, PublicText, chunks, jsonField, judge, llamaGuard, publicText, verdictOf, wordsOfSource } from '../cloud/src/moderation';
import type { ReplayLine } from '../src/replay/format';
import { player, site } from './team-site';
import { afterEach } from 'vitest';

const closers: (() => void)[] = [];
afterEach(() => { for (const c of closers.splice(0)) c(); });

describe('a moderation verdict', () => {
  it('is read from Llama Guard\'s answer in either shape', () => {
    expect(verdictOf({ response: { safe: true, categories: [] } })).toEqual({ ok: true });
    expect(verdictOf({ response: { safe: false, categories: ['S10'] } })).toEqual({ ok: false, why: 'hate' });
    expect(verdictOf({ response: 'safe' })).toEqual({ ok: true });
    expect(verdictOf({ response: 'unsafe\nS12,S1' })).toEqual({ ok: false, why: 'sexual content, violent crimes' });
    expect(verdictOf('unsafe\nS5')).toEqual({ ok: false, why: 'defamation' });
    expect(() => verdictOf({ response: 42 })).toThrow(/no verdict/);
  });
  it('lets through what only a strategy game\'s talk would trip: weapons, advice, code', () => {
    expect(verdictOf({ response: { safe: false, categories: ['S9', 'S14'] } })).toEqual({ ok: true });
    expect(verdictOf({ response: { safe: false, categories: ['S9', 'S10'] } })).toEqual({ ok: false, why: 'hate' });
  });
  it('is asked part by part, and stops at the first part not fit to show', async () => {
    const calls: string[] = [];
    const moderate = llamaGuard({ run: async (model, input) => {
      expect(model).toBe(MODERATION.model);
      const text = (input.messages as { content: string }[])[0].content;
      calls.push(text);
      return { response: { safe: !text.includes('BAD'), categories: text.includes('BAD') ? ['S10'] : [] } };
    } });
    const many = Array.from({ length: 20 }, (_, i) => `${i} ${'x'.repeat(900)}`);
    expect(await moderate(many)).toEqual({ ok: true });
    expect(calls.length).toBe(chunks(many, MODERATION.chunkChars).length);
    expect(calls.every((c) => c.length <= MODERATION.chunkChars)).toBe(true);
    calls.length = 0;
    expect(await moderate(['fine', 'BAD', ...many])).toEqual({ ok: false, why: 'hate' });
    expect(calls).toHaveLength(1);
  });
});

describe('a match\'s public text', () => {
  const lines: ReplayLine[] = [
    { k: 'header', version: 2, map: {} as never, seed: 1, rules: {} as never, parts: null, factions: [{ name: 'Aces', site: 0, model: 'team' }, { name: 'Bees', site: 1, model: 'team' }] },
    { k: 'design', id: 1, faction: 0, name: 'miner', kind: 'bot', parts: null, wasm: '', source: '// go and mine\nconst x = 1; /* a block\ncomment */ log("found ore"); const y = "12";' },
    { k: 'wake', tick: 0, faction: 0, observation: { text: 'the game\'s own report, not read' }, transcript: [{ name: 'write_notes', input: { text: 'my plan' }, result: 'saved' }, { name: 'save_design', input: { name: 'scout', source: 'never read whole' }, result: 'ok' }], commands: [], dms: [{ to: 1, text: 'hello there' }], notes: 'my plan' },
    { k: 'tick', t: 1, units: [], wrecks: [], deposits: [], tx: [], rx: [], touch: [], shots: [], ev: [], logs: [[5, 'bot says hi'], [6, 'bot says hi']], traps: [], steps: [] } as never,
  ];
  it('is the players\' words, each once: names, comments and strings, messages, notes, inputs, logs', () => {
    expect(wordsOfSource('// one\nlet a = "two"; /* three */ let b = \'4\'; `five`')).toEqual(['one', 'two', 'three', 'five']);
    expect(publicText(lines)).toEqual(['Aces', 'Bees', 'miner', 'go and mine', 'a block comment', 'found ore', 'hello there', 'my plan', 'scout', 'bot says hi']);
    // From the file's lines as they are, a tick read only for its logs, the same.
    const p = new PublicText();
    for (const l of lines) p.raw(JSON.stringify(l));
    expect(p.texts).toEqual(publicText(lines));
    expect(jsonField('{"k":"tick","logs":[[1,"a ] , \\" b"]],"x":2}', 'logs')).toBe('[[1,"a ] , \\" b"]]');
    expect(jsonField('{"k":"tick","t":5,"logs":[]}', 't')).toBe('5');
    expect(jsonField('{"k":"tick"}', 'logs')).toBeNull();
  });
  it('lists a match only when it is all fit to show, and reads none past its size', async () => {
    expect(await judge(publicText(lines), async () => ({ ok: true }))).toBe('ok');
    expect(await judge(publicText(lines), async (t) => (t.includes('hello there') ? { ok: false, why: 'hate' } : { ok: true }))).toBe('flagged: hate');
    const long: ReplayLine[] = [...lines, ...Array.from({ length: 200 }, (_, i) => ({ ...lines[2], dms: [{ to: 1, text: `${i} ${'y'.repeat(900)}` }] }) as ReplayLine)];
    expect(await judge(publicText(long), async () => ({ ok: true }))).toMatch(/^unchecked: \d+ characters of text, more than moderation reads/);
  });
});

describe('a team\'s name', () => {
  it('is refused when moderation will not show it, and checked again when it changes', async () => {
    const s = await site(closers, { moderate: async (t) => (t.some((x) => /rude/i.test(x)) ? { ok: false, why: 'hate' } : { ok: true }) });
    const a = await player(s.url, 'Aces');
    expect((await a.run('team', '--handle', 'Rude Team')).out).toBe('not changed: that handle is not one the site will show (hate): choose another');
    expect((await a.run('team', '--model', 'rude model')).out).toBe('not changed: that model is not one the site will show (hate): choose another');
    expect((await a.run('team', '--handle', 'Polite')).out).toMatch(/^Changed\. Your team: Polite/);
    // A GitHub login moderation refuses is not used as a handle.
    const got = await (await fetch(`${s.url}/api/auth/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ github_token: 'fake_rude-login' }) })).json() as { team: { handle: string } };
    expect(got.team.handle).toMatch(/^team-[0-9a-f]{6}$/);
  });
});
