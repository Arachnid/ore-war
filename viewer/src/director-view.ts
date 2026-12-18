// Director mode: plays a shots file (a cut of the match, see src/commentary/shots.ts) over the explorer.
// `?shots=<url>` beside the usual replay; `&play=1` starts it at once; `&record=1` is for a recorder: nothing on
// the page but the map, the caption and the title card, the cut starts by itself, and `window.__cut` says how far
// it has got; `&record=wait` is the same, but the cut waits on its title card until a script calls
// `window.__cutStart()`, so that a recorder can begin its video on the cut's first frame. The Director keeps the clock and says what should be on screen; this file makes the viewer show it,
// acting only through the controller. While the cut is paused the explorer is the viewer's own again.
// A shots file is written by a model: its title and narration go on the page as text, never as HTML.
// The elements and their styles are made here, so the page itself does not change.
import { commentaryByline } from '../../src/commentary/cards';
import { replayNames } from '../../src/commentary/digest';
import { CameraSpring, Director, finaleOf, playSpeed, resolveCamera, uprightTurn, validateShots, type DirectorState, type ShotsFile } from '../../src/commentary/shots';
import { TICKS_PER_SECOND, type Controller } from './controller';
import { CutGraphics } from './cut-graphics';
import { CutNotes } from './cut-notes';
import { CutVoice } from './cut-voice';
import { ICONS } from './icons';
import type { ReplayModel } from './model';
import { CELL, type Scene } from './scene';
import { AHEAD_SECONDS } from './sight';

const STYLE = `
  #cut-title { position: absolute; inset: 0; z-index: 6; display: grid; place-content: center; justify-items: center; gap: 14px; padding: 0 8%; text-align: center; background: radial-gradient(ellipse at center, rgba(26, 20, 16, 0.86), rgba(26, 20, 16, 0.96)); pointer-events: none; }
  #cut-title .logo { height: 54px; width: auto; }
  #cut-title h1 { margin: 0; font-size: 44px; line-height: 1.15; letter-spacing: 0.01em; color: #FAFAF8; overflow-wrap: anywhere; border-bottom: 4px solid #D4651D; padding-bottom: 12px; }
  #cut-title .versus { display: flex; flex-wrap: wrap; justify-content: center; align-items: baseline; gap: 6px 14px; font-size: 22px; font-weight: 700; }
  #cut-title .versus i { font-style: normal; font-size: 15px; font-weight: 400; color: var(--dim); text-transform: uppercase; letter-spacing: 0.1em; }
  #cut-title .versus b { color: var(--c); }
  #cut-title .by { color: var(--dim); font-size: 14px; overflow-wrap: anywhere; }
  #cut-caption { position: absolute; left: 50%; bottom: 52px; z-index: 7; transform: translateX(-50%); width: max-content; max-width: min(900px, 86%); background: rgba(14, 16, 19, 0.9); border: 1px solid var(--edge-hi); border-radius: 3px; padding: 8px 16px; font-size: 17px; line-height: 1.4; text-align: center; white-space: pre-wrap; overflow-wrap: anywhere; pointer-events: none; }
  #cut-bar { position: absolute; left: 50%; bottom: 8px; z-index: 7; transform: translateX(-50%); display: flex; align-items: center; gap: 8px; background: rgba(26, 30, 36, 0.95); border: 1px solid var(--edge-hi); border-radius: 3px; padding: 4px 8px; white-space: nowrap; }
  #cut-bar button { background: #2a3038; border: 1px solid var(--edge-hi); border-radius: 3px; height: 26px; min-width: 64px; padding: 0 8px; cursor: pointer; }
  #cut-bar button:hover { background: #343c47; }
  #cut-bar button.icon { display: grid; place-items: center; width: 34px; min-width: 0; height: 30px; padding: 0; color: #fff; }
  #cut-bar button.icon[aria-pressed="false"] { color: var(--dim); }
  #cut-bar input { width: 180px; margin: 0; accent-color: var(--accent); }
  #cut-bar span { color: var(--dim); font-size: 12px; min-width: 150px; }
  #cut-caption .who { font-weight: 700; margin-right: 0.5em; }
  #cut-title[hidden], #cut-caption[hidden] { display: none; }
  body.record #app { grid-template-rows: 1fr; }
  body.record #top, body.record #transport, body.record #hud, body.record #cut-bar, body.record #banner, body.record #inspector,
  body.record #viewnote, body.record #resim, body.record #agents, body.record #live { display: none !important; }
  body.record #map { cursor: none; }
  body.record #cut-caption { bottom: 28px; font-size: 20px; }
  @media (orientation: portrait) and (min-width: 600px) {
    body.record #cut-caption { bottom: 8%; font-size: 32px; max-width: 90%; }
    body.record #cut-title h1 { font-size: 60px; }
    body.record #cut-title .logo { height: 80px; }
    body.record #cut-title .versus { font-size: 34px; }
    body.record #cut-title .versus i { font-size: 22px; }
    body.record #cut-title .by { font-size: 22px; }
  }
`;
/** A tab that was hidden comes back to where the cut was, not to where the clock says: no frame counts for more. */
const MAX_FRAME_MS = 250;
/** A recording waits this long at most for a faction's view of the first frame before it starts regardless. */
const START_WAIT_MS = 10_000;
/** In the browser, how long a cut waits on a shot seen through a faction's eyes for that view to be worked out
 *  (the re-simulation can take seconds to reach a late tick), rather than play the shot over fog. */
