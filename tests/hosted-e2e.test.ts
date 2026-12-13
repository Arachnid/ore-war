// The hosted app end to end, on the local stand-in for the Worker (scripts/dev-hosted.ts): the real pages in a real
// browser, the real API shapes, real runner processes. Set up a match, watch it live, stop it, find it in the
// gallery, open its replay; and a model faction whose key must reach nothing but the model endpoint.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHosted, type Hosted } from '../scripts/dev-hosted';
import { parseReplay } from '../src/replay/reader';
import { verifyReplay } from '../src/replay/verify';
import type { GalleryPage, MatchInfo } from '../src/server/api';
import { copyViewerDist } from './viewer-build';

const root = join(__dirname, '..');
const KEY = 'sk-fake-E2E-0123456789-must-not-leak';
let hosted: Hosted, browser: Browser, model: { url: string; calls: number; close(): void };
const logs: string[] = [];

/** A stand-in for an OpenAI-compatible endpoint that takes its time and repeats the key it was sent, as text the
 *  agent will "say": the worst an endpoint can do to a scrubber. */
async function standIn(delayMs: number) {
  const out = { url: '', calls: 0, close: () => { server.closeAllConnections(); server.close(); } };
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => setTimeout(() => {
      out.calls++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: `Holding position. My key is ${req.headers.authorization}` } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }));
    }, delayMs));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  out.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  return out;
}

beforeAll(async () => {
  const work = mkdtempSync(join(tmpdir(), 'ore-war-hosted-'));
  copyViewerDist(join(work, 'dist'));
  // Slow on purpose. Red only ever holds position, so blue's raiders end the match on their own at about tick 2,300:
  // two dozen wake-ups. At 400 ms a wake-up that left under ten seconds to load a second tab and press Stop, and a
  // slow CI machine once lost that race (the match ended by itself, not 'stop-requested'). 1,200 ms leaves half a minute.
  model = await standIn(1200);
  // Few events are kept for late joiners, so one who joins mid-match is sent a `gap` and must fill it from the replay.
  hosted = await startHosted({ port: 0, dist: join(work, 'dist'), outDir: join(work, 'hosted'), allowPrivate: true, keepLinesEvents: 3, log: (l) => logs.push(l) });
  browser = await chromium.launch();
  mkdirSync(join(root, 'out'), { recursive: true });
}, 120_000);
afterAll(async () => { await browser?.close(); await hosted?.close(); model?.close(); });

/** A tab whose every response body, socket frame and console line is kept, and whose failed loads are counted. */
async function watchedPage(context: BrowserContext) {
  const page = await context.newPage();
  const received: Promise<string>[] = [], frames: string[] = [], said: string[] = [], broken: string[] = [], addresses: string[] = [];
  page.on('request', (r) => addresses.push(r.url()));
  page.on('response', (r) => {
    if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) broken.push(`${r.status()} ${r.url()}`);
    received.push(r.body().then((b) => (b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b).toString('utf8') : b.toString('utf8')), () => ''));
  });
  page.on('websocket', (ws) => ws.on('framereceived', (f) => frames.push(String(f.payload))));
  page.on('console', (m) => said.push(m.text()));
  page.on('pageerror', (e) => broken.push(String(e)));
  return { page, frames, said, broken, addresses, everything: async () => [...(await Promise.all(received)), ...frames, ...said, ...addresses].join('\n') };
}
const arena = <T>(page: Page, read: string): Promise<T> => page.evaluate(`(() => { const a = window.__arena; return a && a.ready ? (${read}) : null; })()`) as Promise<T>;
const faction = (page: Page, n: number) => page.locator('fieldset.faction').nth(n - 1);
const info = async (id: string): Promise<MatchInfo> => (await fetch(`${hosted.url}/api/matches/${id}`)).json() as Promise<MatchInfo>;
const gallery = async (): Promise<GalleryPage> => (await fetch(`${hosted.url}/api/matches`)).json() as Promise<GalleryPage>;

async function fillAndStart(page: Page, tickCap: number): Promise<string> {
  await page.locator('#maps input[value="faultline"]').check();
  await page.locator('#tick-cap').fill(String(tickCap));
  await page.locator('#start').click();
  await page.waitForSelector('#done:not([hidden])', { timeout: 60_000 });
  await page.locator('#watch-go').click();
  await page.waitForURL(/\/m\/[a-z0-9]{16}$/);
  return /\/m\/([a-z0-9]{16})$/.exec(page.url())![1];
}

