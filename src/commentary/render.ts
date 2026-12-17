// Video: a cut of a match (a shots file, see shots.ts) recorded as a WebM file, with its narration as WebVTT
// beside it. The built viewer is served from this machine with the replay, the shots and the notes; headless
// Chromium opens the director with `record=wait` (viewer/src/director-view.ts), which loads everything and holds
// on the cut's first frame; the recording is started, then the cut, and the recording is stopped when the page
// says the cut is done. So the video has no loading in it and is as long as the cut, in real time.
// Playwright is loaded only when a video is made: the rest of the command line works without it.
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { parseReplay } from '../replay/reader';
import { replayNames } from './digest';
import { parseNotes } from './notes';
import { muxAudio, soundtrack } from './voice';
import { cutMs, finaleOf, validateShots, type Finale, type ShotsFile } from './shots';
import { srt, vtt } from './subtitles';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Something the person asking can put right: said plainly, with no stack. */
export class RenderError extends Error {}

export { srt, vtt } from './subtitles';

// ---- the server ----

const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.wasm': 'application/wasm' };

/** What the page is given beside the build, and where: /replay.gz, /shots.json and (if there are notes) /notes.json. */
export interface CutFiles { replay: Uint8Array; shots: string; notes?: string }

/**
 * Serve a viewer build and one cut's files, to this machine only, on a port the system chooses. The files are
 * given as bytes, so what is served is what was checked; nothing else on the disk can be asked for.
 */
export function serveCut(dist: string, files: CutFiles): Promise<http.Server> {
  const base = resolve(dist);
  const given: Record<string, [string, Uint8Array | string]> = {
    '/replay.gz': ['application/octet-stream', files.replay], '/shots.json': ['application/json', files.shots],
    ...(files.notes !== undefined ? { '/notes.json': ['application/json', files.notes] as [string, string] } : {}),
  };
  const server = http.createServer((req, res) => {
    const none = (status: number) => { res.writeHead(status); res.end(); };
    if (req.method !== 'GET' && req.method !== 'HEAD') return none(405);
    let path: string;
    try { path = decodeURIComponent((req.url ?? '/').split('?')[0]); } catch { return none(400); }
    const body = (type: string, bytes: Uint8Array | string) => { res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }); res.end(req.method === 'HEAD' ? undefined : bytes); };
    if (Object.hasOwn(given, path)) return body(...given[path]);
    const file = resolve(base, '.' + (path === '/' ? '/index.html' : path));
    if (path.includes('\0') || !file.startsWith(base + sep) || !existsSync(file) || !statSync(file).isFile()) return none(404);
    body(MIME[extname(file)] ?? 'application/octet-stream', readFileSync(file));
  });
  return new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', () => ok(server)); });
}

// ---- the recording ----

/** As much of Playwright as is used here. */
type Playwright = Pick<typeof import('playwright'), 'chromium'>;
const loadPlaywright = (): Promise<Playwright> => import('playwright');

