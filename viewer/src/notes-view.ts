// Commentary notes over the replay: loads a notes file (from ?notes=<url>, or one dropped on the page), refuses
// it unless it passes validateNotes and names this replay by its digest, and then shows it three ways: a row of
// marks on the timeline, a panel listing the notes with the summary, and, for the notes chosen, their units and
// cells marked on the map. Which notes are loaded, chosen and shown is the controller's state; this acts only
// through the controller. Everything in a notes file was written by a model and is untrusted: it goes on the
// page as text (textContent and text nodes), never as HTML. It builds its own elements, so the page needs none.
import { shortModel } from '../../src/commentary/cards';
import { replayNames } from '../../src/commentary/digest';
import { parseNotes, type Note, type NotesFile } from '../../src/commentary/notes';
import { matchClock } from '../../src/replay/bot-names';
import { ZOOM_MIN, type Controller } from './controller';
import type { ReplayModel } from './model';
import './notes.css';
import { CELL, type Scene } from './scene';
import { frameOfTick, frameToX } from './timeline';
import { PAD } from './timeline-view';

/** A notes file longer than this is not read: the most a file within the bounds could hold is far less. */
const MAX_CHARS = 4_000_000;
const FAULTS_SHOWN = 8;
const HIGHLIGHT = 0xffc107;
/** Cells kept clear around what a chosen note points at when the view moves to it. */
const MARGIN = 4;

type Kid = Node | string | null | undefined | false;
function h(tag: string, attrs: Record<string, string> = {}, ...kids: Kid[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const k of kids) if (k) el.append(k); // a string is appended as a text node
  return el;
}
const css = (colour: number) => '#' + colour.toString(16).padStart(6, '0');
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
/** When a note is about, in match time. */
const span = (n: Note) => (n.endTick !== undefined && n.endTick > n.tick ? `${matchClock(n.tick)}–${matchClock(n.endTick)}` : matchClock(n.tick));

/** An evidence line as spectators read it: ticks ("tick 302", "ticks 300-310", "ticks 452, 603", "t151") in match
 *  time, and units ("raider #31147") by the name `nameOf` gives them (it is told the word before the id), or as
 *  written when it gives none. The file keeps its ticks and ids; this is for the page only. */
