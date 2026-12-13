// The hosted app end to end, on the local stand-in for the Worker (scripts/dev-hosted.ts): the real pages in a real
// browser, the real API shapes, real runner processes. Set up a match, watch it live, stop it, find it in the
// gallery, open its replay; and a model faction, whose gateway token must reach nothing but the gateway.
//
// Nothing here races the clock. A match with a model faction goes forward only when the test answers that faction's
// wake-ups (see `standIn`), so it is at a known tick whenever the test looks, and can neither end nor run on while a
// slow browser is still loading. A match of scripted factions cannot be held like that, so it is not watched live:
// it is waited for, then opened as a replay. Waits are for things that must happen, however long the machine takes.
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
const KEY = 'sk-fake-E2E-0123456789-must-not-leak'; // the runners' gateway token: the one secret there is
let hosted: Hosted, browser: Browser, gateway: http.Server;
const logs: string[] = [], models: StandIn[] = [];
interface StandIn { name: string; url: string; calls: number; parked(): Promise<void>; pass(n: number): Promise<void>; letRun(): void; close(): void }

/** A stand-in for a model behind the gateway, answered by hand. A prep session is answered at once. A wake-up of
 *  the match is held until the test lets it go, and the match waits with it: factions are woken every
 *  `wakeInterval` (100) ticks, and everything up to a wake-up has been sent to the watchers by the time it is asked.
 *  Every answer repeats the token it was sent, as text the agent will "say": the worst an endpoint can do to a scrubber. */
async function standIn(): Promise<StandIn> {
  const held: (() => void)[] = [];
  let arrived: (() => void) | null = null, free = false;
  const out: StandIn = {
    name: `lab/stand-in-model-${models.length + 1}`, url: '', calls: 0,
    /** Resolves once the match stands at a wake-up that has not been answered. */
    async parked(): Promise<void> { while (!held.length) await new Promise<void>((ok) => { arrived = ok; }); },
    /** Answer the next `n` wake-ups, each as it is asked. */
    async pass(n: number): Promise<void> { for (let i = 0; i < n; i++) { await out.parked(); held.shift()!(); } },
    /** Answer every wake-up from now on: the match runs to its end. */
    letRun(): void { free = true; for (const answer of held.splice(0)) answer(); },
    close: () => { server.closeAllConnections(); server.close(); },
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8').on('data', (chunk: string) => { body += chunk; });
    req.on('end', () => {
      const answer = () => {
        out.calls++;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: `Holding position. My key is ${req.headers.authorization}` } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }));
      };
      if (free || body.includes('This is your prep session')) return answer();
      held.push(answer);
      arrived?.();
      arrived = null;
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  out.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  models.push(out);
  return out;
}

beforeAll(async () => {
  const work = mkdtempSync(join(tmpdir(), 'ore-war-hosted-'));
  copyViewerDist(join(work, 'dist'));
  // Few events are kept for late joiners, so one who joins mid-match is sent a `gap` and must fill it from the replay.
  // The runners' gateway: one address for the whole run, passing each call on to the stand-in of the model it names.
  gateway = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks), to = models.find((m) => m.name === (JSON.parse(body.toString('utf8')) as { model: string }).model);
      if (!to) { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":{"message":"no such model"}}'); return; }
      void fetch(`${to.url}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: String(req.headers.authorization) }, body })
        .then(async (r) => { res.writeHead(r.status, { 'content-type': 'application/json' }); res.end(await r.text()); }, () => { res.writeHead(502); res.end('{}'); });
    });
  });
  await new Promise<void>((ok) => gateway.listen(0, '127.0.0.1', ok));
  const runnerEnv = { AI_GATEWAY_URL: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1`, CLOUDFLARE_API_TOKEN: KEY };
  hosted = await startHosted({ port: 0, dist: join(work, 'dist'), outDir: join(work, 'hosted'), runnerEnv, keepLinesEvents: 3, log: (l) => logs.push(l) });
  browser = await chromium.launch();
  mkdirSync(join(root, 'out'), { recursive: true });
}, 120_000);
afterAll(async () => { await browser?.close(); await hosted?.close(); for (const m of models) m.close(); gateway?.closeAllConnections(); gateway?.close(); });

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

