// Drives the agent panel in a real browser, on a match played by scripted "models" (tests/fixtures/agent-match.ts).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HOSTILE, agentMatch } from './fixtures/agent-match';
import { copyViewerDist } from './viewer-build';

const root = join(__dirname, '..');
let server: http.Server, browser: Browser, page: Page, url: string;
const errors: string[] = [];
const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arena-agents-'));
  const replay = join(dir, 'agents.replay.gz'), dist = join(dir, 'dist');
  writeFileSync(replay, await agentMatch(400));
  // Built into a folder of its own: other viewer tests build viewer/dist at the same time.
  copyViewerDist(dist);
  server = http.createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (path === '/replay.gz') { res.writeHead(200); res.end(readFileSync(replay)); return; }
    const file = resolve(dist, '.' + (path === '/' ? '/index.html' : path));
    if (!file.startsWith(dist + sep) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url + '?agent=0');
  await page.waitForFunction(() => (window as any).__arena?.ready === true);
}, 180_000);

afterAll(async () => { await browser?.close(); server?.close(); });

const scrub = (t: number) => page.locator('#scrub').evaluate((el: HTMLInputElement, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }, t);
const cards = () => page.locator('#agents details.wake').evaluateAll((els) => els.map((e) => Number((e as HTMLElement).dataset.tick)));
// The viewer names the model sides as the pages do: by their models (tidied ids, with no players list here).
const RED = 'Claude Opus 5 5', BLUE = 'Local Model'; // amber, the one scripted side, is "Scripted"
const selectedTab = () => page.locator('#agents .tabs [aria-selected="true"]').innerText();

