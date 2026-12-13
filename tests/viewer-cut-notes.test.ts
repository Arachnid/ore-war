// A cut and a notes file together, in the built viewer in a real browser: the notes a shot names are marked on the
// map and listed on a card over the caption while that shot is on, and no longer; ids the notes file lacks are
// left out with one warning; a recording shows the marks and the card and nothing else of the notes, and has each
// faction's view ready when a shot cuts to it; and a dropped shots file starts the director, a dropped notes file
// goes to the notes view, and neither complains about the other's.
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { replayDigest, type NotesFile } from '../src/commentary/notes';
import { Director, type ShotsFile } from '../src/commentary/shots';
import { parseReplay } from '../src/replay/reader';
import { copyViewerDist } from './viewer-build';

const root = join(__dirname, '..');
let server: http.Server, browser: Browser, page: Page, url: string;
const errors: string[] = [], warnings: string[] = [];
const served = new Map<string, string>(); // what the server gives at /files/<name>
const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
/** A title that would do harm if the page took it as HTML. */
const HOSTILE = '<img src=x onerror="window.__pwned=1"><b>b</b><script>__pwned=2</script>';
let notes: NotesFile, cut: ShotsFile, second: ShotsFile, bot: { id: number; x: number; y: number };
/** The notes each shot of `cut` should show, in the order the shot names them: ids the notes file has, once each. */
const SHOWN = [[2], [], [3, 1], [1], []];

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arena-cut-notes-')), dist = join(dir, 'dist');
  expect(await main(['run', join(root, 'examples/scripted.json'), '--out', dir, '--ticks', '600'], () => {})).toBe(0);
  const bytes = readFileSync(join(dir, 'match-1.replay.gz')), replay = parseReplay(bytes), digest = await replayDigest(bytes);
  const r = replay.ticks[300].units.find((u) => u[1] === 0)!;
  bot = { id: r[0], x: r[3], y: r[4] };
  notes = {
    version: 1, replay: digest, author: 'hand', summary: 'Notes for a cut.',
    notes: [
      { id: 1, tick: 100, endTick: 200, kind: 'economy', title: 'The opening', text: 'Everyone builds and digs. This text is not on the card.', cells: [{ x: 3, y: 4 }] },
      { id: 2, tick: 300, kind: 'tactic', title: 'One to watch', text: 'This bot is where the note says it is.', units: [bot.id], cells: [{ x: bot.x + 1, y: bot.y }, { x: bot.x + 2, y: bot.y }] },
      { id: 3, tick: 500, kind: 'deception', title: HOSTILE, text: HOSTILE, cells: [{ x: 6, y: 6 }] },
    ],
  };
  const head = { version: 1 as const, replay: digest, author: 'hand' };
  cut = { ...head, title: 'A cut with notes', shots: [
    { from: 300, to: 300, speed: 0, camera: { follow: bot.id, zoom: 2 }, narration: 'Watch this one.', notes: [2, 77, 2] },
    { from: 100, to: 139, speed: 40, camera: { fit: 'map' }, narration: 'Nothing to point at here.' },
    { from: 500, to: 500, speed: 0, camera: { fit: 'map' }, view: 1, narration: 'As blue knew it,\nover two lines of caption.', notes: [3, 88, 1] },
    { from: 200, to: 399, speed: 200, camera: { fit: 'map' }, view: 0, narration: 'Fast, as red knew it.', notes: [1] },
    { from: 420, to: 420, speed: 0, camera: { fit: 'map' }, view: 2, narration: 'And a third pair of eyes.', notes: [77] },
  ] };
  second = { ...head, title: '', shots: [{ from: 100, to: 100, speed: 0, holdMs: 15_000, camera: { fit: 'map' }, narration: 'The second cut.', notes: [1, 3] }] };
  served.set('notes.json', JSON.stringify(notes));
  served.set('notes-wrong.json', JSON.stringify({ ...notes, replay: 'ab'.repeat(32) }));
  served.set('cut.json', JSON.stringify(cut));

  // Built into a folder of its own, and without Vite's lock on the project: other viewer tests build at the same time.
  copyViewerDist(dist);
  server = http.createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (path === '/replay.gz') { res.writeHead(200); res.end(bytes); return; }
    const name = /^\/files\/(.+)$/.exec(path)?.[1];
    if (name && served.has(name)) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(served.get(name)); return; }
    const file = resolve(dist, '.' + (path === '/' ? '/index.html' : path));
    if (!file.startsWith(dist + sep) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  browser = await chromium.launch();
  page = await fresh();
}, 120_000);

