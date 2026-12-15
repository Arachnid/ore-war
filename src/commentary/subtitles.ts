// A cut's words as subtitles: WebVTT for the page and SRT for a video file, which players and sites take beside it
// or inside it (render.ts puts it in the MP4 as a text track). The words are not drawn on the video itself, so a
// viewer can turn them off, a phone can draw them at its own size, and a site can read them. Shared by the
// renderer and the Worker, which serves a hosted video's SRT made from the same shots file.
import { lineMs, lineStarts, shotMs, shotStarts, spoken, type ShotsFile } from './shots';

/** One subtitle: on from `from` to `to`, in ms from the start of the cut; `who` is the speaker, if a line is said. */
export interface Cue { id: string; from: number; to: number; who: string; lines: string[] }

/**
 * A cut's words, in order: for a shot that is spoken, a cue for each line, for as long as it is said; for one that
 * is not, its narration for as long as the shot is on screen, unless the cut has a script, when a silent shot is
 * silent on screen too (as the viewer plays it, shots.ts). The title card has no cue: it is in the picture.
 */
export function cues(file: ShotsFile): Cue[] {
  const starts = shotStarts(file), out: Cue[] = [], scripted = file.shots.some((s) => !!s.lines?.length);
  file.shots.forEach((shot, i) => {
    if (shot.lines?.length) {
      const at = lineStarts(shot);
      shot.lines.forEach((line, j) => {
        const who = (file.cast?.[line.speaker]?.name ?? '').replace(/[\r\n]/g, ' ').trim(), said = spoken(line.text).replace(/\s+/g, ' ').trim();
        if (said) out.push({ id: `${i + 1}.${j + 1}`, from: starts[i] + at[j], to: starts[i] + at[j] + lineMs(line), who, lines: [said] });
      });
      return;
    }
    if (scripted) return;
    const lines = shot.narration.split(/\r\n|\r|\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length) out.push({ id: `${i + 1}`, from: starts[i], to: starts[i] + shotMs(shot), who: '', lines });
  });
  return out;
}

/** hh:mm:ss and milliseconds after `sep`: "." for WebVTT, "," for SRT. */
function stamp(ms: number, sep: string): string {
  const t = Math.max(0, Math.round(ms)), two = (n: number) => String(n).padStart(2, '0');
  return `${two(Math.floor(t / 3_600_000))}:${two(Math.floor(t / 60_000) % 60)}:${two(Math.floor(t / 1000) % 60)}${sep}${String(t % 1000).padStart(3, '0')}`;
}

/**
 * The cut's words as WebVTT, with the speaker as each cue's voice. The words are a model's text: they go in as text
 * (no cue tags), and a blank line in them cannot end the cue.
 */
export function vtt(file: ShotsFile): string {
  const esc = (l: string) => l.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const body = cues(file).map((c) => {
    const who = c.who.replace(/[>&<]/g, ' ').trim();
    return `${c.id}\n${stamp(c.from, '.')} --> ${stamp(c.to, '.')}\n${who ? `<v ${who}>` : ''}${c.lines.map(esc).join('\n')}\n`;
  });
  return ['WEBVTT\n', ...body].join('\n');
}

/**
 * The cut's words as SubRip (SRT), numbered from 1, with the speaker's name before a line said ("Ada: Look at it go.").
 * SRT has no escaping: a line's "<" and ">" are left out, so no player reads them as markup.
 */
export function srt(file: ShotsFile): string {
  return cues(file).map((c, k) => {
    const text = c.lines.map((l) => l.replace(/[<>]/g, ''));
    if (c.who) text[0] = `${c.who.replace(/[<>]/g, '')}: ${text[0]}`;
    return `${k + 1}\n${stamp(c.from, ',')} --> ${stamp(c.to, ',')}\n${text.join('\n')}\n`;
  }).join('\n');
}
