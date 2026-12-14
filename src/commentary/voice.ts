// Voices: a cut's spoken lines (see Line in shots.ts) turned into audio, and that audio into the cut's soundtrack.
//
//   const tts = cloudflareTts(gatewayFromEnv(process.env)!);
//   const voiced = await voiceCut(file, tts, dir);   // one clip a line in `dir`, each line given its `ms` and `audio`
//   soundtrack(voiced, dir, 'cut.wav');              // every clip where the cut says it, as one track (ffmpeg)
//
// The speech is made by ElevenLabs' v3 model through Cloudflare's AI Gateway, paid from the account's credits:
// no ElevenLabs key. A clip is made again only when its words or its voice change (`voice.json` in the folder
// remembers what each clip says), so a cut can be voiced, edited and voiced again for the price of what changed.
// A line's text is a model's: it goes to the speech service as text, and its file name is made here, not taken.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HARNESS } from '../config';
import type { GatewayConfig } from '../harness/adapters/gateway';
import { cutMs, type CastMember, type ShotsFile } from './shots';
import { clipName as name, cues, mp3Ms, stretch } from './speech';

export { cues, mp3Ms, stretch } from './speech';

/** Something that speaks: text in, audio (MP3) out. */
export interface Tts {
  speak(text: string, voice: string): Promise<Uint8Array>;
  /** What it is, for the record: "elevenlabs/eleven-v3". */
  readonly model: string;
}

/** The commentators a cut gets when it names none: a caller and an analyst. */
export const DEFAULT_CAST: CastMember[] = HARNESS.commentary.cast.map((c) => ({ ...c }));

const REST = 'https://api.cloudflare.com/client/v4/accounts';

/**
 * Speech from a Cloudflare catalogue model (by default ElevenLabs v3) through the REST API: `POST /ai/run`, which
 * answers with a link to the audio, fetched at once. Needs the account and a token, as the model adapter does.
 */
