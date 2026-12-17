// How the viewer sits on a page. Two sizes: `?frame=small` is the small viewer on a match's page (muted at first,
// with only Play/Pause and Mute to press; a press anywhere else asks the page to open it full screen), and full,
// which is every other viewer page. Two
// views: Highlights (mode `commentary`) plays the commentator's cut, and Full match (mode `timeline`) is the
// explorer, free to scrub and look around. A
// switch between the two is in the bar at the top, with the site's name (a link home) and, when the viewer is in a
// page that can shrink it again, a Shrink button. One Mute button in the bar (or on the small viewer) silences
// the game's sound and the commentators' voices together; the listener's choice is kept between visits.
//
// A page that holds the viewer in a frame talks to it with messages of this one shape (same origin only):
//   to the viewer:   { oreWar: 'layout', layout: 'small' | 'full' }, { oreWar: 'mode', mode }, { oreWar: 'goto', tick },
//                    { oreWar: 'toggle' } (play or pause: Space pressed on the page around it)
//   from the viewer: { oreWar: 'ready', mode, cut }, { oreWar: 'expand' }, { oreWar: 'shrink' }, { oreWar: 'mode', mode, cut },
//                    and while a match is live { oreWar: 'live', score } now and then (how it stands: LiveScore)
// The view and size are on <body> as classes (layout-small / layout-full, mode-commentary / mode-timeline), and
// the styles in frame.css lay the page out from them.
import { shotAtTick } from '../../src/commentary/shots';
import type { Controller } from './controller';
import type { DirectorView } from './director-view';
import './frame.css';
import type { ReplayModel } from './model';
import type { Scene } from './scene';
import type { GameSound } from './sound';
import { ICONS } from './icons';

export type Layout = 'small' | 'full';
export type Mode = 'commentary' | 'timeline';
export type FrameMessage =
  | { oreWar: 'layout'; layout: Layout }
  | { oreWar: 'mode'; mode: Mode; cut?: boolean }
  | { oreWar: 'goto'; tick: number }
  | { oreWar: 'toggle' }
  | { oreWar: 'ready'; mode: Mode; cut: boolean }
  | { oreWar: 'expand' }
  | { oreWar: 'shrink' }
  | { oreWar: 'live'; score: LiveScore };

/** How a live match stands at the newest tick the viewer has, for the page around it: the runner's phase, tick
 *  and spend (dollars per side, null with no list price), and each side's base, bots, kills and wake-ups so far. */
export interface LiveScore {
  phase: string; tick: number; tickCap: number;
  sides: { alive: boolean; baseHp: number; bots: number; kills: number; wakes: number; usd: number | null }[];
}

export function liveScore(model: ReplayModel, live: { phase: string; tick: number; tickCap: number; spend: readonly (number | null)[] }): LiveScore {
  const standing = model.length ? model.standing(model.length - 1) : [];
  return {
    phase: live.phase, tick: live.tick, tickCap: live.tickCap,
    sides: standing.map((s, i) => ({ alive: s.alive, baseHp: s.baseHp, bots: s.bots, kills: s.kills, wakes: model.replay.wakes.filter((w) => w.faction === i).length, usd: live.spend[i] ?? null })),
  };
}

/** The speed the small viewer plays a match at when it has no cut to play: ticks a second over ten. */
const SMALL_SPEED = 4;
/** Narrow or upright screens put the caption and the cut's controls under the map instead of over it. */
const STACKED = '(max-width: 700px), (max-aspect-ratio: 1/1)';
/** A phone, upright or on its side: each drawer covers most of the map (frame.css), so one is open at a time. */
const PHONE = '(max-width: 700px), (max-height: 500px)';
/** Where the listener's choice of sound is kept (sound.ts keeps it under the same name). */
const SOUND_KEY = 'orewar.sound';
function safeStorage(): Pick<Storage, 'getItem' | 'setItem'> | null { try { return localStorage; } catch { return null; } }

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}

