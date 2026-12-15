// What voicing a cut needs that runs anywhere (Node, a Worker, the browser): the length of an MP3, the name of
// each line's clip, and where each line is heard. (A shot whose lines run long is slowed as it plays: shots.ts playSpeed.) voice.ts does the rest in Node.
import { lineStarts, shotStarts, type ShotsFile } from './shots';

/**
 * A line as the speech service should read it. Match times are written "4:17" for the captions; read aloud that
 * comes out as "four seventeen" or "four-one-seven", so it is said as "4 minutes 17" ("40 seconds", "3 minutes").
 * The captions keep the line as written.
 */
export function speakable(text: string): string {
  return text.replace(/(^|[^\d:.])(\d{1,2}):([0-5]\d)(?![\d:])/g, (_m, before: string, m: string, s: string) => {
    const min = Number(m), sec = Number(s);
    const said = min === 0 ? `${sec} second${sec === 1 ? '' : 's'}` : sec === 0 ? `${min} minute${min === 1 ? '' : 's'}` : `${min} minute${min === 1 ? '' : 's'} ${sec}`;
    return before + said;
  });
}

/** A line's clip: named for its shot and line, never for anything a model wrote. */
export const clipName = (shot: number, line: number): string => `s${String(shot + 1).padStart(2, '0')}-l${String(line + 1).padStart(2, '0')}.mp3`;

// ---- MP3 length ----

const BITRATES = {
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],   // MPEG-1 layer III
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],       // MPEG-2 and 2.5 layer III
};
const RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] } as Record<number, number[]>;

/** How long an MP3 (layer III) plays, in milliseconds, by walking its frames. Throws on what is not one. */
export function mp3Ms(bytes: Uint8Array): number {
  let i = 0, samples = 0, rate = 0, frames = 0;
  // An ID3v2 tag first: its size is four 7-bit bytes.
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) i = 10 + ((bytes[6] << 21) | (bytes[7] << 14) | (bytes[8] << 7) | bytes[9]);
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff || (bytes[i + 1] & 0xe0) !== 0xe0) { i++; continue; }
    const version = (bytes[i + 1] >> 3) & 3, layer = (bytes[i + 1] >> 1) & 3, b = bytes[i + 2] >> 4, r = (bytes[i + 2] >> 2) & 3, pad = (bytes[i + 2] >> 1) & 1;
    if (version === 1 || layer !== 1 || b === 0 || b === 15 || r === 3) { i++; continue; }
    const hz = RATES[version][r], kbps = BITRATES[version === 3 ? 1 : 2][b], per = version === 3 ? 1152 : 576;
    const length = Math.floor(((per / 8) * kbps * 1000) / hz) + pad;
    if (length < 4) { i++; continue; }
    samples += per; rate = hz; frames++;
    i += length;
  }
  if (!frames) throw new Error('not an MP3 file');
  return (samples / rate) * 1000;
}

/** Where each voiced line is heard in the cut: its file, and when it starts, in milliseconds from the start of the cut. */
export function cues(file: ShotsFile): { audio: string; at: number }[] {
  const starts = shotStarts(file), out: { audio: string; at: number }[] = [];
  file.shots.forEach((shot, i) => {
    const at = lineStarts(shot);
    shot.lines?.forEach((l, j) => { if (l.audio) out.push({ audio: l.audio, at: Math.round(starts[i] + at[j]) }); });
  });
  return out;
}