afterAll(async () => { await browser?.close(); server?.close(); });

/** A page whose errors and warnings are kept. */
async function fresh(): Promise<Page> {
  const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); else if (m.type() === 'warning') warnings.push(m.text()); });
  p.on('pageerror', (e) => errors.push(String(e)));
  return p;
}
const arena = <T>(f: string): Promise<T> => page.evaluate(`(() => { const a = window.__arena, d = a.director, c = a.controller; return ${f}; })()`) as Promise<T>;
const until = (f: string, timeout = 20_000) => page.waitForFunction(`(() => { const a = window.__arena, d = a && a.director, c = a && a.controller; return a && (${f}); })()`, undefined, { timeout });
/** Open the viewer and wait until the cut and the notes it was asked for have been dealt with. */
async function open(query: string): Promise<void> {
  await page.goto(`${url}?${query}`);
  await page.waitForFunction(() => (window as any).__arena?.director !== undefined, undefined, { timeout: 30_000 });
  if (/notes=/.test(query)) await until('a.notes.status === "loaded" || a.notes.status === "refused"');
}
/** Let a few frames be drawn. */
const frames = () => page.evaluate(() => new Promise<void>((ok) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => ok())))));
/** Go to the start of a shot of the cut, paused or playing as it was. */
const go = async (shot: number) => { await arena(`d.director.seek(${shot})`); await frames(); };
/** The card as the page has it: null when it is not showing. */
const card = () => page.evaluate(() => {
  const el = document.getElementById('cut-notes');
  return !el || el.hidden || getComputedStyle(el).display === 'none' ? null
    : [...el.children].map((row) => ({ id: Number((row as HTMLElement).dataset.note), kind: row.querySelector('.kind')!.textContent, title: row.querySelector('.title')!.textContent }));
});
const row = (id: number) => { const n = notes.notes.find((x) => x.id === id)!; return { id, kind: n.kind, title: n.title }; };
/** Drop a file on the page, as a person dragging it from a folder would. */
async function drop(name: string, text: string): Promise<void> {
  await page.evaluate(({ name, text }) => {
    const data = new DataTransfer();
    data.items.add(new File([text], name, { type: 'application/json' }));
    document.body.dispatchEvent(new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
  }, { name, text });
}
const count = (selector: string) => page.locator(selector).count();

describe('viewer: a cut with notes', () => {
  it('shows the notes a shot names, on the map and on a card over the caption, and clears them when the shot is over', async () => {
    await open('shots=files/cut.json&notes=files/notes.json');
    // On the title card: no shot is on, so no notes.
    expect(await arena('d.director.state.phase')).toBe('title');
    expect(await card()).toBeNull();
    expect(await arena('c.notes.chosen')).toEqual([]);

    // Shot 1 names note 2 (twice) and a note there is not.
    await go(0);
    expect(await card()).toEqual([row(2)]);
    expect(await arena('c.notes.chosen')).toEqual([2]);
    expect(await arena('a.notes.highlighted()')).toEqual({ notes: [2], units: [bot.id], cells: notes.notes[1].cells });
    expect(await page.locator('#cut-notes [data-note="2"]').getAttribute('data-kind')).toBe('tactic');
    // The card is just above the caption, and neither is over the other.
    const above = async () => {
      const c = (await page.locator('#cut-notes').boundingBox())!, cap = (await page.locator('#cut-caption').boundingBox())!;
      expect(cap.y - (c.y + c.height)).toBeGreaterThanOrEqual(4);
      expect(cap.y - (c.y + c.height)).toBeLessThanOrEqual(10);
      expect(Math.abs(c.x + c.width / 2 - (cap.x + cap.width / 2))).toBeLessThan(2);
    };
    await above();
    // Only the kind and the title: not the note's text.
    expect(await page.locator('#cut-notes').innerText()).not.toContain('where the note says');

    // Shot 2 names none: the marks and the card go.
    await go(1);
    expect(await card()).toBeNull();
    expect(await arena('c.notes.chosen')).toEqual([]);
    expect(await arena('a.notes.highlighted()')).toEqual({ notes: [], units: [], cells: [] });

    // Shot 3 names two (and another there is not), in its own order; its caption is two lines tall.
    await go(2);
    expect(await card()).toEqual([row(3), row(1)]);
    expect(await arena('c.notes.chosen')).toEqual([3, 1]);
    expect((await arena<{ notes: number[]; cells: unknown[] }>('a.notes.highlighted()'))).toMatchObject({ notes: [3, 1], cells: [{ x: 6, y: 6 }, { x: 3, y: 4 }] });
    await above();

    // Played, not sought: the notes come and go with the shots.
    const at = new Director(cut);
    await arena(`(d.director.seekMs(${at.starts[1] - 300}), d.director.play())`);
    await until('d.director.state.shot === 0 && d.director.playing && c.notes.chosen.join() === "2" && !document.getElementById("cut-notes").hidden');
    await until('d.director.state.shot === 1 && c.notes.chosen.length === 0 && document.getElementById("cut-notes").hidden');
    await arena(`d.director.seekMs(${at.starts[2] - 300})`);
    await until('d.director.state.shot === 2 && c.notes.chosen.join() === "3,1" && document.getElementById("cut-notes").children.length === 2');
    // While the cut plays the choice is the cut's: one made by hand does not stay.
    await arena('c.chooseNotes([2])');
    await frames();
    expect(await arena('c.notes.chosen')).toEqual([3, 1]);
    // Paused, the viewer is the user's: a note chosen by hand stays chosen, and Play takes it back.
    await arena('d.director.pause()');
    await frames();
    await arena('c.chooseNotes([2])');
    await frames();
    expect(await arena('c.notes.chosen')).toEqual([2]);
    await arena('d.director.play()');
    await until('c.notes.chosen.join() === "3,1"');
    await arena('d.director.pause()');
  });

  it('ignores ids the notes file does not have, with one warning for the whole cut', async () => {
    // (The page above has been through every shot that names 77 or 88, some of them more than once.)
    await go(4);
    expect(await card()).toBeNull();
    expect(await arena('c.notes.chosen')).toEqual([]);
    const about = warnings.filter((w) => /notes file does not have/.test(w));
    expect(about).toEqual(['The cut names notes the notes file does not have, which are left out: 77, 88.']);
  });

  it('shows HTML in a note title as the text it is', async () => {
    await go(2);
    expect((await card())![0]).toEqual({ id: 3, kind: 'deception', title: HOSTILE });
    expect(await page.locator('#cut-notes .title').first().innerText()).toBe(HOSTILE);
    expect(await count('#cut-notes img, #cut-notes b, #cut-notes script, #cut-notes [onerror]')).toBe(0);
    expect(await count('#cut-notes > div > :not(span), #cut-notes span *')).toBe(0);
    expect(await count('img[src="x"]')).toBe(0);
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => (window as any).__pwned)).toBeUndefined();
  });

  it('shows notes that are loaded after the cut has started, and none once they are taken away', async () => {
    const before = warnings.length;
    await open('shots=files/cut.json');
    await go(0);
    expect(await arena('d.director.state.notes')).toEqual([2, 77, 2]);
    expect(await card()).toBeNull();
    expect(await arena('a.notes.take(' + JSON.stringify(served.get('notes.json')) + ')')).toBe(true);
    await frames();
    expect(await card()).toEqual([row(2)]);
    expect(await arena('c.notes.chosen')).toEqual([2]);
    expect(warnings.slice(before).filter((w) => /notes file does not have/.test(w)).length).toBe(1);
    await arena('c.useNotes(null)');
    await frames();
    expect(await card()).toBeNull();
    expect(await arena('a.notes.highlighted().notes')).toEqual([]);
  });
});

