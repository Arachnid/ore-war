// A finished match's interest score, tagline and story (interest.ts): worked out from the saved replay when the match ends,
// kept in the row and the API, and the commentary a match asked for above a threshold, started then or not at all.
// The commentator is never shown the score, the tagline or the story it writes.
import { afterEach, describe, expect, it } from 'vitest';
import { E, cleanUp, create, fake, info, push, until } from './helpers';
import { afterwordRunnerName } from '../src/afterword';
import { scoreMatch } from '../src/interest';
import { buildForm } from '../src/form';
import { parseReplay } from '../../src/replay/reader';
import { b64decode } from '../../src/replay/format';
import type { MatchFaction } from '../../src/server/api';

afterEach(cleanUp);

const row = (id: string) => E.DB.prepare('SELECT * FROM matches WHERE id = ?').bind(id).first<Record<string, unknown>>();
const SCRIPTED = [{ name: 'Red', adapter: 'scripted' }, { name: 'Blue', adapter: 'scripted' }];

/** The example match (test/resim), cut short: its header, the first ticks and an end line, as the runner would stream them. */
function realLines(models?: string[]): unknown[] {
  const r = parseReplay(b64decode(E.TEST_REPLAY_B64));
  if (models) r.header.factions = r.header.factions.map((f, i) => ({ ...f, model: models[i] ?? f.model }));
  const ticks = r.ticks.slice(0, 60);
  return [r.header, ...ticks.map((t) => ({ ...t, k: 'tick' })), { k: 'end', tick: ticks[ticks.length - 1].t, ranking: [0, 1], places: [0, 1] }];
}
const SPEND = [{ name: 'Red', model: 'scripted', usd: 0 }, { name: 'Blue', model: 'scripted', usd: 0 }];
async function playReal(id: string, models?: string[]): Promise<void> {
  const lines = realLines(models);
  await push(id, [
    { type: 'status', phase: 'running', tick: 0, tickCap: 300, spend: SPEND, spendUsd: 0 },
    ...lines.map((l) => ({ type: 'lines', lines: [l] })),
    { type: 'status', phase: 'done', tick: 59, tickCap: 300, spend: SPEND, spendUsd: 0, result: { ticks: 59, ranking: [0, 1], places: [0, 1], skippedWakeUps: 0 } },
  ]);
  await until(() => info(id), (m) => m.status === 'done', 'the match to finish');
}

const STORY = 'Both sides sent miners to the middle deposits at once. Red got there first and held the ore while Blue built fighters, then Blue pushed in at 2:10 and took the middle back for good.';

