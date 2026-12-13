// Everything the viewer can be told to do. The on-screen controls call only this,
// so a script (or later, a commentary agent) can drive the viewer the same way.
import type { Inspection, ResimSource } from './resim-client';

export const TICKS_PER_SECOND = 10;
export const ZOOM_MIN = 0.1, ZOOM_MAX = 8;

export interface Camera { x: number; y: number; zoom: number } // x, y: the map cell at the centre of the view
export interface ViewState {
  tick: number; playing: boolean; speed: number; camera: Camera; selected: number | null;
  /** The memory and source inspector is open (on the selected unit). */
  inspector: boolean;
  /** The 1 KB page of memory the inspector shows; null picks one (the first with changes, or with anything in it). */
  memoryPage: number | null;
}
type Listener = (s: ViewState) => void;

export class Controller {
  readonly state: ViewState;
  /** Playback position in ticks, with the fraction of the way to the next one while playing. */
  time = 0;
  private listeners = new Set<Listener>();
  private resim: ResimSource | null = null;

  constructor(readonly length: number, camera: Camera) {
    this.state = { tick: 0, playing: false, speed: 1, camera: { ...camera }, selected: null, inspector: false, memoryPage: null };
  }

  private changed(): void { for (const l of this.listeners) l(this.state); }
  private last(): number { return Math.max(0, this.length - 1); }

  goTo(tick: number): void {
    this.state.tick = Math.max(0, Math.min(this.last(), Math.round(tick)));
    this.time = this.state.tick;
    this.changed();
  }
  step(by: number): void { this.pause(); this.goTo(this.state.tick + by); }
  play(): void {
    if (this.state.tick >= this.last()) { this.state.tick = 0; this.time = 0; }
    this.state.playing = true;
    this.changed();
  }
  pause(): void {
    this.state.playing = false;
    this.time = this.state.tick;
    this.changed();
  }
  toggle(): void { if (this.state.playing) this.pause(); else this.play(); }
  setSpeed(x: number): void { this.state.speed = x; this.changed(); }
  setCamera(x: number, y: number, zoom: number): void {
    this.state.camera = { x, y, zoom: Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, zoom)) };
    this.changed();
  }
  select(unitId: number | null): void { this.state.selected = unitId; this.changed(); }
  openInspector(on = true): void { this.state.inspector = on; this.changed(); }
  setMemoryPage(page: number | null): void { this.state.memoryPage = page === null ? null : Math.max(0, Math.min(63, Math.floor(page))); this.changed(); }

  /** Give the controller the re-simulation it inspects with. */
  attachResim(source: ResimSource): void { this.resim = source; this.changed(); }
  get resimSource(): ResimSource | null { return this.resim; }
  /** A unit (or the wreck it left) re-simulated at a frame: by default the selected one, now. Null if neither is there. */
  inspect(unitId: number | null = this.state.selected, frame: number = this.state.tick): Promise<Inspection | null> {
    if (!this.resim) return Promise.reject(new Error('re-simulation is not available'));
    if (unitId === null) return Promise.resolve(null);
    return this.resim.inspect(Math.max(0, Math.min(this.last(), Math.round(frame))), unitId);
  }

  onChange(cb: Listener): () => void { this.listeners.add(cb); return () => this.listeners.delete(cb); }

  /** Called once per drawn frame with the milliseconds since the last one. */
  advance(ms: number): void {
    if (!this.state.playing) return;
    this.time += (ms / 1000) * TICKS_PER_SECOND * this.state.speed;
    const before = this.state.tick;
    if (this.time >= this.last()) { this.time = this.last(); this.state.tick = this.last(); this.state.playing = false; this.changed(); return; }
    this.state.tick = Math.floor(this.time + 1e-9);
    if (this.state.tick !== before) this.changed();
  }
}
