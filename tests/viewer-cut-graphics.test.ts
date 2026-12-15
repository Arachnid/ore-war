// A cut's broadcast graphics in the built viewer in a real browser: the scoreboard follows the tick on screen and
// goes when a shot says so, a faction card and a quote card show the faction's name, colour and model and the
// quote as text (never as HTML), a callout sits over its unit as the camera moves, and a spoken line is captioned
// with its speaker's name. The cut's clock is in hand (`clock=hand`), so nothing depends on the machine's speed.
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { replayDigest } from '../src/commentary/digest';
import type { ShotsFile } from '../src/commentary/shots';
import { parseReplay } from '../src/replay/reader';
import { copyViewerDist } from './viewer-build';
import { quoteByline } from '../src/commentary/cards';

const root = join(__dirname, '..');
const HOSTILE = '<img src=x onerror="window.__pwned=1">';
let server: http.Server, browser: Browser, page: Page, url: string, mover: number;
const errors: string[] = [];
const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arena-cut-graphics-')), dist = join(dir, 'dist');
  expect(await main(['run', join(root, 'examples/scripted.json'), '--out', dir, '--ticks', '600'], () => {})).toBe(0);
  const bytes = readFileSync(join(dir, 'match-1.replay.gz')), replay = parseReplay(bytes), digest = await replayDigest(bytes);
  // A red bot that moves between ticks 300 and 340.
  const at = (t: number, id: number) => replay.ticks[t].units.find((u) => u[0] === id);
  mover = replay.ticks[300].units.find((u) => u[2] === 0 && !u[1] && at(340, u[0]) && (at(340, u[0])![3] !== u[3] || at(340, u[0])![4] !== u[4]))![0];
  const cut: ShotsFile = { version: 1, replay: digest, author: 'hand', title: '', cast: [{ name: 'Jax', colour: '#ffd23f' }, { name: HOSTILE }], shots: [
    { from: 300, to: 340, speed: 10, camera: { follow: mover, zoom: 2 }, narration: '', card: { faction: 1 },
      quote: { faction: 1, text: HOSTILE, source: 'wake-up at tick 0' }, callouts: [{ unit: mover, text: 'this one' }, { cell: { x: 2, y: 3 }, text: HOSTILE }],
      lines: [{ speaker: 1, text: '[laughs] Look at it go.', ms: 1500 }] },
    { from: 100, to: 100, speed: 0, holdMs: 3000, camera: { fit: 'map' }, narration: 'No scoreboard here.', hud: false },
  ] };
  copyViewerDist(dist);
  server = http.createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (path === '/replay.gz') { res.writeHead(200); res.end(bytes); return; }
    if (path === '/cut.json') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(cut)); return; }
    const file = resolve(dist, '.' + (path === '/' ? '/index.html' : path));
    if (!file.startsWith(dist + sep) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
}, 120_000);
afterAll(async () => { await browser?.close(); server?.close(); });

const arena = <T>(f: string): Promise<T> => page.evaluate(`(() => { const a = window.__arena, d = a.director; return ${f}; })()`) as Promise<T>;
const frames = () => page.evaluate(() => new Promise<void>((ok) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => ok())))));
const text = (sel: string) => page.evaluate((s) => { const e = document.querySelector(s) as HTMLElement | null; return e && !e.hidden ? e.textContent : null; }, sel);