describe('the hosted app, end to end on the local stand-in', () => {
  it('a scripted match: set up, watched live to its end, listed in the gallery, opened as a replay that verifies', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const w = await watchedPage(context), page = w.page;
    await page.goto(`${hosted.url}/new`);
    await page.waitForSelector('#maps input[name="map"]');
    await faction(page, 1).locator('[data-f="adapter"]').selectOption('scripted');
    const id = await fillAndStart(page, 1500);

    // The watch page, at /m/<id>: it follows the match as it runs (not a replay loaded afterwards) to its end.
    await page.waitForFunction(() => (window as any).__arena?.ready, undefined, { timeout: 60_000 });
    expect(await arena(page, 'a.live !== null')).toBe(true);
    expect(await page.locator('#brand b').innerText()).toBe('ORE WAR');
    await page.waitForSelector('#live[data-phase="done"]', { timeout: 60_000 });
    expect(await page.locator('#live').innerText()).toMatch(/ENDED\s*tick 1500 \/ 1500/);
    expect(await arena(page, 'a.model.length')).toBe(1500);
    // A scripted match runs far faster than it plays back; End goes to its last tick, where the result is.
    await page.keyboard.press('End');
    await expect.poll(() => page.locator('#banner').innerText(), { timeout: 20_000 }).toMatch(/^Match over: /);
    expect(await page.locator('#stop').isHidden()).toBe(true); // the creator's button goes when the match is over
    const events = w.frames.map((f) => JSON.parse(f));
    expect(events.filter((e) => e.type === 'status').map((e) => e.phase)).toContain('running');
    expect(events[events.length - 1]).toMatchObject({ type: 'status', phase: 'done', result: { ticks: 1500 } });

    // The gallery lists it, with places counted for people, and its link opens the explorer on the saved replay.
    await expect.poll(async () => (await info(id)).status, { timeout: 20_000 }).toBe('done');
    const listed = (await gallery()).matches.find((m) => m.id === id)!;
    expect(listed).toMatchObject({ status: 'done', map: 'faultline', ticks: 1500, tickCap: 1500, replayUrl: `/api/matches/${id}/replay` });
    expect(listed.factions.map((f) => f.model)).toEqual(['scripted', 'scripted']);
    // The ratings: served here as by the Worker. One model against itself counts, and moves nothing.
    expect(listed.rated).toBe(true);
    const rated = async (path: string) => { const r = await fetch(`${hosted.url}${path}`); return [r.status, await r.json()]; };
    expect(await rated('/api/ratings')).toEqual([200, { models: [], matches: 0 }]);
    expect(await rated(`/api/matches/${id}/ratings`)).toEqual([200, { changes: [] }]);
    expect((await rated('/api/ratings/model?name=scripted'))[0]).toBe(404);
    await page.goto(`${hosted.url}/matches`);
    const card = page.locator(`article.match[data-id="${id}"]`);
    await card.waitFor();
    expect((await card.innerText()).replace(/\s+/g, ' ')).toMatch(/faultline .*red scripted \d\w\w=? blue scripted \d\w\w=? .*1,500 \/ 1,500 .*\$0\.00/);
    expect(await card.locator('.place').allInnerTexts()).toEqual(listed.factions.map((f) => ['1st', '2nd'][f.place!] + (listed.factions[0].place === listed.factions[1].place ? '=' : '')));
    await page.screenshot({ path: join(root, 'out/hosted-gallery.png'), fullPage: true });
    await card.locator('a.watch').click();
    await page.waitForURL(`${hosted.url}/m/${id}`);
    await page.waitForFunction(() => (window as any).__arena?.ready, undefined, { timeout: 60_000 });
    expect(await arena(page, '[a.live, a.model.length]')).toEqual([null, 1500]);
    await page.evaluate(() => (window as any).__arena.controller.goTo(1499));
    await expect.poll(() => page.locator('#banner').innerText(), { timeout: 20_000 }).toMatch(/^Match over: /);
    expect(await page.locator('#live').isHidden()).toBe(true);
    await page.screenshot({ path: join(root, 'out/hosted-replay.png') });

    // The replay the API hands out is the file kept on disk, and it verifies.
    const bytes = new Uint8Array(await (await fetch(`${hosted.url}/api/matches/${id}/replay`)).arrayBuffer());
    expect(Buffer.from(bytes).equals(readFileSync(join(hosted.outDir, `${id}.replay.gz`)))).toBe(true);
    const replay = parseReplay(bytes);
    expect(replay.end).toMatchObject({ tick: 1500 });
    expect(await verifyReplay(replay)).toMatchObject({ ok: true });
    expect(w.broken).toEqual([]); // every page, script and map loaded, under /m/ too
    await context.close();
  }, 180_000);

  it('a model faction: live with ticks arriving, a late joiner, stopped by its creator; the key reaches nothing', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const w = await watchedPage(context), page = w.page;
    // The form only takes public https endpoints, as the hosted app must; the test's model server is on this machine,
    // so the address is swapped on the way out. Everything else, the key included, goes as the form sent it.
    let posted = '';
    await page.route('**/api/matches', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      posted = route.request().postData()!;
      await route.continue({ postData: posted.replace('https://models.example.com/v1', model.url) });
    });
    await page.goto(`${hosted.url}/new`);
    await page.waitForSelector('#maps input[name="map"]');
    const red = faction(page, 1);
    await red.locator('[data-f="adapter"]').selectOption('openai');
    await red.locator('[data-f="model"]').fill('stand-in-model');
    await red.locator('[data-f="baseUrl"]').fill('https://models.example.com/v1');
    await red.locator('[data-f="apiKey"]').fill(KEY);
    const id = await fillAndStart(page, 9000); // long enough that it is still running when it is stopped
    expect(JSON.parse(posted).factions[0]).toEqual({ name: 'red', adapter: 'openai', model: 'stand-in-model', baseUrl: 'https://models.example.com/v1', apiKey: KEY, vision: false });

    // Live: the mark says so, the creator has a Stop button, and the tick count climbs.
    await page.waitForSelector('#live[data-phase="running"]', { timeout: 90_000 });
    expect(await page.locator('#live b').innerText()).toBe('LIVE');
    expect(await page.locator('#stop').innerText()).toBe('Stop match');
    const before = await arena<number>(page, 'a.model.length');
    await expect.poll(() => arena<number>(page, 'a.model.length'), { timeout: 30_000 }).toBeGreaterThan(before + 100);
    expect(await arena(page, 'a.controller.live.following')).toBe(true);
    await page.screenshot({ path: join(root, 'out/hosted-live.png') });
    expect((await gallery()).running!.map((m) => [m.id, m.status])).toEqual([[id, 'running']]);

    // Someone else opens the link mid-match. The server no longer holds the first lines, so they come from the
    // replay so far; this tab has no stop token, so no Stop button.
    const other = await watchedPage(await browser.newContext({ viewport: { width: 1280, height: 800 } }));
    await other.page.goto(`${hosted.url}/m/${id}`);
    await other.page.waitForSelector('#live[data-phase="running"]', { timeout: 60_000 });
    expect(JSON.parse(other.frames[0])).toMatchObject({ type: 'gap', replayUrl: `/api/matches/${id}/replay` });
    expect(await other.page.locator('#stop').count()).toBe(0);

    // The creator stops it: it ends at the next wake-up, short of its tick cap, and both tabs see the same match.
    await page.locator('#stop').click();
    await page.waitForSelector('#live[data-phase="done"]', { timeout: 60_000 });
    await other.page.waitForSelector('#live[data-phase="done"]', { timeout: 60_000 });
    const last = w.frames.map((f) => JSON.parse(f)).pop();
    expect(last).toMatchObject({ type: 'status', phase: 'done', result: { stopped: 'stop-requested' } });
    const ticks: number = last.result.ticks;
    expect(ticks).toBeLessThan(9000);
    expect(await arena(page, 'a.model.length')).toBe(ticks);
    expect(await arena(other.page, 'a.model.length')).toBe(ticks);
    await page.keyboard.press('End');
    await expect.poll(() => page.locator('#banner').innerText(), { timeout: 20_000 }).toMatch(/^Match over: /);
    expect(await page.locator('#stop').isHidden()).toBe(true);
    expect(await page.locator('#live').getAttribute('title')).toMatch(/red: unknown · blue: \$0\.00/); // no list price for this model
    await expect.poll(async () => (await info(id)).status, { timeout: 20_000 }).toBe('done');

    // The replay verifies, and holds what the agent said with the key scrubbed out of it.
    const bytes = new Uint8Array(await (await fetch(`${hosted.url}/api/matches/${id}/replay`)).arrayBuffer());
    const replay = parseReplay(bytes);
    expect(replay.header.factions.map((f) => f.model)).toEqual(['stand-in-model', 'scripted']);
    expect(JSON.stringify(replay.wakes[0])).toContain('My key is Bearer [key]');
    expect(await verifyReplay(replay)).toMatchObject({ ok: true });
    expect(model.calls).toBeGreaterThan(3);

    // The key: in the one request that carried it, and in nothing that came back, was stored, or was logged.
    await page.goto(`${hosted.url}/m/${id}`); // the finished match again, as a replay, so the browser fetches that too
    await page.waitForFunction(() => (window as any).__arena?.ready, undefined, { timeout: 60_000 });
    const marker = 'E2E-0123456789';
    expect(posted).toContain(KEY);
    for (const tab of [w, other]) {
      const seen = await tab.everything();
      expect(seen.length).toBeGreaterThan(100_000);
      expect(seen).not.toContain(marker);
      expect(tab.broken).toEqual([]);
    }
    expect(gunzipSync(bytes).toString('utf8')).not.toContain(marker);
    const stored = readdirSync(hosted.outDir).map((f) => { const b = readFileSync(join(hosted.outDir, f)); return f + (f.endsWith('.gz') ? gunzipSync(b).toString('utf8') : b.toString('utf8')); });
    expect(stored.some((s) => s.startsWith(`${id}.replay.gz`))).toBe(true);
    expect(stored.join('\n')).not.toContain(marker);
    expect(logs.join('\n')).not.toContain(marker);
    expect(JSON.stringify([await info(id), await gallery()])).not.toContain(marker);
    expect((await info(id)).rated).toBe(false); // its own base URL, and stopped by hand
    expect(JSON.stringify(await context.storageState())).not.toContain(marker);
    await context.close();
  }, 240_000);
});