describe('agent panel', () => {
  it('opens from the link on the first faction, at its first wake-up, opened', async () => {
    expect(await page.locator('#agents').isVisible()).toBe(true);
    await expect.poll(selectedTab, { timeout: 30_000 }).toBe(RED); // the panel follows on the map's next frame
    expect(await cards()).toEqual([0]);
    const latest = page.locator('#agents details.wake').first();
    expect(await latest.getAttribute('open')).not.toBeNull();
    const text = await latest.innerText();
    expect(text).toContain('Plan 0: check designs');
    expect(text).toContain('build miner');
    expect(text).toContain(`To ${BLUE}`);
    expect(text).toMatch(/notes changed/i);
    expect(text).not.toMatch(/read at tick/); // a card says nothing of what happens later
  });

  it('follows the scrub bar: later wake-ups appear, newest first, and leave again', async () => {
    await scrub(250);
    await page.waitForFunction(() => document.querySelectorAll('#agents details.wake').length === 3);
    expect(await cards()).toEqual([200, 100, 0]);
    expect(await page.locator('#agents .sum').innerText()).toMatch(/3 wake-ups so far · 12 model calls/);
    expect(await page.locator('#agents details.wake').first().innerText()).toContain('Plan 2');
    await scrub(120);
    await page.waitForFunction(() => document.querySelectorAll('#agents details.wake').length === 2);
    expect(await cards()).toEqual([100, 0]);
    await scrub(250);
    await page.waitForFunction(() => document.querySelectorAll('#agents details.wake').length === 3);
  });

  it('puts what the models wrote on the page as text, never as HTML', async () => {
    const panel = await page.locator('#agents').innerText();
    expect(panel).toContain(HOSTILE);
    expect(await page.evaluate(() => (window as any).__pwned)).toBeUndefined();
    expect(await page.locator('#agents img[src="x"], #agents b:text("bold")').count()).toBe(0);
  });

  it('expands a tool call and the report with its image', async () => {
    const card = page.locator('#agents details.wake[data-tick="200"]');
    await card.locator('details.call', { hasText: 'list_designs' }).locator('summary').click();
    expect(await card.locator('details.call[open] pre.result').innerText()).toContain('miner');
    await card.locator('details.report > summary').click();
    expect(await card.locator('details.report img').getAttribute('src')).toMatch(/^data:image\/png;base64,/);
    expect(await card.locator('details.report pre').innerText()).toMatch(/tick 200/i);
  });

  it('switches factions: a lost wake-up says why, and the scripted agent shows its tool log', async () => {
    await page.locator('#agents .tabs button', { hasText: BLUE }).click();
    await expect.poll(selectedTab, { timeout: 30_000 }).toBe(BLUE); // the panel follows on the map's next frame
    expect(await cards()).toEqual([200, 100, 0]);
    expect(await page.locator('#agents details.wake').first().innerText()).toMatch(/Lost wake-up: model call failed: endpoint answered 503/);
    expect(await page.locator('#agents .sum').innerText()).toMatch(/no price known/);
    await page.locator('#agents .tabs button', { hasText: 'Scripted' }).click();
    await expect.poll(selectedTab, { timeout: 30_000 }).toBe('Scripted');
    const amber = await page.locator('#agents details.wake').first().innerText();
    expect(amber).toContain('queue_build');
    expect(await page.locator('#agents .sum').innerText()).toMatch(/no model calls/);
  });

  it('lists every direct message, and a message leads to the wake-up that sent it', async () => {
    await page.locator('#agents .tabs button', { hasText: 'Messages' }).click();
    await expect.poll(selectedTab, { timeout: 30_000 }).toBe('Messages');
    const expected = await page.evaluate(() => (window as any).__arena.feed.dmsUpTo(250).length);
    expect(await page.locator('#agents .dm-row').count()).toBe(expected);
    const first = page.locator('#agents .dm-row').first();
    expect(await first.innerText()).toMatch(/tick 200[\s\S]*→/);
    expect(await page.locator('#agents .dm-row', { hasText: 'From red at wake 1' }).innerText()).toMatch(/read at tick 300|not read yet/);
    await page.locator('#agents .dm-row', { hasText: 'From red at wake 1' }).locator('button.link').click();
    await expect.poll(selectedTab, { timeout: 30_000 }).toBe(RED); // the panel follows on the map's next frame
    expect(await page.evaluate(() => (window as any).__arena.controller.state.tick)).toBe(100);
    expect(await cards()).toEqual([100, 0]);
  });

  it('can be driven through the controller', async () => {
    await page.evaluate(() => (window as any).__arena.controller.showAgent(1, 300));
    await page.waitForFunction(() => document.querySelectorAll('#agents details.wake').length === 4);
    await expect.poll(selectedTab, { timeout: 30_000 }).toBe(BLUE); // the panel follows on the map's next frame
    const card = page.locator('#agents details.wake[data-tick="300"]');
    expect(await card.getAttribute('open')).not.toBeNull();
    const text = await card.innerText();
    expect(text).toContain('From red');
    expect(text).toMatch(/\(sent at tick 100\)[\s\S]*\(sent at tick 200\)/);
    expect(await page.evaluate(() => document.getElementById('stage')!.scrollTop)).toBe(0); // the page itself did not scroll
    expect(await page.locator('#agents .tabs').isVisible()).toBe(true);
    mkdirSync(join(root, 'out'), { recursive: true });
    await page.screenshot({ path: join(root, 'out/viewer-agents.png') });
  });

  it('the a key and the close button hide it, the Agents button shows it', async () => {
    await page.locator('#map').click({ position: { x: 20, y: 20 } });
    // The panel follows the controller on the map's next frame: wait for it.
    await page.keyboard.press('a');
    await page.locator('#agents').waitFor({ state: 'hidden' });
    await page.locator('#agents-toggle').click();
    await page.locator('#agents').waitFor({ state: 'visible' });
    await page.locator('#agents .close').click();
    await page.locator('#agents').waitFor({ state: 'hidden' });
  });

  it('shows each direct message as a bubble over its sender\'s base while it is new, as text', async () => {
    const bubbles = () => page.evaluate(() => (window as any).__arena.bubbles.current() as { from: number; to: number; tick: number; text: string }[]);
    await page.evaluate(() => { const a = (window as any).__arena; a.controller.pause(); a.controller.goTo(5); });
    await expect.poll(async () => (await bubbles()).length, { timeout: 30_000 }).toBeGreaterThan(0);
    const up = await bubbles();
    expect(up.every((b) => b.tick <= 5)).toBe(true);
    await expect.poll(() => page.locator('#bubbles .bubble').count()).toBe(up.length);
    const first = page.locator('#bubbles .bubble', { hasText: `${RED} to ${BLUE}` }).first();
    expect(await first.innerText()).toContain('<img src=x');
    expect(await page.locator('#bubbles img').count()).toBe(0);
    expect(await page.evaluate(() => (window as any).__pwned)).toBeUndefined();
    // Over red's base: the bubble's tail is just above where the base is drawn.
    const base = await page.evaluate(() => { const a = (window as any).__arena, b = a.model.units(a.controller.state.tick).find((u: any) => u.kind === 'base' && u.faction === 0); return a.scene.screenOf(b.x, b.y); });
    const box = (await first.boundingBox())!;
    expect(Math.abs(box.x + box.width / 2 - base.x)).toBeLessThan(2);
    expect(box.y + box.height).toBeLessThan(base.y);
    await page.screenshot({ path: process.env.BUBBLE_SHOT ?? '/dev/null' }).catch(() => {});
    // Long after, it is gone.
    await page.evaluate(() => (window as any).__arena.controller.goTo(90));
    await expect.poll(() => page.locator('#bubbles .bubble').count()).toBe(0);
  });

  it('logs no errors', () => { expect(errors).toEqual([]); });
});
