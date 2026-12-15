// arena render: a three-shot cut of a short scripted match is recorded as a WebM video that is as long as the cut,
// with its narration as WebVTT beside it; a cut that is wrong, or for another replay, fails with the reason and
// writes nothing; and the server the browser is pointed at gives out the build and its three files, no more.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { replayDigest } from '../src/commentary/digest';
import { RenderError, checkCut, haveFfmpeg, render, serveCut, srt, toMp4, vtt } from '../src/commentary/render';
import { cutMs, type ShotsFile } from '../src/commentary/shots';

const root = join(__dirname, '..');
const has = (command: string) => { try { execFileSync(command, ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } };
const ffmpeg = has('ffmpeg'), ffprobe = has('ffprobe');
let dir: string, replay: string, digest: string, cut: ShotsFile, shots: string, notes: string, video: string;
/** A shots file on disk. */
const shotsFile = (name: string, content: unknown): string => { const p = join(dir, name); writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content)); return p; };
/** A folder that stands in for a viewer build: one page, which does what a test wants of the viewer. */
const fakeBuild = (name: string, script: string): string => { const d = join(dir, name); mkdirSync(d); writeFileSync(join(d, 'index.html'), `<!doctype html><title>t</title><script>${script}</script>`); return d; };
/** What is in the folder the videos go to. */
const written = () => (existsSync(video) ? readdirSync(video) : []);
/** Run the command and give its exit code and what it said. */
const arena = async (...argv: string[]) => { const said: string[] = []; return { code: await main(argv, (l) => said.push(l)), said: said.join('\n') }; };

/** The length of a WebM file in seconds, from its header: the Duration (a float, in units of the timecode scale, here milliseconds). */
function webmSeconds(bytes: Uint8Array): number {
  for (let i = 0; i < Math.min(bytes.length, 4096) - 10; i++) {
    if (bytes[i] !== 0x44 || bytes[i + 1] !== 0x89) continue;
    const view = new DataView(bytes.buffer, bytes.byteOffset + i + 3);
    if (bytes[i + 2] === 0x88) return view.getFloat64(0) / 1000;
    if (bytes[i + 2] === 0x84) return view.getFloat32(0) / 1000;
  }
  throw new Error('no Duration in the WebM header');
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'arena-render-test-'));
  video = join(dir, 'video');
  expect(await main(['run', join(root, 'examples/scripted.json'), '--out', dir, '--ticks', '600'], () => {})).toBe(0);
  replay = join(dir, 'match-1.replay.gz');
  digest = await replayDigest(readFileSync(replay));
  // A title card and three shots of two seconds each: eight seconds.
  cut = { version: 1, replay: digest, author: 'hand', title: 'The ridge', shots: [
    { from: 0, to: 119, speed: 60, camera: { fit: 'map' }, narration: 'Four bases wake.' },
    { from: 300, to: 300, speed: 0, camera: { fit: { x: 36, y: 0, width: 12, height: 10 } }, view: 1, narration: 'What blue <saw> & knew.' },
    { from: 100, to: 159, speed: 40, holdMs: 500, camera: { x: 10, y: 8, zoom: 1.5 }, narration: 'Again, from the top.' },
  ] };
  shots = shotsFile('cut.shots.json', cut);
  notes = shotsFile('cut.notes.json', { version: 1, replay: digest, author: 'hand', summary: 'A short match.', notes: [{ id: 1, tick: 300, kind: 'other', title: 'A note', text: 'Blue looks about.' }] });
});

