// Everything the viewer can be told to do. The on-screen controls call only this,
// so a script (or later, a commentary agent) can drive the viewer the same way.
import type { CommentaryStatus } from '../../src/server/protocol';
import type { NotesFile } from '../../src/commentary/notes';
import type { FactionSight, Inspection, ResimSource } from './resim-client';

import type { AgentActivity } from '../../src/harness/live';
import { filterEvents, type TimelineEvent, type TimelineFilter } from './timeline';
export const TICKS_PER_SECOND = 10;
/** How long the aftermath of a finished match keeps counting (`Controller.aftermath`): past the end of the longest of it. */
export const AFTERMATH_MS = 12_000;
export const ZOOM_MIN = 0.1, ZOOM_MAX = 8;
/** The camera's height above the ground, in degrees: from skimming it to straight down; and where it starts. */
export const TILT_MIN = 20, TILT_MAX = 89, TILT_DEFAULT = 58;

/** `x`, `y`: the point of the map at the centre of the view, in cells. `yaw`: how far the camera has gone round that
 *  point, in degrees, 0 looking north from the south, 90 looking east from the west. `tilt`: its height above the ground. */
export interface Camera { x: number; y: number; zoom: number; yaw: number; tilt: number }
/** Whose eyes the map is drawn through: the truth, or one faction (by number) with fog over what it did not know. */
export type MapView = 'truth' | number;
export interface ViewState {
  /** The truth, or one faction's view of the match. Independent of the agent panel's tab. */
  view: MapView;
  tick: number; playing: boolean; speed: number; camera: Camera; selected: number | null;
  /** The deposit chosen instead of a unit, by its index in the map's deposits; null when none is. */
  deposit: number | null;
  /** The memory and source inspector is open (on the selected unit). */
  inspector: boolean;
  /** The 1 KB page of memory the inspector shows; null picks one (the first with changes, or with anything in it). */
  memoryPage: number | null;
  /** What the timeline leaves out. */
  timeline: Required<TimelineFilter>;
}
/** A match that is being followed while it runs (see live.ts). `controller.live` is null for a replay opened from a file. */
export interface LiveState {
  /** 'connecting' until the source says anything; then the runner's phase. From 'commentary' on no more ticks come
   *  (the match is over, its commentary being written). Once 'done' the viewer is the plain explorer. */
  phase: 'connecting' | 'prep' | 'running' | 'commentary' | 'done' | 'failed';
  /** How the match's commentary stands, once the match is over, if it asked for one. */
  commentary?: CommentaryStatus | null;
  /** The tick the runner has reached and the most it will run, as it last said. */
  tick: number; tickCap: number;
  /** List-price spend so far in US dollars, per faction (null where it is not known). */
  spend: (number | null)[];
  /** Playback keeps to the newest tick, playing through each batch as it arrives. */
  following: boolean;
  /** What has arrived is history the runner is well past (a match joined late): following waits at the newest tick
   *  arrived rather than playing through it, and the page says so in place of LIVE. See LiveSession. */
  catchingUp?: boolean;
  /** Why the match failed, or the last thing the connection reported; null when there is nothing. */
  error: string | null;
  /** The connection to the source is up (false while it is being re-made). */
  connected: boolean;
  /** The agents woken at the newest wake-up whose turns are not in the replay yet: what each is doing while the
   *  match waits for it (src/harness/live.ts). Empty or absent when the match waits on nobody. */
  agents?: AgentActivity[];
}
/** While following, playback is never slower than this many times normal speed... */
const FOLLOW_MIN_SPEED = 1;
/** ...and fast enough to make up the ticks it is behind in about this many seconds, so a batch is played, not jumped. */
const FOLLOW_CATCH_UP_SECONDS = 2;
type Listener = (s: ViewState) => void;
/** What the agent panel shows: one faction's wake-ups, or 'dms' for every direct message. */
export type AgentView = number | 'dms';
/** `focus`: a tick whose wake-up the panel should open and scroll to; it does so once per showAgent call. */
export interface AgentPanelState { open: boolean; view: AgentView; focus: number | null }

/** Commentary notes over the replay (notes-view.ts). `chosen`: ids of the notes highlighted on the map and in the
 *  panel. `marks`: the timeline has a row for them. `open`: the notes panel is showing. */