describe('the interest score', () => {
  it('is worked out when a match ends, from its replay alone when no model can be called', async () => {
    const made = await create({ factions: SCRIPTED });
    await playReal(made.id);
    const scored = await until(() => row(made.id), (r) => r?.interest !== null, 'the score');
    expect([scored!.auto_tagline, scored!.auto_story]).toEqual([null, null]);
    const kept = JSON.parse(scored!.interest_json as string);
    expect(kept).toMatchObject({ score: scored!.interest, signals: { ticks: expect.any(Number), ending: expect.any(String) } });
    expect(kept.modelScore).toBeUndefined();
    // The tournament tiebreak is kept beside it: what each side destroyed and captured.
    expect(JSON.parse(scored!.tally as string)).toEqual({ destroyed: [expect.any(Number), expect.any(Number)], captured: [expect.any(Number), expect.any(Number)] });
    expect((await info(made.id)).interest).toEqual({ score: scored!.interest, tagline: null, story: null, author: null });
  });

  it('asks a cheap model for a score, tagline and story, and averages its score with the signals', async () => {
    const made = await create({ factions: SCRIPTED });
    await playReal(made.id, ['a/red', 'b/blue']);
    const asked: { url: string; body: Record<string, unknown>; meta: string | null }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      asked.push({ url, body: JSON.parse(init.body as string), meta: new Headers(init.headers).get('cf-aig-metadata') });
      return Response.json({ choices: [{ message: { content: JSON.stringify({ score: 90, tagline: 'Miners race for the middle', story: STORY }) } }], usage: { prompt_tokens: 3000, completion_tokens: 200 } });
    }) as unknown as typeof fetch;
    const env = { ...E, GATEWAY_ADMIN_TOKEN: 'token', CLOUDFLARE_ACCOUNT_ID: 'acct' };
    const interest = (await scoreMatch(env, made.id, fetcher))!;
    expect(asked).toHaveLength(1);
    expect(asked[0].url).toContain('/compat/chat/completions');
    expect(asked[0].body.model).toBe('anthropic/claude-haiku-5.5');
    expect(JSON.parse(asked[0].meta!)).toEqual({ app: 'ore-wars', faction: 'interest', match: made.id });
    expect(interest).toMatchObject({ tagline: 'Miners race for the middle', story: STORY, modelScore: 90, model: 'anthropic/claude-haiku-5.5', score: Math.round((interest.signalScore + 90) / 2) });
    expect(interest.usd).toBeGreaterThan(0);
    expect((await info(made.id)).interest).toEqual({ score: interest.score, tagline: 'Miners race for the middle', story: STORY, author: 'anthropic/claude-haiku-5.5' });

    // A model that fails leaves the signals' score, with no words, and takes away the words an earlier score had.
    const failed = (await scoreMatch(env, made.id, (async () => new Response('down', { status: 500 })) as unknown as typeof fetch))!;
    expect(failed.score).toBe(failed.signalScore);
    expect(failed.tagline).toBeUndefined();
    expect((await info(made.id)).interest).toMatchObject({ tagline: null, story: null, author: null });
    expect(await scoreMatch(E, 'nosuchmatch00000')).toBeNull();

    // A match no model played is scored by its signals, with no call.
    const scripted = await create({ factions: SCRIPTED });
    await playReal(scripted.id);
    asked.length = 0;
    const plain = (await scoreMatch(env, scripted.id, fetcher))!;
    expect([asked.length, plain.tagline, plain.score]).toEqual([0, undefined, plain.signalScore]);
  });

  it('gives the model the arena coming in: what earlier matches were decided by, from their commentaries', async () => {
    const id = 'earlierfilm00001', before = Date.now() - 60_000;
    await E.REPLAYS.put(`scout/${id}.notes.json`, JSON.stringify({ tagline: 'Drained guards boarded again', notes: [] }));
    await E.DB.prepare(`INSERT INTO matches (id, created, finished, status, map, seed, factions, public, stop_token_hash, notes_key, auto_tagline)
      VALUES (?, ?, ?, 'done', 'faultline', 1, ?, 1, 'x', ?, 'NOT THIS ONE')`).bind(id, before - 100, before,
      JSON.stringify([{ name: 'Red', adapter: 'devbox', model: 'a/red', place: 0 }, { name: 'Blue', adapter: 'devbox', model: 'b/blue', place: 1 }]), `scout/${id}.notes.json`).run();
    try {
      const made = await create({ factions: SCRIPTED });
      await playReal(made.id, ['a/red', 'b/blue']);
      let body: { messages: { role: string; content: string }[] } | null = null;
      const fetcher = (async (_: string, init: RequestInit) => {
        body = JSON.parse(init.body as string);
        return Response.json({ choices: [{ message: { content: JSON.stringify({ score: 50, tagline: 'Miners race for the middle', story: STORY }) } }] });
      }) as unknown as typeof fetch;
      await scoreMatch({ ...E, GATEWAY_ADMIN_TOKEN: 'token', CLOUDFLARE_ACCOUNT_ID: 'acct' }, made.id, fetcher);
      const [system, user] = body!.messages.map((m) => m.content);
      expect(system).toContain('the arena coming in');
      expect(user).toMatch(/^# The arena coming in\n\n## What recent matches were decided by/);
      expect(user).toContain('Red v Blue: Red won. "Drained guards boarded again"');
      expect(user).toContain('# This match');
      expect(user).not.toContain('NOT THIS ONE'); // the commentary's tagline, never another match's interest words
    } finally {
      await E.DB.prepare('DELETE FROM matches WHERE id = ?').bind(id).run();
    }
  });

  it('never reaches a commentator: not in its form guide, not in what its runner is sent', async () => {
    const made = await create({ factions: SCRIPTED });
    await playReal(made.id);
    await E.DB.prepare('UPDATE matches SET factions = ?, interest = 99, pitch = ?, auto_tagline = ?, auto_story = ?, interest_json = ? WHERE id = ?')
      .bind(JSON.stringify([{ name: 'Red', adapter: 'devbox', model: 'a/red', place: 0 }, { name: 'Blue', adapter: 'devbox', model: 'b/blue', place: 1 }]), 'SECRET PITCH', 'SECRET TAGLINE', 'SECRET STORY', '{"tagline":"SECRET TAGLINE","story":"SECRET STORY"}', made.id).run();
    const form = await buildForm(E, [{ name: 'Red', model: 'a/red' }, { name: 'Blue', model: 'b/blue' }] as MatchFaction[], Date.now() + 1000, 'zzzzzzzzzzzzzzzz');
    expect(form.length).toBeGreaterThan(0);
    // 99 as a value of its own, not digits inside a timestamp or id.
    expect(JSON.stringify(form)).not.toMatch(/SECRET|[:[,]99[,}\]]/);
  });
});

describe('a commentary above an interest threshold', () => {
  it('is not the runner\'s, and starts once the match scores at least the threshold, without being shown the score', async () => {
    const made = await create({ factions: SCRIPTED, commentary: { model: 'claude-commentator', minInterest: 1 } });
    expect((await fake(made.id).look()).request!.commentary).toBeUndefined();
    expect(await row(made.id)).toMatchObject({ commentary: 'none' });
    await playReal(made.id);
    const sent = await until(() => fake(afterwordRunnerName(made.id)).afterwordSent(), (s) => s !== null, 'the commentary to start');
    const asked = JSON.parse(sent!.asked);
    expect(asked).toMatchObject({ model: 'claude-commentator' });
    expect(asked.minInterest).toBeUndefined();
    const r = (await row(made.id))!;
    expect(r.interest).toBeGreaterThanOrEqual(1);
    expect(sent!.asked).not.toContain('interest');
    expect(r.commentary).toBe('running');
  });

  it('is never written when the match scores below it', async () => {
    const made = await create({ factions: SCRIPTED, commentary: { model: 'claude-commentator', minInterest: 100 } });
    await playReal(made.id);
    await until(() => row(made.id), (r) => r?.interest !== null, 'the score');
    expect(await row(made.id)).toMatchObject({ commentary: 'none' });
    expect(await fake(afterwordRunnerName(made.id)).afterwordSent()).toBeNull();
  });

  it('is refused outside 0 to 100', async () => {
    const { post } = await import('./helpers');
    const res = await post('/api/admin/matches', { map: 'faultline', factions: SCRIPTED, commentary: { model: 'claude-commentator', minInterest: 101 } });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('minInterest');
  });
});
