// Director mode in a real browser: a cut of a short scripted match plays through the built viewer, shot by shot,
// with its title card and captions; the controls work; a recording hides them and reports its progress; and a
// shots file that is wrong, or for another replay, is refused.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { replayDigest } from '../src/commentary/digest';
import { Director, FOLLOW_LAG_MS, cutMs, titleMs, type Shot, type ShotsFile } from '../src/commentary/shots';
import { parseReplay } from '../src/replay/reader';
import { ReplayModel } from '../viewer/src/model';
import { copyViewerDist } from './viewer-build';

const root = join(__dirname, '..');
let server: http.Server, browser: Browser, page: Page, url: string, model: ReplayModel;
const errors: string[] = [];
/** What the browser logs for a file that is not there: the recording is asked for a notes file the server has not got. */
const MISSING = /Failed to load resource/;
const cuts = new Map<string, string>(); // what the server gives at /cuts/<name>
const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
/** Text that would do harm if the page took it as HTML. */
const HOSTILE = '<img src=x onerror="window.__pwned=1"><b>bold</b> and <script>window.__pwned=2</script>';
const TITLE = 'The ridge <img src=x onerror="window.__pwned=3">';
let mainCut: ShotsFile, tourCut: ShotsFile;
/** Units the cuts look at: a bot alive and on the move, one that dies, one built late. */
let mover: { id: number; from: number }, dead: { id: number; frame: number; x: number; y: number }, late: { id: number; frame: number; x: number; y: number };

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arena-director-')), dist = join(dir, 'dist');
  expect(await main(['run', join(root, 'examples/scripted.json'), '--out', dir, '--ticks', '600'], () => {})).toBe(0);
  const replay = readFileSync(join(dir, 'match-1.replay.gz'));
  model = new ReplayModel(parseReplay(replay));
  const digest = await replayDigest(replay);

  // A bot that is somewhere else twenty ticks on, one that died, and one built well into the match.
  const moves = (id: number, f: number) => { const a = model.unit(f, id), b = model.unit(f + 20, id); return !!a && !!b && (a.x !== b.x || a.y !== b.y); };
  const walker = model.units(300).find((u) => u.kind === 'bot' && moves(u.id, 300) && moves(u.id, 200))!;
  mover = { id: walker.id, from: 200 };
  const died = model.events.find((e) => e.type === 'died' && e.id !== undefined && e.frame > 10 && model.known(e.id)?.kind === 'bot')!;
  const lastSeen = model.unit(model.known(died.id!)!.lastFrame, died.id!)!;
  dead = { id: died.id!, frame: died.frame, x: lastSeen.x, y: lastSeen.y };
  const built = model.events.find((e) => e.type === 'built' && e.id !== undefined && e.frame > 60)!;
  let first = built.frame;
  while (!model.unit(first, built.id!)) first++;
  late = { id: built.id!, frame: first, x: model.unit(first, built.id!)!.x, y: model.unit(first, built.id!)!.y };

  const head = { version: 1 as const, replay: digest, author: 'hand' };
  mainCut = { ...head, title: TITLE, shots: [
    { from: 0, to: 59, speed: 30, camera: { fit: 'map' }, narration: 'Four bases wake.', notes: [1, 2] },
    { from: 300, to: 300, speed: 0, holdMs: 500, camera: { follow: mover.id, zoom: 2 }, view: 1, select: mover.id, narration: HOSTILE },
    { from: 100, to: 139, speed: 40, holdMs: 1000, camera: { x: 10, y: 8, zoom: 1.5 }, narration: 'Again, from the top.' },
  ] };
  const still = (tick: number, camera: Shot['camera'], narration: string): Shot => ({ from: tick, to: tick, speed: 0, camera, narration });
  tourCut = { ...head, title: '', shots: [
    still(50, { fit: { x: 4, y: 2, width: 12, height: 6 } }, 'A corner of the map.'),
    still(Math.min(599, dead.frame + 40), { follow: dead.id, zoom: 3 }, 'Where it fell.'),
    still(Math.max(0, late.frame - 30), { follow: late.id, zoom: 3 }, 'Where it will be built.'),
    still(10, { follow: 987_654, zoom: 1 }, 'No such unit.'),
    { from: mover.from, to: mover.from + 59, speed: 20, camera: { follow: mover.id, zoom: 2.5 }, narration: 'On the move.' },
  ] };
  cuts.set('main.json', JSON.stringify(mainCut));
  cuts.set('tour.json', JSON.stringify(tourCut));
  cuts.set('angles.json', JSON.stringify({ ...head, title: '', shots: [
    { from: 50, to: 50, speed: 0, holdMs: 4000, camera: { fit: { x: 4, y: 2, width: 12, height: 6 } }, angle: { yaw: 90, tilt: 35, turn: 60 }, narration: '' },
    still(50, { x: 10, y: 5, zoom: 2 }, 'The plain view again.'),
  ] }));
  // The recording is given notes too (&notes=): a notes file for this replay, with nothing in it.
  cuts.set('none.json', JSON.stringify({ version: 1, replay: digest, author: 'hand', summary: '', notes: [] }));
  cuts.set('wait.json', JSON.stringify({ ...head, title: 'Wait for it', shots: [{ from: 300, to: 300, speed: 0, camera: { fit: 'map' }, view: 1, narration: 'As blue knew it.' }] }));
  cuts.set('eyes.json', JSON.stringify({ ...head, title: '', shots: [
    { from: 200, to: 289, speed: 60, camera: { fit: 'map' }, view: 1, narration: 'Through blue\'s eyes.' },
    still(290, { fit: 'map' }, 'And the truth.'),
  ] }));
  cuts.set('other.json', JSON.stringify({ ...mainCut, replay: 'cd'.repeat(32) }));
  cuts.set('bad.json', JSON.stringify({ ...mainCut, shots: [{ ...mainCut.shots[0], to: 5000, narration: 'x'.repeat(500) }, { ...mainCut.shots[1], view: 9, camera: { zoom: 2 } }] }));
  cuts.set('past.json', JSON.stringify({ ...mainCut, shots: [{ ...mainCut.shots[0], to: 5000 }, { ...mainCut.shots[1], view: 9 }] }));
  cuts.set('broken.json', '{"version": 1, ');

  // Built into a folder of its own: other viewer tests build viewer/dist at the same time.
  copyViewerDist(dist);
  server = http.createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (path === '/replay.gz') { res.writeHead(200); res.end(replay); return; }
    const cut = /^\/cuts\/(.+)$/.exec(path)?.[1];
    if (cut && cuts.has(cut)) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(cuts.get(cut)); return; }
    const file = resolve(dist, '.' + (path === '/' ? '/index.html' : path));
    if (!file.startsWith(dist + sep) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('console', (m) => { if (m.type() === 'error' && !MISSING.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
}, 120_000);

afterAll(async () => { await browser?.close(); server?.close(); });

const arena = <T>(f: string, p: Page = page): Promise<T> => p.evaluate(`(() => { const a = window.__arena, d = a.director, c = a.controller; return ${f}; })()`) as Promise<T>;
const until = (f: string, timeout = 20_000, p: Page = page) => p.waitForFunction(`(() => { const a = window.__arena, d = a && a.director, c = a && a.controller; return d && (${f}); })()`, undefined, { timeout });
/** Wait until the page has either a director or a refusal. */
const settled = (p: Page = page) => p.waitForFunction(() => (window as any).__arena?.director !== undefined, undefined, { timeout: 30_000 });
/** Let a few frames be drawn. */
const frames = (p: Page = page) => p.evaluate(() => new Promise<void>((ok) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => ok())))));