export const VIEW_WAIT_MS = 12_000;
/** Faction views worked out before a recording starts, at most: the first frame of every shot, and what is left for the frames after. */
const WARM_VIEWS = 600;
const clock = (ms: number) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/** What a recorder reads at `window.__cut`. `error`: why there is no cut to play. `ready` (with `record=wait`
 *  only): the cut is waiting for `__cutStart()`, and its first frame is drawn as it will be. */
/** Where the listener's choice of captions is kept. */
const CAPTIONS_KEY = 'orewar.captions';
function readCaptions(): boolean { try { return localStorage.getItem(CAPTIONS_KEY) !== 'off'; } catch { return true; } }

export interface CutProgress { done: boolean; shot: number; ms: number; total: number; error?: string; ready?: boolean }
const publish = (cut: CutProgress) => { (window as unknown as { __cut: CutProgress }).__cut = cut; };

export class DirectorView {
  private card = document.createElement('div');
  private heading = document.createElement('h1');
  private byline = document.createElement('span');
  private versus = document.createElement('div');
  private caption = document.createElement('div');
  private captionKey = '';
  private bar = document.createElement('div');
  private playButton = document.createElement('button');
  private captionsButton = document.createElement('button');
  /** The listener's choice: captions shown (the default) or not. Kept for the next visit. A recording always has them. */
  private captionsOn = readCaptions();
  /** A recording draws the captions unless told not to (`&captions=0`). */
  recordCaptions = true;
  private shownPlay = '';
  private scrub = document.createElement('input');
  private label = document.createElement('span');
  /** The frame each followed unit is first on the map, so a shot from before it was built can look where it will be. */
  private firstFrame = new Map<number, number>();
  private lastFrameAt = performance.now();
  /** Where the cut stood when the viewer was last made to show it. While the cut is paused the viewer is told
   *  again only when this changes (a seek, a pause, by a button or a script), and is otherwise left alone. */
  private applied = { ms: -1, playing: false };
  /** A recording is waiting to start, until this time at the latest. */
  private startBy: number | null = null;
  /** A recording that waits to be told to start (`record=wait`) has not been told yet. */
  private held = false;
  /** Faction views for the shots of a recording are still being worked out (see `warm`). */
  private warming = false;
  private warmed = false;
  /** Since when a cut played in the browser has stood still waiting for a faction's view (see `waitsForView`). */
  private viewWaitSince: number | null = null;
  /** The camera on a followed unit, and the shot and moment of the cut it was last stepped to. */
  private readonly spring = new CameraSpring();
  private springAt = { shot: -1, ms: 0 };
  /** The notes the shot on screen names: marked on the map and listed over the caption (cut-notes.ts). */
  private notes: CutNotes;
  /** The scoreboard, faction cards, quote cards and callouts (cut-graphics.ts). */
  private graphics: CutGraphics;
  private tick = () => this.frame();

