// A finished match's interest score and pitch (interest.ts): worked out from the saved replay when the match ends,
// kept in the row and the API, and the commentary a match asked for above a threshold, started then or not at all.
// The commentator is never shown the score or the pitch.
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

describe('the interest score', () => {
  it('is worked out when a match ends, from its replay alone when no pitch model can be called', async () => {
    const made = await create({ factions: SCRIPTED });
    await playReal(made.id);
    const scored = await until(() => row(made.id), (r) => r?.interest !== null, 'the score');
    expect(scored!.pitch).toBeNull();
    const kept = JSON.parse(scored!.interest_json as string);
    expect(kept).toMatchObject({ score: scored!.interest, pitch: null, signals: { ticks: expect.any(Number), ending: expect.any(String) } });
    expect(kept.modelScore).toBeUndefined();
    expect((await info(made.id)).interest).toEqual({ score: scored!.interest, pitch: null });
  });

  it('asks a cheap model for a pitch and averages its score with the signals', async () => {
    const made = await create({ factions: SCRIPTED });
    await playReal(made.id, ['a/red', 'b/blue']);
    const asked: { url: string; body: Record<string, unknown>; meta: string | null }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      asked.push({ url, body: JSON.parse(init.body as string), meta: new Headers(init.headers).get('cf-aig-metadata') });
      return Response.json({ choices: [{ message: { content: '{"score": 90, "pitch": "Miners race for the middle"}' } }], usage: { prompt_tokens: 3000, completion_tokens: 200 } });
    }) as unknown as typeof fetch;
    const env = { ...E, GATEWAY_ADMIN_TOKEN: 'token', CLOUDFLARE_ACCOUNT_ID: 'acct' };
    const interest = (await scoreMatch(env, made.id, fetcher))!;
    expect(asked).toHaveLength(1);
    expect(asked[0].url).toContain('/compat/chat/completions');
    expect(asked[0].body.model).toBe('anthropic/claude-haiku-5.5');
    expect(JSON.parse(asked[0].meta!)).toEqual({ app: 'ore-wars', faction: 'interest', match: made.id });
    expect(interest).toMatchObject({ pitch: 'Miners race for the middle', modelScore: 90, model: 'anthropic/claude-haiku-5.5', score: Math.round((interest.signalScore + 90) / 2) });
    expect(interest.usd).toBeGreaterThan(0);
    expect((await info(made.id)).interest).toEqual({ score: interest.score, pitch: 'Miners race for the middle' });

    // A model that fails leaves the signals' score, with no pitch.
    const failed = (await scoreMatch(env, made.id, (async () => new Response('down', { status: 500 })) as unknown as typeof fetch))!;
    expect(failed).toMatchObject({ score: failed.signalScore, pitch: null });
    expect(await scoreMatch(E, 'nosuchmatch00000')).toBeNull();

    // A match no model played is scored by its signals, with no call.
    const scripted = await create({ factions: SCRIPTED });
    await playReal(scripted.id);
    asked.length = 0;
    const plain = (await scoreMatch(env, scripted.id, fetcher))!;
    expect([asked.length, plain.pitch, plain.score]).toEqual([0, null, plain.signalScore]);
  });

  it('never reaches a commentator: not in its form guide, not in what its runner is sent', async () => {
    const made = await create({ factions: SCRIPTED });
    await playReal(made.id);
    await E.DB.prepare('UPDATE matches SET factions = ?, interest = 99, pitch = ?, interest_json = ? WHERE id = ?')
      .bind(JSON.stringify([{ name: 'Red', adapter: 'devbox', model: 'a/red', place: 0 }, { name: 'Blue', adapter: 'devbox', model: 'b/blue', place: 1 }]), 'SECRET PITCH', '{"pitch":"SECRET PITCH"}', made.id).run();
    const form = await buildForm(E, [{ name: 'Red', model: 'a/red' }, { name: 'Blue', model: 'b/blue' }] as MatchFaction[], Date.now() + 1000, 'zzzzzzzzzzzzzzzz');
    expect(form.length).toBeGreaterThan(0);
    // Not a bare /99/: a random match id or a timestamp can hold those digits (7rmhsm3995486d7d did).
    expect(JSON.stringify(form)).not.toMatch(/SECRET|interest|:99\b/);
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