interface Sample {
  at: number; ms: number; phase: string; shot: number; want: number; tick: number; playing: boolean; speed: number;
  cam: { x: number; y: number; zoom: number }; view: 'truth' | number; selected: number | null; inspector: boolean;
  caption: string | null; card: string | null; markup: number; cut: { done: boolean; shot: number; ms: number; total: number };
}
/** Note what the page shows at every frame, after the viewer has drawn it, from the frame the director is there:
 *  run on the page before anything else, so that a cut that starts by itself is seen from its start. */
const SAMPLER = `(() => { const wait = () => {
  const a = window.__arena;
  if (!a || !a.director) { requestAnimationFrame(wait); return; }
  window.__samples = [];
  a.scene.onFrame(() => {
    const s = a.director.director.state, c = a.controller.state, cap = document.getElementById('cut-caption'), card = document.getElementById('cut-title');
    window.__samples.push({ at: performance.now(), ms: s.ms, phase: s.phase, shot: s.shot, want: s.tick, tick: c.tick, playing: c.playing, speed: c.speed,
      cam: { ...c.camera }, view: c.view, selected: c.selected, inspector: c.inspector,
      caption: cap.hidden ? null : cap.textContent, card: card.hidden ? null : card.querySelector('h1').textContent,
      markup: cap.querySelectorAll('*').length + card.querySelectorAll('h1 *, span *').length, cut: { ...window.__cut } });
  });
}; wait(); })()`;
/** At the first frame at which \`cond\` holds, do \`act\` on the page, in that same frame: the cut does not wait for the test. */
const when = (cond: string, act = '', p: Page = page) => p.evaluate(`new Promise((ok) => {
  const f = () => { const a = window.__arena, d = a.director, c = a.controller; if (${cond}) { ${act}; ok(true); } else requestAnimationFrame(f); };
  f();
})`);