  /** The commentators' voices, for a voiced cut played in the browser (cut-voice.ts). */
  readonly voice: CutVoice | null;
  constructor(private model: ReplayModel, private ctl: Controller, private scene: Scene, readonly director: Director, readonly record = false, voiceBase: string | null = null) {
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.append(style);
    const stage = document.getElementById('stage')!;
    this.card.id = 'cut-title'; this.card.hidden = true;
    // The title card in the house style: the logo, the title, who is playing whom in their colours, and who wrote it.
    const logo = document.createElement('img');
    logo.className = 'logo'; logo.src = '/brand/logo.svg'; logo.alt = 'Ore Wars';
    this.versus.className = 'versus';
    model.factions.forEach((f, i) => {
      if (i) { const vs = document.createElement('i'); vs.textContent = 'vs'; this.versus.append(vs); }
      const name = document.createElement('b');
      name.textContent = f.name; name.style.setProperty('--c', `#${f.colour.toString(16).padStart(6, '0')}`);
      this.versus.append(name);
    });
    this.byline.className = 'by';
    this.card.append(logo, this.heading, this.versus, this.byline);
    this.caption.id = 'cut-caption'; this.caption.hidden = true;
    this.caption.setAttribute('role', 'status');
    this.bar.id = 'cut-bar';
    this.bar.setAttribute('role', 'group');
    this.bar.setAttribute('aria-label', 'The cut');
    this.playButton.id = 'cut-play'; this.playButton.className = 'icon';
    this.playButton.addEventListener('click', () => director.toggle());
    const restart = document.createElement('button');
    restart.id = 'cut-restart'; restart.className = 'icon'; restart.innerHTML = ICONS.restart;
    restart.title = 'Play the cut from its start'; restart.setAttribute('aria-label', 'Restart');
    restart.addEventListener('click', () => director.restart());
    this.scrub.id = 'cut-scrub'; this.scrub.type = 'range';
    // The bar runs over the whole cut, in milliseconds: a drag goes to any moment, inside a shot too. The shots'
    // starts are marked along it.
    this.scrub.min = '0'; this.scrub.max = String(director.total); this.scrub.step = 'any';
    this.scrub.setAttribute('aria-label', 'Position in the cut');
    const marks = document.createElement('datalist');
    marks.id = 'cut-shot-starts';
    for (const ms of director.starts) { const o = document.createElement('option'); o.value = String(ms); marks.append(o); }
    this.scrub.setAttribute('list', marks.id);
    this.bar.append(marks);
    this.scrub.addEventListener('input', () => director.seekMs(Number(this.scrub.value)));
    this.label.id = 'cut-where'; this.label.className = 'mono';
    this.captionsButton.id = 'cut-captions'; this.captionsButton.className = 'icon';
    this.captionsButton.addEventListener('click', () => this.setCaptions(!this.captionsOn));
    this.showCaptionsButton();
    this.bar.append(this.playButton, restart, this.captionsButton, this.scrub, this.label);
    // Voices only where someone listens: a recording gets its soundtrack from the clips afterwards.
    const voiced = director.file.shots.some((s) => s.lines?.some((l) => l.audio));
    this.voice = voiceBase && voiced && !record ? new CutVoice(director.file, voiceBase) : null;
    if (this.voice) this.bar.insertBefore(this.voice.button, this.label);
    stage.append(this.card, this.caption, this.bar);
    this.notes = new CutNotes(ctl, director.file, this.caption);
    this.graphics = new CutGraphics(model, scene, stage, (id, time) => this.unitAt(id, time));
    if (record) {
      // Everything but the map goes; the map takes the page.
      document.body.classList.add('record');
      scene.resize();
    }
    // Before the scene's own tick, so that what it draws this frame is what the cut wants this frame.
    scene.beforeFrame(this.tick);
    this.frame();
  }

