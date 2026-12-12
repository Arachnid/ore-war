// Drives the built viewer in a real browser.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { main, serveViewer } from '../src/cli';

const root = join(__dirname, '..');
let server: Server, browser: Browser, page: Page, url: string;
const errors: string[] = [];

beforeAll(async () => {
  const out = mkdtempSync(join(tmpdir(), 'arena-view-'));
  expect(await main(['run', join(root, 'examples/scripted.json'), '--out', out, '--ticks', '600'], () => {})).toBe(0);
  execFileSync('npx', ['vite', 'build', 'viewer', '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  server = await serveViewer(join(out, 'match-1.replay.gz'), 0);
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url);
  await page.waitForSelector('canvas#map');
  await page.waitForFunction(() => (window as any).__arena?.ready === true);
}, 120_000);

afterAll(async () => { await browser?.close(); server?.close(); });

const tick = () => page.evaluate(() => (window as any).__arena.controller.state.tick as number);

describe('viewer', () => {
  it('shows the factions and starts at the first tick', async () => {
    expect(await page.locator('#factions .faction').count()).toBe(4);
    expect(await page.locator('#factions').innerText()).toMatch(/red[\s\S]*blue[\s\S]*amber[\s\S]*green/);
    expect(await page.locator('#tick').innerText()).toMatch(/^0\s*\/\s*599$/);
  });

  it('scrubbing moves to that tick', async () => {
    await page.locator('#scrub').evaluate((el: HTMLInputElement) => { el.value = '300'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(await tick()).toBe(300);
    expect(await page.locator('#tick').innerText()).toMatch(/^300\s*\/\s*599$/);
  });

  it('clicking a unit shows its design in the panel', async () => {
    const target = await page.evaluate(() => {
      const a = (window as any).__arena;
      const u = a.model.units(300).find((x: any) => x.kind === 'bot');
      return { ...a.scene.screenOf(u.x, u.y), id: u.id, design: u.design };
    });
    await page.mouse.click(target.x, target.y);
    expect(await page.evaluate(() => (window as any).__arena.controller.state.selected)).toBe(target.id);
    const panel = await page.locator('#panel').innerText();
    expect(panel).toContain(target.design);
    expect(panel).toContain(`#${target.id}`);
    mkdirSync(join(root, 'out'), { recursive: true });
    await page.screenshot({ path: join(root, 'out/viewer-smoke.png') });
  });

  it('clicking empty ground clears the selection', async () => {
    const empty = await page.evaluate(() => {
      const a = (window as any).__arena;
      const taken = new Set(a.model.units(300).map((u: any) => `${u.x},${u.y}`));
      for (const w of a.model.wrecks(300)) taken.add(`${w.x},${w.y}`);
      const cam = a.controller.state.camera;
      for (let r = 0; r < 20; r++) for (const [dx, dy] of [[r, 0], [0, r], [-r, 0], [0, -r]]) {
        const x = Math.floor(cam.x) + dx, y = Math.floor(cam.y) + dy;
        if (!taken.has(`${x},${y}`)) return a.scene.screenOf(x, y);
      }
    });
    await page.mouse.click(empty.x, empty.y);
    expect(await page.evaluate(() => (window as any).__arena.controller.state.selected)).toBeNull();
    expect(await page.locator('#panel').innerText()).toMatch(/click a unit/i);
  });

  it('play advances the match and pause holds it', async () => {
    await page.locator('#play').click();
    await page.waitForFunction(() => (window as any).__arena.controller.state.tick > 305);
    await page.locator('#play').click();
    const held = await tick();
    await page.waitForTimeout(300);
    expect(await tick()).toBe(held);
  });

  it('the space bar and arrow keys work', async () => {
    const before = await tick();
    await page.keyboard.press('ArrowRight');
    expect(await tick()).toBe(before + 1);
    await page.keyboard.press('ArrowLeft');
    expect(await tick()).toBe(before);
    await page.keyboard.press('Space');
    expect(await page.evaluate(() => (window as any).__arena.controller.state.playing)).toBe(true);
    await page.keyboard.press('Space');
  });

  it('the wheel zooms and dragging pans', async () => {
    const cam0 = await page.evaluate(() => ({ ...(window as any).__arena.controller.state.camera }));
    await page.mouse.move(640, 300);
    await page.mouse.wheel(0, -300);
    const cam1 = await page.evaluate(() => ({ ...(window as any).__arena.controller.state.camera }));
    expect(cam1.zoom).toBeGreaterThan(cam0.zoom);
    await page.mouse.down(); await page.mouse.move(540, 300, { steps: 4 }); await page.mouse.up();
    const cam2 = await page.evaluate(() => ({ ...(window as any).__arena.controller.state.camera }));
    expect(cam2.x).toBeGreaterThan(cam1.x);
  });

  it('a link can open at a tick with a unit selected', async () => {
    const id = await page.evaluate(() => (window as any).__arena.model.units(450).find((u: any) => u.kind === 'bot').id);
    await page.goto(`${url}?t=450&select=${id}`);
    await page.waitForFunction(() => (window as any).__arena?.ready === true);
    expect(await tick()).toBe(450);
    expect(await page.locator('#panel').innerText()).toContain(`#${id}`);
  });

  it('logs no errors', () => { expect(errors).toEqual([]); });

  it('the server answers a request for a folder with "not found" and keeps running', async () => {
    expect((await fetch(url + 'assets')).status).toBe(404);
    expect((await fetch(url + 'assets/')).status).toBe(404);
    expect((await fetch(url)).status).toBe(200);
  });
});

describe('viewer without a usable replay', () => {
  it('says so and offers to open one from disk, which then plays', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arena-view-bad-'));
    const bad = join(dir, 'bad.gz');
    writeFileSync(bad, 'not a replay');
    const good = join(dir, 'good');
    expect(await main(['run', join(root, 'examples/scripted.json'), '--out', good, '--ticks', '120'], () => {})).toBe(0);
    const other = await serveViewer(bad, 0);
    const p = await browser.newPage();
    try {
      await p.goto(`http://127.0.0.1:${(other.address() as AddressInfo).port}/`);
      await p.waitForSelector('#message input[type=file]');
      expect(await p.locator('#message').innerText()).toMatch(/could not be read/i);
      await p.locator('#message input[type=file]').setInputFiles(join(good, 'match-1.replay.gz'));
      await p.waitForFunction(() => (window as any).__arena?.ready === true);
      expect(await p.locator('#message').isHidden()).toBe(true);
      expect(await p.locator('#tick').innerText()).toMatch(/^0\s*\/\s*119$/);
    } finally { await p.close(); other.close(); }
  });
});