describe('viewer, director', () => {
  it('a recording shows only the map, starts by itself, plays every shot as written and says when it is done', async () => {
    const total = cutMs(mainCut);
    const lead = titleMs(mainCut);
    expect(lead).toBe(TITLE.length * 50);
    expect(total).toBe(lead + 2000 + HOSTILE.length * 50 + 2000);
    const sampled = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    sampled.on('console', (m) => { if (m.type() === 'error' && !MISSING.test(m.text())) errors.push(m.text()); });
    sampled.on('pageerror', (e) => errors.push(String(e)));
    await sampled.addInitScript(SAMPLER);
    const mine = page;
    page = sampled;
    try { await recording(total, lead); } finally { page = mine; await sampled.close(); }
  }, 240_000);

  /** The body of the test above, on the page that samples every frame. */
  const recording = async (total: number, lead: number) => {
    // A recording keeps to the real clock whatever a frame took, so how many frames fall in each second of it is
    // the machine's doing: a busy one drew two in the last held second, where this test wanted three. Here the
    // cut's time is passed by hand (`clock=hand`), a fifth of a second for each frame drawn, so the same frames
    // are sampled on any machine. It still starts by itself: nothing but time is given to it.
    const pass = (untilTrue: string) => page.evaluate(`(async () => {
      const a = window.__arena, d = a.director;
      while (!(${untilTrue})) { d.pass(200); await new Promise((ok) => requestAnimationFrame(ok)); }
    })()`);
    await page.goto(`${url}?shots=cuts/main.json&record=1&clock=hand&notes=cuts/none.json`);
    await settled();
    await until('d.director.playing');
    expect(await arena('d.director.state.ms')).toBe(0);
    // Nothing but the map, the title card and (later) the caption.
    for (const id of ['top', 'transport', 'hud', 'cut-bar', 'inspector', 'viewnote', 'resim', 'agents', 'message']) expect(await page.locator(`#${id}`).isVisible(), id).toBe(false);
    expect(await page.locator('#map').boundingBox()).toEqual({ x: 0, y: 0, width: 1280, height: 800 });
    expect(await arena('[a.scene.screen.width, a.scene.screen.height]')).toEqual([1280, 800]);
    await pass('d.director.state.shot >= 1');
    mkdirSync(join(root, 'out'), { recursive: true });
    await page.screenshot({ path: join(root, 'out/viewer-director.png') });
    await pass('window.__cut.done === true');
    await frames();

    const samples = await page.evaluate(() => (window as any).__samples as Sample[]);
    const facts = await arena<{ fit: number; map: [number, number]; unit: { x: number; y: number } }>(`({ fit: a.scene.fitZoom(), map: [a.model.map.width, a.model.map.height], unit: a.model.unit(300, ${mover.id}) })`);
    const during = (phase: string, shot: number) => samples.filter((s) => s.phase === phase && s.shot === shot);
    // The cut went title, shot 1, 2, 3, done, in that order and never back.
    const order = samples.map((s) => (s.phase === 'title' ? -1 : s.phase === 'done' ? 3 : s.shot));
    expect([...new Set(order)]).toEqual([-1, 0, 1, 2, 3]);
    expect(order).toEqual([...order].sort((x, y) => x - y));
    for (let i = 1; i < samples.length; i++) expect(samples[i].ms).toBeGreaterThanOrEqual(samples[i - 1].ms);
    // At every frame the viewer shows the tick the director asked for, and the page never took the text as HTML.
    for (const s of samples) {
      expect(s.tick, `tick at ${s.ms} ms`).toBe(s.want);
      expect(s.markup).toBe(0);
      expect(s.inspector).toBe(false);
      expect(s.cut).toEqual({ done: s.phase === 'done', shot: s.shot, ms: Math.round(s.ms), total });
    }
    // The title card: over the first frame of the first shot, with no caption.
    const title = during('title', 0);
    expect(title.length).toBeGreaterThan(2);
    for (const s of title) expect(s).toMatchObject({ card: TITLE, caption: null, tick: 0, playing: false, view: 'truth', selected: null });
    // Shot 1: ticks 0 to 59 at 30 a second, the whole map, the truth.
    const one = during('shot', 0);
    for (const s of one) {
      expect(s).toMatchObject({ card: null, caption: 'Four bases wake.', view: 'truth', selected: null });
      expect(s.cam.x).toBeCloseTo(facts.map[0] / 2); expect(s.cam.y).toBeCloseTo(facts.map[1] / 2); expect(s.cam.zoom).toBeCloseTo(facts.fit);
      expect(s.tick).toBeGreaterThanOrEqual(0); expect(s.tick).toBeLessThanOrEqual(59);
      expect(Math.abs(s.tick - Math.min(59, Math.floor(((s.ms - lead) * 30) / 1000)))).toBeLessThanOrEqual(1);
    }
    expect(one.map((s) => s.tick)).toEqual(one.map((s) => s.tick).sort((x, y) => x - y));
    expect(new Set(one.map((s) => s.tick)).size).toBeGreaterThan(3); // played, not jumped (a loaded machine draws few frames a second)
    expect(one.filter((s) => s.playing).every((s) => s.speed === 3)).toBe(true);
    expect(one.some((s) => s.playing)).toBe(true);
    // Shot 2: a still on tick 300, as blue knew it, on the selected unit.
    const two = during('shot', 1);
    expect(two.length).toBeGreaterThan(2);
    for (const s of two) {
      expect(s).toMatchObject({ card: null, caption: HOSTILE, tick: 300, playing: false, view: 1, selected: mover.id });
      // on the unit, or as near as keeps the view on the map (resolveCamera)
      expect(s.cam.zoom).toBe(2);
      expect(Math.hypot(s.cam.x - facts.unit.x - 0.5, s.cam.y - facts.unit.y - 0.5)).toBeLessThan(1.5);
    }
    // Shot 3: back to ticks 100 to 139 at 40 a second, then held on 139; a fixed camera.
    const three = during('shot', 2);
    for (const s of three) {
      expect(s).toMatchObject({ card: null, caption: 'Again, from the top.', view: 'truth', selected: null, cam: { x: 10.5, y: 8.5, zoom: 1.5 } });
      expect(s.tick).toBeGreaterThanOrEqual(100); expect(s.tick).toBeLessThanOrEqual(139);
    }
    const held = three.filter((s) => s.ms - (total - 2000) >= 1000);
    expect(held.length).toBeGreaterThan(2);
    for (const s of held) expect(s).toMatchObject({ tick: 139, playing: false });
    expect(three.filter((s) => s.playing).every((s) => s.speed === 4)).toBe(true);
    // The end: the last frame stays, and the cut took as long as it was worked out to be.
    const end = samples[samples.length - 1], first = samples.find((s) => s.ms > 0)!, done = samples.find((s) => s.cut.done)!;
    expect(end).toMatchObject({ phase: 'done', tick: 139, playing: false, ms: total, cut: { done: true, shot: 2, ms: total, total } });
    // It ends at the first frame at or after its length, and not before.
    expect(samples[samples.indexOf(done) - 1].ms).toBeLessThan(total);
    expect(first.ms).toBe(200);
    expect(first.ms).toBeLessThan(lead);
    expect(await page.evaluate(() => (window as any).__pwned)).toBeUndefined();
    expect(await page.locator('#cut-caption img, #cut-caption b, #cut-title h1 *, #cut-title .by *').count()).toBe(0);
    expect(await page.locator('#cut-title img').count()).toBe(1); // the logo, and nothing a title could add
    // The notes named by a shot are on the director's state, for the notes panel to show.
    expect(await arena('d.director.at(2500).notes')).toEqual([1, 2]);
    // In blue's view, the map was drawn so.
    await arena('d.director.seek(1)');
    await until('a.scene.drawn().view === 1 && a.scene.drawn().fog');
  };

  it('without record=1 the cut waits on its title card, and play, pause, the scrubber and restart work', async () => {
    await page.goto(`${url}?shots=cuts/main.json`);
    await settled();
    const total = cutMs(mainCut), at = new Director(mainCut);
    const clock = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
    // The Commentary view: the cut alone over the map; the explorer's controls are a switch away (frame.ts).
    for (const id of ['bar', 'cut-bar', 'cut-title']) expect(await page.locator(`#${id}`).isVisible(), id).toBe(true);
    for (const id of ['top', 'transport', 'hud']) expect(await page.locator(`#${id}`).isVisible(), id).toBe(false);
    expect(await page.locator('#cut-title h1').innerText()).toBe(TITLE);
    expect(await page.locator('#cut-title .by').innerText()).toBe('Commentary: hand');
    expect(await page.locator('#cut-title .versus b').allInnerTexts()).toEqual(await page.evaluate('window.__arena.model.factions.map((f) => f.name)'));
    expect(await page.locator('#cut-caption').isVisible()).toBe(false);
    expect(await page.locator('#cut-play').getAttribute('aria-label')).toBe('Play');
    expect(await page.locator('#cut-where').innerText()).toBe(`title · 0:00 / ${clock(total)}`);
    await frames();
    expect(await page.evaluate(() => (window as any).__cut)).toEqual({ done: false, shot: 0, ms: 0, total });
    expect(await arena('[c.state.tick, c.state.playing, d.director.playing, d.record]')).toEqual([0, false, false, false]);

    // Play, then pause in the first shot: the cut and the match both hold.
    await page.locator('#cut-play').click();
    await when('d.director.playing && document.getElementById("cut-play").getAttribute("aria-label") === "Pause"');
    await when('d.director.state.phase === "shot" && c.state.tick > 5 && c.state.playing && c.state.speed === 3', 'document.getElementById("cut-play").click()');
    await frames();
    expect(await page.locator('#cut-title').isVisible()).toBe(false);
    expect(await page.locator('#cut-caption').innerText()).toBe('Four bases wake.');
    // The buttons are icons that still say what they do; captions are a toggle, remembered for the next visit.
    for (const id of ['cut-play', 'cut-restart', 'cut-captions']) {
      expect(await page.locator(`#${id} svg`).count(), id).toBe(1);
      expect(await page.locator(`#${id}`).innerText(), id).toBe('');
    }
    expect(await page.locator('#cut-captions').getAttribute('aria-pressed')).toBe('true');
    await page.locator('#cut-captions').click();
    expect(await page.locator('#cut-captions').getAttribute('aria-pressed')).toBe('false');
    expect(await page.locator('#cut-caption').isVisible()).toBe(false);
    expect(await page.evaluate(() => localStorage.getItem('orewar.captions'))).toBe('off');
    await page.locator('#cut-captions').click();
    await expect.poll(() => page.locator('#cut-caption').isVisible()).toBe(true);
    expect(await page.evaluate(() => localStorage.getItem('orewar.captions'))).toBe('on');
    const paused = await arena<{ ms: number; tick: number; want: number; playing: boolean }>('({ ms: d.director.state.ms, tick: c.state.tick, want: d.director.state.tick, playing: c.state.playing })');
    expect(paused.tick).toBe(paused.want);
    expect(paused.playing).toBe(false);
    expect(paused.tick).toBe(at.at(paused.ms).tick);
    await page.waitForTimeout(300);
    expect(await arena('({ ms: d.director.state.ms, tick: c.state.tick, want: d.director.state.tick, playing: c.state.playing })')).toEqual(paused);
    expect(await page.locator('#cut-play').getAttribute('aria-label')).toBe('Play');
    expect(await page.locator('#cut-bar').getAttribute('data-phase')).toBe('shot');
    expect(await page.locator('#cut-bar').getAttribute('data-notes')).toBe('1,2');
    // Paused, the viewer is the explorer: what the user does to it stays.
    await arena('c.setCamera(3, 4, 5)');
    await frames();
    expect(await arena('c.state.camera')).toMatchObject({ x: 3, y: 4, zoom: 5 });

    // The scrubber runs over the whole cut in milliseconds, with the shots' starts marked; it goes to any moment, paused as it was.
    const scrubTo = (ms: number) => page.locator('#cut-scrub').evaluate((el: HTMLInputElement, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }, ms);
    expect(await page.locator('#cut-scrub').evaluate((el: HTMLInputElement) => [el.min, el.max, Math.round(Number(el.value))])).toEqual(['0', String(total), Math.round(paused.ms)]);
    expect(await page.locator('#cut-shot-starts option').evaluateAll((os) => os.map((o) => Number((o as HTMLOptionElement).value)))).toEqual(at.starts);
    // Inside a shot: the moment asked for, not the shot's start.
    const inside = Math.round((at.starts[1] + at.starts[2]) / 2);
    await scrubTo(inside);
    await frames();
    expect(await arena('({ shot: d.director.state.shot, ms: d.director.state.ms, playing: d.director.playing })')).toEqual({ shot: 1, ms: inside, playing: false });
    expect(await page.locator('#cut-scrub').evaluate((el: HTMLInputElement) => Number(el.value))).toBe(inside);
    await scrubTo(at.starts[1]);
    await frames();
    expect(await arena('({ ...d.director.state, camera: 0, notes: 0 })')).toMatchObject({ phase: 'shot', shot: 1, ms: at.starts[1], playing: false, tick: 300 });
    expect(await arena('({ tick: c.state.tick, view: c.state.view, selected: c.state.selected, inspector: c.state.inspector, playing: c.state.playing, zoom: c.state.camera.zoom })'))
      .toEqual({ tick: 300, view: 1, selected: mover.id, inspector: true, playing: false, zoom: 2 });
    expect(await page.locator('#cut-caption').innerText()).toBe(HOSTILE);
    expect(await page.locator('#cut-where').innerText()).toBe(`shot 2 / 3 · ${clock(at.starts[1])} / ${clock(total)}`);
    // The unit is chosen and its inspector open, for the Timeline view; the Commentary view keeps them off the map.
    expect(await page.locator('#inspector').isVisible()).toBe(false);
    expect(await page.locator('#panel h2').getAttribute('data-unit')).toBe(String(mover.id));
    await scrubTo(at.starts[2]);
    await frames();
    expect(await arena('({ tick: c.state.tick, view: c.state.view, selected: c.state.selected, inspector: c.state.inspector, camera: c.state.camera })'))
      .toEqual({ tick: 100, view: 'truth', selected: null, inspector: false, camera: { x: 10.5, y: 8.5, zoom: 1.5, yaw: 0, tilt: 58 } });
    expect(await page.locator('#cut-scrub').evaluate((el: HTMLInputElement) => Number(el.value))).toBe(at.starts[2]);

    // Play from there runs the shot's ticks; the scrubber works while playing, too.
    await page.locator('#cut-play').click();
    await when('c.state.tick > 105 && c.state.tick <= 139 && c.state.playing && c.state.speed === 4',
      'const el = document.getElementById("cut-scrub"); el.value = "0"; el.dispatchEvent(new Event("input", { bubbles: true }))');
    await when('d.director.state.shot === 0 && d.director.playing && c.state.tick > 3 && c.state.tick < 60 && c.state.speed === 3 && document.getElementById("cut-caption").textContent === "Four bases wake."',
      'document.getElementById("cut-restart").click()');

    // Restart: the title card again, playing (stopped here on the card, to look at it).
    await when('d.director.state.phase === "title" && d.director.playing && d.director.state.ms > 0 && !document.getElementById("cut-title").hidden', 'd.director.pause()');
    await frames();
    expect(await page.locator('#cut-title').isVisible()).toBe(true);
    expect(await arena('c.state.tick')).toBe(0);
    await arena('d.director.play()');
    // Near the end it runs out, stops, and Play starts it over.
    await arena(`d.director.seekMs(${total - 300})`);
    await page.waitForFunction(() => (window as any).__cut.done === true);
    await frames();
    expect(await arena('[d.director.playing, c.state.playing, c.state.tick]')).toEqual([false, false, 139]);
    expect(await page.locator('#cut-play').getAttribute('aria-label')).toBe('Play');
    expect(await page.locator('#cut-where').innerText()).toBe(`shot 3 / 3 · ${clock(total)} / ${clock(total)}`);
    await page.locator('#cut-play').click();
    await until(`d.director.playing && !d.director.state.done && d.director.state.ms < ${total - 1000}`);
    // Restart from a pause plays as well.
    await page.locator('#cut-play').click();
    await page.locator('#cut-restart').click();
    await until('d.director.playing && d.director.state.ms > 0');
    expect(await page.evaluate(() => (window as any).__pwned)).toBeUndefined();
  });

  it('record=wait holds on the title card, the page bare, until __cutStart() is called; then the cut plays to its end', async () => {
    await page.goto(`${url}?shots=cuts/wait.json&record=wait`);
    await settled();
    // Ready once the first frame is drawn as it will be: here, once blue's view of it has been worked out.
    await page.waitForFunction(() => (window as any).__cut.ready === true);
    expect(await arena('a.sight.now().waiting')).toBe(false);
    await page.waitForTimeout(400);
    await frames();
    expect(await page.evaluate(() => (window as any).__cut)).toEqual({ done: false, shot: 0, ms: 0, total: 4000, ready: true });
    expect(await arena('[d.record, d.director.playing, c.state.tick, c.state.view, c.state.playing]')).toEqual([true, false, 300, 1, false]);
    for (const id of ['top', 'transport', 'hud', 'cut-bar', 'cut-caption']) expect(await page.locator(`#${id}`).isVisible(), id).toBe(false);
    expect(await page.locator('#cut-title h1').innerText()).toBe('Wait for it');
    expect(await page.locator('#map').boundingBox()).toEqual({ x: 0, y: 0, width: 1280, height: 800 });
    // Told to start, it starts at the start, and `ready` is gone: the cut is no longer waiting.
    const started = Date.now();
    await page.evaluate(() => (window as any).__cutStart());
    await until('d.director.playing && d.director.state.ms > 0');
    const cut = await page.evaluate(() => (window as any).__cut);
    expect(cut).toEqual({ done: false, shot: 0, ms: cut.ms, total: 4000 });
    expect(cut.ms).toBeLessThan(2000);
    await page.waitForFunction(() => (window as any).__cut.done === true, undefined, { timeout: 30_000 });
    expect(Date.now() - started).toBeGreaterThan(3900);
    expect(await page.evaluate(() => (window as any).__cut)).toEqual({ done: true, shot: 0, ms: 4000, total: 4000 });
    expect(await page.locator('#cut-caption').innerText()).toBe('As blue knew it.');
    // With captions=0 the words are not drawn: the video carries them as subtitles instead (render.ts).
    await page.goto(`${url}?shots=cuts/wait.json&record=1&captions=0`);
    await page.waitForFunction(() => (window as any).__cut?.done === true, undefined, { timeout: 30_000 });
    expect(await arena('d.director.state.caption')).toBe('As blue knew it.');
    expect(await page.locator('#cut-caption').isVisible()).toBe(false);
  });

  it('a recording draws a faction\'s own view of every frame of a shot seen through its eyes, and says whose it is', async () => {
    await page.goto(`${url}?shots=cuts/eyes.json&record=wait&clock=hand`);
    await settled();
    await page.waitForFunction(() => (window as any).__cut.ready === true);
    await page.evaluate(() => (window as any).__cutStart());
    await until('d.director.playing');
    // Frame by frame, as the video renderer steps it (src/commentary/render.ts): pass a frame's time, let it be
    // drawn, wait for the view to settle and draw again if it had to. Each frame must then be blue's view of its own tick.
    const seen = await page.evaluate(`(async () => {
      const a = window.__arena, d = a.director, out = [];
      const frame = () => new Promise((ok) => requestAnimationFrame(ok));
      while (d.director.state.shot === 0 && !window.__cut.done) {
        d.pass(1000 / 30);
        await frame();
        if (await d.settle()) await frame();
        const s = d.director.state, m = a.scene.drawn();
        out.push({ shot: s.shot, want: s.tick, tick: m.tick, view: m.view, lag: m.lag, waiting: m.waiting, fog: m.fog, eyes: document.getElementById('cut-eyes').hidden ? null : document.getElementById('cut-eyes').querySelector('.who').textContent });
      }
      return out;
    })()`) as { shot: number; want: number; tick: number; view: number; lag: number; waiting: boolean; fog: boolean; eyes: string | null }[];
    const blue = seen.filter((f) => f.shot === 0);
    expect(blue.length).toBeGreaterThan(30);
    for (const f of blue) expect(f).toEqual({ shot: 0, want: f.want, tick: f.want, view: 1, lag: 0, waiting: false, fog: true, eyes: `As ${model.factions[1].name} saw it` });
    expect(new Set(blue.map((f) => f.want)).size).toBeGreaterThan(30);
    // The truth again: no badge.
    await until('d.director.state.shot === 1 || (d.pass(100), false)');
    await frames();
    expect(await page.locator('#cut-eyes').isVisible()).toBe(false);
  }, 120_000);

  it('played in the browser, asks for its faction views ahead and holds a shot seen through a faction\'s eyes until its view is there', async () => {
    await page.goto(`${url}?shots=cuts/eyes.json&play=1`);
    await settled();
    await until('d.director.playing');
    // Asked for once the cut plays, before the shot: the cut opens on it here, so it may already be in use.
    await until('a.sight.warmed.has("1:200") || a.sight.cache.has("1:200")');
    // Frame by frame while the first shot is on: whenever the view is still being worked out, the cut's clock stands still.
    const seen = await page.evaluate(`(async () => {
      const a = window.__arena, d = a.director, out = [];
      const frame = () => new Promise((ok) => requestAnimationFrame(ok));
      for (let i = 0; i < 400 && d.director.state.shot === 0 && !window.__cut.done; i++) {
        const before = d.director.state.ms, waiting = a.sight.now().waiting;
        await frame();
        out.push({ waiting: waiting && a.sight.now().waiting, moved: d.director.state.ms !== before });
      }
      return out;
    })()`) as { waiting: boolean; moved: boolean }[];
    expect(seen.length).toBeGreaterThan(0);
    for (const f of seen) if (f.waiting) expect(f.moved).toBe(false);
    expect(seen.some((f) => f.moved)).toBe(true);
  }, 120_000);

  it('puts the camera at a shot\'s angle, turns it through the shot, and fits a region as seen from there', async () => {
    await page.goto(`${url}?shots=cuts/angles.json`);
    await settled();
    const cam = () => arena<{ x: number; y: number; zoom: number; yaw: number; tilt: number }>('c.state.camera');
    await arena('d.director.seek(0)'); await frames();
    const start = await cam();
    expect(start).toMatchObject({ x: 10, y: 5, yaw: 90, tilt: 35 });
    expect(start.zoom).toBeCloseTo(await arena<number>('a.scene.fitBox(12, 6)'));
    // from the west, the region is 6 cells across the view and 12 deep: all four corners are still on the page
    const box = (await page.locator('#map').boundingBox())!;
    for (const p of await arena<{ x: number; y: number }[]>('[a.scene.screenOf(3.5, 1.5), a.scene.screenOf(15.5, 7.5), a.scene.screenOf(3.5, 7.5), a.scene.screenOf(15.5, 1.5)]')) {
      expect(p.x).toBeGreaterThanOrEqual(box.x); expect(p.x).toBeLessThanOrEqual(box.x + box.width); expect(p.y).toBeGreaterThanOrEqual(box.y); expect(p.y).toBeLessThanOrEqual(box.y + box.height);
    }
    // half way through its four seconds it has gone half way round its turn; the point it looks at has not moved
    await arena('d.director.seekMs(2000)'); await frames();
    const mid = await cam();
    expect(mid.yaw).toBeCloseTo(120);
    expect(mid).toMatchObject({ x: 10, y: 5, tilt: 35 });
    // a shot that gives no angle is the plain view, whatever the shot before it did
    await arena('d.director.seek(1)'); await frames();
    expect(await cam()).toEqual({ x: 10.5, y: 5.5, zoom: 2, yaw: 0, tilt: 58 });
  });

  it('resolves a rectangle, a unit that is gone, one not built yet and one on the move to a camera; play=1 starts at once', async () => {
    await page.goto(`${url}?shots=cuts/tour.json&play=1`);
    await settled();
    // No title: no card, and the first shot is on from the start.
    await until('d.director.playing && d.director.state.ms > 0');
    await arena('d.director.pause()');
    const cam = () => arena<{ x: number; y: number; zoom: number }>('c.state.camera');
    const go = async (shot: number) => { await arena(`d.director.seek(${shot})`); await frames(); };
    await go(0);
    expect(await page.locator('#cut-title').isVisible()).toBe(false);
    expect(await page.locator('#cut-caption').innerText()).toBe('A corner of the map.');
    expect(await arena('d.director.state.phase')).toBe('shot');
    const size = await arena<{ width: number; height: number }>('({ width: a.scene.screen.width, height: a.scene.screen.height })');
    const rect = await cam();
    expect(rect).toMatchObject({ x: 10, y: 5 });
    // The map is seen at a tilt, which squeezes its depth: the zoom that fits is the scene's own, a little closer than a flat map's.
    expect(rect.zoom).toBeCloseTo(await arena<number>('a.scene.fitBox(12, 6)'));
    // (Nearer the screen's edges the tilt costs more: with the map's part of the page as wide as the cut's is, 0.8.)
    expect(rect.zoom).toBeGreaterThan(Math.min(size.width / (12 * 32), size.height / (6 * 32)) * 0.8);
    // The rectangle's corners are on the page, inside the map's part of it.
    const corners = await arena<{ x: number; y: number }[]>('[a.scene.screenOf(3.5, 1.5), a.scene.screenOf(15.5, 7.5), a.scene.screenOf(3.5, 7.5), a.scene.screenOf(15.5, 1.5)]');
    const box = (await page.locator('#map').boundingBox())!;
    for (const p of corners) { expect(p.x).toBeGreaterThanOrEqual(box.x); expect(p.x).toBeLessThanOrEqual(box.x + box.width); expect(p.y).toBeGreaterThanOrEqual(box.y); expect(p.y).toBeLessThanOrEqual(box.y + box.height); }
    await go(1);
    expect(await arena('c.state.tick')).toBe(tourCut.shots[1].from);
    expect(await arena(`a.model.unit(c.state.tick, ${dead.id}) === undefined`)).toBe(true);
    const near = (c: { x: number; y: number }, u: { x: number; y: number }) => Math.hypot(c.x - u.x - 0.5, c.y - u.y - 0.5); // kept on the map
    const at = await cam();
    expect(at.zoom).toBe(3); expect(near(at, dead)).toBeLessThan(1.5);
    await go(2);
    expect(await arena(`a.model.unit(c.state.tick, ${late.id}) === undefined`)).toBe(true);
    const later = await cam();
    expect(later.zoom).toBe(3); expect(near(later, late)).toBeLessThan(1.5);
    await go(3);
    expect(await cam()).toMatchObject({ x: model.map.width / 2, y: model.map.height / 2, zoom: 1 });
    // On the move: the camera follows the unit on a spring, never further behind it than the unit goes in the lag.
    await go(4);
    expect(await cam()).toMatchObject({ x: model.unit(mover.from, mover.id)!.x + 0.5, y: model.unit(mover.from, mover.id)!.y + 0.5 }); // a new shot starts on it
    await page.evaluate(`(() => {
      const a = window.__arena; window.__off = [];
      a.scene.onFrame(() => {
        const c = a.controller, t = c.state.tick, u = a.model.unit(t, ${mover.id}), n = a.model.unit(t + 1, ${mover.id}) || u, f = c.state.playing ? Math.max(0, Math.min(1, c.time - t)) : 0;
        window.__off.push({ tick: t, playing: c.state.playing, dx: c.state.camera.x - (u.x + (n.x - u.x) * f + 0.5), dy: c.state.camera.y - (u.y + (n.y - u.y) * f + 0.5) });
      });
    })()`);
    await page.locator('#cut-play').click();
    await page.waitForFunction(() => (window as any).__cut.done === true, undefined, { timeout: 30_000 });
    await frames();
    const off = await page.evaluate(() => (window as any).__off as { tick: number; playing: boolean; dx: number; dy: number }[]);
    expect(off.filter((o) => o.playing).length).toBeGreaterThan(5);
    let fastest = 0; // cells a tick
    for (let t = mover.from; t < mover.from + 59; t++) { const a = model.unit(t, mover.id)!, b = model.unit(t + 1, mover.id)!; fastest = Math.max(fastest, Math.hypot(b.x - a.x, b.y - a.y)); }
    const behind = fastest * 20 * (FOLLOW_LAG_MS / 1000) + 0.05; // at 20 ticks a second
    expect(Math.max(...off.map((o) => Math.hypot(o.dx, o.dy)))).toBeGreaterThan(0); // it does trail
    for (const o of off) expect(Math.hypot(o.dx, o.dy)).toBeLessThan(behind);
    const start = model.unit(mover.from, mover.id)!, end = model.unit(mover.from + 59, mover.id)!;
    expect(start.x !== end.x || start.y !== end.y).toBe(true);
    const last = await cam();
    expect(last.zoom).toBe(2.5); expect(Math.hypot(last.x - end.x - 0.5, last.y - end.y - 0.5)).toBeLessThan(behind);
    expect(await arena('c.state.tick')).toBe(mover.from + 59);
  });

  it('logs no errors', () => { expect(errors).toEqual([]); });
});

