import { parseReplay } from '../../src/replay/reader';
import { AgentPanel } from './agents';
import { Controller } from './controller';
import { GameSound } from './sound';
import { openCut, type CutHost, type DirectorView } from './director-view';
import { AgentFeed } from './feed';
import { Bubbles } from './bubbles';
import { Frame, liveScore } from './frame';
import { DevSource, LiveSession, SocketSource, type LiveSource } from './live';
import { cutPath, matchPath, notesPath, replayPath, shotsPath, voicePath, type MatchInfo } from '../../src/server/api';
import { matchInfo, offerCut, settled, showOpening } from './hosted';
import { LiveView, liveText, stopButton } from './live-view';
import { ActivityView } from './activity-view';
import { ReplayModel } from './model';
import { loadModelNames } from './app/names';
import { wrappingUp } from './app/format';
import { isAdmin } from './app/admin-tools';
import { NotesView } from './notes-view';
import { resimPart } from '../../src/replay/resim';
import { LocalResim, WorkerResim } from './resim-client';
import { Scene } from './scene';
import { timelineEvents } from './timeline';
import { TimelineView } from './timeline-view';
import { Ui } from './ui';
import { TeamSource, clockText, teamPage } from './team';
import type { ResimSource } from './resim-client';
import type { Appendable } from './live';

const params = new URLSearchParams(location.search);
// The page's size from the start (frame.ts keeps it once the viewer is up), so a small viewer that has nothing to
// show yet, or never will, shows only its message.
if (params.get('record') !== '1' && params.get('record') !== 'wait') document.body.classList.add(params.get('frame') === 'small' ? 'layout-small' : 'layout-full');
const message = document.getElementById('message')!;
/** A dropped file larger than this is no shots file (the director refuses one over 2 MB as it is). */
const MAX_DROPPED = 4_000_000;
/** A recording waits this long at most for its notes file before it starts without. */
const NOTES_WAIT_MS = 10_000;
/** Settles when the notes file the page was asked for (`?notes=`) has been loaded or refused. */
let notesAsked: Promise<unknown> = Promise.resolve();

function say(text: string, extra?: Node): void {
  const p = document.createElement('div');
  p.textContent = text;
  message.replaceChildren(p, ...(extra ? [extra] : []));
  message.hidden = false;
}

/** Offer to open a replay from disk; used when the page was not given one. */
function askForFile(why: string): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.gz,.jsonl';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (file) await start(new Uint8Array(await file.arrayBuffer()));
  });
  say(`${why} Choose a replay file (match-N.replay.gz) to watch it.`, input);
}