/** A message from a page of this origin in the shape above, or null. */
export function frameMessage(data: unknown): FrameMessage | null {
  if (!data || typeof data !== 'object') return null;
  const m = data as Record<string, unknown>;
  if (m.oreWar === 'layout' && (m.layout === 'small' || m.layout === 'full')) return { oreWar: 'layout', layout: m.layout };
  if (m.oreWar === 'mode' && (m.mode === 'commentary' || m.mode === 'timeline')) return { oreWar: 'mode', mode: m.mode };
  if (m.oreWar === 'goto' && typeof m.tick === 'number' && Number.isFinite(m.tick)) return { oreWar: 'goto', tick: m.tick };
  if (m.oreWar === 'toggle') return { oreWar: 'toggle' };
  return null;
}

export class Frame {
  layout: Layout;
  mode: Mode = 'timeline';
  private director: DirectorView | null = null;
  readonly bar = el('header', { id: 'bar' });
  private title = el('span', { id: 'bar-title' });
  private modes = el('div', { id: 'modes', role: 'group', 'aria-label': 'View' });
  private commentary = el('button', { type: 'button', 'data-mode': 'commentary' }, 'Highlights');
  private timeline = el('button', { type: 'button', 'data-mode': 'timeline' }, 'Full match');
  private shrink = el('button', { type: 'button', id: 'shrink', title: 'Back to the match page (Esc)', 'aria-label': 'Shrink' });
  private hit = el('button', { type: 'button', id: 'small-hit', 'aria-label': 'Watch full screen' });
  /** The small viewer's own buttons, over the press that opens it: Play/Pause and Mute. */
  private smallControls = el('div', { id: 'small-controls', role: 'group', 'aria-label': 'Playback' });
  private smallPlay = el('button', { type: 'button', id: 'small-play' });
  private smallMute = el('button', { type: 'button', id: 'small-mute' });
  /** Full screen: one button for all the sound, the game's and the commentators'. */
  private mute = el('button', { type: 'button', id: 'mute' });
  /** Whether sound is heard now. The small viewer starts silent; full screen, as the listener last chose. */
  soundOn = false;
  private shownPlaying: boolean | null = null;
  private blockedAtPress: boolean | null = null;
  private shownSound: string | null = null;
  private chip = el('span', { id: 'small-chip' });
  private below = el('div', { id: 'below' });
  /** On a narrow or upright screen, the score over the map rather than on it. */
  /** The explorer's panels over the map, as drawers (Timeline view): the factions, minimap, unit panel and feed. */
  private overlay = el('div', { id: 'overlay' });
  private feedButton = el('button', { type: 'button', id: 'feed-toggle', title: 'The events of the match, newest first', 'aria-pressed': 'false' }, 'Feed');
  private radioButton = el('button', { type: 'button', id: 'radio-toggle', title: 'Every word sent on the radio, newest first, with who really sent it', 'aria-pressed': 'false' }, 'Radio');
  private helpButton = el('button', { type: 'button', id: 'help-toggle', title: 'How to look around (and what the marks mean)', 'aria-label': 'Help', 'aria-pressed': 'false' }, '?');
  private stacked = window.matchMedia?.(STACKED) ?? null;
  private phone = window.matchMedia?.(PHONE) ?? null;
  /** In a page of this origin that can shrink it again. */
  readonly embedded: boolean;

