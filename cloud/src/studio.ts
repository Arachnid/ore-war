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
import { clipName, mp3Ms, stretch } from '../../src/commentary/speech';
import type { Env } from './env';

/** The speech model, and what it costs: about this many dollars a character (list price, through Unified Billing). */
export const SPEECH = { model: 'elevenlabs/eleven-v3', usdPerChar: 0.0001, format: 'mp3_44100_128' } as const;
/** Lines spoken in one alarm, and tries at one line before the voicing is given up. */
const BATCH = 4, TRIES = 3, RETRY_MS = 15_000;
/** Clips: R2 keys under this, and their names on the API. */
export const voicePrefixOf = (id: string, stamp: number): string => `voice/${id}/${stamp}`;
export const CLIP = /^s\d{2}-l\d{2}\.mp3$/;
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
  const o = out as { audio?: unknown; result?: { audio?: unknown } } | null;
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
  state: 'voicing' | 'done' | 'failed';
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

/** The cut with every line given its clip and length, and moving shots slowed to fit what is said over them. */
export function voicedFile(file: ShotsFile, voiced: Production['voiced']): ShotsFile {
  const ms = new Map(voiced.map(([s, l, m]) => [`${s}:${l}`, m]));
  return { ...file, shots: file.shots.map((shot, i) => !shot.lines?.length ? shot : stretch({
    ...shot, lines: shot.lines.map((l, j) => ({ ...l, ms: ms.get(`${i}:${j}`)!, audio: clipName(i, j) })),
  })) };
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
      bytes = await speak(text, voice);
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
  await env.REPLAYS.put(key, JSON.stringify(voicedFile(file, p.voiced)), { httpMetadata: { contentType: 'application/json' }, customMetadata: { match: p.id } });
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
export async function produce(env: Pick<Env, 'STUDIO'>, id: string, shotsKey: string): Promise<void> {
  try { await env.STUDIO.get(env.STUDIO.idFromName(id)).start(id, shotsKey); } catch (e) { console.error(`studio ${id}: not started: ${(e as Error).message}`); }
}

export class Studio extends DurableObject<Env> {
  private p: Production | undefined;
  private readonly speak: Speak;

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
    const lines = file?.shots.reduce((n, s) => n + (s.lines?.length ?? 0), 0) ?? 0;
    if (!lines) return { lines: 0 };
    this.p = { id, shotsKey, stamp: Date.now(), state: 'voicing', voiced: [], characters: 0, tries: 0, error: null };
    await this.ctx.storage.put('p', this.p);
    await this.env.DB.prepare(`UPDATE matches SET production = 'voicing', production_error = NULL WHERE id = ? AND shots_key = ?`).bind(id, shotsKey).run();
    await this.ctx.storage.setAlarm(Date.now());
    return { lines };
  }

  /** How the voicing stands. */
  async status(): Promise<Production | null> { return this.p ?? null; }

  async alarm(): Promise<void> {
    const p = this.p;
    if (!p || p.state !== 'voicing') return;
    const next = await voiceStep(this.env, p, this.speak);
    await this.ctx.storage.put('p', p);
    if (next === 'more') await this.ctx.storage.setAlarm(Date.now());
    else if (next === 'retry') await this.ctx.storage.setAlarm(Date.now() + RETRY_MS);
  }
}