async function start(bytes: Uint8Array): Promise<void> {
  await named;
  let model: ReplayModel;
  try { model = new ReplayModel(parseReplay(bytes)); } catch (e) { askForFile(`That file could not be read: ${(e as Error).message}.`); return; }
  if (!model.length) { askForFile('That replay has no ticks in it.'); return; }
  await explore(model, () => new WorkerResim(new Worker(new URL('./resim-worker.ts', import.meta.url), { type: 'module' }), bytes), undefined, null, bytes);
  // ?shots=<url> plays a cut of the match over the explorer (director-view.ts); scripts find it at __arena.director.
  const arena = (window as unknown as { __arena: CutHost & { director?: DirectorView | null; frame: Frame | null } }).__arena;
  // A recording starts by itself: the notes it was given are there before it does (or have been refused).
  if (params.get('record') === '1' || params.get('record') === 'wait') await Promise.race([notesAsked, new Promise((ok) => setTimeout(ok, NOTES_WAIT_MS))]);
  arena.director = await openCut(params, bytes, arena, message);
  // A link to a moment opens there, on the timeline (the cut, put on its first shot as it opened, moved the map).
  const moment = params.has('t') && params.get('play') !== '1' && Number.isFinite(Number(params.get('t')));
  arena.frame?.attach(arena.director, params.get('play') === '1', moment ? 'timeline' : 'commentary');
  if (moment && arena.director) arena.controller.goTo(Number(params.get('t')));
  // A shots file dropped on the page plays over this replay at once, in place of any cut there was. It is told
  // from a notes file as notes-view.ts tells them (`shots` and no `notes`); every other file is left to that.
  window.addEventListener('drop', async (e) => {
    const file = e.dataTransfer?.files[0];
    if (!file || file.size > MAX_DROPPED) return;
    try { const j = JSON.parse(await file.text()); if (!j || typeof j !== 'object' || !('shots' in j) || 'notes' in j) return; } catch { return; }
    const url = URL.createObjectURL(file);
    try { await replaceCut?.(new URLSearchParams({ shots: url, play: '1' }), false); } finally { URL.revokeObjectURL(url); }
  });
  replaceCut = async (cutParams, keepPlace) => {
    const old = arena.director, was = old?.director.state, mode = arena.frame?.mode ?? 'commentary';
    const cut = await openCut(cutParams, bytes, arena, message);
    if (!cut) return false; // refused, with the reasons on the page: a cut that was playing stays
    old?.destroy();
    arena.director = cut;
    if (!keepPlace) arena.frame?.attach(cut, true);
    else {
      // The same cut, voiced: on at the shot that was on, playing if it was, in the view the listener had.
      if (was && was.phase !== 'title') cut.director.seek(was.shot);
      arena.frame?.attach(cut, !!was?.playing, mode);
      if (!arena.frame && was?.playing) cut.start();
    }
    delete message.dataset.cut;
    message.hidden = true;
    return true;
  };
}

/** Puts another cut over the replay in place of the one there (set by `start` once the explorer is up). `keepPlace`:
 *  the new one starts where the old one stood. False if the new one was refused (the old one plays on). */
let replaceCut: ((cutParams: URLSearchParams, keepPlace: boolean) => Promise<boolean>) | null = null;

/** How long a page waits for a cut's voices: the studio records them a line at a time once the commentary is out. */
const VOICING_POLLS = 60, VOICING_POLL_MS = 10_000;

/** The match's cut is held back while its voices are recorded (the server's commentaryInfo: a minute or few after
 *  the commentary is written), or, from an older server, plays without them. Once they are in: a cut playing is
 *  swapped for the voiced one where it stood; a small viewer with none opens on it, as it would have; a full one
 *  is offered it (Highlights), and keeps the moment the listener is watching. */
async function voicesLater(id: string, tries = VOICING_POLLS, waitMs = VOICING_POLL_MS): Promise<void> {
  const e = encodeURIComponent(id);
  for (let i = 0; i < tries; i++) {
    await new Promise((ok) => setTimeout(ok, waitMs));
    const c = (await matchInfo(id))?.commentary;
    if (c?.production === 'voicing') continue;
    if (!c?.shotsUrl) return;
    const voice: Record<string, string> = c.voiceUrl ? { voice: voicePath(e) } : {};
    const arena = (window as unknown as { __arena?: { director?: DirectorView | null } }).__arena;
    const link = document.getElementById('watch-cut') as HTMLAnchorElement | null;
    if (link) link.href = cutPath(e, !!c.notesUrl, !!c.voiceUrl);
    if (arena?.director) {
      if (c.voiceUrl && params.get('shots') === shotsPath(e)) await replaceCut?.(new URLSearchParams({ shots: shotsPath(e), ...voice }), true);
    } else if (arena && document.body.classList.contains('layout-small') && !params.has('t')) {
      params.set('shots', shotsPath(e));
      await replaceCut?.(new URLSearchParams({ shots: shotsPath(e), ...voice, play: '1' }), false);
    } else if (!link) offerCut(id, !!c.notesUrl, !!c.voiceUrl);
    return;
  }
}

/** How long a page on a match wrapping up waits for its commentary: debriefs and commentary can take half an hour. */
const WRAP_UP_POLLS = 160, WRAP_UP_POLL_MS = 15_000;

/** A hosted match followed live has ended with a commentary. Once the server has its files: offer the cut, and
 *  show the notes over the match, checked against the saved replay (the page has only had its lines so far). */
