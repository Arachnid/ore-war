// Draws the timeline strip above the scrub bar: one row per group of event kinds, a mark per pixel per row
// (in the faction's colour, split when several factions share the pixel), a base destroyed drawn across every
// row, a playhead, a tooltip, and the filter menu. Reads the controller's events and filter; acts only through
// the controller. Event texts come from the replay's names and are put on the page as text, never as HTML.
import type { Controller } from './controller';
import type { ReplayModel } from './model';
import { bucket, eventsNear, frameToX, KIND_LABELS, LANES, TIMELINE_KINDS, xToFrame, type Bucket, type TimelineKind } from './timeline';
import { ICONS } from './icons';

/** The range input's thumb keeps its centre this far in from each end. */
export const PAD = 8;
const ROW = 6, GAP = 1, TIP_LINES = 8;
const css = (colour: number) => '#' + colour.toString(16).padStart(6, '0');
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export class TimelineView {
  private buckets: Bucket[] = [];
  private drawnFor = '';
  private canvas = $<HTMLCanvasElement>('marks');
  private tip = $('tl-tip');
  private head = $('tl-head');

  constructor(private model: ReplayModel, private ctl: Controller) {
    this.canvas.style.height = `${LANES.length * (ROW + GAP) - GAP}px`;
    this.head.style.height = `${LANES.length * (ROW + GAP) + 2}px`;
    this.menu();
    ctl.onChange(() => this.update());
    // The strip's width changes with the window and with the controls beside it.
    new ResizeObserver(() => this.update()).observe(this.canvas);
    this.canvas.addEventListener('mousemove', (e) => this.hover(e));
    this.canvas.addEventListener('mouseleave', () => { this.tip.hidden = true; });
    this.canvas.addEventListener('click', (e) => {
      const near = this.under(e);
      if (near.length) this.ctl.jumpToEvent(near[0]);
      else { this.ctl.pause(); this.ctl.goTo(xToFrame(e.offsetX, this.model.length, this.canvas.clientWidth, PAD)); }
    });
    this.update();
  }

  /** Redraw the marks if the filter or the size changed, and move the playhead. */
  update(): void {
    const w = this.canvas.clientWidth, key = `${w}|${this.model.version}|${JSON.stringify(this.ctl.state.timeline)}`; // the version: a live match grows
    if (key !== this.drawnFor) { this.drawnFor = key; this.draw(); this.syncMenu(); }
    this.head.style.left = `${frameToX(this.ctl.state.tick, this.model.length, w, PAD)}px`;
  }

  private draw(): void {
    const c = this.canvas, w = c.clientWidth, hgt = c.clientHeight, dpr = window.devicePixelRatio || 1;
    c.width = Math.max(1, Math.round(w * dpr)); c.height = Math.max(1, Math.round(hgt * dpr));
    const g = c.getContext('2d')!;
    g.scale(dpr, dpr);
    g.fillStyle = 'rgba(255,255,255,0.045)';
    LANES.forEach((_l, i) => g.fillRect(PAD, i * (ROW + GAP), Math.max(0, w - 2 * PAD), ROW));
    this.buckets = bucket(this.ctl.events(), this.model.length, w, PAD);
    const colour = (f: number) => css(this.model.factions[f]?.colour ?? 0xffffff);
    for (const b of this.buckets) {
      if (b.lane < 0) continue;
      const y = b.lane * (ROW + GAP), part = ROW / b.factions.length;
      b.factions.forEach((f, i) => { g.fillStyle = colour(f); g.fillRect(b.px, y + i * part, 2, part); });
    }
    for (const b of this.buckets) {
      if (b.lane >= 0) continue;
      g.fillStyle = colour(b.factions[0]);
      g.fillRect(b.px - 1, 0, 3, hgt);
    }
    this.canvas.dataset.marks = String(this.buckets.length);
  }

  private under(e: MouseEvent) {
    const lane = Math.min(LANES.length - 1, Math.floor(e.offsetY / (ROW + GAP)));
    return eventsNear(this.buckets, lane, Math.floor(e.offsetX));
  }

  private hover(e: MouseEvent): void {
    const near = this.under(e);
    this.canvas.style.cursor = near.length ? 'pointer' : 'default';
    if (!near.length) {
      // Over an empty stretch: say which row this is.
      const lane = LANES[Math.min(LANES.length - 1, Math.floor(e.offsetY / (ROW + GAP)))];
      const div = document.createElement('div');
      div.className = 'more'; div.textContent = `${lane.name}: ${lane.kinds.map((k) => KIND_LABELS[k]).join(', ')}`;
      this.tip.replaceChildren(div);
      this.place(e);
      return;
    }
    const lines = near.slice(0, TIP_LINES).map((ev) => {
      const div = document.createElement('div'), t = document.createElement('span');
      t.className = 't mono'; t.textContent = String(this.model.tickOf(ev.frame));
      div.style.setProperty('--c', css(this.model.factions[ev.faction]?.colour ?? 0xffffff));
      div.append(document.createElement('i'), t, ev.text);
      return div;
    });
    if (near.length > TIP_LINES) { const more = document.createElement('div'); more.className = 'more'; more.textContent = `and ${near.length - TIP_LINES} more; click goes to the first`; lines.push(more); }
    this.tip.replaceChildren(...lines);
    this.place(e);
  }

  private place(e: MouseEvent): void {
    this.tip.hidden = false;
    const w = this.canvas.clientWidth, tw = this.tip.offsetWidth;
    this.tip.style.left = `${Math.max(0, Math.min(w - tw, e.offsetX - tw / 2))}px`;
  }

  private menu(): void {
    const box = $('tl-menu'), button = $('tl-filter');
    button.addEventListener('click', () => { box.hidden = !box.hidden; });
    const row = (label: string, colour: string | null, data: Record<string, string>) => {
      const l = document.createElement('label'), input = document.createElement('input');
      input.type = 'checkbox'; input.checked = true;
      Object.assign(input.dataset, data);
      input.addEventListener('change', () => this.fromMenu());
      l.append(input);
      if (colour) { const i = document.createElement('i'); i.style.background = colour; l.append(i); }
      l.append(label);
      return l;
    };
    const head = (text: string) => { const h = document.createElement('h3'); h.textContent = text; return h; };
    box.replaceChildren(
      head('Show'),
      ...LANES.flatMap((lane) => lane.kinds.map((k) => row(KIND_LABELS[k], null, { kind: k }))),
      row(KIND_LABELS.eliminated, null, { kind: 'eliminated' }),
      head('Factions'),
      ...this.model.factions.map((f, i) => row(f.name, css(f.colour), { faction: String(i) })));
  }

  private fromMenu(): void {
    const boxes = [...$('tl-menu').querySelectorAll('input')] as HTMLInputElement[];
    this.ctl.setTimelineFilter({
      hideKinds: boxes.filter((b) => b.dataset.kind && !b.checked).map((b) => b.dataset.kind as TimelineKind),
      hideFactions: boxes.filter((b) => b.dataset.faction && !b.checked).map((b) => Number(b.dataset.faction)),
    });
  }

  private syncMenu(): void {
    const { hideKinds, hideFactions } = this.ctl.state.timeline;
    for (const b of $('tl-menu').querySelectorAll('input')) {
      if (b.dataset.kind) b.checked = !hideKinds.includes(b.dataset.kind as TimelineKind);
      else if (b.dataset.faction) b.checked = !hideFactions.includes(Number(b.dataset.faction)); // other boxes (notes-view.ts) keep themselves
    }
    const off = hideKinds.filter((k) => TIMELINE_KINDS.includes(k)).length + hideFactions.length;
    const button = $('tl-filter');
    button.innerHTML = off ? ICONS.filtered : ICONS.filter;
    button.classList.toggle('filtered', off > 0);
    button.setAttribute('aria-label', off ? 'Events (filtered)' : 'Events');
    button.title = off ? 'Choose which events the timeline marks (some are hidden now)' : 'Choose which events the timeline marks';
  }
}