  /** Show or hide the captions, and remember the choice. */
  setCaptions(on: boolean): void {
    this.captionsOn = on;
    try { localStorage.setItem(CAPTIONS_KEY, on ? 'on' : 'off'); } catch { /* storage refused: the choice lasts this visit */ }
    this.showCaptionsButton();
    this.caption.hidden = !this.director.state.caption || (!on && !this.record);
  }

  private showCaptionsButton(): void {
    const b = this.captionsButton;
    b.innerHTML = this.captionsOn ? ICONS.captionsOn : ICONS.captionsOff;
    b.setAttribute('aria-pressed', String(this.captionsOn));
    b.setAttribute('aria-label', 'Captions');
    b.title = this.captionsOn ? 'Hide the captions' : 'Show the captions';
  }

  /** Start the cut. For a recording: as soon as the first frame's view (if it is a faction's) has been worked out. */
  start(): void {
    this.held = false;
    if (this.record) { this.startBy = performance.now() + START_WAIT_MS; this.warm(); }
    else this.director.play();
  }

  /** Wait for `start()` and say so at `__cut.ready`: for a recorder that starts its video first. */
  hold(): void { this.held = true; this.warm(); }

  /** Ask now for each faction's view of the start of every shot that shows one, so that it is there when the
   *  shot begins and the cut between two shots shows no frames of fog while the re-simulation answers. For a
   *  shot that plays, as many frames as the viewer would ask ahead for at its speed, while WARM_VIEWS lasts. */
  private warm(): void {
    if (this.warmed) return;
    this.warmed = true;
    const asked = new Set<string>(), jobs: Promise<void>[] = [];
    let left = WARM_VIEWS;
    for (const shot of this.director.file.shots) {
      const key = `${shot.view}:${shot.from}`;
      if (typeof shot.view !== 'number' || asked.has(key)) continue;
      asked.add(key);
      const count = Math.max(1, Math.min(left, shot.to - shot.from + 1, Math.ceil(playSpeed(shot) * AHEAD_SECONDS)));
      left -= count;
      jobs.push(this.scene.sight.warm(shot.view, shot.from, count));
    }
    this.warming = jobs.length > 0;
    void Promise.allSettled(jobs).then(() => { this.warming = false; });
  }

  /** Take the cut off the page, as when another is to play in its place. The viewer stays as it is. */
  destroy(): void {
    this.scene.removeBeforeFrame(this.tick);
    this.director.pause();
    for (const el of [this.card, this.caption, this.bar]) el.remove();
    this.notes.destroy();
    this.graphics.destroy();
    this.voice?.destroy();
  }

  /** Pause the cut and show its moment now, not on the next frame, so that whatever the viewer is told next
   *  (a moment to go to, the inspector closed) is not undone by that frame. */
  pause(): void {
    this.director.pause();
    const s = this.director.state;
    this.apply(s);
    this.applied = { ms: s.ms, playing: s.playing };
  }

  /** Show the cut's moment again, as when the map's part of the page has changed size: the camera's fit depends on it. */
  refresh(): void { this.applied = { ms: -1, playing: this.applied.playing }; }

  /** The map shows what it should for the moment on screen: the truth; or a faction's view of the very tick shown,
   *  not one held from a frame or two away while the re-simulation catches up; or that view cannot be had. */
  viewSettled(): boolean {
    const n = this.scene.sight.now();
    return n.faction === null || n.error !== null || (!n.waiting && n.lag === 0);
  }

  /** Wait (at most `timeoutMs`) until `viewSettled`. A recording calls this before each frame it takes, so that a shot
   *  seen through a faction's eyes is drawn from that faction's view of each frame, however long the re-simulation
   *  takes: in the viewer the view may trail playback by a frame or two, in a video never. Says whether it waited
   *  (and so whether the map must be drawn again before the frame is taken). */
  async settle(timeoutMs = 10_000): Promise<boolean> {
    if (this.viewSettled()) return false;
    const until = performance.now() + timeoutMs, sight = this.scene.sight;
    await new Promise<void>((ok) => {
      let off = () => {};
      const check = () => { if (this.viewSettled() || performance.now() >= until) { off(); clearInterval(poll); ok(); } };
      off = sight.onUpdate(check);
      const poll = setInterval(check, 50);
    });
    return true;
  }