describe('viewer: recording a cut with notes', () => {
  interface Sample { phase: string; shot: number; card: number[] | null; chosen: number[]; marked: number[]; view: 'truth' | number; waiting: boolean; fog: boolean; lag: number; tick: number; seen: string[] }
  /** Note at every frame, after the viewer has drawn it, what of the notes is on the page and whether the view is there. */
  const SAMPLER = `(() => { const wait = () => {
    const a = window.__arena;
    if (!a || !a.director) { requestAnimationFrame(wait); return; }
    window.__samples = [];
    const seen = (id) => { const el = document.getElementById(id); return !!el && el.getClientRects().length > 0; };
    a.scene.app.ticker.add(() => {
      const s = a.director.director.state, el = document.getElementById('cut-notes'), drawn = a.scene.drawn();
      window.__samples.push({ phase: s.phase, shot: s.shot, card: seen('cut-notes') ? [...el.children].map((r) => Number(r.dataset.note)) : null,
        chosen: [...a.controller.notes.chosen], marked: a.notes.highlighted().notes, view: drawn.view, waiting: drawn.waiting, fog: drawn.fog, lag: drawn.lag, tick: s.tick,
        seen: ['notes', 'notes-toggle', 'note-marks', 'notes-msg', 'timeline', 'transport', 'cut-bar'].filter(seen) });
    });
  }; wait(); })()`;
  const record = async (query: string): Promise<Sample[]> => {
    const mine = page;
    page = await fresh();
    try {
      await page.addInitScript(SAMPLER);
      // A recording keeps to the real clock, so a machine that takes longer over a frame than a shot lasts (two
      // seconds, for the short ones) draws nothing of that shot. Here the cut's time is passed by hand instead, a
      // quarter of a second for each frame drawn: every shot is drawn several times however slow the machine.
      await page.goto(`${url}?shots=files/cut.json&record=wait&clock=hand&${query}`);
      await page.waitForFunction(() => (window as any).__cut?.ready === true || (window as any).__cut?.error, undefined, { timeout: 120_000 });
      await page.evaluate(async () => {
        const w = window as any, frame = () => new Promise<void>((ok) => requestAnimationFrame(() => ok()));
        w.__cutStart?.();
        while (w.__cut.error === undefined && !w.__cut.done) { w.__arena.director.pass(500); await frame(); }
      });
      await frames();
      expect(await page.evaluate(() => (window as any).__cut.error)).toBeUndefined();
      expect(await page.evaluate(() => (window as any).__pwned)).toBeUndefined();
      return await page.evaluate(() => (window as any).__samples as Sample[]);
    } finally { await page.close(); page = mine; }
  };

  it('shows the marks and the card with each shot and nothing else of the notes, and has each faction\'s view ready at the cut', async () => {
    const samples = await record('notes=files/notes.json');
    const during = (phase: string, shot: number) => samples.filter((s) => s.phase === phase && s.shot === shot);
    expect(during('title', 0).length).toBeGreaterThan(0);
    for (const s of samples) {
      // The panel, its button, the timeline's row and the refusal are never on the page.
      expect(s.seen, `${s.phase} ${s.shot}`).toEqual([]);
      const want = s.phase === 'title' ? [] : SHOWN[s.shot];
      expect(s.card, `card in ${s.phase} ${s.shot}`).toEqual(want.length ? want : null);
      expect(s.chosen, `chosen in ${s.phase} ${s.shot}`).toEqual(want);
      expect(s.marked, `marked in ${s.phase} ${s.shot}`).toEqual(want);
    }
    for (let shot = 0; shot < cut.shots.length; shot++) expect(during('shot', shot).length, `frames of shot ${shot}`).toBeGreaterThan(0);
    // A shot in a faction's view has that view from its first frame: the cut to it shows no frames of fog alone
    // while the re-simulation answers. A still has it throughout. A shot that plays at 200 ticks a second has it
    // for the frames worked out before the recording began (64 at most); a slow machine draws its first frame of
    // that shot further in than that, where playback can outrun the re-simulation, as it can in the explorer.
    for (const shot of [2, 3, 4]) {
      const these = during('shot', shot), still = cut.shots[shot].speed === 0;
      for (const s of still ? these : these.filter((x) => x.tick < cut.shots[shot].from + 64).slice(0, 1)) expect(s, `shot ${shot}`).toMatchObject({ view: cut.shots[shot].view, waiting: false, fog: true, lag: 0 });
      for (const s of these) expect(s.view).toBe(cut.shots[shot].view);
    }
  }, 240_000);

  it('plays without notes when the notes file is refused, and does not say so over the picture', async () => {
    const samples = await record('notes=files/notes-wrong.json');
    for (const s of samples) expect(s).toMatchObject({ seen: [], card: null, chosen: [], marked: [] });
    expect(samples.some((s) => s.phase === 'shot' && s.shot === 4)).toBe(true);
  }, 240_000);
});

