// Live mode in a real browser, fed by the recorded-replay source (?live=): waiting through prep, following the
// newest tick, scrubbing away and coming back, inspecting mid-match, and ending as the plain explorer.
//
// The test owns the time. The source sends a batch when told to (`feed=hand`), and playback moves when told to
// (`clock=hand`), so what has arrived and where playback stands are the same on any machine. Following a match plays
// in real time by design, and playback time comes with the frames drawn: on a machine that draws two frames a second
// a few seconds of catching up took longer than any wait this test could reasonably have.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseReplay } from '../src/replay/reader';
import { ReplayModel } from '../viewer/src/model';
import { timelineEvents } from '../viewer/src/timeline';
import { agentMatch } from './fixtures/agent-match';
import { copyViewerDist } from './viewer-build';

const root = join(__dirname, '..');
let server: http.Server, browser: Browser, page: Page, url: string, whole: ReplayModel;
const errors: string[] = [];
const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arena-live-page-'));
  const replay = join(dir, 'live.replay.gz'), dist = join(dir, 'dist');
  const bytes = await agentMatch(400);
  writeFileSync(replay, bytes);
  whole = new ReplayModel(parseReplay(bytes));
  // Built into a folder of its own: other viewer tests build viewer/dist at the same time.
  copyViewerDist(dist);
  server = http.createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (path === '/replay.gz' || path === '/api/matches/abc/replay') { res.writeHead(200); res.end(readFileSync(replay)); return; }
    // The hosted API's status for two matches: `abc` still running (but this server has no stream), `over` finished.
    const status = path === '/api/matches/abc' ? 'running' : path === '/api/matches/over' ? 'done' : path === '/api/matches/prep' ? 'prep' : null;
    // `prep` has its voxel overview already (made as the match began).
    const overviewUrl = path === '/api/matches/prep' ? '/api/matches/prep/poster?view=overview&v=5' : null;
    if (status) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: path.slice(13), status, replayUrl: '/api/matches/abc/replay', overviewUrl, error: null })); return; }
    if (path === '/api/matches/prep/poster') { res.writeHead(200, { 'content-type': 'image/png' }); res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==', 'base64')); return; }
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
}, 120_000);

afterAll(async () => { await browser?.close(); server?.close(); });

const arena = <T>(f: string): Promise<T> => page.evaluate(`(() => { const a = window.__arena; return ${f}; })()`) as Promise<T>;
const until = (f: string, timeout = 60_000) => page.waitForFunction(`(() => { const a = window.__arena; return a && (${f}); })()`, undefined, { timeout });
/** The source sends its next batches (20 ticks each) now. */
const send = (batches: number) => page.evaluate((n) => (window as any).__arena.live.source.send(n), batches);
/** Playback time passes, a twentieth of a second at a time, until `f` holds (or a simulated five minutes have gone). True if it came to hold. */
const playUntil = (f: string) => arena<boolean>(`(() => { for (let i = 0; i < 6000 && !(${f}); i++) a.controller.pass(50); return !!(${f}); })()`);

