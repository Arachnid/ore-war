// The studio: what turns a commentary's script into something to hear. One Durable Object per match (named by its
// id). Once a match's shots file is saved with spoken lines in it (the writers' room, run by the runner), the room
// or the afterword hands it here: each line is spoken by its commentator's voice through the AI binding (ElevenLabs
// v3, paid from the account's credits), a few lines an alarm, and each clip is kept in R2. When every line has its
// clip the shots file is saved again with each line's audio and length (moving shots slowed to fit their lines) and
// the match's row points at it. The viewer then plays the cut with the voices; a video is made from the same files.
//
// A line's text is a model's: it goes to the speech service as text, and its clip's name is made here.
import { DurableObject } from 'cloudflare:workers';
import type { ShotsFile } from '../../src/commentary/shots';
import { clipName, mp3Ms, speakable } from '../../src/commentary/speech';
import type { Env } from './env';
import { releaseSlot, type Begun, type RenderJob } from './renders';

/** The speech model, and what it costs: about this many dollars a character (list price, through Unified Billing). */
export const SPEECH = { model: 'elevenlabs/eleven-v3', usdPerChar: 0.0001, format: 'mp3_44100_128' } as const;
/** Lines spoken in one alarm, and tries at one line before the voicing is given up. */
const BATCH = 4, TRIES = 3, RETRY_MS = 15_000;
/** The longest a render may take before the Container is destroyed regardless, and how often it is asked how it goes. */
export const RENDER_LIFE_S = 90 * 60;
/** How many times a video whose renderer was restarted in the middle of it (a deploy, say) goes back on the queue. */
export const RENDER_RESTARTS = 2;
const RENDER_POLL_MS = 20_000;
/** The video's size: what the render service is asked for. Upright, for phones held the way people hold them (Nick's
 *  trial, 2026-12-15): as many pixels as 1280x720, so it takes as long to make; the viewer turns a wide map to fit. */
export const VIDEO = { width: 720, height: 1280, fps: 30 } as const;
/** The renderer Container for a match's poster; videos are made on the render queue's slots (renders.ts). */
export const rendererName = (id: string): string => `render:${id}`;
export const slotRendererName = (slot: number): string => `render-slot:${slot}`;
/** Where a match's poster is kept: stamped, so that a new one has a new address. */
export const posterKeyOf = (id: string, stamp: number): string => `poster/${id}/${stamp}.jpg`;
/** Beside the poster: the whole map at the match's first tick, which the front page shows while the match loads. */
export const overviewKeyOf = (posterKey: string): string => posterKey.replace(/\.jpg$/, '.overview.jpg');
/** The share card (the poster with the result over it, src/commentary/share-card.ts) beside its poster. */
export const cardKeyOf = (posterKey: string): string => posterKey.replace(/\.jpg$/, '.card.jpg');
export const posterStamp = (key: string): string => /\/(\d+)\.jpg$/.exec(key)?.[1] ?? '0';
/** The overview made before a match's first tick, alone: stamped as the poster is. */
export const openingKeyOf = (id: string, stamp: number): string => `poster/${id}/${stamp}.opening.jpg`;
export const overviewStamp = (key: string): string => /\/(\d+)\.(?:overview|opening)\.jpg$/.exec(key)?.[1] ?? '0';
/** How long a poster may take, the boot included. */
const POSTER_WAIT_MS = 3 * 60_000;
export const videoKeyOf = (id: string, stamp: number): string => `video/${id}/${stamp}.mp4`;
/** What the studio needs of a renderer (renderer.ts; a fake one in tests). */
export interface RenderTarget {
  boot(): Promise<void>;
  halt(): Promise<void>;
  fetch(request: Request): Promise<Response>;
}

/** Clips: R2 keys under this, and their names on the API. */
export const voicePrefixOf = (id: string, stamp: number): string => `voice/${id}/${stamp}`;
/** A clip's name on the API. Since 2026-12-17 it carries its voicing's stamp ("v1797000000000-s03-l01.mp3"), so a
 *  later voicing of the match never shares an address with an earlier one: a browser that kept the old clip a year
 *  played it under the new words. The clip is stored under the plain name ("s03-l01.mp3") in the voicing's folder.
 *  Older voiced files use the plain name, served from the match's current voicing. */