  /** Let this many milliseconds of the cut pass. With `?clock=hand` this is the only way its time moves, so a test
   *  or a script sees every stretch of the cut drawn however slowly the machine draws; the next frame shows it. */
  pass(ms: number): void { if (this.director.playing) this.director.advance(ms); }

  /** Once per drawn frame: move the cut on by the time that has passed and make the viewer show it. */
  private frame(): void {
    const now = performance.now(), passed = now - this.lastFrameAt, was = this.director.playing;
    this.lastFrameAt = now;
    let holding = false;
    if (this.startBy !== null && ((!this.warming && !this.scene.sight.now().waiting) || now >= this.startBy)) { this.startBy = null; this.director.play(); }
    // A recording keeps to the clock whatever a frame took, so that it ends when it should.
    // (With the clock in hand, `?clock=hand`, drawn frames move nothing: see `pass`.)
    else if (was && !this.ctl.handClock && !(holding = this.waitsForView(now))) this.director.advance(this.record ? passed : Math.min(passed, MAX_FRAME_MS));
    // Played in the browser, the faction views are asked for once the cut first plays, however it was started.
    if (this.director.playing && !this.warmed && this.ctl.resimSource) this.warm();
    const s = this.director.state;
    if (s.playing || s.ms !== this.applied.ms || s.playing !== this.applied.playing) this.apply(s);
    this.applied = { ms: s.ms, playing: s.playing };
    // Every frame: a callout follows its unit, and the camera may be turning.
    this.graphics.show(s, s.time);
    this.voice?.show(holding ? { ...s, playing: false } : s); // no voice runs ahead of a shot that waits for its view
    publish({ done: s.done, shot: s.shot, ms: Math.round(s.ms), total: Math.round(s.total), ...(this.held ? { ready: !this.warming && !this.scene.sight.now().waiting } : {}) });
  }

  /** Played in the browser (a recording waits frame by frame instead: `settle`), a shot seen through a faction's
   *  eyes holds its clock, voices included, until that view has arrived, for at most VIEW_WAIT_MS: otherwise a still
   *  shot of a late tick can be over before the re-simulation gets there, and shows only fog. */
  private waitsForView(now: number): boolean {
    const n = this.scene.sight.now();
    if (this.record || typeof this.director.state.view !== 'number' || !n.waiting || n.error !== null) { this.viewWaitSince = null; return false; }
    this.viewWaitSince ??= now;
    return now - this.viewWaitSince < VIEW_WAIT_MS;
  }

  /** Where a unit is at a playback position, in cells: between two frames while it moves, where it was last on
   *  the map once it is gone, where it first appears if it is not built yet. Null for a unit the replay never had. */
  private unitAt(id: number, time: number): { x: number; y: number } | null {
    const known = this.model.known(id);
    if (!known) return null;
    let first = this.firstFrame.get(id);
    if (first === undefined) {
      first = 0;
      while (!this.model.unit(first, id)) first++;
      this.firstFrame.set(id, first);
    }
    const frame = Math.max(first, Math.min(known.lastFrame, Math.floor(time + 1e-9)));
    const a = this.model.unit(frame, id) ?? this.model.unit(known.lastFrame, id)!; // a unit is on the map from its first frame to its last
    const b = frame + 1 <= known.lastFrame && time > frame ? this.model.unit(frame + 1, id) : undefined;
    const part = Math.min(1, time - frame);
    return b ? { x: a.x + (b.x - a.x) * part, y: a.y + (b.y - a.y) * part } : { x: a.x, y: a.y };
  }