describe('viewer, live', () => {
  it('waits through prep with no ticks, saying so', async () => {
    // Batches of 20 ticks, sent when the test says; until the first, the match is in prep.
    await page.goto(`${url}?live=replay.gz&batch=20&feed=hand&clock=hand`);
    await page.waitForFunction(() => /prep/.test(document.getElementById('message')!.textContent ?? ''));
    expect(await page.locator('#message').isVisible()).toBe(true);
    expect(await page.locator('#message').innerText()).toMatch(/^LIVE · prep: the agents are writing their programs/);
    expect(await page.evaluate(() => (window as any).__arena)).toBeUndefined();
  });

  it('opens on the first ticks and follows the newest, playing through each batch', async () => {
    await page.evaluate(() => (window as any).__live.source.send(1));
    await until('a.ready === true');
    expect(await page.locator('#message').isVisible()).toBe(false);
    expect(await arena('a.controller.live.following')).toBe(true);
    expect(await arena('[a.model.length, a.controller.state.tick]')).toEqual([20, 0]);
    await page.evaluate(() => { const a = (window as any).__arena; a.seen = []; a.controller.onChange((s: any) => a.seen.push(s.tick)); });
    expect(await send(9)).toBe(9);
    expect(await arena('a.controller.state.tick')).toBe(0); // arriving does not move playback: time does
    expect(await playUntil('a.controller.state.tick === 199')).toBe(true);
    expect(await arena('a.model.length')).toBe(200);
    expect(await arena('a.controller.length')).toBe(200);
    expect(await page.locator('#live').innerText()).toMatch(/LIVE\s+running · tick 200 \/ \d+/);
    expect(await page.locator('#live').getAttribute('data-phase')).toBe('running');
    expect(await page.locator('#follow').getAttribute('aria-pressed')).toBe('true');
    expect(await page.locator('#play').getAttribute('aria-label')).toBe('Pause');
    await page.waitForFunction(() => /^199\s*\/\s*199$/.test(document.getElementById('tick')!.innerText));
    expect(await page.locator('#scrub').evaluate((el: HTMLInputElement) => [el.max, el.value])).toEqual(['199', '199']);
    expect(await page.locator('#banner').innerText()).toBe('');
    // Played, not jumped: it passed through most of the ticks on the way, never many at once.
    const seen = await arena<number[]>('a.seen');
    const steps = seen.map((t, i) => t - (seen[i - 1] ?? seen[0])).filter((d) => d !== 0);
    expect(Math.min(...steps)).toBeGreaterThan(0);
    expect(new Set(seen).size).toBeGreaterThan(40);
    // The timeline strip and the agent feed have what has happened so far, and no more.
    const soFar = timelineEvents(whole).filter((e) => e.frame < 200 && e.kind !== 'wake').length;
    expect(await arena('a.controller.events({}).filter((e) => e.kind !== "wake").length')).toBe(soFar);
    expect(await arena('a.feed.wakes(0).length')).toBeLessThan(whole.replay.wakes.filter((w) => w.faction === 0).length);
    expect(await arena('a.feed.wakes(0).length')).toBe(whole.replay.wakes.filter((w) => w.faction === 0 && w.tick < 200).length);
  });

  it('the inspector and a faction\'s view work mid-match', async () => {
    const unit = await arena<number>('a.model.units(199).find((u) => u.kind === "bot").id');
    await page.evaluate((id) => { const c = (window as any).__arena.controller; c.select(id); c.openInspector(true); }, unit);
    await page.waitForSelector('#inspector .hex .row');
    await page.waitForFunction(() => document.getElementById('inspector')!.dataset.frame === '199');
    expect(await page.locator('#inspector').innerText()).toContain('At the end of tick 199.');
    expect(await arena('a.controller.live.following')).toBe(true); // looking does not stop following
    const seen = await page.evaluate(async () => { const v = await (window as any).__arena.controller.inspect(); return { frame: v.frame, state: v.state, bytes: v.memory.length }; });
    expect(seen).toEqual({ frame: 199, state: 'unit', bytes: 65536 });
    await page.evaluate(() => (window as any).__arena.controller.setView(0));
    await until('a.sight.now().sight && a.sight.now().sight.frame === 199 && !a.sight.now().error');
    // The note is drawn on the next frame: wait for it rather than read it once.
    await expect.poll(() => page.locator('#viewnote').innerText()).toMatch(/^As [\w ]+ knew it/);
    await page.evaluate(() => { const c = (window as any).__arena.controller; c.setView('truth'); c.openInspector(false); });
    mkdirSync(join(root, 'out'), { recursive: true });
    await page.screenshot({ path: join(root, 'out/viewer-live.png') });
  });

  it('scrubbing back stops following; the match goes on arriving and the bar grows', async () => {
    await page.locator('#scrub').evaluate((el: HTMLInputElement) => { el.value = '50'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(await arena('a.controller.live.following')).toBe(false);
    expect(await arena('a.controller.state.playing')).toBe(false);
    expect(await page.locator('#follow').getAttribute('aria-pressed')).toBe('false');
    await send(3);
    expect(await arena('a.model.length')).toBe(260);
    expect(await playUntil('false')).toBe(false); // however long it is left
    expect(await arena('a.controller.state.tick')).toBe(50);
    await page.waitForFunction(() => (document.getElementById('scrub') as HTMLInputElement).max === '259' && /^50\s*\/\s*259$/.test(document.getElementById('tick')!.innerText));
    // The inspector still answers for a frame that arrived after the re-simulation was started.
    const length = await arena<number>('a.model.length');
    expect(await page.evaluate(async (f) => { const a = (window as any).__arena; const u = a.model.units(f).find((x: any) => x.kind === 'bot'); return (await a.controller.inspect(u.id, f)).frame; }, length - 1)).toBe(length - 1);
  });

  it('End (or the Live button) follows again, and at the end the banner shows the result', async () => {
    await page.keyboard.press('End');
    expect(await arena('a.controller.live.following')).toBe(true);
    expect(await playUntil('a.controller.state.tick === 259')).toBe(true);
    expect(await arena('a.controller.state.playing')).toBe(true); // waiting at the newest tick for the next
    await page.locator('#scrub').evaluate((el: HTMLInputElement) => { el.value = '200'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(await arena('a.controller.live.following')).toBe(false);
    await page.locator('#follow').click();
    expect(await arena('a.controller.live.following')).toBe(true);
    expect(await send(100)).toBe(7); // the rest of the match, and the word that it is over
    expect(await arena('[a.model.length, a.controller.live.phase, a.live.source.finished]')).toEqual([400, 'done', true]);
    expect(await playUntil('a.controller.state.tick === 399 && !a.controller.state.playing')).toBe(true);
    expect(await arena('a.controller.live.following')).toBe(false);
    await page.waitForFunction(() => /^Match over: /.test(document.getElementById('banner')!.innerText));
    expect(await page.locator('#banner').innerText()).toMatch(/^Match over: 1st/);
    expect(await page.locator('#live').innerText()).toMatch(/ENDED\s+tick 400/);
    expect(await page.locator('#follow').isVisible()).toBe(false);
    expect(await page.locator('#play').getAttribute('aria-label')).toBe('Play');
    await page.waitForFunction(() => /^399\s*\/\s*399$/.test(document.getElementById('tick')!.innerText));
    expect(await page.locator('#factions .place').allInnerTexts()).toEqual(expect.arrayContaining([expect.stringMatching(/^1st/)]));
  });

  it('is then the explorer of the whole match, the same as the file', async () => {
    expect(await arena('a.model.length')).toBe(whole.length);
    const events = timelineEvents(whole);
    expect(await arena('a.controller.events({}).map((e) => [e.index, e.kind, e.frame, e.text])')).toEqual(events.map((e) => [e.index, e.kind, e.frame, e.text]));
    expect(await arena('a.model.standing(399)')).toEqual(JSON.parse(JSON.stringify(whole.standing(399))));
    expect(await arena('a.model.events.length')).toBe(whole.events.length);
    // Every hash the replay holds was checked by the re-simulation as the match came in.
    await until('a.resim.status() && a.resim.status().length === 400 && a.resim.status().checked === a.resim.status().hashes', 30_000);
    expect(await arena('a.resim.status().mismatches')).toEqual([]);
    expect(await arena('a.resim.status().hashes')).toBe(whole.replay.hashes.length);
    // Ordinary playback from the start works as for any replay.
    await page.locator('#scrub').evaluate((el: HTMLInputElement) => { el.value = '10'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.locator('#play').click();
    await page.evaluate(() => (window as any).__arena.controller.pass(500)); // half a second at ten ticks a second
    expect(await arena('a.controller.state.tick')).toBe(15);
    await page.locator('#play').click();
    expect(await arena('a.controller.state.playing')).toBe(false);
    expect(await arena('a.controller.live.following')).toBe(false);
    expect(errors).toEqual([]);
  });

  it('joined late: says it is catching up, with Live unlit, waits at the newest tick so far, and is at the live edge once the history is in', async () => {
    // A watcher joining at tick 200 is sent the match so far first, with no status among it (cloud/src/room.ts).
    await page.goto(`${url}?live=replay.gz&batch=20&feed=hand&clock=hand&join=200`);
    await until('a.ready === true');
    expect(await arena('[a.controller.live.following, a.controller.live.catchingUp]')).toEqual([true, true]);
    await page.waitForFunction(() => /catching up/.test(document.getElementById('live')!.innerText));
    expect(await page.locator('#follow').innerText()).toBe('Catching up…');
    expect(await page.locator('#follow').getAttribute('aria-pressed')).toBe('false');
    expect(await page.locator('#follow').evaluate((b) => b.classList.contains('on'))).toBe(false);
    await page.evaluate(() => { const a = (window as any).__arena; a.seen = []; a.controller.onChange((s: any) => a.seen.push(s.tick)); });
    // More of the history: not played through, but waited at.
    expect(await send(4)).toBe(4);
    await arena('a.controller.pass(50)');
    expect(await arena('[a.model.length, a.controller.state.tick, a.controller.live.catchingUp]')).toEqual([100, 99, true]);
    // The last of the history, and the status after it: straight to the live edge, Live lit.
    expect(await send(5)).toBe(5);
    expect(await arena('[a.model.length, a.controller.live.phase, a.controller.live.catchingUp, a.controller.live.following]')).toEqual([200, 'running', false, true]);
    expect(await arena('a.controller.state.tick')).toBe(199);
    expect(new Set(await arena<number[]>('a.seen')).size).toBeLessThan(10); // jumped, never played through
    await page.waitForFunction(() => /running · tick 200/.test(document.getElementById('live')!.innerText));
    expect(await page.locator('#follow').innerText()).toBe('Live');
    expect(await page.locator('#follow').getAttribute('aria-pressed')).toBe('true');
    // From here on each batch is played through as usual.
    await send(1);
    await arena('a.controller.pass(50)');
    expect(await arena('a.controller.state.tick')).toBeLessThan(219);
    expect(await playUntil('a.controller.state.tick === 219')).toBe(true);
    expect(await arena('a.controller.live.catchingUp')).toBe(false);
  });

  it('a hosted match: asks the API on the same origin, and falls back to the replay when there is no stream', async () => {
    // This server has no WebSocket: the live stream cannot be had, as when a match ended a moment ago and the server has let go of its events.
    const asked: string[] = [];
    page.on('websocket', (ws) => asked.push(ws.url()));
    await page.goto(`${url}?match=abc`);
    await until('a.ready === true');
    expect(asked[0]).toBe(`${url.replace('http', 'ws')}api/matches/abc/live`);
    expect(await arena('a.live')).toBeNull();
    expect(await arena('a.controller.live')).toBeNull();
    expect(await arena('a.model.length')).toBe(400);
    expect(await page.locator('#live').isVisible()).toBe(false);
  });

  it('a hosted match not under way yet shows its voxel overview behind the words, never the map drawn flat', async () => {
    // A stream that opens and says nothing yet: the page waits, as through a long prep.
    await page.routeWebSocket(/\/api\/matches\/prep\/live$/, () => { /* silent */ });
    await page.goto(`${url}?match=prep`);
    await page.waitForSelector('#message.pictured');
    expect(await page.locator('#message').isVisible()).toBe(true);
    expect(await page.locator('#message').evaluate((e) => getComputedStyle(e).backgroundImage)).toContain('/api/matches/prep/poster?view=overview&v=5');
    // A match without one yet waits on plain ground.
    await page.goto(`${url}?match=abc`);
    await until('a.ready === true');
    expect(await page.locator('#message').evaluate((e) => e.classList.contains('pictured'))).toBe(false);
  });

  it('a hosted match that is over opens on its replay without asking for a stream; one that does not exist says so', async () => {
    const asked: string[] = [];
    page.on('websocket', (ws) => asked.push(ws.url()));
    await page.goto(`${url}?match=over`);
    await until('a.ready === true');
    expect(await arena('[a.live, a.model.length]')).toEqual([null, 400]);
    expect(asked).toEqual([]);
    await page.goto(`${url}?match=nothing`);
    await page.waitForSelector('#message:not([hidden])');
    expect(await page.locator('#message').innerText()).toBe('There is no match at this address.');
    expect(asked).toEqual([]);
  });

  it('while the match waits on its agents: says who on the map, and shows what they are doing at the top of the feed', async () => {
    await page.goto(`${url}?live=replay.gz&batch=20&feed=hand&clock=hand&agents=live&frame=full`);
    await page.waitForFunction(() => (window as any).__live);
    await page.evaluate(() => (window as any).__live.source.send(1));
    await until('a.ready === true');
    expect(await page.locator('#waiting').isVisible()).toBe(false);
    await send(4); // up to tick 100, whose wake-ups are under way: their activity has come, their lines not yet
    await page.locator('#waiting').waitFor({ state: 'visible' });
    expect(await page.locator('#waiting').innerText()).toMatch(/^Waiting on .+ and .+ and .+\n?\s*\d+:\d\d/);
    expect(await page.locator('#live').innerText()).toMatch(/waiting on/);
    expect(await page.locator('#feed-toggle').getAttribute('class')).toMatch(/busy/);
    expect(await page.locator('#feed').isVisible()).toBe(false);
    await page.locator('#waiting').click();
    await page.locator('#now').waitFor({ state: 'visible' });
    expect(await page.locator('#now .agent').count()).toBe(3);
    expect(await page.locator('#now .agent').first().innerText()).toMatch(/at work for \d+:\d\d · woken at 0:10/);
    expect(await page.locator('#now li').count()).toBeGreaterThan(3);
    expect(await page.locator('#feed-events h3').innerText()).toMatch(/events/i); // the events are still there, under it
    // What a model wrote is text on the page, never HTML.
    expect(await page.evaluate(() => (window as any).__pwned)).toBeUndefined();
    await send(1);
    await page.locator('#waiting').waitFor({ state: 'hidden' });
    expect(await page.locator('#now').isVisible()).toBe(false);
    expect(await page.locator('#feed-toggle').getAttribute('class')).not.toMatch(/busy/);
  });
});
