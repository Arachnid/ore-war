// Voices: MP3 lengths, voicing a cut (with a stand-in for the speech service), stretching shots to their lines,
// the Cloudflare speech call, and the soundtrack laid by ffmpeg.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { main } from '../src/cli';
import { HARNESS } from '../src/config';
import { cutMs, talkMs, playMs, type Shot, type ShotsFile } from '../src/commentary/shots';
import { cloudflareTts, cues, mp3Ms, soundtrack, soundtrackArgs, stretch, voiceCut, type Tts } from '../src/commentary/voice';

const has = (cmd: string) => { try { execFileSync(cmd, ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } };
const ffmpeg = has('ffmpeg') && has('ffprobe');
/** A tone of so many seconds as MP3, made by ffmpeg. */
const tone = (seconds: number, hz = 440): Uint8Array => new Uint8Array(execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=${seconds}`, '-ac', '2', '-ar', '44100', '-c:a', 'libmp3lame', '-b:a', '128k', '-f', 'mp3', '-'], { maxBuffer: 1 << 24 }));
const probeSeconds = (file: string) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' }));

const SHA = 'ab'.repeat(32);
const cut = (lines: Shot['lines'][], cast = [{ name: 'Jax', voice: 'v-jax' }, { name: 'Ada', voice: 'v-ada' }]): ShotsFile => ({
  version: 1, replay: SHA, author: 'hand', title: '', cast,
  shots: lines.map((l, i) => ({ from: i * 100, to: i * 100 + 99, speed: 100, camera: { fit: 'map' as const }, narration: '', ...(l ? { lines: l } : {}) })),
});

/** A stand-in speech service: a tone as long as a tenth of a second for each character, and a record of what was asked. */
function fakeTts(): Tts & { asked: { text: string; voice: string }[] } {
  const asked: { text: string; voice: string }[] = [];
  return { model: 'fake', asked, speak: async (text, voice) => { asked.push({ text, voice }); return tone(Math.max(0.5, text.length / 10)); } };
}

let dir: string;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'voice-test-')); });

describe.runIf(ffmpeg)('MP3 lengths', () => {
  it('walks the frames of an MP3 to its length, past an ID3 tag', () => {
    for (const s of [0.5, 2, 7.3]) expect(Math.abs(mp3Ms(tone(s)) - s * 1000)).toBeLessThan(60);
    const tagged = new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 20, ...new Array(20).fill(0xff), ...tone(1)]);
    expect(Math.abs(mp3Ms(tagged) - 1000)).toBeLessThan(60);
  });
  it('refuses what is not an MP3', () => {
    expect(() => mp3Ms(new TextEncoder().encode('not audio at all'))).toThrow(/not an MP3/);
  });
});

describe.runIf(ffmpeg)('voicing a cut', () => {
  it('makes a clip for each line with its speaker\'s voice, gives each line its length, and makes nothing twice', async () => {
    const file = cut([[{ speaker: 0, text: '[excited] Off they go!' }, { speaker: 1, text: 'Too early.' }], undefined, [{ speaker: 1, text: 'Told you.' }]]);
    const out = join(dir, 'one'), tts = fakeTts();
    const r = await voiceCut(file, tts, out, { stretch: false });
    expect(tts.asked).toEqual([{ text: '[excited] Off they go!', voice: 'v-jax' }, { text: 'Too early.', voice: 'v-ada' }, { text: 'Told you.', voice: 'v-ada' }]);
    expect({ made: r.made, kept: r.kept, characters: r.characters }).toEqual({ made: 3, kept: 0, characters: 41 });
    expect(readdirSync(out).sort()).toEqual(['s01-l01.mp3', 's01-l02.mp3', 's03-l01.mp3', 'voice.json']);
    const l = r.file.shots[0].lines!;
    expect(l.map((x) => x.audio)).toEqual(['s01-l01.mp3', 's01-l02.mp3']);
    expect(Math.abs(l[0].ms! - 2200)).toBeLessThan(60);
    expect(r.file.shots[1]).toEqual(file.shots[1]);
    // Again, with one line changed: only that one is made again.
    const edited = structuredClone(file);
    edited.shots[2].lines![0].text = 'Told you so.';
    const again = fakeTts(), r2 = await voiceCut(edited, again, out, { stretch: false });
    expect(again.asked).toEqual([{ text: 'Told you so.', voice: 'v-ada' }]);
    expect({ made: r2.made, kept: r2.kept }).toEqual({ made: 1, kept: 2 });
  });

  it('refuses a speaker with no voice', async () => {
    await expect(voiceCut(cut([[{ speaker: 0, text: 'Hi' }]], [{ name: 'Jax' }] as never), fakeTts(), join(dir, 'none'))).rejects.toThrow(/Jax has no voice/);
  });

  it('slows a moving shot to fill the time its lines take, and leaves a still or a long enough shot alone', async () => {
    const s: Shot = { from: 0, to: 99, speed: 100, camera: { fit: 'map' }, narration: '', lines: [{ speaker: 0, text: 'x', ms: 3700 }] };
    // 300 + 3700 + 400 = 4.4 s of talk; 100 ticks over 4.4 s is 22.72 a second, rounded down.
    expect(stretch(s).speed).toBe(22.72);
    expect(playMs(stretch(s))).toBeGreaterThanOrEqual(talkMs(s));
    expect(stretch({ ...s, holdMs: 1400 }).speed).toBe(33.33);
    expect(stretch({ ...s, speed: 0 })).toEqual({ ...s, speed: 0 });
    expect(stretch({ ...s, speed: 10 })).toEqual({ ...s, speed: 10 });
    expect(stretch({ ...s, to: 1 }).speed).toBe(1); // never slower than 1 tick a second
    const r = await voiceCut(cut([[{ speaker: 0, text: 'x'.repeat(30) }]]), fakeTts(), join(dir, 'stretch'));
    expect(r.file.shots[0].speed).toBeLessThan(100);
  });
});

describe('the soundtrack', () => {
  const voiced = (): ShotsFile => cut([[{ speaker: 0, text: 'a', ms: 1000, audio: 'a.mp3' }, { speaker: 1, text: 'b', ms: 500, audio: 'b.mp3' }], [{ speaker: 0, text: 'c', ms: 800, audio: 'c.mp3' }, { speaker: 0, text: 'not voiced' }]]);

  it('puts each voiced line where the cut says it', () => {
    // Shot 1: lines at 300 and 300 + 1000 + 250; it lasts 300 + 1000 + 250 + 500 + 400 = 2450 ms. Shot 2 starts there.
    expect(cues(voiced())).toEqual([{ audio: 'a.mp3', at: 300 }, { audio: 'b.mp3', at: 1550 }, { audio: 'c.mp3', at: 2750 }]);
    const args = soundtrackArgs([{ path: '/x/a.mp3', at: 300 }], 2450, '/x/out.wav');
    expect(args).toContain('anullsrc=r=44100:cl=stereo,atrim=0:2.450[bed];[0:a]aresample=44100,aformat=channel_layouts=stereo,adelay=300|300[c0];[bed][c0]amix=inputs=2:normalize=0:duration=first[out]');
  });

  it.runIf(ffmpeg)('is one track as long as the cut', () => {
    const d = mkdtempSync(join(dir, 'track-'));
    for (const n of ['a', 'b', 'c']) execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=0.5', '-c:a', 'libmp3lame', join(d, `${n}.mp3`)]);
    const file = voiced(), out = join(d, 'track.wav');
    soundtrack(file, d, out);
    expect(Math.abs(probeSeconds(out) - cutMs(file) / 1000)).toBeLessThan(0.05);
    expect(() => soundtrack({ ...file, shots: [{ ...file.shots[0], lines: [{ speaker: 0, text: 'x', audio: 'gone.mp3' }] }] }, d, out)).toThrow(/no audio for a line/);
  });
});

describe('Cloudflare speech', () => {
  const g = { gateway: 'default', accountId: 'acct', token: 'secret-token' };
  it('asks the catalogue model and fetches the audio it links to', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const get = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith('/ai/run')) return new Response(JSON.stringify({ success: true, result: { state: 'Completed', result: { audio: 'https://outputs.example/clip' } } }));
      return new Response(new Uint8Array([1, 2, 3]));
    }) as typeof fetch;
    const bytes = await cloudflareTts(g, undefined, get).speak('[laughs] Hello', 'v-1');
    expect([...bytes]).toEqual([1, 2, 3]);
    expect(calls[0].url).toBe('https://api.cloudflare.com/client/v4/accounts/acct/ai/run');
    expect(JSON.parse(String(calls[0].init!.body))).toEqual({ model: 'elevenlabs/eleven-v3', input: { text: '[laughs] Hello', voice_id: 'v-1', output_format: 'mp3_44100_128' } });
    expect((calls[0].init!.headers as Record<string, string>).authorization).toBe('Bearer secret-token');
    expect(calls[1].url).toBe('https://outputs.example/clip');
  });
  it('says why it failed, and needs an account and a token', async () => {
    const get = (async () => new Response(JSON.stringify({ success: false, errors: [{ message: 'A voice with voice_id x was not found.' }] }), { status: 400 })) as unknown as typeof fetch;
    await expect(cloudflareTts(g, undefined, get).speak('Hi', 'x')).rejects.toThrow('speech failed: A voice with voice_id x was not found.');
    const lost = (async (url: string) => (url.endsWith('/ai/run') ? new Response(JSON.stringify({ success: true, result: { result: { audio: 'https://o/x' } } })) : new Response('', { status: 403 }))) as typeof fetch;
    await expect(cloudflareTts(g, undefined, lost).speak('Hi', 'x')).rejects.toThrow('the audio could not be fetched (HTTP 403)');
    expect(() => cloudflareTts({ gateway: 'default', url: 'http://x' })).toThrow(/CLOUDFLARE_ACCOUNT_ID/);
  });
});

describe.runIf(ffmpeg)('arena voice', () => {
  const VARS = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'AI_GATEWAY_ID', 'AI_GATEWAY_URL'];
  async function run(env: Record<string, string>, ...argv: string[]): Promise<{ code: number; out: string; asked: string[] }> {
    const before = VARS.map((n) => process.env[n]), asked: string[] = [], lines: string[] = [];
    for (const n of VARS) delete process.env[n];
    Object.assign(process.env, env);
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url.endsWith('/ai/run')) { asked.push(JSON.parse(String(init!.body)).input.voice_id); return new Response(JSON.stringify({ success: true, result: { result: { audio: 'https://o/clip' } } })); }
      return new Response(Buffer.from(tone(1)));
    });
    try { const code = await main(argv, (l) => lines.push(l)); return { code, out: lines.join('\n'), asked }; }
    finally { vi.unstubAllGlobals(); VARS.forEach((n, i) => { if (before[i] === undefined) delete process.env[n]; else process.env[n] = before[i]; }); }
  }
  const ENV = { CLOUDFLARE_ACCOUNT_ID: 'acct', CLOUDFLARE_API_TOKEN: 'token-0123456789' };

  it('voices each line with the default cast, and writes the voiced cut beside the clips', async () => {
    const d = mkdtempSync(join(dir, 'cli-')), shots = join(d, 'cut.json'), out = join(d, 'voices');
    const file = cut([[{ speaker: 0, text: 'Off we go.' }, { speaker: 1, text: 'Steady.' }]]);
    delete file.cast;
    writeFileSync(shots, JSON.stringify(file));
    const r = await run(ENV, 'voice', shots, '--out', out);
    expect(r.code, r.out).toBe(0);
    expect(r.asked).toEqual(HARNESS.commentary.cast.map((c) => c.voice));
    expect(r.out).toContain('voice: 2 clip(s) made, 0 kept, 17 characters');
    const voiced = JSON.parse(readFileSync(join(out, 'shots.json'), 'utf8'));
    expect(voiced.shots[0].lines.map((l: { audio: string }) => l.audio)).toEqual(['s01-l01.mp3', 's01-l02.mp3']);
  });

  it('says what is missing', async () => {
    const d = mkdtempSync(join(dir, 'cli-')), shots = join(d, 'cut.json'), cast = join(d, 'cast.json');
    expect((await run(ENV, 'voice', shots)).out).toMatch(/^usage: arena voice/);
    expect((await run(ENV, 'voice', shots, '--out', d)).out).toBe(`no such shots file: ${shots}`);
    writeFileSync(shots, JSON.stringify(cut([undefined])));
    expect((await run(ENV, 'voice', shots, '--out', d)).out).toBe(`${shots}: no shot has lines to speak`);
    writeFileSync(shots, JSON.stringify(cut([[{ speaker: 3, text: 'Hi' }]])));
    expect((await run(ENV, 'voice', shots, '--out', d)).out).toContain('this shots file cannot be voiced:');
    writeFileSync(shots, JSON.stringify(cut([[{ speaker: 0, text: 'Hi' }]])));
    writeFileSync(cast, JSON.stringify([{ name: 'Solo', voice: 'v-solo' }]));
    expect((await run({}, 'voice', shots, '--out', d, '--cast', cast)).out).toContain('set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN');
    const r = await run(ENV, 'voice', shots, '--out', d, '--cast', cast);
    expect(r.asked).toEqual(['v-solo']);
  });
});
