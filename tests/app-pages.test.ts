// Drives the built gallery and setup form in a real browser against the fake API.
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { PART_NAMES, RULES } from '../src/config';
import { runMatch } from '../src/harness/match';
import { ScriptedAgent, defaultPolicy, type Policy } from '../src/harness/scripted';
import { parseReplay } from '../src/replay/reader';
import type { MapFile } from '../src/sim/types';
import { open } from './helpers';
import { cannedMatches, cannedPlayers, cannedSuggestions, cannedPublicPlayers, cannedRatings, cannedUnranked, cannedRunning, cannedTournaments, fakeId, startFakeApi, type FakeApi } from './fake-api';
import { copyViewerDist } from './viewer-build';

const root = join(__dirname, '..');
const SMALL_2P: MapFile = { name: 'small', width: 30, height: 12, rows: open(30, 12), deposits: [{ x: 6, y: 4, kind: 'ore', amount: 300 }, { x: 23, y: 7, kind: 'ore', amount: 300 }], sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] };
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
  api.matches = cannedMatches(); api.running = cannedRunning(); api.pageSize = 3; api.listError = null; api.createError = null; api.ratings = cannedRatings(); api.ratingsError = null; api.unranked = cannedUnranked(); api.tournaments = cannedTournaments(); api.earlier = []; api.tournamentPosts.length = 0; api.tournamentActions.length = 0; api.publicPlayers = cannedPublicPlayers(); api.playersError = null; api.replay = null; api.fleets = {}; api.agents = null; api.code = {}; api.diffs = {}; api.fixtures = []; api.fixturePosts.length = 0; api.commentaryPosts.length = 0; api.players = cannedPlayers(); api.suggestions = cannedSuggestions(); api.gatewayCap = null; api.endpoints = []; api.endpointPatches.length = 0; api.adminRefusal = null; api.admin = false; api.videoPosts.length = 0;
  api.posts.length = 0; api.paths.length = 0; api.signedOut = false; api.requests.length = 0; consoleText.length = 0;
  context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  page = await context.newPage();
  // Errors from the two app pages only: not the browser's own note about a failed request (tests stage those),
  // and not the viewer, which the last step of a create opens with no match behind it.
  const ours = () => !page.url().includes('/m/');
  // Nor the fake API's refusal of a live match's socket (it serves none), which the small viewer on a match page asks for.
  const noSocket = (t: string) => /^WebSocket connection to .*\/live' failed/.test(t);
  page.on('console', (m) => { consoleText.push(m.text()); if (m.type() === 'error' && ours() && !m.text().startsWith('Failed to load resource') && !noSocket(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => { if (ours()) errors.push(String(e)); });
});

afterAll(async () => { await browser?.close(); await api?.close(); });

/** How long to wait for the viewer in a page's frame, which shares the page's time with a 3D map. */
const SLOW = { timeout: 30_000 };
const rowsOf = (list: string) => page.locator(`${list} article.match`);
/** Sets faction n's model: picked from the pulldown when it is offered there, else typed under "Other". */
async function setModel(n: number, id: string): Promise<void> {
  const row = faction(n), pick = row.locator('[data-f="pick"]');
  const offered = await pick.locator(`option[value="${id}"]`).count();
  await pick.selectOption(offered ? id : '__other');
  if (!offered) await row.locator('[data-f="model"]').fill(id);
}
const openForm = async () => { await page.goto(`${api.url}/admin/new`); await page.waitForSelector('#maps input[name="map"]'); };
const faction = (n: number) => page.locator('fieldset.faction').nth(n - 1);
const summary = () => page.locator('#errors-list li').allInnerTexts();

/** A finished commentary that left a cut, for the canned match with this id. */
const withCut = (id: string, over: Partial<NonNullable<import('../src/server/api').MatchInfo['commentary']>> = {}): NonNullable<import('../src/server/api').MatchInfo['commentary']> =>
  ({ state: 'done', model: 'claude-opus-5-5', usd: 1, error: null, notesUrl: `/api/matches/${id}/notes`, shotsUrl: `/api/matches/${id}/shots`, ...over });

describe('home', () => {
  it('shows the standings best first, what is on air, and the latest results with the winner in bold', async () => {
    api.pageSize = 24;
    api.matches[0].posterUrl = `/api/matches/${fakeId(107)}/poster?v=1`;
    api.matches[0].commentary = withCut(fakeId(107));
    api.running[0].commentary = { state: 'running', model: 'claude-opus-5-5', usd: 0.1, error: null, notesUrl: null, shotsUrl: null };
    await page.goto(`${api.url}/`);
    await page.waitForSelector('#standings-rows tr');
    const rows = await page.locator('#standings-rows tr').evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim()));
    expect(rows).toEqual(['1 Claude Opus 5 5 1104 3-1-0 4', '2 Claude Sonnet 5 5 1010 1-1-2 4', '3 Scripted 962 0-0-2 2']);
    // The uncertainty is on hover and on the model's page, not in the table.
    expect(await page.locator('#standings-rows .rating').first().getAttribute('title')).toBe('±212');
    expect(await page.locator('#standings-state').isHidden()).toBe(true);
    // Below them the models with no rated series yet, by their tentative line, named as players; then, in one line,
    // players that have not played.
    await page.waitForSelector('#unranked-rows tr');
    const waiting = await page.locator('#unranked-rows tr').evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim()));
    expect(waiting).toEqual(['1 Kimi K3.1 Pro 1031 2-0-0 2', '2 Gemini 3.5 Flash 978 1-2-2 5']);
    expect(await page.locator('#unranked-title').innerText()).toBe('Unranked');
    expect(await page.locator('#idle').innerText()).toBe('Not yet played: GPT-6 Luna.');
    expect(await page.locator('#idle a').getAttribute('href')).toBe('/models/openai/gpt-6-luna');
    expect(await page.locator('#unranked-rows a').first().getAttribute('href')).toBe('/models/moonshotai/kimi-k3.1-pro');
    await page.waitForSelector('#results a');
    const onair = page.locator('#onair');
    expect(await onair.getAttribute('href')).toBe(`/m/${fakeId(108)}`);
    expect((await onair.innerText()).replace(/\s+/g, ' ')).toBe('ON AIR Claude Opus 5 5 v Claude Opus 5 5 2:00 of 10:00 · highlands Watch live');
    expect(await page.locator('#results a').first().getAttribute('href')).toBe(`/m/${fakeId(107)}`);
    expect(await page.locator('#motd-link').getAttribute('href')).toBe(`/m/${fakeId(107)}`);
    // The match of the day leads the page, above the standings: the newest commentated match, its voxel overview shown.
    expect(await page.locator('#motd-link').innerText()).toBe('Claude Opus 5 5 beat Claude Sonnet 5 5');
    expect(await page.locator('#motd-watch').getAttribute('href')).toBe(`/m/${fakeId(107)}`);
    expect(await page.locator('#motd-watch').innerText()).toBe('Highlights');
    // A result with a commentary wears the badge; the others do not.
    expect(await page.locator('#results li').first().locator('.badge.commentary').innerText()).toBe('COMMENTARY');
    expect(await page.locator('#results .badge.commentary').count()).toBe(1);
    await expect.poll(() => page.locator('#motd-pic').isVisible()).toBe(true);
    expect(await page.evaluate(() => document.getElementById('motd')!.getBoundingClientRect().bottom <= document.getElementById('standings')!.getBoundingClientRect().top)).toBe(true);
    // The question is the page's one h1, at the top above the match of the day, the pitch as its subline.
    expect(await page.locator('h1').allInnerTexts()).toEqual(['Which AI builds the best robot army?']);
    expect(await page.evaluate(() => document.querySelector('h1')!.getBoundingClientRect().bottom <= document.getElementById('motd')!.getBoundingClientRect().top)).toBe(true);
    expect(await page.locator('#pitch-sub').innerText()).toMatch(/^Each model gets its own computer/);
    expect(await page.locator('#brand img').getAttribute('alt')).toBe('Ore Wars');
    expect(await page.locator('#brand img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0); // the logo file is served
    expect(await page.locator('link[rel="icon"][type="image/svg+xml"]').getAttribute('href')).toMatch(/favicon\.svg$/);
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

  it('only ever features a match with a commentary: the match of the day, what is on air, and what is next', async () => {
    api.pageSize = 24;
    const soon = Date.now() + 3_600_000;
    const fixture = (n: number, runAt: number, commentary: string | null): import('../src/server/api').Fixture => ({ id: fakeId(n), created: 1, runAt, status: 'scheduled', map: 'faultline', tickCap: null, public: true, matchId: null, error: null, commentary, factions: [{ name: 'red', adapter: 'devbox', model: 'anthropic/claude-opus-5.5' }, { name: 'blue', adapter: 'devbox', model: 'z-ai/glm-5.3' }] });
    // No commentary anywhere: no match of the day, nothing on air, no next match, though the results are listed.
    api.fixtures = [fixture(960, soon, null)]; api.tournaments = [];
    await page.goto(`${api.url}/`);
    await page.waitForSelector('#results a');
    await expect.poll(() => api.requests.some((r) => r.includes('/api/fixtures'))).toBe(true);
    await page.waitForTimeout(300);
    expect(await page.locator('#motd').isHidden()).toBe(true);
    expect(await page.locator('#onair').isHidden()).toBe(true);
    expect(await page.locator('#results .badge').count()).toBe(0);
    expect(api.requests).toContain('GET /api/matches?scripted=no&void=no&commentary=yes&limit=40');
    // An older match with a commentary is featured over newer ones without; a scheduled match with one is next.
    api.matches[1].commentary = withCut(fakeId(106));
    api.fixtures.push(fixture(961, soon + 60_000, 'anthropic/claude-opus-5.5'));
    await page.goto(`${api.url}/`);
    await expect.poll(() => page.locator('#motd-link').getAttribute('href')).toBe(`/m/${fakeId(106)}`);
    expect(await page.locator('#results a').first().getAttribute('href')).toBe(`/m/${fakeId(107)}`);
    await page.waitForSelector('#onair:not([hidden])');
    expect((await page.locator('#onair').innerText()).replace(/\s+/g, ' ')).toMatch(/^NEXT .* · faultline$/);
    expect(await page.locator('#onair-tag').innerText()).toBe('NEXT');
  });

  it('says what this is before the standings: a pitch, four steps and a link to How it works', async () => {
    await page.goto(`${api.url}/`);
    await page.waitForSelector('#standings-rows tr');
    expect(await page.locator('#pitch-title').innerText()).toBe('AI models build robot armies, then watch them fight.');
    expect(await page.locator('#pitch .steps b').allInnerTexts()).toEqual(['Design', 'Program', 'Fight', 'Adapt']);
    expect(await page.locator('#pitch .steps img.icon').count()).toBe(4);
    expect(await page.locator('#pitch .bots img').count()).toBe(4);
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll<HTMLImageElement>('#pitch img')].every((i) => i.complete && i.naturalWidth > 0))).toBe(true);
    expect(await page.locator('#pitch .more a').getAttribute('href')).toBe('/how');
    expect(await page.evaluate(() => document.getElementById('pitch')!.getBoundingClientRect().bottom <= document.getElementById('standings')!.getBoundingClientRect().top)).toBe(true);
    expect(await page.locator('#top nav a[href="/how"]').innerText()).toBe('How it works');
  });

  it('names the ways to watch the match of the day as the rest of the site does: Highlights and Full match', async () => {
    const id = fakeId(107);
    api.matches[0].commentary = withCut(id);
    await page.goto(`${api.url}/`);
    await expect.poll(() => page.locator('#motd-full').isVisible()).toBe(true);
    expect(await page.locator('#motd .links a').allInnerTexts()).toEqual(['Highlights', 'Full match']);
    // The match's page plays the cut; at a moment it opens on the timeline.
    expect(await page.locator('#motd-watch').getAttribute('href')).toBe(`/m/${id}`);
    expect(await page.locator('#motd-full').getAttribute('href')).toBe(`/m/${id}?t=0`);
  });

  it('plays the match of the day, muted, over its voxel overview: its video, else the small viewer; the picture alone for less motion', async () => {
    const id = fakeId(107);
    api.matches[0].posterUrl = `/api/matches/${id}/poster?v=1`;
    api.matches[0].commentary = withCut(id);
    // A stand-in for the small viewer, so that the test says when it is ready, pressed and done.
    let frames = 0;
    await page.route(/\/m\/[^/?]+\?frame=small$/, (r) => { frames++; return r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>small</title>' }); });
    await page.goto(`${api.url}/`);
    await page.waitForSelector('#motd-play iframe');
    expect(await page.locator('#motd-play iframe').getAttribute('src')).toBe(`/m/${id}?frame=small`);
    // See-through until the viewer says it is ready; beneath it the voxel overview of the map, never the map drawn flat.
    expect(await page.locator('#motd-play').getAttribute('class')).toContain('waiting');
    await expect.poll(() => page.locator('#motd-pic').isVisible()).toBe(true);
    expect(await page.locator('#motd-still').evaluate((i: HTMLImageElement) => i.src)).toBe(`${api.url}/api/matches/${id}/poster?v=1&view=overview`);
    expect(await page.locator('#motd canvas').count()).toBe(0);
    const small = page.frameLocator('#motd-play iframe').locator('title');
    await small.evaluate(() => window.parent.postMessage({ oreWar: 'ready', mode: 'commentary', cut: true }, location.origin));
    await expect.poll(() => page.locator('#motd-play').getAttribute('class')).not.toContain('waiting');
    // A cut that has ended starts again.
    await small.evaluate(() => { (window as unknown as { __cut: unknown }).__cut = { done: true, ms: 9000, shot: 3, total: 9000 }; });
    await expect.poll(() => frames, { timeout: 10_000 }).toBe(2);
    expect(await page.locator('#motd-play').getAttribute('class')).toContain('waiting');
    // A press on it opens the match.
    await page.frameLocator('#motd-play iframe').locator('title').evaluate(() => window.parent.postMessage({ oreWar: 'expand' }, location.origin));
    await page.waitForURL(`${api.url}/m/${id}`);

    // A video plays there only for a match with no replay to play (the video is upright, for phones).
    api.matches[0].commentary = withCut(id, { videoUrl: `/api/matches/${id}/video.mp4` });
    const replayUrl = api.matches[0].replayUrl;
    api.matches[0].replayUrl = null as never;
    // The video is held back until the test has looked, then refused.
    let refuse = (): void => {};
    const held = new Promise<void>((ok) => { refuse = ok; });
    await page.route(/video\.mp4$/, async (r) => { await held; await r.abort(); });
    await page.goto(`${api.url}/`);
    await page.waitForSelector('#motd-play video', { state: 'attached' });
    const video = page.locator('#motd-play video');
    expect(await video.getAttribute('src')).toBe(`/api/matches/${id}/video.mp4`);
    expect(await video.evaluate((v) => [(v as HTMLVideoElement).muted, (v as HTMLVideoElement).autoplay, (v as HTMLVideoElement).loop])).toEqual([true, true, true]);
    expect(await page.locator('#motd-play a.cover').getAttribute('href')).toBe(`/m/${id}`);
    // A video that fails is taken away, and the picture stays.
    refuse();
    await expect.poll(() => page.locator('#motd-play').isHidden()).toBe(true);
    expect(await page.locator('#motd-pic').isVisible()).toBe(true);
    api.matches[0].replayUrl = replayUrl;

    // A match with no overview shows its poster instead.
    await page.route(/view=overview/, (r) => r.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));
    await page.goto(`${api.url}/`);
    await expect.poll(() => page.locator('#motd-still').evaluate((i: HTMLImageElement) => i.src)).toBe(`${api.url}/api/matches/${id}/poster?v=1`);
    await expect.poll(() => page.locator('#motd-pic').isVisible()).toBe(true);
    await page.unroute(/view=overview/);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`${api.url}/`);
    await expect.poll(() => page.locator('#motd-pic').isVisible()).toBe(true);
    expect(await page.locator('#motd-play').isHidden()).toBe(true);
    expect(await page.locator('#motd-play > *').count()).toBe(0);
  });

  it("puts a tournament's next game on the bar when nothing is on air", async () => {
    api.running = []; api.fixtures = [];
    const [open] = cannedTournaments();
    // Its live game over, the replay is next.
    api.tournaments = [{ ...open, games: open.games.map((g) => g.status === 'live' ? { ...g, status: 'done' as const, winner: g.a } : g) }];
    await page.goto(`${api.url}/`);
    await page.waitForSelector('#onair:not([hidden])');
    expect(await page.locator('#onair-tag').innerText()).toBe('NEXT');
    expect(await page.locator('#onair-who').innerText()).toBe('GPT-6 Luna v Llama 4');
    expect(await page.locator('#onair-where').innerText()).toMatch(/^Open Weights Cup Dec 2026 · Round 2 · today \d\d:\d\d$/);
    expect(await page.locator('#onair').getAttribute('href')).toBe('/tournaments/open-weights-cup/2026-12');
  });

  it('says so when nothing is rated, nothing is on air and nothing has finished', async () => {
    api.ratings = []; api.matches = []; api.running = []; api.unranked = []; api.publicPlayers = []; api.tournaments = [];
    await page.goto(`${api.url}/`);
    await expect.poll(() => page.locator('#standings-state').innerText()).toBe('No rated matches yet.');
    expect(await page.locator('#unranked-box').isHidden()).toBe(true);
    await expect.poll(() => page.locator('#results-state').innerText()).toBe('No matches have finished yet.');
    expect(await page.locator('#standings').isHidden()).toBe(true);
    expect(await page.locator('#onair').isHidden()).toBe(true);
    expect(await page.locator('#motd').isHidden()).toBe(true);
  });

  it('while nothing is rated, the tentative table is the standings, with no empty box above it', async () => {
    api.ratings = [];
    await page.goto(`${api.url}/`);
    await page.waitForSelector('#unranked-rows tr');
    expect(await page.locator('#unranked-title').innerText()).toBe('Provisional standings');
    expect(await page.locator('#standings-state').isHidden()).toBe(true);
    expect(await page.locator('#standings').isHidden()).toBe(true);
    expect(await page.locator('#unranked-rows tr').count()).toBe(2);
  });

  it('shows equal ratings as a shared place', async () => {
    api.ratings = []; api.unranked = cannedUnranked().map((m) => ({ ...m, rating: 1138 }));
    await page.goto(`${api.url}/`);
    await page.waitForSelector('#unranked-rows tr');
    expect(await page.locator('#unranked-rows .pos').allInnerTexts()).toEqual(['=1', '=1']);
  });

  it('reports a failed load and loads again on request', async () => {
    api.ratingsError = 'the database is asleep'; api.listError = 'no list today'; api.playersError = 'no players today';
    await page.goto(`${api.url}/`);
    await expect.poll(() => page.locator('#standings-state [role="alert"]').innerText()).toBe('Could not load the standings. the database is asleep');
    await expect.poll(() => page.locator('#results-state [role="alert"]').innerText()).toBe('Could not load matches. no list today');
    api.ratingsError = null; api.listError = null;
    await page.locator('#standings-state button').click();
    await page.locator('#results-state button').click();
    await page.waitForSelector('#standings-rows tr');
    // Without the players the ids, tidied, stand in for names.
    expect(await page.locator('#unranked-rows tr').first().innerText()).toContain('Kimi K3.1 Pro');
    api.playersError = null;
    await page.waitForSelector('#results a');
    expect(await page.locator('#standings-state').isHidden()).toBe(true);
  });
});

