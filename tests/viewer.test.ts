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

  it('the inspector shows a unit\'s variables and memory, re-simulated, and a wreck\'s as it died', async () => {
    const id = await page.evaluate(() => {
      const a = (window as any).__arena;
      a.controller.pause(); a.controller.goTo(300);
      const u = a.model.units(300).find((x: any) => x.kind === 'bot' && a.model.unit(299, x.id));
      a.controller.select(u.id);
      return u.id as number;
    });
    await page.locator('#panel button.inspect').click();
    expect(await page.evaluate(() => (window as any).__arena.controller.state.inspector)).toBe(true);
    await page.waitForSelector('#inspector .vars tr');
    await page.waitForSelector('#inspector .hex .row');
    const text = await page.locator('#inspector').innerText();
    expect(text).toContain(`#${id}`);
    expect(text).toMatch(/Program source/);
    expect(text).toMatch(/byte(s)? changed since the tick before/);
    expect(await page.locator('#inspector .pages button').count()).toBe(64);
    // the controller gives the same as the page shows, for a script to use
    const ins = await page.evaluate(async () => {
      const v = await (window as any).__arena.controller.inspect();
      return { id: v.id, frame: v.frame, mem: v.memory.length, globals: v.globals.map((g: any) => g.name), changed: v.changedCount };
    });
    expect(ins).toMatchObject({ id, frame: 300, mem: 65536 });
    for (const g of ins.globals) expect(await page.locator('#inspector .vars').innerText()).toContain(g);
    if (ins.changed) expect(await page.locator('#inspector .hex b').count()).toBeGreaterThan(0);
    // another page of memory, picked through the controller
    await page.evaluate(() => (window as any).__arena.controller.setMemoryPage(63));
    await page.waitForSelector('#inspector .hex[data-page="63"]');
    await page.evaluate(() => (window as any).__arena.controller.setMemoryPage(null));
    // stepping on follows the unit
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.getElementById('inspector')!.dataset.frame === '301');
    // a wreck: the memory it died with
    const wreck = await page.evaluate(() => {
      const a = (window as any).__arena, e = a.model.events.find((x: any) => x.type === 'died' && a.model.wrecks(x.frame).some((w: any) => w.id === x.id));
      a.controller.goTo(e.frame); a.controller.select(e.id);
      return e.id as number;
    });
    await page.waitForFunction((w) => document.querySelector('#inspector h2')?.textContent?.includes(`Wreck of`) && document.querySelector('#inspector h2')!.textContent!.includes(`#${w}`), wreck);
    await page.waitForSelector('#inspector .hex .row');
    // the whole replay checks out against its hashes
    await page.waitForFunction(() => /matches the recording/.test(document.getElementById('resim')!.textContent ?? ''), null, { timeout: 30_000 });
    await page.screenshot({ path: join(root, 'out/viewer-inspector.png') });
    await page.keyboard.press('i');
    expect(await page.locator('#inspector').isHidden()).toBe(true);
  });

  it('a link can open at a tick with a unit selected', async () => {
    const id = await page.evaluate(() => (window as any).__arena.model.units(450).find((u: any) => u.kind === 'bot').id);
    await page.goto(`${url}?t=450&select=${id}`);
    await page.waitForFunction(() => (window as any).__arena?.ready === true);
    expect(await tick()).toBe(450);
    expect(await page.locator('#panel').innerText()).toContain(`#${id}`);
  });

  it('marks events on the timeline, filters them, and a click on a mark goes there', async () => {
    const marks = () => page.locator('#marks').evaluate((c) => Number((c as HTMLCanvasElement).dataset.marks));
    const all = await marks();
    expect(all).toBeGreaterThan(10);
    const kinds = await page.evaluate(() => [...new Set((window as any).__arena.controller.events().map((e: any) => e.kind))]);
    expect(kinds).toEqual(expect.arrayContaining(['wake', 'contact', 'destroyed']));
    // Filtering through the menu hides marks, and the controller reports the same filter.
    await page.locator('#tl-filter').click();
    await page.locator('#tl-menu input[data-kind=wake]').uncheck();
    expect(await marks()).toBeLessThan(all);
    expect(await page.evaluate(() => (window as any).__arena.controller.state.timeline.hideKinds)).toEqual(['wake']);
    await page.locator('#tl-menu input[data-faction="0"]').uncheck();
    expect(await page.evaluate(() => (window as any).__arena.controller.events().some((e: any) => e.faction === 0 && e.kind !== 'contact'))).toBe(false);
    for (const box of await page.locator('#tl-menu input[data-kind]').all()) await box.uncheck();
    expect(await marks()).toBe(0);
    expect(await page.locator('#tl-filter').innerText()).toMatch(/filtered/);
    // A script can set the filter too, and the menu follows.
    await page.evaluate(() => (window as any).__arena.controller.setTimelineFilter({ hideKinds: [], hideFactions: [] }));
    expect(await marks()).toBe(all);
    expect(await page.locator('#tl-menu input:not(:checked)').count()).toBe(0);
    await page.locator('#tl-filter').click();
    // Hover a bot-destroyed mark for its text, then click it.
    const target = await page.evaluate(() => {
      const a = (window as any).__arena, c = document.getElementById('marks')!;
      const e = a.controller.events().find((x: any) => x.kind === 'destroyed');
      return { frame: e.frame, id: e.id, text: e.text, x: 8 + (e.frame / (a.model.length - 1)) * (c.clientWidth - 16) };
    });
    const box = (await page.locator('#marks').boundingBox())!;
    await page.mouse.move(box.x + target.x, box.y + 5 * 7 + 3);
    expect(await page.locator('#tl-tip').innerText()).toContain(target.text);
    await page.mouse.click(box.x + target.x, box.y + 5 * 7 + 3);
    expect(await tick()).toBe(target.frame);
    expect(await page.evaluate(() => (window as any).__arena.controller.state.selected)).toBe(target.id);
    // A click where there is no mark goes to that tick.
    await page.mouse.click(box.x + box.width / 2, box.y + 1 * 7 + 3);
    expect(Math.abs((await tick()) - 300)).toBeLessThan(5);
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
