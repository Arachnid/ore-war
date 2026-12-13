// Everything the viewer can be told to do. The on-screen controls call only this,
// so a script (or later, a commentary agent) can drive the viewer the same way.
export const TICKS_PER_SECOND = 10;
export const ZOOM_MIN = 0.1, ZOOM_MAX = 8;

export interface Camera { x: number; y: number; zoom: number } // x, y: the map cell at the centre of the view
export interface ViewState { tick: number; playing: boolean; speed: number; camera: Camera; selected: number | null }
type Listener = (s: ViewState) => void;
/** What the agent panel shows: one faction's wake-ups, or 'dms' for every direct message. */
export type AgentView = number | 'dms';
/** `focus`: a tick whose wake-up the panel should open and scroll to; it does so once per showAgent call. */
export interface AgentPanelState { open: boolean; view: AgentView; focus: number | null }

export class Controller {
  readonly state: ViewState;
  /** Playback position in ticks, with the fraction of the way to the next one while playing. */
  time = 0;
  private listeners = new Set<Listener>();
  /** The agent feed panel. Replaced (never mutated) on each change, so a reader can tell a new request from an old one. */
  agent: AgentPanelState = { open: false, view: 0, focus: null };

  constructor(readonly length: number, camera: Camera) {
    this.state = { tick: 0, playing: false, speed: 1, camera: { ...camera }, selected: null };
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
  /** Open the agent panel on a faction's feed (or 'dms'). With a tick, pause there and bring that tick's wake-up into view. */
  showAgent(view: AgentView, tick?: number): void {
    this.agent = { open: true, view, focus: tick ?? null };
    if (tick === undefined) this.changed();
    else { this.state.playing = false; this.goTo(tick); }
  }
  hideAgent(): void { this.agent = { ...this.agent, open: false, focus: null }; this.changed(); }
  toggleAgent(): void { if (this.agent.open) this.hideAgent(); else this.showAgent(this.agent.view); }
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