describe('home: the match of the day', () => {
  it('leads with the tagline, then the sides face off: robot, name, result and standing', async () => {
    const { repoFiles, starterSetup, fleetAt } = await import('../src/harness/repo');
    const files = repoFiles({ ...starterSetup(), livery: { primary: '#2f6fd0', accent: '#f0c419' } });
    api.fleets = { 'claude-opus-5-5': await fleetAt({ commit: 'f'.repeat(40), read: async (p) => files.get(p) ?? null }) };
    api.matches[0].commentary = { ...withCut(fakeId(107)), tagline: 'Early fighters, dry factory' };
    api.matches[0].interest = { score: 70, tagline: 'Not this one', story: null, author: 'claude-haiku-5-5' };
    await page.goto(`${api.url}/`);
    await page.waitForSelector('#motd .vs .fighter');
    // The commentator's tagline is the headline, linked to the match; the result is on the card.
    expect(await page.locator('#motd-link').innerText()).toBe('Early fighters, dry factory');
    expect(await page.locator('#motd-link').getAttribute('href')).toBe(`/m/${fakeId(107)}`);
    expect(await page.locator('#motd-rich .badge.rich').innerText()).toBe('MOTHER LODE');
    expect(await page.locator('#motd .vs .who').allInnerTexts()).toEqual(['Claude Opus 5 5', 'Claude Sonnet 5 5']);
    expect(await page.locator('#motd .vs .outcome').allInnerTexts()).toEqual(['WON', 'LOST']);
    expect(await page.locator('#motd .vs .fighter').evaluateAll((els) => els.map((e) => e.className))).toEqual(['fighter won', 'fighter lost']);
    await expect.poll(() => page.locator('#motd .vs .rank').allInnerTexts()).toEqual(['#1 · 1104', '#2 · 1010']);
    expect(await page.locator('#motd .vs .fighter').first().getAttribute('href')).toBe('/models/claude-opus-5-5');
    // Opus has a repository, so one of its robots stands on its side; Sonnet has none and keeps only its colour.
    await expect.poll(() => page.locator('#motd .vs .fighter').first().locator('canvas').count()).toBe(1);
    expect(await page.locator('#motd .vs .fighter').nth(1).locator('canvas').count()).toBe(0);
  });

  it('falls back to the scorer\'s tagline, then to the result', async () => {
    api.matches[0].commentary = withCut(fakeId(107));
    api.matches[0].interest = { score: 20, tagline: 'Raiders overran the base', story: null, author: 'claude-haiku-5-5' };
    await page.goto(`${api.url}/`);
    await expect.poll(() => page.locator('#motd-link').innerText()).toBe('Raiders overran the base');
    expect(await page.locator('#motd-rich .badge').count()).toBe(0);
  });
});

describe('a model', () => {
  it("shows its fleet now and a line of its notes, from its repository", async () => {
    const { repoFiles, starterSetup, fleetAt } = await import('../src/harness/repo');
    const files = repoFiles({ ...starterSetup(), notes: '# Notes\nRaiders <b>wait</b> for the second wake-up.\n', livery: { primary: '#2f6fd0', accent: '#f0c419' } });
    api.fleets = { 'claude-opus-5-5': await fleetAt({ commit: 'f'.repeat(40), read: async (p) => files.get(p) ?? null }) };
    const players = api.publicPlayers;
    api.publicPlayers = [...players, { ...players[0], model: 'claude-opus-5-5', repo: 'claude-opus-5-5', label: 'Claude Opus 5.5' }];
    await page.goto(`${api.url}/models/claude-opus-5-5`);
    await page.waitForSelector('#fleet .bot');
    expect(await page.locator('#fleet .bot b').allInnerTexts()).toEqual(['miner', 'relay', 'raider', 'heavy']);
    expect(await page.locator('#fleet canvas.portrait').count()).toBe(await page.locator('#fleet .bot').count() + 1);
    // Its base comes first, in the faction's base look, named by its base program.
    expect(await page.locator('#fleet li').first().getAttribute('class')).toBe('base');
    expect(await page.locator('#fleet .base b').innerText()).toBe('foreman');
    expect(await page.locator('#fleet .base canvas').getAttribute('aria-label')).toBe('Its base, running foreman');
    expect(await page.locator('#fleet-line').innerText()).toBe('“Raiders <b>wait</b> for the second wake-up.”');
    // Its repository, in the sidebar: the clone command and a link to how to read it.
    expect(await page.locator('aside #repo-box').isVisible()).toBe(true);
    expect(await page.locator('#repo-cmd').innerText()).toBe(`git clone ${api.url}/git/claude-opus-5-5.git`);
    expect(await page.locator('#repo-box a').getAttribute('href')).toBe('/data#repos');
    api.publicPlayers = players;
    expect(errors).toEqual([]);
    await page.locator('#profile').screenshot({ path: join(root, 'out/app-model-fleet-desktop.png') });
    // A model with no repository: no fleet section.
    const asked = page.waitForResponse((r) => r.url().includes('/api/models/fleet'));
    await page.goto(`${api.url}/models/claude-sonnet-5-5`);
    expect((await asked).status()).toBe(404);
    await page.waitForSelector('#name:not(:empty)');
    expect(await page.locator('#fleet-box').isHidden()).toBe(true);
  });
  it('shows its rating, a graph with an uncertainty band, and its matches newest first', async () => {
    api.matches[1].commentary = withCut(fakeId(106));
    api.modelSpend = { 'claude-opus-5-5': { matches: 4, calls: 190, input: 8_400_000, output: 72_000, usd: 4.92, priced: 4, ms: 2 * 3_000_000, timed: 2 } };
    await page.goto(`${api.url}/`);
    await page.locator('#standings-rows a', { hasText: 'Claude Opus 5 5' }).click();
    await page.waitForSelector('#matches a');
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe('/models/claude-opus-5-5');
    expect(await page.locator('#name').innerText()).toBe('Claude Opus 5 5');
    expect(await page.locator('#rating').innerText()).toBe('1104');
    expect((await page.locator('#kicker').innerText()).toLowerCase()).toBe('model · rank 1');
    expect(await page.locator('#spread').innerText()).toBe('±212');
    expect((await page.locator('#facts').innerText()).replace(/\s+/g, ' ')).toContain('Won, drawn, lost 3-1-0 Rated results 4 Matches 3');
    // Spend per match in short rows, not one line that wraps.
    expect((await page.locator('#facts').innerText()).replace(/\s+/g, ' ')).toContain('Model calls per match 48 Tokens per match 2.1M in · 18k out Cost per match $1.23 Model time per match 50 min');
    api.modelSpend = {};
    expect(await page.locator('#modelid').innerText()).toBe('claude-opus-5-5');
    expect(await page.locator('#about').isHidden()).toBe(true);
    expect(await page.locator('#graph polygon').getAttribute('points')).toMatch(/^[\d., ]+$/);
    expect((await page.locator('#graph polygon').getAttribute('points'))!.split(' ')).toHaveLength(8);
    expect(await page.locator('#graph circle').count()).toBe(4);
    expect(await page.locator('#graph').getAttribute('aria-label')).toBe('Rating from 1014 to 1104 over 4 rated results, with its uncertainty');
    // Rated results and single matches in one list, newest first.
    const rows = await page.locator('#matches a').evaluateAll((els) => els.map((e) => `${e.getAttribute('href')} ${(e as HTMLElement).innerText.replace(/\s+/g, ' ').trim().replace(/^\S+ \S+ /, '')}`));
    expect(rows).toEqual([
      // Live first: the match it is playing now, with no change to its line yet.
      `/m/${fakeId(108)} Live now v itself As red, blue watch`,
      `/m/${fakeId(107)} Won v Gemini 3.5 Flash As red +20`, `/series/${fakeId(700)} Won v GPT X Series, as red +30`,
      `/m/${fakeId(106)} Drew v Scripted COMMENTARY As red +20`, `/m/${fakeId(105)} Lost v Scripted As red +20`,
      `/m/${fakeId(102)} Lost v GPT X As red -20`, `/series/${fakeId(700)} Won v GPT X Series, as red +30`, `/m/${fakeId(100)} Lost v GPT X As red -20`,
    ]);
    // Only the one with a commentary says so.
    expect(await page.locator('#matches li').nth(3).locator('.badge.commentary').count()).toBe(1);
    expect(await page.locator('#matches .badge').count()).toBe(1);
    expect(await page.locator('#history-box').count()).toBe(0);
    expect(await page.locator('#matches-none').isHidden()).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await page.screenshot({ path: join(root, 'out/app-model-desktop.png'), fullPage: true });
  });

  it("lists a match it is playing now, and one that is over but not yet on record, above its finished ones", async () => {
    const [live] = cannedRunning();
    api.running = [
      { ...live, id: fakeId(120), created: live.created + 2, factions: [{ ...live.factions[0], model: 'z-ai/glm-5.3' }, { ...live.factions[1], name: 'blue', model: 'moonshotai/kimi-k3.1-pro' }] },
      { ...live, id: fakeId(121), created: live.created + 1, replayUrl: '/r', factions: [{ ...live.factions[0], model: 'moonshotai/kimi-k3.1-pro', place: 1 }, { ...live.factions[1], name: 'blue', model: 'scripted', place: 2 }] },
      { ...live, id: fakeId(122), factions: [{ ...live.factions[0], model: 'z-ai/glm-5.3' }, { ...live.factions[1], model: 'openai/gpt-6-luna' }] },
    ];
    await page.goto(`${api.url}/models/moonshotai/kimi-k3.1-pro`);
    await page.waitForSelector('#matches a');
    const rows = await page.locator('#matches a').evaluateAll((els) => els.map((e) => `${e.getAttribute('href')} ${(e as HTMLElement).innerText.replace(/\s+/g, ' ').trim().replace(/^\S+ \S+ /, '')}`));
    expect(rows.slice(0, 2)).toEqual([`/m/${fakeId(120)} Live now v GLM 5.3 As blue watch`, `/m/${fakeId(121)} Just finished v Scripted As red not on record yet`]);
    expect(rows).toHaveLength(4); // and its two finished matches; the one it is not in stays off
    // A player whose only match is the one being played: that, not "No matches yet".
    await page.goto(`${api.url}/models/openai/gpt-6-luna`);
    await page.waitForSelector('#matches a');
    expect(await page.locator('#matches a').count()).toBe(1);
    expect(await page.locator('#matches-none').isHidden()).toBe(true);
    expect(errors).toEqual([]);
  });

  it('fits a phone, the graph scrolling in its own box', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(`${api.url}/models/claude-sonnet-5-5`);
    await page.waitForSelector('#matches a');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-model-mobile.png'), fullPage: true });
  });

  it('an unranked model: its name and line, its tentative place, its matches', async () => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${api.url}/`);
    await page.locator('#unranked-rows a', { hasText: 'Kimi K3.1 Pro' }).click();
    await page.waitForSelector('#matches a');
    expect(await page.locator('#name').innerText()).toBe('Kimi K3.1 Pro');
    expect(await page.title()).toBe('Ore Wars: Kimi K3.1 Pro');
    expect(await page.locator('#modelid').innerText()).toBe('moonshotai/kimi-k3.1-pro');
    expect(await page.locator('#about').innerText()).toBe('Mid-tier model from Moonshot AI.');
    expect((await page.locator('#kicker').innerText()).toLowerCase()).toBe('provisional #1');
    expect(await page.locator('#rating').innerText()).toBe('1031');
    // Two matches: the rating plainly, said to be unsettled; no ± and no graph of two dots.
    expect((await page.locator('#spread').innerText()).toLowerCase()).toBe('2 matches: not settled yet');
    expect(await page.locator('#graph-box').isHidden()).toBe(true);
    expect(await page.locator('#matches a').count()).toBe(2);
    expect(await page.locator('#matches a').first().innerText()).toContain('v Gemini 3.5 Flash');
    expect(errors).toEqual([]);
    await page.screenshot({ path: join(root, 'out/app-model-unranked-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 800 });
    await page.reload();
    await page.waitForSelector('#matches a');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-model-unranked-mobile.png'), fullPage: true });
  });

  it('a model with a few matches: its tentative graph', async () => {
    await page.goto(`${api.url}/models/google/gemini-3.5-flash`);
    await page.waitForSelector('#matches a');
    expect((await page.locator('#spread').innerText()).toLowerCase()).toBe('±251 · tentative');
    expect(await page.locator('#graph-title').innerText()).toBe('Tentative rating');
    expect(await page.locator('#graph').getAttribute('aria-label')).toBe('Tentative rating from 938 to 978 over 3 matches, with its uncertainty');
  });

  it('a model with one match: not settled yet', async () => {
    api.unranked = cannedUnranked().map((m) => (m.model === 'moonshotai/kimi-k3.1-pro' ? { ...m, matches: 1, wins: 1 } : m));
    await page.goto(`${api.url}/models/moonshotai/kimi-k3.1-pro`);
    await page.waitForSelector('#matches a');
    expect(await page.locator('#rating').innerText()).toBe('1031');
    expect((await page.locator('#spread').innerText()).toLowerCase()).toBe('1 match: not settled yet');
    expect(await page.locator('#graph-box').isHidden()).toBe(true);
  });

  it('a player that has not played: its name and line, and no matches yet', async () => {
    await page.goto(`${api.url}/models/openai/gpt-6-luna`);
    await expect.poll(() => page.locator('#profile').isVisible()).toBe(true);
    // No repository yet, so no fleet to ask for (it would only be refused).
    expect(api.requests.filter((r) => r.includes('/api/models/fleet'))).toEqual([]);
    await expect.poll(() => page.locator('#profile').isVisible()).toBe(true);
    expect(await page.locator('#name').innerText()).toBe('GPT-6 Luna');
    expect(await page.locator('#kicker').innerText()).toMatch(/^unranked$/i);
    expect(await page.locator('#rating').innerText()).toBe('–');
    expect((await page.locator('#spread').innerText()).toLowerCase()).toBe('no matches yet');
    expect(await page.locator('#graph-box').isHidden()).toBe(true);
    expect(await page.locator('#matches-none').isVisible()).toBe(true);
  });

  it('says so for an unknown model, for no name, and for a failed load', async () => {
    await page.goto(`${api.url}/models/${encodeURIComponent('<b>nobody</b>')}`);
    await expect.poll(() => page.locator('#state').innerText()).toContain('No such model.');
    expect(await page.locator('#profile').isHidden()).toBe(true);
    await page.goto(`${api.url}/models`);
    await expect.poll(() => page.locator('#state').innerText()).toContain('No model named.');
    expect(await page.locator('#state a').getAttribute('href')).toBe('/');
    api.ratingsError = 'the database is asleep';
    await page.goto(`${api.url}/models/scripted`);
    await expect.poll(() => page.locator('#state [role="alert"]').innerText()).toBe('Could not load the model. the database is asleep');
    api.ratingsError = null;
    await page.locator('#state button').click();
    await page.waitForSelector('#matches a');
    expect(await page.locator('#name').innerText()).toBe('Scripted');
  });
});

describe('a series', () => {
  it('opens from a model result and shows model and pair verdicts', async () => {
    await page.goto(`${api.url}/models/claude-opus-5-5`);
    await page.locator('#matches a[href^="/series/"]').first().click();
    await page.waitForSelector('#series:not([hidden])');
    expect(await page.locator('#headline').innerText()).toBe('claude-opus-5-5 v claude-sonnet-5-5 v gpt-x');
    expect((await page.locator('#kicker').innerText()).toLowerCase()).toContain('2 maps · 32 games a pair');
    expect(await page.locator('#models-rows tr').count()).toBe(2);
    expect(await page.locator('#models-rows tr').first().innerText()).toMatch(/claude-opus-5-5\s+v\s+claude-sonnet-5-5\s+claude-opus-5-5\s+75%/);
    expect(await page.locator('#pairs-rows tr').count()).toBe(3);
    expect(await page.locator('#pairs-rows tr').nth(1).innerText()).toContain('Not separated');
    expect(await page.locator('#pairs-rows tr').nth(2).locator('td').last().innerText()).toBe('No');
    expect(await page.locator('#pairs-rows a').first().getAttribute('href')).toBe('/models/claude-opus-5-5');
    expect(await page.locator('#file').getAttribute('href')).toBe(`/api/series/${fakeId(700)}/file`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await page.screenshot({ path: join(root, 'out/app-series-desktop.png'), fullPage: true });
  });

  it('fits a phone', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(`${api.url}/series/${fakeId(700)}`);
    await page.waitForSelector('#series:not([hidden])');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-series-mobile.png'), fullPage: true });
  });

  it('says so for an unknown series and for none named', async () => {
    await page.goto(`${api.url}/series/nope`);
    await expect.poll(() => page.locator('#state').innerText()).toContain('No such series.');
    await page.goto(`${api.url}/series`);
    await expect.poll(() => page.locator('#state').innerText()).toContain('No series named.');
  });
});

describe('tournaments', () => {
  it('lists every tournament by series, with the open one under "Now" and the winner crowned', async () => {
    await page.goto(`${api.url}/tournaments`);
    await page.waitForSelector('#all-rows tr');
    expect(await page.locator('#top nav a[aria-current="page"]').innerText()).toBe('Tournaments');
    expect(await page.locator('#open-title').innerText()).toBe('Now');
    const card = page.locator('#open .t-card');
    expect(await card.count()).toBe(1);
    expect(await card.getAttribute('href')).toBe('/tournaments/open-weights-cup/2026-12');
    expect((await card.innerText()).replace(/\s+/g, ' ')).toMatch(/● Round 2 4 models · 5 matches Open Weights Cup Dec 2026 Round 2: playing now Kimi K3.1 Pro VS GLM 5.3/i);
    const rows = await page.locator('#all-rows tr').evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim()));
    expect(rows).toEqual(['Frontier Cup the biggest models from each lab', 'Nov 2026 Claude Sonnet 5.5 Claude Opus 5.5 4 5 Nov 3 – 5', 'Open Weights Cup open-weights and low-cost models', expect.stringMatching(/^Dec 2026 Round 2: playing now 4 2\/5 \w+ \d+ –$/)]);
    expect(await page.locator('#all-rows .winner svg.crown').count()).toBe(1);
    expect(errors).toEqual([]);
    await page.screenshot({ path: join(root, 'out/app-tournaments.png'), fullPage: true });
  });

  it('hides "Now" with nothing open, and reads "Now and next" with two', async () => {
    api.tournaments = cannedTournaments().filter((t) => t.status === 'done');
    await page.goto(`${api.url}/tournaments`);
    await page.waitForSelector('#all-rows tr');
    expect(await page.locator('#open-box').isHidden()).toBe(true);
    const [open, done] = cannedTournaments();
    api.tournaments = [open, done, { ...open, id: 't3', month: '2027-01', name: 'Open Weights Cup Jan 2027', status: 'scheduled', startAt: Date.now() + 30 * 86_400_000, games: [] }];
    await page.goto(`${api.url}/tournaments`);
    await page.waitForSelector('#all-rows tr');
    expect(await page.locator('#open-title').innerText()).toBe('Now and next');
    expect(await page.locator('#open .t-card').count()).toBe(2);
    expect(await page.locator('#open .t-card').nth(1).innerText()).toContain('Starts ');
  });

  it('shows one under way: the live game, the final to come, standings and each round with its void replay', async () => {
    await page.goto(`${api.url}/tournaments/open-weights-cup/2026-12`);
    await page.waitForSelector('#tournament:not([hidden])');
    expect(await page.locator('#headline').innerText()).toBe('Open Weights Cup Dec 2026');
    expect(await page.locator('#tag').innerText()).toMatch(/● round 2/i);
    expect((await page.locator('#hero').innerText()).replace(/\s+/g, ' ')).toMatch(/round 2 · playing now Kimi K3.1 Pro v GLM 5.3 Watch live/i);
    expect(await page.locator('#hero a').getAttribute('href')).toBe(`/m/${fakeId(200)}`);
    expect(await page.locator('#how').innerText()).toContain('The top 2 by wins meet in the final.');
    expect((await page.locator('#bracket').innerText()).replace(/\s+/g, ' ')).toMatch(/^Final 1st seed 2nd seed Expected /i);
    expect(await page.locator('#standings-rows tr').count()).toBe(4);
    expect(await page.locator('#standings-rows tr').first().innerText()).not.toContain('entry order');
    const r2 = page.locator('#rounds > div').nth(1);
    expect(await r2.locator('.m').evaluateAll((els) => els.map((e) => e.className))).toEqual(['m live', 'm void', 'm soon']);
    expect(await r2.locator('.m.void').innerText()).toContain('Void: provider outage');
    expect(await r2.locator('.m.soon').innerText()).toMatch(/Replay of a void match · Expected /);
    // Every card in the rounds and the bracket is the same height, whether it names its sides or not.
    expect(new Set(await page.locator('#rounds .m').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))).size).toBe(1);
    expect(errors).toEqual([]);
    await page.screenshot({ path: join(root, 'out/app-tournament-open.png'), fullPage: true });
  });

  it("labels a tournament game's match page and says what it meant for each side", async () => {
    await page.goto(`${api.url}/m/${fakeId(107)}`);
    const chip = page.locator('#kicker .tchip');
    await chip.waitFor();
    expect((await chip.innerText()).replace(/\s+/g, ' ')).toMatch(/Open Weights Cup Dec 2026 · Round 1/i);
    expect(await chip.getAttribute('href')).toBe('/tournaments/open-weights-cup/2026-12');
    const card = page.locator('#tourney .tcard');
    expect(await page.locator('#tourney').isVisible()).toBe(true);
    expect((await card.locator('header').innerText()).replace(/\s+/g, ' ')).toMatch(/Open Weights Cup Dec 2026 Round 1 of 2/i);
    const rows = (await card.locator('li').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim());
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatch(/^Kimi K3.1 Pro 0-0 → 1-0 Next: Round 2 v GLM 5.3$/);
    expect(rows[1]).toMatch(/0-0 → 0-1 Next: Round 2 v /);
    expect(await card.locator('.then a').first().getAttribute('href')).toBe('/models/z-ai/glm-5.3');
    expect(errors).toEqual([]);
    await page.screenshot({ path: join(root, 'out/app-match-tournament.png') });
  });

  it('says a void tournament game does not count, and that it will be played again', async () => {
    await page.goto(`${api.url}/m/${fakeId(106)}`);
    await page.locator('#kicker .tchip.void').waitFor();
    expect((await page.locator('#kicker .tchip').innerText()).replace(/\s+/g, ' ')).toMatch(/Round 2 · void/i);
    expect(await page.locator('#tourney li').count()).toBe(0);
    expect(await page.locator('#tourney .stake').innerText()).toBe('This game was void and does not count. It will be played again.');
  });

  it('shows nothing of tournaments on the page of a match that played none', async () => {
    api.tournaments = [];
    const asked = page.waitForResponse((r) => r.url().includes('/api/tournaments/match'));
    await page.goto(`${api.url}/m/${fakeId(107)}`);
    await page.locator('#report:not([hidden])').waitFor();
    await (await asked).finished();
    expect(await page.locator('.tchip').count()).toBe(0);
    expect(await page.locator('#tourney').isHidden()).toBe(true);
  });

  it('shows the bye in every Swiss round with an odd number of models, and when each game to come should start', async () => {
    const [open] = cannedTournaments();
    const extra = 'acme/odd-one-1';
    // Five models: round 1 paired with Odd One sitting out, round 2 still to pair.
    const r1 = open.games.filter((g) => g.stage === 'swiss' && g.round === 1);
    api.tournaments = [{ ...open, config: { ...open.config, entrants: [...open.config.entrants, extra], rounds: 3 },
      games: [r1[0], { ...r1[1], status: 'waiting', winner: null, matchId: null, started: null }, { ...r1[0], id: 'gbye', slot: 2, a: extra, b: null, status: 'done', winner: extra, matchId: null, note: 'Bye' }] }];
    await page.goto(`${api.url}/tournaments/open-weights-cup/2026-12`);
    await page.waitForSelector('#tournament:not([hidden])');
    const rounds = page.locator('#rounds > div');
    expect(await rounds.count()).toBe(3);
    const text = async (i: number) => (await rounds.nth(i).locator('.m').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim());
    const [one, two, three] = [await text(0), await text(1), await text(2)];
    expect(one[1]).toMatch(/^GLM 5.3 .+ Expected /);
    expect(one[2]).toMatch(/Bye Sits out: counts as a win$/);
    for (const later of [two, three]) {
      expect(later).toHaveLength(3);
      expect(later.at(-1)).toMatch(/^Bye Decided when round \d ends Sits out: counts as a win$/);
    }
    expect(new Set(await page.locator('#rounds .m').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))).size).toBe(1);
    expect(errors).toEqual([]);
    await page.locator('#rounds').screenshot({ path: join(root, 'out/app-tournament-byes.png') });
  });

  it('crowns the winner of a finished one, with the table in final places', async () => {
    await page.goto(`${api.url}/tournaments/frontier-cup/2026-11`);
    await page.waitForSelector('#tournament:not([hidden])');
    expect(await page.locator('#tag').innerText()).toMatch(/finished/i);
    expect((await page.locator('#hero').innerText()).replace(/\s+/g, ' ')).toMatch(/winner Claude Sonnet 5.5 Beat Claude Opus 5.5 in the final. Watch the final/i);
    const rows = await page.locator('#standings-rows tr').evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim()));
    // Opus led the Swiss, but Sonnet won the final: a finished table goes by place, playoff places with no Swiss tiebreak.
    expect(await page.locator('#standings-title').innerText()).toBe('Final standings');
    expect(rows).toEqual(['1 Claude Sonnet 5.5 1-1 WINNER', '2 Claude Opus 5.5 2-0 Runner-up', '3 GPT-5.5 1-1 3rd', '4 Kimi K3.1 Pro 0-2 4th']);
    expect(await page.locator('#bracket .m.final .w').innerText()).toContain('✓ Claude Sonnet 5.5');
    expect(await page.locator('#bracket a.m').getAttribute('href')).toBe(`/m/${fakeId(105)}`);
  });

  it('fits a phone', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    for (const path of ['/tournaments', '/tournaments/open-weights-cup/2026-12']) {
      await page.goto(`${api.url}${path}`);
      await page.waitForSelector(path === '/tournaments' ? '#all-rows tr' : '#tournament:not([hidden])');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
    await page.screenshot({ path: join(root, 'out/app-tournament-mobile.png'), fullPage: true });
  });

  it('crowns a winner in the standings, folding past two into "×N more", and lists its tournaments on its page', async () => {
    const [open, done] = cannedTournaments();
    const won = (month: string, finished: number) => ({ ...done, id: `w${month}`, month, name: `Frontier Cup ${month}`, winner: 'claude-opus-5-5', finished, config: { ...done.config, entrants: ['claude-opus-5-5', ...done.config.entrants.slice(1)] }, games: done.games.map((g) => ({ ...g, a: g.a === 'anthropic/claude-opus-5.5' ? 'claude-opus-5-5' : g.a, b: g.b === 'anthropic/claude-opus-5.5' ? 'claude-opus-5-5' : g.b, winner: g.stage === 'playoff' ? 'claude-opus-5-5' : g.winner === 'anthropic/claude-opus-5.5' ? 'claude-opus-5-5' : g.winner })) });
    api.tournaments = [open, won('2026-09', 3), won('2026-10', 2), won('2026-11', 1)];
    await page.goto(`${api.url}/`);
    await page.waitForSelector('#standings-rows tr');
    const chips = page.locator('#standings-rows tr').first().locator('.crowns a');
    expect(await chips.allInnerTexts()).toEqual(['Frontier Cup 2026-09', 'Frontier Cup 2026-10', '×1 more']);
    expect(await chips.first().getAttribute('href')).toBe('/tournaments/frontier-cup/2026-09');
    expect(await chips.last().getAttribute('href')).toBe('/models/claude-opus-5-5');
    expect(await page.locator('#standings-rows tr').nth(1).locator('.crowns').count()).toBe(0);
    await page.screenshot({ path: join(root, 'out/app-standings-crowns.png') });
    await page.goto(`${api.url}/models/claude-opus-5-5`);
    await page.waitForSelector('#tournaments-rows tr');
    expect(await page.locator('#crowns .chip').count()).toBe(3);
    expect(await page.locator('#facts').innerText()).toMatch(/Tournaments\s+3 won · 3 entered/);
    const rows = await page.locator('#tournaments-rows tr').evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim()));
    expect(rows[0]).toMatch(/^Frontier Cup 2026-09 4 models · .+ WINNER 2-0 · 1st Beat Claude Sonnet 5.5 in the final$/);
    // Its tournament games carry their round in its list of matches.
    expect(await page.locator(`#matches a[data-id="${fakeId(105)}"] .t-tag`).first().innerText()).toMatch(/frontier cup · final/i);
    expect(errors).toEqual([]);
    await page.screenshot({ path: join(root, 'out/app-model-tournaments.png'), fullPage: true });
  });

  it('says so for an unknown tournament', async () => {
    await page.goto(`${api.url}/tournaments/frontier-cup/2030-01`);
    await expect.poll(() => page.locator('#state').innerText()).toContain('No such tournament.');
  });
});

