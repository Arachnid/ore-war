// The commentators' voices in the browser (cut-voice.ts): a voiced cut played with `&voice=<folder>` plays each
// line's clip when the director reaches it, from as far into the line as the cut is, pauses with the cut, follows
// a seek, and keeps silent between lines; the sound button mutes it, and says when the browser refuses sound until
// the page is pressed. A stand-in for Audio records what the page asks of it: no sound is made.
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { replayDigest } from '../src/commentary/digest';
import { LINE_TIMING, titleMs, type ShotsFile } from '../src/commentary/shots';
import { copyViewerDist } from './viewer-build';

const root = join(__dirname, '..');
let server: http.Server, browser: Browser, url: string;
const errors: string[] = [];
const cuts = new Map<string, string>();
const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };

/** Audio, as the page sees it: every clip made, and each thing asked of it, in order. `refuse`: play() is refused
 *  as a browser refuses sound before the page is pressed, until `window.__allow()`. */
const FAKE_AUDIO = `(() => {
  window.__clips = []; window.__log = []; window.__refuse = new URLSearchParams(location.search).get('refuse') === '1';
  window.__allow = () => { window.__refuse = false; };
  class FakeAudio {
    constructor() { this.src = ''; this.preload = ''; this.paused = true; this.muted = false; this.duration = 2; this._t = 0; window.__clips.push(this); }
    get currentTime() { return this._t; }
    set currentTime(v) { this._t = v; }
    get name() { return this.src.split('/').pop(); }
    play() {
      if (window.__refuse) { window.__log.push('refused ' + this.name); const e = new Error('no'); e.name = 'NotAllowedError'; return Promise.reject(e); }
      this.paused = false; window.__log.push('play ' + this.name + ' at ' + this._t.toFixed(2) + (this.muted ? ' muted' : '')); return Promise.resolve();
    }
    pause() { if (!this.paused) window.__log.push('pause ' + this.name); this.paused = true; }
  }
  window.Audio = FakeAudio;
})()`;

let cut: ShotsFile;
/** The hosted match's voices are in; `early`: its cut is out before them (as from the server before 2026-12-16). */
const hosted = { voiced: false, early: false };
/** The cut as it is before its voices are in: the same lines, with no clips. */
const unvoiced = (file: ShotsFile): ShotsFile => ({ ...file, shots: file.shots.map((s) => s.lines ? { ...s, lines: s.lines.map(({ speaker, text }) => ({ speaker, text })) } : s) });
beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arena-voice-')), dist = join(dir, 'dist');
  expect(await main(['run', join(root, 'examples/scripted.json'), '--out', dir, '--ticks', '200'], () => {})).toBe(0);
  const replay = readFileSync(join(dir, 'match-1.replay.gz'));
  cut = { version: 1, replay: await replayDigest(replay), author: 'hand', title: 'Voices', cast: [{ name: 'Jax', voice: 'a' }, { name: 'Ada', voice: 'b' }], shots: [
    { from: 0, to: 99, speed: 20, camera: { fit: 'map' }, narration: '', lines: [{ speaker: 0, text: 'One.', ms: 2000, audio: 's01-l01.mp3' }, { speaker: 1, text: 'Two.', ms: 2000, audio: 's01-l02.mp3' }] },
    { from: 100, to: 100, speed: 0, holdMs: 1500, camera: { fit: 'map' }, narration: 'A quiet still.' },
    { from: 120, to: 160, speed: 20, camera: { fit: 'map' }, narration: '', lines: [{ speaker: 0, text: 'Three.', ms: 2000, audio: 's03-l01.mp3' }] },
  ] };
  cuts.set('voiced.json', JSON.stringify(cut));
  copyViewerDist(dist);
  server = http.createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (path === '/replay.gz') { res.writeHead(200); res.end(replay); return; }
    // A hosted match whose voices are still being recorded until `hosted.voiced` (its cut is then the voiced one).
    if (path === '/api/matches/v1') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'v1', status: 'done', replayUrl: '/replay.gz', commentary: { state: 'done', shotsUrl: hosted.voiced || hosted.early ? '/api/matches/v1/shots' : null, notesUrl: null,
        production: hosted.voiced ? 'done' : 'voicing', voiceUrl: hosted.voiced ? '/api/matches/v1/voice/' : null } }));
      return;
    }
    if (path === '/api/matches/v1/shots') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(hosted.voiced ? cut : unvoiced(cut))); return; }
    const c = /^\/cuts\/(.+)$/.exec(path)?.[1];
    if (c && cuts.has(c)) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(cuts.get(c)); return; }
    const file = resolve(dist, '.' + (path === '/' ? '/index.html' : path));
    if (!file.startsWith(dist + sep) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => { await browser?.close(); server?.close(); });