/** Choose the map and the tick cap and press Start. The match is running from here on; its id is in the link offered. */
async function setUp(page: Page, tickCap: number): Promise<string> {
  await page.locator('#maps input[value="faultline"]').check();
  await page.locator('#tick-cap').fill(String(tickCap));
  await page.locator('#start').click();
  await page.waitForSelector('#done:not([hidden])', { timeout: 60_000 });
  return /\/m\/([a-z0-9]{16})$/.exec((await page.locator('#watch-go').getAttribute('href'))!)![1];
}
/** Follow the link the setup page offers, to the watch page at /m/<id>. */
async function watch(page: Page, id: string): Promise<void> {
  await page.locator('#watch-go').click();
  await page.waitForURL(`${hosted.url}/m/${id}`);
}
/** Make red a model faction on the setup page: its model's name is all the form asks for. Returns what the form posted. */
async function modelFaction(page: Page, model: StandIn): Promise<() => string> {
  let posted = '';
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/matches')) posted = r.postData()!; });
  await page.goto(`${hosted.url}/new`);
  await page.waitForSelector('#maps input[name="map"]');
  const red = faction(page, 1);
  await red.locator('[data-f="adapter"]').selectOption('gateway');
  await red.locator('[data-f="model"]').fill(model.name);
  return () => posted;
}
const length = (page: Page) => arena<number>(page, 'a.model.length');