async function afterCommentary(id: string, tries?: number, waitMs?: number): Promise<void> {
  const c = (await settled(id, tries, waitMs))?.commentary;
  if (!c) return;
  if (c.shotsUrl) offerCut(id, !!c.notesUrl, !!c.voiceUrl);
  if (!c.voiceUrl && c.production === 'voicing') void voicesLater(id);
  if (!c.notesUrl) return;
  const page = window as unknown as { __arena?: { ready?: boolean; notes?: NotesView } };
  for (let i = 0; i < 100 && !page.__arena?.ready; i++) await new Promise((ok) => setTimeout(ok, 200));
  const notes = page.__arena?.notes;
  if (!notes) return; // the explorer never opened: a match with no tick
  try {
    const res = await fetch(replayPath(encodeURIComponent(id)));
    if (!res.ok) return;
    notes.useReplay(new Uint8Array(await res.arrayBuffer()));
    await notes.fromUrl(notesPath(encodeURIComponent(id)));
  } catch { /* the notes stay a reload away */ }
}

/** Follow a match in progress: wait (saying how it is going) until its first tick, then open the explorer on
 *  what there is and let the session grow it. `fallback`: where the finished replay is, if the stream cannot be had.
 *  `id`: the hosted match this is, if it is one. */
function follow(source: LiveSource, fallback?: string, stop: HTMLElement | null = null, id?: string, team?: TeamSource): void {
  let opened = false, failures = 0, connected = false, commented = false;
  source.onConnection((up) => { connected ||= up; });
  source.onError((_m, fatal) => {
    // Only a stream that never came up at all is given up on: one that drops is being re-made.
    if (opened || !fallback || connected || (!fatal && ++failures < 2)) return;
    // No stream, perhaps because the match is long over: its replay will do.
    opened = true;
    source.close();
    void load(fallback);
  });
  // Scripts find the session here from the start; `__arena` (which has it as `live`) is not there until the first tick.
  (window as unknown as { __live: unknown }).__live = new LiveSession(source, {
    onChange: (s) => {
      if (id && !commented && s.state.phase === 'done' && s.state.commentary?.state === 'done') { commented = true; void afterCommentary(id); }
      if (opened) return;
      const { head, detail } = liveText(s.state), over = s.state.phase === 'done' || s.state.phase === 'failed';
      say(`${head} · ${detail}${s.state.phase === 'done' ? ' · no ticks were recorded' : ''}`, over ? undefined : stop ?? undefined);
    },
    onReady: (session) => {
      opened = true;
      const model = session.model!, { header } = model.replay;
      // A team's viewer has no re-simulation: the server sends its side's sight with each tick.
      if (team) { void explore(model, () => team.sight!, session, null, undefined, team); return; }
      // The re-simulation starts from the lines so far, in this same turn, and the session sends it the rest.
      void explore(model, () => new WorkerResim(new Worker(new URL('./resim-worker.ts', import.meta.url), { type: 'module' }), { header, part: resimPart([...model.replay.designs, ...model.replay.cmds, ...model.replay.hashes, ...model.replay.ticks]) }), session, stop);
    },
  });
}

