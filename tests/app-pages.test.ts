// Drives the built gallery and setup form in a real browser against the fake API.
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { cannedMatches, cannedRatings, cannedRunning, fakeId, startFakeApi, type FakeApi } from './fake-api';
import { copyViewerDist } from './viewer-build';

const root = join(__dirname, '..');
const KEY = 'sk-ant-TESTKEY-0123456789-do-not-leak';
let api: FakeApi, browser: Browser, context: BrowserContext, page: Page, replay: Uint8Array;
const consoleText: string[] = [], errors: string[] = [];

beforeAll(async () => {
  // its own output folder, so the other viewer tests' builds of viewer/dist cannot empty it mid-run
  const dist = join(mkdtempSync(join(tmpdir(), 'ore-war-pages-')), 'dist');
  copyViewerDist(dist);
  api = await startFakeApi(dist);
  const played = mkdtempSync(join(tmpdir(), 'ore-war-pages-replay-'));
  expect(await main(['run', join(root, 'examples/scripted.json'), '--out', played, '--ticks', '400'], () => {})).toBe(0);
  replay = readFileSync(join(played, 'match-1.replay.gz'));
  browser = await chromium.launch();
  mkdirSync(join(root, 'out'), { recursive: true });
}, 120_000);

beforeEach(async () => {
  await context?.close();
  api.matches = cannedMatches(); api.running = cannedRunning(); api.pageSize = 3; api.listError = null; api.createError = null; api.ratings = cannedRatings(); api.ratingsError = null; api.replay = null;
  api.posts.length = 0; api.requests.length = 0; consoleText.length = 0;
  context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  page = await context.newPage();
  // Errors from the two app pages only: not the browser's own note about a failed request (tests stage those),
  // and not the viewer, which the last step of a create opens with no match behind it.
  const ours = () => !page.url().includes('/m/');
  page.on('console', (m) => { consoleText.push(m.text()); if (m.type() === 'error' && ours() && !m.text().startsWith('Failed to load resource')) errors.push(m.text()); });
  page.on('pageerror', (e) => { if (ours()) errors.push(String(e)); });
});

afterAll(async () => { await browser?.close(); await api?.close(); });

const rowsOf = (list: string) => page.locator(`${list} article.match`);
const openForm = async () => { await page.goto(`${api.url}/new`); await page.waitForSelector('#maps input[name="map"]'); };
const faction = (n: number) => page.locator('fieldset.faction').nth(n - 1);
const summary = () => page.locator('#errors-list li').allInnerTexts();

describe('home', () => {
  it('shows the standings best first, what is on air, and the latest results with the winner in bold', async () => {
    api.pageSize = 24;
    await page.goto(`${api.url}/`);
    await page.waitForSelector('#standings-rows tr');
    const rows = await page.locator('#standings-rows tr').evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim()));
    expect(rows).toEqual(['1 claude-opus-5-5 1104 ±212 3-1-0 4', '2 claude-sonnet-5-5 1010 ±240 1-1-2 4', '3 scripted 962 ±198 0-0-2 2']);
    expect(await page.locator('#standings-state').isHidden()).toBe(true);
    await page.waitForSelector('#results a');
    const onair = page.locator('#onair');
    expect(await onair.getAttribute('href')).toBe(`/m/${fakeId(108)}`);
    expect((await onair.innerText()).replace(/\s+/g, ' ')).toBe('ON AIR claude-opus-5-5 v claude-opus-5-5 tick 1,200 / 6,000 · highlands Watch live');
    expect(await page.locator('#results a').first().getAttribute('href')).toBe(`/match?id=${fakeId(107)}`);
    expect(await page.locator('#motd-link').getAttribute('href')).toBe(`/match?id=${fakeId(107)}`);
    // The match of the day leads the page, above the standings: the newest finished match, its map drawn.
    expect(await page.locator('#motd-link').innerText()).toBe('claude-opus-5-5 beat claude-sonnet-5-5');
    expect(await page.locator('#motd-watch').getAttribute('href')).toBe(`/m/${fakeId(107)}`);
    expect(await page.locator('#motd-cut').isHidden()).toBe(true);
    await expect.poll(() => page.locator('#motd-pic').isVisible()).toBe(true);
    expect(await page.evaluate(() => document.getElementById('motd')!.getBoundingClientRect().bottom <= document.getElementById('standings')!.getBoundingClientRect().top)).toBe(true);
    expect(await page.locator('#brand svg').count()).toBe(1);
    expect(await page.locator('link[rel="icon"]').getAttribute('href')).toMatch(/favicon\.svg$/);
    expect(await page.locator('#results a').count()).toBeGreaterThan(0);
    expect(await page.locator('#results a').count()).toBeLessThanOrEqual(5);
    expect(await page.locator('#top nav a[aria-current="page"]').innerText()).toBe('Standings');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await page.screenshot({ path: join(root, 'out/app-home-desktop.png'), fullPage: true });
  });

  it('fits a phone: no sideways scroll, the matches column hidden', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(`${api.url}/`);
    await page.waitForSelector('#standings-rows tr');
    await page.waitForSelector('#results a');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await page.locator('#standings thead th.hm').isHidden()).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-home-mobile.png'), fullPage: true });
  });

  it('says so when nothing is rated, nothing is on air and nothing has finished', async () => {
    api.ratings = []; api.matches = []; api.running = [];
    await page.goto(`${api.url}/`);
    await expect.poll(() => page.locator('#standings-state').innerText()).toBe('No rated matches yet.');
    await expect.poll(() => page.locator('#results-state').innerText()).toBe('No matches have finished yet.');
    expect(await page.locator('#standings').isHidden()).toBe(true);
    expect(await page.locator('#onair').isHidden()).toBe(true);
    expect(await page.locator('#motd').isHidden()).toBe(true);
  });

  it('reports a failed load and loads again on request', async () => {
    api.ratingsError = 'the database is asleep'; api.listError = 'no list today';
    await page.goto(`${api.url}/`);
    await expect.poll(() => page.locator('#standings-state [role="alert"]').innerText()).toBe('Could not load the standings. the database is asleep');
    await expect.poll(() => page.locator('#results-state [role="alert"]').innerText()).toBe('Could not load matches. no list today');
    api.ratingsError = null; api.listError = null;
    await page.locator('#standings-state button').click();
    await page.locator('#results-state button').click();
    await page.waitForSelector('#standings-rows tr');
    await page.waitForSelector('#results a');
    expect(await page.locator('#standings-state').isHidden()).toBe(true);
  });
});