export function cloudflareTts(g: GatewayConfig, model = 'elevenlabs/eleven-v3', get: typeof fetch = fetch): Tts {
  if (!g.accountId || !g.token) throw new Error('speech needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN');
  const url = `${REST}/${g.accountId}/ai/run`;
  return {
    model,
    async speak(text: string, voice: string): Promise<Uint8Array> {
      const res = await get(url, {
        method: 'POST', headers: { authorization: `Bearer ${g.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model, input: { text, voice_id: voice, output_format: 'mp3_44100_128' } }),
      });
      const body = await res.json().catch(() => null) as { success?: boolean; errors?: { message?: string }[]; result?: { result?: { audio?: string } } } | null;
      const link = body?.result?.result?.audio;
      if (!res.ok || !body?.success || typeof link !== 'string') {
        const why = body?.errors?.map((e) => e.message).filter(Boolean).join('; ') || `HTTP ${res.status}`;
        throw new Error(`speech failed: ${why.slice(0, 300)}`);
      }
      const audio = await get(link);
      if (!audio.ok) throw new Error(`speech failed: the audio could not be fetched (HTTP ${audio.status})`);
      return new Uint8Array(await audio.arrayBuffer());
    },
  };
}

// ---- voicing a cut ----

export interface VoiceOptions {
  /** Slow a moving shot whose lines outlast its ticks, so that the picture keeps moving while they are said instead
   *  of waiting on its last frame (see `stretch`). Default true. */
  stretch?: boolean;
  /** Called as each line is voiced (or found already voiced). */
  onLine?: (p: { shot: number; line: number; of: number; made: boolean }) => void;
}
/** `made`: clips made now; `kept`: clips already in the folder for the same words; `characters`: sent to be spoken
 *  (the price is by the character). */
export interface VoiceResult { file: ShotsFile; made: number; kept: number; characters: number }


/**
 * Voice every line of a cut into `dir`: one MP3 a line, named for its shot and line, each line then given its
 * audio's file name and length. The cut must have a cast with a voice for each speaker. Gives the voiced file.
 */
export async function voiceCut(file: ShotsFile, tts: Tts, dir: string, o: VoiceOptions = {}): Promise<VoiceResult> {
  const cast = file.cast ?? [];
  for (const [i, shot] of file.shots.entries()) for (const l of shot.lines ?? []) {
    if (!cast[l.speaker]) throw new Error(`shot ${i + 1}: speaker ${l.speaker} is not in the cast`);
    if (!cast[l.speaker].voice) throw new Error(`${cast[l.speaker].name} has no voice: give the cast member a voice id`);
  }
  mkdirSync(dir, { recursive: true });
  const record = join(dir, 'voice.json');
  const said: Record<string, { voice: string; text: string; model: string }> = existsSync(record) ? JSON.parse(readFileSync(record, 'utf8')) : {};
  const total = file.shots.reduce((n, s) => n + (s.lines?.length ?? 0), 0);
  let made = 0, kept = 0, characters = 0;
  const shots = [];
  for (const [i, shot] of file.shots.entries()) {
    if (!shot.lines?.length) { shots.push(shot); continue; }
    const lines = [];
    for (const [j, line] of shot.lines.entries()) {
      const voice = cast[line.speaker].voice!, clip = name(i, j), path = join(dir, clip), was = said[clip];
      let bytes: Uint8Array;
      const fresh = !(was && was.voice === voice && was.text === line.text && was.model === tts.model && existsSync(path));
      if (fresh) {
        bytes = await tts.speak(line.text, voice);
        writeFileSync(path, bytes);
        said[clip] = { voice, text: line.text, model: tts.model };
        writeFileSync(record, JSON.stringify(said, null, 1));
        made++; characters += line.text.length;
      } else { bytes = new Uint8Array(readFileSync(path)); kept++; }
      lines.push({ ...line, ms: Math.round(mp3Ms(bytes)), audio: clip });
      o.onLine?.({ shot: i, line: j, of: total, made: fresh });
    }
    const voiced = { ...shot, lines };
    shots.push(o.stretch === false ? voiced : stretch(voiced));
  }
  return { file: { ...file, shots }, made, kept, characters };
}

// ---- the soundtrack ----

/** ffmpeg's arguments to lay `clips` (each at its time) on a silent track as long as `totalMs`, as a WAV file at `out`. */
export function soundtrackArgs(clips: { path: string; at: number }[], totalMs: number, out: string): string[] {
  const inputs = clips.flatMap((c) => ['-i', c.path]);
  const total = (totalMs / 1000).toFixed(3);
  // A silent bed as long as the cut, so that the track is exactly that long whatever is said.
  const bed = `anullsrc=r=44100:cl=stereo,atrim=0:${total}[bed]`;
  const laid = clips.map((c, i) => `[${i}:a]aresample=44100,aformat=channel_layouts=stereo,adelay=${c.at}|${c.at}[c${i}]`);
  const mix = `[bed]${clips.map((_c, i) => `[c${i}]`).join('')}amix=inputs=${clips.length + 1}:normalize=0:duration=first[out]`;
  return ['-y', '-loglevel', 'error', ...inputs, '-filter_complex', [bed, ...laid, mix].join(';'), '-map', '[out]', '-c:a', 'pcm_s16le', out];
}

/** Lay a voiced cut's clips (in `dir`) where the cut says them, as one WAV track as long as the cut. Needs ffmpeg. */
export function soundtrack(file: ShotsFile, dir: string, out: string, ffmpeg = 'ffmpeg'): void {
  const clips = cues(file).map((c) => ({ path: join(dir, c.audio), at: c.at }));
  for (const c of clips) if (!existsSync(c.path)) throw new Error(`no audio for a line: ${c.path}`);
  execFileSync(ffmpeg, soundtrackArgs(clips, cutMs(file), out), { stdio: ['ignore', 'ignore', 'pipe'] });
}

/** Put an audio track into a video, which is copied as it is: Opus in a WebM, AAC in an MP4. Needs ffmpeg. */
export function muxAudio(video: string, audio: string, out: string, ffmpeg = 'ffmpeg'): void {
  const codec = out.toLowerCase().endsWith('.mp4') ? ['-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart'] : ['-c:a', 'libopus', '-b:a', '128k'];
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', video, '-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', ...codec, '-shortest', out], { stdio: ['ignore', 'ignore', 'pipe'] });
}
