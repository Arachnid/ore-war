// What voicing a cut needs that runs anywhere (Node, a Worker, the browser): the length of an MP3, the name of
// each line's clip, slowing a shot to fit its lines, and where each line is heard. voice.ts does the rest in Node.
import { SHOT_LIMITS, lineStarts, playMs, shotStarts, talkMs, type Shot, type ShotsFile } from './shots';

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

/**
 * A moving shot whose lines take longer to say than its ticks take to play is slowed, as far as the slowest speed
 * allows, so that its ticks fill the time its lines take (less its hold). A still, or a shot already long enough, is
 * left as it is. Speeds are kept to two decimal places, rounded down, so the shot is never shorter than its lines.
 */
export function stretch(shot: Shot): Shot {
  const want = talkMs(shot) - (shot.holdMs ?? 0);
  if (shot.speed <= 0 || want <= playMs(shot)) return shot;
  const speed = Math.max(SHOT_LIMITS.speedMin, Math.floor((((shot.to - shot.from + 1) * 1000) / want) * 100) / 100);
  return { ...shot, speed };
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

