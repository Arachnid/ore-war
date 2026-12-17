// Drives the built viewer in a real browser.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { PNG } from 'pngjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { main, serveViewer } from '../src/cli';
import { viewerDist } from './viewer-build';
import { PALETTES } from '../viewer/src/biomes';

const root = join(__dirname, '..');
let server: Server, browser: Browser, page: Page, url: string;
const errors: string[] = [];

beforeAll(async () => {
  const out = mkdtempSync(join(tmpdir(), 'arena-view-'));
  expect(await main(['run', join(root, 'examples/scripted.json'), '--out', out, '--ticks', '600'], () => {})).toBe(0);
  server = await serveViewer(join(out, 'match-1.replay.gz'), 0, viewerDist());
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
const arena = <T>(body: string) => page.evaluate(`(() => { const a = window.__arena; ${body} })()`) as Promise<T>;

describe('viewer', () => {
  it('shows the factions and starts at the first tick', async () => {
    expect(await page.locator('#factions .faction').count()).toBe(4);
    expect(await page.locator('#factions').innerText()).toMatch(/red[\s\S]*blue[\s\S]*amber[\s\S]*green/);
    // Stats are icons with numbers, each saying what it is.
    expect(await page.locator('#factions .faction .kills .stat').first().getAttribute('aria-label')).toBe('kills 0');
    expect(await page.locator('#factions .faction').first().locator('.stats .stat').evaluateAll((els) => els.map((e) => e.getAttribute('data-stat')))).toEqual(['ore', 'crystal', 'bots']);
    expect(await page.locator('#factions .faction .stat svg').count()).toBeGreaterThan(0);
    expect(await page.locator('#factions .faction .model').count()).toBe(0); // no model ids beside the names
    expect(await page.locator('#tick').innerText()).toMatch(/^0\s*\/\s*599$/);
  });

  it('scrubbing moves to that tick', async () => {
    await page.locator('#scrub').evaluate((el: HTMLInputElement) => { el.value = '300'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(await tick()).toBe(300);
    await expect.poll(() => page.locator('#tick').innerText(), { timeout: 30_000 }).toMatch(/^300\s*\/\s*599$/); // the page follows on the map's next frame
  });

  it('clicking a unit shows its design in the panel', async () => {
    const target = await page.evaluate(() => {
      const a = (window as any).__arena;
      const u = a.model.units(300).find((x: any) => x.kind === 'bot');
      return { ...a.scene.screenOf(u.x, u.y), id: u.id, design: u.design, name: `${a.model.factions[u.faction].name}'s ${a.model.botName(u.id)}` };
    });
    await page.mouse.click(target.x, target.y);
    expect(await page.evaluate(() => (window as any).__arena.controller.state.selected)).toBe(target.id);
    // By its side and spectator name; the id only in the tooltip.
    await expect.poll(() => page.locator('#panel h2').innerText(), { timeout: 30_000 }).toContain(target.name);
    expect(await page.locator('#panel h2').getAttribute('title')).toBe(`#${target.id}`);
    expect(await page.locator('#panel').innerText()).not.toContain(`#${target.id}`);
    expect(await page.locator('#panel').innerText()).toContain(target.design);
    expect(await page.locator('#panel').innerText()).not.toMatch(/Contact|linked to its base/); // open radio reaches anywhere
    mkdirSync(join(root, 'out'), { recursive: true });
    await page.screenshot({ path: join(root, 'out/viewer-smoke.png') });
  });

  it('shows the program source coloured', async () => {
    await page.locator('#panel button.source').click();
    await expect.poll(() => page.locator('#source-text .hl-keyword').count(), { timeout: 30_000 }).toBeGreaterThan(0);
    expect(await page.locator('#source-text .hl-comment, #source-text .hl-call').count()).toBeGreaterThan(0);
    await page.screenshot({ path: join(root, 'out/viewer-source.png') });
    await page.locator('#source-close').click();
    expect(await page.locator('dialog#source').evaluate((d: HTMLDialogElement) => d.open)).toBe(false);
  });

  it('clicking a deposit shows how much is left at this tick', async () => {
    const target = await page.evaluate(() => {
      const a = (window as any).__arena;
      const taken = new Set([...a.model.units(300), ...a.model.wrecks(300)].map((u: any) => `${u.x},${u.y}`));
      const deps = a.model.deposits(300);
      const i = deps.findIndex((d: any) => d.amount > 0 && d.amount < d.initial && !taken.has(`${d.x},${d.y}`));
      const d = deps[i];
      return { ...a.scene.screenOf(d.x, d.y), i, amount: d.amount, initial: d.initial, kind: d.kind };
    });
    expect(target.i).toBeGreaterThanOrEqual(0);
    await page.mouse.click(target.x, target.y);
    expect(await arena('return { d: a.controller.state.deposit, s: a.controller.state.selected }')).toEqual({ d: target.i, s: null });
    await expect.poll(() => page.locator('#panel').innerText(), { timeout: 30_000 }).toMatch(new RegExp(`${target.kind} deposit`, 'i'));
    expect(await page.locator('#panel').innerText()).toContain(`${target.amount} of ${target.initial}`);
    await page.screenshot({ path: join(root, 'out/viewer-deposit.png') });
    // A later tick shows a later amount.
    const later = await arena<number>(`return a.model.deposits(500)[${target.i}].amount`);
    await page.locator('#scrub').evaluate((el: HTMLInputElement) => { el.value = '500'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await expect.poll(() => page.locator('#panel').innerText(), { timeout: 30_000 }).toMatch(later ? `${later} of ${target.initial}` : /mined out/);
    await page.locator('#scrub').evaluate((el: HTMLInputElement) => { el.value = '300'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  });

  it('the radio window lists who really sent each word, and the unit panel has no radio column', async () => {
    expect(await page.locator('#panel').innerText()).not.toMatch(/Nothing sent or heard/);
    const want = await arena<{ n: number; who: string }>('const r = a.model.radioLog(a.controller.state.tick, 60); return { n: r.length, who: r.length && a.model.known(r[0].sender)?.kind === "bot" ? a.model.botName(r[0].sender) : "" }');
    expect(await page.locator('#radio').isVisible()).toBe(false);
    await page.locator('#radio-toggle').click();
    await expect.poll(() => page.locator('#radio').isVisible(), { timeout: 30_000 }).toBe(true);
    expect(await page.locator('#radio li').count()).toBe(want.n);
    if (want.n) expect(await page.locator('#radio li').first().innerText()).toContain(want.who);
    await page.screenshot({ path: join(root, 'out/viewer-radio.png') });
    // The feed shares its corner: opening it closes the radio.
    await page.locator('#feed-toggle').click();
    expect(await page.locator('#radio').isVisible()).toBe(false);
    await page.locator('#feed-toggle').click();
  });

  it('clicking empty ground clears the selection', async () => {
    const empty = await page.evaluate(() => {
      const a = (window as any).__arena;
      const taken = new Set(a.model.units(300).map((u: any) => `${u.x},${u.y}`));
      for (const w of a.model.wrecks(300)) taken.add(`${w.x},${w.y}`);
      for (const d of a.model.deposits(300)) taken.add(`${d.x},${d.y}`);
      const cam = a.controller.state.camera;
      for (let r = 0; r < 20; r++) for (const [dx, dy] of [[r, 0], [0, r], [-r, 0], [0, -r]]) {
        const x = Math.floor(cam.x) + dx, y = Math.floor(cam.y) + dy;
        if (!taken.has(`${x},${y}`)) return a.scene.screenOf(x, y);
      }
    });
    await page.mouse.click(empty.x, empty.y);
    expect(await page.evaluate(() => (window as any).__arena.controller.state.selected)).toBeNull();
    await expect.poll(() => page.locator('#panel').innerText(), { timeout: 30_000 }).toMatch(/click a unit/i);
  });

  it('play advances the match and pause holds it', async () => {
    await page.locator('#play').click();
    await page.waitForFunction(() => (window as any).__arena.controller.state.tick > 305);
    await page.locator('#play').click();
    const held = await tick();
    await page.waitForTimeout(300);
    expect(await tick()).toBe(held);
    // Back to the start, and the button faces say what they do.
    expect(await page.locator('#play').getAttribute('aria-label')).toBe('Play');
    expect(await page.locator('#back, #fwd').count()).toBe(0);
    await page.locator('#restart').click();
    expect(await tick()).toBe(0);
    await page.evaluate((t) => (window as any).__arena.controller.goTo(t), held);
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

  it('on a touch screen, two fingers pinch to zoom about the point between them, and one finger still pans', async () => {
    const p = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    try {
      await p.goto(url);
      await p.waitForFunction(() => (window as any).__arena?.ready === true);
      const cam = () => p.evaluate(() => ({ ...(window as any).__arena.controller.state.camera }));
      const cellAt = (x: number, y: number) => p.evaluate(([x, y]) => (window as any).__arena.scene.cellAt(x, y), [x, y]);
      const cdp = await p.context().newCDPSession(p);
      const touch = (type: string, points: { x: number; y: number }[]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((q, id) => ({ ...q, id })) } as any);
      const box = (await p.locator('canvas#map').boundingBox())!;
      const mid = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
      const z0 = (await cam()).zoom, under = await cellAt(mid.x, mid.y);
      // Fingers 40 px either side of the middle, spread to 120 px: three times the gap.
      await touch('touchStart', [{ x: mid.x - 20, y: mid.y }, { x: mid.x + 20, y: mid.y }]);
      for (let i = 1; i <= 5; i++) await touch('touchMove', [{ x: mid.x - 20 - 8 * i, y: mid.y }, { x: mid.x + 20 + 8 * i, y: mid.y }]);
      await touch('touchEnd', []);
      const z1 = (await cam()).zoom;
      expect(z1).toBeGreaterThan(z0 * 2);
      const after = await cellAt(mid.x, mid.y);
      expect(Math.hypot(after.x - under.x, after.y - under.y)).toBeLessThan(0.5); // the ground between the fingers stays put
      expect(await p.evaluate(() => (window as any).__arena.controller.state.selected)).toBeNull(); // a pinch is not a tap
      // One finger drags the map.
      const x1 = (await cam()).x;
      await touch('touchStart', [{ x: mid.x, y: mid.y }]);
      for (let i = 1; i <= 4; i++) await touch('touchMove', [{ x: mid.x - 25 * i, y: mid.y }]);
      await touch('touchEnd', []);
      expect((await cam()).x).toBeGreaterThan(x1);
      // Pinching in zooms out.
      await touch('touchStart', [{ x: mid.x - 60, y: mid.y }, { x: mid.x + 60, y: mid.y }]);
      for (let i = 1; i <= 5; i++) await touch('touchMove', [{ x: mid.x - 60 + 8 * i, y: mid.y }, { x: mid.x + 60 - 8 * i, y: mid.y }]);
      await touch('touchEnd', []);
      expect((await cam()).zoom).toBeLessThan(z1 * 0.6);
    } finally { await p.close(); }
  });

  it('a bigger or smaller view shows the same share of the map, not the same scale', async () => {
    const share = () => page.evaluate(() => { const a = (window as any).__arena; return { zoom: a.controller.state.camera.zoom as number, fit: a.scene.fitZoom() as number, x: a.controller.state.camera.x as number }; });
    const s0 = await share();
    await page.setViewportSize({ width: 1920, height: 1200 }); // as full screen
    await expect.poll(async () => (await share()).fit, { timeout: 30_000 }).toBeGreaterThan(s0.fit * 1.2);
    const s1 = await share();
    expect(s1.zoom).toBeGreaterThan(s0.zoom * 1.2); // zoomed in with the view...
    expect(s1.zoom / s1.fit).toBeCloseTo(s0.zoom / s0.fit, 3); // ...by just as much as the whole map's fit
    expect(s1.x).toBe(s0.x); // looking at the same place
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect.poll(async () => (await share()).zoom, { timeout: 30_000 }).toBeCloseTo(s0.zoom, 3); // and back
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
    expect(text).not.toContain(`#${id}`);
    expect(await page.locator('#inspector h2').getAttribute('title')).toBe(`#${id}`);
    expect(text).toContain(await page.evaluate((u) => (window as any).__arena.model.botName(u), id)); // by its spectator name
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
    await page.waitForFunction((w) => document.querySelector('#inspector h2')?.textContent?.includes(`Wreck of`) && document.querySelector('#inspector h2')!.getAttribute('title') === `#${w}`, wreck);
    await page.waitForSelector('#inspector .hex .row');
    // the whole replay checks out against its hashes
    await page.waitForFunction(() => /matches the recording/.test(document.getElementById('resim')!.textContent ?? ''), null, { timeout: 30_000 });
    expect(await page.locator('#resim').isVisible()).toBe(false); // a check that passes is not news to spectators
    await page.screenshot({ path: join(root, 'out/viewer-inspector.png') });
    await page.keyboard.press('i');
    await page.locator('#inspector').waitFor({ state: 'hidden' }); // the page follows on its next frame
  });

  it('keeps one of Feed, Radio and Agents open at a time, and the inspector steps aside from it; on a phone they all shut each other', async () => {
    const shown = (id: string) => page.locator(`#${id}`).isVisible();
    const box = async (id: string) => (await page.locator(`#${id}`).boundingBox())!;
    const apart = (a: { x: number; width: number }, b: { x: number; width: number }) => a.x + a.width <= b.x || b.x + b.width <= a.x;
    await page.evaluate(() => {
      const a = (window as any).__arena;
      a.controller.pause(); a.controller.goTo(300);
      a.controller.select(a.model.units(300).find((x: any) => x.kind === 'bot').id);
      a.controller.openInspector(true);
    });
    await page.locator('#inspector').waitFor({ state: 'visible' });
    for (const [button, id] of [['feed-toggle', 'feed'], ['radio-toggle', 'radio'], ['agents-toggle', 'agents']]) {
      await page.locator(`#${button}`).click();
      await page.locator(`#${id}`).waitFor({ state: 'visible' });
      for (const other of ['feed', 'radio', 'agents'].filter((o) => o !== id)) expect(await shown(other), `${id} open, ${other}`).toBe(false);
      expect(await shown('inspector'), id).toBe(true);
      expect(apart(await box('inspector'), await box(id)), `inspector clear of ${id}`).toBe(true);
    }
    await page.locator('#feed-toggle').click(); // Feed shuts Agents too
    await page.locator('#agents').waitFor({ state: 'hidden' });
    await page.screenshot({ path: join(root, 'out/viewer-inspector-feed.png') });
    await page.locator('#feed-toggle').click();
    // On a phone there is no room beside it: opening the inspector shuts the window, and opening a window shuts it.
    await page.setViewportSize({ width: 390, height: 664 });
    try {
      await page.locator('#radio-toggle').click();
      await page.locator('#inspector').waitFor({ state: 'hidden' });
      expect(await page.evaluate(() => (window as any).__arena.controller.state.inspector)).toBe(false);
      await page.evaluate(() => (window as any).__arena.controller.openInspector(true));
      await page.locator('#radio').waitFor({ state: 'hidden' });
      expect(await page.locator('#radio-toggle').getAttribute('aria-pressed')).toBe('false');
    } finally {
      await page.evaluate(() => (window as any).__arena.controller.openInspector(false));
      await page.setViewportSize({ width: 1280, height: 800 });
    }
  });

  it('shows the re-simulation check that passed with ?debug', async () => {
    const p = await browser.newPage();
    await p.goto(`${url}?debug`);
    await p.waitForFunction(() => /matches the recording/.test(document.getElementById('resim')!.textContent ?? ''), null, { timeout: 30_000 });
    expect(await p.locator('#resim').isVisible()).toBe(true);
    await p.close();
  });

  it('a link can open at a tick with a unit selected', async () => {
    const id = await page.evaluate(() => (window as any).__arena.model.units(450).find((u: any) => u.kind === 'bot').id);
    await page.goto(`${url}?t=450&select=${id}`);
    await page.waitForFunction(() => (window as any).__arena?.ready === true);
    expect(await tick()).toBe(450);
    expect(await page.locator('#panel h2').getAttribute('data-unit')).toBe(String(id));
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
    await expect.poll(marks, { timeout: 30_000 }).toBeLessThan(all); // the strip is drawn again on the map's next frame
    expect(await page.evaluate(() => (window as any).__arena.controller.state.timeline.hideKinds)).toEqual(['wake']);
    await page.locator('#tl-menu input[data-faction="0"]').uncheck();
    expect(await page.evaluate(() => (window as any).__arena.controller.events().some((e: any) => e.faction === 0 && e.kind !== 'contact'))).toBe(false);
    for (const box of await page.locator('#tl-menu input[data-kind]').all()) await box.uncheck();
    await expect.poll(marks, { timeout: 30_000 }).toBe(0);
    await expect.poll(() => page.locator('#tl-filter').getAttribute('aria-label'), { timeout: 30_000 }).toMatch(/filtered/);
    expect(await page.locator('#tl-filter').getAttribute('class')).toMatch(/filtered/);
    // A script can set the filter too, and the menu follows.
    await page.evaluate(() => (window as any).__arena.controller.setTimelineFilter({ hideKinds: [], hideFactions: [] }));
    await expect.poll(marks, { timeout: 30_000 }).toBe(all);
    await expect.poll(() => page.locator('#tl-menu input:not(:checked)').count(), { timeout: 30_000 }).toBe(0);
    await page.locator('#tl-filter').click();
    // Hover a bot-destroyed mark for its text, then click it.
    // Marks a pixel or two apart count as under the pointer together, and how wide the strip is depends on the
    // machine's fonts, so the test takes any bot-destroyed event that close to the one it aims at.
    const target = await page.evaluate(() => {
      const a = (window as any).__arena, c = document.getElementById('marks')!;
      const x = (e: any) => 8 + (e.frame / (a.model.length - 1)) * (c.clientWidth - 16);
      const all = a.controller.events().filter((e: any) => e.kind === 'destroyed'), e = all[0];
      return { x: x(e), near: all.filter((o: any) => Math.abs(x(o) - x(e)) <= 4).map((o: any) => ({ frame: o.frame, id: o.id, text: o.text })) };
    });
    const box = (await page.locator('#marks').boundingBox())!;
    await page.mouse.move(box.x + target.x, box.y + 5 * 7 + 3);
    await expect.poll(async () => { const tip = await page.locator('#tl-tip').innerText(); return target.near.some((e: { text: string }) => tip.includes(e.text)); }, { timeout: 30_000 }).toBe(true);
    await page.mouse.click(box.x + target.x, box.y + 5 * 7 + 3);
    const at = await tick(), sel = await page.evaluate(() => (window as any).__arena.controller.state.selected);
    expect(target.near.some((e: { frame: number; id: number }) => e.frame === at && e.id === sel)).toBe(true);
    // A click where there is no mark goes to that tick.
    await page.mouse.click(box.x + box.width / 2, box.y + 1 * 7 + 3);
    expect(Math.abs((await tick()) - 300)).toBeLessThan(5);
  });

  it('switches between the truth and a faction\'s view: fog, and nothing drawn that the faction could not see', async () => {
    const settled = () => page.waitForFunction(() => {
      const a = (window as any).__arena, now = a.sight.now(), d = a.scene.drawn();
      return d.tick === a.controller.state.tick && !now.waiting && now.lag === 0 && d.view === a.controller.state.view && d.fog === (d.view !== 'truth');
    });
    await arena(`a.controller.pause(); a.controller.goTo(550); a.controller.select(null); a.controller.setCamera(a.model.map.width / 2, a.model.map.height / 2, a.scene.fitZoom());`);
    await settled();
    const all = await arena<number[]>(`return a.model.units(550).map((u) => u.id).sort((x, y) => x - y);`);
    let d = await arena<any>(`return a.scene.drawn();`);
    expect(d).toMatchObject({ view: 'truth', fog: false, hiddenUnits: [], ghosts: [] });
    expect(d.units).toEqual(all);

    // Through the controller, as a commentary script would.
    await arena(`a.controller.setView(0);`);
    await settled();
    await page.waitForTimeout(100);
    d = await arena<any>(`return a.scene.drawn();`);
    expect(d).toMatchObject({ view: 0, fog: true, waiting: false, lag: 0 });
    // Units of other factions further from every unit of faction 0 than anything can see: they must not be drawn.
    const facts = await arena<{ far: number[]; base: number; mine: number[]; depositsTruth: number; fogChild: boolean }>(`
      const units = a.model.units(550), own = units.filter((u) => u.faction === 0);
      const reach = Math.max(...own.map((u) => a.model.sight(u)));
      return {
        far: units.filter((u) => u.faction !== 0 && own.every((o) => Math.hypot(o.x - u.x, o.y - u.y) > reach)).map((u) => u.id),
        base: own.find((u) => u.kind === 'base').id, mine: own.filter((u) => u.linked).map((u) => u.id),
        depositsTruth: a.model.deposits(550).filter((x) => x.amount > 0).length,
        fogChild: a.scene.drawn().fog,
      };`);
    expect(facts.far.length).toBeGreaterThan(3);
    for (const id of facts.far) { expect(d.hiddenUnits).toContain(id); expect(d.units).not.toContain(id); }
    expect(d.units).toContain(facts.base);
    for (const id of facts.mine) expect(d.units).toContain(id);
    expect([...d.units, ...d.hiddenUnits].sort((x: number, y: number) => x - y)).toEqual(all);
    expect(facts.fogChild).toBe(true);
    expect(d.deposits.length).toBeGreaterThan(0);
    expect(d.deposits.length).toBeLessThan(facts.depositsTruth);
    // It is the re-simulated view that is drawn.
    const sight = await arena<any>(`return a.controller.factionView().then((s) => ({ units: s.units, ghosts: s.ghosts.map((g) => g.id), frame: s.frame, unknown: s.known.filter((k) => !k).length }));`);
    expect(sight.frame).toBe(550);
    expect(d.units).toEqual(sight.units);
    expect(d.ghosts.map((g: any) => g.id)).toEqual(sight.ghosts);
    expect(sight.unknown).toBeGreaterThan(100);
    // A click where a hidden unit stands selects nothing.
    const at = await arena<{ x: number; y: number }>(`const u = a.model.unit(550, ${facts.far[0]}); return a.scene.screenOf(u.x, u.y);`);
    await page.mouse.click(at.x, at.y);
    expect(await arena(`return a.controller.state.selected;`)).toBeNull();
    const note = await page.locator('#viewnote').innerText();
    expect(note).toMatch(/As red knew it/);
    await page.screenshot({ path: join(root, 'out/viewer-faction-view.png') });

    // The view list and the key do the same, and leave the agent panel alone.
    await page.selectOption('#view', '1');
    expect(await arena(`return a.controller.state.view;`)).toBe(1);
    await settled();
    expect(await page.locator('#view').evaluate((e: HTMLSelectElement) => e.selectedOptions[0].textContent)).toMatch(/blue/);
    // The note is redrawn on the next frame, which on a slow CI runner can come after settled(): wait for it.
    await expect.poll(() => page.locator('#viewnote').innerText(), { timeout: 10_000 }).toMatch(/As blue knew it/);
    expect((await arena<any>(`return a.scene.drawn();`)).units).not.toEqual(d.units);
    await page.keyboard.press('v');
    expect(await arena(`return a.controller.state.view;`)).toBe(2);
    expect(await arena(`return a.controller.agent.open;`)).toBe(false);
    // Playing in a faction's view keeps up: the view drawn is never far from the tick shown.
    await arena(`a.controller.setSpeed(4); a.controller.goTo(300); a.controller.play();`);
    await page.waitForFunction(() => (window as any).__arena.controller.state.tick > 330);
    await arena(`a.controller.pause(); a.controller.setSpeed(1);`);
    await settled();
    await page.selectOption('#view', 'truth');
    await settled();
    d = await arena<any>(`return a.scene.drawn();`);
    expect(d).toMatchObject({ view: 'truth', fog: false, hiddenUnits: [], ghosts: [] });
    expect(await page.locator('#viewnote').isHidden()).toBe(true);

    // A link can open in a faction's view; the agent panel's tab is its own choice.
    await page.goto(`${url}?t=550&view=1&agent=0`);
    await page.waitForFunction(() => (window as any).__arena?.ready === true);
    expect(await arena(`return [a.controller.state.view, a.controller.agent.view, a.controller.agent.open];`)).toEqual([1, 0, true]);
    await settled();
    expect((await arena<any>(`return a.scene.drawn();`)).fog).toBe(true);
  });

  it('draws the map in 3D: block models on the ground, seen from above and to the south', async () => {
    await arena(`a.controller.pause(); a.controller.goTo(300); a.controller.setView('truth'); a.controller.select(null);`);
    const u = await arena<{ id: number; x: number; y: number; colour: number }>(`const u = a.model.units(300).find((x) => x.kind === 'bot'); a.controller.setCamera(u.x + 0.5, u.y + 0.5, 4); return { id: u.id, x: u.x, y: u.y, colour: a.model.factions[u.faction].colour };`);
    await page.waitForTimeout(300);
    // the middle of the view is the cell asked for; a cell further north is higher up the page, and drawn smaller
    const at = await arena<{ x: number; y: number }>(`return a.scene.screenOf(${u.x}, ${u.y});`), stage = (await page.locator('#stage').boundingBox())!;
    expect(at.x).toBeCloseTo(stage.x + stage.width / 2, 0);
    expect(at.y).toBeCloseTo(stage.y + stage.height / 2, 0);
    const span = (y: number) => arena<number>(`return a.scene.screenOf(${u.x + 1}, ${y}).x - a.scene.screenOf(${u.x}, ${y}).x;`);
    expect(await span(u.y)).toBeCloseTo(32 * 4, 0);
    expect(await span(u.y - 3)).toBeLessThan(await span(u.y + 1));
    expect((await arena<{ y: number }>(`return a.scene.screenOf(${u.x}, ${u.y - 1});`)).y).toBeLessThan(at.y);
    // to a hundredth of a cell: well under a pixel, and as close as the page's own rounding of sizes lets it be
    const back = await arena<{ x: number; y: number }>(`return a.scene.cellAt(${at.x}, ${at.y});`);
    expect(back.x).toBeCloseTo(u.x + 0.5, 2);
    expect(back.y).toBeCloseTo(u.y + 0.5, 2);
    // the part of the ground in view is wider at the far side
    const view = await arena<{ x: number; y: number }[]>(`return a.scene.viewOnGround();`);
    expect(view[1].x - view[0].x).toBeGreaterThan(view[2].x - view[3].x);
    expect(view[0].y).toBeLessThan(u.y);
    expect(view[3].y).toBeGreaterThan(u.y);
    // the unit stands there: its team's ring on the ground round it, and a model of many colours in the ring
    const png = PNG.sync.read(await page.screenshot({ clip: { x: at.x - 80, y: at.y - 80, width: 160, height: 160 } }));
    const team = [(u.colour >> 16) & 255, (u.colour >> 8) & 255, u.colour & 255], seen = new Set<number>();
    let ring = 0;
    for (let i = 0; i < png.data.length; i += 4) {
      if (Math.abs(png.data[i] - team[0]) + Math.abs(png.data[i + 1] - team[1]) + Math.abs(png.data[i + 2] - team[2]) < 60) ring++;
      seen.add(((png.data[i] >> 5) << 6) | ((png.data[i + 1] >> 5) << 3) | (png.data[i + 2] >> 5));
    }
    expect(ring).toBeGreaterThan(150);
    expect(seen.size).toBeGreaterThan(8);
    expect(await arena(`return a.scene.drawnAt(${u.id});`)).toMatchObject({ x: u.x + 0.5, y: u.y + 0.5 });
    // dragging moves the ground with the pointer, and the wheel zooms about it
    await page.mouse.move(at.x + 100, at.y + 60);
    const held = await arena<{ x: number; y: number }>(`return a.scene.cellAt(${at.x + 100}, ${at.y + 60});`);
    await page.mouse.down(); await page.mouse.move(at.x + 20, at.y + 10, { steps: 4 }); await page.mouse.up();
    const after = await arena<{ x: number; y: number }>(`return a.scene.cellAt(${at.x + 20}, ${at.y + 10});`);
    expect(after.x).toBeCloseTo(held.x, 2);
    expect(after.y).toBeCloseTo(held.y, 2);
    await page.mouse.wheel(0, -300);
    expect((await arena<{ zoom: number }>(`return a.controller.state.camera;`)).zoom).toBeGreaterThan(4);
    const zoomed = await arena<{ x: number; y: number }>(`return a.scene.cellAt(${at.x + 20}, ${at.y + 10});`);
    expect(zoomed.x).toBeCloseTo(held.x, 2);
    expect(zoomed.y).toBeCloseTo(held.y, 2);
    await arena(`a.controller.setCamera(a.model.map.width / 2, a.model.map.height / 2, a.scene.fitZoom());`);
  });

  it('draws the minimap in the map\'s biome colours, as the 3D map has them', async () => {
    await arena(`a.controller.pause(); a.controller.setView('truth'); a.controller.select(null);`);
    await page.waitForTimeout(100);
    // A rock cell in the middle of rock: all cap. A water cell in the middle of water: deep.
    const got = await arena<{ biome: string | undefined; rock: number[] | null; water: number[] | null }>(`
      const m = a.model.map, s = Math.min(176 / m.width, 178 / m.height), g = document.getElementById('minimap').getContext('2d');
      const inner = (t) => { for (let y = 2; y < m.height - 2; y++) for (let x = 2; x < m.width - 2; x++) if ([[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]].every(([dx, dy]) => m.rows[y + dy][x + dx] === t)) return [x, y]; return null; };
      const px = (c) => c && [...g.getImageData(Math.floor((c[0] + 0.5) * s), Math.floor((c[1] + 0.5) * s), 1, 1).data.slice(0, 3)];
      return { biome: m.biome, rock: px(inner('#')), water: px(inner('~')) };`);
    const look = PALETTES[(got.biome ?? 'meadow') as keyof typeof PALETTES] ?? PALETTES.meadow;
    const rgb = (c: number) => [c >> 16, (c >> 8) & 255, c & 255];
    expect(got.rock ?? got.water).not.toBeNull(); // the test map has rock or water to look at
    if (got.rock) expect(got.rock).toEqual(rgb(look.cap));
    if (got.water) expect(got.water).toEqual(rgb(look.deep));
  });

  it('the camera turns and tilts: by link, by the right button, by keys; and what it shows follows', async () => {
    await arena(`a.controller.pause(); a.controller.goTo(300); a.controller.setView('truth'); a.controller.select(null); a.controller.setAngle(0, 58); a.controller.setCamera(20.5, 20.5, 2);`);
    const of = (x: number, y: number) => arena<{ x: number; y: number }>(`return a.scene.screenOf(${x}, ${y});`);
    const mid = await of(20, 20);
    expect((await of(20, 15)).y).toBeLessThan(mid.y); // north is up the page
    expect((await of(25, 20)).x).toBeGreaterThan(mid.x);
    // from the west, looking east: east is up the page and north is to the left
    await arena(`a.controller.setAngle(90);`);
    expect((await of(20, 20)).x).toBeCloseTo(mid.x, 6);
    expect((await of(20, 20)).y).toBeCloseTo(mid.y, 6);
    expect((await of(25, 20)).y).toBeLessThan(mid.y);
    expect((await of(20, 15)).x).toBeLessThan(mid.x);
    expect((await arena<{ x: number; y: number }>(`return a.scene.cellAt(${(await of(23, 18)).x}, ${(await of(23, 18)).y});`)).x).toBeCloseTo(23.5, 3);
    // straight down, the map is flat on the page again: a cell is as deep as it is wide
    await arena(`a.controller.setAngle(0, 89);`);
    expect((await of(20, 21)).y - mid.y).toBeCloseTo(64, -1);
    await arena(`a.controller.setAngle(0, 30);`);
    expect((await of(20, 21)).y - mid.y).toBeLessThan(40);
    // the right button turns (across) and tilts (up and down); the ground point in the middle stays
    await arena(`a.controller.setAngle(0, 58);`);
    await page.mouse.move(mid.x + 50, mid.y);
    await page.mouse.down({ button: 'right' }); await page.mouse.move(mid.x + 150, mid.y - 40, { steps: 4 }); await page.mouse.up({ button: 'right' });
    let cam = await arena<{ x: number; y: number; yaw: number; tilt: number }>(`return a.controller.state.camera;`);
    expect(cam).toMatchObject({ x: 20.5, y: 20.5 });
    expect(cam.yaw).toBeCloseTo(40, 0);
    expect(cam.tilt).toBeCloseTo(46, 0);
    expect(await arena(`return a.controller.state.selected;`)).toBeNull();
    // keys: Q and E turn, R and T tilt, Shift+N puts north back at the top and fits the map
    await page.keyboard.press('e'); await page.keyboard.press('e'); await page.keyboard.press('q'); await page.keyboard.press('r');
    cam = await arena(`return a.controller.state.camera;`);
    expect(cam.yaw).toBeCloseTo(55, 0);
    expect(cam.tilt).toBeCloseTo(54, 0);
    // the minimap's outline of the view has turned with it
    const view = await arena<{ x: number; y: number }[]>(`return a.scene.viewOnGround();`);
    expect(view[0].y).toBeLessThan(view[1].y - 1);
    await page.keyboard.press('Shift+N');
    cam = await arena(`return a.controller.state.camera;`);
    expect(cam).toMatchObject({ yaw: 0, tilt: 58, x: 24, y: 24 });
    // a link can open turned
    const p = await browser.newPage({ viewport: { width: 900, height: 700 } });
    await p.goto(url + '?t=100&x=10&y=12&zoom=2&yaw=-30&tilt=35');
    await p.waitForFunction(() => (window as any).__arena?.ready === true);
    expect(await p.evaluate(() => (window as any).__arena.controller.state.camera)).toEqual({ x: 10, y: 12, zoom: 2, yaw: -30, tilt: 35 });
    await p.close();
  });

  it('a turret turns to what it fires at, holds there, and comes back to the front', async () => {
    await arena(`a.controller.pause(); a.controller.setView('truth'); a.controller.select(null);`);
    // the first shot of the match, at a unit or at a tree, from a unit that then holds its fire long enough to be seen
    // coming back. A unit that died of it is aimed at where it fell (its wreck); a tree, at its cell.
    const shot = await arena<{ frame: number; from: number; to: number; cell: number[] | null; bearing: number; front: number } | null>(`
      const m = a.model;
      const fires = (g, id) => m.frame(g).shots.some((s) => s[0] === id) || (m.frame(g).chops ?? []).some((c) => c[0] === id);
      for (let f = 0; f < m.length - 20; f++) for (const [from, to, cx, cy] of [...m.frame(f).shots.map(([a, b]) => [a, b]), ...(m.frame(f).chops ?? []).map(([a, x, y]) => [a, 0, x, y])]) {
        let again = false;
        for (let g = f + 1; g <= f + 12; g++) if (fires(g, from)) again = true;
        const u = m.unit(f, from), later = m.unit(f + 12, from);
        const t = to ? m.unit(f, to) || m.wrecks(f).find((w) => w.id === to) || m.unit(f - 1, to) : { x: cx, y: cy };
        if (again || !u || !t || !later) continue;
        return { frame: f, from, to, cell: to ? null : [cx, cy], bearing: ((Math.atan2(t.x - u.x, u.y - t.y) * 180 / Math.PI) + 360) % 360, front: later.facing * 90 };
      }
      return null;`);
    expect(shot).not.toBeNull();
    const aim = async (frame: number) => { await arena(`a.controller.goTo(${frame});`); await page.waitForTimeout(250); return arena<number | null>(`return a.scene.aimOf(${shot!.from});`); };
    const apart = (x: number, y: number) => Math.abs(((x - y + 540) % 360) - 180);
    expect(apart((await aim(shot!.frame))!, shot!.bearing)).toBeLessThan(0.01);
    // three ticks on it is still on its target, wherever the two of them have got to (or on where the target fell)
    const held = (await aim(shot!.frame + 3))!;
    const now = await arena<number>(`const m = a.model, f = ${shot!.frame + 3}, u = m.unit(f, ${shot!.from}), cell = ${JSON.stringify(shot!.cell)};
      let t = cell ? { x: cell[0], y: cell[1] } : m.unit(f, ${shot!.to}) || m.wrecks(${shot!.frame}).find((w) => w.id === ${shot!.to}); for (let g = ${shot!.frame}; !t; g--) t = m.unit(g, ${shot!.to});
      return ((Math.atan2(t.x - u.x, u.y - t.y) * 180 / Math.PI) + 360) % 360;`);
    expect(apart(held, now)).toBeLessThan(0.01);
    expect(apart((await aim(shot!.frame + 12))!, shot!.front)).toBeLessThan(0.01);
    // stepping back shows the same thing again: it is worked out from the tick, not from what was drawn before
    expect(apart((await aim(shot!.frame))!, shot!.bearing)).toBeLessThan(0.01);
    // a unit with no gun has no turret to point
    const unarmed = await arena<number>(`return a.model.units(${shot!.frame}).find((u) => u.kind === 'bot' && u.parts.weapon === 0).id;`);
    expect(await arena(`return a.scene.aimOf(${unarmed});`)).toBeNull();
    expect(await arena(`return a.scene.aimOf(987654);`)).toBeNull();
  });

  it('a new bot rises out of the ground, a destroyed one flies apart in fire and smoke, and lamps pulse', async () => {
    await arena(`a.controller.pause(); a.controller.setView('truth'); a.controller.select(null);`);
    type Effects = { building: number[]; pieces: number; glow: number; fire: number; smoke: number; shake: number };
    const at = (frame: number) => arena<Effects>(`a.controller.goTo(${frame}); return null;`)
      .then(() => page.waitForTimeout(200)).then(() => arena<Effects>(`return a.scene.effects();`));
    const built = await arena<{ frame: number; id: number }>(`for (let f = 0; f < a.model.length; f++) { const e = a.model.eventsAt(f).find((e) => e.type === 'built'); if (e) return { frame: f, id: e.id }; }`);
    expect((await at(built.frame)).building).toContain(built.id);
    expect((await at(built.frame + 10)).building).not.toContain(built.id);
    const died = await arena<{ frame: number } | null>(`for (let f = 0; f < a.model.length - 10; f++) { const e = a.model.eventsAt(f).find((e) => e.type === 'died' && e.x !== undefined); if (e) return { frame: f }; } return null;`);
    expect(died).not.toBeNull();
    const blown = await at(died!.frame);
    expect(blown.pieces).toBeGreaterThan(0);
    expect(blown.fire).toBeGreaterThan(0);
    expect(blown.shake).toBeGreaterThan(0);
    expect((await at(died!.frame + 2)).pieces).toBeGreaterThan(0);
    const after = await at(died!.frame + 20); // the fire is out; its smoke climbs
    expect(after.smoke).toBeGreaterThan(0);
    // nothing flies in a frame long after every death
    const quiet = await arena<number | null>(`for (let f = 20; f < a.model.length; f++) { let near = false; for (let g = f - 9; g <= f; g++) if (a.model.eventsAt(g).some((e) => e.type === 'died')) near = true; if (!near) return f; } return null;`);
    if (quiet !== null) expect((await at(quiet)).pieces).toBe(0);
    // no fire or smoke long after every death and every shot
    const calm = await arena<number | null>(`for (let f = 60; f < a.model.length; f++) { let near = false; for (let g = f - 50; g <= f; g++) if (a.model.eventsAt(g).some((e) => e.type === 'died') || a.model.frame(g).shots.length || (a.model.frame(g).chops ?? []).length || a.model.frame(g).deposits.length) near = true; if (!near) return f; } return null;`);
    if (calm !== null) expect(await at(calm)).toMatchObject({ fire: 0, smoke: 0, shake: 0 });
    const g = (await at(built.frame)).glow;
    expect(g).toBeGreaterThanOrEqual(0.75);
    expect(g).toBeLessThanOrEqual(1);
  });

  it('leaves the glow off where frames are drawn in software, and draws it when the page asks', async () => {
    expect(await arena<boolean>(`return a.scene.bloomOn();`)).toBe(false); // the test browser draws in software
    const glowing = await browser.newPage({ viewport: { width: 640, height: 400 } });
    const faults: string[] = [];
    glowing.on('pageerror', (e) => faults.push(String(e)));
    glowing.on('console', (m) => { if (m.type() === 'error') faults.push(m.text()); });
    await glowing.goto(`${url}?bloom=1&clock=hand`);
    await glowing.waitForFunction(() => (window as any).__arena?.ready === true);
    const died = await glowing.evaluate(`(() => { const a = window.__arena; for (let f = 0; f < a.model.length; f++) if (a.model.eventsAt(f).some((e) => e.type === 'died')) { a.controller.goTo(f); return f; } return 0; })()`);
    expect(died).toBeGreaterThan(0);
    await glowing.waitForTimeout(300);
    expect(await glowing.evaluate(`window.__arena.scene.bloomOn()`)).toBe(true);
    // what shines is drawn brighter with the glow on, but the lamps' pulse is reported as it is
    expect(await glowing.evaluate(`window.__arena.scene.effects().glow`)).toBeLessThanOrEqual(1);
    await glowing.close();
    expect(faults).toEqual([]);
  });

  it('with the clock in hand, draws one picture each time the time is passed, however many frames the browser makes', async () => {
    const stepped = await browser.newPage({ viewport: { width: 640, height: 400 } });
    const faults: string[] = [];
    stepped.on('pageerror', (e) => faults.push(String(e)));
    await stepped.goto(`${url}?clock=hand`);
    await stepped.waitForFunction(() => (window as any).__arena?.ready === true);
    const frames = (n: number) => stepped.evaluate((n) => new Promise<void>((ok) => { let left = n; const f = () => (--left > 0 ? requestAnimationFrame(f) : ok()); requestAnimationFrame(f); }), n);
    await stepped.evaluate(`window.__arena.controller.play()`);
    await frames(5);
    const before = await stepped.evaluate(`window.__arena.scene.pictures`) as number;
    await frames(10); // the time has not moved: nothing new to draw
    expect(await stepped.evaluate(`window.__arena.scene.pictures`)).toBe(before);
    for (let i = 0; i < 4; i++) {
      await stepped.evaluate(`window.__arena.controller.pass(100)`);
      await frames(3);
      await stepped.screenshot();
    }
    expect(await stepped.evaluate(`window.__arena.scene.pictures`)).toBe(before + 4);
    expect(await stepped.evaluate(`window.__arena.controller.state.tick`)).toBeGreaterThan(0);
    await stepped.close();
    expect(faults).toEqual([]);
  });

  it('has a Mute button in the bar that turns the game\'s sound off and on, and remembers it', async () => {
    const button = page.locator('#mute');
    expect(await page.locator('#sound').isHidden()).toBe(true); // the bar's one button stands for it
    expect(await button.innerText()).toBe('Sound');
    await button.click();
    expect(await button.innerText()).toBe('Muted');
    expect(await page.evaluate(() => localStorage.getItem('orewar.sound'))).toBe('off');
    expect(await arena<boolean>(`return a.sound.enabled;`)).toBe(false);
    await button.click();
    expect(await button.innerText()).toBe('Sound');
    expect(await arena<boolean>(`return a.sound.enabled;`)).toBe(true);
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
    const other = await serveViewer(bad, 0, viewerDist());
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
