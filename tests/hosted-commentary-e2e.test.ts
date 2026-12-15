// A hosted match with a commentary, end to end on the local stand-in for the Worker (scripts/dev-hosted.ts): the
// real pages in a real browser, real runner processes, and a stand-in model endpoint playing a scripted
// commentator. The setup form asks for it, the watch page shows the commentary phase, then the notes, then plays
// the cut; the gallery marks the match; and the gateway token reaches nothing but the gateway. The request carries no key.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHosted, type Hosted } from '../scripts/dev-hosted';
import { validateNotes } from '../src/commentary/notes';
import type { MatchRequest } from '../src/server/protocol';
import { validateShots } from '../src/commentary/shots';
import { parseReplay } from '../src/replay/reader';
import { verifyReplay } from '../src/replay/verify';
import type { CreateMatchResponse, GalleryPage, MatchInfo } from '../src/server/api';
import { CUT_TITLE, fakeOpenAi, shortCommentary, type FakeModel } from './fixtures/commentary-script';
import { copyViewerDist } from './viewer-build';

const root = join(__dirname, '..');
const KEY = 'sk-fake-COMMENTATOR-9876543210-must-not-leak', MARKER = 'COMMENTATOR-9876543210';
let hosted: Hosted, browser: Browser, gateway: http.Server, current: FakeModel | null = null;
const logs: string[] = [], models: FakeModel[] = [];

beforeAll(async () => {
  const work = mkdtempSync(join(tmpdir(), 'ore-war-hosted-commentary-'));
  copyViewerDist(join(work, 'dist'));
  // The runners' gateway: one address for the whole run, passing each call on to the stand-in model of the test in hand.
  gateway = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      void fetch(`${current!.url}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: String(req.headers.authorization) }, body: Buffer.concat(chunks) })
        .then(async (r) => { res.writeHead(r.status, { 'content-type': 'application/json' }); res.end(await r.text()); }, () => { res.writeHead(502); res.end('{}'); });
    });
  });
  await new Promise<void>((ok) => gateway.listen(0, '127.0.0.1', ok));
  const runnerEnv = { AI_GATEWAY_URL: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1`, CLOUDFLARE_API_TOKEN: KEY };
  hosted = await startHosted({ port: 0, dist: join(work, 'dist'), outDir: join(work, 'hosted'), runnerEnv, log: (l) => logs.push(l) });
  browser = await chromium.launch();
  mkdirSync(join(root, 'out'), { recursive: true });
}, 120_000);
afterAll(async () => { await browser?.close(); await hosted?.close(); for (const m of models) m.close(); gateway?.closeAllConnections(); gateway?.close(); });

/** A tab whose every response body, socket frame and console line is kept, and whose failed loads are counted. */
async function watchedPage(context: BrowserContext) {
  const page = await context.newPage();
  const received: Promise<string>[] = [], frames: string[] = [], said: string[] = [], broken: string[] = [], addresses: string[] = [];
  page.on('request', (r) => addresses.push(r.url()));
  page.on('response', (r) => { if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) broken.push(`${r.status()} ${r.url()}`); });
  // Bodies of loads that finished: one cut off by the page going elsewhere never gives its body, and would hang.
  page.on('requestfinished', (q) => received.push(q.response().then((r) => r?.body() ?? Buffer.alloc(0)).then((b) => (b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b).toString('utf8') : b.toString('utf8')), () => '')));
  page.on('websocket', (ws) => ws.on('framereceived', (f) => frames.push(String(f.payload))));
  page.on('console', (m) => said.push(m.text()));
  page.on('pageerror', (e) => broken.push(String(e)));
  return { page, frames, said, broken, addresses, everything: async () => [...(await Promise.all(received)), ...frames, ...said, ...addresses].join('\n') };
}
const arena = <T>(page: Page, read: string): Promise<T> => page.evaluate(`(() => { const a = window.__arena; return a && a.ready ? (${read}) : null; })()`) as Promise<T>;
const info = async (id: string): Promise<MatchInfo> => (await fetch(`${hosted.url}/api/matches/${id}`)).json() as Promise<MatchInfo>;
const api = (path: string, init?: RequestInit) => fetch(`${hosted.url}${path}`, init);
const settled = (id: string) => expect.poll(async () => (await info(id)).status, { timeout: 90_000, interval: 250 }).toBe('done');
/** Start a match of two scripted factions with a commentary, through the API. */
async function create(_model: FakeModel, tickCap = 300): Promise<CreateMatchResponse> {
  const res = await api('/api/admin/matches', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
    map: 'faultline', rules: { tickCap }, factions: [{ name: 'red', adapter: 'scripted' }, { name: 'blue', adapter: 'scripted' }],
    commentary: { model: 'lab/stand-in-commentator' },
  }) });
  expect(res.status).toBe(201);
  return res.json() as Promise<CreateMatchResponse>;
}
async function standIn(script: Parameters<typeof fakeOpenAi>[0], gate?: Promise<void>): Promise<FakeModel> {
  const m = await fakeOpenAi(script, gate);
  models.push(m);
  current = m;
  return m;
}