describe('a model', () => {
  it('shows its rating, a graph with an uncertainty band, and its matches newest first', async () => {
    await page.goto(`${api.url}/`);
    await page.locator('#standings-rows a', { hasText: 'claude-opus-5-5' }).click();
    await page.waitForSelector('#history a');
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe('/models?name=claude-opus-5-5');
    expect(await page.locator('#name').innerText()).toBe('claude-opus-5-5');
    expect(await page.locator('#rating').innerText()).toBe('1104');
    expect((await page.locator('#kicker').innerText()).toLowerCase()).toBe('model · rank 1');
    expect(await page.locator('#spread').innerText()).toBe('±212');
    expect((await page.locator('#facts').innerText()).replace(/\s+/g, ' ')).toContain('Won, drawn, lost 3-1-0 Rated matches 4');
    expect(await page.locator('#graph polygon').getAttribute('points')).toMatch(/^[\d., ]+$/);
    expect((await page.locator('#graph polygon').getAttribute('points'))!.split(' ')).toHaveLength(8);
    expect(await page.locator('#graph circle').count()).toBe(4);
    expect(await page.locator('#graph').getAttribute('aria-label')).toBe('Rating from 1014 to 1104 over 4 rated matches, with its uncertainty');
    expect(await page.locator('#history a').count()).toBe(4);
    expect(await page.locator('#history a').first().getAttribute('href')).toBe(`/m/${fakeId(103)}`);
    expect(await page.locator('#history .delta').allInnerTexts()).toEqual(['+30', '-20', '+30', '-20']);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await page.screenshot({ path: join(root, 'out/app-model-desktop.png'), fullPage: true });
  });

  it('fits a phone, the graph scrolling in its own box', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(`${api.url}/models?name=claude-sonnet-5-5`);
    await page.waitForSelector('#history a');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-model-mobile.png'), fullPage: true });
  });

  it('says so for a model with no rated matches, for no name, and for a failed load', async () => {
    await page.goto(`${api.url}/models?name=${encodeURIComponent('<b>nobody</b>')}`);
    await expect.poll(() => page.locator('#state').innerText()).toContain('No rated matches for this model.');
    expect(await page.locator('#profile').isHidden()).toBe(true);
    await page.goto(`${api.url}/models`);
    await expect.poll(() => page.locator('#state').innerText()).toContain('No model named.');
    expect(await page.locator('#state a').getAttribute('href')).toBe('/');
    api.ratingsError = 'the database is asleep';
    await page.goto(`${api.url}/models?name=scripted`);
    await expect.poll(() => page.locator('#state [role="alert"]').innerText()).toBe('Could not load the model. the database is asleep');
    api.ratingsError = null;
    await page.locator('#state button').click();
    await page.waitForSelector('#history a');
    expect(await page.locator('#name').innerText()).toBe('scripted');
  });
});