  constructor(private model: ReplayModel, private ctl: Controller, private scene: Scene, params: URLSearchParams,
    private sound: GameSound | null = null, private store: Pick<Storage, 'getItem' | 'setItem'> | null = safeStorage()) {
    this.layout = params.get('frame') === 'small' ? 'small' : 'full';
    let parentSame = false;
    try { parentSame = window.parent !== window && window.parent.location.origin === location.origin; } catch { /* another origin */ }
    this.embedded = parentSame;
    document.body.classList.toggle('embedded', this.embedded);

    // The bar: the site's name links home; the match; the view switch; Shrink when there is a page to shrink to.
    const brand = document.getElementById('brand');
    const home = el('a', { id: 'home', href: '/', title: 'Ore Wars: the standings', target: this.embedded ? '_top' : '_self' });
    home.append(el('img', { src: '/brand/logo.svg', alt: 'Ore Wars', width: '111', height: '26' })); // the brand kit's one-line logo
    this.title.textContent = `${model.factions.map((f) => f.name).join(' v ')} · ${model.map.name}`;
    for (const b of [this.commentary, this.timeline]) {
      b.addEventListener('click', () => this.setMode(b.dataset.mode as Mode, true));
      this.modes.append(b);
    }
    this.shrink.innerHTML = ICONS.shrink;
    this.shrink.hidden = !this.embedded;
    this.shrink.addEventListener('click', () => this.post({ oreWar: 'shrink' }));
    this.mute.addEventListener('click', () => this.toggleSound());
    this.bar.append(home, this.title, this.modes, this.mute, this.shrink);
    const app = document.getElementById('app')!;
    app.prepend(this.bar);
    document.body.classList.add('has-bar');
    // The old top bar's name links home too; out of a frame, to the whole page.
    if (this.embedded) brand?.setAttribute('target', '_top');

    // The small viewer: a press anywhere on it opens it.
    const stage = document.getElementById('stage')!;
    this.hit.append(this.chip);
    // In the site's own match page the page opens it; anywhere else (an embed on another site, or the small viewer
    // on its own) a press opens the match's page on the site, in a new tab when it is framed.
    this.hit.addEventListener('click', () => {
      if (this.embedded) this.post({ oreWar: 'expand' });
      else window.open(location.pathname, window.parent !== window ? '_blank' : '_self', 'noopener');
    });
    stage.append(this.hit);
    this.smallPlay.addEventListener('click', () => this.togglePlay());
    this.smallMute.addEventListener('click', () => this.toggleSound());
    this.smallControls.append(this.smallPlay, this.smallMute);
    stage.append(this.smallControls);
    stage.after(this.below);

    // The explorer's panels go over the map, so that it has the screen: the faction cards at the top, the minimap
    // at the bottom left, the unit panel on the right while a unit is chosen (or the help is asked for), the feed
    // on the right when asked for.
    for (const id of ['top', 'minimap', 'panel', 'feed', 'radio']) { const e = document.getElementById(id); if (e) this.overlay.append(e); }
    stage.append(this.overlay);
    // The result goes under the cards, not over them.
    const banner = document.getElementById('banner');
    if (banner) document.getElementById('top')?.append(banner);
    document.body.classList.add('drawers');
    const set = (b: HTMLButtonElement, cls: string, on: boolean) => {
      document.body.classList.toggle(cls, on);
      b.setAttribute('aria-pressed', String(on));
      b.classList.toggle('on', on);
    };
    // Feed, Radio and Agents open over the same side of the map: opening one closes the others, or the one just asked
    // for would open over (or under) another. On a phone the notes and the inspector cover the map too, so they join
    // in there; on a wider screen the notes sit on the left and the inspector steps aside (frame.css).
    type Drawer = 'feed' | 'radio' | 'agents' | 'notes' | 'inspector';
    const only = (keep: Drawer) => {
      const phone = !!this.phone?.matches;
      const shut = (d: Drawer) => d !== keep && (phone || (d !== 'notes' && d !== 'inspector' && keep !== 'notes' && keep !== 'inspector'));
      if (shut('feed')) set(this.feedButton, 'show-feed', false);
      if (shut('radio')) set(this.radioButton, 'show-radio', false);
      if (shut('agents') && ctl.agent.open) ctl.hideAgent();
      if (shut('notes') && ctl.notes.open) ctl.showNotes(false);
      if (shut('inspector') && ctl.state.inspector) ctl.openInspector(false);
    };
    const toggle = (b: HTMLButtonElement, cls: string, drawer?: Drawer) => b.addEventListener('click', () => {
      const on = !document.body.classList.contains(cls);
      set(b, cls, on);
      if (on && drawer) only(drawer);
    });
    toggle(this.feedButton, 'show-feed', 'feed');
    toggle(this.radioButton, 'show-radio', 'radio');
    // Notes open with their file (controller.useNotes); on a phone that would hide the map, so they wait to be asked for.
    let was = { agent: ctl.agent.open, notes: ctl.notes.open, file: ctl.notes.file, inspector: ctl.state.inspector };
    ctl.onChange(() => {
      const before = was, now = { agent: ctl.agent.open, notes: ctl.notes.open, file: ctl.notes.file, inspector: ctl.state.inspector };
      was = now; // before acting: what follows calls back here
      document.body.classList.toggle('show-agents', now.agent);
      if (now.file !== before.file && now.notes && this.phone?.matches) ctl.showNotes(false);
      else if (now.notes && !before.notes) only('notes');
      else if (now.agent && !before.agent) only('agents');
      else if (now.inspector && !before.inspector) only('inspector');
    });
    document.body.classList.toggle('show-agents', ctl.agent.open);
    toggle(this.helpButton, 'show-help');
    // On a small screen each side's card (Timeline) or score (the cut) is one line with a couple of numbers; a tap
    // opens them all to two lines with every number, and another tap closes them. Caught on the way down, so that a
    // tap on a card there does not also fly to that side's base. Cards and score are redrawn, so it is asked here.
    stage.addEventListener('click', (e) => {
      if (!this.phone?.matches || !(e.target instanceof Element) || !e.target.closest('#factions .faction, #cut-score')) return;
      e.stopPropagation();
      document.body.classList.toggle('stats-open');
    }, true);
    document.getElementById('agents-toggle')?.before(this.feedButton, this.radioButton);
    (document.getElementById('drawer-toggles') ?? document.getElementById('transport'))?.append(this.helpButton);
    const chosen = () => document.body.classList.toggle('chosen', (this.ctl.state.selected ?? this.ctl.state.deposit) !== null);
    this.ctl.onChange(chosen);
    chosen();

    window.addEventListener('message', (e) => {
      if (e.origin !== location.origin) return;
      const m = frameMessage(e.data);
      if (!m) return;
      if (m.oreWar === 'layout') this.setLayout(m.layout);
      else if (m.oreWar === 'mode') this.setMode(m.mode, true);
      else if (m.oreWar === 'goto') { this.setMode('timeline', true); this.ctl.pause(); this.ctl.goTo(m.tick); }
      else if (m.oreWar === 'toggle') this.togglePlay();
    });
    // Space plays and pauses what is on screen: the cut in Highlights (ahead of the explorer's own Space, which would
    // only play the match under the cut), the match in Full match. Not while typing, or on a list.
    window.addEventListener('keydown', (e) => {
      if (e.key !== ' ' || e.ctrlKey || e.metaKey || e.altKey || this.mode !== 'commentary' || !this.director) return;
      const on = (e.target as HTMLElement | null)?.tagName;
      if (on === 'TEXTAREA' || on === 'SELECT' || (on === 'INPUT' && (e.target as HTMLInputElement).type !== 'range')) return;
      // Taken: the explorer leaves a press already handled alone (ui.ts), and the button with the focus is not pressed too.
      // Not stopped, so that the voices still hear the press that lets them sound (cut-voice.ts).
      e.preventDefault();
      this.togglePlay();
    }, true);
    // Esc takes full screen back to the match page. In Timeline it first lets go of a chosen bot or deposit; in
    // Highlights the cut chooses bots itself (to follow them), so Esc goes straight back.
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !this.embedded || this.layout !== 'full') return;
      if (this.mode === 'commentary' || (this.ctl.state.selected === null && this.ctl.state.deposit === null)) this.post({ oreWar: 'shrink' });
    });
    this.stacked?.addEventListener?.('change', () => this.place());
    // Whether the sound was held back as the press began: the voices take any press to unlock themselves (cut-voice.ts),
    // before the press reaches Mute, which should then let the sound be heard, not silence it.
    const press = () => { this.blockedAtPress = this.soundOn && !!this.director?.voice?.isBlocked; };
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('keydown', press, true);
    scene.onFrame(() => this.showControls());
    this.setLayout(this.layout);
    this.setMode('timeline', false);
  }

  /** The cut, once it has been opened (or null: there is none). The viewer goes to Commentary if there is one,
   *  unless `start` says Timeline (a link to a moment of the match). `autoplay`: the cut plays at once. */
  attach(director: DirectorView | null, autoplay: boolean, start: Mode = 'commentary'): void {
    this.director = director;
    this.applySound(); // small: silent, and so the browser lets the voices start; full: as the listener chose
    // A page around this frame calls this while handling a press (Full screen), so the voices may sound.
    (window as Window & { oreWarPress?: () => void }).oreWarPress = () => this.director?.voice?.unlock();
    this.commentary.disabled = !director;
    this.commentary.title = director ? 'The commentator\'s cut of the match' : 'This match has no commentary';
    if (director && start === 'commentary') {
      this.setMode('commentary', false);
      if (autoplay || this.layout === 'small') director.start();
    } else this.setMode('timeline', false);
    this.post({ oreWar: 'ready', mode: this.mode, cut: !!director });
  }

  setLayout(layout: Layout): void {
    this.layout = layout;
    document.body.classList.toggle('layout-small', layout === 'small');
    document.body.classList.toggle('layout-full', layout === 'full');
    this.soundOn = layout === 'full' && this.store?.getItem(SOUND_KEY) !== 'off';
    this.applySound();
    if (layout === 'small' && this.mode === 'timeline' && !this.director) this.playSmall();
    this.place();
  }

  /** Change the view. `told`: by a person (or the page), not by the viewer settling itself. */
  setMode(mode: Mode, told: boolean): void {
    if (mode === 'commentary' && !this.director) mode = 'timeline';
    const was = this.mode;
    this.mode = mode;
    document.body.classList.toggle('mode-commentary', mode === 'commentary');
    document.body.classList.toggle('mode-timeline', mode === 'timeline');
    this.commentary.classList.toggle('on', mode === 'commentary');
    this.timeline.classList.toggle('on', mode === 'timeline');
    this.commentary.setAttribute('aria-pressed', String(mode === 'commentary'));
    this.timeline.setAttribute('aria-pressed', String(mode === 'timeline'));
    // Embedded on another site, the chip names the site too: a press there opens the match on it.
    this.chip.textContent = `${this.embedded ? '' : 'ORE WARS · '}${mode === 'commentary' ? 'HIGHLIGHTS' : 'FULL MATCH'}`;
    const d = this.director;
    if (told && was !== mode && d) {
      if (mode === 'timeline') {
        // The explorer is the viewer's own while the cut is paused; it keeps the moment the cut was at.
        d.pause();
        this.ctl.openInspector(false);
      } else {
        // Back to the cut at the shot that shows this moment.
        d.director.seek(shotAtTick(d.director.file, this.ctl.state.tick));
        d.director.play();
      }
    }
    if (mode === 'timeline' && this.layout === 'small' && told) this.playSmall();
    this.place();
    if (told) this.post({ oreWar: 'mode', mode, cut: !!d });
  }

  /** Sound on or off, by the listener: kept for their next visit, full screen or small. */
  toggleSound(): void {
    const blocked = this.blockedAtPress ?? (this.soundOn && !!this.director?.voice?.isBlocked);
    this.blockedAtPress = null;
    if (blocked) this.director?.voice?.unlock(); // a press on a sound the browser held back lets it be heard
    else this.soundOn = !this.soundOn;
    this.store?.setItem(SOUND_KEY, this.soundOn ? 'on' : 'off');
    this.applySound();
  }

  private applySound(): void {
    this.sound?.set(this.soundOn);
    this.director?.voice?.setMuted(!this.soundOn);
    this.showControls();
  }

  /** Playing: the cut in Commentary, the match in Timeline. */
  get playing(): boolean { return this.mode === 'commentary' && this.director ? this.director.director.playing : this.ctl.state.playing; }

  /** Play or pause what is on screen (the small viewer's button, Space). */
  togglePlay(): void {
    const d = this.director;
    if (this.mode === 'commentary' && d) {
      if (d.director.playing) d.pause();
      else d.director.play();
    } else if (this.ctl.state.playing) this.ctl.pause();
    else if (this.layout === 'small') this.playSmall();
    else this.ctl.play();
    this.showControls();
  }

  /** Keep the buttons' faces in step with what is playing and heard (each frame; the DOM is touched on a change only). */
  private showControls(): void {
    const playing = this.playing;
    if (playing !== this.shownPlaying) {
      this.shownPlaying = playing;
      this.smallPlay.innerHTML = playing ? ICONS.pause : ICONS.play;
      this.smallPlay.setAttribute('aria-label', playing ? 'Pause' : 'Play');
      this.smallPlay.title = playing ? 'Pause' : 'Play';
    }
    const blocked = this.soundOn && !!this.director?.voice?.isBlocked;
    const sound = blocked ? 'blocked' : this.soundOn ? 'on' : 'off';
    if (sound !== this.shownSound) {
      this.shownSound = sound;
      const label = sound === 'on' ? 'Mute' : 'Unmute';
      const title = sound === 'blocked' ? 'The browser keeps the page silent until you press: press for sound' : sound === 'on' ? 'Mute' : 'Unmute';
      for (const b of [this.mute, this.smallMute]) {
        b.innerHTML = sound === 'on' ? ICONS.on : ICONS.off;
        b.setAttribute('aria-label', label);
        b.setAttribute('aria-pressed', String(sound !== 'on'));
        b.title = title;
        b.classList.toggle('blocked', sound === 'blocked');
      }
      this.mute.append(el('span', {}, sound === 'on' ? 'Sound' : sound === 'blocked' ? 'Press for sound' : 'Muted'));
    }
  }

  /** The small viewer with no cut to play shows the match playing, from the start if it is at its end. */
  private playSmall(): void {
    if (this.ctl.live?.following) return; // a match in progress plays as it comes
    if (this.ctl.state.tick >= this.model.length - 1) this.ctl.goTo(0);
    this.ctl.setSpeed(SMALL_SPEED);
    this.ctl.play();
  }

  /** On a narrow or upright screen the map keeps its own shape and nothing covers it but the one-line score in its
   *  top corners: the quote cards, the caption and the cut's controls go under it. Over the map otherwise. */
  private place(): void {
    const under = this.layout === 'full' && this.mode === 'commentary' && !!this.stacked?.matches;
    document.body.classList.toggle('stacked', under);
    const stage = document.getElementById('stage')!;
    const move = (ids: string[], to: HTMLElement) => {
      for (const id of ids) {
        const e = document.getElementById(id);
        if (!e) continue;
        if (under && e.parentElement !== to) to.append(e);
        else if (!under && e.parentElement === to) stage.append(e);
      }
    };
    move(['cut-quote', 'cut-notes', 'cut-caption', 'cut-bar'], this.below);
    this.scene.resize();
    if (this.mode === 'commentary') this.director?.refresh();
  }

  /** Tells the page how the live match stands. */
  live(score: LiveScore): void { this.post({ oreWar: 'live', score }); }

  private post(m: FrameMessage): void {
    if (this.embedded) window.parent.postMessage(m, location.origin);
  }
}
