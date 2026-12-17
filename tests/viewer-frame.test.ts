// How the viewer sits on a page (viewer/src/frame.ts), in a real browser: the bar with the site's name linking
// home and the Commentary / Timeline switch; a link to a moment opening on the timeline; the small viewer in a
// page's frame, which asks to be opened, is opened and shrunk by its page, and is sent to a moment; and on a phone,
// the caption and the cut's controls under the map, with nothing wider than the screen.
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { chromium, type Browser, type Frame as PwFrame, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { replayDigest } from '../src/commentary/digest';
import { uprightTurn, type ShotsFile } from '../src/commentary/shots';
import { copyViewerDist } from './viewer-build';

const root = join(__dirname, '..');
let server: http.Server, browser: Browser, url: string;
const errors: string[] = [];
const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff' };
/** A page that holds the small viewer in a frame and notes what it is told, as the match page does. */
const HOST = `<!doctype html><html><body style="margin:0">
<iframe id="v" src="/index.html?replay=/replay.gz&shots=/cut.json&frame=small" style="width:640px;height:360px;border:0"></iframe>
<script>window.__got = []; addEventListener('message', (e) => { if (e.origin === location.origin) window.__got.push(e.data); });
window.tell = (m) => document.getElementById('v').contentWindow.postMessage(m, location.origin);</script></body></html>`;

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arena-frame-')), dist = join(dir, 'dist');
  expect(await main(['run', join(root, 'examples/scripted.json'), '--out', dir, '--ticks', '400'], () => {})).toBe(0);
  const replay = readFileSync(join(dir, 'match-1.replay.gz'));
  const cut: ShotsFile = { version: 1, replay: await replayDigest(replay), author: 'hand', title: '', shots: [
    { from: 0, to: 99, speed: 20, camera: { fit: 'map' }, narration: 'The bases wake.' },
    { from: 200, to: 299, speed: 20, camera: { x: 10, y: 8, zoom: 2 }, narration: 'Out to the ore.' },
  ] };
  copyViewerDist(dist);
  server = http.createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (path === '/replay.gz') { res.writeHead(200); res.end(replay); return; }
    if (path === '/cut.json') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(cut)); return; }
    if (path === '/outro.json') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ...cut, shots: [cut.shots[0], { ...cut.shots[1], outro: { takeaways: [{ faction: 0, text: 'Mine sooner.' }] } }] })); return; }
    if (path === '/titled.json') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ...cut, title: 'A titled cut' })); return; }
    if (path === '/host.html') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(HOST); return; }
    const file = resolve(dist, '.' + path);
    if (!file.startsWith(dist + sep) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => { await browser?.close(); server?.close(); });

async function open(path: string, viewport = { width: 1280, height: 720 }): Promise<Page> {
  const page = await browser.newPage({ viewport });
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url + path);
  return page;
}
/** Wait until the viewer in `p` has settled whether it has a cut. */
/** On a slow CI machine a frame can take seconds: the default second of polling is not enough. */
const SLOW = { timeout: 30_000 };
const ready = (p: Page | PwFrame) => p.waitForFunction(() => (window as any).__arena?.director !== undefined && (window as any).__arena?.frame, undefined, { timeout: 60_000 });
const state = (p: Page | PwFrame) => p.evaluate(() => {
  const a = (window as any).__arena;
  return { mode: a.frame.mode, layout: a.frame.layout, cls: document.body.className, playing: a.director?.director.playing ?? null, tick: a.controller.state.tick };
});

/** Two sides' cards on a small screen: one line each, the first in the top-left corner and the second in the top-right,
 *  with the middle of the map between them clear. */
async function corners(page: Page, cards: string, width: number, tall = 34): Promise<void> {
  const [a, b] = await Promise.all([page.locator(cards).nth(0).boundingBox(), page.locator(cards).nth(1).boundingBox()]);
  const stage = (await page.locator('#stage').boundingBox())!;
  for (const box of [a!, b!]) {
    expect(box.height).toBeLessThan(tall); // one line (unless tapped open)
    expect(box.y - stage.y).toBeLessThan(12); // at the top of the map
  }
  expect(a!.x).toBeLessThan(12);
  expect(b!.x + b!.width).toBeGreaterThan(width - 12);
  expect(a!.x + a!.width).toBeLessThan(width / 2);
  expect(b!.x).toBeGreaterThan(width / 2);
}