export interface NotesState { file: NotesFile | null; chosen: readonly number[]; marks: boolean; open: boolean }

export class Controller {
  readonly state: ViewState;
  /** Playback position in ticks, with the fraction of the way to the next one while playing. */
  time = 0;
  /** Milliseconds since playback reached the end of a finished match (or, in a cut, since the cut got to its last
   *  tick: `setAftermath`), up to AFTERMATH_MS: what happened on the last tick, a base blowing up, plays on through
   *  it. 0 anywhere else. */
  aftermath = 0;
  /** Playback reached the end of the match by playing, and the aftermath is counting. */
  private ending = false;
  private listeners = new Set<Listener>();
  private resim: ResimSource | null = null;
  private timeline: readonly TimelineEvent[] = [];
  /** The agent feed panel. Replaced (never mutated) on each change, so a reader can tell a new request from an old one. */
  agent: AgentPanelState = { open: false, view: 0, focus: null };

  /** A match in progress, or null. Replaced (never mutated) on each change. */
  live: LiveState | null = null;
  /** Frames so far. Fixed for a replay from a file; grows (`setLength`) while a match is followed. */
  length: number;

  /** `factions`: how many the replay has, so that setView can refuse one that is not there. */
  constructor(length: number, camera: Pick<Camera, 'x' | 'y' | 'zoom'> & Partial<Camera>, readonly factions = Infinity) {
    this.length = length;
    this.state = { view: 'truth', tick: 0, playing: false, speed: 1, camera: { yaw: 0, tilt: TILT_DEFAULT, ...camera }, selected: null, deposit: null, inspector: false, memoryPage: null, timeline: { hideKinds: [], hideFactions: [] } };
  }

  private changed(): void { for (const l of this.listeners) l(this.state); }
  private last(): number { return Math.max(0, this.length - 1); }

