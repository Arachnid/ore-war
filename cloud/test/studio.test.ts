// The studio (studio.ts): a commentary's spoken lines voiced a few at a time, the clips kept in R2 and served,
// the voiced cut saved and the row pointed at it; a speech service that keeps failing ends it, and the cut stands.
import { createExecutionContext, createMessageBatch, getQueueResult, runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import type { ShotsFile } from '../../src/commentary/shots';
import { srt } from '../../src/commentary/subtitles';
import { audioOf, linesOf, voiceStep, voicedFile, voicedKeyOf, voicePrefixOf, type Production } from '../src/studio';
import { BASE, E, app, get, info, post } from './helpers';
import { RENDER_RESTARTS, rendererName, slotRendererName } from '../src/studio';
import { consumeRenders, OVERVIEW_TRIES, RENDER_TRIES, queueOverview, type RenderJob } from '../src/renders';

/** Hand one job to the render queue's consumer, as the queue would on its `attempts`th try; what it did with it. */
async function deliver(id: string, attempts = 1): Promise<'ack' | 'retry'> {
  const stamp = (await E.STUDIO.get(E.STUDIO.idFromName(id)).status())!.stamp;
  const batch = createMessageBatch<RenderJob>('ore-war-renders', [{ id: `m-${id}-${attempts}`, timestamp: Date.now(), attempts, body: { id, stamp } }]);
  const ctx = createExecutionContext();
  await consumeRenders(batch, E, 60_000);
  const result = await getQueueResult(batch, ctx);
  return result.retryMessages.length ? 'retry' : 'ack';
}
const slots = async () => (await E.DB.prepare('SELECT slot, match FROM render_slots ORDER BY slot').all<{ slot: number; match: string | null }>()).results;
afterEach(async () => {
  await E.DB.prepare('UPDATE render_slots SET match = NULL, until = 0').run();
  for (const slot of [0, 1]) await E.RENDERER.get(E.RENDERER.idFromName(slotRendererName(slot))).reset();
});

/** `frames` MPEG-1 layer III frames, 128 kbit/s at 44.1 kHz: 26.1 ms each. */
function mp3(frames: number): Uint8Array {
  const frame = new Uint8Array(417);
  frame.set([0xff, 0xfb, 0x90, 0x00]);
  const out = new Uint8Array(417 * frames);
  for (let i = 0; i < frames; i++) out.set(frame, i * 417);
  return out;
}
const SHA = 'ab'.repeat(32);
const CAST = [{ name: 'Jax', voice: 'voice-a' }, { name: 'Ada', voice: 'voice-b' }];
const FILE: ShotsFile = { version: 1, replay: SHA, author: 'm', title: 'T', cast: CAST, shots: [
  { from: 0, to: 9, speed: 10, camera: { fit: 'map' }, narration: '', lines: [{ speaker: 0, text: 'One.' }, { speaker: 1, text: 'Two.' }, { speaker: 0, text: 'Three.' }] },
  { from: 10, to: 10, speed: 0, camera: { fit: 'map' }, narration: 'A still.' },
  { from: 11, to: 20, speed: 10, camera: { fit: 'map' }, narration: '', lines: [{ speaker: 1, text: 'Four.' }, { speaker: 0, text: 'Five.' }] },
] };
const ids: string[] = [];
afterEach(async () => { for (const id of ids.splice(0)) await E.DB.prepare('DELETE FROM matches WHERE id = ?').bind(id).run(); });

async function matchWith(id: string, file: ShotsFile = FILE): Promise<string> {
  ids.push(id);
  const key = `replays/${id}.shots.json`;
  await E.REPLAYS.put(key, JSON.stringify(file));
  await E.DB.prepare(`INSERT INTO matches (id, created, finished, status, map, seed, factions, stop_token_hash, commentary, commentary_spend, shots_key)
    VALUES (?, 1, 2, 'done', 'faultline', 1, '[]', 'x', 'done', '{"model":"m","usd":1}', ?)`).bind(id, key).run();
  return key;
}
const fresh = (id: string, shotsKey: string): Production => ({ id, shotsKey, stamp: 77, state: 'voicing', voiced: [], characters: 0, tries: 0, error: null });

describe('the studio', () => {
  it('takes the audio in any shape the binding gives it', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const fetcher = (async (url: string) => (url === 'https://r2.example/a.mp3' ? new Response(bytes) : new Response('', { status: 403 }))) as unknown as typeof fetch;
    expect(await audioOf(bytes)).toEqual(bytes);
    expect(await audioOf(bytes.buffer)).toEqual(bytes);
    expect(await audioOf(new Response(bytes).body)).toEqual(bytes);
    expect(await audioOf({ audio: 'https://r2.example/a.mp3' }, fetcher)).toEqual(bytes);
    expect(await audioOf({ result: { audio: btoa('\x01\x02\x03') } })).toEqual(bytes);
    expect(await audioOf({ state: 'Completed', result: { audio: 'https://r2.example/a.mp3' } }, fetcher)).toEqual(bytes);
    await expect(audioOf({ state: 'Queued', result: {} })).rejects.toThrow(/says Queued/);
    await expect(audioOf({ audio: 'https://r2.example/gone.mp3' }, fetcher)).rejects.toThrow(/HTTP 403/);
    await expect(audioOf({ nothing: 1 })).rejects.toThrow(/no audio/);
  });

  it('lists the lines in cut order, and gives each its clip and length', () => {
    expect(linesOf(FILE).map(([s, l, t, v]) => `${s}.${l} ${v} ${t}`)).toEqual(['0.0 voice-a One.', '0.1 voice-b Two.', '0.2 voice-a Three.', '2.0 voice-b Four.', '2.1 voice-a Five.']);
    expect(() => linesOf({ ...FILE, cast: [{ name: 'Jax' }] })).toThrow(/Jax has no voice/);
    const v = voicedFile(FILE, [[0, 0, 900], [0, 1, 1000], [0, 2, 1100], [2, 0, 500], [2, 1, 600]], 77);
    expect(v.shots[0].lines).toEqual([{ speaker: 0, text: 'One.', ms: 900, audio: 'v77-s01-l01.mp3' }, { speaker: 1, text: 'Two.', ms: 1000, audio: 'v77-s01-l02.mp3' }, { speaker: 0, text: 'Three.', ms: 1100, audio: 'v77-s01-l03.mp3' }]);
    expect(v.shots[0].speed).toBe(FILE.shots[0].speed); // kept: the director slows a shot whose lines run long as it plays
    expect(v.shots[1]).toEqual(FILE.shots[1]);
  });

  it('voices a few lines a step, keeps the clips, then saves the voiced cut and serves it', async () => {
    const id = 'studio0000000001', key = await matchWith(id);
    const said: string[] = [];
    const speak = async (text: string, voice: string) => { said.push(`${voice}: ${text}`); return mp3(40); };
    const p = fresh(id, key);
    expect(await voiceStep(E, p, speak)).toBe('more');
    expect(p.voiced.length).toBe(4);
    expect(await voiceStep(E, p, speak)).toBe('end');
    expect(said).toEqual(['voice-a: One.', 'voice-b: Two.', 'voice-a: Three.', 'voice-b: Four.', 'voice-a: Five.']);
    expect([p.state, p.characters, p.voiced[0][2]]).toEqual(['done', 24, 1045]);

    const row = await E.DB.prepare('SELECT * FROM matches WHERE id = ?').bind(id).first<Record<string, unknown>>();
    expect(row).toMatchObject({ shots_key: voicedKeyOf(id, 77), voice_prefix: voicePrefixOf(id, 77), production: 'done', production_error: null });
    expect(JSON.parse(row!.production_spend as string)).toEqual({ model: 'elevenlabs/eleven-v3', characters: 24, usd: 0 });
    // The voiced cut is the match's cut now; its clips are served, and nothing else is.
    expect(await info(id)).toMatchObject({ commentary: { production: 'done', voiceUrl: `/api/matches/${id}/voice/`, shotsUrl: `/api/matches/${id}/shots` } });
    const shots = await (await get(`/api/matches/${id}/shots`)).json<ShotsFile>();
    expect(shots.shots[2].lines![1]).toEqual({ speaker: 0, text: 'Five.', ms: 1045, audio: 'v77-s03-l02.mp3' });
    const clip = await get(`/api/matches/${id}/voice/v77-s03-l02.mp3`);
    expect([clip.status, clip.headers.get('content-type'), (await clip.arrayBuffer()).byteLength]).toEqual([200, 'audio/mpeg', 417 * 40]);
    expect(clip.headers.get('accept-ranges')).toBe('bytes');
    // A stamped clip is one voicing's and never changes; a plain name (older voiced files) is the current voicing's,
    // which a later commentary replaces, so a browser must ask again rather than keep it.
    expect(clip.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    const plain = await get(`/api/matches/${id}/voice/s03-l02.mp3`);
    expect([plain.status, plain.headers.get('cache-control'), (await plain.arrayBuffer()).byteLength]).toEqual([200, 'no-cache', 417 * 40]);
    expect((await get(`/api/matches/${id}/voice/v78-s03-l02.mp3`)).status).toBe(404); // another voicing's, which there never was
    // A part of it, for a browser seeking in a clip it has not loaded whole.
    const ranged = (range: string) => app.fetch(new Request(`${BASE}/api/matches/${id}/voice/s03-l02.mp3`, { headers: { range } }));
    const part = await ranged('bytes=100-199');
    expect([part.status, part.headers.get('content-range'), part.headers.get('content-length'), (await part.arrayBuffer()).byteLength]).toEqual([206, `bytes 100-199/${417 * 40}`, '100', 100]);
    const tail = await ranged('bytes=-10');
    expect([tail.status, tail.headers.get('content-range'), (await tail.arrayBuffer()).byteLength]).toEqual([206, `bytes ${417 * 40 - 10}-${417 * 40 - 1}/${417 * 40}`, 10]);
    expect((await ranged(`bytes=${417 * 40}-`)).status).toBe(416);
    expect((await ranged('bytes=0-1,5-6')).status).toBe(200);
    expect((await get(`/api/matches/${id}/voice/s09-l09.mp3`)).status).toBe(404);
    expect((await get(`/api/matches/${id}/voice/..%2Fshots.json`)).status).toBe(404);
    expect((await get(`/api/matches/nosuchmatch00000/voice/s01-l01.mp3`)).status).toBe(404);
  });

  it('tries a failing line again, then gives up; the cut stands unvoiced', async () => {
    const id = 'studio0000000002', key = await matchWith(id);
    let n = 0;
    const speak = async () => { if (++n > 1) throw new Error('quota'); return mp3(10); };
    const p = fresh(id, key);
    expect(await voiceStep(E, p, speak)).toBe('retry');
    expect([p.voiced.length, p.tries, p.error]).toEqual([1, 1, 'line 2 of 5: quota']);
    expect(await voiceStep(E, p, speak)).toBe('retry');
    expect(await voiceStep(E, p, speak)).toBe('end');
    expect(p.state).toBe('failed');
    expect(await E.DB.prepare('SELECT shots_key, production, production_error FROM matches WHERE id = ?').bind(id).first())
      .toEqual({ shots_key: key, production: 'failed', production_error: 'the speech service failed: line 2 of 5: quota' });
    expect(await info(id)).toMatchObject({ commentary: { production: 'failed', voiceUrl: null, shotsUrl: `/api/matches/${id}/shots` } });
  });

  it('is started on a cut with lines, not on one without; and without the AI binding it says why', async () => {
    const studio = (id: string) => E.STUDIO.get(E.STUDIO.idFromName(id));
    expect(await studio('studio0000000009').start('studio0000000009', 'replays/none.json')).toEqual({ lines: 0 });
    expect(await studio('studio0000000009').status()).toBeNull();

    const id = 'studio0000000004', key = await matchWith(id);
    expect(await studio(id).start(id, key)).toEqual({ lines: 5 });
    expect(await studio(id).start(id, key)).toEqual({ lines: -1 }); // the same file again: the voicing in hand goes on
    // Its cut is held back until its voices are in (and so it is in no list of matches with one).
    expect((await info(id)).commentary).toMatchObject({ production: 'voicing', voiceUrl: null, shotsUrl: null });
    const listed = async () => (await (await get('/api/matches?commentary=yes')).json<{ matches: { id: string }[] }>()).matches.map((m) => m.id);
    expect(await listed()).not.toContain(id);
    await E.DB.prepare(`UPDATE matches SET production = 'done' WHERE id = ?`).bind(id).run();
    expect(await listed()).toContain(id);
    await E.DB.prepare(`UPDATE matches SET production = 'voicing' WHERE id = ?`).bind(id).run();
    await runDurableObjectAlarm(studio(id));
    expect(await studio(id).status()).toMatchObject({ state: 'voicing', tries: 1, error: 'line 1 of 5: this Worker has no AI binding' });
  });

  it('makes the video of a cut with nothing to say, keeps it and serves it, then stops the renderer', async () => {
    const studio = (id: string) => E.STUDIO.get(E.STUDIO.idFromName(id)), renderer = (_id: string) => E.RENDERER.get(E.RENDERER.idFromName(slotRendererName(0)));
    const id = 'studio0000000005', key = await matchWith(id, { ...FILE, shots: [FILE.shots[1]] });
    expect(await studio(id).start(id, key)).toEqual({ lines: 0 });
    await runDurableObjectAlarm(studio(id));
    // On the render queue: nothing is started until the queue hands the job a slot.
    expect(await studio(id).status()).toMatchObject({ state: 'queued' });
    expect(await info(id)).toMatchObject({ commentary: { production: 'none', video: 'rendering', videoUrl: null } });
    expect(await deliver(id)).toBe('ack');
    expect(await slots()).toEqual([{ slot: 0, match: id }, { slot: 1, match: null }]);
    expect(await renderer(id).look()).toEqual({ booted: 1, halted: 0, asked: [`POST /render {"match":"${id}","width":720,"height":1280,"fps":30}`] });
    expect((await get(`/api/matches/${id}/video`)).status).toBe(404);
    expect((await get(`/api/matches/${id}/subtitles`)).status).toBe(404);
    // Still going: asked again later.
    await runDurableObjectAlarm(studio(id));
    expect((await renderer(id).look()).asked.at(-1)).toBe('GET /health');
    const bytes = Array.from({ length: 1000 }, (_, i) => i % 256);
    await renderer(id).finish(bytes);
    await runDurableObjectAlarm(studio(id));
    expect(await renderer(id).look()).toMatchObject({ halted: 1 });
    expect(await studio(id).status()).toMatchObject({ state: 'done', video: 'done' });
    expect(await slots()).toEqual([{ slot: 0, match: null }, { slot: 1, match: null }]);
    const { videoUrl } = (await info(id)).commentary!;
    expect(await info(id)).toMatchObject({ commentary: { video: 'done', videoError: null, videoUrl: expect.stringMatching(new RegExp(`^/api/matches/${id}/video\\?v=\\d+$`)) } });
    // The stamped address the page is given is kept a year; the plain one is asked again, as a remade video replaces it.
    const stamped = await get(videoUrl!);
    expect([stamped.status, stamped.headers.get('cache-control')]).toEqual([200, 'public, max-age=31536000, immutable']);
    await stamped.arrayBuffer();
    const whole = await get(`/api/matches/${id}/video`);
    expect(whole.headers.get('cache-control')).toBe('no-cache');
    expect([whole.status, whole.headers.get('content-type'), whole.headers.get('accept-ranges'), [...new Uint8Array(await whole.arrayBuffer())]]).toEqual([200, 'video/mp4', 'bytes', bytes]);
    const part = await (await import('./helpers')).app.fetch(new Request(`https://ore.example/api/matches/${id}/video?download=1`, { headers: { range: 'bytes=10-19' } }));
    expect([part.status, part.headers.get('content-range'), part.headers.get('content-disposition'), [...new Uint8Array(await part.arrayBuffer())]])
      .toEqual([206, 'bytes 10-19/1000', `attachment; filename="ore-wars-${id}.mp4"`, bytes.slice(10, 20)]);
    // Link-preview fetchers may ask with HEAD first: the size and type, no body.
    const head = await (await import('./helpers')).app.fetch(new Request(`https://ore.example/api/matches/${id}/video`, { method: 'HEAD' }));
    expect([head.status, head.headers.get('content-type'), head.headers.get('content-length'), (await head.arrayBuffer()).byteLength]).toEqual([200, 'video/mp4', '1000', 0]);
    // Its words as SRT, made from the cut as the renderer makes them.
    const subs = await get(`/api/matches/${id}/subtitles`);
    expect([subs.status, subs.headers.get('content-type'), await subs.text()]).toEqual([200, 'application/x-subrip; charset=utf-8', srt({ ...FILE, shots: [FILE.shots[1]] })]);
    expect(await (await get(`/api/matches/${id}/subtitles`)).text()).toContain("A still.");
    expect((await (await import('./helpers')).app.fetch(new Request(`https://ore.example/api/matches/${id}/subtitles?download=1`))).headers.get('content-disposition')).toBe(`attachment; filename="ore-war-${id}.srt"`);
  });

  it('says why a video failed, and the cut stands', async () => {
    const studio = (id: string) => E.STUDIO.get(E.STUDIO.idFromName(id)), renderer = (_id: string) => E.RENDERER.get(E.RENDERER.idFromName(slotRendererName(0)));
    const id = 'studio0000000006', key = await matchWith(id, { ...FILE, shots: [FILE.shots[1]] });
    await studio(id).start(id, key);
    await runDurableObjectAlarm(studio(id));
    await deliver(id);
    await renderer(id).breakIt('Chromium crashed');
    await runDurableObjectAlarm(studio(id));
    expect(await info(id)).toMatchObject({ commentary: { shotsUrl: `/api/matches/${id}/shots`, video: 'failed', videoError: 'the video failed: Chromium crashed', videoUrl: null } });
    expect(await renderer(id).look()).toMatchObject({ halted: 1 });
  });

  it('puts a video back on the queue when its renderer was restarted in the middle of it, twice, then says so', async () => {
    const studio = (id: string) => E.STUDIO.get(E.STUDIO.idFromName(id)), renderer = () => E.RENDERER.get(E.RENDERER.idFromName(slotRendererName(0)));
    const id = 'studio0000000031', key = await matchWith(id, { ...FILE, shots: [FILE.shots[1]] });
    await renderer().reset();
    await studio(id).start(id, key);
    await runDurableObjectAlarm(studio(id));
    for (let k = 1; k <= RENDER_RESTARTS; k++) {
      expect(await deliver(id)).toBe('ack');
      expect(await studio(id).status()).toMatchObject({ state: 'rendering', slot: 0 });
      await renderer().restart(); // a deploy replaced its Container
      await runDurableObjectAlarm(studio(id));
      // Back on the queue, its slot given back, the video still coming.
      expect(await studio(id).status()).toMatchObject({ state: 'queued', restarts: k });
      expect(await slots()).toEqual([{ slot: 0, match: null }, { slot: 1, match: null }]);
      expect(await info(id)).toMatchObject({ commentary: { video: 'rendering', videoError: null } });
    }
    await deliver(id);
    await renderer().restart();
    await runDurableObjectAlarm(studio(id));
    expect(await info(id)).toMatchObject({ commentary: { video: 'failed', videoError: 'the render service was restarted in the middle of the video (its Container was stopped or replaced)' } });
    // Asked again, it has its restarts back.
    await renderer().reset();
    expect(await studio(id).rerender(id, key)).toBe(true);
    expect(await studio(id).status()).toMatchObject({ state: 'queued', restarts: 0 });
  });

  it('makes a finished match\'s poster, keeps it and serves it, then stops the renderer; the admin can ask again', async () => {
    const studio = (id: string) => E.STUDIO.get(E.STUDIO.idFromName(id)), renderer = (id: string) => E.RENDERER.get(E.RENDERER.idFromName(rendererName(id)));
    const id = 'studio0000000007';
    ids.push(id);
    await E.DB.prepare(`INSERT INTO matches (id, created, finished, status, map, seed, factions, stop_token_hash, replay_key) VALUES (?, 1, 2, 'done', 'faultline', 1, '[]', 'x', 'r')`).bind(id).run();
    expect((await info(id)).posterUrl).toBeNull();
    expect((await get(`/api/matches/${id}/poster`)).status).toBe(404);
    await studio(id).poster(id);
    await runDurableObjectAlarm(studio(id));
    // The poster, then in the same boot the overview the front page shows while the match loads, and the share card.
    expect(await renderer(id).look()).toEqual({ booted: 1, halted: 1, asked: [`POST /poster {"match":"${id}","view":"poster"}`, `POST /poster {"match":"${id}","view":"overview"}`, `POST /poster {"match":"${id}","view":"card"}`] });
    const url = (await info(id)).posterUrl as string;
    expect(url).toMatch(new RegExp(`^/api/matches/${id}/poster\\?v=\\d+$`));
    const pic = await get(url);
    expect([pic.status, pic.headers.get('content-type'), [...new Uint8Array(await pic.arrayBuffer())]]).toEqual([200, 'image/jpeg', [0xff, 0xd8, 0xff, 0xd9]]);
    const overview = await get(`${url}&view=overview`);
    expect([overview.status, overview.headers.get('content-type'), [...new Uint8Array(await overview.arrayBuffer())]]).toEqual([200, 'image/jpeg', [0xff, 0xd8, 0xff, 0xd9]]);
    const card = await get(`${url}&view=card`);
    expect([card.status, card.headers.get('content-type')]).toEqual([200, 'image/jpeg']);
    // A match from before share cards: the poster stands in for its card.
    const stamp = /v=(\d+)/.exec(url)![1];
    await E.REPLAYS.delete(`poster/${id}/${stamp}.card.jpg`);
    expect([...new Uint8Array(await (await get(`${url}&view=card`)).arrayBuffer())]).toEqual([0xff, 0xd8, 0xff, 0xd9]);
    // A render service that will not make one leaves the match as it was.
    await renderer(id).posterIs(null);
    expect((await post(`/api/admin/matches/${id}/poster`, {})).status).toBe(202);
    await runDurableObjectAlarm(studio(id));
    expect(await renderer(id).look()).toMatchObject({ booted: 2, halted: 2 });
    expect((await info(id)).posterUrl).toBe(url);
    // Only a finished match with a replay; and only the admin.
    await E.DB.prepare(`UPDATE matches SET status = 'failed' WHERE id = ?`).bind(id).run();
    expect((await post(`/api/admin/matches/${id}/poster`, {})).status).toBe(409);
    expect((await post(`/api/admin/matches/nosuchmatch00000/poster`, {})).status).toBe(404);
    expect((await post(`/api/admin/matches/${id}/poster`, {}, { 'cf-access-jwt-assertion': 'forged' })).status).toBe(401);
  });

  it('makes the overview of a match as it begins, on the queue: kept, served and on the match; tried again when it cannot be made', async () => {
    const renderer = (id: string) => E.RENDERER.get(E.RENDERER.idFromName(rendererName(id)));
    const overview = async (id: string, attempts = 1): Promise<'ack' | 'retry'> => {
      const batch = createMessageBatch<RenderJob>('ore-war-renders', [{ id: `o-${id}-${attempts}`, timestamp: Date.now(), attempts, body: { kind: 'overview', id } }]);
      const ctx = createExecutionContext();
      await consumeRenders(batch, E, 60_000);
      const result = await getQueueResult(batch, ctx);
      return result.retryMessages.length ? 'retry' : 'ack';
    };
    const id = 'studio0000000021';
    ids.push(id);
    await E.DB.prepare(`INSERT INTO matches (id, created, status, map, seed, factions, stop_token_hash) VALUES (?, 1, 'running', 'faultline', 1, '[]', 'x')`).bind(id).run();
    expect(await info(id)).toMatchObject({ status: 'starting', posterUrl: null, overviewUrl: null });
    expect((await get(`/api/matches/${id}/poster?view=overview`)).status).toBe(404);
    // No Container to be had, or a render service that cannot make it yet: back on the queue, until the last try.
    await renderer(id).refuse('Maximum number of running container instances exceeded');
    expect(await overview(id)).toBe('retry');
    await renderer(id).refuse(null);
    await renderer(id).posterIs(null);
    expect(await overview(id, 2)).toBe('retry');
    expect(await overview(id, OVERVIEW_TRIES)).toBe('ack');
    expect((await info(id)).overviewUrl).toBeNull();
    // Made: on the poster's renderer, which stops after.
    await renderer(id).posterIs([0xff, 0xd8, 0xff, 0xd9]);
    expect(await overview(id, 3)).toBe('ack');
    expect(await renderer(id).look()).toMatchObject({ booted: 3, halted: 4, asked: [`POST /poster {"match":"${id}","view":"overview"}`, `POST /poster {"match":"${id}","view":"overview"}`, `POST /poster {"match":"${id}","view":"overview"}`] });
    const url = (await info(id)).overviewUrl as string;
    expect(url).toMatch(new RegExp(`^/api/matches/${id}/poster\\?view=overview&v=\\d+$`));
    const pic = await get(url);
    expect([pic.status, pic.headers.get('content-type'), [...new Uint8Array(await pic.arrayBuffer())]]).toEqual([200, 'image/jpeg', [0xff, 0xd8, 0xff, 0xd9]]);
    expect((await info(id)).posterUrl).toBeNull();
    // Once there is one (or the match is gone) a job is done with at once.
    expect(await overview(id, 4)).toBe('ack');
    expect(await overview('nosuchmatch00000')).toBe('ack');
    expect((await renderer(id).look()).booted).toBe(3);
    // The poster, once the match is over, makes it again from the saved replay.
    await E.DB.prepare(`UPDATE matches SET status = 'done', finished = 2, replay_key = 'r' WHERE id = ?`).bind(id).run();
    const studio = E.STUDIO.get(E.STUDIO.idFromName(id));
    await studio.poster(id);
    await runDurableObjectAlarm(studio);
    const after = await info(id);
    expect(after.overviewUrl).not.toBe(url);
    expect(after.overviewUrl).toBe(`${(after.posterUrl as string).replace('?', '?view=overview&')}`);
    expect((await get(after.overviewUrl as string)).status).toBe(200);
    // Putting one on the queue never fails the match.
    await queueOverview({ RENDERS: { send: async () => { throw new Error('queue down'); } } as unknown as Queue<RenderJob> }, id);
  });

  it('waits on the queue while every renderer is busy, and takes the first slot given back', async () => {
    const studio = (id: string) => E.STUDIO.get(E.STUDIO.idFromName(id));
    const ids3 = ['studio0000000011', 'studio0000000012', 'studio0000000013'];
    for (const id of ids3) { await studio(id).start(id, await matchWith(id, { ...FILE, shots: [FILE.shots[1]] })); await runDurableObjectAlarm(studio(id)); }
    expect(await deliver(ids3[0])).toBe('ack');
    expect(await deliver(ids3[1])).toBe('ack');
    // Both slots held: the third goes back on the queue, still waiting, and is not failed.
    expect(await deliver(ids3[2])).toBe('retry');
    expect(await studio(ids3[2]).status()).toMatchObject({ state: 'queued' });
    expect(await info(ids3[2])).toMatchObject({ commentary: { video: 'rendering', videoError: null } });
    // The first finishes: its slot is free, and the third starts on it.
    const first = E.RENDERER.get(E.RENDERER.idFromName(slotRendererName(0)));
    await first.finish([1, 2, 3]);
    await runDurableObjectAlarm(studio(ids3[0]));
    expect(await deliver(ids3[2], 2)).toBe('ack');
    expect(await slots()).toEqual([{ slot: 0, match: ids3[2] }, { slot: 1, match: ids3[1] }]);
    expect(await studio(ids3[2]).status()).toMatchObject({ state: 'rendering', slot: 0 });
    // A stale job (a newer commentary replaced it, or it is already made) is dropped and holds nothing.
    expect(await deliver(ids3[0], 3)).toBe('ack');
    expect((await slots())[0].match).toBe(ids3[2]);
  });

  it('puts a render that will not start back on the queue; on the last try the video fails', async () => {
    const studio = (id: string) => E.STUDIO.get(E.STUDIO.idFromName(id)), renderer = E.RENDERER.get(E.RENDERER.idFromName(slotRendererName(0)));
    const id = 'studio0000000014';
    await studio(id).start(id, await matchWith(id, { ...FILE, shots: [FILE.shots[1]] }));
    await runDurableObjectAlarm(studio(id));
    await renderer.refuse('Maximum number of running container instances exceeded');
    expect(await deliver(id)).toBe('retry');
    expect(await studio(id).status()).toMatchObject({ state: 'queued' });
    expect(await slots()).toEqual([{ slot: 0, match: null }, { slot: 1, match: null }]);
    expect(await deliver(id, RENDER_TRIES)).toBe('ack');
    expect(await info(id)).toMatchObject({ commentary: { video: 'failed', videoError: 'the video could not be started: Maximum number of running container instances exceeded' } });
    await renderer.refuse(null);
  });

  it('lets the admin make a video again, on the queue', async () => {
    const studio = (id: string) => E.STUDIO.get(E.STUDIO.idFromName(id));
    const id = 'studio0000000015', key = await matchWith(id, { ...FILE, shots: [FILE.shots[1]] });
    // A match whose studio has never run (its cut came before videos): queued all the same.
    expect((await post(`/api/admin/matches/${id}/video`, {})).status).toBe(202);
    expect(await studio(id).status()).toMatchObject({ id, shotsKey: key, state: 'queued' });
    // Not twice at once.
    expect((await post(`/api/admin/matches/${id}/video`, {})).status).toBe(409);
    expect((await post(`/api/admin/matches/nosuchmatch00000/video`, {})).status).toBe(404);
    expect((await post(`/api/admin/matches/${id}/video`, {}, { 'cf-access-jwt-assertion': 'forged' })).status).toBe(401);
    const bare = 'studio0000000016';
    ids.push(bare);
    await E.DB.prepare(`INSERT INTO matches (id, created, finished, status, map, seed, factions, stop_token_hash) VALUES (?, 1, 2, 'done', 'faultline', 1, '[]', 'x')`).bind(bare).run();
    expect((await post(`/api/admin/matches/${bare}/video`, {})).status).toBe(409);
  });
});
