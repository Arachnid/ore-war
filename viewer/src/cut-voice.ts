// The commentators' voices while a cut plays in the browser: each spoken line's clip (`audio`, a name under the
// cut's voice folder, `&voice=<url>`) is played when the director reaches the line, from as far into it as the
// cut is, so a seek or a pause keeps picture and sound together. A browser lets a page make sound only after a
// press on it: when it refuses, the sound button says so and a press turns the sound on.
// Clip names come from the server's shots file; each is checked to be a plain file name before it is fetched.
import { lineStarts, type DirectorState, type ShotsFile } from '../../src/commentary/shots';

/** A clip is put back in step with the cut only when it has drifted this far from where the cut is (seconds). */
const DRIFT_S = 0.35;
const NAME = /^[\w-]+\.mp3$/;

/** What the player needs of an audio element, so a test can stand in for one. */
export interface Clip {
  currentTime: number; readonly duration: number; paused: boolean; muted: boolean; play(): Promise<void>; pause(): void; preload: string; src: string;
  /** As an audio element has them; a stand-in may leave them out, and is then taken as loaded and not seeking. */
  readonly readyState?: number; readonly seeking?: boolean; readonly seekable?: { length: number; start(i: number): number; end(i: number): number };
}
/** HTMLMediaElement.HAVE_FUTURE_DATA: enough is loaded to play on from where it is. */
const CAN_PLAY = 3;
const settled = (c: Clip) => !c.seeking && (c.readyState ?? CAN_PLAY) >= CAN_PLAY;
/** Whether the clip can be moved to `at` seconds: a browser cannot seek in a file served without ranges, and puts it
 *  back where it was instead. A stand-in that does not say is taken to allow it. */
function seekableTo(c: Clip, at: number): boolean {
  const r = c.seekable;
  if (!r) return true;
  for (let i = 0; i < r.length; i++) if (r.start(i) <= at && at <= r.end(i)) return true;
  return false;
}

export class CutVoice {
  readonly button = document.createElement('button');
  private clips = new Map<string, Clip>();
  private current: { key: string; clip: Clip } | null = null;
  private starts: number[][];
  /** The listener asked for silence; or the browser refused sound until the page is pressed. */
  private muted = false;
  private blocked = false;
  /** Every clip has been played once from a press, which is what some browsers (Safari) ask of each one. */
  private primed = false;
  private onPress = (e: Event) => { if (e.target !== this.button) this.unlock(); };

  constructor(private file: ShotsFile, private base: string, private make: () => Clip = () => new Audio()) {
    this.starts = file.shots.map((s) => lineStarts(s));
    this.button.id = 'cut-sound';
    this.button.addEventListener('click', () => {
      if (this.blocked) { this.blocked = false; this.muted = false; }
      else this.muted = !this.muted;
      if (this.current) this.current.clip.muted = this.muted;
      this.resume();
      this.label();
    });
    this.label();
    // Any press on the page lets the browser make sound: take it to unlock the clips, so that they play when their
    // lines come (a press on the page around a framed viewer comes in through unlock()).
    document.addEventListener('pointerdown', this.onPress, true);
    document.addEventListener('keydown', this.onPress, true);
    // Fetch every clip ahead (a cut's are a few megabytes in all), so that no line waits on the network when it comes.
    for (const [i, s] of file.shots.entries()) for (const [j] of (s.lines ?? []).entries()) this.clip(i, j);
  }

  /** Silence the voices, or let them be heard again: as the small viewer on a page does until it is opened. */
  setMuted(on: boolean): void {
    this.muted = on;
    if (this.current) this.current.clip.muted = on;
    if (!on) this.resume();
    this.label();
  }

  /** The browser keeps the page silent until it is pressed. */
  get isBlocked(): boolean { return this.blocked; }

  private label(): void {
    this.button.textContent = this.blocked ? 'Sound off: press' : this.muted ? 'Sound off' : 'Sound on';
    this.button.title = this.blocked ? 'The browser keeps the page silent until you press it: press for the commentators' : this.muted ? 'Hear the commentators' : 'Silence the commentators';
    this.button.setAttribute('aria-pressed', String(!this.muted && !this.blocked));
  }

  private clip(shot: number, line: number): Clip | null {
    const name = this.file.shots[shot]?.lines?.[line]?.audio;
    if (!name || !NAME.test(name)) return null;
    let c = this.clips.get(name);
    if (!c) {
      c = this.make();
      c.preload = 'auto';
      c.src = this.base + name;
      this.clips.set(name, c);
    }
    return c;
  }

  /**
   * Call while handling a press (here, or on a page of this origin around the viewer's frame): a browser lets a
   * page make sound only from one. Plays each clip once, silently, so that the browser lets it play later (Safari
   * asks this of each audio element), and tries the line in hand again.
   */
  unlock(): void {
    if (!this.primed) {
      this.primed = true;
      for (const c of this.clips.values()) {
        if (c === this.current?.clip || !c.paused) continue;
        c.muted = true;
        c.play().then(() => { if (c !== this.current?.clip) c.pause(); c.muted = this.muted; }, () => { c.muted = this.muted; });
      }
    }
    if (this.blocked) { this.blocked = false; this.label(); }
    this.resume();
  }

  /** A press may have lifted the browser's refusal: try the clip in hand again. */
  private resume(): void {
    const c = this.current?.clip;
    if (c && c.paused && !this.muted && this.wanted) this.start(c);
  }
  private wanted = false;

  private start(c: Clip): void {
    c.muted = this.muted;
    c.play().then(() => { if (this.blocked) { this.blocked = false; this.label(); } }).catch((e: Error) => {
      if (e?.name === 'NotAllowedError' && !this.blocked) { this.blocked = true; this.label(); }
    });
  }

  /** Every frame: play the line the cut is on, from where the cut is in it; nothing while paused or between lines. */
  show(s: DirectorState & { playing: boolean }): void {
    const line = s.phase === 'shot' ? s.line : null;
    const clip = line ? this.clip(s.shot, line.index) : null;
    const at = line ? (s.shotMs - (this.starts[s.shot]?.[line.index] ?? 0)) / 1000 : 0;
    const key = clip && line ? `${s.shot}:${line.index}` : null;
    // Past the end of its clip the line is over: nothing to play (the caption may stay a little longer).
    const over = clip !== null && Number.isFinite(clip.duration) && at >= clip.duration;
    this.wanted = s.playing && !!key && !over;
    if (this.current && (this.current.key !== key || !this.wanted)) {
      if (this.current.key !== key) { this.current.clip.pause(); this.current = null; }
      else if (!this.current.clip.paused) this.current.clip.pause();
    }
    if (!this.wanted || !clip || !key) return;
    if (!this.current) {
      this.current = { key, clip };
      clip.currentTime = Math.max(0, at);
      if (!this.blocked) this.start(clip);
      return;
    }
    if (clip.paused) { if (!this.blocked) { clip.currentTime = Math.max(0, at); this.start(clip); } return; }
    // Put it back in step only once it is playing from loaded data: a clip still loading or seeking stands still, and
    // moving it again each frame would start its seek over each time, so that it never plays.
    if (settled(clip) && Math.abs(clip.currentTime - at) > DRIFT_S && seekableTo(clip, at)) clip.currentTime = Math.max(0, at);
  }

  destroy(): void {
    document.removeEventListener('pointerdown', this.onPress, true);
    document.removeEventListener('keydown', this.onPress, true);
    for (const c of this.clips.values()) { c.pause(); c.src = ''; }
    this.clips.clear();
    this.current = null;
    this.button.remove();
  }
}
