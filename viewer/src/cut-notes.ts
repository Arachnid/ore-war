// The notes a shot of a cut names (`Shot.notes`), shown while that shot is on: their units and cells are marked
// on the map by the notes view (through `controller.chooseNotes`), and a small card over the caption gives each
// note's kind and title. The director (director-view.ts) says which ids are wanted; the notes come from the notes
// file the page has loaded, if any, and may arrive after the cut has started. Ids that file does not have are
// left out, with one warning in the console for the whole cut. A note was written by a model: its title goes on
// the page as text, never as HTML. In a recording nothing else of the notes is on the page.
import type { Note, NotesFile } from '../../src/commentary/notes';
import type { ShotsFile } from '../../src/commentary/shots';
import type { Controller } from './controller';

const STYLE = `
  #cut-notes { position: absolute; left: 50%; bottom: 100px; z-index: 5; transform: translateX(-50%); display: flex; flex-direction: column; gap: 3px; width: max-content; max-width: min(900px, 86%); background: rgba(14, 16, 19, 0.9); border: 1px solid var(--edge-hi); border-radius: 3px; padding: 5px 10px; font-size: 13px; line-height: 1.35; pointer-events: none; }
  #cut-notes[hidden] { display: none; }
  #cut-notes div { display: flex; align-items: baseline; gap: 8px; border-left: 3px solid var(--k, var(--dim)); padding-left: 7px; }
  #cut-notes .kind { flex: none; font-size: 11px; color: var(--k, var(--dim)); text-transform: uppercase; letter-spacing: 0.06em; }
  #cut-notes .title { font-weight: 700; overflow-wrap: anywhere; }
  body.record #notes, body.record #notes-msg { display: none !important; }
  body.record #cut-notes { font-size: 15px; }
`;
/** Pixels between the card and the caption under it. */
const GAP = 6;

export class CutNotes {
  private card = document.createElement('div');
  /** The ids the shot on screen names, as the director last gave them. */
  private wanted: readonly number[] = [];
  /** The notes file the card was last made from, and what it then showed. */
  private file: NotesFile | null = null;
  private shown: string | null = null;
  private style = document.createElement('style');
  private resized: ResizeObserver;
  private off: () => void;

  /** `caption`: the cut's caption, which the card sits just above. */
  constructor(private ctl: Controller, private cut: ShotsFile, private caption: HTMLElement) {
    this.style.textContent = STYLE;
    document.head.append(this.style);
    this.card.id = 'cut-notes'; this.card.hidden = true;
    this.card.setAttribute('aria-label', 'Notes on this shot');
    caption.after(this.card);
    // The caption is as tall as its text needs: the card keeps clear of it.
    this.resized = new ResizeObserver(() => this.place());
    this.resized.observe(caption);
    // Notes loaded (or changed, or taken away) while a shot is on are shown from then.
    this.off = ctl.onChange(() => { if (ctl.notes.file !== this.file) this.show(this.wanted); });
  }

  /** Show the notes with these ids, and no others: marked on the map, and listed on the card. Called by the
   *  director each time it makes the viewer show the cut, so that while the cut plays the choice is the cut's. */
  show(ids: readonly number[]): void {
    const ctl = this.ctl, file = ctl.notes.file;
    this.wanted = ids;
    if (file !== this.file) {
      this.file = file; this.shown = null;
      if (file) {
        const have = new Set(file.notes.map((n) => n.id));
        const missing = [...new Set(this.cut.shots.flatMap((s) => s.notes ?? []))].filter((id) => !have.has(id));
        if (missing.length) console.warn(`The cut names notes the notes file does not have, which are left out: ${missing.join(', ')}.`);
      }
    }
    const notes: Note[] = [];
    for (const id of new Set(ids)) { const n = file?.notes.find((x) => x.id === id); if (n) notes.push(n); }
    const key = notes.map((n) => n.id).join(',');
    if (key !== ctl.notes.chosen.join(',')) ctl.chooseNotes(notes.map((n) => n.id));
    if (key === this.shown) return;
    this.shown = key;
    this.card.replaceChildren(...notes.map((n) => {
      const row = document.createElement('div'), kind = document.createElement('span'), title = document.createElement('span');
      row.dataset.note = String(n.id); row.dataset.kind = n.kind;
      kind.className = 'kind'; kind.textContent = n.kind;
      title.className = 'title'; title.textContent = n.title; // a model's text: as text
      row.append(kind, title);
      return row;
    }));
    this.card.hidden = !notes.length;
    this.place();
  }

  /** Put the card just above the caption, or where the caption would be when there is none. */
  private place(): void {
    const stage = this.card.offsetParent as HTMLElement | null;
    if (!stage || this.caption.hidden) { this.card.style.bottom = this.caption.hidden ? getComputedStyle(this.caption).bottom : ''; return; }
    this.card.style.bottom = `${stage.clientHeight - this.caption.offsetTop + GAP}px`;
  }

  /** Take the card off the page: the cut it belonged to is gone. The notes stay as they are. */
  destroy(): void {
    this.off();
    this.resized.disconnect();
    this.card.remove();
    this.style.remove();
  }
}