/** `bytes`: the replay file, when the match came from one (notes are checked against its digest). */
async function explore(model: ReplayModel, worker: () => ResimSource & Appendable, session?: LiveSession, stop: HTMLElement | null = null, bytes?: Uint8Array, team?: TeamSource): Promise<void> {
  message.hidden = true;

  const controller = new Controller(model.length, { x: model.map.width / 2, y: model.map.height / 2, zoom: 1 }, model.factions.length);
  controller.handClock = params.get('clock') === 'hand'; // time passes when __arena.controller.pass(ms) says so
  // Re-simulation, for the inspector: in a worker, or in the page if a worker cannot be had.
  let resim: (ResimSource & Appendable) | null = null;
  try { resim = worker(); }
  catch { try { resim = new LocalResim(model.replay); } catch { resim = null; } }
  if (resim) controller.attachResim(resim);
  session?.attach(controller, resim);
  const scene = new Scene(model, controller);
  await scene.init(document.getElementById('map') as HTMLCanvasElement, document.getElementById('stage')!);
  const ui = new Ui(model, controller, scene);
  if (!session) controller.useTimeline(timelineEvents(model));
  const timeline = new TimelineView(model, controller);
  new LiveView(controller, model.factions.map((f) => f.name), stop);
  if (session) new ActivityView(controller, model.factions);
  ui.fit();
  scene.onFrame(() => ui.flush());
  const feed = session?.feed ?? new AgentFeed(model.replay);
  const agents = new AgentPanel(feed, model, controller, document.getElementById('agents')!, document.getElementById('agents-toggle')!);
  scene.onFrame(() => agents.flush());
  const bubbles = new Bubbles(model, controller, scene, feed, document.getElementById('stage')!);
  scene.onFrame(() => bubbles.flush());
  // The game's sound (sound.ts): live, what each frame passed; for a video (?record), noted against the cut's clock.
  const sound = new GameSound(model);
  document.getElementById('agents-toggle')?.after(sound.button);
  if (params.get('record') !== null) sound.record();
  scene.onFrame(() => {
    const s = controller.state, cut = (window as unknown as { __cut?: { ms?: number } }).__cut;
    sound.frame(s.playing ? controller.time : s.tick, s.playing, s.speed, scene.ear(), (x, y) => scene.audible(x, y), cut?.ms);
    sound.aftermath(controller.aftermath, scene.ear(), (x, y) => scene.audible(x, y), cut?.ms);
  });
  // Commentary notes over the replay: ?notes=<url>, or a notes file dropped on the page.
  const notes = new NotesView(model, controller, scene, bytes ?? null);
  if (params.get('notes')) notesAsked = notes.fromUrl(params.get('notes')!).catch(() => false);

  // A link can open at a moment: ?t=1500&select=12&x=20&y=14&zoom=2&yaw=45&tilt=35&speed=4&play=1&inspect=1&view=0
  const num = (k: string) => (params.has(k) && Number.isFinite(Number(params.get(k))) ? Number(params.get(k)) : undefined);
  // A match in progress opens at its newest tick and stays with it, unless the link says where to be.
  if (session) controller.follow(true);
  const t = num('t'), select = num('select'), speed = num('speed'), cam = controller.state.camera;
  if (t !== undefined) controller.goTo(t);
  if (select !== undefined) controller.select(select);
  if (speed !== undefined && speed > 0) controller.setSpeed(speed);
  if (num('x') !== undefined || num('y') !== undefined || num('zoom') !== undefined) controller.setCamera(num('x') ?? cam.x, num('y') ?? cam.y, num('zoom') ?? cam.zoom);
  if (num('yaw') !== undefined || num('tilt') !== undefined) controller.setAngle(num('yaw') ?? cam.yaw, num('tilt') ?? cam.tilt);
  // ?agent=0 opens the agent panel on faction 0; ?agent=dms on the direct messages.
  const agent = params.get('agent');
  if (agent === 'dms') controller.showAgent('dms');
  else if (agent !== null && Number.isInteger(Number(agent)) && Number(agent) >= 0 && Number(agent) < model.factions.length) controller.showAgent(Number(agent));
  // ?view=0 draws the map as faction 0 knew it (fog and all); the agent panel's tab is chosen separately.
  const view = params.get('view');
  if (view !== null && view !== '' && Number.isInteger(Number(view))) controller.setView(Number(view));
  if (params.get('play') === '1') controller.play();
  if (params.get('inspect') === '1') controller.openInspector(true);
  if (team) teamMode(team, controller, ui);
  ui.flush();
  agents.flush();

  // How the viewer sits on its page (frame.ts): not for a recording, which shows the map and the cut alone.
  const record = params.get('record') === '1' || params.get('record') === 'wait';
  const frame = record ? null : new Frame(model, controller, scene, params, sound);
  if (session) frame?.attach(null, false); // a match in progress has no cut yet
  // The page around a live match shows how it stands (its score, clock and agents): told now and then, when it changed.
  // A team's viewer has no score to show: it does not know the other side's.
  if (session && frame && !team) {
    let told = '';
    const tell = () => {
      const score = liveScore(model, session.state), key = JSON.stringify(score);
      if (key !== told) { told = key; frame.live(score); }
    };
    tell();
    const timer = setInterval(() => { tell(); if (session.state.phase === 'done' || session.state.phase === 'failed') clearInterval(timer); }, 1000);
  }
  (window as unknown as { __arena: unknown }).__arena = { model, controller, scene, resim, timeline, feed, bubbles, notes, sight: scene.sight, live: session ?? null, frame, sound, ready: true };
}