async function open(query: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(FAKE_AUDIO);
  await page.goto(`${url}?shots=cuts/voiced.json&clock=hand${query}`);
  await page.waitForFunction(() => (window as any).__arena?.director, undefined, { timeout: 30_000 });
  return page;
}
/** Move the cut on by `ms` and let the page draw it. */
const pass = async (page: Page, ms: number) => {
  await page.evaluate((m) => (window as any).__arena.director.pass(m), ms);
  await page.evaluate(() => new Promise<void>((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok()))));
};
const log = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).__log);

describe('voices in the browser', () => {
  it('plays each line as the cut reaches it, pauses and follows a seek, and is quiet between lines', async () => {
    const page = await open('&voice=/clips/');
    expect(await page.textContent('#mute')).toBe('Sound');
    // A page around the viewer's frame can unlock the voices from its own press.
    expect(await page.evaluate(() => typeof (window as any).oreWarPress)).toBe('function');
    // Every clip is asked for ahead, from the folder given.
    expect(await page.evaluate(() => (window as any).__clips.map((c: { src: string }) => c.src))).toEqual(['/clips/s01-l01.mp3', '/clips/s01-l02.mp3', '/clips/s03-l01.mp3']);
    await page.click('#cut-play');
    // The press unlocks every clip: each is played once, silently, and stopped (as Safari asks).
    expect(await log(page)).toEqual(['play s01-l01.mp3 at 0.00 muted', 'play s01-l02.mp3 at 0.00 muted', 'play s03-l01.mp3 at 0.00 muted', 'pause s01-l01.mp3', 'pause s01-l02.mp3', 'pause s03-l01.mp3']);
    await page.evaluate(() => { (window as any).__log.length = 0; });
    await pass(page, titleMs(cut) + LINE_TIMING.leadMs + 500);
    expect(await log(page)).toEqual(['play s01-l01.mp3 at 0.50']);
    // Paused with the cut, and on again from where the cut is; then kept in step as the cut moves on.
    await page.click('#cut-play');
    await pass(page, 0);
    await page.click('#cut-play');
    await pass(page, 0);
    expect((await log(page)).slice(1)).toEqual(['pause s01-l01.mp3', 'play s01-l01.mp3 at 0.50']);
    await page.evaluate(() => { (window as any).__clips[0].currentTime = 0.2; }); // a clip that has fallen behind
    await pass(page, 1000);
    expect(await page.evaluate(() => (window as any).__clips[0].currentTime)).toBeCloseTo(1.5, 1);
    // On to the second line: the first stops.
    await pass(page, 500 + LINE_TIMING.gapMs);
    expect((await log(page)).slice(3)).toEqual(['pause s01-l01.mp3', 'play s01-l02.mp3 at 0.00']);
    // A seek to the still (no lines): quiet. Then to the third shot.
    await page.evaluate(() => { const d = (window as any).__arena.director; d.director.seek(1); d.pass(100); });
    await pass(page, 0);
    expect((await log(page)).slice(5)).toEqual(['pause s01-l02.mp3']);
    await page.evaluate((ms) => { const d = (window as any).__arena.director; d.director.seek(2); d.pass(ms); }, LINE_TIMING.leadMs + 100);
    await pass(page, 0);
    expect((await log(page)).slice(6)).toEqual(['play s03-l01.mp3 at 0.10']);
    // A clip still loading stands still: it is not moved on each frame (which would start its loading over), only
    // once it can play.
    await page.evaluate(() => { const c = (window as any).__clips[2]; c.readyState = 1; c.currentTime = 0.1; });
    await pass(page, 500);
    await pass(page, 300);
    expect(await page.evaluate(() => (window as any).__clips[2].currentTime)).toBe(0.1);
    await page.evaluate(() => { (window as any).__clips[2].readyState = 4; });
    await pass(page, 0);
    expect(await page.evaluate(() => (window as any).__clips[2].currentTime)).toBeCloseTo(0.9, 1);
    // Nor is one served without ranges, which the browser cannot seek in: it would be put back each time.
    await page.evaluate(() => { const c = (window as any).__clips[2]; c.seekable = { length: 0, start: () => 0, end: () => 0 }; c.currentTime = 0.2; });
    await pass(page, 0);
    expect(await page.evaluate(() => (window as any).__clips[2].currentTime)).toBe(0.2);
    // Muted: the clip goes on, silent, so that it stays in step.
    await page.click('#mute');
    expect([await page.textContent('#mute'), await page.evaluate(() => (window as any).__clips[2].muted)]).toEqual(['Muted', true]);
    expect(errors).toEqual([]);
    await page.close();
  });

  it('says when the browser refuses sound, and a press on Mute brings it', async () => {
    const page = await open('&voice=/clips/&refuse=1');
    await page.click('#cut-play');
    await page.evaluate(() => { (window as any).__log.length = 0; }); // the press's unlocking, refused too
    await pass(page, titleMs(cut) + LINE_TIMING.leadMs + 200);
    await page.waitForFunction(() => document.getElementById('mute')!.textContent === 'Press for sound');
    await pass(page, 100);
    expect(await log(page)).toEqual(['refused s01-l01.mp3']); // asked once, not every frame
    await page.evaluate(() => (window as any).__allow());
    await page.click('#mute');
    expect((await log(page)).slice(1)).toEqual([expect.stringMatching(/^play s01-l01\.mp3 at 0\.[23]\d$/)]);
    await pass(page, 0);
    expect(await page.textContent('#mute')).toBe('Sound');
    await page.close();
  });

  it('has no voices without a folder, nor from another site, nor in a recording', async () => {
    for (const q of ['', '&voice=//evil.example/', '&voice=https://evil.example/', '&voice=/clips/&record=1']) {
      const page = await open(q);
      expect(await page.$('#cut-sound'), q).toBeNull();
      expect(await page.evaluate(() => (window as any).__clips.length)).toBe(0);
      await page.close();
    }
  });

  async function hostedPage(query: string): Promise<Page> {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.addInitScript(FAKE_AUDIO);
    await page.clock.install();
    await page.goto(`${url}?match=v1&clock=hand${query}`);
    await page.waitForFunction(() => (window as any).__arena?.ready, undefined, { timeout: 30_000 });
    return page;
  }
  const clips = (page: Page) => page.evaluate(() => (window as any).__clips.map((c: { src: string }) => c.src));
  const VOICED_CLIPS = ['/api/matches/v1/voice/s01-l01.mp3', '/api/matches/v1/voice/s01-l02.mp3', '/api/matches/v1/voice/s03-l01.mp3'];

  it('holds a hosted match\'s cut back until its voices are in, then a small viewer opens on it', async () => {
    Object.assign(hosted, { voiced: false, early: false });
    const page = await hostedPage('&frame=small');
    expect(await page.evaluate(() => (window as any).__arena.director ?? null)).toBeNull();
    await page.clock.runFor(11_000); // still recording: nothing changes
    expect(await page.evaluate(() => (window as any).__arena.director ?? null)).toBeNull();
    hosted.voiced = true;
    await page.clock.runFor(11_000);
    await page.waitForFunction(() => (window as any).__arena.director?.voice, undefined, { timeout: 10_000 });
    expect(await clips(page)).toEqual(VOICED_CLIPS);
    expect(await page.evaluate(() => (window as any).__arena.director.director.playing)).toBe(true);
    await page.close();
  }, 60_000);

  it('offers the voiced cut to a full viewer once its voices are in, leaving the match as it is', async () => {
    Object.assign(hosted, { voiced: false, early: false });
    const page = await hostedPage('');
    expect(await page.locator('#watch-cut').count()).toBe(0);
    hosted.voiced = true;
    await page.clock.runFor(11_000);
    await page.waitForSelector('#watch-cut', { state: 'attached', timeout: 10_000 });
    expect(await page.getAttribute('#watch-cut', 'href')).toContain(`voice=${encodeURIComponent('/api/matches/v1/voice/')}`);
    expect(await page.evaluate(() => (window as any).__arena.director ?? null)).toBeNull();
    await page.close();
  }, 60_000);

  it('swaps a cut that came out before its voices for the voiced one, at the shot it was on', async () => {
    Object.assign(hosted, { voiced: false, early: true });
    const page = await hostedPage('');
    await page.waitForFunction(() => (window as any).__arena?.director, undefined, { timeout: 30_000 });
    // Opened while the voices are being recorded: the cut plays, silent.
    expect(await page.evaluate(() => (window as any).__arena.director.voice)).toBeNull();
    await page.evaluate(() => { const d = (window as any).__arena.director; d.director.seek(2); d.pass(100); });
    hosted.voiced = true;
    await page.clock.runFor(11_000);
    await page.waitForFunction(() => (window as any).__arena.director.voice, undefined, { timeout: 10_000 });
    expect(await clips(page)).toEqual(VOICED_CLIPS);
    const state = await page.evaluate(() => { const s = (window as any).__arena.director.director.state; return { shot: s.shot, playing: s.playing }; });
    expect(state).toEqual({ shot: 2, playing: true });
    // One cut on the page: the silent one's bar is gone.
    expect(await page.locator('#cut-bar').count()).toBe(1);
    await page.close();
  }, 60_000);
});