export function plainEvidence(line: string, nameOf: (id: number, word: string | undefined) => string | null): string {
  const clock = (t: string) => matchClock(Number(t));
  return line
    .replace(/\bticks (\d+(?:(?:,\s*|,?\s+and\s+)\d+)+)/gi, (_m, list: string) => list.replace(/\d+/g, clock))
    .replace(/\bticks? (\d+)\s*(-|–|to)\s*(\d+)\b/gi, (_m, a: string, sep: string, b: string) => `${clock(a)}${sep === 'to' ? ' to ' : '–'}${clock(b)}`)
    .replace(/\bticks? (\d+)\b/gi, (_m, t: string) => clock(t))
    .replace(/\bt(\d+)\b/g, (_m, t: string) => clock(t))
    .replace(/(?:\b([A-Za-z][\w-]*) )?#(\d+)\b/g, (m, word: string | undefined, id: string) => nameOf(Number(id), word) ?? m);
}

/** What the map marks for the chosen notes, as data: for tests and scripts. */
export interface Highlighted { notes: number[]; units: number[]; cells: { x: number; y: number }[] }

export class NotesView {
  /** How the last load went: 'none' until one is tried. A refused load leaves notes loaded before it in place. */
  status: 'none' | 'loading' | 'loaded' | 'refused' = 'none';
  /** Why the last load was refused, a line per reason; empty when it was not. */
  refusal: string[] = [];
  /** What validateNotes changed in the file that is loaded. */
  warnings: string[] = [];

  private digest: Promise<string[]> | null = null;
  private dirty = true;
  private last = { file: null as NotesFile | null, chosen: '', current: '', layout: '' };
  private marked: Highlighted = { notes: [], units: [], cells: [] };
  private root = h('aside', { id: 'notes', 'aria-label': 'Notes', hidden: '' });
  private body = h('div', { class: 'body' });
  private by = h('span', { class: 'by' });
  private clear = h('button', { class: 'clear', title: 'Stop marking the chosen note on the map', hidden: '' }, 'Clear');
  private toast = h('div', { id: 'notes-msg', role: 'alert', hidden: '' });
  private toggle = h('button', { id: 'notes-toggle', title: 'Commentary notes on this match (n)', hidden: '' }, 'Notes');
  private row = h('div', { id: 'note-marks', role: 'group', 'aria-label': 'Notes: click a mark to go there', hidden: '' });
  private box = h('input', { type: 'checkbox', 'data-notes': '1' }) as HTMLInputElement;
  private filter = h('div', { class: 'notes-filter', hidden: '' }, h('h3', {}, 'Commentary'), h('label', {}, this.box, 'notes'));

  /** `bytes`: the replay file this page opened, or null when there is none (a match followed while it runs). */
  constructor(private model: ReplayModel, private ctl: Controller, private scene: Scene, private bytes: Uint8Array | null) {
    const close = h('button', { class: 'close', title: 'Close (n)', 'aria-label': 'Close' }, '×');
    close.addEventListener('click', () => ctl.showNotes(false));
    this.clear.addEventListener('click', () => ctl.chooseNotes([]));
    this.root.append(h('header', {}, h('h2', {}, 'Notes'), this.by, this.clear, close), this.body);
    const stage = $('stage');
    stage.insertBefore(this.root, stage.querySelector('#viewnote')); // before what its style sheet moves aside
    stage.append(this.toast);
    $('agents-toggle')?.after(this.toggle);
    $('timeline')?.append(this.row);
    $('tl-menu')?.append(this.filter);
    this.toggle.addEventListener('click', () => ctl.showNotes(!ctl.notes.open));
    this.box.addEventListener('change', () => ctl.setNoteMarks(this.box.checked));
    window.addEventListener('keydown', (e) => {
      const on = (e.target as HTMLElement | null)?.tagName;
      if (e.key === 'n' && !e.ctrlKey && !e.metaKey && !e.altKey && on !== 'INPUT' && on !== 'TEXTAREA' && ctl.notes.file) { ctl.showNotes(!ctl.notes.open); e.preventDefault(); }
    });
    // A file dropped anywhere on the page. Without this the browser would leave the viewer to show the file.
    window.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
    window.addEventListener('drop', (e) => {
      const file = e.dataTransfer?.files[0];
      if (!file) return;
      e.preventDefault();
      void this.dropped(file);
    });
    ctl.onChange(() => { this.dirty = true; });
    if ($('timeline')) new ResizeObserver(() => { this.dirty = true; }).observe($('timeline'));
    scene.onFrame(() => this.flush()); // after the scene's own draw, so units are where it has put them
  }

  /** The replay file this page's match is in, when it was not opened from it: a match followed live to its end,
   *  whose saved replay has now been fetched. Notes can be checked against it from here on. */
  useReplay(bytes: Uint8Array): void { this.bytes = bytes; this.digest = null; }

  /** Fetch a notes file and show it. Resolves to whether it was taken. */
  async fromUrl(url: string): Promise<boolean> {
    this.status = 'loading';
    let text: string;
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`the server answered ${res.status}`);
      text = await res.text();
    } catch (e) { return this.refuse('The notes file could not be fetched.', [(e as Error).message]); }
    return this.take(text);
  }

  /** A dropped file. One that is plainly a shots file (it has `shots` and no `notes`) is left to the director. */
  private async dropped(file: File): Promise<boolean> {
    if (file.size > MAX_CHARS) return this.refuse('That file is too big to be a notes file.');
    const text = await file.text();
    try { const j = JSON.parse(text); if (j && typeof j === 'object' && 'shots' in j && !('notes' in j)) return false; } catch { /* take() says it is not JSON */ }
    return this.take(text);
  }

  /** Check the text of a notes file and, if it is sound and is about this replay, show it in place of any notes
   *  loaded before. Otherwise say why not on the page and change nothing. Resolves to whether it was taken. */
  async take(text: string): Promise<boolean> {
    this.status = 'loading';
    if (text.length > MAX_CHARS) return this.refuse('That file is too big to be a notes file.');
    const r = parseNotes(text);
    if (!r.ok) return this.refuse('That notes file was refused.', r.errors);
    if (!this.bytes) return this.refuse('Notes can be shown only over a finished replay opened from its file, and this match is being followed live.');
    let names: string[];
    try { names = await (this.digest ??= replayNames(this.bytes)); }
    catch (e) { return this.refuse('The notes could not be checked against this replay.', [(e as Error).message]); }
    if (!names.includes(r.file.replay)) return this.refuse('Those notes are for a different replay, and were not loaded.', [`They name replay ${r.file.replay.slice(0, 16)}…; this one is ${names[0]!.slice(0, 16)}….`]);
    this.status = 'loaded'; this.refusal = []; this.warnings = r.warnings;
    this.toast.hidden = true;
    this.ctl.useNotes(r.file);
    return true;
  }

  /** Say on the page why a file was not loaded. Reasons may quote the file, so they go on as text. */
  private refuse(why: string, faults: string[] = []): false {
    this.status = 'refused'; this.refusal = [why, ...faults];
    const more = faults.length - FAULTS_SHOWN;
    const ok = h('button', {}, 'Dismiss');
    ok.addEventListener('click', () => { this.toast.hidden = true; });
    this.toast.replaceChildren(h('div', { class: 'why' }, why), ...faults.slice(0, FAULTS_SHOWN).map((f) => h('div', { class: 'fault' }, f)),
      more > 0 && h('div', { class: 'fault' }, `…and ${more} more.`) || '', ok);
    this.toast.hidden = false;
    return false;
  }

  private note(id: number): Note | undefined { return this.ctl.notes.file?.notes.find((n) => n.id === id); }
  /** Where a unit or its wreck was at a frame, as a cell. */
  private where(id: number, frame: number): { x: number; y: number } | undefined {
    return this.model.units(frame).find((u) => u.id === id) ?? this.model.wrecks(frame).find((w) => w.id === id);
  }

  /** The notes whose ticks cover the tick shown. */
  current(): Note[] {
    const now = this.model.tickOf(this.ctl.state.tick);
    return (this.ctl.notes.file?.notes ?? []).filter((n) => n.tick <= now && now <= (n.endTick ?? n.tick));
  }

  /** Choose a note: pause at its tick, bring its cells and units into view, mark them on the map, and show it
   *  in the panel. A note about a single unit selects that unit as well. */
  choose(id: number): void {
    const note = this.note(id);
    if (!note) return;
    const ctl = this.ctl, frame = frameOfTick(this.model, note.tick);
    ctl.pause();
    ctl.goTo(frame);
    ctl.chooseNotes([id]);
    ctl.showNotes(true);
    // The unit first: where the unit panel is a drawer over the right of the map (frame.ts), it opens with it.
    if (note.units?.length === 1) ctl.select(note.units[0]);
    this.render(); // now, so that the panel has its width
    const at = [...(note.cells ?? []), ...(note.units ?? []).map((u) => this.where(u, frame)).filter((p) => !!p)];
    if (at.length) {
      const xs = at.map((p) => p.x), ys = at.map((p) => p.y);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      // The panel lies over the left of the map: centre on the part that is left, close enough to see what
      // happens, but never so close that part of what the note points at is off the view.
      // A unit panel open as a drawer over the right of the map is left out too, where that leaves room.
      const { width, height } = this.scene.screen, panel = width - this.root.offsetWidth >= 200 ? this.root.offsetWidth : 0;
      const drawer = document.querySelector<HTMLElement>('#overlay #panel'), side = drawer && drawer.offsetWidth ? drawer.offsetWidth + 8 : 0;
      const right = width - panel - side >= 200 ? side : 0;
      const fit = Math.min((width - panel - right) / ((x1 - x0 + 1 + 2 * MARGIN) * CELL), height / ((y1 - y0 + 1 + 2 * MARGIN) * CELL));
      const zoom = Math.max(ZOOM_MIN, Math.min(Math.max(ctl.state.camera.zoom, 1.5), fit));
      ctl.setCamera((x0 + x1 + 1) / 2 - (panel - right) / 2 / (CELL * zoom), (y0 + y1 + 1) / 2, zoom);
    }
  }

  /** What the map marks now for the chosen notes: units and wrecks that are on the map as shown, and cells. */
  highlighted(): Highlighted { return this.marked; }

  /** Redraw what has changed. Called once per drawn frame. */
  flush(): void {
    if (this.dirty) { this.dirty = false; this.render(); }
    this.draw();
  }

  /** The marks on the map: a ring round each unit of a chosen note, a box on each cell. Redrawn every frame,
   *  since the units move and the line widths go with the zoom. */
  private draw(): void {
    const g = this.scene.over, chosen = this.ctl.notes.chosen; // the scene clears it before each frame
    // The small viewer (frame.ts) has too little room for them: its caption says what the shot is about.
    if (!chosen.length || document.body.classList.contains('layout-small')) { if (this.marked.notes.length) this.marked = { notes: [], units: [], cells: [] }; return; }
    const px = 1 / (CELL * this.ctl.state.camera.zoom), map = this.model.map; // one screen pixel, in cells
    const units = new Set<number>(), cells = new Map<string, { x: number; y: number }>();
    for (const id of chosen) {
      const n = this.note(id)!;
      for (const c of n.cells ?? []) if (c.x < map.width && c.y < map.height) cells.set(`${c.x},${c.y}`, c);
      for (const u of n.units ?? []) units.add(u);
    }
    for (const c of cells.values()) g.rect(c.x, c.y, 1, 1, HIGHLIGHT, 0.16).frame(c.x + 0.06, c.y + 0.06, 0.88, 0.88, Math.max(0.06, 2 * px), HIGHLIGHT, 0.95);
    const ringed: number[] = [];
    for (const id of units) {
      const at = this.scene.drawnAt(id);
      if (!at) continue;
      ringed.push(id);
      g.ring(at.x, at.y, at.r + 0.16 + 2 * px, Math.max(0.08, 2.5 * px), HIGHLIGHT, 0.95);
    }
    this.marked = { notes: [...chosen], units: ringed.sort((a, b) => a - b), cells: [...cells.values()] };
  }

  private render(): void {
    const n = this.ctl.notes, file = n.file;
    if (file !== this.last.file) { this.last = { file, chosen: '', current: '', layout: '' }; this.build(file); }
    this.root.hidden = !file || !n.open;
    this.toggle.hidden = this.filter.hidden = !file;
    this.toggle.classList.toggle('on', !!file && n.open);
    this.box.checked = n.marks;
    const rowHidden = !file || !n.marks;
    if (rowHidden !== this.row.hidden) {
      this.row.hidden = rowHidden;
      $('timeline')?.classList.toggle('with-notes', !rowHidden);
      this.scene.resize(); // the bar below the map is a row taller or shorter, and the map with it
    }
    if (!file) return;

    // The marks keep to the scrub bar's scale, whatever the width.
    const width = $('timeline')?.clientWidth ?? 0, layout = `${width}|${this.model.length}|${n.marks}`;
    if (layout !== this.last.layout && n.marks) {
      this.last.layout = layout;
      for (const b of this.row.children as Iterable<HTMLElement>) {
        const note = this.note(Number(b.dataset.note))!;
        const x0 = frameToX(frameOfTick(this.model, note.tick), this.model.length, width, PAD);
        const x1 = frameToX(frameOfTick(this.model, note.endTick ?? note.tick), this.model.length, width, PAD);
        const point = x1 - x0 < 4; // too short to draw as a stretch: a mark at its tick
        b.classList.toggle('point', point);
        b.style.left = `${point ? x0 - 2 : x0}px`;
        b.style.width = `${point ? 4 : x1 - x0}px`;
      }
    }
    const chosen = n.chosen.join(','), current = this.current().map((c) => c.id), currentKey = current.join(',');
    if (chosen === this.last.chosen && currentKey === this.last.current) return;
    for (const el of [...this.row.children, ...this.body.querySelectorAll('.note')] as HTMLElement[]) {
      const id = Number(el.dataset.note), isCurrent = current.includes(id);
      el.classList.toggle('chosen', n.chosen.includes(id));
      el.classList.toggle('current', isCurrent);
      if (isCurrent) el.setAttribute('aria-current', 'true'); else el.removeAttribute('aria-current');
    }
    this.clear.hidden = !n.chosen.length;
    // Keep the panel with the match: a note just chosen comes into view, or else the first one that has become current.
    const show = chosen !== this.last.chosen && n.chosen.length ? n.chosen[0] : currentKey !== this.last.current ? current[0] : undefined;
    if (show !== undefined) this.body.querySelector(`.note[data-note="${show}"]`)?.scrollIntoView({ block: 'nearest' });
    this.last.chosen = chosen; this.last.current = currentKey;
  }

  /** The panel's contents and the timeline's marks for a file: built once, when it is loaded. */
  private build(file: NotesFile | null): void {
    if (!file) { this.body.replaceChildren(); this.row.replaceChildren(); this.by.textContent = ''; return; }
    this.by.textContent = `by ${shortModel(file.author)}`;
    this.by.title = file.author;
    const fixed = this.warnings.length
      ? h('details', { class: 'fixed' }, h('summary', {}, `${this.warnings.length} thing${this.warnings.length === 1 ? '' : 's'} in the file ${this.warnings.length === 1 ? 'was' : 'were'} put right`), h('ul', {}, ...this.warnings.map((w) => h('li', {}, w))))
      : null;
    this.body.replaceChildren(
      h('h3', {}, 'Summary'),
      file.summary.trim() ? h('p', { class: 'summary' }, file.summary) : h('p', { class: 'summary hint' }, 'No summary.'),
      fixed ?? '',
      h('h3', {}, `${file.notes.length} note${file.notes.length === 1 ? '' : 's'}`),
      file.notes.length ? h('ol', {}, ...file.notes.map((n) => this.entry(n))) : h('div', { class: 'hint' }, 'The file has no notes in it.'));
    this.row.replaceChildren(...file.notes.map((n) => {
      const b = h('button', { 'data-note': String(n.id), 'data-kind': n.kind, title: `${span(n)} · ${n.kind} · ${n.title}`, 'aria-label': `Note at ${span(n)}: ${n.title}` });
      b.addEventListener('click', () => this.choose(n.id));
      return b;
    }));
  }

  /** A unit named in an evidence line, by its spectator name: "Fighter Kilo", "Claude Opus's base". The word written
   *  before its id goes with it when it says no more (unit, bot, base or its design); null for an id the replay lacks. */
  private unitName(id: number, word: string | undefined): string | null {
    const k = this.model.known(id);
    if (!k) return null;
    const name = k.kind === 'base' ? `${this.model.factions[k.faction]?.name ?? 'unknown'}'s base` : this.model.names.get(id) ? this.model.botName(id) : null;
    if (!name) return null;
    const w = word?.toLowerCase(), design = k.design.toLowerCase();
    const said = word && !/^(unit|bot|base)s?$/.test(w!) && w !== design && w !== `${design}s` ? `${word} ` : '';
    return said + name;
  }

  /** One note in the panel. Its head is a button that chooses it. */
  private entry(n: Note): HTMLElement {
    const head = h('button', { class: 'head', title: 'Go to this note' },
      h('span', { class: 't mono' }, span(n)), h('span', { class: 'chip kind' }, n.kind),
      n.confidence && h('span', { class: 'chip confidence', title: 'seen: read straight from the record · inferred: follows from it · guess: the author’s reading' }, n.confidence),
      h('span', { class: 'now' }, 'now'), h('span', { class: 'title' }, n.title));
    head.addEventListener('click', () => this.choose(n.id));
    const factions = (n.factions ?? []).map((f) => {
      const known = this.model.factions[f];
      return h('span', { class: 'faction-name', ...(known ? { style: `--c:${css(known.colour)}` } : {}) }, known && h('i'), known ? known.name : `faction ${f}`);
    });
    const units = (n.units ?? []).map((u) => {
      const b = h('button', { 'data-unit': String(u), title: `Select this unit (#${u})` }, this.unitName(u, undefined) ?? this.model.botName(u));
      b.addEventListener('click', () => this.ctl.select(u));
      return b;
    });
    const cells = n.cells?.length ? h('span', { class: 'cells' }, `at ${n.cells.map((c) => `${c.x},${c.y}`).join(' · ')}`) : null;
    return h('li', { class: 'note', 'data-note': String(n.id), 'data-kind': n.kind },
      head, h('div', { class: 'text' }, n.text),
      n.evidence?.length ? h('ul', { class: 'evidence', title: 'What this note rests on' }, ...n.evidence.map((e) => h('li', { title: e }, plainEvidence(e, (id, word) => this.unitName(id, word))))) : null,
      factions.length || units.length || cells ? h('div', { class: 'about' }, ...factions, ...units, cells) : null);
  }
}