  /** Make the viewer show a moment of the cut. */
  private apply(s: DirectorState): void {
    const ctl = this.ctl, playing = s.playing && s.moving;
    // On the last tick the cut keeps the time, so a base that fell then blows up as the cut stands on it.
    ctl.setAftermath(s.after);
    if (ctl.state.view !== s.view) ctl.setView(s.view);
    if (ctl.state.selected !== s.select) ctl.select(s.select);
    const inspect = s.select !== null && !this.record;
    if (ctl.state.inspector !== inspect) ctl.openInspector(inspect);
    if (playing) {
      // The controller plays at the shot's speed and the scene moves it on each frame; it is put where the
      // cut's own clock says it should be once that has happened, so the two cannot drift apart.
      const rate = s.speed / TICKS_PER_SECOND, step = (this.scene.deltaMS / 1000) * s.speed;
      if (ctl.state.speed !== rate) ctl.setSpeed(rate);
      if (!ctl.state.playing) { ctl.goTo(s.tick); ctl.play(); }
      ctl.time = s.time - step;
      if (ctl.handClock) { ctl.time = s.time; ctl.pass(0); } // no frame will move the controller on: put it there now
    } else {
      if (ctl.state.playing) ctl.pause();
      if (ctl.state.tick !== s.tick) ctl.goTo(s.tick);
    }
    // The angle first: how much of the map fits the view depends on where the camera stands.
    // An upright view of a wide map turns a quarter, so the map runs up the screen (uprightTurn).
    const had = ctl.state.camera, { width, height } = this.scene.screen, map = this.model.map;
    // An upright recording is watched at a phone's width, about half its size: the names over the units grow to match.
    this.scene.labelScale = this.record && height > width * 1.15 && width >= 600 ? 1.6 : 1;
    const yaw = ((s.yaw + uprightTurn({ width, height }, map)) % 360 + 540) % 360 - 180;
    if (Math.abs(had.yaw - yaw) > 1e-9 || had.tilt !== s.tilt) ctl.setAngle(yaw, s.tilt);
    const unit = 'follow' in s.camera ? this.unitAt(s.camera.follow, playing ? s.time : s.tick) : null;
    const want = resolveCamera(s.camera, { width, height, cell: CELL, fit: (cols, rows) => this.scene.fitBox(cols, rows) }, map, unit), have = ctl.state.camera;
    // A followed unit is followed on a spring, stepped by the cut's clock (so a video is the same every time it is
    // made); a new shot, a seek or a camera that follows nothing goes straight to its place.
    const glide = unit !== null && s.phase === 'shot' && s.shot === this.springAt.shot;
    const cam = glide ? this.spring.step(want, s.ms - this.springAt.ms) : this.spring.snap(want);
    this.springAt = { shot: s.phase === 'shot' ? s.shot : -1, ms: s.ms };
    if (cam.x !== have.x || cam.y !== have.y || cam.zoom !== have.zoom) ctl.setCamera(cam.x, cam.y, cam.zoom);

    // Text from the shots file: as text.
    if (this.heading.textContent !== s.title) { this.heading.textContent = s.title; this.byline.textContent = s.title ? commentaryByline(this.director.file.author) : ''; }
    this.card.hidden = !s.title;
    // A line goes up with its speaker's name, in their colour. Names and lines are a model's text: as text.
    const key = `${s.line ? `${s.line.name}|${s.line.colour}` : ''}|${s.caption}`;
    if (this.captionKey !== key) {
      this.captionKey = key;
      this.caption.replaceChildren();
      if (s.line?.name && s.caption) {
        const who = document.createElement('span');
        who.className = 'who';
        who.textContent = s.line.name;
        if (s.line.colour) who.style.color = s.line.colour;
        this.caption.append(who);
      }
      this.caption.append(document.createTextNode(s.caption));
    }
    this.caption.hidden = !s.caption || (this.record ? !this.recordCaptions : !this.captionsOn);
    const play = s.playing ? 'pause' : s.done ? 'again' : 'play';
    if (play !== this.shownPlay) {
      this.shownPlay = play;
      this.playButton.innerHTML = s.playing ? ICONS.pause : ICONS.play;
      this.playButton.setAttribute('aria-label', s.playing ? 'Pause' : 'Play');
      this.playButton.title = s.playing ? 'Pause the cut and look around' : s.done ? 'Play the cut again' : 'Play the cut';
    }
    this.scrub.value = String(s.ms);
    this.scrub.setAttribute('aria-valuetext', `${clock(s.ms)} of ${clock(s.total)}`);
    this.label.textContent = `${s.phase === 'title' ? 'title' : `shot ${s.shot + 1} / ${this.director.file.shots.length}`} · ${clock(s.ms)} / ${clock(s.total)}`;
    this.bar.dataset.phase = s.phase;
    this.bar.dataset.shot = String(s.shot);
    this.bar.dataset.notes = s.notes.join(',');
    this.notes.show(s.phase === 'title' ? [] : s.notes); // after the caption, which the card sits above
  }
}

