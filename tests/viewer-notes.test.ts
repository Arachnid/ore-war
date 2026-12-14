// Commentary notes in the built viewer, in a real browser: loading, the timeline row, choosing a note,
// refusing a file that is for another replay or is not sound, and showing a model's text as text.
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { PNG } from 'pngjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { replayDigest, type NotesFile } from '../src/commentary/notes';
import { parseReplay } from '../src/replay/reader';
import { copyViewerDist } from './viewer-build';

const root = join(__dirname, '..');
let server: Server, files: Server, browser: Browser, page: Page, url: string, notesUrl: string;
const errors: string[] = [];
/** The notes files the second server hands out, by name. */
const served: Record<string, string> = {};
let good: NotesFile, bot: { id: number; x: number; y: number }, other: { id: number; x: number; y: number };

const HOSTILE_TITLE = '<img src=x onerror="window.__pwned=1">';
const HOSTILE_TEXT = '<script>window.__pwned=2</script><b onmouseover="window.__pwned=3">bold</b>';

beforeAll(async () => {
  const out = mkdtempSync(join(tmpdir(), 'arena-notes-'));
  expect(await main(['run', join(root, 'examples/scripted.json'), '--out', out, '--ticks', '600'], () => {})).toBe(0);
  const bytes = readFileSync(join(out, 'match-1.replay.gz')), replay = parseReplay(bytes);
  const unitAt = (frame: number, skip = -1) => { const r = replay.ticks[frame].units.find((u) => u[1] === 0 && u[0] !== skip)!; return { id: r[0], x: r[3], y: r[4] }; };
  bot = unitAt(300);
  other = unitAt(450, bot.id);
  good = {
    version: 1, replay: await replayDigest(bytes), author: 'hand', summary: 'A scripted four-way match, annotated for the tests.',
    notes: [
      { id: 1, tick: 100, endTick: 200, kind: 'economy', title: 'The opening', text: 'Everyone builds and digs.', factions: [0, 1], confidence: 'inferred' },
      { id: 2, tick: 300, kind: 'tactic', title: 'One to watch', text: 'This bot is where the note says it is.', units: [bot.id], cells: [{ x: bot.x + 1, y: bot.y }, { x: bot.x + 2, y: bot.y }],
        evidence: [`tick 300: unit #${bot.id} at ${bot.x}, ${bot.y}`, `ticks 100-200: #${bot.id} and #999999 (t450)`, 'a second thing it rests on'], confidence: 'seen' },
      { id: 3, tick: 450, endTick: 460, kind: 'combat', title: 'Two at once', text: 'A note about two units.', units: [other.id, 999_999], confidence: 'guess' },
      { id: 4, tick: 500, kind: 'other', title: HOSTILE_TITLE, text: HOSTILE_TEXT, evidence: [HOSTILE_TITLE] },
    ],
  };
  served['good.json'] = JSON.stringify(good);
  served['opus.json'] = JSON.stringify({ ...good, author: 'anthropic/claude-opus-5.5' });
  served['hostile.json'] = JSON.stringify({ ...good, author: HOSTILE_TITLE, summary: HOSTILE_TEXT });
  served['wrong.json'] = JSON.stringify({ ...good, replay: 'ab'.repeat(32) });
  served['broken.json'] = JSON.stringify({ ...good, version: 3, notes: [{ ...good.notes[0], kind: HOSTILE_TITLE }, { ...good.notes[1], title: 't'.repeat(81) }] });
  served['shots.json'] = JSON.stringify({ version: 1, replay: good.replay, author: 'hand', title: 'A cut', shots: [] });

  // A build of its own, in a folder of its own: the other viewer tests each rebuild viewer/dist while they run.
  const dist = mkdtempSync(join(tmpdir(), 'arena-notes-dist-'));
  copyViewerDist(dist);
  const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm' };
  server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0], file = path === '/replay.gz' ? join(out, 'match-1.replay.gz') : join(dist, normalize(path === '/' ? '/index.html' : path));
    if (!file.startsWith(out) && !file.startsWith(dist + sep) || !existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  // Notes come from somewhere else than the viewer does, as they would from a store of matches.
  files = createServer((req, res) => {
    const body = served[(req.url ?? '').slice(1)];
    res.writeHead(body ? 200 : 404, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    res.end(body ?? 'not found');
  });
  await new Promise<void>((ok) => files.listen(0, '127.0.0.1', ok));
  notesUrl = `http://127.0.0.1:${(files.address() as AddressInfo).port}/`;
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
}, 120_000);

afterAll(async () => { await browser?.close(); server?.close(); files?.close(); });

/** Open the viewer, with a notes file from the second server if one is named, and wait until it has been dealt with. */
async function open(notes?: string, more = ''): Promise<void> {
  await page.goto(url + (notes ? `?notes=${encodeURIComponent(notesUrl + notes)}${more}` : ''));
  await page.waitForFunction(() => (window as any).__arena?.ready === true);
  if (notes) await page.waitForFunction(() => ['loaded', 'refused'].includes((window as any).__arena.notes.status));
}
const arena = <T>(f: string): Promise<T> => page.evaluate(`(() => { const a = window.__arena; return ${f}; })()`) as Promise<T>;
/** Drop a file on the page, as a person dragging it from a folder would. */
/** Wait until the map has drawn a whole frame: the notes panel and marks follow the page on its next frame. */
const frame = () => page.evaluate(() => new Promise<void>((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok()))));