describe('viewer, director: a shots file that will not do', () => {
  /** Open the viewer on a shots file on a page of its own, and give what it says. */
  const refused = async (query: string, check: (p: Page, text: string) => Promise<void>) => {
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await p.goto(`${url}?${query}`);
      await settled(p);
      expect(await p.evaluate(() => (window as any).__arena.director)).toBeNull();
      expect(await p.locator('#message').isVisible()).toBe(true);
      expect(await p.locator('#message').getAttribute('data-cut')).toBe('refused');
      expect(await p.locator('#cut-bar, #cut-caption, #cut-title').count()).toBe(0);
      const cut = await p.evaluate(() => (window as any).__cut);
      expect(cut).toMatchObject({ done: false, total: 0 });
      const text = await p.locator('#message').innerText();
      expect(cut.error.replace(/\s+/g, ' ')).toContain(text.split('\n')[0]);
      await check(p, text);
    } finally { await p.close(); }
  };

  it('made for another replay: refused, saying so; the replay can still be watched', async () => {
    await refused('shots=cuts/other.json', async (p, text) => {
      expect(text).toMatch(/^This shots file was made for another replay\./);
      expect(text).toContain(`It names replay ${'cd'.repeat(8)}…; this one is ${mainCut.replay.slice(0, 16)}….`);
      await p.locator('#message button').click();
      expect(await p.locator('#message').isVisible()).toBe(false);
      expect(await p.locator('#tick').innerText()).toMatch(/^0\s*\/\s*599$/);
    });
    // A recording gets no button, only the reason.
    await refused('shots=cuts/other.json&record=1', async (p, text) => {
      expect(text).toMatch(/made for another replay/);
      expect(await p.locator('#message button').count()).toBe(0);
      expect(await p.locator('body.record').count()).toBe(0);
    });
  });

  it('not a valid shots file: refused, with each fault', async () => {
    await refused('shots=cuts/bad.json', async (_p, text) => {
      expect(text).toMatch(/^This shots file cannot be played:/);
      expect(text).toContain('shots[0].narration: 500 characters; at most 400');
      expect(text).toContain('shots[1].camera: x and y must be numbers (a map cell)');
    });
    // Faults only this replay shows: ticks and factions it does not have.
    await refused('shots=cuts/past.json', async (_p, text) => {
      expect(text).toContain('shots[0].to: tick 5000 is past the end of the replay (its last tick is 599)');
      expect(text).toContain('shots[1].view: there is no faction 9 (the replay has 4)');
    });
  });

  it('not there, or not JSON: refused', async () => {
    await refused('shots=cuts/missing.json', async (_p, text) => { expect(text).toMatch(/could not be read\.\s+the server answered 404/); });
    await refused('shots=cuts/broken.json', async (_p, text) => { expect(text).toMatch(/^The shots file could not be read\./); });
  });
});