  /** Go to a frame. In a live match this stops following, and with it playback (see `follow`). */
  goTo(tick: number): void {
    if (this.live?.following) { this.live = { ...this.live, following: false }; this.state.playing = false; }
    this.state.tick = Math.max(0, Math.min(this.last(), Math.round(tick)));
    this.time = this.state.tick;
    this.ending = false; this.aftermath = 0;
    this.changed();
  }
  step(by: number): void { this.pause(); this.goTo(this.state.tick + by); }
  play(): void {
    // At the newest tick of a match still running there is nothing to play but what comes next.
    if (this.live && this.liveOpen() && this.state.tick >= this.last()) { this.follow(true); return; }
    if (this.state.tick >= this.last()) { this.state.tick = 0; this.time = 0; }
    this.ending = false; this.aftermath = 0;
    this.state.playing = true;
    this.changed();
  }
  pause(): void {
    if (this.live?.following) this.live = { ...this.live, following: false };
    this.state.playing = false;
    this.time = this.state.tick;
    this.changed();
  }
  toggle(): void { if (this.state.playing) this.pause(); else this.play(); }
  setSpeed(x: number): void { this.state.speed = x; this.changed(); }
  setCamera(x: number, y: number, zoom: number): void {
    this.state.camera = { ...this.state.camera, x, y, zoom: Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, zoom)) };
    this.changed();
  }
  /** Turn the camera round the point it looks at, and raise or lower it. The point and the zoom stay. */
  setAngle(yaw: number, tilt: number = this.state.camera.tilt): void {
    this.state.camera = { ...this.state.camera, yaw: ((yaw % 360) + 540) % 360 - 180, tilt: Math.max(TILT_MIN, Math.min(TILT_MAX, tilt)) };
    this.changed();
  }
  select(unitId: number | null): void { this.state.selected = unitId; this.state.deposit = null; this.changed(); }
  /** Choose a deposit (by its index in the map's deposits) in place of a unit. */
  selectDeposit(index: number): void { this.state.selected = null; this.state.deposit = index; this.changed(); }
  openInspector(on = true): void { this.state.inspector = on; this.changed(); }
  setMemoryPage(page: number | null): void { this.state.memoryPage = page === null ? null : Math.max(0, Math.min(63, Math.floor(page))); this.changed(); }

  /** More ticks have arrived: the last frame moves. Where playback stands does not change. */
  setLength(length: number): void {
    if (length === this.length) return;
    this.length = length;
    this.changed();
  }
  /** Say that this is a match in progress, or change what is known of it (phase, spend and so on). */
  setLive(live: Partial<LiveState>): void {
    const was = this.live?.catchingUp;
    this.live = { phase: 'connecting', tick: 0, tickCap: 0, spend: [], following: false, error: null, connected: false, ...this.live, ...live };
    // The history has all come: following goes straight to the live edge, rather than playing through what is left.
    if (was && !this.live.catchingUp && this.live.following) { this.time = this.last(); this.state.tick = this.last(); }
    this.changed();
  }
  /** More ticks may still come. */
  private liveOpen(): boolean { return !!this.live && this.live.phase !== 'done' && this.live.phase !== 'failed' && this.live.phase !== 'commentary'; }
  /** Follow a live match: play up to the newest tick and stay with it as more arrive (the End key). Going
   *  anywhere else (scrubbing, stepping, jumping to an event, pausing) stops following. Once the match is over
   *  this is no more than going to the last tick. */
  follow(on = true): void {
    if (!this.live || !this.liveOpen()) { if (on) { this.pause(); this.goTo(this.last()); } return; }
    if (on === this.live.following) return;
    this.live = { ...this.live, following: on };
    this.state.playing = on;
    if (!on) this.time = this.state.tick;
    this.changed();
  }

  /** Give the controller the re-simulation it inspects with. */
  attachResim(source: ResimSource): void { this.resim = source; this.changed(); }
  get resimSource(): ResimSource | null { return this.resim; }
  /** A unit (or the wreck it left) re-simulated at a frame: by default the selected one, now. Null if neither is there. */
  inspect(unitId: number | null = this.state.selected, frame: number = this.state.tick): Promise<Inspection | null> {
    if (!this.resim) return Promise.reject(new Error('re-simulation is not available'));
    if (unitId === null) return Promise.resolve(null);
    return this.resim.inspect(Math.max(0, Math.min(this.last(), Math.round(frame))), unitId);
  }

  /** Draw the map as the truth, or as one faction knew it (see `factionView`). Anything else is ignored. */
  setView(view: MapView): void {
    if (this.viewLocked) return;
    if (view !== 'truth' && !(Number.isInteger(view) && view >= 0 && view < this.factions)) return;
    if (view === this.state.view) return;
    this.state.view = view;
    this.changed();
  }
  /** Draw the map as one faction knew it, for good: a team's own viewer, which has nothing else to show. */
  lockView(faction: number): void { this.setView(faction); this.viewLocked = true; }
  private viewLocked = false;
  /** Step through the views: truth, faction 0, faction 1, … and round again (the `v` key). */
  cycleView(): void {
    const v = this.state.view, next = v === 'truth' ? 0 : v + 1;
    this.setView(Number.isFinite(this.factions) && next >= this.factions ? 'truth' : next);
  }
  /** What a faction knew and could see at a frame, re-simulated: by default the faction whose view is shown, now.
   *  Null when the view is the truth and no faction is named. */
  factionView(faction: MapView = this.state.view, frame: number = this.state.tick): Promise<FactionSight | null> {
    if (!this.resim) return Promise.reject(new Error('re-simulation is not available'));
    if (faction === 'truth') return Promise.resolve(null);
    return this.resim.factionView(Math.max(0, Math.min(this.last(), Math.round(frame))), faction);
  }

  /** Give the controller the replay's timeline events (see timeline.ts), so it can list and jump to them. */
  useTimeline(events: readonly TimelineEvent[]): void { this.timeline = events; this.changed(); }
  /** The timeline's events, filtered by `filter`, or by what the timeline shows now when it is left out. */
  events(filter: TimelineFilter = this.state.timeline): TimelineEvent[] { return filterEvents(this.timeline, filter); }
  /** Change what the timeline leaves out; a field left out stays as it was. */
  setTimelineFilter(f: TimelineFilter): void {
    this.state.timeline = { hideKinds: [...(f.hideKinds ?? this.state.timeline.hideKinds)], hideFactions: [...(f.hideFactions ?? this.state.timeline.hideFactions)] };
    this.changed();
  }
  /** Pause at an event (or the event with that index), centre on where it happened and select its unit. */
  jumpToEvent(e: TimelineEvent | number): void {
    const ev = typeof e === 'number' ? this.timeline[e] : e;
    if (!ev) return;
    this.pause();
    this.goTo(ev.frame);
    if (ev.x !== undefined && ev.y !== undefined) this.setCamera(ev.x + 0.5, ev.y + 0.5, Math.max(this.state.camera.zoom, 1.5));
    if (ev.id !== undefined) this.select(ev.id);
  }
  /** Open the agent panel on a faction's feed (or 'dms'). With a tick, pause there and bring that tick's wake-up into view. */
  showAgent(view: AgentView, tick?: number): void {
    this.agent = { open: true, view, focus: tick ?? null };
    if (tick === undefined) this.changed();
    else { this.state.playing = false; this.goTo(tick); }
  }
  hideAgent(): void { this.agent = { ...this.agent, open: false, focus: null }; this.changed(); }
  toggleAgent(): void { if (this.agent.open) this.hideAgent(); else this.showAgent(this.agent.view); }

  /** Commentary notes. Replaced (never mutated) on each change. */
  notes: NotesState = { file: null, chosen: [], marks: true, open: false };
  /** Show a notes file that has been checked against this replay (see notes-view.ts), or with null take it away. */
  useNotes(file: NotesFile | null): void { this.notes = { ...this.notes, file, chosen: [], open: !!file }; this.changed(); }
  /** Highlight these notes, by id: their units and cells on the map, and their entries in the panel. Ids the file
   *  does not have are left out. Time and the camera stay where they are (`__arena.notes.choose(id)` goes to one). */
  chooseNotes(ids: readonly number[]): void {
    const have = new Set(this.notes.file?.notes.map((n) => n.id));
    this.notes = { ...this.notes, chosen: [...new Set(ids)].filter((id) => have.has(id)) };
    this.changed();
  }
  /** Show or hide the notes' row on the timeline. */
  setNoteMarks(on: boolean): void { this.notes = { ...this.notes, marks: on }; this.changed(); }
  /** Open or close the notes panel; there is nothing to open without notes. */
  showNotes(on = true): void { this.notes = { ...this.notes, open: on && !!this.notes.file }; this.changed(); }
  onChange(cb: Listener): () => void { this.listeners.add(cb); return () => this.listeners.delete(cb); }

  /** Playback time passes only when `pass` is called, not as frames are drawn (`?clock=hand`): for a test or a
   *  script that must see the same playback on any machine, however slowly it draws. */
  handClock = false;
  /** Called once per drawn frame with the milliseconds since the last one. */
  advance(ms: number): void { if (!this.handClock) this.pass(ms); }
  /** The aftermath as a cut's clock says it is (the director keeps its own): the controller stops counting its own. */
  setAftermath(ms: number): void { this.ending = false; this.aftermath = Math.max(0, Math.min(AFTERMATH_MS, ms)); }
  /** Let this many milliseconds of playback pass. */
  pass(ms: number): void {
    if (!this.state.playing) {
      if (this.ending && ms > 0) this.aftermath = Math.min(AFTERMATH_MS, this.aftermath + ms);
      return;
    }
    const live = this.live, last = this.last(), before = this.state.tick;
    if (live?.following) {
      // Play towards the newest tick: at least at normal speed, faster the further behind, and wait there.
      const behind = last - this.time;
      const rate = Math.max(TICKS_PER_SECOND * Math.max(FOLLOW_MIN_SPEED, this.state.speed), behind / FOLLOW_CATCH_UP_SECONDS);
      // History still arriving is not played through: it waits at the newest tick so far.
      this.time = live.catchingUp ? last : Math.min(last, this.time + (ms / 1000) * rate);
      this.state.tick = Math.floor(this.time + 1e-9);
      if (this.time >= last && !this.liveOpen()) { // the match ended and playback has reached its end
        this.live = { ...live, following: false };
        this.state.playing = false;
        this.ending = true; this.aftermath = 0;
        this.changed();
      } else if (this.state.tick !== before) this.changed();
      return;
    }
    this.time += (ms / 1000) * TICKS_PER_SECOND * this.state.speed;
    if (this.time >= last) {
      this.time = last; this.state.tick = last;
      // Playing into the newest tick of a match still running: stay with it.
      if (live && this.liveOpen()) this.live = { ...live, following: true }; else { this.state.playing = false; this.ending = true; this.aftermath = 0; }
      this.changed();
      return;
    }
    this.state.tick = Math.floor(this.time + 1e-9);
    if (this.state.tick !== before) this.changed();
  }
}