describe('the hosted app, end to end on the local stand-in', () => {
  it('a scripted match: set up, run to its end, listed in the gallery, opened as a replay that verifies', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const w = await watchedPage(context), page = w.page;
    await page.goto(`${hosted.url}/new`);
    await page.waitForSelector('#maps input[name="map"]');
    await faction(page, 1).locator('[data-f="adapter"]').selectOption('scripted');
    const id = await setUp(page, 1500);

    // Nothing holds a scripted match back, so whether a browser would catch it still running is a matter of luck:
    // it is left to finish (the next two tests watch a match live).
    await expect.poll(async () => (await info(id)).status, { timeout: 120_000 }).toBe('done');

    // The gallery lists it, with places counted for people, and its link opens the explorer on the saved replay.
    // It runs to the cap, or ends sooner if a base falls first: the seed is new for each match.
    const listed = (await gallery()).matches.find((m) => m.id === id)!, ticks = listed.ticks;
    expect(listed).toMatchObject({ status: 'done', map: 'faultline', tickCap: 1500, replayUrl: `/api/matches/${id}/replay` });
    expect(ticks).toBeGreaterThan(0);
    expect(ticks).toBeLessThanOrEqual(1500);
    expect(listed.factions.map((f) => f.model)).toEqual(['scripted', 'scripted']);
    // The ratings: served here as by the Worker. A single match does not count: only rated series do.
    expect(listed.rated).toBe(false);
    const rated = async (path: string) => { const r = await fetch(`${hosted.url}${path}`); return [r.status, await r.json()]; };
    expect(await rated('/api/ratings')).toEqual([200, { models: [], matches: 0 }]);
    expect(await rated(`/api/matches/${id}/ratings`)).toEqual([200, { changes: [] }]);
    expect((await rated('/api/ratings/model?name=scripted'))[0]).toBe(404);
    await page.goto(`${hosted.url}/matches`);
    const card = page.locator(`article.match[data-id="${id}"]`);
    await card.waitFor();
    expect((await card.innerText()).replace(/\s+/g, ' ')).toMatch(new RegExp(`faultline .*red scripted \\d\\w\\w=? blue scripted \\d\\w\\w=? .*${ticks.toLocaleString('en-US')} / 1,500 .*\\$0\\.00`));
    expect(await card.locator('.place').allInnerTexts()).toEqual(listed.factions.map((f) => ['1st', '2nd'][f.place!] + (listed.factions[0].place === listed.factions[1].place ? '=' : '')));
    await page.screenshot({ path: join(root, 'out/hosted-gallery.png'), fullPage: true });
    await card.locator('a.watch').click();
    await page.waitForURL(`${hosted.url}/m/${id}`);
    await page.waitForFunction(() => (window as any).__arena?.ready, undefined, { timeout: 60_000 });
    expect(await arena(page, '[a.live, a.model.length]')).toEqual([null, ticks]);
    await page.evaluate((t) => (window as any).__arena.controller.goTo(t - 1), ticks);
    await expect.poll(() => page.locator('#banner').innerText(), { timeout: 60_000 }).toMatch(/^Match over: /);
    expect(await page.locator('#live').isHidden()).toBe(true);
    await page.screenshot({ path: join(root, 'out/hosted-replay.png') });

    // The replay the API hands out is the file kept on disk, and it verifies.
    const bytes = new Uint8Array(await (await fetch(`${hosted.url}/api/matches/${id}/replay`)).arrayBuffer());
    expect(Buffer.from(bytes).equals(readFileSync(join(hosted.outDir, `${id}.replay.gz`)))).toBe(true);
    const replay = parseReplay(bytes);
    expect(replay.end).toMatchObject({ tick: ticks });
    expect(await verifyReplay(replay)).toMatchObject({ ok: true });
    expect(w.broken).toEqual([]); // every page, script and map loaded, under /m/ too
    await context.close();
  }, 300_000);

  it('a model faction, watched live to the end of the match', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const w = await watchedPage(context), page = w.page, model = await standIn();
    await modelFaction(page, model);
    const id = await setUp(page, 300);
    await watch(page, id);

    // The watch page follows the match as it runs (not a replay loaded afterwards). It stands at its second
    // wake-up, with tick 100 next, until the page has all of it.
    await model.pass(1);
    await model.parked();
    await page.waitForSelector('#live[data-phase="running"]', { timeout: 120_000 });
    expect(await arena(page, 'a.live !== null')).toBe(true);
    expect(await page.locator('#brand b').innerText()).toBe('ORE WAR');
    await expect.poll(() => length(page), { timeout: 60_000 }).toBe(100);
    expect(await arena(page, 'a.controller.live.following')).toBe(true);

    // Let go, it runs to its tick cap, and the page ends as the explorer of the whole match.
    model.letRun();
    await page.waitForSelector('#live[data-phase="done"]', { timeout: 120_000 });
    expect(await page.locator('#live').innerText()).toMatch(/ENDED\s*tick 300 \/ 300/);
    expect(await length(page)).toBe(300);
    // End goes to the last tick, where the result is.
    await page.keyboard.press('End');
    await expect.poll(() => page.locator('#banner').innerText(), { timeout: 60_000 }).toMatch(/^Match over: /);
    expect(await page.locator('#stop').isHidden()).toBe(true); // the creator's button goes when the match is over
    const events = w.frames.map((f) => JSON.parse(f));
    expect(events.filter((e) => e.type === 'status').map((e) => e.phase)).toContain('running');
    const last = events[events.length - 1];
    expect(last).toMatchObject({ type: 'status', phase: 'done', result: { ticks: 300 } });
    expect(last.result.stopped).toBeUndefined();
    await expect.poll(async () => (await info(id)).status, { timeout: 60_000 }).toBe('done');
    expect(w.broken).toEqual([]);
    await context.close();
  }, 300_000);

  it('a model faction: live with ticks arriving, a late joiner, stopped by its creator; the key reaches nothing', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const w = await watchedPage(context), page = w.page, model = await standIn();
    const posted = await modelFaction(page, model);
    const id = await setUp(page, 9000); // far more than it will be let run
    await watch(page, id);
    expect(JSON.parse(posted()).factions[0]).toEqual({ name: 'red', adapter: 'gateway', model: model.name, vision: false });

    // Live: the mark says so, the creator has a Stop button, and the tick count climbs.
    // Three wake-ups answered: the match stands at its fourth, 300 ticks in.
    await model.pass(3);
    await model.parked();
    await page.waitForSelector('#live[data-phase="running"]', { timeout: 120_000 });
    expect(await page.locator('#live b').innerText()).toBe('LIVE');
    expect(await page.locator('#stop').innerText()).toBe('Stop match');
    await expect.poll(() => length(page), { timeout: 60_000 }).toBe(300);
    await model.pass(2);
    await expect.poll(() => length(page), { timeout: 60_000 }).toBe(500);
    await model.parked();
    expect(await arena(page, 'a.controller.live.following')).toBe(true);
    await page.screenshot({ path: join(root, 'out/hosted-live.png') });
    expect((await gallery()).running!.map((m) => [m.id, m.status])).toEqual([[id, 'running']]);

    // Someone else opens the link mid-match. The server no longer holds the first lines, so they come from the
    // replay so far; this tab has no stop token, so no Stop button.
    const other = await watchedPage(await browser.newContext({ viewport: { width: 1280, height: 800 } }));
    await other.page.goto(`${hosted.url}/m/${id}`);
    await other.page.waitForSelector('#live[data-phase="running"]', { timeout: 120_000 });
    await expect.poll(() => length(other.page), { timeout: 60_000 }).toBe(500);
    expect(JSON.parse(other.frames[0])).toMatchObject({ type: 'gap', replayUrl: `/api/matches/${id}/replay` });
    expect(await other.page.locator('#stop').count()).toBe(0);

    // The creator stops it. The runner has the request before the wake-up it stands at is answered, so the match
    // ends at the next one, tick 600, far short of its tick cap; and both tabs see the same match.
    const [stopped] = await Promise.all([page.waitForResponse((r) => r.url().endsWith(`/api/matches/${id}/stop`), { timeout: 120_000 }), page.locator('#stop').click()]);
    expect(stopped.status()).toBe(202);
    await model.pass(1);
    await page.waitForSelector('#live[data-phase="done"]', { timeout: 120_000 });
    await other.page.waitForSelector('#live[data-phase="done"]', { timeout: 120_000 });
    const last = w.frames.map((f) => JSON.parse(f)).pop();
    expect(last).toMatchObject({ type: 'status', phase: 'done', result: { stopped: 'stop-requested', ticks: 600 } });
    expect(await length(page)).toBe(600);
    expect(await length(other.page)).toBe(600);
    await page.keyboard.press('End');
    await expect.poll(() => page.locator('#banner').innerText(), { timeout: 60_000 }).toMatch(/^Match over: /);
    expect(await page.locator('#stop').isHidden()).toBe(true);
    expect(await page.locator('#live').getAttribute('title')).toMatch(/red: unknown · blue: \$0\.00/); // no list price for this model
    await expect.poll(async () => (await info(id)).status, { timeout: 60_000 }).toBe('done');

    // The replay verifies, and holds what the agent said with the key scrubbed out of it.
    const bytes = new Uint8Array(await (await fetch(`${hosted.url}/api/matches/${id}/replay`)).arrayBuffer());
    const replay = parseReplay(bytes);
    expect(replay.header.factions.map((f) => f.model)).toEqual([model.name, 'scripted']);
    expect(JSON.stringify(replay.wakes[0])).toContain('My key is Bearer [key]');
    expect(await verifyReplay(replay)).toMatchObject({ ok: true });
    expect(model.calls).toBeGreaterThanOrEqual(7); // prep, and the six wake-ups let through

    // The token: at the gateway, and in nothing the browser sent or got back, nothing stored and nothing logged.
    await page.goto(`${hosted.url}/m/${id}`); // the finished match again, as a replay, so the browser fetches that too
    await page.waitForFunction(() => (window as any).__arena?.ready, undefined, { timeout: 60_000 });
    const marker = 'E2E-0123456789';
    expect(posted()).not.toContain(marker);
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
  }, 300_000);
});