/** Is there an ffmpeg to run? */
export function haveFfmpeg(command = 'ffmpeg'): boolean {
  try { execFileSync(command, ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
}

/** Transcode a video to H.264 MP4, which plays where WebM does not. Needs ffmpeg. */
export function toMp4(from: string, to: string, command = 'ffmpeg'): void {
  try {
    // yuv420p and faststart: plays in every browser and phone, and starts before it has all arrived.
    execFileSync(command, ['-y', '-loglevel', 'error', '-i', from, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an', to], { stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (e) {
    rmSync(to, { force: true });
    throw new RenderError(`ffmpeg could not make ${to}: ${String((e as { stderr?: Buffer }).stderr ?? '').trim().slice(0, 400) || (e as Error).message}`);
  }
}

export const RENDER = {
  width: 1280, height: 720, minSize: 160, maxSize: 3840,
  /** How long the page may take to load the replay and draw the cut's first frame. */
  loadMs: 60_000,
  /** How much longer than its length a cut may take to play before the recording is given up. */
  marginMs: 30_000,
  /** Frames a second for a frame-by-frame recording (`fps`): at most this many. */
  fpsMax: 60,
  /** Browsers drawing parts of a frame-by-frame recording at once: one for each core, up to four. Each draws in
   *  software on a few threads, so one leaves most of a machine idle; past four, ffmpeg and memory get short. */
  parts: () => Math.max(1, Math.min(4, availableParallelism())),
};

export interface RenderOptions {
  replay: string; shots: string; notes?: string;
  /** Where the video goes; the narration goes beside it, as `<out>.vtt`. */
  out: string;
  /** Also make an H.264 MP4 here, with ffmpeg. */
  mp4?: string;
  width?: number; height?: number;
  /** Record frame by frame at this many frames a second instead of in real time: the cut's clock is moved on by
   *  hand between frames, so no frame is dropped or doubled however slowly the machine draws. Needs ffmpeg. */
  fps?: number;
  /** The folder of the cut's voiced lines (see voice.ts): their audio becomes the video's sound. Needs ffmpeg. */
  voice?: string;
  /** The game's own sound (viewer/src/sound.ts): guns, blasts and the place, under the voices. On unless false,
   *  for a video recorded frame by frame (`fps`): one recorded in real time may drop frames, and stays as it was. */
  sound?: boolean;
  /** For a frame-by-frame recording: how many browsers draw parts of the cut at once (RENDER.parts by default). */
  parts?: number;
  /** A viewer build to use (a folder with index.html). Left out, the viewer is built for this video and the build thrown away. */
  dist?: string;
  loadMs?: number; marginMs?: number;
  /** Draw the words on the picture as well, as the viewer shows them. Off by default: a video carries them as a
   *  subtitle track and an SRT beside it, which a player shows at its own size, or not at all. */
  burnCaptions?: boolean;
  /** For tests: the ffmpeg to run, and how Playwright is come by. */
  ffmpeg?: string; playwright?: () => Promise<Playwright>;
}
export interface RenderResult { out: string; vtt: string; srt?: string; mp4?: string; cutMs: number; recordMs: number; width: number; height: number; frames?: number }

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
function read(path: string, what: string): Buffer {
  if (!path || !existsSync(path) || !statSync(path).isFile()) throw new RenderError(`no such ${what} file: ${path}`);
  return readFileSync(path);
}
const faults = (head: string, errors: string[]) => new RenderError([head, ...errors.slice(0, 20).map((e) => `  ${e}`), ...(errors.length > 20 ? [`  and ${errors.length - 20} more`] : [])].join('\n'));

/**
 * Check a cut against its replay before anything is built or recorded: the replay reads, the shots file is
 * valid, names this replay and stays within it; the same for the notes, if any. Gives what the page is to be served.
 */
export async function checkCut(o: Pick<RenderOptions, 'replay' | 'shots' | 'notes'>, log: (line: string) => void = () => {}): Promise<{ file: ShotsFile; files: CutFiles }> {
  const bytes = new Uint8Array(read(o.replay, 'replay'));
  let length: number, factions: number, finale: Finale | null;
  try { const r = parseReplay(bytes); length = r.ticks.length; factions = r.header.factions.length; finale = finaleOf(r.ticks); }
  catch (e) { throw new RenderError(`${o.replay} is not a replay: ${(e as Error).message}`); }
  if (!length) throw new RenderError(`${o.replay} has no ticks in it`);
  const names = await replayNames(bytes), digest = names[0]!, other = (what: string, path: string, names: string) =>
    new RenderError(`${path}: this ${what} file was made for another replay (it names ${names.slice(0, 16)}…; ${o.replay} is ${digest.slice(0, 16)}…)`);

  const text = read(o.shots, 'shots').toString('utf8');
  let json: unknown;
  try { json = JSON.parse(text); } catch (e) { throw new RenderError(`${o.shots} is not valid JSON: ${(e as Error).message}`); }
  // In this order, as the viewer does: a file for another replay is called that, not faulted for ticks this one lacks.
  const loose = validateShots(json);
  if (!loose.ok) throw faults(`${o.shots}: this shots file cannot be played:`, loose.errors);
  if (!names.includes(loose.file.replay)) throw other('shots', o.shots, loose.file.replay);
  const strict = validateShots(json, { length, factions, finale });
  if (!strict.ok) throw faults(`${o.shots}: this shots file cannot be played:`, strict.errors);
  for (const w of strict.warnings) log(`render: ${o.shots}: ${w}`);

  let notes: string | undefined;
  if (o.notes !== undefined) {
    notes = read(o.notes, 'notes').toString('utf8');
    const n = parseNotes(notes);
    if (!n.ok) throw faults(`${o.notes}: this notes file cannot be shown:`, n.errors);
    if (!names.includes(n.file.replay)) throw other('notes', o.notes, n.file.replay);
  }
  return { file: strict.file, files: { replay: bytes, shots: text, ...(notes !== undefined ? { notes } : {}) } };
}

/**
 * Record a cut as a video. Everything is checked first, and the video is made in a temporary folder: if anything
 * fails, a RenderError says why and nothing is written to `out`.
 */
export async function render(o: RenderOptions, log: (line: string) => void = () => {}): Promise<RenderResult> {
  const width = o.width ?? RENDER.width, height = o.height ?? RENDER.height, out = resolve(o.out);
  for (const [name, v] of [['--width', width], ['--height', height]] as const)
    if (!Number.isInteger(v) || v < RENDER.minSize || v > RENDER.maxSize || v % 2) throw new RenderError(`${name} must be an even whole number from ${RENDER.minSize} to ${RENDER.maxSize}`);
  const kind = extname(out).toLowerCase();
  if (kind !== '.webm' && !(kind === '.mp4' && o.fps !== undefined)) throw new RenderError(`--out must be a .webm file, or a .mp4 file with --fps (recorded in real time, the video is WebM; add --mp4 <file.mp4> for an MP4 as well): ${o.out}`);
  if (kind === '.mp4' && o.mp4 !== undefined) throw new RenderError('--out is an MP4 already: leave --mp4 out');
  if (o.mp4 !== undefined && extname(o.mp4).toLowerCase() !== '.mp4') throw new RenderError(`--mp4 must be a .mp4 file: ${o.mp4}`);
  if (o.parts !== undefined && (!Number.isInteger(o.parts) || o.parts < 1 || o.parts > 16)) throw new RenderError('--parts must be a whole number from 1 to 16');
  if (o.fps !== undefined && (!Number.isInteger(o.fps) || o.fps < 1 || o.fps > RENDER.fpsMax)) throw new RenderError(`--fps must be a whole number from 1 to ${RENDER.fpsMax}`);
  const { file, files } = await checkCut(o, log);
  if (o.dist !== undefined && !existsSync(join(o.dist, 'index.html'))) throw new RenderError(`no viewer build in ${o.dist} (there is no index.html); leave --dist out to have one built`);
  if (o.fps !== undefined && !haveFfmpeg(o.ffmpeg)) throw new RenderError('--fps records frame by frame and needs ffmpeg to make the video, and there is none on the PATH. Leave --fps out to record in real time.');
  if (o.voice !== undefined) {
    if (!haveFfmpeg(o.ffmpeg)) throw new RenderError('--voice needs ffmpeg to lay the voices on the video, and there is none on the PATH.');
    const missing = file.shots.flatMap((s, i) => (s.lines ?? []).flatMap((l, j) => (!l.audio ? [`shot ${i + 1} line ${j + 1} has not been voiced (run arena voice)`] : !existsSync(join(o.voice!, l.audio)) ? [`shot ${i + 1} line ${j + 1}: no ${l.audio} in ${o.voice}`] : [])));
    if (missing.length) throw faults(`--voice ${o.voice}: the cut's lines are not all there:`, missing);
    if (!file.shots.some((s) => s.lines?.some((l) => l.audio))) throw new RenderError(`--voice ${o.voice}: the cut has no voiced lines`);
  }
  if (o.mp4 !== undefined && !haveFfmpeg(o.ffmpeg)) throw new RenderError('--mp4 needs ffmpeg, and there is none on the PATH. Leave --mp4 out for the WebM alone.');
  let pw: Playwright;
  try { pw = await (o.playwright ?? loadPlaywright)(); }
  catch (e) { throw new RenderError(`arena render records the viewer in a browser, and needs Playwright for it: ${(e as Error).message.split('\n')[0]}\nInstall it with: npm install && npx playwright install chromium`); }

  const total = cutMs(file), tmp = mkdtempSync(join(tmpdir(), 'arena-render-')), video = join(tmp, `cut${kind}`);
  let server: http.Server | null = null;
  const browsers: Browser[] = [];
  try {
    let dist = o.dist;
    if (dist === undefined) {
      dist = join(tmp, 'dist');
      log('render: building the viewer…');
      execFileSync('npx', ['vite', 'build', 'viewer', '--logLevel', 'error', '--outDir', dist], { cwd: ROOT, stdio: 'inherit' });
    }
    server = await serveCut(dist, files);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/?replay=replay.gz&shots=shots.json${files.notes !== undefined ? '&notes=notes.json' : ''}&record=wait&bloom=1${o.fps !== undefined ? '&clock=hand' : ''}${o.burnCaptions ? '' : '&captions=0'}`;
    /** A browser with the cut loaded, held on its first frame: the one the video is recorded from, or one of the
     *  browsers that each draw a part of it. */
    const open = async (): Promise<Viewer> => {
      let b: Browser;
      try { b = await pw.chromium.launch(); }
      catch (e) { throw new RenderError(`Chromium could not be started: ${(e as Error).message.split('\n')[0]}\nInstall it with: npx playwright install chromium`); }
      browsers.push(b);
      const page = await (await b.newContext({ viewport: { width, height }, deviceScaleFactor: 1 })).newPage();
      // A script that throws on the page ends the recording at once, whatever is being waited for.
      let broke: (e: Error) => void = () => {};
      const broken = new Promise<never>((_ok, no) => { broke = no; });
      broken.catch(() => {});
      page.on('pageerror', (e) => broke(new RenderError(`the viewer failed while the cut was being recorded: ${e.message}`)));
      /** Wait until the page's `__cut` says so; a cut the page refuses is an error, with the page's reasons. */
      const until = async (what: 'ready' | 'done', timeout: number, late: string) => {
        const wait = page.waitForFunction(`window.__cut && (window.__cut.error || window.__cut.${what} === true)`, undefined, { timeout, polling: 50 })
          .then(() => page.evaluate('window.__cut.error || ""') as Promise<string>, (e: Error) => { throw e.name === 'TimeoutError' ? new RenderError(late) : e; });
        const error = await Promise.race([broken, wait]);
        if (error) throw new RenderError(`the viewer would not play the cut: ${error}`);
      };
      await Promise.race([broken, page.goto(url)]);
      await until('ready', o.loadMs ?? RENDER.loadMs, `the viewer did not load the replay and the cut within ${seconds(o.loadMs ?? RENDER.loadMs)}`);
      return { page, broken, until };
    };
    log(`render: ${file.shots.length} shot(s), ${seconds(total)}, at ${width}x${height}`);
    const parts = o.fps === undefined ? 1 : Math.max(1, Math.min(o.parts ?? RENDER.parts(), Math.ceil(total / 1000)));
    const viewers = await Promise.all(Array.from({ length: parts }, open));
    const { page, broken, until } = viewers[0];
    const margin = o.marginMs ?? RENDER.marginMs, mp4 = o.mp4 !== undefined ? resolve(o.mp4) : undefined;
    let recordMs: number, frames: number | undefined;
    if (o.fps === undefined) {
      // The video begins here, on the cut's first frame (its title card, if it has a title), and then the cut does.
      await page.screencast.start({ path: video, size: { width, height } });
      const began = Date.now();
      await page.evaluate('window.__cutStart()');
      await until('done', total + margin, `the cut is ${seconds(total)} long and had not ended ${seconds(margin)} after that; the recording was given up`);
      // How long the cut took to play: before the recorder closes its file, which on a busy machine takes seconds more.
      recordMs = Date.now() - began;
      await page.screencast.stop();
    } else {
      const began = Date.now();
      if (parts > 1) log(`render: ${parts} browsers, each drawing a part of the cut`);
      frames = await stepFrames(viewers, o.fps, total, margin, video, mp4, o.ffmpeg ?? 'ffmpeg', tmp, log);
      recordMs = Date.now() - began;
    }
    // The game's sound, as each page noted it frame by frame against the cut's clock (viewer/src/sound.ts): every
    // part's own stretch of it, played over the place's sound in the first page.
    const sfx = join(tmp, 'sound.wav'), sounded = o.sound !== false && frames !== undefined;
    if (sounded) {
      const step = 1000 / o.fps!, bounds = partBounds(frameCount(total, o.fps!), parts);
      const noted = (await Promise.all(viewers.map((v, i) => Promise.race([v.broken, v.page.evaluate(([from, to]) => (window as unknown as { __arena: { sound: { notes: { ms: number }[] } } }).__arena.sound.notes.filter((n) => n.ms >= from && n.ms < to), [bounds[i] * step - step / 2, i === parts - 1 ? Infinity : bounds[i + 1] * step - step / 2])])))).flat();
      writeFileSync(sfx, Buffer.from(await Promise.race([broken, page.evaluate(([ms, notes]) => (window as unknown as { __arena: { sound: { track(ms: number, notes: unknown[]): Promise<string> } } }).__arena.sound.track(ms, notes), [(frames! * 1000) / o.fps!, noted] as const)]), 'base64')); // as long as the video, its last frame included
    }
    await Promise.all(browsers.splice(0).map((b) => b.close()));
    if (!existsSync(video) || !statSync(video).size) throw new RenderError('the browser recorded no video');

    const captions = `${out}.vtt`;
    if (mp4 && frames === undefined) { mkdirSync(dirname(mp4), { recursive: true }); toMp4(video, mp4, o.ffmpeg); }
    let final = video;
    if (o.voice !== undefined || sounded) {
      // The voices, each line where the cut says it, and the game's sound under them, as one track as long as the cut.
      const ff = o.ffmpeg ?? 'ffmpeg', voices = join(tmp, 'voices.wav'), track = join(tmp, 'track.wav');
      try {
        if (o.voice !== undefined) soundtrack(file, o.voice, voices, ff);
        if (o.voice !== undefined && sounded) mixTracks(voices, sfx, track, ff);
        else copyFileSync(o.voice !== undefined ? voices : sfx, track);
        final = join(tmp, `voiced${kind}`);
        muxAudio(video, track, final, ff);
        if (mp4) { const silent = join(tmp, 'silent.mp4'); copyFileSync(mp4, silent); muxAudio(silent, track, mp4, ff); }
      } catch (e) {
        if (mp4) rmSync(mp4, { force: true });
        throw new RenderError(`the sound could not be put on the video: ${String((e as { stderr?: Buffer }).stderr ?? '').trim().slice(0, 400) || (e as Error).message}`);
      }
      log(`render: ${o.voice !== undefined && sounded ? 'voices and game sound' : o.voice !== undefined ? 'voices' : 'game sound'} laid on the video`);
    }
    mkdirSync(dirname(out), { recursive: true });
    copyFileSync(final, out);
    writeFileSync(captions, vtt(file));
    // The words go beside the video as SRT and inside it as a text track a player can turn on, not into the picture.
    const subs = srt(file), subsFile = `${out}.srt`;
    writeFileSync(subsFile, subs);
    if (subs && haveFfmpeg(o.ffmpeg)) {
      for (const target of [out, ...(mp4 ? [mp4] : [])]) {
        try { addSubtitles(target, subsFile, join(tmp, `subtitled${extname(target)}`), o.ffmpeg); }
        catch (e) { log(`render: the subtitles could not be put in ${target} (they are beside it, in ${subsFile}): ${String((e as { stderr?: Buffer }).stderr ?? '').trim().slice(0, 300) || (e as Error).message}`); }
      }
    }
    log(frames === undefined ? `render: recorded ${seconds(recordMs)} of video  ->  ${out}` : `render: ${frames} frames at ${o.fps} a second, in ${seconds(recordMs)}  ->  ${out}`);
    log(`render: words  ->  ${captions}, ${subsFile}${o.burnCaptions ? ' (and drawn on the picture)' : ' (and in the video as a subtitle track)'}`);
    if (mp4) log(`render: MP4  ->  ${mp4}`);
    return { out, vtt: captions, srt: subsFile, ...(mp4 ? { mp4 } : {}), cutMs: total, recordMs, width, height, ...(frames !== undefined ? { frames } : {}) };
  } finally {
    await Promise.all(browsers.map((b) => b.close().catch(() => {})));
    server?.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

type Browser = Awaited<ReturnType<Playwright['chromium']['launch']>>;
type Page = Awaited<ReturnType<Browser['newPage']>>;
/** A page with the cut loaded: `broken` fails when a script on it throws; `until` waits for what `__cut` says. */
interface Viewer { page: Page; broken: Promise<never>; until(what: 'ready' | 'done', timeout: number, late: string): Promise<void> }

/** How loud the game's sound is under the commentators' voices. */
export const SOUND_UNDER_VOICES = 0.6;
/** Put an SRT file into a video as a subtitle track (mov_text in an MP4, WebVTT in a WebM), in place: everything
 *  else is copied as it is. Needs ffmpeg. `scratch`: where the new file is made before it replaces the old. */
export function addSubtitles(video: string, subs: string, scratch: string, ffmpeg = 'ffmpeg'): void {
  const mp4 = video.toLowerCase().endsWith('.mp4');
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', video, '-i', subs, '-map', '0', '-map', '1:0', '-c', 'copy', '-c:s', mp4 ? 'mov_text' : 'webvtt',
    '-metadata:s:s:0', 'language=eng', '-metadata:s:s:0', 'title=Commentary', '-disposition:s:0', 'default', ...(mp4 ? ['-movflags', '+faststart'] : []), scratch], { stdio: ['ignore', 'ignore', 'pipe'] });
  copyFileSync(scratch, video);
  rmSync(scratch, { force: true });
}

/** Mix the voices over the game's sound, as long as the longer of the two. Needs ffmpeg. */
export function mixTracks(voices: string, sound: string, out: string, ffmpeg = 'ffmpeg'): void {
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', voices, '-i', sound, '-filter_complex',
    `[1:a]aresample=44100,aformat=channel_layouts=stereo,volume=${SOUND_UNDER_VOICES}[g];[0:a][g]amix=inputs=2:normalize=0:duration=longest[out]`,
    '-map', '[out]', '-c:a', 'pcm_s16le', out], { stdio: ['ignore', 'ignore', 'pipe'] });
}

/** ffmpeg's arguments to make a video from JPEG frames on its input: at `out`, VP9 for a WebM or H.264 for an MP4,
 *  and an H.264 MP4 at `mp4` as well if asked. */
export function frameEncodeArgs(fps: number, out: string, mp4?: string): string[] {
  const h264 = (to: string) => ['-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', to];
  return ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-',
    ...(out.toLowerCase().endsWith('.mp4') ? h264(out)
      : ['-c:v', 'libvpx-vp9', '-crf', '30', '-b:v', '0', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '4', '-pix_fmt', 'yuv420p', out]),
    ...(mp4 ? h264(mp4) : [])];
}

/** How many frames a cut of `total` milliseconds makes at `fps`: one for each step, and its last moment. */
export function frameCount(total: number, fps: number): number { return Math.ceil(total / (1000 / fps) - 1e-9) + 1; }

/** Where each of `parts` parts of `frames` frames begins, as near equal as they can be. */
export function partBounds(frames: number, parts: number): number[] {
  return Array.from({ length: parts }, (_, i) => Math.round((i * frames) / parts));
}

/**
 * Record the cut frame by frame: each frame is drawn, taken as a JPEG straight from the browser and given to ffmpeg,
 * and only then is the cut moved on by one frame's time. With more than one browser, each draws its own part of the
 * cut at once (drawing in software leaves most of a machine's cores idle), going to the frame before its part first;
 * the first part goes to ffmpeg as it is drawn, the others to files that follow it in order. Gives the frame count.
 */
async function stepFrames(viewers: Viewer[], fps: number, total: number, margin: number, out: string, mp4: string | undefined, ffmpeg: string, tmp: string, log: (line: string) => void): Promise<number> {
  if (mp4) mkdirSync(dirname(mp4), { recursive: true });
  const enc = spawn(ffmpeg, frameEncodeArgs(fps, out, mp4), { stdio: ['pipe', 'ignore', 'pipe'] });
  let stderr = '';
  enc.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });
  enc.stdin.on('error', () => {}); // ffmpeg gone: said below, by its exit
  const ended = new Promise<number | null>((ok) => enc.on('close', ok));
  const write = (bytes: Buffer) => new Promise<void>((ok, no) => enc.stdin.write(bytes, (e) => (e ? no(e) : ok())));
  const fail = (why: string) => new RenderError(why);
  const step = 1000 / fps, most = Math.ceil(((total + margin) / 1000) * fps), bounds = partBounds(frameCount(total, fps), viewers.length);
  let drawn = 0;
  const counted = () => { drawn++; if (drawn % (fps * 2) === 0) log(`render: ${seconds((drawn / fps) * 1000)} of ${seconds(total)}`); };
  /** Draw part `i`: frames from its bound to the next, or to the cut's end for the last part. */
  const part = async (i: number, emit: (jpeg: Buffer) => Promise<void>): Promise<number> => {
    const { page, broken } = viewers[i], from = bounds[i], last = i === viewers.length - 1;
    await Promise.race([broken, page.evaluate('window.__cutStart()')]);
    // The cut starts on the first drawn frame after the faction views it needs are ready.
    await Promise.race([broken, page.waitForFunction('window.__arena.director.director.playing || window.__cut.done', undefined, { timeout: 30_000, polling: 50 })]);
    const pass = (ms: number) => Promise.race([broken, page.evaluate((ms) => new Promise<boolean>((ok) => {
      const w = window as unknown as { __cut: { done: boolean }; __arena: { director: { pass(ms: number): void; settle(): Promise<boolean> } } };
      if (w.__cut.done) return ok(true);
      w.__arena.director.pass(ms);
      // The next drawn frame shows it: the director applies its state before the scene draws. On a shot seen as a
      // faction saw it, the frame waits for that faction's view of its own tick, and is drawn again with it.
      requestAnimationFrame(() => { void w.__arena.director.settle().then((waited) => (waited ? requestAnimationFrame(() => ok(false)) : ok(false))); });
    }), ms)]);
    // To the frame before this part, then on by one frame as the video does: what is heard is noted between the two.
    if (from > 1) await pass((from - 1) * step);
    if (from > 0) await pass(step);
    // Straight from the browser: Playwright's own screenshot waits for fonts and stability on every frame, and
    // costs three times as much.
    const cdp = await page.context().newCDPSession(page);
    const shoot = async () => Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 92, optimizeForSpeed: true })).data, 'base64');
    let n = 0;
    for (;;) {
      await emit(await Promise.race([broken, shoot()]));
      n++;
      counted();
      if (!last && from + n >= bounds[i + 1]) return n;
      if (await pass(step)) return n;
      if (from + n >= most) throw fail(`the cut is ${seconds(total)} long and had not ended after ${from + n} frames; the recording was given up`);
    }
  };
  try {
    // The other parts to files, at once; then each after the first, in order, once it is done.
    const later = viewers.slice(1).map((_, k) => {
      const path = join(tmp, `part-${k + 1}.mjpeg`), file = createWriteStream(path);
      const done = part(k + 1, (jpeg) => new Promise<void>((ok, no) => file.write(jpeg, (e) => (e ? no(e) : ok()))))
        .finally(() => new Promise<void>((ok) => file.end(ok)));
      done.catch(() => {});
      return { path, done };
    });
    // A later part that fails ends the recording at once, not when the first part is done.
    const failed = Promise.race(later.map((l) => l.done.then(() => new Promise<never>(() => {}))));
    failed.catch(() => {});
    let n = await Promise.race([part(0, write), failed]);
    for (const l of later) {
      n += await l.done;
      await pipeline(createReadStream(l.path), enc.stdin, { end: false });
      rmSync(l.path, { force: true });
    }
    enc.stdin.end();
    const code = await ended;
    if (code !== 0) throw fail(`ffmpeg could not make the video: ${stderr.trim().slice(0, 400) || `it exited with ${code}`}`);
    return n;
  } catch (e) {
    enc.kill('SIGKILL');
    if (mp4) rmSync(mp4, { force: true });
    throw e;
  }
}