describe('narration as WebVTT', () => {
  it('has a cue for each shot, timed as the shot is, after the title card', () => {
    expect(cutMs(cut)).toBe(8000);
    expect(vtt(cut)).toBe([
      'WEBVTT', '',
      '1', '00:00:02.000 --> 00:00:04.000', 'Four bases wake.', '',
      '2', '00:00:04.000 --> 00:00:06.000', 'What blue &lt;saw&gt; &amp; knew.', '',
      '3', '00:00:06.000 --> 00:00:08.000', 'Again, from the top.', '',
    ].join('\n'));
  });

  it('starts at once without a title, leaves out a shot with nothing to say, and keeps a cue in one piece', () => {
    const still = (narration: string, holdMs = 0) => ({ from: 0, to: 0, speed: 0, holdMs, camera: { fit: 'map' as const }, narration });
    const file: ShotsFile = { version: 1, replay: digest, author: 'hand', title: '  ', shots: [
      still('One\n\n  two -->\r\nthree  '), still('   '), still('x'.repeat(50), 2345), still('Late.', 20_000),
      ...Array.from({ length: 180 }, () => still('', 20_000)), still('After an hour.'),
    ] };
    const text = vtt(file), blocks = text.split('\n\n');
    expect(blocks[0]).toBe('WEBVTT');
    // A blank line would end the cue, and "-->" would read as a timing line.
    expect(blocks[1]).toBe('1\n00:00:00.000 --> 00:00:02.000\nOne\ntwo --&gt;\nthree');
    expect(blocks[2]).toBe(`3\n00:00:04.000 --> 00:00:06.500\n${'x'.repeat(50)}`);
    expect(blocks[3]).toBe('4\n00:00:06.500 --> 00:00:26.500\nLate.');
    expect(blocks[4]).toBe('185\n01:00:26.500 --> 01:00:28.500\nAfter an hour.\n');
    expect(blocks).toHaveLength(5);
    expect(vtt({ ...file, shots: [still('')] })).toBe('WEBVTT\n');
  });
});

describe('words as SRT', () => {
  it('numbers the cues from 1, with commas in the times, and leaves out what could read as markup', () => {
    expect(srt(cut)).toBe([
      '1', '00:00:02,000 --> 00:00:04,000', 'Four bases wake.', '',
      '2', '00:00:04,000 --> 00:00:06,000', 'What blue saw & knew.', '',
      '3', '00:00:06,000 --> 00:00:08,000', 'Again, from the top.', '',
    ].join('\n'));
  });
  it('gives a spoken line its speaker, and a scripted cut no narration on a silent shot', () => {
    const file: ShotsFile = { ...cut, title: '', cast: [{ name: 'Jax', voice: 'v' }, { name: 'Ada', voice: 'w' }], shots: [
      { ...cut.shots[0], lines: [{ speaker: 1, text: '[laughs] Look <at> it go.', ms: 1500 }] }, cut.shots[2],
    ] };
    expect(srt(file)).toBe('1\n00:00:00,300 --> 00:00:01,800\nAda: Look at it go.\n');
    expect(vtt(file)).toBe('WEBVTT\n\n1.1\n00:00:00.300 --> 00:00:01.800\n<v Ada>Look &lt;at&gt; it go.\n');
    expect(srt({ ...cut, shots: [] })).toBe('');
  });
});