describe('a match report', () => {
  it('shows the result, the rating changes and the commentary with links into the viewer', async () => {
    const id = fakeId(107);
    api.matches[0].rated = true;
    api.matches[0].commentary = { state: 'done', model: 'claude-opus-5-5', usd: 1.2, error: null, notesUrl: `/api/matches/${id}/notes`, shotsUrl: `/api/matches/${id}/shots`,
      production: 'done', voiceUrl: `/api/matches/${id}/voice/`, video: 'done', videoUrl: `/api/matches/${id}/video?v=5` };
    api.pageSize = 24;
    await page.goto(`${api.url}/`);
    await page.locator('#results a').first().click();
    await page.waitForSelector('#notes li', { state: 'attached' });
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(`/m/${id}`);
    expect(await page.locator('#headline').innerText()).toBe('Claude Opus 5 5 beat Claude Sonnet 5 5');
    expect((await page.locator('#kicker').innerText()).toLowerCase()).toContain('faultline · 7:11 of 10:00 · rated');
    // It says first that it has a commentary.
    expect(await page.locator('#kicker .badge.commentary').innerText()).toBe('COMMENTARY');
    expect((await page.locator('#sides li').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').toLowerCase())).toEqual(['1st claude opus 5 5 1000 to 1024 (+24)', '2nd claude sonnet 5 5 1000 to 982 (-18)']);
    expect(await page.locator('#sides a').first().getAttribute('href')).toBe('/models/claude-opus-5-5');
    // The viewer is on the page, small, in a frame: the match and its cut are one page now.
    expect(await page.locator('#viewer-frame').getAttribute('src')).toBe(`/m/${id}?frame=small`);
    expect(await page.locator('#watchbox').isVisible()).toBe(true);
    expect(await page.locator('#video').getAttribute('href')).toBe(`/api/matches/${id}/video?v=5`);
    expect(await page.locator('#subtitles').getAttribute('href')).toBe(`/api/matches/${id}/subtitles?download=1`);
    expect(await page.locator('#replay').getAttribute('href')).toBe(`/api/matches/${id}/replay`);
    // The story leads: the tagline and the summary, with the notes folded under them until asked for.
    expect(await page.locator('#tagline').innerText()).toBe('Early fighters, dry factory');
    expect(await page.locator('#summary p').allInnerTexts()).toEqual(['Red built fighters early and blue never recovered.']);
    expect(await page.locator('#story').evaluate((el) => el.compareDocumentPosition(document.getElementById('box')!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
    expect(await page.locator('#notes').isVisible()).toBe(false);
    expect(await page.locator('#analysis-title').innerText()).toBe('Full analysis · 3 moments');
    await page.locator('#analysis-title').click();
    expect(await page.locator('#notes .tick').allInnerTexts()).toEqual(['0:50', '2:40', '7:05–7:11']); // match time, as the story tells it
    expect(await page.locator('#notes .tick').nth(1).getAttribute('aria-label')).toBe('Show the match at 2:40');
    expect(await page.locator('#notes .tick').nth(1).getAttribute('href')).toBe(`/m/${id}?t=1600`);
    expect(await page.locator('#notes li').nth(1).innerText()).toContain('Blue runs out of <b>ore</b>.'); // a model's words stay text
    expect(await page.locator('#notes b').count()).toBe(3);
    // Share: the link, posts to other sites, the embed code and the video, in a panel by Full screen.
    expect(await page.locator('#share-panel').isVisible()).toBe(false);
    await page.locator('#share').click();
    expect(await page.locator('#share-panel input').inputValue()).toBe(`${api.url}/m/${id}`);
    expect(await page.locator('#share-panel .to a').allInnerTexts()).toEqual(['X', 'Bluesky', 'Reddit']);
    expect(await page.locator('#share-panel a[download]').getAttribute('href')).toBe(`${api.url}/api/matches/${id}/video?v=5&download=1`);
    await page.screenshot({ path: join(root, 'out/app-match-share.png') });
    await page.keyboard.press('Escape');
    expect(await page.locator('#share-panel').isVisible()).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await page.screenshot({ path: join(root, 'out/app-match-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-match-mobile.png'), fullPage: true });
    // On a phone without a share sheet the panel still fits the screen.
    await page.locator('#share').click();
    const box = (await page.locator('#share-panel').boundingBox())!;
    expect(box.x >= 0 && box.x + box.width <= 390).toBe(true);
  });

  it('shows the box score and the bases\' hit points from the replay', async () => {
    api.replay = replay;
    await page.goto(`${api.url}/match?id=${fakeId(107)}`); // an old link: it moves to the match's path
    await page.waitForSelector('#box-rows tr');
    expect(new URL(page.url()).pathname).toBe(`/m/${fakeId(107)}`);
    const rows = await page.locator('#box-rows tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent)));
    expect(rows).toHaveLength(4); // the replay's own factions: the stand-in replay is a four-sided match
    expect(rows[0][0]).toBe('red');
    // Each side's name is a cell of the table, as tall as its row, not a box of its own.
    const fit = await page.locator('#box-rows tr').evaluateAll((trs) => trs.map((tr) => { const a = tr.children[0].getBoundingClientRect(), b = tr.children[1].getBoundingClientRect(); return [getComputedStyle(tr.children[0]).display, a.height === b.height, a.top === b.top]; }));
    expect(fit).toEqual(rows.map(() => ['table-cell', true, true]));
    for (const r of rows) { expect(r[1]).toMatch(/^([\d,]+ \/ [\d,]+|Destroyed)$/); expect(r.slice(2).every((v) => /^[\d,]+$/.test(v ?? ''))).toBe(true); }
    expect(await page.locator('#hp polyline').count()).toBe(4);
    expect(await page.locator('#hp').getAttribute('aria-label')).toMatch(/^Base hit points over the match\. At the end: red \d+(, \w+ \d+){3}\.$/);
    expect(await page.locator('#stat-picks button').allTextContents()).toEqual(['Base hit points', 'Base ore', 'Base crystal', 'Bots', 'Bot value', 'Bot value destroyed']);
    expect(await page.locator('#stat-picks [aria-pressed="true"]').textContent()).toBe('Base hit points');
    await page.getByRole('button', { name: 'Bots', exact: true }).click();
    expect(await page.locator('#chart-title').textContent()).toBe('Bots over the match');
    expect(await page.locator('#stat-picks [aria-pressed="true"]').textContent()).toBe('Bots');
    expect(await page.locator('#hp').getAttribute('aria-label')).toMatch(/^Bots over the match\. At the end: red \d+(, \w+ \d+){3}\.$/);
    expect(await page.locator('#hp polyline').count()).toBe(4);
    await page.getByRole('button', { name: 'Bot value destroyed' }).click();
    expect(await page.locator('#chart-title').textContent()).toBe('Bot value destroyed over the match');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await page.screenshot({ path: join(root, 'out/app-match-box-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    // On a phone every column stays and the chart is drawn to fit, not scrolled.
    expect(await page.locator('#box thead th').evaluateAll((ths) => ths.filter((th) => (th as HTMLElement).offsetParent !== null).length)).toBe(6);
    await expect.poll(() => page.locator('#hp').getAttribute('viewBox')).toMatch(/^0 0 3\d\d 220$/);
    expect(await page.locator('#chart').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-match-box-mobile.png'), fullPage: true });
  });

  it("shows inside the agents: each side's bots, effort, own words and commits, with a short version beside the viewer", async () => {
    // A match whose red side played from its repository, with times on its wake-ups, a message and notes.
    let now = 1_000_000;
    const talker: Policy = async (o, tools, wake) => {
      if (wake === 0) {
        await tools.call('write_notes', { text: 'Miners first; the raiders wait for the second wake-up before they go east.' });
        await tools.call('send_dm', { to: 1, text: 'Truce until the siege? You keep north, I keep south.' });
      }
      await defaultPolicy(o, tools, wake);
    };
    const start = 's'.repeat(40), a = 'a'.repeat(40), b = 'b'.repeat(40), after = 'f'.repeat(40);
    const played = await runMatch({ map: SMALL_2P, seed: 2, sites: [0, 1], rules: { tickCap: 300 }, clock: () => (now += 1000),
      factions: [{ name: 'red', model: 'claude-opus-5-5', prep: null, repo: { branch: 'match/x', commit: start }, makeAgent: () => new ScriptedAgent(talker) },
        { name: 'blue', model: 'scripted', prep: null, makeAgent: () => new ScriptedAgent(defaultPolicy) }] });
    const wakes = parseReplay(played.replay).wakes.filter((w) => w.faction === 0);
    api.replay = played.replay;
    api.agents = { agents: [{ faction: 0, branch: 'match/x', start, commits: [
      { hash: a, message: 'Miners first\n\nlonger body', at: wakes[0].at! - 10 },
      { hash: b, message: '<b>Raiders</b> wait', at: wakes[1].at! - 10 },
      { hash: after, message: 'Debrief: keep the raider', at: now + 60_000 },
    ] }] };
    const id = fakeId(107);
    api.matches[0].factions[1].model = null;
    api.matches[0].spend![0].ms = 42 * 60_000; // its model's turns took 42 minutes, beside the cost
    await page.goto(`${api.url}/m/${id}`);
    await page.waitForSelector('#agents-sides .agent');
    const red = page.locator('#agents-sides .agent').first(), blue = page.locator('#agents-sides .agent').nth(1);
    expect(await red.locator('h3').innerText()).toBe('Claude Opus 5 5'); // no faction name under it: it only repeats the model's
    expect(await red.locator('.effort').innerText()).toBe(`${wakes.length} wake-ups · 0 model calls · $6.42 · 42 min`);
    expect(await red.locator('.fleet .bot').count()).toBeGreaterThan(0);
    // Its base leads its fleet, before the bots.
    expect(await red.locator('.fleet li').first().getAttribute('class')).toBe('base');
    expect(await red.locator('.fleet .base .built').innerText()).toBe('its base');
    expect(await blue.locator('.fleet .base').count()).toBe(1);
    expect(await red.locator('.fleet .bot b').first().innerText()).toBe('miner');
    expect(await red.locator('.fleet .bot').first().innerText()).toMatch(/\d+ built/);
    expect(await red.locator('canvas.portrait').first().evaluate((c) => (c as HTMLCanvasElement).width)).toBeGreaterThan(10);
    expect(await red.locator('blockquote p').innerText()).toBe('“Truce until the siege? You keep north, I keep south.”');
    expect(await red.locator('blockquote cite').innerText()).toBe('to blue, 0:00');
    expect((await red.locator('h4').allInnerTexts()).map((t) => t.toLowerCase())).toEqual(['2 commits in the match', '1 commit after the match']);
    const rows = red.locator('.commits li');
    expect(await rows.nth(0).locator('.when').innerText()).toBe('0:00');
    expect(await rows.nth(1).locator('.when').innerText()).toBe(`0:${String(wakes[1].tick / 10).padStart(2, '0')}`);
    expect(await rows.nth(1).locator('.when').getAttribute('href')).toBe(`/m/${id}?t=${wakes[1].tick}`);
    expect(await rows.nth(1).locator('.msg').innerText()).toBe('<b>Raiders</b> wait'); // a model's words stay text
    expect(await rows.nth(0).locator('.msg').innerText()).toBe('Miners first');
    expect(await rows.nth(2).locator('.when').innerText()).toBe('after');
    expect(await rows.nth(0).locator('.hash').getAttribute('href')).toBe(`/m/${id}/commit/0/${a}`); // what it changed
    // Its code as it finished the match sits before the commits after it; its code after the debrief sits after them.
    expect(await red.locator('.code a').evaluateAll((as) => as.map((a) => a.getAttribute('href')))).toEqual([`/m/${id}/code/0/${b}`, `/m/${id}/code/0/${after}`]);
    expect((await red.locator('.code .note').allInnerTexts())).toEqual([`as it finished the match, at ${b.slice(0, 7)}`, `after the debrief, at ${after.slice(0, 7)}`]);
    expect(await red.locator('.code, h4, ol.commits').evaluateAll((els) => els.map((e) => e.tagName === 'P' ? 'code' : e.tagName === 'H4' ? 'h4' : 'commits')))
      .toEqual(['h4', 'commits', 'code', 'h4', 'commits', 'code']);
    // The house bot: no model, no repository.
    expect(await blue.locator('h3').innerText()).toBe('House bot');
    expect(await blue.locator('.effort').innerText()).toBe('No model: the example programs');
    expect(await blue.locator('h4').count()).toBe(0);
    expect(await blue.locator('.code').count()).toBe(0);
    // Beside the viewer: the short version, inside each side's own row (one box per side, not two).
    await page.waitForSelector('#sides .crew');
    expect((await page.locator('#sides .crew').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())).toEqual([`${wakes.length} wake-ups · 0 model calls · $6.42 · 42 min · 2 commits`, 'Example programs']);
    expect(await page.locator('#sides > li').count()).toBe(2);
    expect(await page.locator('#sides canvas').count()).toBeGreaterThan(1);
    expect(await page.locator('#sides .crew .base').count()).toBe(2); // each side's base beside its bots
    expect(await page.locator('#crew-more').isVisible()).toBe(true);
    expect(await page.locator('#agents').evaluate((el) => el.compareDocumentPosition(document.getElementById('box')!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await page.locator('#agents').screenshot({ path: join(root, 'out/app-match-agents-desktop.png') });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: join(root, 'out/app-match-crew-desktop.png') });
    await page.setViewportSize({ width: 390, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.locator('#agents').screenshot({ path: join(root, 'out/app-match-agents-mobile.png') });
    // With no answer about commits, the rest still shows.
    api.agents = null;
    await page.goto(`${api.url}/m/${id}`);
    await page.waitForSelector('#agents-sides .agent');
    expect(await page.locator('#agents-sides .agent').first().locator('h4').count()).toBe(0);
    expect(await page.locator('#agents-sides .agent').first().locator('.fleet .bot').count()).toBeGreaterThan(0);
  });

  it('tells a match with no commentary in the words written when it was scored', async () => {
    const story = 'Both sides raced for the middle. Sonnet held it for most of the match, then GPT X took it back at 9:10 and the two finished level.';
    api.matches.find((m) => m.id === fakeId(106))!.interest = { score: 64, tagline: 'The middle changes hands late', story, author: 'anthropic/claude-haiku-5.5' };
    await page.goto(`${api.url}/m/${fakeId(106)}`);
    await page.waitForSelector('#story:not([hidden])');
    expect(await page.locator('#tagline').innerText()).toBe('The middle changes hands late');
    expect(await page.locator('#summary p').allInnerTexts()).toEqual([story]);
    expect(await page.locator('#analysis').isHidden()).toBe(true);
    expect(await page.locator('#story-author').innerText()).toBe('Written by Claude Haiku 5.5 from the match record.');
    // Its richness leads the line above the title.
    expect(await page.locator('#kicker .badge.rich').innerText()).toBe('RICH VEIN');
    // The list shows the same few words where a commentary's tagline would go.
    await page.goto(`${api.url}/matches`);
    expect(await page.locator(`.match[data-id="${fakeId(106)}"] .tagline`).innerText()).toBe('The middle changes hands late');
  });

  it('stands without ratings or commentary, and names a draw and a failure', async () => {
    await page.goto(`${api.url}/m/${fakeId(106)}`);
    await page.waitForSelector('#sides li');
    expect(await page.locator('#box').isHidden()).toBe(true); // no replay to read: no box score
    expect(await page.locator('#headline').innerText()).toBe('Claude Sonnet 5 5 and GPT X drew');
    expect(await page.locator('#sides .delta').count()).toBe(0);
    expect(await page.locator('#story').isHidden()).toBe(true);
    expect(await page.locator('#subtitles').isHidden()).toBe(true);
    expect(await page.locator('#video').isHidden()).toBe(true);
    await page.goto(`${api.url}/m/${fakeId(104)}`);
    await page.waitForSelector('#sides li');
    expect(await page.locator('#headline').innerText()).toBe('Failed');
    expect(await page.locator('#replay').isHidden()).toBe(true);
    await page.goto(`${api.url}/m/${fakeId(108)}`);
    await page.waitForSelector('#sides li');
    expect(await page.locator('#headline').innerText()).toBe('red v blue'); // who plays whom, not "Running now"
    expect(await page.title()).toBe('Ore Wars: red v blue');
    expect(await page.locator('#kicker').innerText()).toMatch(/^running now · /i);
    expect(await page.locator('#sides .place').count()).toBe(0); // no "–" for a place not yet decided
    expect(await page.locator('#watchbox').isVisible()).toBe(true); // followed live in the small viewer
    expect(await page.locator('#viewer-frame').getAttribute('src')).toBe(`/m/${fakeId(108)}?frame=small`);
  });

  it('shows a match whose game is over as finished while its commentary is written: played from the start, not live', async () => {
    const id = fakeId(108);
    api.replay = replay;
    Object.assign(api.running[0], { status: 'commentary', ticks: 4000, replayUrl: `/api/matches/${id}/replay`, commentary: { state: 'running', model: 'claude-opus-5-5', usd: 0.1, error: null, notesUrl: null, shotsUrl: null } });
    api.running[0].factions[0].place = 0; api.running[0].factions[1].place = 1;
    await page.goto(`${api.url}/m/${id}`);
    await page.waitForSelector('#sides li');
    expect(await page.locator('#headline').innerText()).toBe('red beat blue');
    expect(await page.locator('#kicker').innerText()).toMatch(/over; commentary being written · /i);
    expect(await page.locator('#sides .place').count()).toBe(2); // places, not a live score
    // The box score is read from the saved replay, as for any finished match.
    await page.waitForSelector('#box-rows tr', SLOW);
    // The small viewer plays the replay from its start, not the live feed at its end.
    const frame = page.frame({ url: /frame=small/ })!;
    await frame.waitForFunction(() => (window as any).__arena?.frame, undefined, { timeout: 60_000 });
    expect(await frame.evaluate(() => (window as any).__arena.live)).toBeNull();
    expect(await page.locator('#view-note').innerText()).toBe('');
    // In the gallery's running list it is a result too, with no "Watch live".
    await page.goto(`${api.url}/matches`);
    await page.waitForSelector('#running li');
    expect(await page.locator('#running li .status').innerText()).toMatch(/over; commentary being written/i);
    expect(await page.locator('#running li .button').innerText()).toBe('Full match');
  });

  it('shows a live match as it stands: the score in the side boxes, the clock, and the agents so far', async () => {
    const id = fakeId(108);
    api.running[0].factions[1].model = 'claude-sonnet-5-5';
    api.agents = { agents: [{ faction: 0, branch: `match/${id}`, start: 's'.repeat(40), commits: [{ hash: 'a'.repeat(40), message: 'Raiders wait for the heavies\n\nbody', at: 1 }] }] };
    await page.goto(`${api.url}/m/${id}`);
    await page.waitForSelector('#sides li');
    expect(await page.locator('#headline').innerText()).toBe('Claude Opus 5 5 v Claude Sonnet 5 5');
    // What the small viewer tells the page as it follows the match (the fake API has no live socket to follow).
    const frame = page.frame({ url: /frame=small/ })!;
    const tell = (score: unknown) => frame.evaluate((sc) => parent.postMessage({ oreWar: 'live', score: sc }, location.origin), score);
    await tell({ phase: 'running', tick: 2577, tickCap: 4000, sides: [
      { alive: true, baseHp: 840, bots: 7, kills: 3, wakes: 5, usd: 0.15 },
      { alive: false, baseHp: 0, bots: 1, kills: 1, wakes: 4, usd: null },
    ] });
    await expect.poll(() => page.locator('#sides .live').allInnerTexts()).toEqual(['Base 840 hp · 7 bots · 3 kills', 'Base destroyed · 1 bot · 1 kill']);
    expect(await page.locator('#view-note').innerText()).toBe('Live · 4:17');
    expect(await page.locator('#kicker').innerText()).toMatch(/4:17 of 6:40/i);
    await expect.poll(() => page.locator('#sides .crew').allInnerTexts().then((t) => t.map((x) => x.replace(/\s+/g, ' ').trim())))
      .toEqual(['5 wake-ups so far · $0.15 · latest commit “Raiders wait for the heavies”', '4 wake-ups so far']);
    expect(await page.locator('#sides > li').count()).toBe(2);
    expect(await page.locator('#crew-more').isHidden()).toBe(true); // the full section waits for the replay
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-match-live-desktop.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-match-live-mobile.png'), fullPage: true });
  });

  it('is the page at /m/<id> too; the viewer opens full screen and shrinks back, and a note\'s tick sends it there', async () => {
    const id = fakeId(107);
    api.replay = replay;
    api.matches[0].commentary = { state: 'done', model: 'claude-opus-5-5', usd: 1.2, error: null, notesUrl: `/api/matches/${id}/notes`, shotsUrl: null,
      production: 'none', voiceUrl: null, video: 'none', videoUrl: null };
    await page.goto(`${api.url}/m/${id}?t=500`);
    await page.waitForSelector('#notes li', { state: 'attached' });
    expect(await page.locator('#viewer-frame').getAttribute('src')).toBe(`/m/${id}?frame=small&t=500`);
    const frame = page.frame({ url: /frame=small/ })!;
    await frame.waitForFunction(() => (window as any).__arena?.frame, undefined, { timeout: 60_000 });
    // No cut: Timeline, and Commentary cannot be chosen, on the page or in the viewer.
    await expect.poll(() => page.locator('#view-modes [data-mode="timeline"]').getAttribute('aria-pressed'), SLOW).toBe('true');
    expect(await page.locator('#view-modes [data-mode="commentary"]').isDisabled()).toBe(true);
    expect(await frame.evaluate(() => (window as any).__arena.frame.layout)).toBe('small');
    // Held still: on a slow machine a playing map takes most of the time the page and its frame share.
    await frame.evaluate(() => (window as any).__arena.controller.pause());

    // A press on the small viewer opens it over the page; Shrink (in the viewer) brings it back.
    await frame.locator('#small-hit').click();
    await expect.poll(() => page.locator('#viewer').evaluate((el) => el.classList.contains('full')), SLOW).toBe(true);
    await expect.poll(() => frame.evaluate(() => (window as any).__arena.frame.layout), SLOW).toBe('full');
    const box = (await page.locator('#viewer').boundingBox())!;
    expect([box.x, box.y, box.width, box.height]).toEqual([0, 0, 1280, 800]);
    await frame.locator('#shrink').click();
    await expect.poll(() => page.locator('#viewer').evaluate((el) => el.classList.contains('full')), SLOW).toBe(false);
    await expect.poll(() => frame.evaluate(() => (window as any).__arena.frame.layout), SLOW).toBe('small');
    // Full screen from the page's button; Esc on the page shrinks it.
    await page.locator('#expand').click();
    await expect.poll(() => frame.evaluate(() => (window as any).__arena.frame.layout), SLOW).toBe('full');
    await page.locator('#headline').evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Escape');
    await expect.poll(() => frame.evaluate(() => (window as any).__arena.frame.layout), SLOW).toBe('small');
    // And the browser's back does too.
    await page.locator('#expand').click();
    await expect.poll(() => frame.evaluate(() => (window as any).__arena.frame.layout), SLOW).toBe('full');
    await page.goBack();
    await expect.poll(() => frame.evaluate(() => (window as any).__arena.frame.layout), SLOW).toBe('small');
    expect(new URL(page.url()).pathname).toBe(`/m/${id}`);

    // A note's tick sends the viewer there, on the timeline (as near as it can: the stand-in replay is 400 ticks).
    await frame.evaluate(() => (window as any).__arena.controller.goTo(10));
    await page.locator('#analysis-title').click();
    await page.locator('#notes .tick').nth(1).click();
    await expect.poll(() => frame.evaluate(() => (window as any).__arena.controller.state.tick), SLOW).toBe(399);
    expect(new URL(page.url()).pathname).toBe(`/m/${id}`);
    await page.setViewportSize({ width: 390, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-match-viewer-mobile.png'), fullPage: true });
  }, 180_000);

  it('says so for no id and for a match that does not exist', async () => {
    await page.goto(`${api.url}/match`);
    await expect.poll(() => page.locator('#state').innerText()).toContain('No match named.');
    await page.goto(`${api.url}/m/nosuchmatch00000`);
    await expect.poll(() => page.locator('#state').innerText()).toContain('No such match.');
    expect(await page.locator('#state a').getAttribute('href')).toBe('/matches');
    expect(await page.locator('#report').isHidden()).toBe(true);
  });
});

describe("a side's code", () => {
  const id = fakeId(107), commit = 'c'.repeat(40);
  it('lists folders and shows files as text with line numbers, with crumbs back up', async () => {
    api.code = {
      '': { commit, path: '', entries: [{ name: 'bots', path: 'bots', type: 'folder' }, { name: 'NOTES.md', path: 'NOTES.md', type: 'file' }] },
      bots: { commit, path: 'bots', entries: [{ name: 'miner.ts', path: 'bots/miner.ts', type: 'file' }] },
      'bots/miner.ts': 'export function tick(): void {\n  // <img src=x onerror="window.__xss=1">\n}\n',
      'NOTES.md': '# Plan\nMine first.\n',
    };
    await page.goto(`${api.url}/m/${id}/code/0/${commit}`);
    await page.waitForSelector('#tree li');
    expect(await page.locator('#title').innerText()).toBe("Claude Opus 5 5's code");
    expect(await page.locator('#tree a').allInnerTexts()).toEqual(['bots/', 'NOTES.md']);
    expect(await page.locator('#top nav a').allInnerTexts()).toEqual(['Standings', 'Matches', 'Tournaments', 'How it works']);
    // The top folder opens the notes under its list, rather than stopping at the names; a file's row stays a plain row.
    await expect.poll(() => page.locator('#file').innerText()).toContain('Mine first.');
    expect(await page.locator('#opened a').getAttribute('href')).toBe(`/m/${id}/code/0/${commit}/NOTES.md`);
    expect(await page.locator('#tree li.file').evaluate((li) => getComputedStyle(li).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
    await page.locator('#tree a', { hasText: 'bots/' }).click();
    await page.waitForURL(/\/bots$/);
    await page.waitForSelector('#tree li');
    expect(await page.locator('#crumbs').innerText()).toBe('repository / bots');
    await page.locator('#tree a').click();
    await page.waitForSelector('#file .line');
    expect(await page.locator('#file .line').count()).toBe(3);
    expect(await page.locator('#file .hl-keyword').allInnerTexts()).toEqual(['export', 'function', 'void']); // coloured
    expect(await page.locator('#file .hl-comment').count()).toBe(1);
    expect(await page.locator('#file').innerText()).toContain('<img src=x'); // a model's code stays text
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
    expect(await page.locator('#crumbs a').allInnerTexts()).toEqual(['repository', 'bots']);
    expect(await page.locator('#kicker a').getAttribute('href')).toBe(`/m/${id}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await page.screenshot({ path: join(root, 'out/app-code-desktop.png'), fullPage: true });
  });
  it("shows what a commit changed, coloured, linking on to the code at that commit", async () => {
    const parent = 'b'.repeat(40);
    api.agents = { agents: [{ faction: 0, branch: 'match/x', start: parent, commits: [{ hash: commit, message: 'Miners first\n\nmore', at: 1 }] }] };
    api.diffs = { [commit]: { commit, parent, more: 2, files: [
      { path: 'bots/miner.ts', change: 'changed', adds: 1, dels: 1, hunks: [
        { lines: [{ k: 'same', text: 'export function tick(): void {', a: 1, b: 1 }, { k: 'del', text: '  go(1);', a: 2 }, { k: 'add', text: '  go(2); // <img src=x onerror="window.__xss=1">', b: 2 }] },
        { lines: [{ k: 'same', text: '}', a: 40, b: 40 }] },
      ] },
      { path: 'old.ts', change: 'removed', adds: 0, dels: 1, hunks: [{ lines: [{ k: 'del', text: 'x', a: 1 }] }] },
      { path: 'art.png', change: 'added', adds: 0, dels: 0, hunks: [], note: 'not text' },
    ] } };
    await page.goto(`${api.url}/m/${id}/commit/0/${commit}`);
    await page.waitForSelector('.difffile');
    expect(await page.locator('#title').innerText()).toBe("Claude Opus 5 5's commit");
    expect(await page.locator('#crumbs').isHidden()).toBe(true);
    expect(await page.locator('#diff > p.note').first().innerText()).toBe('5 files changed, 1 line added, 2 removed.');
    expect(await page.locator('#diff > p.note').last().innerText()).toBe('2 more files changed, not shown here.');
    const files = page.locator('.difffile');
    expect(await files.locator('h2 a').evaluateAll((as) => as.map((a) => a.getAttribute('href')))).toEqual([
      `/m/${id}/code/0/${commit}/bots/miner.ts`, `/m/${id}/code/0/${parent}/old.ts`, `/m/${id}/code/0/${commit}/art.png`,
    ]);
    const first = files.first();
    expect(await first.locator('.change').innerText()).toMatch(/changed/i);
    expect(await first.locator('.counts').innerText()).toBe('+1 −1');
    expect(await first.locator('.line').count()).toBe(4);
    expect(await first.locator('.line.add').innerText()).toContain('<img src=x'); // a model's code stays text
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
    expect(await first.locator('.line.add .hl-comment').count()).toBe(1);
    expect(await first.locator('.line.del .hl-number').innerText()).toBe('1');
    expect(await first.locator('.gap').count()).toBe(1);
    expect(await first.locator('.line').nth(1).locator('.no').allInnerTexts()).toEqual(['2', '']);
    expect(await files.nth(2).locator('.note').innerText()).toBe('Not shown: not text.');
    // The diff links to the code at its commit, and the code back to the diff.
    await expect.poll(() => page.locator('#commit').innerText()).toContain('Miners first');
    expect(await page.locator('#commit a.what').getAttribute('href')).toBe(`/m/${id}/code/0/${commit}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-code-diff-desktop.png'), fullPage: true });
    api.code = { '': { commit, path: '', entries: [{ name: 'bots', path: 'bots', type: 'folder' }] } };
    await page.locator('#commit a.what').click();
    await page.waitForSelector('#tree li');
    await expect.poll(() => page.locator('#commit a.what').getAttribute('href')).toBe(`/m/${id}/commit/0/${commit}`);
    expect(errors).toEqual([]);
    // The start commit has no diff: say so, and offer its code.
    await page.goto(`${api.url}/m/${id}/commit/0/${parent}`);
    await page.waitForSelector('.state.bad');
    expect(await page.locator('#state p').innerText()).toBe('This commit cannot be shown: that is the commit the side started from.');
    expect(await page.locator('#state a').first().getAttribute('href')).toBe(`/m/${id}/code/0/${parent}`);
  });
  it('says why it cannot show code', async () => {
    await page.goto(`${api.url}/m/${id}/code/0/${commit}/nope.ts`);
    await page.waitForSelector('.state.bad');
    expect(await page.locator('#state').innerText()).toContain('This code cannot be shown: that is not in this commit.');
    await page.goto(`${api.url}/m/${id}/code/0/abc`);
    await page.waitForSelector('#state a');
    expect(await page.locator('#state p').innerText()).toBe('No code named.');
    await page.goto(`${api.url}/m/${fakeId(999)}/code/0/${commit}`);
    await expect.poll(() => page.locator('#state p').innerText()).toBe('No such match.');
  });
});

describe('the next match', () => {
  it('fills the bar with the soonest public scheduled match with a commentary when nothing is on air', async () => {
    api.running = [];
    const soon = Date.now() + 3_600_000;
    api.fixtures = [
      { id: fakeId(950), created: 1, runAt: soon + 60_000, status: 'scheduled', map: 'faultline', tickCap: null, public: false, matchId: null, error: null, commentary: 'anthropic/claude-opus-5.5', factions: [{ name: 'a', adapter: 'devbox', model: 'x/hidden' }, { name: 'b', adapter: 'scripted', model: null }] },
      { id: fakeId(951), created: 1, runAt: soon, status: 'scheduled', map: 'highlands', tickCap: null, public: true, matchId: null, error: null, commentary: 'anthropic/claude-opus-5.5', factions: [{ name: 'red', adapter: 'devbox', model: 'anthropic/claude-opus-5.5' }, { name: 'blue', adapter: 'devbox', model: 'z-ai/glm-5.3' }] },
      // Sooner, but with no commentary: not featured.
      { id: fakeId(952), created: 1, runAt: soon - 60_000, status: 'scheduled', map: 'faultline', tickCap: null, public: true, matchId: null, error: null, commentary: null, factions: [{ name: 'red', adapter: 'devbox', model: 'x/plain' }, { name: 'blue', adapter: 'devbox', model: 'x/plainer' }] },
    ];
    await page.goto(`${api.url}/`);
    await page.waitForSelector('#onair:not([hidden])');
    const text = (await page.locator('#onair').innerText()).replace(/\s+/g, ' ');
    expect(text).toMatch(/^NEXT Claude Opus 5\.5 v GLM 5\.3 (today|tomorrow) \d\d:\d\d · highlands$/);
    expect(await page.locator('#onair').getAttribute('href')).toBe('/matches');
  });
});

describe('the admin fixtures desk', () => {
  const at = (days: number, hour: number): number => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(hour, 0, 0, 0); return d.getTime(); };
  const fixture = (n: number, over: Partial<import('../src/server/api').Fixture> = {}): import('../src/server/api').Fixture => ({
    id: fakeId(900 + n), created: Date.now(), runAt: at(1, 14), status: 'scheduled', map: 'faultline', tickCap: null, public: true, matchId: null, error: null, commentary: null,
    factions: [{ name: 'red', adapter: 'devbox', model: 'anthropic/claude-opus-5.5' }, { name: 'blue', adapter: 'devbox', model: 'anthropic/claude-sonnet-5.5' }], ...over,
  });
  async function open(): Promise<void> {
    await page.goto(`${api.url}/admin`);
    await page.waitForSelector('#desk:not([hidden])');
  }
  // The canned tournament under way adds its slots to the desk: only the tests about tournaments keep it.
  beforeEach(() => { api.tournaments = []; });

  it('holds no secret: it opens when the server lets it, and says why when the server does not', async () => {
    await open();
    expect(await page.locator('#state').innerText()).toBe('Nothing scheduled.');
    expect(await page.locator('#past-none').isVisible()).toBe(true);
    expect(await page.locator('input[type="password"]').count()).toBe(0);
    expect(await page.evaluate(() => sessionStorage.length + localStorage.length)).toBe(0);
    // Cloudflare Access did not sign this visitor in: nothing of the desk is shown, and signing in again is a reload.
    api.adminRefusal = { status: 401, error: 'sign in through Cloudflare Access to use the admin interface' };
    await page.reload();
    await expect.poll(() => page.locator('#gate-text').innerText()).toContain('Sign in again');
    expect(await page.locator('#desk').isHidden()).toBe(true);
    api.adminRefusal = null;
    await page.locator('#gate-retry').click();
    await page.waitForSelector('#desk:not([hidden])');
    // Access not set up on the server: the server's words, and no button that could not help.
    api.adminRefusal = { status: 403, error: 'the admin interface is switched off on this server (Cloudflare Access is not set up)' };
    await page.reload();
    await expect.poll(() => page.locator('#gate-text').innerText()).toBe('The admin interface is switched off on this server (Cloudflare Access is not set up).');
    expect(await page.locator('#gate-retry').isHidden()).toBe(true);
    expect(await page.locator('#desk').isHidden()).toBe(true);
  });

  it('shows the fixtures by day, cancels one, and lists what became of the others', async () => {
    api.fixtures = [
      fixture(1), fixture(2, { runAt: at(1, 9), factions: [{ name: 'red', adapter: 'scripted', model: null }, { name: 'blue', adapter: 'devbox', model: 'openai/gpt-5.5' }], tickCap: 3000, commentary: 'anthropic/claude-opus-5.5' }),
      fixture(3, { runAt: at(2, 20), map: 'ridge-four', factions: ['red', 'blue', 'amber', 'green'].map((name) => ({ name, adapter: 'scripted' as const, model: null })) }),
      fixture(4, { runAt: at(-1, 12), status: 'started', matchId: fakeId(107) }),
      fixture(5, { runAt: at(-1, 15), status: 'failed', error: 'the runner did not start: <b>503</b>' }),
    ];
    await open();
    expect(await page.locator('.day').count()).toBe(2);
    const first = (await page.locator('.day').first().locator('.fx').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
    expect(first[0]).toMatch(/^09:00( AM)? scripted v gpt-5\.5 faultline · 3,000 ticks · commentary Cancel$/);
    expect(first[1]).toMatch(/claude-opus-5\.5 v claude-sonnet-5\.5 faultline Cancel$/);
    expect(await page.locator('.day').nth(1).locator('.fx').innerText()).toContain('4-way: scripted, scripted, scripted, scripted');
    const past = (await page.locator('#past li').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
    expect(past[0]).toContain('the runner did not start: <b>503</b> FAILED');
    expect(past[1]).toContain('STARTED');
    expect(await page.locator('#past a').getAttribute('href')).toBe(`/m/${fakeId(107)}`);
    expect(await page.locator('#past a').count()).toBe(1);
    await page.screenshot({ path: join(root, 'out/app-admin-desktop.png'), fullPage: true });

    await page.locator('.day').first().locator('button').first().click();
    await expect.poll(() => page.locator('.day .fx').count()).toBe(2);
    expect(api.fixtures.find((f) => f.id === fakeId(902))!.status).toBe('cancelled');
    expect(await page.locator('#past li').count()).toBe(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.setViewportSize({ width: 390, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-admin-mobile.png'), fullPage: true });
    expect(errors).toEqual([]);
  });

  it("shows a tournament's games: its queued fixture without a cancel button, and the games still to be queued", async () => {
    api.tournaments = cannedTournaments();
    api.fixtures = [fixture(1, { runAt: Date.now() + 60_000, tournament: { name: 'Open Weights Cup Dec 2026', path: '/tournaments/open-weights-cup/2026-12', label: 'Round 2' } }), fixture(2)];
    await open();
    const cards = page.locator('#days .fx');
    const texts = await cards.evaluateAll((els) => els.map((e) => [e.className, (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim()]));
    const queued = texts.find(([, t]) => t.includes('claude-opus-5.5'))!;
    expect(queued).toEqual(['fx t', expect.stringMatching(/^Open Weights Cup Dec 2026 · Round 2 \d\d:\d\d (AM |PM )?claude-opus-5.5 v claude-sonnet-5.5/i)]);
    const mine = cards.filter({ hasText: 'claude-opus-5.5' }).filter({ hasText: /round 2/i });
    expect(await mine.locator('button').count()).toBe(0);
    expect(await mine.locator('a.tt').getAttribute('href')).toBe('/tournaments/open-weights-cup/2026-12');
    // The replay waiting for a slot, then the final's placeholder, each at an expected time.
    const slots = texts.filter(([c, t]) => c !== 'fx' && !t.includes('claude-')).map(([c, t]) => [c, t.replace(/~\d\d:\d\d( AM| PM)?/i, '~T')]);
    expect(slots).toEqual([['fx t', expect.stringMatching(/^Open Weights Cup Dec 2026 · Round 2 ~T GPT-6 Luna v Llama 4 \(lab\) waiting for a slot$/i)], ['fx t ph', expect.stringMatching(/^Open Weights Cup Dec 2026 · Final ~T 1st v 2nd placeholder$/i)]]);
    expect(await page.locator('#days .fx:not(.t) button').count()).toBe(1);
    expect(errors).toEqual([]);
  });

  it("gives the admin, and only the admin, New match on every page and a finished match's commentary on its page", async () => {
    const id = fakeId(107);
    // Anyone else: Access answers the question with its sign-in redirect, and no admin button shows.
    await page.goto(`${api.url}/m/${id}`);
    await page.waitForSelector('#report:not([hidden])');
    await expect.poll(() => api.requests.some((r) => r.startsWith('GET /api/admin/me'))).toBe(true);
    expect(await page.locator('#top a.primary').count()).toBe(0);
    expect(await page.locator('#admin-box').count()).toBe(0);
    // The admin, signed in: New match at the top right of the public pages, and the match's own buttons.
    api.admin = true;
    for (const path of ['/', '/matches', '/how']) {
      await page.goto(`${api.url}${path}`);
      await expect.poll(() => page.locator('#top a.primary').getAttribute('href')).toBe('/admin/new');
      expect(await page.locator('#top a.primary').innerText()).toBe('New match');
    }
    await page.goto(`${api.url}/m/${id}`);
    await page.waitForSelector('#admin-box');
    expect(await page.locator('#admin-box').innerText()).toContain('No commentary yet.');
    expect(await page.locator('#admin-video').isHidden()).toBe(true);
    await page.locator('#admin-commentate').click();
    await expect.poll(() => page.locator('#admin-box [role="status"]').innerText()).toMatch(/^Started with Opus/);
    // Always Opus.
    expect(api.commentaryPosts).toEqual([{ id, model: 'anthropic/claude-opus-5.5' }]);
    expect(await page.locator('#admin-commentate').isDisabled()).toBe(true);
    // One with a commentary: written again, or its video made again.
    api.matches[0].commentary = { state: 'done', model: 'anthropic/claude-opus-5.5', usd: 1, error: null, notesUrl: null, shotsUrl: null, video: 'done' };
    await page.reload();
    await page.waitForSelector('#admin-box');
    expect(await page.locator('#admin-commentate').innerText()).toBe('Rewrite the commentary');
    await page.locator('#admin-video').click();
    await expect.poll(() => page.locator('#admin-box [role="status"]').innerText()).toMatch(/^Video queued/);
    expect(api.videoPosts).toEqual([id]);
    api.createError = 'a commentary on this match is already being written';
    await page.locator('#admin-commentate').click();
    await expect.poll(() => page.locator('#admin-box [role="status"]').innerText()).toBe('Not started. a commentary on this match is already being written');
    expect(await page.locator('#admin-commentate').isDisabled()).toBe(false);
    // The fixtures desk no longer has its own commentary list.
    await open();
    expect(await page.locator('#finished, #late').count()).toBe(0);
    expect(errors).toEqual([]);
  });

  it('sends the admin to New match to schedule one', async () => {
    await open();
    expect(await page.locator('#desk a[href="/admin/new"]').innerText()).toBe('Schedule a match');
    expect(await page.locator('#add').count()).toBe(0);
  });
});

describe('the admin tournaments page', () => {
  const open = async (hash = '') => { await page.goto(`${api.url}/admin/tournaments${hash}`); await page.waitForSelector('#desk:not([hidden])'); };

  it('lists the open ones with their actions, and those over', async () => {
    await open();
    await page.waitForSelector('#open .t-card');
    const card = page.locator('#open .t-card');
    expect((await card.innerText()).replace(/\s+/g, ' ')).toMatch(/● Round 2 Public page Open Weights Cup Dec 2026 Matches 2 of 5 · 1 void, replayed Estimate \$.+ likely · at most \$\d+ Next Round 2, playing now Pause Withdraw a model… Cancel tournament/i);
    expect(await page.locator('#over li').innerText()).toMatch(/won by claude sonnet 5.5/i);
    await card.getByRole('button', { name: 'Pause' }).click();
    await expect.poll(() => api.tournamentActions).toEqual(['pause t2']);
    await page.locator('#open .t-card').getByRole('button', { name: 'Resume' }).click();
    await expect.poll(() => api.tournamentActions.length).toBe(2);
    // Withdrawing asks which model and why, inline.
    await page.locator('#open .t-card').getByRole('button', { name: 'Withdraw a model…' }).click();
    await page.locator('form.withdraw select').selectOption('openai/gpt-6-luna');
    await page.locator('form.withdraw input').fill('too slow');
    await page.locator('form.withdraw button').click();
    await expect.poll(() => api.tournamentActions[2]).toBe('withdraw t2 {"model":"openai/gpt-6-luna","reason":"too slow"}');
    // Cancelling cannot be undone: it takes a second press.
    const cancel = page.locator('#open .t-card').getByRole('button', { name: 'Cancel tournament' });
    await cancel.click();
    expect(api.tournamentActions).toHaveLength(3);
    await page.locator('#open .t-card').getByRole('button', { name: 'Press again to cancel it' }).click();
    await expect.poll(() => api.tournamentActions[3]).toBe('cancel t2');
    await expect.poll(() => page.locator('#open .t-card').count()).toBe(0);
    expect(errors).toEqual([]);
  });

  it('makes one: its name from the series and month, the models, earlier matches to count, the plan and the cost', async () => {
    api.earlier = [{ id: fakeId(101), finished: Date.now() - 3_600_000, map: 'random-2p-3', a: 'anthropic/claude-opus-5.5', b: 'openai/gpt-5.5', winner: 'openai/gpt-5.5' }];
    await open('#new');
    expect(await page.locator('#title').innerText()).toBe('New tournament');
    await page.locator('#series').selectOption('frontier-cup');
    await page.locator('#start-date').fill('2027-01-04');
    expect(await page.locator('#t-name').innerText()).toBe('Frontier Cup Jan 2027');
    expect(await page.locator('#t-path').innerText()).toBe('/tournaments/frontier-cup/2027-01');
    await page.locator('[data-pick="all"]').click();
    expect(await page.locator('#models-legend').innerText()).toMatch(/4 chosen/i);
    expect(await page.locator('#rounds').inputValue()).toBe('2');
    await page.locator('#early').check();
    await page.waitForSelector('#early-cards .pick');
    expect(await page.locator('#early-found').innerText()).toBe('1 found among these models. 0 left out.');
    expect(await page.locator('#plan').innerText()).toMatch(/^Plan: 3 Swiss games \(and 1 counted\), 3 in the playoffs, finishing about /);
    expect(await page.locator('#cost-total-row').innerText()).toMatch(/Total\s+7\s+\$\d+ to \$\d+\s+\$\d+/);
    expect(await page.locator('#cost-notes').innerText()).toContain('No list price is built in for Llama 4 (lab)');
    await page.locator('#gap').selectOption('30');
    await page.locator('#window-from').fill('08:00');
    await page.locator('#window-to').fill('23:00');
    await page.locator('#commentary').selectOption('seam');
    await page.locator('#submit').click();
    await expect.poll(() => api.tournamentPosts.length).toBe(1);
    const body = api.tournamentPosts[0];
    expect(body).toMatchObject({ series: { slug: 'frontier-cup' }, entrants: ['anthropic/claude-opus-5.5', 'openai/gpt-5.5', 'anthropic/claude-sonnet-5.5', 'custom-lab/llama-4'], rounds: 2, playoff: 4, commentary: 'seam',
      schedule: { concurrent: 2, gapMinutes: 30, window: { from: '08:00', to: '23:00' } }, earlier: { matchIds: [fakeId(101)] } });
    expect(new Date(body.startAt).getHours()).toBe(9);
    await expect.poll(() => page.locator('#state').innerText()).toBe('Scheduled the Frontier Cup Jan 2027.');
    expect(await page.locator('#new').isHidden()).toBe(true);
    expect(errors).toEqual([]);
    await page.screenshot({ path: join(root, 'out/app-admin-tournaments.png'), fullPage: true });
  });

  it("shows the server's refusal, and starts a new series by name", async () => {
    api.createError = 'entrants: z-ai/glm-5.3 is not an enabled player';
    await open('#new');
    await page.locator('#series').selectOption('__new');
    await page.locator('#series-name').fill('Spring Open');
    expect(await page.locator('#t-name').innerText()).toMatch(/^Spring Open \w{3} \d{4}$/);
    await page.locator('[data-pick="frontier"]').click();
    await page.locator('#submit').click();
    await expect.poll(() => page.locator('#form-error').innerText()).toBe('Entrants: z-ai/glm-5.3 is not an enabled player');
    expect(api.tournamentPosts[0]).toMatchObject({ series: { name: 'Spring Open', description: null }, entrants: ['anthropic/claude-opus-5.5', 'openai/gpt-5.5'], earlier: null });
  });

  it('fits a phone', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await open('#new');
    await page.locator('[data-pick="all"]').click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});

describe('the admin models page', () => {
  async function open(): Promise<void> {
    await page.goto(`${api.url}/admin/models`);
    await page.waitForSelector('#desk:not([hidden])');
  }

  it('lists every model that can play, catalogue and custom, and says which cannot play now', async () => {
    api.endpoints = [{ slug: 'lab', name: 'Lab box', baseUrl: 'https://lab.example/v1', enabled: false, hasKey: false, created: 1 }];
    await open();
    await expect.poll(() => page.locator('#m-rows tr').count()).toBe(5);
    const rows = (await page.locator('#m-rows tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
    expect(rows[0]).toMatch(/^Claude Opus 5\.5 anthropic\/claude-opus-5\.5 Frontier Catalogue On/);
    expect(rows[3]).toMatch(/GLM 5\.3 z-ai\/glm-5\.3 OpenCode cannot drive it yet Mid Catalogue Off/);
    // A custom model plays through its endpoint, and not while that endpoint is off.
    await expect.poll(async () => (await page.locator('#m-rows tr').nth(4).innerText()).replace(/\s+/g, ' ')).toMatch(/Llama 4 \(lab\) custom-lab\/llama-4 Cheap Lab box Endpoint lab off/);
    expect(await page.locator('#m-rows tr').nth(4).getAttribute('class')).toBe('off');
    expect(errors).toEqual([]);
    await page.screenshot({ path: join(root, 'out/app-models-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-models-mobile.png'), fullPage: true });
  });

  it('adds a catalogue model, guessing its name and maker, then changes, turns off and deletes it', async () => {
    await open();
    await page.locator('#p-save').click();
    expect(await page.locator('#p-model-error').innerText()).toContain('provider first');
    await page.locator('#p-model').fill('anthropic/claude-opus-5.5');
    await page.locator('#p-save').click();
    expect(await page.locator('#p-model-error').innerText()).toBe('That model is already listed.');
    await page.locator('#p-model').fill('deepseek/deepseek-v4');
    expect(await page.locator('#p-label').inputValue()).toBe('Deepseek V4');
    expect(await page.locator('#p-vendor').inputValue()).toBe('DeepSeek');
    await page.locator('#p-label').fill('DeepSeek V4');
    await page.locator('#p-tier').selectOption('mid');
    await page.locator('#p-save').click();
    await expect.poll(() => page.locator('#p-save-state').innerText()).toBe('Saved DeepSeek V4.');
    expect(api.players.at(-1)).toMatchObject({ model: 'deepseek/deepseek-v4', label: 'DeepSeek V4', vendor: 'DeepSeek', tier: 'mid', enabled: true, note: null });
    const row = page.locator('#m-rows tr[data-model="deepseek/deepseek-v4"]');
    await row.getByRole('button', { name: 'Change DeepSeek V4' }).click();
    expect(await page.locator('#p-model').getAttribute('readonly')).not.toBeNull();
    await page.locator('#p-save').click();
    expect(await page.locator('#p-save-state').innerText()).toBe('Nothing changed.');
    await page.locator('#p-note').fill('trial');
    await page.locator('#p-save').click();
    await expect.poll(() => api.players.at(-1)?.note).toBe('trial');
    // How it is asked to think: out loud, and at a thinking effort chosen on the slider.
    await row.getByRole('button', { name: 'Change DeepSeek V4' }).click();
    expect(await page.locator('#p-effort-value').innerText()).toBe('Default: no effort is sent.');
    await page.locator('#p-effort').fill('2');
    expect(await page.locator('#p-effort-value').innerText()).toMatch(/^Medium: /);
    await page.locator('#p-narrate').check();
    await page.locator('#p-save').click();
    await expect.poll(() => api.players.at(-1)?.effort).toBe('medium');
    expect(api.players.at(-1)?.narrate).toBe(true);
    await expect.poll(() => row.innerText()).toMatch(/Thinks out loud[\s\S]*Thinking effort: Medium/);
    await row.getByRole('button', { name: 'Turn off DeepSeek V4' }).click();
    await expect.poll(() => api.players.at(-1)?.enabled).toBe(false);
    const del = page.locator('#m-rows tr[data-model="deepseek/deepseek-v4"]').getByRole('button', { name: 'Delete DeepSeek V4' });
    await del.click();
    expect(await del.innerText()).toBe('Delete for good');
    await del.click();
    await expect.poll(() => page.locator('#m-rows tr').count()).toBe(5);
    expect(errors).toEqual([]);
  });

  it('adds a model on an endpoint from the endpoint\'s row', async () => {
    api.endpoints = [{ slug: 'vllm', name: 'vLLM box', baseUrl: 'https://vllm.example.net/v1', enabled: true, hasKey: false, created: 2 }];
    await open();
    await page.getByRole('button', { name: 'Add a model on vLLM box' }).click();
    expect(await page.locator('#p-model').inputValue()).toBe('custom-vllm/');
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('p-model');
    await page.locator('#p-model').pressSequentially('qwen-4');
    expect(await page.locator('#p-label').inputValue()).toBe('Qwen 4');
    expect(await page.locator('#p-vendor').inputValue()).toBe('vLLM box');
    await page.locator('#p-save').click();
    await expect.poll(() => api.players.some((p) => p.model === 'custom-vllm/qwen-4')).toBe(true);
    expect(errors).toEqual([]);
  });

  it('sends the old endpoint editor address here', async () => {
    await page.goto(`${api.url}/admin-endpoints`);
    await page.waitForSelector('#desk:not([hidden])');
    expect(new URL(page.url()).pathname).toBe('/admin/models');
  });

  it('adds an endpoint with a key it never shows again, and checks the form first', async () => {
    await open();
    expect(await page.locator('#state').innerText()).toBe('No endpoints yet.');
    expect(await page.locator('.tabs a[aria-current="page"]').innerText()).toBe('Models');
    await page.locator('#save').click();
    expect(await page.locator('#e-name-error').innerText()).toBe('Give it a name.');
    expect(await page.locator('#e-base-error').isVisible()).toBe(true);
    await page.locator('#e-name').fill('Local Llama');
    expect(await page.locator('#e-slug').inputValue()).toBe('local-llama');
    await page.locator('#e-base').fill('https://llm.example.com/v1/chat/completions');
    await page.locator('#e-key').fill('sk-secret-1');
    await page.locator('#save').click();
    await expect.poll(() => page.locator('#save-state').innerText()).toBe('Saved Local Llama.');
    expect(api.endpoints[0]).toMatchObject({ slug: 'local-llama', baseUrl: 'https://llm.example.com/v1', key: 'sk-secret-1', enabled: true });
    const row = page.locator('#rows tr[data-slug="local-llama"]');
    expect((await row.innerText()).replace(/\s+/g, ' ')).toContain('Local Llama custom-local-llama/<model> https://llm.example.com/v1 Yes On');
    expect(await page.content()).not.toContain('sk-secret-1');
    expect(await page.locator('#e-key').inputValue()).toBe('');
    expect(errors).toEqual([]);
    await page.screenshot({ path: join(root, 'out/app-endpoints-desktop.png'), fullPage: true });
  });

  it('changes, turns off and deletes one, asking twice before it deletes', async () => {
    api.endpoints = [
      { slug: 'local-llama', name: 'Local Llama', baseUrl: 'https://llm.example.com/v1', enabled: true, hasKey: true, created: 1, key: 'k' },
      { slug: 'vllm', name: 'vLLM box', baseUrl: 'https://vllm.example.net/openai/v1', enabled: true, hasKey: false, created: 2 },
    ];
    await open();
    const llama = page.locator('#rows tr[data-slug="local-llama"]');
    await llama.getByRole('button', { name: 'Change Local Llama' }).click();
    expect(await page.locator('#form-title').textContent()).toBe('Change Local Llama');
    expect(await page.locator('#e-slug').getAttribute('readonly')).not.toBeNull();
    await page.locator('#save').click();
    expect(await page.locator('#save-state').innerText()).toBe('Nothing changed.');
    await page.locator('#e-name').fill('Llama');
    await page.locator('#e-remove-key').check();
    await page.locator('#save').click();
    await expect.poll(() => page.locator('#save-state').innerText()).toBe('Saved Llama.');
    expect(api.endpointPatches).toEqual([{ name: 'Llama', key: null }]);
    await expect.poll(() => llama.locator('td').nth(1).innerText()).toBe('No'); // the list is fetched again after the save message shows
    await page.locator('#rows tr[data-slug="vllm"]').getByRole('button', { name: 'Turn off vLLM box' }).click();
    await expect.poll(() => page.locator('#rows tr[data-slug="vllm"]').getAttribute('class')).toBe('off');
    expect(api.endpointPatches[1]).toEqual({ enabled: false });
    const del = page.locator('#rows tr[data-slug="vllm"]').getByRole('button', { name: 'Delete vLLM box' });
    await del.click();
    expect(await del.innerText()).toBe('Delete for good');
    expect(api.endpoints).toHaveLength(2);
    await del.click();
    await expect.poll(() => page.locator('#rows tr').count()).toBe(1);
    expect(api.endpoints.map((e) => e.slug)).toEqual(['local-llama']);
    expect(errors).toEqual([]);
  });

  it('fits a phone, and shuts like the fixtures desk when Access refuses', async () => {
    api.endpoints = [{ slug: 'local-llama', name: 'Local Llama', baseUrl: 'https://llm.example.com/v1', enabled: true, hasKey: true, created: 1, key: 'k' }];
    await page.setViewportSize({ width: 390, height: 800 });
    await open();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-endpoints-mobile.png'), fullPage: true });
    api.adminRefusal = { status: 401, error: 'sign in through Cloudflare Access to use the admin interface' };
    await page.reload();
    await expect.poll(() => page.locator('#gate-text').innerText()).toContain('Sign in again');
    expect(await page.locator('#desk').isHidden()).toBe(true);
  });
});

describe('gallery', () => {
  it('leaves out matches a scripted faction played, until asked for the tests', async () => {
    api.pageSize = 24;
    await page.goto(`${api.url}/matches`);
    await page.waitForSelector('#matches article.match');
    const ids = () => rowsOf('#matches').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.id));
    const allModels = api.matches.filter((m) => m.factions.every((f) => f.adapter !== 'scripted')).map((m) => m.id);
    expect(await ids()).toEqual(allModels);
    expect(await page.locator('#tests').innerText()).toBe('Show tests');
    await page.locator('#tests').click();
    await page.waitForURL(/\?tests$/);
    await page.waitForSelector('#matches article.match');
    expect(await ids()).toEqual(api.matches.map((m) => m.id));
    expect(await page.locator('#tests').innerText()).toBe('Hide tests');
    expect(allModels.length).toBeLessThan(api.matches.length);
  });
  it('lists finished matches newest first: the result first, with places, length, date and a watch link', async () => {
    await page.goto(`${api.url}/matches?tests`);
    await page.waitForSelector('#matches article.match');
    expect(await rowsOf('#matches').count()).toBe(3);
    expect(await rowsOf('#matches').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.id))).toEqual([fakeId(107), fakeId(106), fakeId(105)]);
    const first = (await rowsOf('#matches').first().innerText()).replace(/\s+/g, ' ');
    expect(first).toMatch(/^Claude Opus 5 5 beat Claude Sonnet 5 5 faultline · 7:11 · /);
    expect(await rowsOf('#matches').first().locator('.result b').innerText()).toBe('Claude Opus 5 5');
    expect(await rowsOf('#matches').first().locator('.result').getAttribute('href')).toBe(`/m/${fakeId(107)}`);
    // Each side once: in the result, with its colour, the winner first. No second list of the sides.
    expect(first.match(/Claude Opus 5 5/g)).toHaveLength(1);
    expect(await rowsOf('#matches').first().locator('.result .team').count()).toBe(2);
    expect(await rowsOf('#matches').first().locator('.sides, .place').count()).toBe(0);
    expect(first).not.toContain('$');
    expect(await rowsOf('#matches').first().locator('time').getAttribute('datetime')).toBe('2026-12-13T18:30:00.000Z');
    expect(await rowsOf('#matches').first().locator('a.watch').getAttribute('href')).toBe(`/m/${fakeId(107)}`);
    // A draw; and four sides, the winner first and the rest in their places' order.
    expect(await rowsOf('#matches').nth(1).locator('.result').innerText()).toBe('Claude Sonnet 5 5 and GPT X drew');
    expect(await rowsOf('#matches').nth(2).locator('.result').innerText()).toBe('Claude Sonnet 5 5 beat Claude Opus 5 5, Scripted and Scripted');
    expect(await rowsOf('#matches').nth(2).locator('.result b').allInnerTexts()).toEqual(['Claude Sonnet 5 5']);
    expect(await page.locator('#state').isHidden()).toBe(true);
    // Starting a match is the admin's: the public pages do not offer it.
    expect(await page.locator('#top a.primary').count()).toBe(0);
    await page.screenshot({ path: join(root, 'out/app-gallery-desktop.png'), fullPage: true });
  });

  it('marks a match that has a cut, links to it, and shows the commentator\'s name as text', async () => {
    const id = fakeId(107), evil = '<img src=x onerror="window.__xss=1">';
    api.matches[0].commentary = { state: 'done', model: evil, usd: 1.2, error: null, notesUrl: `/api/matches/${id}/notes`, shotsUrl: `/api/matches/${id}/shots`, tagline: `Lone raider ${evil}` };
    api.matches[1].commentary = { state: 'done', model: 'claude-opus-5-5', usd: 0.4, error: 'the tool-call budget ran out; what was written is kept', notesUrl: `/api/matches/${fakeId(106)}/notes`, shotsUrl: null };
    api.matches[2].commentary = { state: 'failed', model: 'claude-opus-5-5', usd: null, error: 'the commentator\'s model could not be used', notesUrl: null, shotsUrl: null };
    api.running[0].status = 'commentary';
    api.running[0].commentary = { state: 'running', model: 'claude-opus-5-5', usd: 0.1, error: null, notesUrl: null, shotsUrl: null };
    await page.goto(`${api.url}/matches?tests`);
    await page.waitForSelector('#matches article.match');
    const first = rowsOf('#matches').first();
    expect(await rowsOf('#matches').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.cut ?? null))).toEqual(['yes', null, null]);
    // The commentary's tagline, as text.
    expect(await first.locator('.tagline').innerText()).toBe(`Lone raider ${evil}`);
    expect(await page.locator('#matches .tagline').count()).toBe(1);
    // One button a row: the highlights when there is a cut, else the whole match.
    expect(await first.locator('.links a').allInnerTexts()).toEqual(['Highlights']);
    expect(await first.locator('a.cut').getAttribute('class')).toContain('primary');
    // The match's page, which plays the cut: a plain address to share, not the viewer's long one.
    expect(await first.locator('a.cut').getAttribute('href')).toBe(`/m/${id}`);
    expect(await rowsOf('#matches').nth(1).locator('.links a').allInnerTexts()).toEqual(['Full match']);
    // Notes without shots are no cut; nor is a commentary that failed, or one still being written.
    expect(await page.locator('#matches a.cut').count()).toBe(1);
    expect(await page.locator('#matches img, #running a.cut').count()).toBe(0);
    expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
    expect(await rowsOf('#running').first().locator('.status.live').innerText()).toBe('Over; commentary being written');
    // The commentated match wears the microphone on its poster and says "Commentary" by its details; so does a live
    // match whose commentary is being written. The others wear nothing.
    expect(await first.locator('.thumb .badge.commentary.short').count()).toBe(1);
    expect(await first.locator('.meta .badge.commentary').innerText()).toBe('COMMENTARY');
    expect(await page.locator('#matches .badge.commentary').count()).toBe(2);
    expect(await page.locator('#running .meta .badge.commentary').count()).toBe(1);
    await page.screenshot({ path: join(root, 'out/app-gallery-cut.png'), fullPage: true });
    // A link keeps the list to the matches with a commentary, the tests choice kept.
    expect(await page.locator('#only-commentary').innerText()).toBe('With commentary');
    expect(await page.locator('#only-commentary').getAttribute('aria-current')).toBeNull();
    await page.locator('#only-commentary').click();
    await page.waitForURL(`${api.url}/matches?tests&commentary`);
    await expect.poll(() => rowsOf('#matches').count()).toBe(1);
    expect(await rowsOf('#matches').first().getAttribute('data-id')).toBe(id);
    expect(await page.locator('#only-commentary').getAttribute('href')).toBe('/matches?tests');
    expect(await page.locator('#only-commentary').getAttribute('aria-current')).toBe('true');
    expect(await page.locator('#tests').getAttribute('href')).toBe('/matches?commentary');
    // None yet: it says so, with a way back to everything.
    api.matches[0].commentary = null;
    await page.goto(`${api.url}/matches?commentary`);
    await expect.poll(() => page.locator('#state').innerText()).toBe('No finished match fits these choices. Show all matches');
    expect(await page.locator('#state a').getAttribute('href')).toBe('/matches');
  });

  it('marks how rich each match is, and sorts and keeps to the richest', async () => {
    api.pageSize = 24;
    const score = (n: number, s: number) => { api.matches.find((m) => m.id === fakeId(n))!.interest = { score: s, tagline: null, story: null, author: null }; };
    score(107, 90); score(106, 60); score(105, 45); score(103, 20); // 101 and 102 not yet scored
    // With the tests shown, so the scripted sides' matches are listed too.
    await page.goto(`${api.url}/matches?tests`);
    await page.waitForSelector('#matches .match');
    const badge = (n: number) => page.locator(`.match[data-id="${fakeId(n)}"] .badge.rich`);
    expect(await badge(107).innerText()).toBe('MOTHER LODE');
    expect(await badge(107).getAttribute('title')).toBe('Interest 90 of 100');
    expect(await badge(106).innerText()).toBe('RICH VEIN');
    expect(await badge(105).innerText()).toBe('GOOD SEAM');
    expect(await badge(103).count()).toBe(0); // below every tier: no badge, and no number anywhere
    expect(await page.locator('#sort a').allInnerTexts()).toEqual(['Newest', 'Richest']);
    expect(await page.locator('#least a').allInnerTexts()).toEqual(['Any', 'Seam', 'Vein', 'Lode']);
    expect(await page.locator('#sort a[aria-current="true"]').innerText()).toBe('Newest');
    expect(await page.locator('#least a[aria-current="true"]').innerText()).toBe('Any');
    await page.screenshot({ path: join(root, 'out/app-gallery-rich.png'), fullPage: true });
    // Richest first, then at least a vein: each a link that keeps the other choices.
    await page.locator('#sort a', { hasText: 'Richest' }).click();
    await page.waitForURL(`${api.url}/matches?sort=richest&tests`);
    await expect.poll(() => rowsOf('#matches').first().getAttribute('data-id')).toBe(fakeId(107));
    expect((await rowsOf('#matches').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-id')))).slice(0, 4)).toEqual([107, 106, 105, 103].map(fakeId));
    await page.locator('#least a', { hasText: 'Vein' }).click();
    await page.waitForURL(`${api.url}/matches?sort=richest&atleast=vein&tests`);
    await expect.poll(() => rowsOf('#matches').count()).toBe(2);
    expect(await page.locator('#running-section').isHidden()).toBe(true); // nothing live is scored yet
    expect(await page.locator('#only-commentary').getAttribute('href')).toBe('/matches?sort=richest&atleast=vein&tests&commentary');
    expect(await page.locator('#sort a', { hasText: 'Newest' }).getAttribute('href')).toBe('/matches?atleast=vein&tests');
    await page.setViewportSize({ width: 390, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-gallery-rich-phone.png'), fullPage: true });
  });

  it('shows each match\'s poster beside it, and on the home page\'s results, once it has one; before, its voxel overview', async () => {
    api.pageSize = 24;
    api.matches[0].posterUrl = `/api/matches/${fakeId(107)}/poster?v=1`;
    api.matches[0].overviewUrl = `/api/matches/${fakeId(107)}/poster?view=overview&v=1`;
    api.matches[1].overviewUrl = `/api/matches/${api.matches[1].id}/poster?view=overview&v=2`;
    api.running[0].overviewUrl = `/api/matches/${api.running[0].id}/poster?view=overview&v=3`;
    await page.goto(`${api.url}/matches?tests`);
    await page.waitForSelector('#matches article.match');
    expect(await rowsOf('#matches').first().locator('.thumb img').getAttribute('src')).toBe(`/api/matches/${fakeId(107)}/poster?v=1`);
    // Before it has a poster (a match being played), the voxel map as it opened; with neither, the empty box.
    // Never the map drawn flat.
    expect(await rowsOf('#matches').nth(1).locator('.thumb img').getAttribute('src')).toBe(`/api/matches/${api.matches[1].id}/poster?view=overview&v=2`);
    expect(await rowsOf('#running').first().locator('.thumb img').getAttribute('src')).toBe(`/api/matches/${api.running[0].id}/poster?view=overview&v=3`);
    expect(await rowsOf('#matches').nth(2).locator('.thumb img').count()).toBe(0);
    expect(await page.locator('.thumb canvas').count()).toBe(0);
    await page.goto(`${api.url}/`);
    await page.waitForSelector('#results a');
    expect(await page.locator(`#results a[data-id="${fakeId(107)}"] .thumb`).evaluate((e) => (e as HTMLElement).style.backgroundImage)).toContain(`/api/matches/${fakeId(107)}/poster?v=1`);
  });
  it('lists running matches apart from the finished ones', async () => {
    await page.goto(`${api.url}/matches?tests`);
    await page.waitForSelector('#running article.match');
    expect(await rowsOf('#running').count()).toBe(1);
    expect(await rowsOf('#running').first().innerText()).toMatch(/Running now[\s\S]*highlands/);
    expect(await rowsOf('#running').first().locator('a.watch').innerText()).toBe('Watch live');
    expect(await rowsOf('#running').first().locator('.place').count()).toBe(0);
    api.running = [];
    await page.reload();
    await page.waitForSelector('#matches article.match');
    expect(await page.locator('#running-section').isHidden()).toBe(true);
  });

  it('pages through older matches until there are no more', async () => {
    await page.goto(`${api.url}/matches?tests`);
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
    expect(api.requests.filter((r) => r.includes('/api/matches'))).toEqual(['GET /api/matches?', 'GET /api/matches?cursor=3', 'GET /api/matches?cursor=6']);
    expect(await rowsOf('#running').count()).toBe(1); // still there after paging
  });

  it('puts the winner first even when the winner is the second side, each in its own colour', async () => {
    api.matches[0].factions = api.matches[0].factions.map((f, i) => ({ ...f, place: i ? 0 : 1 }));
    await page.goto(`${api.url}/matches?tests`);
    await page.waitForSelector('#matches article.match');
    const result = rowsOf('#matches').first().locator('.result');
    expect(await result.innerText()).toBe('Claude Sonnet 5 5 beat Claude Opus 5 5');
    expect(await result.locator('b').innerText()).toBe('Claude Sonnet 5 5');
    // The chips keep the sides' own colours (side 2 first here), as on the map.
    const colours = await result.locator('.team').evaluateAll((els) => els.map((e) => (e as HTMLElement).style.getPropertyValue('--c')));
    expect(colours).toHaveLength(2);
    expect(colours[0]).not.toBe(colours[1]);
  });

  it('shows names from the server as text, never as HTML', async () => {
    api.pageSize = 10;
    await page.goto(`${api.url}/matches?tests`);
    await page.waitForSelector('#matches article.match');
    const odd = page.locator(`article.match[data-id="${fakeId(103)}"]`);
    expect(await odd.locator('.result .team').last().innerText()).toBe('B>'); // names.ts's label for the model "<b>bold</b>", as text
    expect(await odd.locator('img, b b').count()).toBe(0);
    expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
  });

  it('has an empty state', async () => {
    api.matches = []; api.running = [];
    await page.goto(`${api.url}/matches?tests`);
    await expect.poll(() => page.locator('#state').innerText()).toMatch(/No matches have finished yet/);
    expect(await rowsOf('#matches').count()).toBe(0);
    expect(await page.locator('#more').isHidden()).toBe(true);
    expect(await page.locator('#state a').count()).toBe(0);
  });

  it('has an error state that can be retried', async () => {
    api.listError = 'the index is <i>unavailable</i>';
    await page.goto(`${api.url}/matches?tests`);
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
    await page.goto(`${api.url}/matches?tests`);
    await page.waitForSelector('#matches article.match');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-gallery-mobile.png'), fullPage: true });
  });
});

describe('new match form', () => {
  /** Waits for every offered map to be made and drawn. */
  const mapsMade = async () => { await expect.poll(() => page.locator('#maps canvas').count(), { timeout: 60_000 }).toBe(4); };
  /** Waits for the Models page's players to fill the pulldowns. */
  const modelsIn = async () => { await expect.poll(() => faction(1).locator('[data-f="pick"] optgroup').first().getAttribute('label')).toBe('Frontier'); };
  const mapNames = () => page.locator('#maps label.map b').allInnerTexts();

  it('offers a few random maps with a site for each side, and rolls them all again', async () => {
    await openForm();
    await mapsMade();
    const first = await mapNames();
    expect(first).toHaveLength(4);
    for (const name of first) expect(name).toMatch(/^random-2p-\d+$/);
    expect(new Set(first).size).toBe(4);
    // The first is chosen; no fixed maps any more.
    expect(await page.locator('#maps input[name="map"]:checked').getAttribute('aria-label')).toBe(first[0]);
    expect(await page.locator('#maps').innerText()).not.toMatch(/faultline|highlands|ridge-four/);
    const card = page.locator('#maps label.map').nth(1);
    expect((await card.locator('dl').innerText()).replace(/\s+/g, ' ')).toMatch(/Size \d+ × \d+ cells Nearest bases \d+ cells apart Ore [\d,]+ in \d+ deposits Crystal [\d,]+ in \d+ deposits/);
    expect(await card.locator('canvas').getAttribute('aria-label')).toMatch(/^random-2p-\d+: \d+ × \d+ cells, up to 2 factions/);
    await page.locator('#maps input[name="map"]').nth(2).check();
    // Reroll: four new maps, the same card still chosen.
    await page.locator('#reroll').click();
    await mapsMade();
    const second = await mapNames();
    expect(second.filter((n) => first.includes(n))).toEqual([]);
    expect(await page.locator('#maps input[name="map"]:checked').getAttribute('aria-label')).toBe(second[2]);
    // A third side: maps with three sites.
    await page.locator('#add-faction').click();
    await mapsMade();
    for (const name of await mapNames()) expect(name).toMatch(/^random-3p-\d+$/);
    await page.screenshot({ path: join(root, 'out/app-new-desktop.png'), fullPage: true });
    expect(errors).toEqual([]);
  });

  it('has one model per side: no names to type and no other kinds of player, two to four sides', async () => {
    await openForm();
    await modelsIn();
    expect(await page.locator('fieldset.faction').count()).toBe(2);
    expect(await page.locator('[data-f="name"], [data-f="adapter"], [data-f="vision"]').count()).toBe(0);
    // Two different models to start with.
    expect([await faction(1).locator('[data-f="pick"]').inputValue(), await faction(2).locator('[data-f="pick"]').inputValue()]).toEqual(['anthropic/claude-sonnet-5.5', 'anthropic/claude-opus-5.5']);
    // The models listed on the Models page that can play now, by tier; a typed id under "Other".
    expect(await faction(1).locator('[data-f="pick"] optgroup').evaluateAll((gs) => gs.map((g) => (g as HTMLOptGroupElement).label))).toEqual(['Frontier', 'Mid']);
    expect(await faction(1).locator('[data-f="pick"] option').allInnerTexts()).toEqual(['Claude Opus 5.5 (anthropic/claude-opus-5.5)', 'GPT-5.5 (openai/gpt-5.5)', 'Claude Sonnet 5.5 (anthropic/claude-sonnet-5.5)', 'Other: type its id']);
    expect(await faction(1).locator('[data-f="model"]').isHidden()).toBe(true);
    await faction(1).locator('[data-f="pick"]').selectOption('__other');
    expect(await faction(1).locator('[data-f="model"]').isVisible()).toBe(true);
    await faction(1).locator('[data-f="pick"]').selectOption('anthropic/claude-sonnet-5.5');
    expect(await faction(1).locator('button.remove').isHidden()).toBe(true);
    await page.locator('#add-faction').click();
    await page.locator('#add-faction').click();
    expect(await page.locator('fieldset.faction legend').allInnerTexts()).toEqual(['Side 1', 'Side 2', 'Side 3', 'Side 4']);
    expect(await faction(3).locator('[data-f="pick"]').inputValue()).toBe('openai/gpt-5.5'); // the next model no side plays
    expect(await page.locator('#add-faction').isDisabled()).toBe(true);
    expect(await page.locator('#factions-note').innerText()).toBe('4 sides, up to 4.');
    await faction(3).locator('button.remove').click();
    expect(await page.locator('fieldset.faction legend').allInnerTexts()).toEqual(['Side 1', 'Side 2', 'Side 3']);
    // No model key or code is asked for anywhere: the site's gateway pays, and the admin is signed in by Cloudflare Access.
    expect(await page.locator('input[type="password"]').count()).toBe(0);
    expect(await page.locator('#key-note').innerText()).toMatch(/paid from this site's AI Gateway credits/);
  });

  it('explains what is wrong, by field, and sends nothing', async () => {
    await openForm();
    await mapsMade();
    await setModel(1, '');
    await setModel(2, 'gpt-x');
    await page.locator('#tick-cap').fill('9001');
    await page.locator('#spend-cap').fill('0');
    await page.locator('#seed').fill('abc');
    await page.locator('#start').click();
    expect(await summary()).toEqual([
      'Faction 1: say which model plays, for example anthropic/claude-opus-5.5.',
      'Faction 2: use the model\'s name in Cloudflare\'s catalogue, which has the provider first, for example anthropic/claude-opus-5.5.',
      'The tick cap must be a whole number from 100 to 9000.',
      'The spend cap must be an amount in dollars above 0 and no more than 50, for example 5.',
      'The seed must be a whole number from 0 to 4294967295, or left empty.',
    ]);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('errors');
    expect(await page.locator('#tick-cap').getAttribute('aria-invalid')).toBe('true');
    const model = faction(1).locator('[data-f="model"]');
    expect(await model.getAttribute('aria-invalid')).toBe('true');
    expect(await page.locator(`#${await model.getAttribute('id')}-error`).innerText()).toMatch(/say which model plays/);
    // a link in the summary puts the keyboard in its field
    await page.locator('#errors-list a').nth(2).click();
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('tick-cap');
    expect(api.posts).toEqual([]);
    // the same model on two sides
    await setModel(1, 'anthropic/claude-opus-5.5');
    await setModel(2, 'anthropic/claude-opus-5.5');
    await page.locator('#tick-cap').fill('3000');
    await page.locator('#start').click();
    expect(await summary()).toContain('Faction 2: anthropic/claude-opus-5.5 already plays in this match; a model has one dev box and one repository, so it plays one side.');
    expect(await page.locator('#tick-cap').getAttribute('aria-invalid')).toBeNull();
    expect(await page.locator('#done').isHidden()).toBe(true);
  });

  it('shows the cost as a table, and the total by the Start button', async () => {
    await openForm();
    await modelsIn();
    const rowsText = async () => (await page.locator('#costs tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
    await expect.poll(async () => (await rowsText())[1]).toMatch(/^Claude Sonnet 5\.5 \$0\.81 to \$2\.70 \$8\.61$/);
    const rows = await rowsText();
    expect(rows[0]).toBe('Likely At most');
    expect(rows[2]).toMatch(/^Claude Opus 5\.5 \$[\d.]+ to \$[\d.]+ \$[\d.]+$/);
    expect(rows[3]).toMatch(/^Commentary by Opus \(if seam or richer\) \$\d+\.\d\d to \$\d+\.\d\d \$5\.00$/);
    expect(rows[4]).toMatch(/^Total \$[\d.]+ to \$[\d.]+ \$[\d.]+$/);
    const total = (await page.locator('#cost-total').innerText()).replace(/\s+/g, ' ');
    expect(total).toMatch(/^ESTIMATED COST \$[\d.]+ to \$[\d.]+ at most about \$[\d.]+$/);
    expect(total).toContain(rows[4].split(' ').slice(1, 4).join(' '));
    expect(await page.locator('#estimate').innerText()).toMatch(/first match also has a setup turn/);
    // No commentary: no commentary cost.
    await page.locator('#c-tier').fill('0');
    await expect.poll(async () => (await rowsText())[3]).toBe('Commentary by Opus none –');
    // A spend cap below what the sides could spend holds the match to it.
    await page.locator('#spend-cap').fill('5');
    await expect.poll(rowsText).toContain('Held to the spend cap $5.00');
    expect(await page.locator('#estimate').innerText()).toMatch(/spend cap stops the match/);
    // The total stays in sight at the foot of the window.
    expect(await page.locator('.actions.launch').evaluate((el) => getComputedStyle(el).position)).toBe('sticky');
  });

  it('starts the spend cap where every side can spend its whole token budget, until one is typed', async () => {
    await openForm();
    await modelsIn();
    await setModel(2, 'anthropic/claude-haiku-5.5');
    expect(await page.locator('#spend-cap').inputValue()).toBe('10'); // Sonnet $8.61 and Haiku at most: no cap stops them
    await setModel(2, 'anthropic/claude-opus-5.5');
    expect(Number(await page.locator('#spend-cap').inputValue())).toBeGreaterThan(20);
    expect(await page.locator('#spend-cap-hint').innerText()).toMatch(/every side can spend its whole token budget/);
    await page.locator('#spend-cap').fill('6');
    await setModel(2, 'anthropic/claude-haiku-5.5');
    expect(await page.locator('#spend-cap').inputValue()).toBe('6'); // typed: kept
  });

  it("holds the spend cap to the gateway's own cap per match", async () => {
    api.gatewayCap = 12;
    await openForm();
    await expect.poll(() => page.locator('#spend-cap').inputValue()).toBe('12');
    expect(await page.locator('#spend-cap-hint').innerText()).toMatch(/At most 12: the AI Gateway refuses/);
    await page.locator('#spend-cap').fill('20');
    await page.locator('#start').click();
    expect(await page.locator('#spend-cap-error').innerText()).toMatch(/no more than 12, the AI Gateway's own cap per match/);
  });

  it('asks Opus for a commentary by how rich the match is, from none to always', async () => {
    await openForm();
    const value = () => page.locator('#c-tier-value').innerText();
    expect(await page.locator('#c-tiers-shown li').allInnerTexts()).toEqual(['None', 'Lode', 'Vein', 'Seam', 'Always']);
    expect(await value()).toBe('Seam: Only if the match is a good seam or richer (interest 40 or more).');
    await page.locator('#c-tier').fill('1');
    expect(await value()).toBe('Lode: Only if the match is a mother lode or richer (interest 65 or more).');
    await page.locator('#c-tier').fill('0');
    expect(await value()).toBe('None: No commentary.');
    // No model to choose: always Opus.
    expect(await page.locator('#commentary-field select, #commentary-field input[type="text"]').count()).toBe(0);
    await mapsMade();
    await modelsIn();
    await page.locator('#start').click();
    await page.waitForSelector('#done:not([hidden])');
    expect(api.posts[0].commentary).toBeUndefined();
    for (const [stop, ask] of [['2', { model: 'anthropic/claude-opus-5.5', budgets: { maxUsd: 5 }, minInterest: 50 }], ['4', { model: 'anthropic/claude-opus-5.5', budgets: { maxUsd: 5 } }]] as const) {
      await openForm();
      await mapsMade();
      await page.locator('#c-tier').fill(stop);
      await page.locator('#start').click();
      await page.waitForSelector('#done:not([hidden])');
      expect(api.posts.at(-1)!.commentary).toEqual(ask);
    }
  });

  it('starts a match: posts exactly the request and says where to stop it', async () => {
    await openForm();
    await modelsIn();
    await page.locator('#add-faction').click();
    await mapsMade();
    await page.locator('#maps input[name="map"]').nth(1).check();
    const map = (await mapNames())[1];
    await setModel(1, 'anthropic/claude-opus-5.5');
    await setModel(2, 'anthropic/claude-sonnet-5.5');
    await setModel(3, 'openai/gpt-x');
    await page.locator('#tick-cap').fill('6000');
    await page.locator('#spend-cap').fill('7.5');
    await page.locator('#seed').fill('42');
    await page.locator('#seed').press('Enter'); // the keyboard submits the form

    await page.waitForSelector('#done:not([hidden])');
    expect(api.posts).toEqual([{
      map, seed: 42, rules: { tickCap: 6000 },
      factions: [
        { name: 'Claude Opus 5 5', adapter: 'devbox', model: 'anthropic/claude-opus-5.5' },
        { name: 'Claude Sonnet 5 5', adapter: 'devbox', model: 'anthropic/claude-sonnet-5.5' },
        { name: 'gpt-x', adapter: 'devbox', model: 'openai/gpt-x' }, // a model not on the Models page: named from its id
      ],
      spendCapUsd: 7.5,
      commentary: { model: 'anthropic/claude-opus-5.5', budgets: { maxUsd: 5 }, minInterest: 40 },
    }]);
    expect(map).toMatch(/^random-3p-\d+$/);
    const id = api.running[0].id;
    expect(await page.locator('#watch-link').innerText()).toBe(`${api.url}/m/${id}`);
    expect(await page.locator('#watch-go').getAttribute('href')).toBe(`/m/${id}`);
    expect(await page.locator('#stop-note').innerText()).toMatch(/Stop match/);
    expect(await page.locator('#stop-token').count()).toBe(0); // no stop tokens: the admin stops any match from its page
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('done');
    expect(await page.locator('#setup').isHidden()).toBe(true);
    expect(page.url()).toBe(`${api.url}/admin/new`);
    await page.screenshot({ path: join(root, 'out/app-new-started.png'), fullPage: true });
    await page.locator('#watch-go').click();
    await page.waitForURL(`${api.url}/m/${id}`);
  });

  it('shows a refusal from the server as text and lets the form be sent again', async () => {
    await openForm();
    await mapsMade();
    api.createError = 'too many matches are running <script>window.__xss=1</script>';
    await page.locator('#start').click();
    await page.waitForSelector('#errors:not([hidden])');
    expect(await summary()).toEqual(['The match was not started. too many matches are running <script>window.__xss=1</script>']);
    expect(await page.locator('#errors script').count()).toBe(0);
    expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
    expect(await page.locator('#start').isEnabled()).toBe(true);
    api.createError = null;
    await page.locator('#start').click();
    await page.waitForSelector('#done:not([hidden])');
    expect(api.posts.length).toBe(2);
    expect(api.posts[1].factions[0].model).toBe('anthropic/claude-sonnet-5.5');
  });

  it('can be filled in with the keyboard alone', async () => {
    await openForm();
    await page.locator('#maps input[name="map"]:checked').focus();
    await page.keyboard.press('ArrowRight'); // radios: arrows move the choice
    expect(await page.locator('#maps input[name="map"]:checked').inputValue()).toBe('1');
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.f)).toBe('pick');
    for (const sel of ['#tick-cap', '#spend-cap', '#seed', '[data-f="pick"]', '#c-tier']) {
      expect(await page.locator(sel).first().evaluate((el) => { const id = el.id; return !!id && !!document.querySelector(`label[for="${id}"]`); }), sel).toBe(true);
    }
  });

  it('fits a phone', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openForm();
    await mapsMade();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-new-mobile.png'), fullPage: true });
  });

  it('suggests pairs to play, and fills the sides from one', async () => {
    await openForm();
    await page.waitForSelector('#suggest:not([hidden])');
    const items = (await page.locator('#suggestions li').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
    expect(items[0]).toBe('GPT-5.5 v Claude Sonnet 5.5 form 1000 v form 1000 Never met · Close on form Use');
    expect(items[1]).toMatch(/^Claude Opus 5\.5 v GPT-5\.5 rated 1080 v form 1010 Close on form · Met 2 times: 1-1 Use$/);
    await page.locator('#add-faction').click();
    await page.getByRole('button', { name: 'Use GPT-5.5 v Claude Sonnet 5.5' }).click();
    expect(await page.locator('fieldset.faction').count()).toBe(2);
    expect(await faction(1).locator('[data-f="pick"]').inputValue()).toBe('openai/gpt-5.5');
    expect(await faction(2).locator('[data-f="pick"]').inputValue()).toBe('anthropic/claude-sonnet-5.5');
    await mapsMade();
    await page.locator('#start').click();
    await page.waitForSelector('#done:not([hidden])');
    // The match has started: the suggestions belong to the form, so they go with it.
    expect(await page.locator('#suggest').isHidden()).toBe(true);
    expect(api.posts[0]).toMatchObject({ map: expect.stringMatching(/^random-2p-\d+$/), factions: [{ name: 'GPT-5 5', adapter: 'devbox', model: 'openai/gpt-5.5' }, { name: 'Claude Sonnet 5 5', adapter: 'devbox', model: 'anthropic/claude-sonnet-5.5' }] });
    // None to give: the section stays away.
    api.suggestions = [];
    await openForm();
    await page.waitForTimeout(300);
    expect(await page.locator('#suggest').isHidden()).toBe(true);
    expect(errors).toEqual([]);
  });

  it('sends every match as the admin, and says to sign in when Access has not', async () => {
    await openForm();
    expect(await page.locator('.tabs a[aria-current="page"]').innerText()).toBe('New match');
    await mapsMade();
    await page.locator('#start').click();
    await page.waitForSelector('#done:not([hidden])');
    expect(api.paths).toEqual(['/api/admin/matches']);
    // Not signed in: Access sends the request to its sign-in page, and the form says what to do.
    await openForm();
    await mapsMade();
    api.signedOut = true;
    try {
      await page.locator('#start').click();
      await page.waitForSelector('#errors:not([hidden])');
      expect((await summary()).join(' ')).toMatch(/The match was not started\. Only the admin can do this\. Sign in at \/admin first/);
      expect(api.paths).toHaveLength(1);
    } finally { api.signedOut = false; }
  });

  it('schedules the match instead, at a time it checks first, and it joins the fixtures', async () => {
    await openForm();
    await mapsMade();
    expect(await page.locator('#when-fields').isHidden()).toBe(true);
    expect(await page.locator('#start').innerText()).toBe('Start the match');
    await page.locator('#when-later').check();
    expect(await page.locator('#start').innerText()).toBe('Schedule the match');
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('when-at');
    await page.locator('#start').click();
    expect(await page.locator('#when-at-error').innerText()).toBe('Say when it starts.');
    expect(api.fixturePosts).toEqual([]);
    const when = new Date(Date.now() + 2 * 86_400_000), pad = (n: number) => String(n).padStart(2, '0');
    when.setHours(18, 0, 0, 0);
    await page.locator('#when-at').fill(`${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}T18:00`);
    await page.locator('#start').click();
    await page.waitForSelector('#scheduled:not([hidden])');
    expect(await page.locator('#suggest').isHidden()).toBe(true);
    expect(await page.locator('#scheduled-text').innerText()).toMatch(/^It starts /);
    expect(api.posts).toEqual([]);
    expect(api.fixturePosts).toHaveLength(1);
    expect(api.fixturePosts[0].runAt).toBe(when.getTime());
    expect(api.fixturePosts[0].match).toMatchObject({ map: expect.stringMatching(/^random-2p-\d+$/), factions: [{ adapter: 'devbox', model: 'anthropic/claude-sonnet-5.5' }, { adapter: 'devbox', model: 'anthropic/claude-opus-5.5' }] });
    api.tournaments = [];
    await page.locator('#scheduled a.primary').click();
    await page.waitForSelector('#desk:not([hidden])');
    expect(await page.locator('.day .fx').count()).toBe(1);
  });

  it('logs no errors in either page', () => { expect(errors).toEqual([]); });
});

describe('how it works and the rulebook', () => {
  it('says where the data is: each model\'s clone command, the match list and the replay format', async () => {
    await page.goto(`${api.url}/data`);
    await page.waitForSelector('#repo-rows tr td code');
    const rows = await page.locator('#repo-rows tr').allInnerTexts();
    expect(rows).toHaveLength(api.publicPlayers.length);
    for (const p of api.publicPlayers) expect(rows.join('\n')).toContain(`git clone ${api.url}/git/${p.repo}.git`);
    expect(await page.locator('#repo-rows a').first().getAttribute('href')).toMatch(/^\/models\//);
    // Every kind of line a replay holds is in the table.
    const kinds = await page.locator('.format-table td:first-child').allInnerTexts();
    expect(kinds.sort()).toEqual(['cmd', 'debrief', 'design', 'end', 'hash', 'header', 'mem', 'setup', 'style', 'tick', 'wake']);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-data-desktop.png'), fullPage: true });
    // The list could not be had: the page still says where it is.
    api.playersError = 'down';
    await page.reload();
    await expect.poll(() => page.locator('#repo-rows').innerText()).toContain('/api/players');
    api.playersError = null;
    await page.goto(`${api.url}/how`);
    expect(await page.locator('#data a[href="/data"], a[href="/data"]').count()).toBeGreaterThan(0);
  });

  it('shows what a model gets, the parts from the game\'s settings and the example miner\'s code', async () => {
    await page.goto(`${api.url}/how`);
    await page.waitForSelector('#part-tiles .part');
    expect(await page.locator('#top nav a[aria-current="page"]').innerText()).toBe('How it works');
    expect(await page.locator('.kit h3').allInnerTexts()).toEqual(expect.arrayContaining(['Dev box', 'Wake-ups', 'Open radio', 'Practice']));
    expect(await page.locator('#part-tiles .part h3').allInnerTexts()).toEqual(PART_NAMES.map((n) => (n === 'cpu' ? 'CPU' : n.charAt(0).toUpperCase() + n.slice(1))));
    expect(await page.locator('#part-tiles .part').first().locator('.levels li').allInnerTexts()).toEqual(['L1\na step per 3 ticks\n10 ore', 'L2\na step per 2 ticks\n25 ore', 'L3\na step a tick\n45 ore\n+ 20 crystal']);
    // Every icon on the page is a picture the build drew.
    await expect.poll(() => page.evaluate(() => [...document.images].filter((i) => i.src.includes('/icons/')).every((i) => i.complete && i.naturalWidth > 0))).toBe(true);
    expect(await page.locator('img.icon').count()).toBe(4 + 10 + 10);
    expect(await page.locator('[data-n="cap"]').innerText()).toBe(RULES.tickCap.toLocaleString('en-US'));
    await expect.poll(() => page.locator('#example-code').innerText()).toContain('export function tick(): void'); // shown, not folded away
    // The mining comes first; the radio signing and the movement helpers are folded below it, so the whole file is there.
    expect(await page.locator('#example-code').innerText()).not.toContain('const KEY');
    expect(await page.locator('#example-code').innerText()).toMatch(/^\/\/ Miner:/);
    expect(await page.locator('#example-radio-fold').getAttribute('open')).toBeNull();
    expect(await page.locator('#example-radio').textContent()).toContain('function verify(');
    expect(await page.locator('#example-helpers').textContent()).toContain('function go(');
    expect(await page.locator('#example-code .hl-keyword').allInnerTexts()).toEqual(expect.arrayContaining(['export', 'function', 'const']));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-how-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: join(root, 'out/app-how-mobile.png'), fullPage: true });
    expect(errors).toEqual([]);
  });

  it('prints the rulebook word for word, with its sections and the bot API as code', async () => {
    await page.goto(`${api.url}/rules`);
    await page.waitForSelector('#rulebook h2');
    expect(await page.locator('#rulebook h2').allInnerTexts()).toEqual(expect.arrayContaining(['The world', 'Bots', 'Radio', 'Programs', 'Tests', 'Looks', 'Your turn', 'Practice matches']));
    // A link to every section, each heading its anchor.
    const heads = await page.locator('#rulebook h2').allInnerTexts();
    expect(await page.locator('#toc a').allInnerTexts()).toEqual(heads);
    expect(await page.locator('#toc a', { hasText: 'Sight and contact' }).getAttribute('href')).toBe('#sight-and-contact');
    expect(await page.locator('#rulebook h2#sight-and-contact').count()).toBe(1);
    await page.locator('#toc a', { hasText: 'Programs' }).click();
    await expect.poll(() => page.locator('#programs').evaluate((h) => Math.round(h.getBoundingClientRect().top))).toBeLessThan(120);
    expect(await page.locator('#toc').evaluate((t) => Math.round(t.getBoundingClientRect().top))).toBe(0); // held at the top on a wide screen
    expect(await page.locator('#rulebook pre', { hasText: 'selfId(): i32' }).count()).toBe(1);
    expect(await page.locator('#rulebook pre', { hasText: 'export function run(): void' }).count()).toBe(1);
    expect(await page.locator('#rulebook').innerText()).toContain('The last faction with a base standing wins.');
    await page.setViewportSize({ width: 390, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  });
});