describe('a match report', () => {
  it('shows the result, the rating changes and the commentary with links into the viewer', async () => {
    const id = fakeId(107);
    api.matches[0].rated = true;
    api.matches[0].commentary = { state: 'done', model: 'claude-opus-5-5', usd: 1.2, error: null, notesUrl: `/api/matches/${id}/notes`, shotsUrl: `/api/matches/${id}/shots` };
    api.pageSize = 24;
    await page.goto(`${api.url}/`);
    await page.locator('#results a').first().click();
    await page.waitForSelector('#notes li');
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(`/match?id=${id}`);
    expect(await page.locator('#headline').innerText()).toBe('claude-opus-5-5 beat claude-sonnet-5-5');
    expect((await page.locator('#kicker').innerText()).toLowerCase()).toContain('faultline · 4,312 / 6,000 ticks · rated');
    expect((await page.locator('#sides li').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').toLowerCase())).toEqual(['1st red claude-opus-5-5 1000 to 1024 (+24)', '2nd blue claude-sonnet-5-5 1000 to 982 (-18)']);
    expect(await page.locator('#sides a').first().getAttribute('href')).toBe('/models?name=claude-opus-5-5');
    expect(await page.locator('#watch').getAttribute('href')).toBe(`/m/${id}`);
    expect(await page.locator('#cut').getAttribute('href')).toContain(`/m/${id}?shots=`);
    expect(await page.locator('#replay').getAttribute('href')).toBe(`/api/matches/${id}/replay`);
    expect(await page.locator('#summary').innerText()).toBe('Red built fighters early and blue never recovered.');
    expect(await page.locator('#notes .tick').allInnerTexts()).toEqual(['500', '1,600', '4,250']);
    expect(await page.locator('#notes .tick').nth(1).getAttribute('href')).toBe(`/m/${id}?t=1600`);
    expect(await page.locator('#notes li').nth(1).innerText()).toContain('Blue runs out of <b>ore</b>.'); // a model's words stay text
    expect(await page.locator('#notes b').count()).toBe(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await page.screenshot({ path: join(root, 'out/app-match-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-match-mobile.png'), fullPage: true });
  });

  it('shows the box score and the bases\' hit points from the replay', async () => {
    api.replay = replay;
    await page.goto(`${api.url}/match?id=${fakeId(107)}`);
    await page.waitForSelector('#box-rows tr');
    const rows = await page.locator('#box-rows tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent)));
    expect(rows).toHaveLength(4); // the replay's own factions: the stand-in replay is a four-sided match
    expect(rows[0][0]).toBe('red');
    for (const r of rows) { expect(r[1]).toMatch(/^(\d+ \/ \d+|Destroyed)$/); expect(r.slice(2).every((v) => /^[\d,]+$/.test(v ?? ''))).toBe(true); }
    expect(await page.locator('#hp polyline').count()).toBe(4);
    expect(await page.locator('#hp').getAttribute('aria-label')).toMatch(/^Base hit points over the match\. At the end: red \d+(, \w+ \d+){3}\.$/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await page.screenshot({ path: join(root, 'out/app-match-box-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-match-box-mobile.png'), fullPage: true });
  });

  it('stands without ratings or commentary, and names a draw and a failure', async () => {
    await page.goto(`${api.url}/match?id=${fakeId(106)}`);
    await page.waitForSelector('#sides li');
    expect(await page.locator('#box').isHidden()).toBe(true); // no replay to read: no box score
    expect(await page.locator('#headline').innerText()).toBe('claude-sonnet-5-5 and gpt-x drew');
    expect(await page.locator('#sides .delta').count()).toBe(0);
    expect(await page.locator('#story').isHidden()).toBe(true);
    expect(await page.locator('#cut').isHidden()).toBe(true);
    await page.goto(`${api.url}/match?id=${fakeId(104)}`);
    await page.waitForSelector('#sides li');
    expect(await page.locator('#headline').innerText()).toBe('Failed');
    expect(await page.locator('#replay').isHidden()).toBe(true);
    await page.goto(`${api.url}/match?id=${fakeId(108)}`);
    await page.waitForSelector('#sides li');
    expect(await page.locator('#headline').innerText()).toBe('Running now');
    expect(await page.locator('#watch').innerText()).toBe('Watch live');
  });

  it('says so for no id and for a match that does not exist', async () => {
    await page.goto(`${api.url}/match`);
    await expect.poll(() => page.locator('#state').innerText()).toContain('No match named.');
    await page.goto(`${api.url}/match?id=nosuchmatch000000`);
    await expect.poll(() => page.locator('#state').innerText()).toContain('No such match.');
    expect(await page.locator('#state a').getAttribute('href')).toBe('/matches');
    expect(await page.locator('#report').isHidden()).toBe(true);
  });
});

describe('gallery', () => {
  it('lists finished matches newest first, with places, ticks, spend, date and a watch link', async () => {
    await page.goto(`${api.url}/matches`);
    await page.waitForSelector('#matches article.match');
    expect(await rowsOf('#matches').count()).toBe(3);
    expect(await rowsOf('#matches').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.id))).toEqual([fakeId(107), fakeId(106), fakeId(105)]);
    const first = (await rowsOf('#matches').first().innerText()).replace(/\s+/g, ' ');
    expect(first).toContain('faultline');
    expect(first).toMatch(/red claude-opus-5-5 1st blue claude-sonnet-5-5 2nd/);
    expect(first).toContain('4,312 / 6,000');
    expect(first).toContain('$8.60');
    expect(await rowsOf('#matches').first().locator('time').getAttribute('datetime')).toBe('2026-12-13T18:30:00.000Z');
    expect(await rowsOf('#matches').first().locator('a.watch').getAttribute('href')).toBe(`/m/${fakeId(107)}`);
    // a draw: both first, and a spend with one faction unpriced
    expect(await rowsOf('#matches').nth(1).locator('.place').allInnerTexts()).toEqual(['1st=', '1st=']);
    expect(await rowsOf('#matches').nth(1).innerText()).toContain('$3.05+');
    expect(await rowsOf('#matches').nth(2).locator('.place').allInnerTexts()).toEqual(['2nd=', '4th', '1st', '2nd=']);
    expect(await rowsOf('#matches').nth(2).locator('.model').allInnerTexts()).toEqual(['claude-opus-5-5', 'scripted', 'claude-sonnet-5-5', 'scripted']);
    expect(await page.locator('#state').isHidden()).toBe(true);
    expect(await page.locator('#top a.primary').getAttribute('href')).toBe('/new');
    await page.screenshot({ path: join(root, 'out/app-gallery-desktop.png'), fullPage: true });
  });

  it('marks a match that has a cut, links to it, and shows the commentator\'s name as text', async () => {
    const id = fakeId(107), evil = '<img src=x onerror="window.__xss=1">';
    api.matches[0].commentary = { state: 'done', model: evil, usd: 1.2, error: null, notesUrl: `/api/matches/${id}/notes`, shotsUrl: `/api/matches/${id}/shots` };
    api.matches[1].commentary = { state: 'done', model: 'claude-opus-5-5', usd: 0.4, error: 'the tool-call budget ran out; what was written is kept', notesUrl: `/api/matches/${fakeId(106)}/notes`, shotsUrl: null };
    api.matches[2].commentary = { state: 'failed', model: 'claude-opus-5-5', usd: null, error: 'the commentator\'s model could not be used', notesUrl: null, shotsUrl: null };
    api.running[0].status = 'commentary';
    api.running[0].commentary = { state: 'running', model: 'claude-opus-5-5', usd: 0.1, error: null, notesUrl: null, shotsUrl: null };
    await page.goto(`${api.url}/matches`);
    await page.waitForSelector('#matches article.match');
    const first = rowsOf('#matches').first();
    expect(await rowsOf('#matches').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.cut ?? null))).toEqual(['yes', null, null]);
    expect(await first.locator('.status.cut').innerText()).toBe('Has a cut');
    expect(await first.locator('.status.cut').getAttribute('title')).toBe(`A commentary by ${evil}`);
    expect(await first.locator('a.cut').innerText()).toBe('Watch the cut');
    expect(await first.locator('a.cut').getAttribute('href')).toBe(`/m/${id}?shots=${encodeURIComponent(`/api/matches/${id}/shots`)}&notes=${encodeURIComponent(`/api/matches/${id}/notes`)}&play=1`);
    expect(await first.locator('a.watch').getAttribute('href')).toBe(`/m/${id}`);
    // Notes without shots are no cut; nor is a commentary that failed, or one still being written.
    expect(await page.locator('#matches a.cut').count()).toBe(1);
    expect(await page.locator('#matches img, #running a.cut').count()).toBe(0);
    expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
    expect(await rowsOf('#running').first().locator('.status.live').innerText()).toBe('Over; commentary being written');
    await page.screenshot({ path: join(root, 'out/app-gallery-cut.png'), fullPage: true });
  });

  it('lists running matches apart from the finished ones', async () => {
    await page.goto(`${api.url}/matches`);
    await page.waitForSelector('#running article.match');
    expect(await rowsOf('#running').count()).toBe(1);
    expect(await rowsOf('#running').first().innerText()).toMatch(/highlands[\s\S]*Running now/);
    expect(await rowsOf('#running').first().locator('.place').count()).toBe(0);
    api.running = [];
    await page.reload();
    await page.waitForSelector('#matches article.match');
    expect(await page.locator('#running-section').isHidden()).toBe(true);
  });

  it('pages through older matches until there are no more', async () => {
    await page.goto(`${api.url}/matches`);
    await page.waitForSelector('#matches article.match');
    const more = page.locator('#more');
    expect(await more.isVisible()).toBe(true);
    await more.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => rowsOf('#matches').count()).toBe(6);
    expect(await page.evaluate(() => document.activeElement?.closest('article')?.getAttribute('data-id'))).toBe(fakeId(104)); // focus lands on the first new row
    expect(await rowsOf('#matches').nth(3).innerText()).toMatch(/Failed/);
    await more.click();
    await expect.poll(() => rowsOf('#matches').count()).toBe(7);
    expect(await more.isHidden()).toBe(true);
    expect(await page.locator('#count').innerText()).toBe('7 matches shown.');
    expect(api.requests.filter((r) => r.includes('/api/matches'))).toEqual(['GET /api/matches', 'GET /api/matches?cursor=3', 'GET /api/matches?cursor=6']);
    expect(await rowsOf('#running').count()).toBe(1); // still there after paging
  });

  it('shows names from the server as text, never as HTML', async () => {
    api.pageSize = 10;
    await page.goto(`${api.url}/matches`);
    await page.waitForSelector('#matches article.match');
    const odd = page.locator(`article.match[data-id="${fakeId(103)}"]`);
    expect(await odd.locator('.name').first().innerText()).toBe('<img src=x onerror="window.__xss=1">');
    expect(await odd.locator('.model').first().innerText()).toBe('<b>bold</b>');
    expect(await odd.locator('img, b b').count()).toBe(0);
    expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
  });

  it('has an empty state that leads to a new match', async () => {
    api.matches = []; api.running = [];
    await page.goto(`${api.url}/matches`);
    await page.waitForSelector('#state a');
    expect(await page.locator('#state').innerText()).toMatch(/No matches have finished yet/);
    expect(await rowsOf('#matches').count()).toBe(0);
    expect(await page.locator('#more').isHidden()).toBe(true);
    await page.locator('#state a').click();
    await page.waitForURL(`${api.url}/new`);
    expect(await page.locator('h1').innerText()).toBe('New match');
  });

  it('has an error state that can be retried', async () => {
    api.listError = 'the index is <i>unavailable</i>';
    await page.goto(`${api.url}/matches`);
    await page.waitForSelector('#state button');
    expect(await page.locator('#state [role="alert"]').innerText()).toBe('Could not load matches. the index is <i>unavailable</i>');
    expect(await page.locator('#state i').count()).toBe(0);
    api.listError = null;
    await page.locator('#state button').click();
    await expect.poll(() => rowsOf('#matches').count()).toBe(3);
    expect(await page.locator('#state').isHidden()).toBe(true);
  });

  it('fits a phone', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${api.url}/matches`);
    await page.waitForSelector('#matches article.match');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-gallery-mobile.png'), fullPage: true });
  });
});

describe('new match form', () => {
  it('shows every map with a drawn preview and its facts', async () => {
    await openForm();
    expect(await page.locator('#maps label.map b').allInnerTexts()).toEqual(['faultline', 'highlands', 'ridge-four']);
    expect(await page.locator('#maps input[name="map"]:checked').inputValue()).toBe('faultline');
    const card = page.locator('#maps label.map').first();
    expect((await card.locator('dl').innerText()).replace(/\s+/g, ' ')).toMatch(/Size 64 × 44 cells Factions up to 2 Nearest bases 41 cells apart Ore [\d,]+ in \d+ deposits Crystal [\d,]+ in \d+ deposits/);
    expect(await card.locator('canvas').getAttribute('aria-label')).toMatch(/^faultline: 64 × 44 cells, up to 2 factions/);
    // the picture really is the map: rock, water, ore, crystal and a base colour are all on it
    const colours = await card.locator('canvas').evaluate((c: HTMLCanvasElement) => {
      const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data, seen = new Set<string>();
      for (let i = 0; i < d.length; i += 4) seen.add('#' + [d[i], d[i + 1], d[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join(''));
      return { size: [c.width, c.height], seen: [...seen] };
    });
    expect(colours.size).toEqual([64 * 3, 44 * 3]);
    for (const c of ['#2b3038', '#59616b', '#1f4f7a', '#d98a3d', '#4cc3d9', '#e5484d', '#3b82f6']) expect(colours.seen, c).toContain(c);
    await page.screenshot({ path: join(root, 'out/app-new-desktop.png'), fullPage: true });
  });

  it('limits the number of factions to the map', async () => {
    await openForm();
    expect(await page.locator('fieldset.faction').count()).toBe(2);
    expect(await page.locator('#add-faction').isDisabled()).toBe(true); // faultline seats two
    expect(await faction(1).locator('button.remove').isHidden()).toBe(true);
    await page.locator('#maps input[value="ridge-four"]').check();
    await page.locator('#add-faction').click();
    await page.locator('#add-faction').click();
    expect(await page.locator('fieldset.faction').count()).toBe(4);
    expect(await page.locator('fieldset.faction [data-f="name"]').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).toEqual(['red', 'blue', 'amber', 'green']);
    expect(await page.locator('#add-faction').isDisabled()).toBe(true);
    expect(await page.locator('#factions-note').innerText()).toBe('4 of up to 4 factions on ridge-four.');
    await faction(3).locator('button.remove').click();
    expect(await page.locator('fieldset.faction legend').allInnerTexts()).toEqual(['Faction 1', 'Faction 2', 'Faction 3']);
    await page.locator('#maps input[value="faultline"]').check();
    expect(await page.locator('fieldset.faction').count()).toBe(2);
    expect(await page.locator('#factions-note').innerText()).toMatch(/2 of up to 2 factions on faultline\. Removed 1 that did not fit this map\./);
  });

  it('shows only the inputs that apply to each kind of player', async () => {
    await openForm();
    const f = faction(2);
    expect(await f.locator('[data-f="apiKey"]').isHidden()).toBe(true);
    await f.locator('[data-f="adapter"]').selectOption('openai');
    for (const key of ['model', 'baseUrl', 'apiKey', 'vision']) expect(await f.locator(`[data-f="${key}"]`).isVisible(), key).toBe(true);
    await f.locator('[data-f="adapter"]').selectOption('anthropic');
    expect(await f.locator('[data-f="baseUrl"]').isHidden()).toBe(true);
    expect(await f.locator('[data-f="model"]').inputValue()).toBe('claude-sonnet-5-5');
    const key = f.locator('[data-f="apiKey"]');
    expect(await key.getAttribute('type')).toBe('password');
    expect(await key.getAttribute('autocomplete')).toBe('off');
    expect(await key.getAttribute('name')).toBeNull();
    await key.fill(KEY);
    await f.locator('[data-f="adapter"]').selectOption('scripted');
    expect(await key.inputValue()).toBe(''); // a key for a faction that no longer needs one is dropped
    expect(await page.locator('#key-note').innerText()).toMatch(/in memory for this match only[\s\S]*never stored, never logged, and never written to the replay/);
  });

  it('explains what is wrong, by field, and sends nothing', async () => {
    await openForm();
    await faction(1).locator('[data-f="model"]').fill('');
    await faction(2).locator('[data-f="name"]').fill('red');
    await faction(2).locator('[data-f="adapter"]').selectOption('openai');
    await faction(2).locator('[data-f="model"]').fill('gpt-x');
    await faction(2).locator('[data-f="baseUrl"]').fill('http://192.168.0.10:11434/v1');
    await page.locator('#tick-cap').fill('9001');
    await page.locator('#spend-cap').fill('0');
    await page.locator('#seed').fill('abc');
    await page.locator('#start').click();
    expect(await summary()).toEqual([
      'Faction 1: say which model plays, for example claude-opus-5-5.',
      'Faction 1: enter the API key for this model.',
      'Faction 2: another faction is already called "red".',
      'Faction 2: the base URL must start with https://.',
      'Faction 2: enter the API key for this model.',
      'The tick cap must be a whole number from 100 to 9000.',
      'The spend cap must be an amount in dollars above 0 and no more than 50, for example 5.',
      'The seed must be a whole number from 0 to 4294967295, or left empty.',
    ]);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('errors');
    expect(await page.locator('#tick-cap').getAttribute('aria-invalid')).toBe('true');
    expect(await page.locator('#tick-cap-error').innerText()).toMatch(/from 100 to 9000/);
    const model = faction(1).locator('[data-f="model"]');
    expect(await model.getAttribute('aria-invalid')).toBe('true');
    expect(await page.locator(`#${await model.getAttribute('id')}-error`).innerText()).toMatch(/say which model plays/);
    // a link in the summary puts the keyboard in its field
    await page.locator('#errors-list a').nth(5).click();
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('tick-cap');
    expect(api.posts).toEqual([]);
    expect(await page.locator('#done').isHidden()).toBe(true);
    // fixing the fields clears the errors on the next try
    await page.locator('#tick-cap').fill('3000');
    await page.locator('#start').click();
    expect(await summary()).not.toContain('The tick cap must be a whole number from 100 to 9000.');
    expect(await page.locator('#tick-cap').getAttribute('aria-invalid')).toBeNull();
  });

  it('updates the cost note as the form changes', async () => {
    await openForm();
    const note = () => page.locator('#estimate').innerText();
    expect(await note()).toMatch(/30 wake-ups[\s\S]*claude-sonnet-5-5: at most about \$4\.20 of output/);
    await page.locator('#tick-cap').fill('9000');
    expect(await note()).toMatch(/90 wake-ups[\s\S]*\$11\.40/);
    await faction(1).locator('[data-f="adapter"]').selectOption('scripted');
    expect(await note()).toBe('Scripted factions call no model, so this match costs nothing.');
    expect(await page.locator('#spend-cap').isDisabled()).toBe(true);
  });

  it('starts a match: posts exactly the request, keeps the stop token, and leaks the key nowhere', async () => {
    await openForm();
    await page.locator('#maps input[value="ridge-four"]').check();
    await page.locator('#add-faction').click();
    await faction(1).locator('[data-f="model"]').fill('claude-opus-5-5');
    await faction(1).locator('[data-f="apiKey"]').fill(KEY);
    await faction(1).locator('[data-f="vision"]').check();
    await faction(3).locator('[data-f="adapter"]').selectOption('openai');
    await faction(3).locator('[data-f="model"]').fill('gpt-x');
    await faction(3).locator('[data-f="baseUrl"]').fill('https://api.example.com/v1');
    await faction(3).locator('[data-f="apiKey"]').fill(`${KEY}-second`);
    await page.locator('#tick-cap').fill('6000');
    await page.locator('#spend-cap').fill('7.5');
    await page.locator('#seed').fill('42');
    await page.locator('#seed').press('Enter'); // the keyboard submits the form

    await page.waitForSelector('#done:not([hidden])');
    expect(api.posts).toEqual([{
      map: 'ridge-four', seed: 42, rules: { tickCap: 6000 },
      factions: [
        { name: 'red', adapter: 'anthropic', model: 'claude-opus-5-5', apiKey: KEY, vision: true },
        { name: 'blue', adapter: 'scripted' },
        { name: 'amber', adapter: 'openai', model: 'gpt-x', baseUrl: 'https://api.example.com/v1', apiKey: `${KEY}-second`, vision: false },
      ],
      spendCapUsd: 7.5,
    }]);
    const id = fakeId(201), token = api.tokens.get(id)!;
    expect(await page.locator('#watch-link').innerText()).toBe(`${api.url}/m/${id}`);
    expect(await page.locator('#watch-go').getAttribute('href')).toBe(`/m/${id}`);
    expect(await page.locator('#stop-token').innerText()).toBe(token);
    expect(await page.locator('#keep-note').innerText()).toMatch(/Keep this token/);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('done');
    expect(await page.locator('#setup').isHidden()).toBe(true);

    // the stop token is kept for this tab, under the match's id
    expect(await page.evaluate((k) => sessionStorage.getItem(k), `orewar.stop.${id}`)).toBe(token);

    // the key: gone from the fields, and never in an address, storage, the console, a cookie or the page
    expect(await page.locator('input[data-key]').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).toEqual(['', '', '', '']); // three factions and the commentator
    const marker = 'TESTKEY';
    const stored = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage), document.cookie, location.href, history.length, document.documentElement.outerHTML]));
    expect(stored).not.toContain(marker);
    expect(page.url()).toBe(`${api.url}/new`);
    expect(api.requests.join('\n')).not.toContain(marker);
    expect(consoleText.join('\n')).not.toContain(marker);
    expect(JSON.stringify(await context.storageState())).not.toContain(marker);
    await page.screenshot({ path: join(root, 'out/app-new-started.png'), fullPage: true });

    // the helper the watch page will use works with what was kept: the token stops the match
    const stopped = await page.evaluate(async ([matchId, key]) => {
      const t = sessionStorage.getItem(key)!;
      const res = await fetch(`/api/matches/${matchId}/stop`, { method: 'POST', headers: { authorization: `Bearer ${t}` } });
      return res.status;
    }, [id, `orewar.stop.${id}`]);
    expect(stopped).toBe(202);

    // and the watch link goes to the viewer, token still in the tab
    await page.locator('#watch-go').click();
    await page.waitForURL(`${api.url}/m/${id}`);
    expect(await page.evaluate((k) => sessionStorage.getItem(k), `orewar.stop.${id}`)).toBe(token);
    expect(page.url()).not.toContain(marker);
  });

  it('shows a refusal from the server as text and lets the form be sent again', async () => {
    await openForm();
    await faction(1).locator('[data-f="apiKey"]').fill(KEY);
    api.createError = 'too many matches are running <script>window.__xss=1</script>';
    await page.locator('#start').click();
    await page.waitForSelector('#errors:not([hidden])');
    expect(await summary()).toEqual(['The match was not started. too many matches are running <script>window.__xss=1</script>']);
    expect(await page.locator('#errors script').count()).toBe(0);
    expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
    expect(await page.locator('#start').isEnabled()).toBe(true);
    expect(await page.locator('#done').isHidden()).toBe(true);
    api.createError = null;
    await page.locator('#start').click();
    await page.waitForSelector('#done:not([hidden])');
    expect(api.posts.length).toBe(2);
    expect(api.posts[1].factions[0].apiKey).toBe(KEY);
  });

  it('can be filled in with the keyboard alone', async () => {
    await openForm();
    await page.locator('#maps input[name="map"]:checked').focus();
    await page.keyboard.press('ArrowRight'); // radios: arrows move the choice
    expect(await page.locator('#maps input[name="map"]:checked').inputValue()).toBe('highlands');
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.f)).toBe('name');
    for (const sel of ['#tick-cap', '#spend-cap', '#seed', '[data-f="name"]', '[data-f="adapter"]', '[data-f="model"]', '[data-f="apiKey"]', '[data-f="vision"]']) {
      expect(await page.locator(sel).first().evaluate((el) => { const id = el.id; return !!id && !!document.querySelector(`label[for="${id}"]`); }), sel).toBe(true);
    }
  });

  it('fits a phone', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openForm();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-new-mobile.png'), fullPage: true });
  });

  it('asks for a commentary only when told to: its fields, its errors, its request, and its key leaks nowhere', async () => {
    await openForm();
    // Off by default: nothing of it shows, and nothing of it is sent.
    expect(await page.locator('#commentary-on').isChecked()).toBe(false);
    expect(await page.locator('#commentary-fields').isHidden()).toBe(true);
    await faction(1).locator('[data-f="adapter"]').selectOption('scripted');
    await page.locator('#commentary-on').check();
    for (const id of ['c-adapter', 'c-model', 'c-key', 'c-max-usd']) expect(await page.locator(`#${id}`).isVisible(), id).toBe(true);
    expect(await page.locator('#c-base-url').isHidden()).toBe(true);
    expect([await page.locator('#c-model').inputValue(), await page.locator('#c-max-usd').inputValue()]).toEqual(['claude-opus-5-5', '5']);
    expect([await page.locator('#c-key').getAttribute('type'), await page.locator('#c-key').getAttribute('name'), await page.locator('#c-key').getAttribute('autocomplete')]).toEqual(['password', null, 'off']);
    expect(await page.locator('#estimate').innerText()).toMatch(/The commentary is paid for with its own key, apart from the match: one session of at most 200 tool calls/);

    // What is wrong with it, by field.
    await page.locator('#c-adapter').selectOption('openai');
    await page.locator('#c-model').fill('');
    await page.locator('#c-base-url').fill('http://10.0.0.1/v1');
    await page.locator('#c-max-usd').fill('16');
    await page.locator('#start').click();
    expect(await summary()).toEqual([
      'Commentary: say which model writes it, for example claude-opus-5-5.',
      'Commentary: the base URL must start with https://.',
      'Commentary: enter the API key for this model.',
      'Commentary: the spending limit must be an amount in dollars above 0 and no more than 15, for example 5.',
    ]);
    expect(await page.locator('#c-max-usd').getAttribute('aria-invalid')).toBe('true');
    expect(await page.locator('#c-key-error').innerText()).toMatch(/enter the API key/);
    await page.locator('#errors-list a').nth(2).click();
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('c-key');
    expect(api.posts).toEqual([]);

    // Switching it off drops its key; switching it on again starts from none.
    await page.locator('#c-key').fill(KEY);
    await page.locator('#commentary-on').uncheck();
    await page.locator('#commentary-on').check();
    expect(await page.locator('#c-key').inputValue()).toBe('');

    await page.locator('#c-model').fill('gpt-x');
    await page.locator('#c-base-url').fill('https://api.example.com/v1');
    await page.locator('#c-key').fill(KEY);
    await page.locator('#c-max-usd').fill('2.5');
    await page.locator('#start').click();
    await page.waitForSelector('#done:not([hidden])');
    expect(api.posts).toEqual([{
      map: 'faultline', rules: { tickCap: 3000 }, factions: [{ name: 'red', adapter: 'scripted' }, { name: 'blue', adapter: 'scripted' }],
      commentary: { adapter: 'openai', model: 'gpt-x', baseUrl: 'https://api.example.com/v1', apiKey: KEY, budgets: { maxUsd: 2.5 } },
    }]);
    // The key: gone from its field, and never in an address, storage, the console or the page.
    expect(await page.locator('#c-key').inputValue()).toBe('');
    const marker = 'TESTKEY';
    const stored = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage), document.cookie, location.href, document.documentElement.outerHTML]));
    expect(stored).not.toContain(marker);
    expect(api.requests.join('\n')).not.toContain(marker);
    expect(consoleText.join('\n')).not.toContain(marker);
    expect(JSON.stringify(await context.storageState())).not.toContain(marker);
  });

  it('logs no errors in either page', () => { expect(errors).toEqual([]); });
});