async function load(url: string): Promise<void> {
  say('Loading the replay…');
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(String(res.status));
    await start(new Uint8Array(await res.arrayBuffer()));
  } catch { askForFile('No replay came with this page.'); }
}

/** A hosted match, by id: the explorer on its replay if it is over, or else following it live. */
async function watch(id: string): Promise<void> {
  say('LIVE · connecting…');
  // Only the admin may stop a match (Cloudflare Access says who that is): asked alongside the match itself.
  const admin = isAdmin();
  let info: MatchInfo | null = null;
  try {
    const res = await fetch(matchPath(encodeURIComponent(id)), { cache: 'no-store' });
    if (res.status === 404) { say('There is no match at this address.'); return; }
    if (res.ok) info = await res.json() as MatchInfo;
  } catch { /* the stream below says so if the server cannot be reached */ }
  if (info?.status === 'done' || info?.status === 'failed') {
    if (info.replayUrl) {
      // A match with a commentary: its notes are loaded with it, and its cut is one press away (unless it is playing).
      const c = info.commentary;
      if (c?.notesUrl && !params.has('notes')) params.set('notes', notesPath(encodeURIComponent(id)));
      // A finished match with a cut opens on it, playing (the sound button says if the browser keeps the voices
      // back until a press). `?cut=0` opens the explorer alone; a link to a moment (`?t=`) opens there, on the
      // timeline, with the cut a switch away.
      const ours = !!c?.shotsUrl && !params.has('shots') && params.get('cut') !== '0';
      if (ours) {
        params.set('shots', shotsPath(encodeURIComponent(id)));
        if (c!.voiceUrl) params.set('voice', voicePath(encodeURIComponent(id)));
        if (!params.has('t')) params.set('play', '1');
      }
      await load(info.replayUrl);
      if (c?.production === 'voicing' && params.get('cut') !== '0' && (ours || !params.has('shots'))) void voicesLater(id);
      if (c?.shotsUrl && !params.has('shots')) offerCut(id, !!c.notesUrl);
      return;
    }
    say(`This match failed${info.error ? `: ${info.error}` : ''}. It has no replay.`);
    return;
  }
  // The game is over and its replay saved or to be had, though the agents' debriefs or the commentary go on: played
  // from the start like any finished match, not followed at its end. Its cut is offered once it is written.
  if (info && wrappingUp(info) && info.replayUrl) {
    await load(info.replayUrl);
    if (info.commentary && info.commentary.state !== 'failed') void afterCommentary(id, WRAP_UP_POLLS, WRAP_UP_POLL_MS);
    return;
  }
  // Live. Until its first tick, the map as it opens stands behind the words.
  showOpening(message, id, info);
  // If the stream cannot be had after all (the match ended a while ago), its replay will do.
  await named;
  const ws = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${matchPath(encodeURIComponent(id))}/live`;
  follow(new SocketSource(ws), replayPath(encodeURIComponent(id)), (await admin) ? stopButton(id) : null, id);
}

// A page at /m/<id> (or ?match=<id>) is a hosted match on this origin; ?live=<replay-url>&rate= plays a recorded
// replay as if it were live (rate: ticks a second; batch: ticks per message; prep: milliseconds of prep phase;
// hold: stop feeding at that tick until __arena.live.source.resume(); feed=hand: send nothing but the prep status
// until __arena.live.source.send(batches); join: a watcher joining at that tick, sent the match so far as history
// first). Otherwise ?replay=<url>. ?clock=hand stops playback following the
// frames drawn: see Controller.handClock.
/** A team's own viewer: the map only as its side knew it, its own agent's turns, and its clock. */
function teamMode(team: TeamSource, controller: Controller, ui: Ui): void {
  controller.lockView(team.faction ?? 0);
  ui.forSide(team.faction ?? 0);
  controller.showAgent(team.faction ?? 0);
  const clock = document.createElement('div');
  clock.className = 'team-clock';
  clock.setAttribute('role', 'status');
  clock.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:128px;z-index:30;padding:6px 12px;border-radius:6px;background:rgba(10,12,16,.82);color:#e8e6e1;font:600 13px/1.3 system-ui,sans-serif;pointer-events:none';
  clock.textContent = 'Your side\'s view: only what your base and linked bots have seen';
  document.body.append(clock);
  let last: Parameters<typeof clockText>[0] | null = null, timer = 0;
  team.onClock((c) => { last = c; clock.textContent = clockText(c, Date.now()); });
  timer = window.setInterval(() => { if (last) clock.textContent = clockText(last, Date.now()); }, 1000);
  team.onEnd(({ matchUrl }) => {
    window.clearInterval(timer);
    clock.style.pointerEvents = 'auto';
    clock.replaceChildren('The match is over. ', ...(matchUrl ? [Object.assign(document.createElement('a'), { href: matchUrl, textContent: 'See the whole match and its replay', style: 'color:inherit' })] : []));
  });
}

/** A team's own viewer, from the link `orewar view` prints: its match as its side knows it, live. */
function teamView(code: string, key: string): void {
  say('Your team\'s view · connecting…');
  const source = new TeamSource(code, key);
  let opened = false;
  source.onLines(() => { opened = true; });
  source.onWaiting((text) => { if (!opened) say(`${text} Your view opens when the match begins.`); });
  source.onEnd(({ matchUrl, text }) => {
    if (opened) return;
    const link = matchUrl ? Object.assign(document.createElement('a'), { href: matchUrl, textContent: 'See the match and its replay' }) : undefined;
    say(text ?? 'The match is over.', link);
  });
  source.onError((m, fatal) => { if (fatal) say(m); });
  void named.then(() => follow(source, undefined, null, undefined, source));
}

const team = teamPage(location.pathname, location.hash);
const match = team ? null : params.get('match') ?? /^\/m\/([^/]+)\/?$/.exec(location.pathname)?.[1] ?? null;
// The players' labels name the sides as the pages do (model.ts). They are asked for only where the site's API is
// there to answer: a hosted match, or a replay from its API. Elsewhere, or if the list is slow or missing, the
// tidied model ids name them.
const NAMES_WAIT_MS = 2_000;
const fromApi = (url: string | null) => !!url && new URL(url, location.href).origin === location.origin && new URL(url, location.href).pathname.startsWith('/api/');
const named = match || fromApi(params.get('replay')) || fromApi(params.get('live'))
  ? Promise.race([loadModelNames(), new Promise((ok) => setTimeout(ok, NAMES_WAIT_MS))]) : Promise.resolve();
const number = (k: string) => (params.get(k) && Number.isFinite(Number(params.get(k))) ? Number(params.get(k)) : undefined);
if (team) teamView(team.code, team.key);
else if (match) void watch(match);
else if (params.get('live')) {
  say('LIVE · connecting…');
  void named.then(() => DevSource.fetch(params.get('live')!, { rate: number('rate'), batch: number('batch'), prepMs: number('prep'), holdAt: number('hold'), activity: params.get('agents') === 'live', byHand: params.get('feed') === 'hand', join: number('join') })
    .then((source) => follow(source), () => askForFile('That replay could not be fetched.')));
} else void load(params.get('replay') ?? 'replay.gz');