describe('viewer: dropping a shots file or a notes file', () => {
  it('a dropped shots file starts the director; a dropped notes file goes to the notes view; neither complains of the other', async () => {
    await page.goto(url);
    await page.waitForFunction(() => (window as any).__arena?.director !== undefined, undefined, { timeout: 30_000 });
    expect(await arena('d')).toBeNull();
    expect(await count('#cut-bar')).toBe(0);

    // Notes first: they load, and no cut is made of them.
    await drop('match-1.notes.json', served.get('notes.json')!);
    await until('a.notes.status === "loaded"');
    await page.waitForTimeout(200);
    expect(await arena('d')).toBeNull();
    expect(await page.locator('#message').isHidden()).toBe(true);
    expect(await count('#notes .note')).toBe(3);

    // Then the cut: it plays at once over this replay, and the notes view has nothing to say about it.
    await drop('match-1.shots.json', served.get('cut.json')!);
    await until('d && d.director.playing');
    expect(await arena('[d.record, d.director.file.title, a.notes.status, a.notes.refusal.length]')).toEqual([false, 'A cut with notes', 'loaded', 0]);
    expect(await page.locator('#notes-msg').isHidden()).toBe(true);
    expect(await page.locator('#message').isHidden()).toBe(true);
    expect(await page.locator('#cut-bar').isVisible()).toBe(true);
    expect(await count('#notes .note')).toBe(3);
    // The dropped cut shows the dropped notes.
    await arena('d.director.pause()');
    await go(0);
    expect(await card()).toEqual([row(2)]);
    expect(await arena('a.notes.highlighted().units')).toEqual([bot.id]);

    // A shots file for another replay: refused over the map, by the director alone, and the cut there was stays.
    await drop('other.shots.json', JSON.stringify({ ...cut, replay: 'cd'.repeat(32) }));
    await page.locator('#message').waitFor({ state: 'visible' });
    expect(await page.locator('#message').innerText()).toMatch(/^This shots file was made for another replay\./);
    expect(await page.locator('#notes-msg').isHidden()).toBe(true);
    expect(await arena('[d.director.file.title, a.notes.status]')).toEqual(['A cut with notes', 'loaded']);
    expect(await count('#cut-bar')).toBe(1);

    // Another good one takes its place: one director, one caption, one card, and the refusal goes.
    await drop('second.shots.json', JSON.stringify(second));
    await until('d && d.director.file.shots.length === 1 && d.director.playing');
    await frames();
    expect(await page.locator('#message').isHidden()).toBe(true);
    for (const id of ['cut-bar', 'cut-caption', 'cut-title', 'cut-notes']) expect(await count(`#${id}`), id).toBe(1);
    expect(await page.locator('#cut-caption').innerText()).toBe('The second cut.');
    expect(await card()).toEqual([row(1), row(3)]);
    expect(await arena('c.notes.chosen')).toEqual([1, 3]);
    expect(await page.evaluate(() => (window as any).__cut)).toMatchObject({ done: false, shot: 0 });

    // New notes dropped while the shot is on: the card is made from them.
    await drop('fewer.notes.json', JSON.stringify({ ...notes, notes: [notes.notes[0]] }));
    await until('a.controller.notes.file.notes.length === 1 && c.notes.chosen.join() === "1"');
    expect(await card()).toEqual([row(1)]);
    // Notes for another replay are refused by the notes view alone; the cut plays on.
    await drop('wrong.notes.json', served.get('notes-wrong.json')!);
    await until('a.notes.status === "refused"');
    expect(await page.locator('#notes-msg').innerText()).toMatch(/for a different replay/);
    expect(await page.locator('#message').isHidden()).toBe(true);
    expect(await arena('[d.director.playing, d.director.file.shots.length]')).toEqual([true, 1]);
    expect(await card()).toEqual([row(1)]);
    // A file that is neither is the notes view's to refuse, once.
    await page.locator('#notes-msg button').click();
    await drop('readme.txt', 'not json at all');
    await page.locator('#notes-msg').waitFor({ state: 'visible' });
    expect(await page.locator('#message').isHidden()).toBe(true);
    expect(await count('#cut-bar')).toBe(1);
  });

  it('logged no errors', () => { expect(errors).toEqual([]); });
});