describe('viewer: a cut\'s graphics', () => {
  it('shows the scoreboard, the cards, the callouts and the speaker, and takes them down', async () => {
    await page.goto(`${url}?shots=cut.json&record=wait&clock=hand`);
    await page.waitForFunction('window.__cut && (window.__cut.ready || window.__cut.error)', undefined, { timeout: 60_000 });
    expect(await page.evaluate('window.__cut.error || ""')).toBe('');
    await page.evaluate('window.__cutStart()');
    await page.waitForFunction('window.__arena.director.director.playing', undefined, { timeout: 30_000 });
    await arena('d.pass(1000)');
    await frames();

    // The scoreboard: one side a faction, with the numbers of the tick on screen.
    const tick = await arena<number>('d.director.state.tick');
    const standing = await arena<{ name: string; baseHp: number; ore: number; crystal: number; bots: number; kills: number; destroyed: number; taken: number }[]>(`a.model.standing(${tick})`);
    // Each stat an icon and its number, labelled; the base's health is the bar alone.
    const sides = await page.$$eval('#cut-score .side', (els) => els.map((e) => ({ name: e.querySelector('.name')!.textContent, stats: [...e.querySelectorAll('.stats .stat')].map((s) => s.getAttribute('aria-label')), icons: e.querySelectorAll('.stats svg').length })));
    expect(sides).toEqual(standing.map((f) => {
      const stats = [`ore ${f.ore}`, `crystal ${f.crystal}`, `bots ${f.bots}`, `kills ${f.kills}`, `ore value destroyed ${f.destroyed}`, ...(f.taken ? [`bots taken over ${f.taken}`] : [])];
      return { name: f.name, stats, icons: stats.length };
    }));
    expect(await page.locator('#cut-score').isVisible()).toBe(true);

    // The faction card and the quote card: blue's name, model and colour; the quote as text.
    const blue = (await arena<{ name: string; model: string }[]>('a.model.factions'))[1];
    expect(await text('#cut-lower .name')).toBe(blue.name);
    expect(await text('#cut-quote blockquote')).toBe(`“${HOSTILE}”`);
    expect(await text('#cut-quote .from')).toBe(quoteByline(blue.name, blue.model, 'first wake-up').join(' · '));
    expect(await page.evaluate(() => (window as any).__pwned)).toBeUndefined();
    expect(await page.locator('#cut-quote img, #cut-callouts img, #cut-caption img').count()).toBe(0);

    // The caption: the line said, without its direction, after its speaker's name.
    expect(await text('#cut-caption')).toBe(`${HOSTILE}Look at it go.`);
    expect(await text('#cut-caption .who')).toBe(HOSTILE);

    // The callout on the unit sits over it while the camera follows it along.
    const over = async () => {
      const box = (await page.locator('#cut-callouts .call').first().boundingBox())!;
      const unit = await arena<{ x: number; y: number }>(`(() => { const t = d.director.state.time, k = Math.floor(t), u = a.model.unit(k, ${mover}); return a.scene.screenOf(u.x, u.y); })()`);
      return { dx: Math.abs(box.x + box.width / 2 - unit.x), below: unit.y - (box.y + box.height) };
    };
    for (const ms of [0, 1500]) {
      await arena(`d.pass(${ms})`);
      await frames();
      const o = await over();
      expect(o.dx).toBeLessThan(40);
      expect(o.below).toBeGreaterThan(10);
      expect(o.below).toBeLessThan(60);
    }
    expect(await page.$$eval('#cut-callouts .call', (els) => els.map((e) => e.textContent))).toEqual(['this one', HOSTILE]);
    // The unit with the banner has no name tag on the ground meanwhile; others nearby keep theirs.
    expect(await arena(`a.scene.bannered.has(${mover})`)).toBe(true);
    expect(await arena<number[]>('a.scene.tagged')).not.toContain(mover);
    expect((await arena<number[]>('a.scene.tagged')).length).toBeGreaterThan(0);

    // Shot 2: no scoreboard, no cards, no callouts, and no words (the cut has a script and this shot is silent).
    await arena('d.director.seek(1)');
    await frames();
    expect(await page.locator('#cut-score').isVisible()).toBe(false);
    expect(await page.locator('#cut-lower').isVisible()).toBe(false);
    expect(await page.locator('#cut-quote').isVisible()).toBe(false);
    expect(await page.locator('#cut-callouts .call').count()).toBe(0);
    expect(await arena<number>('a.scene.bannered.size')).toBe(0);
    expect(await text('#cut-caption')).toBeNull(); // a silent shot of a scripted cut: its narration is not put up
    expect(errors).toEqual([]);
  }, 120_000);
});