describe('arena render', () => {
  it('records a three-shot cut as a WebM video as long as the cut, with its narration beside it', async () => {
    const out = join(video, 'cut.webm'), mp4 = join(video, 'cut.mp4');
    // No --dist: the viewer is built for this video, in a folder of its own. --mp4 only where there is an ffmpeg.
    const { code, said } = await arena('render', replay, '--shots', shots, '--notes', notes, '--out', out, ...(ffmpeg ? ['--mp4'] : []), '--width', '1280', '--height', '720');
    expect(said).toContain('3 shot(s), 8.0 s, at 1280x720');
    expect(code, said).toBe(0);
    expect(written().sort()).toEqual(['cut.webm', 'cut.webm.vtt', 'cut.webm.srt', ...(ffmpeg ? ['cut.mp4'] : [])].sort());
    expect(readFileSync(`${out}.srt`, 'utf8')).toBe(srt(cut));
    const bytes = new Uint8Array(readFileSync(out));
    expect([...bytes.subarray(0, 4)]).toEqual([0x1a, 0x45, 0xdf, 0xa3]); // EBML: a Matroska or WebM file
    expect(Buffer.from(bytes.subarray(0, 64)).toString('latin1')).toContain('webm');
    // As long as the cut. The recorder holds the last frame for up to a second as it closes the file.
    const total = cutMs(cut) / 1000, length = webmSeconds(bytes);
    expect(length).toBeGreaterThan(total - 0.25);
    expect(length).toBeLessThan(total + 6); // the recorder holds the last frame as it closes: about a second here, over four on a busy CI runner
    expect(Number(/recorded ([\d.]+) s of video/.exec(said)![1])).toBeLessThan(total + 3);
    expect(readFileSync(`${out}.vtt`, 'utf8')).toBe(vtt(cut));
    expect(readFileSync(`${out}.vtt`, 'utf8')).toContain('2\n00:00:04.000 --> 00:00:06.000\nWhat blue &lt;saw&gt; &amp; knew.\n');

    if (ffprobe) {
      const probe = (file: string) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'format=duration:stream=codec_name,width,height', '-of', 'json', file], { encoding: 'utf8' }));
      const webm = probe(out);
      expect(webm.streams[0]).toMatchObject({ codec_name: 'vp8', width: 1280, height: 720 });
      expect(Math.abs(Number(webm.format.duration) - length)).toBeLessThan(0.1);
      if (ffmpeg) {
        const h264 = probe(mp4);
        expect(h264.streams[0]).toMatchObject({ codec_name: 'h264', width: 1280, height: 720 });
        expect(Math.abs(Number(h264.format.duration) - length)).toBeLessThan(0.2);
      }
    }
    if (ffmpeg) {
      // The picture: the title card is up a second in, the map is drawn three seconds in, and they are not the same.
      const frame = (at: number) => PNG.sync.read(execFileSync('ffmpeg', ['-v', 'error', '-ss', String(at), '-i', out, '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', '-'], { maxBuffer: 1 << 26 }));
      const levels = (png: PNG) => { const seen = new Set<number>(); let sum = 0; for (let i = 0; i < png.data.length; i += 4 * 97) { seen.add(png.data[i] >> 3); sum += png.data[i] + png.data[i + 1] + png.data[i + 2]; } return { seen: seen.size, sum }; };
      const card = frame(1), map = frame(3);
      expect([card.width, card.height, map.width, map.height]).toEqual([1280, 720, 1280, 720]);
      expect(levels(card).seen).toBeGreaterThan(3);
      expect(levels(map).seen).toBeGreaterThan(8);
      expect(levels(map).sum).toBeGreaterThan(levels(card).sum * 1.5); // the card dims the map behind it
      // The same again as MP4, from a file this time.
      const again = join(dir, 'again.mp4');
      toMp4(out, again);
      expect(readFileSync(again).subarray(4, 8).toString('latin1')).toBe('ftyp');
    }
  }, 300_000);

  it.runIf(ffmpeg && ffprobe)('records frame by frame with --fps: one frame for each step of the cut, none dropped', async () => {
    const out = join(video, 'stepped.webm'), mp4 = join(video, 'stepped.mp4');
    const { code, said } = await arena('render', replay, '--shots', shots, '--notes', notes, '--out', out, '--mp4', mp4, '--width', '320', '--height', '180', '--fps', '10');
    expect(code, said).toBe(0);
    // Eight seconds at ten a second, and the last moment: 81 frames, whatever the machine's speed.
    expect(said).toMatch(/81 frames at 10 a second/);
    const probe = (file: string) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height,nb_read_frames,r_frame_rate', '-of', 'json', file], { encoding: 'utf8' })).streams[0];
    expect(probe(out)).toMatchObject({ codec_name: 'vp9', width: 320, height: 180, nb_read_frames: '81', r_frame_rate: '10/1' });
    expect(probe(mp4)).toMatchObject({ codec_name: 'h264', width: 320, height: 180, nb_read_frames: '81', r_frame_rate: '10/1' });
    // The game's sound, as long as the cut, and not silence: there is fighting in it.
    expect(said).toContain('render: game sound laid on the video');
    const sound = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name:format=duration', '-of', 'json', mp4], { encoding: 'utf8' }));
    expect(sound.streams[0].codec_name).toBe('aac');
    const level = spawnSync('ffmpeg', ['-v', 'info', '-i', mp4, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
    expect(Number(/max_volume: (-?[\d.]+) dB/.exec(level)![1])).toBeGreaterThan(-30);
    // and none when asked for none
    const quiet = join(video, 'quiet.mp4');
    expect((await arena('render', replay, '--shots', shots, '--out', join(video, 'quiet.webm'), '--mp4', quiet, '--width', '320', '--height', '180', '--fps', '5', '--sound', 'false')).code).toBe(0);
    expect(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', quiet], { encoding: 'utf8' }).trim()).toBe('');
    expect(readFileSync(`${out}.vtt`, 'utf8')).toBe(vtt(cut));
    // The cut moves between frames: the first shot plays 120 ticks in two seconds, so frames a second apart differ.
    const frame = (n: number) => execFileSync('ffmpeg', ['-v', 'error', '-i', mp4, '-vf', `select=eq(n\\,${n})`, '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', '-'], { maxBuffer: 1 << 24 });
    expect(frame(25).equals(frame(35))).toBe(false);
    // Drawn in parts by several browsers at once (four, unless the machine has fewer cores), or in one: the same frames.
    const one = join(video, 'one.mp4');
    const single = await arena('render', replay, '--shots', shots, '--notes', notes, '--out', join(video, 'one.webm'), '--mp4', one, '--width', '320', '--height', '180', '--fps', '10', '--parts', '1');
    expect(single.code, single.said).toBe(0);
    expect(single.said).toMatch(/81 frames at 10 a second/);
    expect(single.said).not.toContain('browsers, each drawing a part');
    const three = join(video, 'three.mp4');
    const parted = await arena('render', replay, '--shots', shots, '--notes', notes, '--out', join(video, 'three.webm'), '--mp4', three, '--width', '320', '--height', '180', '--fps', '10', '--parts', '3');
    expect(parted.code, parted.said).toBe(0);
    expect(parted.said).toContain('render: 3 browsers, each drawing a part of the cut');
    expect(parted.said).toMatch(/81 frames at 10 a second/);
    // The same pictures: each part goes to the frame before it and steps on from there, as the one browser does. What
    // a seek cannot carry over (marks left on the ground) is too faint to see: well over 40 dB on every frame.
    const psnr = spawnSync('ffmpeg', ['-v', 'info', '-i', three, '-i', one, '-lavfi', 'psnr', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
    expect(Number(/min:([\d.]+|inf)/.exec(psnr)![1].replace('inf', '99'))).toBeGreaterThan(40);
    const loudness = (file: string) => Number(/mean_volume: (-?[\d.]+) dB/.exec(spawnSync('ffmpeg', ['-v', 'info', '-i', file, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' }).stderr)![1]);
    expect(Math.abs(loudness(three) - loudness(one))).toBeLessThan(0.5); // the game's sound from every part, not the first alone
    // An MP4 alone, frame by frame: H.264 with its sound, no WebM made, and the same pictures.
    const lone = join(video, 'lone.mp4');
    const only = await arena('render', replay, '--shots', shots, '--notes', notes, '--out', lone, '--width', '320', '--height', '180', '--fps', '10', '--parts', '1');
    expect(only.code, only.said).toBe(0);
    const p = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_type,codec_name,nb_read_frames', '-of', 'json', lone], { encoding: 'utf8' })).streams;
    // The words ride in the MP4 as a subtitle track, and beside it as SRT; they are not drawn on the picture.
    expect(p.map((x: { codec_type: string; codec_name: string }) => `${x.codec_type}:${x.codec_name}`).sort()).toEqual(['audio:aac', 'subtitle:mov_text', 'video:h264']);
    expect(execFileSync('ffmpeg', ['-v', 'error', '-i', lone, '-map', '0:s:0', '-f', 'srt', '-'], { encoding: 'utf8' })).toContain('What blue saw & knew.');
    expect(p.find((x: { codec_type: string }) => x.codec_type === 'video').nb_read_frames).toBe('81');
    expect(readdirSync(video).filter((f) => f.startsWith('lone')).sort()).toEqual(['lone.mp4', 'lone.mp4.srt', 'lone.mp4.vtt']);
    const pictures = (file: string) => execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:v', '-f', 'framemd5', '-'], { encoding: 'utf8' }).split('\n').filter((l) => /^\d/.test(l)).map((l) => l.split(',').pop());
    expect(pictures(lone)).toEqual(pictures(one));
  }, 300_000);

  it.runIf(ffmpeg && ffprobe)('lays the voiced lines on the video with --voice, as long as the cut', async () => {
    const voices = join(dir, 'voices');
    mkdirSync(voices, { recursive: true });
    for (const n of ['a', 'b']) execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=1', '-c:a', 'libmp3lame', join(voices, `${n}.mp3`)]);
    const spoken: ShotsFile = { ...cut, cast: [{ name: 'Jax' }, { name: 'Ada' }], shots: cut.shots.map((s, i) => (i === 0 ? { ...s, lines: [{ speaker: 0, text: 'Off they go.', ms: 1000, audio: 'a.mp3' }, { speaker: 1, text: 'Early days.', ms: 1000, audio: 'b.mp3' }] } : s)) };
    const file = shotsFile('spoken.shots.json', spoken), out = join(video, 'voiced.webm'), mp4 = join(video, 'voiced.mp4');
    const { code, said } = await arena('render', replay, '--shots', file, '--out', out, '--mp4', mp4, '--width', '320', '--height', '180', '--fps', '10', '--voice', voices);
    expect(code, said).toBe(0);
    expect(said).toContain('render: voices and game sound laid on the video');
    const streams = (f: string) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name:format=duration', '-of', 'json', f], { encoding: 'utf8' }));
    const total = cutMs(spoken) / 1000;
    for (const [f, audio] of [[out, 'opus'], [mp4, 'aac']]) {
      const p = streams(f);
      expect(p.streams.map((x: { codec_type: string; codec_name: string }) => `${x.codec_type}:${x.codec_name}`).sort()).toEqual([`audio:${audio}`, `subtitle:${f === out ? 'webvtt' : 'mov_text'}`, `video:${f === out ? 'vp9' : 'h264'}`]);
      expect(Math.abs(Number(p.format.duration) - total)).toBeLessThan(0.2);
    }
    expect(readFileSync(`${out}.vtt`, 'utf8')).toContain('<v Jax>Off they go.');
    expect(readFileSync(`${out}.srt`, 'utf8')).toContain('Jax: Off they go.');
    // A line that was never voiced, or whose clip is not there, is refused before anything is recorded.
    const unvoiced = shotsFile('unvoiced.shots.json', { ...spoken, shots: spoken.shots.map((s, i) => (i === 0 ? { ...s, lines: [{ speaker: 0, text: 'Hi' }] } : s)) });
    expect((await arena('render', replay, '--shots', unvoiced, '--out', out, '--voice', voices)).said).toContain('shot 1 line 1 has not been voiced (run arena voice)');
    const lost = shotsFile('lost.shots.json', { ...spoken, shots: spoken.shots.map((s, i) => (i === 0 ? { ...s, lines: [{ speaker: 0, text: 'Hi', ms: 500, audio: 'gone.mp3' }] } : s)) });
    expect((await arena('render', replay, '--shots', lost, '--out', out, '--voice', voices)).said).toContain(`shot 1 line 1: no gone.mp3 in ${voices}`);
  }, 300_000);

  it('refuses a frame rate it cannot use', async () => {
    for (const fps of [0, 61, 2.5]) await expect(render({ replay, shots, out: join(video, 'x.webm'), fps })).rejects.toThrow(/--fps must be a whole number from 1 to 60/);
    await expect(render({ replay, shots, out: join(video, 'x.webm'), fps: 30, ffmpeg: 'no-such-ffmpeg-here' })).rejects.toThrow(/--fps records frame by frame and needs ffmpeg/);
  });

  it('makes no MP4 from what is not a video, or without an ffmpeg, and says so', async () => {
    expect(haveFfmpeg('no-such-ffmpeg-here')).toBe(false);
    expect(haveFfmpeg()).toBe(ffmpeg);
    const out = join(video, 'none.webm');
    await expect(render({ replay, shots, out, mp4: join(video, 'none.mp4'), ffmpeg: 'no-such-ffmpeg-here' })).rejects.toThrow(/--mp4 needs ffmpeg/);
    expect(() => toMp4(shots, join(dir, 'never.mp4'), 'no-such-ffmpeg-here')).toThrow(RenderError);
    if (ffmpeg) expect(() => toMp4(shots, join(dir, 'never.mp4'))).toThrow(/ffmpeg could not make .*never\.mp4: \S/);
    expect(existsSync(join(dir, 'never.mp4'))).toBe(false);
  });

  it('refuses a cut that is wrong or for another replay, with the reason, and writes nothing', async () => {
    const before = written(), out = join(video, 'bad.webm');
    const fails = async (argv: string[], reason: RegExp) => {
      const { code, said } = await arena('render', ...argv);
      expect(said).toMatch(reason);
      expect(code).toBe(1);
      expect(written()).toEqual(before);
    };
    // A shots file with faults: each is named.
    const bad = shotsFile('bad.json', { ...cut, shots: [{ ...cut.shots[0], to: 5000 }, { ...cut.shots[1], view: 9, speed: -1 }] });
    await fails([replay, '--shots', bad, '--out', out], /bad\.json: this shots file cannot be played:\n  shots\[1\]\.speed: must be 0/);
    const past = shotsFile('past.json', { ...cut, shots: [{ ...cut.shots[0], to: 5000 }, { ...cut.shots[1], view: 9 }] });
    await fails([replay, '--shots', past, '--out', out], /past the end of the replay \(its last tick is 599\)\n  shots\[1\]\.view: there is no faction 9/);
    await fails([replay, '--shots', shotsFile('many.json', { ...cut, shots: Array.from({ length: 30 }, () => ({ ...cut.shots[0], speed: 999 })) }), '--out', out], /\n  and 10 more$/);
    await fails([replay, '--shots', shotsFile('broken.json', '{"version": 1, '), '--out', out], /broken\.json is not valid JSON/);
    // A cut of another match.
    const other = shotsFile('other.json', { ...cut, replay: 'cd'.repeat(32), shots: [{ ...cut.shots[0], to: 5000 }] });
    await fails([replay, '--shots', other, '--out', out], /other\.json: this shots file was made for another replay \(it names cdcdcdcdcdcdcdcd…; .* is [0-9a-f]{16}…\)/);
    // Notes are held to the same.
    await fails([replay, '--shots', shots, '--notes', shotsFile('other.notes.json', { version: 1, replay: 'ab'.repeat(32), author: 'hand', summary: '', notes: [] }), '--out', out], /this notes file was made for another replay/);
    await fails([replay, '--shots', shots, '--notes', shotsFile('bad.notes.json', '[]'), '--out', out], /bad\.notes\.json: this notes file cannot be shown:\n  /);
    await fails([replay, '--shots', shots, '--notes', join(dir, 'none.json'), '--out', out], /no such notes file/);
    // Files that are not there, or are not what they should be.
    await fails([join(dir, 'none.gz'), '--shots', shots, '--out', out], /no such replay file/);
    await fails([shots, '--shots', shots, '--out', out], /is not a replay/);
    await fails([replay, '--shots', join(dir, 'none.json'), '--out', out], /no such shots file/);
    await fails([replay, '--shots', shots, '--out', out, '--dist', dir], /no viewer build in .* leave --dist out/);
    // The command itself.
    await fails([replay, '--shots', shots], /usage: arena render/);
    await fails([replay, '--out', out], /usage: arena render/);
    await fails(['--shots', shots, '--out', out], /usage: arena render/);
    await fails([replay, '--shots', shots, '--out', join(video, 'cut.mp4')], /--out must be a \.webm file, or a \.mp4 file with --fps/);
    await fails([replay, '--shots', shots, '--out', join(video, 'cut.mov'), '--fps', '10'], /--out must be a \.webm file/);
    await fails([replay, '--shots', shots, '--out', join(video, 'cut.mp4'), '--fps', '10', '--mp4', join(video, 'more.mp4')], /--out is an MP4 already: leave --mp4 out/);
    await fails([replay, '--shots', shots, '--out', out, '--mp4', join(video, 'cut.mov')], /--mp4 must be a \.mp4 file/);
    // --mp4 with no name of its own does not take the next flag for one.
    await fails([replay, '--shots', shots, '--out', out, '--mp4', '--width', '100'], /--width must be an even whole number from 160 to 3840/);
    await fails([replay, '--shots', shots, '--out', out, '--height', '721'], /--height must be an even whole number/);
    await fails([replay, '--shots', shots, '--out', out, '--width', 'wide'], /--width must be a whole number/);
    expect((await arena()).said).toContain('arena render <replay.gz> --shots <file>');
  });

  it('checks a cut and gives what the page is to be served, warnings said', async () => {
    const said: string[] = [];
    const loose = shotsFile('loose.json', { ...cut, mood: 'tense' });
    const checked = await checkCut({ replay, shots: loose, notes }, (l) => said.push(l));
    expect(checked.file).toEqual(cut);
    expect(said).toEqual([`render: ${loose}: file: unknown field "mood" dropped`]);
    expect(checked.files.shots).toBe(readFileSync(loose, 'utf8'));
    expect(checked.files.notes).toBe(readFileSync(notes, 'utf8'));
    expect(Buffer.from(checked.files.replay).equals(readFileSync(replay))).toBe(true);
    expect((await checkCut({ replay, shots })).files.notes).toBeUndefined();
  });

  it('gives up with the reason, and writes nothing, when the browser or the page lets it down', async () => {
    const before = written(), out = join(video, 'failed.webm');
    const one = shotsFile('one.json', { ...cut, title: '', shots: [cut.shots[1]] }); // two seconds
    const fails = async (o: Partial<Parameters<typeof render>[0]>, reason: RegExp) => {
      await expect(render({ replay, shots: one, out, ...o })).rejects.toThrow(reason);
      await expect(render({ replay, shots: one, out, ...o })).rejects.toBeInstanceOf(RenderError);
      expect(written()).toEqual(before);
    };
    // No Playwright, or no browser for it.
    await fails({ dist: fakeBuild('unused', ''), playwright: () => Promise.reject(new Error("Cannot find package 'playwright' imported from here\n  at somewhere")) },
      /needs Playwright for it: Cannot find package 'playwright' imported from here\nInstall it with: npm install/);
    await fails({ dist: join(dir, 'unused'), playwright: async () => ({ chromium: { launch: () => Promise.reject(new Error('Executable doesn\'t exist\nlong advice')) } }) as never },
      /Chromium could not be started: Executable doesn't exist\nInstall it with: npx playwright install chromium/);
    // The page refuses the cut; a script on it throws; it never gets as far as the cut; the cut never ends.
    await fails({ dist: fakeBuild('refuses', 'window.__cut = { done: false, shot: 0, ms: 0, total: 0, error: "This shots file was made for another replay." }') },
      /the viewer would not play the cut: This shots file was made for another replay\./);
    await fails({ dist: fakeBuild('throws', 'setTimeout(() => { throw new Error("the map fell over"); }, 50)') }, /the viewer failed while the cut was being recorded: the map fell over/);
    await fails({ dist: fakeBuild('blank', ''), loadMs: 400 }, /the viewer did not load the replay and the cut within 0\.4 s/);
    await fails({ dist: fakeBuild('stuck', 'window.__cut = { done: false, shot: 0, ms: 0, total: 2000, ready: true }; window.__cutStart = () => {}'), marginMs: 300 },
      /the cut is 2\.0 s long and had not ended 0\.3 s after that/);
    // Drawn in parts, frame by frame: ffmpeg gives up on what it is given.
    const stepping = fakeBuild('stepping', 'const c = window.__cut = { done: false, shot: 0, ms: 0, total: 2000, ready: true }; window.__arena = { director: { director: { playing: false }, pass(ms) { c.ms += ms; c.done = c.ms >= c.total; }, settle() { return Promise.resolve(false); } } }; window.__cutStart = () => { window.__arena.director.director.playing = true; }');
    const bad = join(dir, 'bad-ffmpeg');
    writeFileSync(bad, '#!/bin/sh\n[ "$1" = -version ] && exit 0\ncat > /dev/null\necho "no encoder for this" >&2\nexit 1\n', { mode: 0o755 });
    await fails({ dist: stepping, fps: 10, parts: 2, ffmpeg: bad }, /ffmpeg could not make the video: no encoder for this/);
    await expect(render({ replay, shots: one, out, fps: 10, parts: 0 })).rejects.toThrow(/--parts must be a whole number from 1 to 16/);
  }, 120_000);
});

describe('the server a cut is recorded from', () => {
  it('gives the build and the cut\'s three files, to this machine, and nothing else', async () => {
    const dist = fakeBuild('site', 'window.__site = 1');
    mkdirSync(join(dist, 'assets'));
    writeFileSync(join(dist, 'assets', 'main.js'), 'export {}');
    writeFileSync(join(dist, 'data.bin'), 'bytes');
    writeFileSync(join(dir, 'secret.txt'), 'the key');
    mkdirSync(join(dir, 'site-private'));
    writeFileSync(join(dir, 'site-private', 'key.txt'), 'the key');
    const files = { replay: new Uint8Array([0x1f, 0x8b, 1, 2]), shots: '{"shots":1}', notes: '{"notes":1}' };
    const server = await serveCut(dist, files), bare = await serveCut(dist, { replay: files.replay, shots: files.shots });
    try {
      const address = server.address() as AddressInfo;
      expect(address.address).toBe('127.0.0.1');
      expect(address.port).not.toBe((bare.address() as AddressInfo).port);
      /** Ask for a path exactly as written: fetch would tidy the dots away. */
      const get = (path: string, method = 'GET', from = server) => new Promise<{ status: number; type: string; body: string }>((ok, fail) => {
        http.request({ host: '127.0.0.1', port: (from.address() as AddressInfo).port, path, method }, (res) => {
          const parts: Buffer[] = [];
          res.on('data', (d) => parts.push(d));
          res.on('end', () => ok({ status: res.statusCode!, type: String(res.headers['content-type'] ?? ''), body: Buffer.concat(parts).toString('latin1') }));
        }).on('error', fail).end();
      });
      expect(await get('/')).toMatchObject({ status: 200, type: 'text/html', body: expect.stringContaining('__site') });
      expect(await get('/index.html?shots=shots.json&record=wait')).toMatchObject({ status: 200, type: 'text/html' });
      expect(await get('/assets/main.js')).toEqual({ status: 200, type: 'text/javascript', body: 'export {}' });
      expect(await get('/data.bin')).toEqual({ status: 200, type: 'application/octet-stream', body: 'bytes' });
      expect(await get('/replay.gz')).toEqual({ status: 200, type: 'application/octet-stream', body: '\x1f\x8b\x01\x02' });
      expect(await get('/shots.json?x=1')).toEqual({ status: 200, type: 'application/json', body: '{"shots":1}' });
      expect(await get('/notes.json')).toEqual({ status: 200, type: 'application/json', body: '{"notes":1}' });
      expect(await get('/notes.json', 'GET', bare)).toMatchObject({ status: 404, body: '' });
      expect(await get('/shots.json', 'HEAD')).toMatchObject({ status: 200, body: '' });
      // Nothing outside the build, however it is asked for; no folders; nothing but reading.
      for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/assets/../../secret.txt', '/../site-private/key.txt', '/..%2fsite-private%2fkey.txt', '//etc/passwd', '/%2fetc%2fpasswd', '/etc/passwd',
        '/assets', '/assets/', '/none.js', '/replay.gz/x', '/constructor', '/__proto__', '/index.html%00.js', '/cut.shots.json'])
        expect(await get(path), path).toEqual({ status: 404, type: '', body: '' });
      expect(await get('/%zz')).toMatchObject({ status: 400 });
      for (const method of ['POST', 'PUT', 'DELETE']) expect(await get('/shots.json', method)).toMatchObject({ status: 405, body: '' });
    } finally { server.close(); bare.close(); }
  });
});