export const CLIP = /^(?:v(\d{1,16})-)?(s\d{2}-l\d{2}\.mp3)$/;
export const stampedClip = (stamp: number, shot: number, line: number): string => `v${stamp}-${clipName(shot, line)}`;
export const voicedKeyOf = (id: string, stamp: number): string => `replays/${id}.shots.voiced.${stamp}.json`;

/** Something that speaks: text in a voice, MP3 out. */
export type Speak = (text: string, voice: string) => Promise<Uint8Array>;

/** Speech through the AI binding. It may answer with the audio, or with a link to it, or with it in base64. */
export function bindingSpeech(env: Pick<Env, 'AI' | 'AI_GATEWAY_ID'>, fetcher: typeof fetch = fetch): Speak {
  return async (text, voice) => {
    if (!env.AI) throw new Error('this Worker has no AI binding');
    const out = await env.AI.run(SPEECH.model, { text, voice_id: voice, output_format: SPEECH.format }, { gateway: { id: env.AI_GATEWAY_ID || 'default' } });
    return audioOf(out, fetcher);
  };
}

/** The audio in whatever shape the binding gave it. */
export async function audioOf(out: unknown, fetcher: typeof fetch = fetch): Promise<Uint8Array> {
  if (out instanceof Uint8Array) return out;
  if (out instanceof ArrayBuffer) return new Uint8Array(out);
  if (out instanceof ReadableStream) return new Uint8Array(await new Response(out).arrayBuffer());
  // Through the binding (checked live, 2026-12-14): { state: 'Completed', result: { audio: '<a signed link>' } }.
  const o = out as { state?: unknown; audio?: unknown; result?: { audio?: unknown } } | null;
  if (typeof o?.state === 'string' && o.state !== 'Completed') throw new Error(`the speech service says ${o.state.slice(0, 40)}`);
  const audio = o?.audio ?? o?.result?.audio;
  if (typeof audio === 'string' && /^https:\/\//.test(audio)) {
    const res = await fetcher(audio);
    if (!res.ok) throw new Error(`the audio could not be fetched (HTTP ${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  }
  if (typeof audio === 'string' && audio.length > 0) return Uint8Array.from(atob(audio), (c) => c.charCodeAt(0));
  if (audio instanceof ReadableStream || audio instanceof ArrayBuffer || audio instanceof Uint8Array) return audioOf(audio, fetcher);
  throw new Error('the speech service answered with no audio');
}

/** Where the voicing of one match stands. */
export interface Production {
  id: string;
  /** The shots file being voiced, and the stamp of this voicing (its clips' folder and its file's key). */
  shotsKey: string; stamp: number;
  /** Voicing, then making the video; `done` or `failed` is the voicing's outcome once the video is over too. */
  state: 'voicing' | 'queued' | 'rendering' | 'done' | 'failed';
  /** The voicing's outcome while the video is made, and the video's own. */
  voicing?: 'done' | 'failed' | 'none';
  video?: 'rendering' | 'done' | 'failed';
  renderBy?: number;
  /** The render queue's slot the video is being made on. */
  slot?: number;
  /** Times this video was put back on the queue because its renderer was restarted mid-way (RENDER_RESTARTS at most). */
  restarts?: number;
  /** Lines voiced so far, in cut order: [shot, line, ms]. */
  voiced: [number, number, number][];
  characters: number; tries: number; error: string | null;
}

/** Every line of a cut in order, with who says it: [shot, line, text, voice]. Throws if a speaker has no voice. */
export function linesOf(file: ShotsFile): [number, number, string, string][] {
  const out: [number, number, string, string][] = [], cast = file.cast ?? [];
  file.shots.forEach((s, i) => s.lines?.forEach((l, j) => {
    const voice = cast[l.speaker]?.voice;
    if (!voice) throw new Error(`shot ${i + 1}: ${cast[l.speaker]?.name ?? `speaker ${l.speaker}`} has no voice`);
    out.push([i, j, l.text, voice]);
  }));
  return out;
}

/** The cut with every line given its clip (named for voicing `stamp`) and length. (A shot whose lines run long is
 *  slowed as it plays: shots.ts playSpeed.) */
export function voicedFile(file: ShotsFile, voiced: Production['voiced'], stamp: number): ShotsFile {
  const ms = new Map(voiced.map(([s, l, m]) => [`${s}:${l}`, m]));
  return { ...file, shots: file.shots.map((shot, i) => !shot.lines?.length ? shot : {
    ...shot, lines: shot.lines.map((l, j) => ({ ...l, ms: ms.get(`${i}:${j}`)!, audio: stampedClip(stamp, i, j) })),
  }) };
}

/**
 * One step of a voicing: speak up to BATCH lines, keep their clips, and when the last is done save the voiced file
 * and point the row at it. Gives what to do next: `more` (step again at once), `retry` (again in a while), or `end`.
 */
export async function voiceStep(env: Pick<Env, 'DB' | 'REPLAYS'>, p: Production, speak: Speak): Promise<'more' | 'retry' | 'end'> {
  const object = await env.REPLAYS.get(p.shotsKey);
  if (!object) return fail(env, p, 'the shots file is gone');
  const file = await object.json<ShotsFile>();
  let lines: ReturnType<typeof linesOf>;
  try { lines = linesOf(file); } catch (e) { return fail(env, p, (e as Error).message); }
  const prefix = voicePrefixOf(p.id, p.stamp);
  for (const [shot, line, text, voice] of lines.slice(p.voiced.length, p.voiced.length + BATCH)) {
    let bytes: Uint8Array, ms: number;
    try {
      bytes = await speak(speakable(text), voice);
      ms = Math.round(mp3Ms(bytes));
    } catch (e) {
      p.tries++;
      p.error = `line ${p.voiced.length + 1} of ${lines.length}: ${(e as Error).message}`.slice(0, 300);
      if (p.tries >= TRIES) return fail(env, p, `the speech service failed: ${p.error}`);
      return 'retry';
    }
    await env.REPLAYS.put(`${prefix}/${clipName(shot, line)}`, bytes, { httpMetadata: { contentType: 'audio/mpeg' }, customMetadata: { match: p.id } });
    p.voiced.push([shot, line, ms]);
    p.characters += text.length;
    p.tries = 0; p.error = null;
  }
  if (p.voiced.length < lines.length) return 'more';
  const key = voicedKeyOf(p.id, p.stamp);
  await env.REPLAYS.put(key, JSON.stringify(voicedFile(file, p.voiced, p.stamp)), { httpMetadata: { contentType: 'application/json' }, customMetadata: { match: p.id } });
  // Only if the row still points at the file voiced: a newer commentary may have replaced it meanwhile.
  await env.DB.prepare(`UPDATE matches SET shots_key = ?, voice_prefix = ?, production = 'done', production_error = NULL, production_spend = ? WHERE id = ? AND shots_key = ?`)
    .bind(key, prefix, JSON.stringify({ model: SPEECH.model, characters: p.characters, usd: Math.round(p.characters * SPEECH.usdPerChar * 100) / 100 }), p.id, p.shotsKey).run();
  p.state = 'done';
  return 'end';
}

async function fail(env: Pick<Env, 'DB'>, p: Production, error: string): Promise<'end'> {
  p.state = 'failed'; p.error = error.slice(0, 300);
  await env.DB.prepare(`UPDATE matches SET production = 'failed', production_error = ? WHERE id = ? AND shots_key = ?`).bind(p.error, p.id, p.shotsKey).run();
  return 'end';
}

/** Hands a match's newly saved shots file to its studio, which voices it if it has lines. Never throws: a cut that
 *  cannot be voiced is still a cut. */
/** Have a finished match's poster made (by its studio, at its next alarm). Never fails: a match without one keeps its
 *  map picture. */
export async function makePoster(env: Pick<Env, 'STUDIO'>, id: string): Promise<void> {
  try { await env.STUDIO.get(env.STUDIO.idFromName(id)).poster(id); } catch (e) { console.error(`studio ${id}: no poster: ${(e as Error).message}`); }
}

export async function produce(env: Pick<Env, 'STUDIO'>, id: string, shotsKey: string): Promise<void> {
  try { await env.STUDIO.get(env.STUDIO.idFromName(id)).start(id, shotsKey); } catch (e) { console.error(`studio ${id}: not started: ${(e as Error).message}`); }
}

export class Studio extends DurableObject<Env> {
  private p: Production | undefined;
  private readonly speak: Speak;
  private renderer(id = this.p!.id): RenderTarget {
    const name = this.p?.id === id && this.p.slot !== undefined ? slotRendererName(this.p.slot) : rendererName(id);
    return this.env.RENDERER.get(this.env.RENDERER.idFromName(name)) as unknown as RenderTarget;
  }

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.speak = bindingSpeech(env);
    void ctx.blockConcurrencyWhile(async () => { this.p = await ctx.storage.get<Production>('p'); });
  }

  /** Voice the lines of the shots file at `shotsKey`, the match's latest. A cut with no lines is left as it is.
   *  Starting again (a newer commentary) drops the voicing in hand. */
  async start(id: string, shotsKey: string): Promise<{ lines: number }> {
    // The same file again (a room that saved its result twice): the voicing in hand goes on.
    if (this.p?.shotsKey === shotsKey && this.p.state !== 'failed') return { lines: -1 };
    const object = await this.env.REPLAYS.get(shotsKey);
    const file = object ? await object.json<ShotsFile>() : null;
    if (!file) return { lines: 0 };
    const lines = file.shots.reduce((n, s) => n + (s.lines?.length ?? 0), 0);
    if (this.p?.state === 'rendering') await this.stopRender();
    await this.freeSlot();
    this.p = { id, shotsKey, stamp: Date.now(), state: 'voicing', voiced: [], characters: 0, tries: 0, error: null };
    await this.ctx.storage.put('p', this.p);
    if (lines) await this.env.DB.prepare(`UPDATE matches SET production = 'voicing', production_error = NULL WHERE id = ? AND shots_key = ?`).bind(id, shotsKey).run();
    else this.p.voicing = 'none'; // nothing to say: straight to the video
    await this.ctx.storage.setAlarm(Date.now());
    return { lines };
  }

  /** Make the video again from the match's cut as it stands (the admin's ask: after a failed render, or a change to
   *  how videos are made). False while the cut is being voiced or its video made. */
  async rerender(id: string, shotsKey: string): Promise<boolean> {
    const p = this.p;
    if (p && (p.state === 'voicing' || p.state === 'rendering' || p.state === 'queued')) return false;
    this.p = p && p.id === id ? { ...p, error: null, restarts: 0 } : { id, shotsKey, stamp: 0, state: 'done', voicing: 'none', voiced: [], characters: 0, tries: 0, error: null };
    this.p.stamp = Date.now(); // a new video, at a new address
    await this.queueRender();
    return true;
  }

  /** How the voicing stands. */
  async status(): Promise<Production | null> { return this.p ?? null; }

  /** Make the match's poster at the next alarm, before any voicing; after the video, if one is being made. */
  async poster(id: string): Promise<void> {
    await this.ctx.storage.put('posterFor', id);
    if (this.p?.state === 'rendering') return;
    const at = await this.ctx.storage.getAlarm();
    if (at === null || at > Date.now()) await this.ctx.storage.setAlarm(Date.now());
  }

  /** The render service makes the poster there and then; it is kept in R2 and the match's row points at it. */
  private async makePoster(id: string): Promise<void> {
    const r = this.renderer(id);
    try {
      await r.boot();
      const still = async (view: 'poster' | 'overview' | 'card'): Promise<ArrayBuffer> => {
        const res = await r.fetch(new Request('http://render/poster', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ match: id, view }), signal: AbortSignal.timeout(POSTER_WAIT_MS) }));
        if (!res.ok) throw new Error(`the render service answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
        return res.arrayBuffer();
      };
      const key = posterKeyOf(id, Date.now());
      await this.env.REPLAYS.put(key, await still('poster'), { httpMetadata: { contentType: 'image/jpeg' }, customMetadata: { match: id } });
      // The overview again, now of the replay as saved (the bases as their agents drew them). A nicety: without it
      // the one made as the match opened stands, or else the poster.
      let overview: string | null = null;
      try {
        await this.env.REPLAYS.put(overviewKeyOf(key), await still('overview'), { httpMetadata: { contentType: 'image/jpeg' }, customMetadata: { match: id } });
        overview = overviewKeyOf(key);
      } catch (e) { console.error(`studio ${id}: no overview: ${(e as Error).message}`); }
      // So is the share card: without it link previews show the poster alone.
      try {
        await this.env.REPLAYS.put(cardKeyOf(key), await still('card'), { httpMetadata: { contentType: 'image/jpeg' }, customMetadata: { match: id } });
      } catch (e) { console.error(`studio ${id}: no share card: ${(e as Error).message}`); }
      await this.env.DB.prepare('UPDATE matches SET poster_key = ?, overview_key = COALESCE(?, overview_key) WHERE id = ?').bind(key, overview, id).run();

    } catch (e) {
      console.error(`studio ${id}: the poster was not made: ${(e as Error).message}`);
    } finally {
      try { await r.halt(); } catch { /* stopped already */ }
    }
  }

  /** The overview of a match being played, made as soon as it has a header (the render queue's job, renders.ts): the
   *  whole voxel map as it opens, which the site shows in its place until it can be watched. True once made, or
   *  once there is no point (the match is gone, or has one); false to be tried again. */
  async opening(id: string): Promise<boolean> {
    const row = await this.env.DB.prepare('SELECT status, overview_key FROM matches WHERE id = ?').bind(id).first<{ status: string; overview_key: string | null }>();
    if (!row || row.overview_key || row.status === 'failed') return true;
    const r = this.env.RENDERER.get(this.env.RENDERER.idFromName(rendererName(id))) as unknown as RenderTarget;
    try {
      await r.boot();
      const res = await r.fetch(new Request('http://render/poster', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ match: id, view: 'overview' }), signal: AbortSignal.timeout(POSTER_WAIT_MS) }));
      if (!res.ok) throw new Error(`the render service answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const key = openingKeyOf(id, Date.now());
      await this.env.REPLAYS.put(key, await res.arrayBuffer(), { httpMetadata: { contentType: 'image/jpeg' }, customMetadata: { match: id } });
      // Not over one made from the finished replay meanwhile.
      await this.env.DB.prepare('UPDATE matches SET overview_key = ? WHERE id = ? AND overview_key IS NULL').bind(key, id).run();
      return true;
    } catch (e) {
      console.error(`studio ${id}: no opening overview yet: ${(e as Error).message}`);
      return false;
    } finally {
      try { await r.halt(); } catch { /* stopped already */ }
    }
  }

  async alarm(): Promise<void> {
    const wanted = await this.ctx.storage.get<string>('posterFor');
    if (wanted && this.p?.state !== 'rendering') {
      await this.ctx.storage.delete('posterFor');
      await this.makePoster(wanted);
    }
    const p = this.p;
    if (!p) return;
    if (p.state === 'rendering') return this.pollRender();
    if (p.state === 'queued') return;
    if (p.state !== 'voicing') return;
    if (p.voicing !== 'none') {
      const next = await voiceStep(this.env, p, this.speak);
      await this.ctx.storage.put('p', p);
      if (next === 'more') return this.ctx.storage.setAlarm(Date.now());
      if (next === 'retry') return this.ctx.storage.setAlarm(Date.now() + RETRY_MS);
      p.voicing = (p.state as Production['state']) === 'done' ? 'done' : 'failed';
    }
    // Voiced (or not, if it failed or had nothing to say): the video is made from the cut as it now stands.
    await this.queueRender();
  }

  private async videoRow(state: 'rendering' | 'done' | 'failed', error: string | null, key: string | null = null): Promise<void> {
    const p = this.p!;
    p.video = state;
    if (state !== 'rendering') { p.state = p.voicing === 'failed' ? 'failed' : 'done'; p.error = error ?? p.error; await this.freeSlot(); }
    await this.ctx.storage.put('p', p);
    // A poster asked for while the video was made is made now.
    if (state !== 'rendering' && await this.ctx.storage.get('posterFor')) await this.ctx.storage.setAlarm(Date.now());
    await this.env.DB.prepare(`UPDATE matches SET video = ?, video_error = ?, video_key = COALESCE(?, video_key) WHERE id = ?`).bind(state, error, key, p.id).run();
  }

  /** Put the video on the render queue (renders.ts), which hands it a renderer when one is free. */
  private async queueRender(): Promise<void> {
    const p = this.p!;
    p.state = 'queued';
    await this.videoRow('rendering', null);
    await this.env.RENDERS.send({ id: p.id, stamp: p.stamp } satisfies RenderJob);
  }

  /** The render queue hands this match's job a slot: start the render on that slot's renderer. `last`: the queue will
   *  not try again, so a render that will not start is the video's failure. */
  async beginRender(stamp: number, slot: number, last = false): Promise<Begun> {
    const p = this.p;
    if (!p || p.stamp !== stamp || p.state !== 'queued') return 'stale';
    p.slot = slot;
    p.state = 'rendering';
    p.renderBy = Date.now() + RENDER_LIFE_S * 1000;
    await this.ctx.storage.put('p', p);
    try {
      const r = this.renderer();
      await r.boot();
      const res = await r.fetch(new Request('http://render/render', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ match: p.id, ...VIDEO }) }));
      if (!res.ok) throw new Error(`the render service answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
    } catch (e) {
      await this.stopRender();
      delete p.slot;
      if (last) { await this.videoRow('failed', `the video could not be started: ${(e as Error).message}`.slice(0, 300)); return 'not-started'; }
      // Back on the queue: most often the platform had no Container to give.
      console.error(`studio ${p.id}: the video could not be started, queued again: ${(e as Error).message}`);
      p.state = 'queued';
      await this.ctx.storage.put('p', p);
      return 'not-started';
    }
    await this.ctx.storage.setAlarm(Date.now() + RENDER_POLL_MS);
    return 'started';
  }

  /** Whether this production is still waiting on the render queue. */
  async waitsFor(stamp: number): Promise<boolean> { return this.p?.stamp === stamp && this.p.state === 'queued'; }

  /** The render queue gave up on this match's job. */
  async renderGivenUp(stamp: number, why: string): Promise<void> {
    if (this.p?.stamp === stamp && this.p.state === 'queued') await this.videoRow('failed', `the video was not made: ${why}`);
  }

  /** Give back the render queue's slot, if this match holds one. */
  private async freeSlot(): Promise<void> {
    const p = this.p;
    if (p?.slot === undefined) return;
    await releaseSlot(this.env, p.slot, p.id);
    delete p.slot;
    await this.ctx.storage.put('p', p);
  }

  private async pollRender(): Promise<void> {
    const p = this.p!, r = this.renderer();
    let h: { state?: string; error?: string; bytes?: number };
    try {
      const res = await r.fetch(new Request('http://render/health'));
      h = await res.json();
    } catch (e) {
      if (Date.now() < p.renderBy!) { await this.ctx.storage.setAlarm(Date.now() + RENDER_POLL_MS); return; }
      h = { state: 'failed', error: `the render service stopped answering: ${(e as Error).message}` };
    }
    if (h.state === 'rendering' && Date.now() < p.renderBy!) { await this.ctx.storage.setAlarm(Date.now() + RENDER_POLL_MS); return; }
    if (h.state !== 'done') {
      await this.stopRender();
      // A service that answers idle was started afresh: its Container was stopped or replaced in the middle of the job,
      // as a deploy that rolls out a new render image does. Nothing was wrong with the cut: it goes back on the queue.
      if (h.state === 'idle' && (p.restarts ?? 0) < RENDER_RESTARTS) {
        p.restarts = (p.restarts ?? 0) + 1;
        console.warn(`studio ${p.id}: the renderer was restarted in the middle of the video; queued again (${p.restarts} of ${RENDER_RESTARTS})`);
        await this.freeSlot();
        return this.queueRender();
      }
      const why = h.state === 'rendering' ? 'the video took too long'
        : h.state === 'idle' ? 'the render service was restarted in the middle of the video (its Container was stopped or replaced)'
          : `the video failed: ${h.error ?? 'no reason given'}`;
      return this.videoRow('failed', why.slice(0, 300));
    }
    try {
      const res = await r.fetch(new Request('http://render/video'));
      const length = Number(res.headers.get('content-length'));
      if (!res.ok || !res.body || !Number.isFinite(length) || length <= 0) throw new Error(`the render service answered ${res.status}`);
      const { readable, writable } = new FixedLengthStream(length);
      const [, put] = await Promise.all([res.body.pipeTo(writable), this.env.REPLAYS.put(videoKeyOf(p.id, p.stamp), readable, { httpMetadata: { contentType: 'video/mp4' }, customMetadata: { match: p.id } })]);
      void put;
    } catch (e) {
      await this.stopRender();
      return this.videoRow('failed', `the video could not be kept: ${(e as Error).message}`.slice(0, 300));
    }
    await this.stopRender();
    await this.videoRow('done', null, videoKeyOf(p.id, p.stamp));
  }

  private async stopRender(): Promise<void> {
    try { await this.renderer().halt(); } catch (e) { console.error(`studio ${this.p?.id}: the renderer did not stop: ${(e as Error).message}`); }
  }
}