describe('a hosted match with a commentary, end to end on the local stand-in', () => {
  it('asked for on the form, shown as a phase of the match, then its notes are on the page and its cut plays', async () => {
    // The commentator answers nothing until the page has been seen waiting for it. Its first note carries the key.
    let release!: () => void;
    const model = await standIn(shortCommentary(`The key is ${KEY}.`), new Promise<void>((ok) => { release = ok; }));
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const w = await watchedPage(context), page = w.page;
    let posted = '';
    page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/matches')) posted = r.postData()!; });
    await page.goto(`${hosted.url}/admin/new`);
    await page.waitForSelector('#maps input[name="map"]');
    // The form offers only model sides, random maps and Opus as commentator: the request is changed as it leaves the
    // page, to scripted sides on faultline and the stand-in commentator, so no model but the stand-in is called.
    await page.route('**/api/admin/matches', async (route) => {
      const body = JSON.parse(route.request().postData()!) as MatchRequest;
      body.map = 'faultline';
      body.factions = [{ name: 'red', adapter: 'scripted' }, { name: 'blue', adapter: 'scripted' }];
      delete body.spendCapUsd;
      body.commentary = { ...body.commentary!, model: 'lab/stand-in-commentator', budgets: { maxUsd: 3 } };
      await route.continue({ postData: JSON.stringify(body) });
    });
    await expect.poll(() => page.locator('#maps canvas').count(), { timeout: 60_000 }).toBeGreaterThan(0);
    await page.locator('#maps label.map:has(canvas) input').first().check();
    await page.locator('#tick-cap').fill('300');
    await page.locator('#c-tier').fill('4'); // Always
    await page.screenshot({ path: join(root, 'out/hosted-commentary-form.png'), fullPage: true });
    await page.locator('#start').click();
    await page.waitForSelector('#done:not([hidden])', { timeout: 60_000 });
    expect(JSON.parse(posted).commentary).toEqual({ model: 'anthropic/claude-opus-5.5', budgets: { maxUsd: 5 } });
    await page.locator('#watch-go').click();
    await page.waitForURL(/\/m\/[a-z0-9]{16}$/);
    const id = /\/m\/([a-z0-9]{16})$/.exec(page.url())![1];
    // That is the match's page, with the viewer small on it; the viewer on its own is where this test follows it.
    await page.waitForSelector(`#viewer-frame[src="/m/${id}?frame=small"]`, { state: 'attached', timeout: 60_000 });
    await page.goto(`${hosted.url}/m/${id}?frame=full`);

    // The match plays out and the page says its commentary is being written; its creator may still stop it.
    await page.waitForSelector('#live[data-phase="commentary"]', { timeout: 90_000 });
    expect(await page.locator('#live b').innerText()).toBe('COMMENTARY');
    expect(await page.locator('#live').innerText()).toMatch(/the match is over; the commentator is studying it/);
    expect(await arena(page, 'a.model.length')).toBe(300);
    expect(await page.locator('#stop').isVisible()).toBe(true);
    expect(await page.locator('#follow').isHidden()).toBe(true);
    expect(await page.locator('#watch-cut').count()).toBe(0);
    await page.screenshot({ path: join(root, 'out/hosted-commentary-phase.png') });
    // The server has the replay already, lists the match as going on, and has no notes yet.
    const during = await info(id);
    expect(during).toMatchObject({ status: 'commentary', ticks: 300, commentary: { state: 'running', model: 'lab/stand-in-commentator', notesUrl: null, shotsUrl: null } });
    expect(during.factions.every((f) => f.place !== null)).toBe(true);
    expect(((await (await api('/api/matches')).json()) as GalleryPage).running!.map((m) => [m.id, m.status])).toEqual([[id, 'commentary']]);
    expect((await api(`/api/matches/${id}/replay`)).status).toBe(200);
    expect([(await api(`/api/matches/${id}/notes`)).status, (await api(`/api/matches/${id}/shots`)).status]).toEqual([404, 404]);
    release();

    // The end: the page says what was written, loads the notes by itself, and offers the cut.
    await page.waitForSelector('#live[data-phase="done"][data-commentary="done"]', { timeout: 90_000 });
    expect(await page.locator('#live').innerText()).toMatch(/ENDED\s*tick 300 \/ 300 · commentary: 2 notes, 3 shots/);
    expect(await page.locator('#stop').isHidden()).toBe(true);
    await page.waitForFunction(() => (window as any).__arena?.controller.notes.file?.notes.length === 2, undefined, { timeout: 90_000 });
    await page.waitForSelector('#watch-cut', { timeout: 30_000 });
    await page.waitForSelector('#notes li.note[data-note="2"]', { timeout: 30_000 });
    // What the commentator wrote is on the page as text: its tag is letters, not an element, and its key was scrubbed.
    expect(await page.locator('#notes li.note[data-note="2"] .title').innerText()).toBe('<b>Not</b> a tag');
    expect(await page.locator('#notes li.note b, #notes li.note img, #notes li.note script').count()).toBe(0);
    expect(await page.locator('#notes li.note[data-note="1"] .text').innerText()).toBe('The key is [key].');
    expect(await page.locator('#notes .summary').innerText()).toBe('A quiet match between two scripted factions.');
    await page.screenshot({ path: join(root, 'out/hosted-commentary-notes.png') });
    const events = w.frames.map((f) => JSON.parse(f)).filter((e) => e.type === 'status');
    expect([...new Set(events.map((e) => e.phase))].slice(-2)).toEqual(['commentary', 'done']);
    expect(events[events.length - 1]).toMatchObject({ phase: 'done', result: { ticks: 300 }, commentary: { state: 'done', finished: true, notes: 2, shots: 3 } });

    // "Watch the cut": the same page on the finished match, playing the shots through the director, with the notes.
    const cutHref = `/m/${id}?shots=${encodeURIComponent(`/api/matches/${id}/shots`)}&notes=${encodeURIComponent(`/api/matches/${id}/notes`)}&play=1`;
    expect(await page.locator('#watch-cut').getAttribute('href')).toBe(cutHref);
    await page.locator('#watch-cut').click();
    await page.waitForURL(`${hosted.url}${cutHref}`);
    await page.waitForFunction(() => (window as any).__arena?.director?.director, undefined, { timeout: 90_000 });
    expect(await arena(page, '[a.live, a.model.length, a.director.director.file.title, a.director.director.file.shots.length]')).toEqual([null, 300, CUT_TITLE, 3]);
    expect(await page.locator('#watch-cut').count()).toBe(0); // it is playing
    // The first shot comes with its caption and the note it names; then the cut plays to its end by itself.
    await page.waitForFunction(() => document.getElementById('cut-caption')?.textContent === 'The match opens on a quiet map.' && !document.getElementById('cut-caption')!.hidden, undefined, { timeout: 60_000 });
    await page.waitForFunction(() => document.querySelector('#cut-notes [data-note="1"] .title')?.textContent === 'The first ore', undefined, { timeout: 30_000 });
    await page.screenshot({ path: join(root, 'out/hosted-commentary-cut.png') });
    await page.waitForFunction(() => (window as any).__cut?.done === true, undefined, { timeout: 180_000 });
    expect(await page.evaluate(() => (window as any).__cut.error)).toBeUndefined();
    expect(await page.locator('#message').isHidden()).toBe(true); // nothing was refused

    // The finished match's viewer opens on its cut, playing, in the Commentary view; its notes come with it.
    await page.goto(`${hosted.url}/m/${id}?frame=full`);
    await page.waitForFunction(() => (window as any).__arena?.controller.notes.file?.notes.length === 2, undefined, { timeout: 90_000 });
    await page.waitForFunction(() => (window as any).__arena?.director?.director.playing, undefined, { timeout: 30_000 });
    expect(await arena(page, '[a.live, a.frame.mode]')).toEqual([null, 'commentary']);
    // A link to a moment opens there, on the timeline, with the cut a switch away.
    await page.goto(`${hosted.url}/m/${id}?frame=full&t=120`);
    await page.waitForFunction(() => (window as any).__arena?.director, undefined, { timeout: 90_000 });
    expect(await arena(page, '[a.frame.mode, a.controller.state.tick, a.director.director.playing]')).toEqual(['timeline', 120, false]);
    // With ?cut=0 it is the explorer alone, and the cut is offered.
    await page.goto(`${hosted.url}/m/${id}?cut=0`);
    await page.waitForFunction(() => (window as any).__arena?.controller.notes.file?.notes.length === 2, undefined, { timeout: 90_000 });
    await page.waitForSelector('#watch-cut', { timeout: 30_000 });
    expect(await arena(page, '[a.live, a.director]')).toEqual([null, null]);

    // The gallery marks it, with a link to its page, which plays the cut.
    await page.goto(`${hosted.url}/matches?tests`);
    const card = page.locator(`article.match[data-id="${id}"]`);
    await card.waitFor();
    expect(await card.getAttribute('data-cut')).toBe('yes');
    expect(await card.locator('a.cut').getAttribute('href')).toBe(`/m/${id}`); // the match page, which plays the cut
    await page.screenshot({ path: join(root, 'out/hosted-commentary-gallery.png'), fullPage: true });

    // What the API hands out is what is kept on disk beside the replay; the files are sound and belong to the replay.
    const done = await info(id);
    expect(done).toMatchObject({ status: 'done', error: null, commentary: { state: 'done', model: 'lab/stand-in-commentator', usd: null, error: null, notesUrl: `/api/matches/${id}/notes`, shotsUrl: `/api/matches/${id}/shots` } });
    const bytes = new Uint8Array(await (await api(`/api/matches/${id}/replay`)).arrayBuffer());
    const replay = parseReplay(bytes);
    expect(await verifyReplay(replay)).toMatchObject({ ok: true });
    const notes = await api(`/api/matches/${id}/notes`), shots = await api(`/api/matches/${id}/shots`);
    expect([notes.headers.get('content-type'), shots.headers.get('x-content-type-options')]).toEqual(['application/json', 'nosniff']);
    const notesText = await notes.text(), shotsText = await shots.text();
    expect(notesText).toBe(readFileSync(join(hosted.outDir, `${id}.notes.json`), 'utf8'));
    expect(shotsText).toBe(readFileSync(join(hosted.outDir, `${id}.shots.json`), 'utf8'));
    const vn = validateNotes(JSON.parse(notesText)), vs = validateShots(JSON.parse(shotsText), { length: replay.ticks.length, factions: 2 });
    expect(vn.ok && vs.ok).toBe(true);
    expect(JSON.parse(notesText).replay).toBe(JSON.parse(shotsText).replay);

    // The token: at the gateway, and in nothing the browser sent or got back, nothing stored and nothing logged.
    // (The gateway's stand-in repeats it in every reply, and "the model" wrote it into a note.)
    expect(posted).not.toContain(MARKER);
    expect(model.calls.length).toBe(6); // four of commentary, two of the writers' room (which gets no script from this stand-in)
    expect(model.calls.every((c) => c.key === KEY)).toBe(true);
    const seen = await w.everything();
    expect(seen.length).toBeGreaterThan(100_000);
    expect(seen).toContain(CUT_TITLE); // the notes and shots did pass through this tab
    expect(seen).not.toContain(MARKER);
    expect(w.broken).toEqual([]);
    const stored = readdirSync(hosted.outDir).filter((f) => f.startsWith(id)).map((f) => { const b = readFileSync(join(hosted.outDir, f)); return f + (f.endsWith('.gz') ? gunzipSync(b).toString('utf8') : b.toString('utf8')); });
    expect(stored.map((s) => s.slice(0, id.length + 12).replace(id, '')).sort()).toEqual(['.notes.json{', '.replay.gz{"', '.shots.json{']);
    expect(stored.join('\n')).not.toContain(MARKER);
    expect(logs.join('\n')).not.toContain(MARKER);
    expect(JSON.stringify([done, await (await api('/api/matches')).json()])).not.toContain(MARKER);
    expect(JSON.stringify(await context.storageState())).not.toContain(MARKER);
    await context.close();
  }, 420_000);

  it('a commentary that fails leaves the match done with its replay; one stopped by its creator keeps what it had', async () => {
    // A commentator whose endpoint refuses its key (and repeats it in the refusal).
    const refused = await create(await standIn([401, 401, 401, 401]));
    await settled(refused.id);
    const failed = await info(refused.id);
    expect(failed).toMatchObject({ status: 'done', ticks: 300, error: null, replayUrl: `/api/matches/${refused.id}/replay`, commentary: { state: 'failed', notesUrl: null, shotsUrl: null } });
    expect(failed.commentary!.error).toMatch(/the commentator's model could not be used: .*401.*before a note or a shot was written/);
    expect(await verifyReplay(parseReplay(new Uint8Array(await (await api(`/api/matches/${refused.id}/replay`)).arrayBuffer())))).toMatchObject({ ok: true });
    expect(await (await api(`/api/matches/${refused.id}/notes`)).json()).toEqual({ error: 'this match has no notes' });
    expect(((await (await api('/api/matches')).json()) as GalleryPage).matches.find((m) => m.id === refused.id)!.commentary!.shotsUrl).toBeNull();

    // A commentary stopped by its creator while its first reply (two notes) is on its way: that reply is used,
    // and nothing more is asked of the model.
    let release!: () => void;
    const steps = shortCommentary();
    const model = await standIn([steps[1], steps[2], steps[3]], new Promise<void>((ok) => { release = ok; }));
    const made = await create(model);
    await expect.poll(async () => (await info(made.id)).status, { timeout: 90_000, interval: 250 }).toBe('commentary');
    expect((await api(`/api/matches/${made.id}/stop`, { method: 'POST' })).status).toBe(403);
    expect((await api(`/api/matches/${made.id}/stop`, { method: 'POST', headers: { authorization: `Bearer ${made.stopToken}` } })).status).toBe(202);
    release();
    await settled(made.id);
    const stopped = await info(made.id);
    expect(stopped.commentary).toMatchObject({ state: 'done', error: 'the commentary was stopped; what was written is kept', notesUrl: `/api/matches/${made.id}/notes`, shotsUrl: null });
    expect(((await (await api(`/api/matches/${made.id}/notes`)).json()) as { notes: unknown[] }).notes.length).toBe(2);
    expect((await api(`/api/matches/${made.id}/shots`)).status).toBe(404);
    expect(model.calls.length).toBe(1);

    // A match that asked for none has none, and says so.
    const plain = await api('/api/matches', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ map: 'faultline', rules: { tickCap: 200 }, factions: [{ name: 'red', adapter: 'scripted' }, { name: 'blue', adapter: 'scripted' }] }) });
    const { id } = (await plain.json()) as CreateMatchResponse;
    await settled(id);
    expect((await info(id)).commentary).toBeNull();
    expect(await (await api(`/api/matches/${id}/shots`)).json()).toEqual({ error: 'this match has no commentary' });
    expect((await api(`/api/matches/${id}/shots`, { method: 'POST' })).status).toBe(405);
    expect([logs.join('\n'), JSON.stringify(await (await api('/api/matches')).json())].join('\n')).not.toContain(MARKER);
  }, 300_000);
});