/** What `openCut` needs of the page once the explorer is up. */
export interface CutHost { model: ReplayModel; controller: Controller; scene: Scene }

/** Say on the page why there is no cut, in place of the map. A recorder reads the same at `__cut.error`. */
function refuse(message: HTMLElement, why: string, details: string[], record: boolean): null {
  const head = document.createElement('div');
  head.textContent = why;
  const list = document.createElement('ul');
  list.style.cssText = 'margin: 0; padding: 0; list-style: none; color: var(--dim); max-width: 80ch;';
  for (const d of details.slice(0, 8)) { const li = document.createElement('li'); li.textContent = d; list.append(li); }
  if (details.length > 8) { const li = document.createElement('li'); li.textContent = `and ${details.length - 8} more`; list.append(li); }
  const kids: Node[] = [head, list];
  if (!record) {
    const button = document.createElement('button');
    button.textContent = 'Watch the replay without it';
    button.style.justifySelf = 'center';
    button.addEventListener('click', () => { message.hidden = true; });
    kids.push(button);
  }
  message.replaceChildren(...kids);
  message.dataset.cut = 'refused';
  message.hidden = false;
  publish({ done: false, shot: 0, ms: 0, total: 0, error: [why, ...details].join(' ') });
  return null;
}

/**
 * If the page was asked for a cut (`?shots=<url>`), fetch the shots file, check it and that it belongs to this
 * replay, and play it over the explorer. `bytes`: the replay file as it was loaded. A file that fails either
 * check is refused, with the reasons on the page. Gives the director's view, or null when there is no cut.
 */
export async function openCut(params: URLSearchParams, bytes: Uint8Array, host: CutHost, message: HTMLElement): Promise<DirectorView | null> {
  const url = params.get('shots'), mode = params.get('record'), record = mode === '1' || mode === 'wait';
  if (!url) return null;
  let file: ShotsFile;
  try {
    let input: unknown;
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`the server answered ${res.status}`);
      const text = await res.text();
      if (text.length > 2_000_000) throw new Error('it is too large');
      input = JSON.parse(text);
    } catch (e) { return refuse(message, 'The shots file could not be read.', [(e as Error).message], record); }
    // In this order, so that a file for another replay is called that, and not faulted for ticks this replay lacks.
    const loose = validateShots(input), finale = finaleOf(host.model.replay.ticks);
    if (!loose.ok) return refuse(message, 'This shots file cannot be played:', loose.errors, record);
    const names = await replayNames(bytes);
    if (!names.includes(loose.file.replay)) return refuse(message, 'This shots file was made for another replay.', [`It names replay ${loose.file.replay.slice(0, 16)}…; this one is ${names[0]!.slice(0, 16)}….`], record);
    const strict = validateShots(input, { length: host.model.length, factions: host.model.factions.length, finale });
    if (!strict.ok) return refuse(message, 'This shots file cannot be played:', strict.errors, record);
    file = strict.file;
  } catch (e) { return refuse(message, 'The shots file could not be checked.', [(e as Error).message], record); }
  // `&voice=<folder>`: where a voiced cut's clips are, on this server (a path from its root).
  const voice = params.get('voice');
  const view = new DirectorView(host.model, host.controller, host.scene, new Director(file, { end: host.model.length - 1 }), record, voice && /^\/(?!\/)/.test(voice) ? voice : null);
  // `&captions=0` on a recording: the words are not drawn on the picture; the video carries them as subtitles (render.ts).
  if (record && params.get('captions') === '0') view.recordCaptions = false;
  if (mode === 'wait') { view.hold(); (window as unknown as { __cutStart: () => void }).__cutStart = () => view.start(); }
  else if (record || params.get('play') === '1') view.start();
  return view;
}