describe('viewer, frame', () => {
  it('has a bar whose name links home, and switches between the cut and the timeline', async () => {
    const page = await open('/index.html?replay=/replay.gz&shots=/cut.json&play=1');
    await ready(page);
    expect(await page.locator('#home').getAttribute('href')).toBe('/');
    expect(await page.locator('#brand').getAttribute('href')).toBe('/');
    expect(await page.locator('#home img').getAttribute('alt')).toBe('Ore Wars');
    expect(await page.locator('#shrink').isHidden()).toBe(true); // no page to shrink to
    expect(await state(page)).toMatchObject({ mode: 'commentary', layout: 'full', playing: true });
    expect(await page.locator('#transport').isHidden()).toBe(true);
    expect(await page.locator('#modes [data-mode="commentary"]').getAttribute('aria-pressed')).toBe('true');

    await page.locator('#modes [data-mode="timeline"]').click();
    expect(await state(page)).toMatchObject({ mode: 'timeline', playing: false });
    expect(await page.locator('#transport').isVisible()).toBe(true);
    expect(await page.locator('#cut-caption').isVisible()).toBe(false);

    // Back to the cut from a moment in its second shot: it plays from that shot.
    await page.evaluate(() => (window as any).__arena.controller.goTo(250));
    await page.locator('#modes [data-mode="commentary"]').click();
    await expect.poll(() => page.evaluate(() => (window as any).__arena.director.director.state.shot), SLOW).toBe(1);
    expect(await state(page)).toMatchObject({ mode: 'commentary', playing: true });
    await page.close();
  }, 120_000);

  it('takes the closing card off the map when Full match is chosen at the end of the highlights', async () => {
    const page = await open('/index.html?replay=/replay.gz&shots=/outro.json&play=1');
    await ready(page);
    await page.evaluate(() => { const d = (window as any).__arena.director; d.director.seek(1); d.pass(60_000); });
    await expect.poll(() => page.evaluate(() => (window as any).__arena.director.director.state.done), SLOW).toBe(true);
    await expect.poll(() => page.locator('#cut-outro').isVisible(), SLOW).toBe(true);
    // The card dims the map, not the captions or the controls: they are drawn over it.
    expect(await page.evaluate(() => { const r = document.getElementById('cut-bar')!.getBoundingClientRect(); return !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('#cut-bar'); })).toBe(true);
    expect(await page.evaluate(() => { const z = (id: string) => Number(getComputedStyle(document.getElementById(id)!).zIndex); return z('cut-caption') > z('cut-outro'); })).toBe(true);
    await page.locator('#modes [data-mode="timeline"]').click();
    expect(await state(page)).toMatchObject({ mode: 'timeline', playing: false });
    expect(await page.locator('#cut-outro').isVisible()).toBe(false);
    expect(await page.locator('#transport').isVisible()).toBe(true);
    // And it is back with the highlights.
    await page.locator('#modes [data-mode="commentary"]').click();
    await page.evaluate(() => (window as any).__arena.director.pass(60_000));
    await expect.poll(() => page.locator('#cut-outro').isVisible(), SLOW).toBe(true);
    await page.close();
  }, 120_000);

  it('opens a link to a moment on the timeline, and a match with no cut on the timeline with Commentary off', async () => {
    const page = await open('/index.html?replay=/replay.gz&shots=/cut.json&t=120');
    await ready(page);
    expect(await state(page)).toMatchObject({ mode: 'timeline', playing: false, tick: 120 });
    await page.close();
    const bare = await open('/index.html?replay=/replay.gz');
    await ready(bare);
    expect(await state(bare)).toMatchObject({ mode: 'timeline' });
    expect(await bare.locator('#modes [data-mode="commentary"]').isDisabled()).toBe(true);
    await bare.close();
  }, 120_000);

  it('small on its own (as embedded on another site): names the site, and a press opens the match page', async () => {
    const page = await open('/index.html?replay=/replay.gz&shots=/cut.json&frame=small');
    await ready(page.mainFrame());
    expect(await page.locator('#small-chip').innerText()).toBe('ORE WARS · HIGHLIGHTS');
    await page.locator('#small-hit').click();
    await expect.poll(() => new URL(page.url()).search, SLOW).toBe(''); // the page itself: here /index.html, on the site /m/<id>
    expect(new URL(page.url()).pathname).toBe('/index.html');
    await page.close();
  }, 120_000);

  it('in a page\'s frame: small, asks to be opened, is opened, sent to a moment and shrunk', async () => {
    const page = await open('/host.html');
    const frame = page.frame({ url: /index\.html/ })!;
    await ready(frame);
    await expect.poll(() => page.evaluate(() => (window as any).__got.map((m: any) => m.oreWar)), SLOW).toContain('ready');
    expect(await state(frame)).toMatchObject({ layout: 'small', mode: 'commentary', playing: true });
    expect(await frame.locator('#bar').isHidden()).toBe(true);
    expect(await frame.locator('#small-chip').innerText()).toBe('HIGHLIGHTS');
    // One way to open it: the chip and the press, no second line over the map saying so.
    expect(await frame.locator('#small-hit').innerText()).toBe('HIGHLIGHTS');
    expect(await frame.locator('#modes button').allTextContents()).toEqual(['Highlights', 'Full match']);

    await frame.locator('#small-hit').click();
    await expect.poll(() => page.evaluate(() => (window as any).__got.at(-1)), SLOW).toEqual({ oreWar: 'expand' });
    await page.evaluate(() => (window as any).tell({ oreWar: 'layout', layout: 'full' }));
    await expect.poll(() => state(frame).then((s) => s.layout), SLOW).toBe('full');
    expect(await frame.locator('#shrink').isVisible()).toBe(true);
    expect(await frame.locator('#home').getAttribute('target')).toBe('_top');

    await page.evaluate(() => (window as any).tell({ oreWar: 'goto', tick: 300 }));
    await expect.poll(() => state(frame), SLOW).toMatchObject({ mode: 'timeline', tick: 300, playing: false });
    await frame.locator('#modes [data-mode="commentary"]').click();
    await expect.poll(() => page.evaluate(() => (window as any).__got.at(-1)), SLOW).toEqual({ oreWar: 'mode', mode: 'commentary', cut: true });
    await page.evaluate(() => (window as any).tell({ oreWar: 'mode', mode: 'timeline' }));
    await expect.poll(() => state(frame).then((s) => s.mode), SLOW).toBe('timeline');

    await frame.locator('#shrink').click();
    await expect.poll(() => page.evaluate(() => (window as any).__got.at(-1)), SLOW).toEqual({ oreWar: 'shrink' });
    await frame.locator('#modes [data-mode="timeline"]').click(); // the key goes to the viewer; with nothing selected, Esc shrinks
    await frame.evaluate(() => (window as any).__arena.controller.select(null));
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => (window as any).__got.filter((m: any) => m.oreWar === 'shrink').length), SLOW).toBe(2);
    // In Highlights the cut chooses the bots it follows, so Esc shrinks even with one chosen.
    await frame.locator('#modes [data-mode="commentary"]').click();
    await frame.evaluate(() => { const a = (window as any).__arena; a.controller.select(a.model.units(a.controller.state.tick)[0].id); });
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => (window as any).__got.filter((m: any) => m.oreWar === 'shrink').length), SLOW).toBe(3);
    // Space plays and pauses the cut (not the match under it), and so does a toggle from the page around it.
    const before = (await state(frame)).playing;
    await page.keyboard.press(' ');
    await expect.poll(() => state(frame).then((s) => s.playing), SLOW).toBe(!before);
    expect((await state(frame)).mode).toBe('commentary');
    await page.evaluate(() => (window as any).tell({ oreWar: 'toggle' }));
    await expect.poll(() => state(frame).then((s) => s.playing), SLOW).toBe(before);
    // Junk and other shapes are not heard.
    await page.evaluate(() => { const t = (window as any).tell; t(null); t({ oreWar: 'goto', tick: 'x' }); t({ oreWar: 'layout', layout: 'huge' }); });
    await page.evaluate(() => (window as any).tell({ oreWar: 'layout', layout: 'small' }));
    await expect.poll(() => state(frame).then((s) => s.layout), SLOW).toBe('small');
    await page.close();
  }, 120_000);

  it('small: no score cards; in either size, nothing drawn on the map shows through the title card', async () => {
    for (const size of ['small', 'full']) {
      const page = await open(`/index.html?replay=/replay.gz&shots=/titled.json&frame=${size}&play=1`);
      await ready(page);
      const hud = () => page.locator('#map-hud').evaluate((c) => getComputedStyle(c).visibility);
      // Held on the title card: the map's names and bars are not drawn through it.
      await page.locator('#cut-title').waitFor({ state: 'visible', ...SLOW });
      await page.evaluate(() => (window as any).__arena.director.pause());
      expect(await page.locator('#cut-title').isVisible()).toBe(true);
      expect(await hud(), size).toBe('hidden');
      // In a shot they are back; the score cards are for full screen only.
      await page.evaluate(() => (window as any).__arena.director.director.seek(1));
      await page.locator('#cut-title').waitFor({ state: 'hidden', ...SLOW });
      await expect.poll(hud, SLOW).toBe('visible');
      await expect.poll(() => page.locator('#cut-score').isVisible(), SLOW).toBe(size === 'full');
      if (size === 'small') expect(await page.locator('#cut-caption').isVisible()).toBe(true);
      await page.close();
    }
  }, 120_000);

  it('small: plays, pauses and mutes from its own buttons without opening; full: one Mute for all the sound, kept for next time', async () => {
    const page = await open('/host.html');
    const frame = page.frame({ url: /index\.html/ })!;
    await ready(frame);
    await expect.poll(() => page.evaluate(() => (window as any).__got.map((m: any) => m.oreWar)), SLOW).toContain('ready');
    const sound = () => frame.evaluate(() => { const a = (window as any).__arena; return { on: a.frame.soundOn, game: a.sound.enabled, label: document.getElementById('small-mute')!.getAttribute('aria-label') }; });
    // Muted at first, playing the cut.
    expect(await frame.locator('#small-controls').isVisible()).toBe(true);
    expect(await sound()).toEqual({ on: false, game: false, label: 'Unmute' });
    await expect.poll(() => frame.locator('#small-play').getAttribute('aria-label'), SLOW).toBe('Pause');

    await frame.locator('#small-play').click();
    await expect.poll(() => state(frame).then((s) => s.playing), SLOW).toBe(false);
    await expect.poll(() => frame.locator('#small-play').getAttribute('aria-label'), SLOW).toBe('Play');
    await frame.locator('#small-play').click();
    await expect.poll(() => state(frame).then((s) => s.playing), SLOW).toBe(true);
    await frame.locator('#small-mute').click();
    expect(await sound()).toEqual({ on: true, game: true, label: 'Mute' });
    // None of that asked to be opened.
    expect(await page.evaluate(() => (window as any).__got.filter((m: any) => m.oreWar === 'expand').length)).toBe(0);

    // The timeline plays and pauses too.
    await page.evaluate(() => (window as any).tell({ oreWar: 'mode', mode: 'timeline' }));
    await expect.poll(() => state(frame).then((s) => s.mode), SLOW).toBe('timeline');
    await frame.evaluate(() => (window as any).__arena.controller.pause());
    const moving = () => frame.evaluate(() => (window as any).__arena.controller.state.playing);
    await frame.locator('#small-play').click();
    await expect.poll(moving, SLOW).toBe(true);
    await frame.locator('#small-play').click();
    await expect.poll(moving, SLOW).toBe(false);

    // Full screen: the bar's Mute stands for the game's and the commentators' sound; their own buttons go.
    await page.evaluate(() => (window as any).tell({ oreWar: 'layout', layout: 'full' }));
    await expect.poll(() => state(frame).then((s) => s.layout), SLOW).toBe('full');
    expect(await frame.locator('#small-controls').isHidden()).toBe(true);
    expect(await frame.locator('#mute').isVisible()).toBe(true);
    expect(await frame.locator('#sound').isHidden()).toBe(true);
    expect(await frame.evaluate(() => (window as any).__arena.frame.soundOn)).toBe(true); // as chosen on the small one
    expect(await frame.locator('#mute').textContent()).toBe('Sound');
    await frame.locator('#mute').click();
    expect(await frame.evaluate(() => [(window as any).__arena.frame.soundOn, (window as any).__arena.sound.enabled, localStorage.getItem('orewar.sound')])).toEqual([false, false, 'off']);
    expect(await frame.locator('#mute').textContent()).toBe('Muted');
    expect(await frame.locator('#mute').getAttribute('aria-pressed')).toBe('true');
    // Small again: silent; full again: as last chosen.
    await page.evaluate(() => (window as any).tell({ oreWar: 'layout', layout: 'small' }));
    await expect.poll(() => state(frame).then((s) => s.layout), SLOW).toBe('small');
    expect((await sound()).on).toBe(false);
    await page.evaluate(() => (window as any).tell({ oreWar: 'layout', layout: 'full' }));
    await expect.poll(() => state(frame).then((s) => s.layout), SLOW).toBe('full');
    expect((await sound()).on).toBe(false);
    await frame.locator('#mute').click();
    expect((await sound()).on).toBe(true);
    await page.close();
  }, 120_000);

  it('on a phone, puts a one-line score in the map\'s top corners and the quotes, caption and controls under it, with nothing wider than the screen', async () => {
    const page = await open('/index.html?replay=/replay.gz&shots=/cut.json&play=1', { width: 390, height: 844 });
    await ready(page);
    await page.waitForFunction(() => !document.getElementById('cut-caption')!.hidden, undefined, { timeout: 30_000 });
    expect(await page.evaluate(() => [document.body.classList.contains('stacked'), ...['cut-caption', 'cut-bar', 'cut-quote', 'cut-score'].map((id) => document.getElementById(id)!.parentElement!.id)])).toEqual([true, 'below', 'below', 'below', 'stage']);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await expect.poll(() => page.locator('#cut-score').isVisible(), SLOW).toBe(true);
    await corners(page, '#cut-score .side', 390);
    const stage = await page.locator('#stage').boundingBox(), caption = await page.locator('#cut-caption').boundingBox();
    expect(caption!.y).toBeGreaterThanOrEqual(stage!.y + stage!.height - 1);
    // Held upright, the map takes the height, and the cut turns a wide map a quarter so that it runs up the screen.
    expect(stage!.height).toBeGreaterThan(stage!.width);
    expect(stage!.height + (await page.locator('#below').boundingBox())!.height).toBeLessThanOrEqual(844);
    const turn = uprightTurn(stage!, await page.evaluate(() => (window as any).__arena.model.map));
    await expect.poll(() => page.evaluate(() => Math.abs((window as any).__arena.controller.state.camera.yaw)), SLOW).toBe(turn);
    await page.screenshot({ path: join(root, 'out/viewer-frame-phone.png') });
    // On the timeline they go back over the map (hidden there).
    await page.locator('#modes [data-mode="timeline"]').click();
    expect(await page.evaluate(() => [document.body.classList.contains('stacked'), document.getElementById('cut-caption')!.parentElement!.id, document.getElementById('cut-score')!.parentElement!.id])).toEqual([false, 'stage', 'stage']);
    await page.close();
  }, 120_000);

  it('in a short narrow window, keeps the caption and the cut\'s controls on the screen: the map gives up the height', async () => {
    for (const [width, height] of [[600, 520], [360, 520], [390, 844]]) {
      const page = await open('/index.html?replay=/replay.gz&shots=/cut.json&play=1', { width, height });
      await ready(page);
      await page.waitForFunction(() => !document.getElementById('cut-caption')!.hidden, undefined, { timeout: 30_000 });
      expect(await page.evaluate(() => document.body.classList.contains('stacked'))).toBe(true);
      const bar = (await page.locator('#cut-bar').boundingBox())!, caption = (await page.locator('#cut-caption').boundingBox())!;
      expect(bar.y + bar.height, `${width}x${height}`).toBeLessThanOrEqual(height);
      expect(caption.y + caption.height, `${width}x${height}`).toBeLessThanOrEqual(bar.y);
      expect(await page.evaluate(() => document.documentElement.scrollHeight), `${width}x${height}`).toBeLessThanOrEqual(height);
      await page.close();
    }
  }, 120_000);

  it('on a phone, a tap opens the one-line cards and score to a second line with the other numbers, and another tap shuts them', async () => {
    const page = await open('/index.html?replay=/replay.gz&shots=/cut.json&play=1', { width: 390, height: 844 });
    await ready(page);
    await expect.poll(() => page.locator('#cut-score').isVisible(), SLOW).toBe(true);
    await page.evaluate(() => (window as any).__arena.director.pause());
    /** The stats shown in the first card, by line: the name's line first. */
    const lines = (card: string) => page.locator(card).first().evaluate((c) => {
      const top = c.querySelector('.name')!.getBoundingClientRect().top, rows: Record<string, string[]> = {};
      for (const s of c.querySelectorAll('.stat')) {
        const r = s.getBoundingClientRect();
        if (!r.width) continue;
        (rows[r.top - top < 8 ? 'first' : 'second'] ??= []).push(s.getAttribute('data-stat')!);
      }
      return rows;
    });
    const where = (card: string) => page.locator(card).first().evaluate((c) => [...c.querySelectorAll('[data-stat="bots"], [data-stat="kills"]')].filter((s) => s.getBoundingClientRect().width).map((s) => Math.round(s.getBoundingClientRect().left)));
    const height = async (sel: string) => (await page.locator(sel).first().boundingBox())!.height;
    /** The right edges of the first card's two lines of stats: the second lines up under the first. */
    const rights = (card: string) => page.locator(card).first().evaluate((c) => ['kills', 'destroyed'].map((k) => Math.round([...c.querySelectorAll(`[data-stat="${k}"]`)].find((s) => s.getBoundingClientRect().width)!.getBoundingClientRect().right)));
    expect(await lines('#cut-score .side')).toEqual({ first: ['bots', 'kills'] });
    const one = await height('#cut-score .side'), kept = await where('#cut-score .side');
    await page.locator('#cut-score .side').first().click();
    expect(await lines('#cut-score .side')).toEqual({ first: ['bots', 'kills'], second: ['ore', 'crystal', 'destroyed'] });
    expect(await where('#cut-score .side')).toEqual(kept); // bots and kills stay where they were
    { const [a, b] = await rights('#cut-score .side'); expect(Math.abs(a - b)).toBeLessThan(3); }
    const two = await height('#cut-score .side');
    expect(two).toBeGreaterThan(one * 1.5);
    expect(two).toBeLessThan(one * 2.6); // two lines, not more
    await corners(page, '#cut-score .side', 390, 60);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: join(root, 'out/viewer-frame-phone-open.png') });
    await page.locator('#cut-score .side').nth(1).click();
    expect(await lines('#cut-score .side')).toEqual({ first: ['bots', 'kills'] });

    // The timeline's cards likewise; a tap opens them rather than flying to the side's base.
    await page.locator('#modes [data-mode="timeline"]').click();
    const camera = await page.evaluate(() => JSON.stringify((window as any).__arena.controller.state.camera));
    await expect.poll(() => lines('#factions .faction'), SLOW).toEqual({ first: ['bots', 'kills'] });
    const keptCard = await where('#factions .faction');
    await page.locator('#factions .faction').first().click();
    await expect.poll(() => lines('#factions .faction'), SLOW).toEqual({ first: ['bots', 'kills'], second: ['ore', 'crystal', 'destroyed'] });
    expect(await where('#factions .faction')).toEqual(keptCard);
    { const [a, b] = await rights('#factions .faction'); expect(Math.abs(a - b)).toBeLessThan(3); }
    expect(await height('#factions .faction')).toBeGreaterThan(34);
    expect(await page.evaluate(() => JSON.stringify((window as any).__arena.controller.state.camera))).toBe(camera);
    await page.screenshot({ path: join(root, 'out/viewer-frame-phone-cards-open.png') });
    await page.locator('#factions .faction').first().click();
    await expect.poll(() => lines('#factions .faction'), SLOW).toEqual({ first: ['bots', 'kills'] });
    await page.close();
  }, 120_000);

  it('puts the result banner under the faction cards, not over them', async () => {
    for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) {
      const page = await open('/index.html?replay=/replay.gz&t=99999', viewport);
      await ready(page);
      await page.waitForFunction(() => /^Match over: /.test(document.getElementById('banner')!.innerText), undefined, SLOW);
      const banner = (await page.locator('#banner').boundingBox())!;
      const cards = await page.locator('#factions .faction').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().bottom));
      expect(banner.y, `${viewport.width}`).toBeGreaterThanOrEqual(Math.max(...cards));
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      await page.close();
    }
  }, 120_000);

  it('on the timeline, the explorer\'s panels are drawers over the map: the unit panel with a unit, Feed and ? on asking', async () => {
    for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
      const page = await open('/index.html?replay=/replay.gz&t=200', viewport);
      await ready(page);
      expect(await page.locator('#overlay #top').isVisible()).toBe(true);
      expect(await page.locator('#hud').isVisible()).toBe(false);
      expect(await page.locator('#panel').isVisible()).toBe(false);
      expect(await page.locator('#feed').isVisible()).toBe(false);
      await page.locator('#feed-toggle').click();
      await expect.poll(() => page.locator('#feed li').count(), SLOW).toBeGreaterThan(0);
      expect(await page.locator('#feed-toggle').getAttribute('aria-pressed')).toBe('true');
      await page.locator('#feed-toggle').click();
      expect(await page.locator('#feed').isVisible()).toBe(false);
      await page.locator('#help-toggle').click();
      await expect.poll(() => page.locator('#panel').innerText(), SLOW).toContain('Click a unit to inspect it.');
      await page.locator('#help-toggle').click();
      expect(await page.locator('#panel').isVisible()).toBe(false);
      await page.evaluate(() => { const a = (window as any).__arena; a.controller.select(a.model.units(200).find((u: any) => u.kind === 'bot').id); });
      await expect.poll(() => page.locator('#panel').isVisible(), SLOW).toBe(true);
      expect(await page.locator('#minimap').isVisible()).toBe(viewport.width > 700);
      // A card is one line, its base's hit points, and its agent's budget left (a replay that records budgets).
      if (viewport.width <= 700) {
        expect(await page.locator('#factions > .faction > .row.budget').count()).toBe(await page.locator('#factions > .faction').count());
        await corners(page, '#factions .faction', viewport.width, 58);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      await page.screenshot({ path: join(root, `out/viewer-frame-timeline-${viewport.width}.png`) });
      await page.evaluate(() => (window as any).__arena.controller.select(null));
      await expect.poll(() => page.locator('#panel').isVisible(), SLOW).toBe(false);
      await page.close();
    }
  }, 120_000);

  it('keeps the timeline\'s controls to one row on a desktop, and the tick counter whole on a phone; speed and view are one list each', async () => {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      const page = await open('/index.html?replay=/replay.gz&t=200', viewport);
      await ready(page);
      const tick = await page.locator('#tick').evaluate((e) => ({ text: e.textContent, whole: e.scrollWidth <= e.clientWidth, box: e.getBoundingClientRect().right }));
      expect(tick.text).toMatch(/^\d+ \/ \d+$/);
      expect(tick.whole, `${viewport.width}`).toBe(true);
      expect(tick.box).toBeLessThanOrEqual(viewport.width);
      // Every control but the timeline itself (a row of its own) on one line, on a desktop.
      const middles = await page.$$eval('#transport > :not(#timeline)', (els) => els.filter((e) => (e as HTMLElement).offsetParent).map((e) => { const r = e.getBoundingClientRect(); return r.top + r.height / 2; }));
      const rows = middles.filter((m, i) => middles.findIndex((n) => Math.abs(n - m) < 8) === i).length;
      if (viewport.width > 700) expect(rows).toBe(1);
      await page.selectOption('#speed', '4');
      expect(await page.evaluate(() => (window as any).__arena.controller.state.speed)).toBe(4);
      await page.evaluate(() => (window as any).__arena.controller.setSpeed(0.5));
      await expect.poll(() => page.locator('#speed').inputValue(), SLOW).toBe('0.5');
      await page.selectOption('#view', '1');
      expect(await page.evaluate(() => (window as any).__arena.controller.state.view)).toBe(1);
      await page.keyboard.press('v'); // the list let the key go: it steps on to the next view
      await expect.poll(() => page.locator('#view').inputValue(), SLOW).toBe('2');
      await page.screenshot({ path: join(root, `out/viewer-frame-transport-${viewport.width}.png`) });
      await page.close();
    }
  }, 120_000);

  it('logs no errors', () => { expect(errors).toEqual([]); });
});