async function drop(name: string, text: string): Promise<void> {
  await page.evaluate(({ name, text }) => {
    const data = new DataTransfer();
    data.items.add(new File([text], name, { type: 'application/json' }));
    document.body.dispatchEvent(new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
  }, { name, text });
}

describe('viewer: notes', () => {
  it('shows nothing of notes until there are some', async () => {
    await open();
    expect(await arena('a.notes.status')).toBe('none');
    for (const id of ['#notes', '#notes-toggle', '#note-marks', '#notes-msg']) expect(await page.locator(id).isHidden()).toBe(true);
    await page.locator('#tl-filter').click();
    await frame();
    expect(await page.locator('#tl-menu .notes-filter').isHidden()).toBe(true);
    await page.keyboard.press('n');
    expect(await page.locator('#notes').isHidden()).toBe(true);
  });

  it('loads notes from ?notes=<url> and lists them with the summary', async () => {
    await open('good.json');
    expect(await arena('a.notes.status')).toBe('loaded');
    expect(await arena('a.controller.notes.file')).toEqual(good);
    const panel = page.locator('#notes');
    expect(await panel.isVisible()).toBe(true);
    expect(await panel.locator('.by').innerText()).toBe('by hand');
    expect(await panel.locator('.summary').innerText()).toBe(good.summary);
    expect(await panel.locator('.note').count()).toBe(4);
    const second = panel.locator('.note[data-note="2"]');
    expect(await second.locator('.t').innerText()).toBe('0:30'); // match time, not ticks
    expect(await second.locator('.kind').innerText()).toBe('tactic');
    expect(await second.locator('.confidence').innerText()).toBe('seen');
    expect(await second.locator('.title').innerText()).toBe('One to watch');
    expect(await second.locator('.text').innerText()).toBe('This bot is where the note says it is.');
    // Evidence in match time and by spectator names; the line as written in its tooltip, and the file untouched.
    const name = await arena<string>(`a.model.botName(${bot.id})`);
    expect(await second.locator('.evidence li').allInnerTexts()).toEqual([`0:30: ${name} at ${bot.x}, ${bot.y}`, `0:10–0:20: ${name} and #999999 (0:45)`, 'a second thing it rests on']);
    expect(await second.locator('.evidence li').first().getAttribute('title')).toBe(good.notes[1].evidence![0]);
    // The unit by its spectator name, its id in the tooltip.
    expect(await second.locator(`[data-unit="${bot.id}"]`).innerText()).toMatch(/^(Miner|Fighter|Tug|Scout) [A-Z]/);
    expect(await second.locator(`[data-unit="${bot.id}"]`).getAttribute('title')).toContain(`#${bot.id}`);
    expect(await second.locator('.about').innerText()).toContain(`at ${bot.x + 1},${bot.y} · ${bot.x + 2},${bot.y}`);
    const first = panel.locator('.note[data-note="1"]');
    expect(await first.locator('.t').innerText()).toBe('0:10–0:20');
    expect(await first.locator('.about').innerText()).toMatch(/red\s*blue/);
    // the panel opens and closes by its button, its cross and the n key, through the controller
    await page.locator('#notes .close').click();
    await frame();
    await panel.waitFor({ state: 'hidden' });
    expect(await arena('a.controller.notes.open')).toBe(false);
    await page.locator('#notes-toggle').click();
    await frame();
    await panel.waitFor({ state: 'visible' });
    // the panel is redrawn with the next frame of the map, which on a slow machine is not at once
    await page.keyboard.press('n');
    await panel.waitFor({ state: 'hidden' });
    await page.keyboard.press('n');
    await panel.waitFor({ state: 'visible' });
  });

  it('marks notes on a row of the timeline, which the filter hides', async () => {
    const row = page.locator('#note-marks');
    expect(await row.isVisible()).toBe(true);
    expect(await row.locator('button').count()).toBe(4);
    // each mark is where the scrub bar has its tick; a note over a range is a stretch
    const where = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('#note-marks button')].map((b) => ({ id: Number(b.dataset.note), left: b.offsetLeft, width: b.offsetWidth, kind: b.dataset.kind })));
    const width = await page.locator('#timeline').evaluate((el) => el.clientWidth);
    const x = (tick: number) => 8 + (tick / 599) * (width - 16);
    expect(where.map((w) => w.kind)).toEqual(['economy', 'tactic', 'combat', 'other']);
    expect(Math.abs(where[0].left - x(100))).toBeLessThanOrEqual(1); // offsets are whole pixels
    expect(Math.abs(where[0].left + where[0].width - x(200))).toBeLessThanOrEqual(1); // offsets are whole pixels
    expect(Math.abs(where[1].left + 2 - x(300))).toBeLessThanOrEqual(1); // offsets are whole pixels
    expect(where[1].width).toBe(4);
    expect(await row.locator('button[data-note="1"]').getAttribute('title')).toBe('0:10–0:20 · economy · The opening');
    // the events' own rows are as they were
    const marks = () => page.locator('#marks').evaluate((c) => Number((c as HTMLCanvasElement).dataset.marks));
    const all = await marks();
    expect(all).toBeGreaterThan(0);

    await page.locator('#tl-filter').click();
    await frame();
    const box = page.locator('#tl-menu input[data-notes]');
    expect(await box.isChecked()).toBe(true);
    await box.uncheck();
    await row.waitFor({ state: 'hidden' }); // at the next frame drawn
    expect(await arena('a.controller.notes.marks')).toBe(false);
    expect(await marks()).toBe(all);
    // filtering events leaves the notes' box alone, and the other way about
    await page.locator('#tl-menu input[data-kind=wake]').uncheck();
    expect(await box.isChecked()).toBe(false);
    expect(await arena('a.controller.state.timeline.hideKinds')).toEqual(['wake']);
    await page.locator('#tl-menu input[data-kind=wake]').check();
    await box.check();
    await row.waitFor({ state: 'visible' });
    expect(await marks()).toBe(all);
    expect(await page.locator('#tl-menu input:not(:checked)').count()).toBe(0);
    await page.locator('#tl-filter').click();
    await frame();
    // a script can do the same
    await arena('a.controller.setNoteMarks(false)');
    await row.waitFor({ state: 'hidden' });
    await arena('a.controller.setNoteMarks(true)');
    await row.waitFor({ state: 'visible' });
  });

  it('choosing a note goes to its tick and marks its units and cells on the map', async () => {
    await arena('a.controller.play()');
    await page.locator('#notes .note[data-note="2"] .head').click();
    await frame();
    expect(await arena('a.controller.state.tick')).toBe(300);
    expect(await arena('a.controller.state.playing')).toBe(false);
    expect(await arena('a.controller.notes.chosen')).toEqual([2]);
    expect(await arena('a.controller.state.selected')).toBe(bot.id);
    await page.waitForFunction(() => (window as any).__arena.notes.highlighted().notes.length === 1);
    expect(await arena('a.notes.highlighted()')).toEqual({ notes: [2], units: [bot.id], cells: good.notes[1].cells });
    // the view has moved to what the note points at: it is in the middle of the map that the panel leaves showing
    // (as close as the room between the notes and the unit drawer lets it fit the note's cells, with a margin)
    expect((await arena<{ zoom: number }>('a.controller.state.camera')).zoom).toBeGreaterThanOrEqual(1.25);
    const mid = await arena<{ x: number; y: number }>(`a.scene.screenOf(${bot.x + 1}, ${bot.y})`);
    // (and that the unit panel, a drawer over the right of the map, leaves)
    const stage = (await page.locator('#stage').boundingBox())!, panel = (await page.locator('#notes').boundingBox())!, drawer = (await page.locator('#panel').boundingBox())!;
    expect(mid.x).toBeCloseTo((panel.width + drawer.x) / 2, 0);
    expect(mid.y).toBeCloseTo(stage.y + stage.height / 2, 0);
    expect(await page.locator('#notes .note.chosen').getAttribute('data-note')).toBe('2');
    expect(await page.locator('#note-marks button.chosen').getAttribute('data-note')).toBe('2');
    expect(await page.locator('#notes .clear').isVisible()).toBe(true);
    // and the marks are on the map: the highlight's colour along the edge of a marked cell, gone when nothing is chosen
    const cell = await arena<{ x: number; y: number }>(`a.scene.screenOf(${bot.x + 2}, ${bot.y})`), next = await arena<{ x: number }>(`a.scene.screenOf(${bot.x + 3}, ${bot.y})`);
    const yellow = async () => {
      const png = PNG.sync.read(await page.screenshot({ clip: { x: Math.round(cell.x), y: Math.round(cell.y), width: Math.round(next.x - cell.x), height: 1 } }));
      let n = 0;
      for (let i = 0; i < png.data.length; i += 4) if (png.data[i] > 200 && png.data[i + 1] > 160 && png.data[i + 2] < 130) n++;
      return n;
    };
    expect(await yellow()).toBeGreaterThan(0);
    mkdirSync(join(root, 'out'), { recursive: true });
    await page.screenshot({ path: join(root, 'out/viewer-notes.png') });
    await arena('a.controller.chooseNotes([])');
    await page.waitForFunction(() => (window as any).__arena.notes.highlighted().notes.length === 0);
    expect(await yellow()).toBe(0);
    await arena('a.controller.chooseNotes([2])');

    // a mark on the timeline chooses its note too; a unit that is not on the map is not marked
    await page.locator('#notes .close').click();
    await frame();
    await page.locator('#note-marks button[data-note="3"]').click();
    await frame();
    expect(await arena('a.controller.state.tick')).toBe(450);
    expect(await arena('a.controller.notes')).toMatchObject({ chosen: [3], open: true });
    await page.waitForFunction(() => (window as any).__arena.notes.highlighted().notes[0] === 3);
    expect(await arena('a.notes.highlighted()')).toEqual({ notes: [3], units: [other.id], cells: [] });
    expect(await arena('a.controller.state.selected')).toBe(bot.id); // two units: the selection is left alone

    // a note with nothing to point at moves time and leaves the view where it was
    const before = await arena('a.controller.state.camera');
    await arena('a.notes.choose(1)');
    expect(await arena('a.controller.state.tick')).toBe(100);
    expect(await arena('a.controller.state.camera')).toEqual(before);
    await arena('a.notes.choose(77)');
    expect(await arena('a.controller.notes.chosen')).toEqual([1]);

    // several at once, by script (as a shot would), and none
    await arena('a.controller.chooseNotes([3, 2, 2, 50])');
    expect(await arena('a.controller.notes.chosen')).toEqual([3, 2]);
    await arena('a.controller.goTo(300)');
    // Wait for a frame drawn at tick 300: one still showing tick 100, before the bot was built, also has both notes.
    await page.waitForFunction((id) => { const h = (window as any).__arena.notes.highlighted(); return h.notes.length === 2 && h.units.includes(id); }, bot.id);
    expect(await arena<{ units: number[] }>('a.notes.highlighted()').then((h) => h.units)).toContain(bot.id);
    expect(await page.locator('#notes .note.chosen').count()).toBe(2);
    await page.locator('#notes .clear').click();
    await frame();
    expect(await arena('a.controller.notes.chosen')).toEqual([]);
    await page.waitForFunction(() => (window as any).__arena.notes.highlighted().notes.length === 0);
    expect(await page.locator('#notes .note.chosen').count()).toBe(0);
    // a unit named in a note can be selected from it
    await page.locator(`#notes .note[data-note="3"] button[data-unit="${other.id}"]`).click();
    await frame();
    expect(await arena('a.controller.state.selected')).toBe(other.id);
  });

  it('shows as current the notes whose ticks cover the tick shown', async () => {
    const current = () => page.locator('#notes .note.current').evaluateAll((els) => els.map((e) => Number((e as HTMLElement).dataset.note)));
    for (const [tick, ids] of [[99, []], [100, [1]], [150, [1]], [200, [1]], [201, []], [300, [2]], [301, []], [455, [3]], [500, [4]]] as [number, number[]][]) {
      await arena(`a.controller.goTo(${tick})`);
      await page.waitForFunction((want) => [...document.querySelectorAll('#notes .note.current')].map((e) => (e as HTMLElement).dataset.note).join() === want, ids.join());
      expect(await current()).toEqual(ids);
      expect(await arena<{ id: number }[]>('a.notes.current()').then((l) => l.map((n) => n.id))).toEqual(ids);
    }
    await arena('a.controller.goTo(455)');
    await page.waitForSelector('#note-marks button.current[data-note="3"]');
    expect(await page.locator('#notes .note[data-note="3"]').getAttribute('aria-current')).toBe('true');
    expect(await page.locator('#notes .note[data-note="3"] .now').isVisible()).toBe(true);
    expect(await page.locator('#notes .note[data-note="2"] .now').isHidden()).toBe(true);
  });

  it('in the small viewer, marks no rings on the map for a chosen note', async () => {
    await open('good.json', '&frame=small');
    await arena('a.notes.choose(2)');
    await frame();
    expect(await arena('a.notes.highlighted()')).toEqual({ notes: [], units: [], cells: [] });
    await open('good.json'); // full screen: as before
    await arena('a.notes.choose(2)');
    await frame();
    expect(await arena('a.notes.highlighted().notes')).toEqual([2]);
  });

  it('refuses notes written for another replay, and says so', async () => {
    await open('wrong.json');
    expect(await arena('a.notes.status')).toBe('refused');
    expect(await arena('a.controller.notes.file')).toBeNull();
    const msg = page.locator('#notes-msg');
    expect(await msg.isVisible()).toBe(true);
    expect(await msg.innerText()).toMatch(/for a different replay/);
    expect(await msg.innerText()).toContain('abababababababab…');
    expect(await msg.innerText()).toContain(good.replay.slice(0, 16));
    for (const id of ['#notes', '#notes-toggle', '#note-marks']) expect(await page.locator(id).isHidden()).toBe(true);
    await msg.locator('button').click();
    await frame();
    expect(await msg.isHidden()).toBe(true);
  });

  it('refuses a file that is not sound with a line for each fault, and one that cannot be fetched', async () => {
    await open('broken.json');
    expect(await arena('a.notes.status')).toBe('refused');
    const lines = await page.locator('#notes-msg div').allInnerTexts();
    expect(lines[0]).toBe('That notes file was refused.');
    expect(lines).toContain('version must be 1 (it is 3)');
    expect(lines.some((l) => l.startsWith('notes[0] (id 1): kind must be one of') && l.includes('<img src=x'))).toBe(true);
    expect(lines).toContain('notes[1] (id 2): title is 81 characters; at most 80 are allowed');
    // what the file said is quoted as text
    expect(await page.locator('#notes-msg img').count()).toBe(0);
    expect(await arena('a.controller.notes.file')).toBeNull();
    expect(await arena<string[]>('a.notes.refusal')).toHaveLength(4);

    await open('missing.json');
    expect(await page.locator('#notes-msg').innerText()).toMatch(/could not be fetched[\s\S]*404/);
    expect(await arena('a.notes.take("{ not json")')).toBe(false);
    expect(await page.locator('#notes-msg').innerText()).toMatch(/must be JSON/);
    expect(await arena('a.notes.take(" ".repeat(4000001))')).toBe(false);
    expect(await page.locator('#notes-msg').innerText()).toMatch(/too big/);
  });

  it('takes a notes file dropped on the page, and keeps it when a later one is refused', async () => {
    await open();
    await drop('match-1.notes.json', served['good.json']);
    await page.waitForFunction(() => (window as any).__arena.notes.status === 'loaded');
    await frame();
    expect(await page.locator('#notes .note').count()).toBe(4);
    expect(await page.locator('#note-marks button').count()).toBe(4);
    await arena('a.notes.choose(2)');
    // a file for another replay: refused, and the notes already there stay
    await drop('other.notes.json', served['wrong.json']);
    await page.waitForFunction(() => (window as any).__arena.notes.status === 'refused');
    await frame();
    expect(await page.locator('#notes-msg').innerText()).toMatch(/for a different replay/);
    expect(await page.locator('#notes .note').count()).toBe(4);
    expect(await arena('a.controller.notes.chosen')).toEqual([2]);
    // a shots file is not this feature's to read or to complain about
    await page.locator('#notes-msg button').click();
    await frame();
    await drop('match-1.shots.json', served['shots.json']);
    await page.waitForTimeout(200);
    expect(await page.locator('#notes-msg').isHidden()).toBe(true);
    expect(await page.locator('#notes .note').count()).toBe(4);
    // a good one replaces what was there, and the refusal goes
    await drop('other.notes.json', served['wrong.json']);
    await page.waitForFunction(() => (window as any).__arena.notes.status === 'refused');
    await frame();
    await drop('again.notes.json', JSON.stringify({ ...good, extra: 1, notes: [good.notes[2], good.notes[0]] }));
    await page.waitForFunction(() => (window as any).__arena.notes.status === 'loaded');
    await frame();
    expect(await page.locator('#notes-msg').isHidden()).toBe(true);
    expect(await page.locator('#notes .note').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.note))).toEqual(['1', '3']);
    expect(await arena('a.controller.notes.chosen')).toEqual([]);
    // what the validator put right is told
    expect(await page.locator('#notes .fixed summary').innerText()).toBe('2 things in the file were put right');
    expect(await page.locator('#notes .fixed li').count()).toBe(2);
    // and a script can take the notes away
    await arena('a.controller.useNotes(null)');
    for (const id of ['#notes', '#notes-toggle', '#note-marks']) await page.locator(id).waitFor({ state: 'hidden' });
    expect(await page.locator('#timeline').evaluate((el) => el.classList.contains('with-notes'))).toBe(false);
  });

  it('names a model author by its label', async () => {
    await open('opus.json');
    expect(await page.locator('#notes .by').innerText()).toBe('by Claude Opus 5.5');
  });

  it('shows HTML in a note as the text it is, and runs none of it', async () => {
    await open('hostile.json');
    expect(await arena('a.notes.status')).toBe('loaded');
    const note = page.locator('#notes .note[data-note="4"]');
    expect(await note.locator('.title').innerText()).toBe(HOSTILE_TITLE);
    expect(await note.locator('.text').innerText()).toBe(HOSTILE_TEXT);
    expect(await note.locator('.evidence li').innerText()).toBe(HOSTILE_TITLE);
    expect(await page.locator('#notes .summary').innerText()).toBe(HOSTILE_TEXT);
    expect(await page.locator('#notes .by').innerText()).toBe(`by ${HOSTILE_TITLE}`);
    expect(await page.locator('#note-marks button[data-note="4"]').getAttribute('title')).toBe(`0:50 · other · ${HOSTILE_TITLE}`);
    // choosing it, hovering it and its mark: still nothing made of it
    await note.locator('.head').click();
    await frame();
    await note.locator('.text').hover();
    await page.locator('#note-marks button[data-note="4"]').hover();
    await page.waitForTimeout(300);
    expect(await page.locator('#notes img, #notes script, #notes b, #note-marks img, #notes-msg img, #notes [onmouseover], #notes [onerror]').count()).toBe(0);
    expect(await page.locator('img[src="x"]').count()).toBe(0);
    expect(await page.evaluate(() => (window as any).__pwned)).toBeUndefined();
  });

  it('on a phone, opens with the notes closed and the map in view, and keeps one drawer open at a time', async () => {
    for (const viewport of [{ width: 390, height: 664 }, { width: 750, height: 342 }]) { // an iPhone 13's stage, upright and on its side
      await page.setViewportSize(viewport);
      await open('good.json', '&t=300');
      expect(await arena('a.notes.status')).toBe('loaded');
      await frame();
      expect(await page.locator('#notes').isHidden(), `${viewport.width}`).toBe(true);
      expect(await arena('a.controller.notes.open')).toBe(false);
      const notesButton = page.locator('#notes-toggle'), feed = page.locator('#feed-toggle'), radio = page.locator('#radio-toggle');
      await notesButton.click();
      await page.locator('#notes').waitFor({ state: 'visible' });
      await feed.click();
      await page.locator('#notes').waitFor({ state: 'hidden' });
      expect(await page.locator('#feed').isVisible()).toBe(true);
      await page.locator('#agents-toggle').click();
      await page.locator('#agents').waitFor({ state: 'visible' });
      await page.locator('#feed').waitFor({ state: 'hidden' });
      expect(await feed.getAttribute('aria-pressed')).toBe('false');
      await notesButton.click();
      await page.locator('#notes').waitFor({ state: 'visible' });
      expect(await arena('a.controller.agent.open')).toBe(false);
      await radio.click();
      await page.locator('#radio').waitFor({ state: 'visible' });
      expect(await arena('a.controller.notes.open')).toBe(false);
    }
    // On a wider screen the notes open with their file, beside the feed, as before.
    await page.setViewportSize({ width: 1280, height: 800 });
    await open('good.json');
    expect(await page.locator('#notes').isVisible()).toBe(true);
    await page.locator('#feed-toggle').click();
    await page.locator('#feed').waitFor({ state: 'visible' });
    expect(await page.locator('#notes').isVisible()).toBe(true);
  });

  it('logged no errors', () => { expect(errors).toEqual([]); });
});
