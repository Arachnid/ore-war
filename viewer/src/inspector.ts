// The memory and source inspector: one unit (or the wreck it left) at the current frame, re-simulated. Shows its
// program and source, the firmware it carries, its module-level variables and a hex view of its 64 KB memory, one
// 1 KB page at a time, with the bytes changed since the frame before marked. Everything a program put in memory
// was written by a model: it goes on the page as text, never as HTML.
import { paint } from './app/highlight';
import type { Controller } from './controller';
import type { ReplayModel } from './model';
import type { Inspection, ResimStatus } from './resim-client';

export const PAGE = 1024, ROW = 16, PAGES = 65536 / PAGE;

type Kid = Node | string | null | undefined | false;
function h(tag: string, attrs: Record<string, string> = {}, ...kids: Kid[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const k of kids) if (k) el.append(k);
  return el;
}
const hex = (n: number, w: number) => n.toString(16).toUpperCase().padStart(w, '0');
const printable = (b: number) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.');

/** Per page: does it hold anything, and did anything in it change. */
export function pageSummary(memory: Uint8Array, changed: Uint8Array | null): { used: boolean; changed: boolean }[] {
  const out: { used: boolean; changed: boolean }[] = [];
  for (let p = 0; p < memory.length / PAGE; p++) {
    let used = false, ch = false;
    for (let i = p * PAGE; i < (p + 1) * PAGE && !(used && ch); i++) { if (memory[i]) used = true; if (changed?.[i]) ch = true; }
    out.push({ used, changed: ch });
  }
  return out;
}

/** The page to show when none was chosen: the first with changes, else the first with anything in it. */
export function autoPage(pages: { used: boolean; changed: boolean }[]): number {
  const c = pages.findIndex((p) => p.changed);
  if (c >= 0) return c;
  return Math.max(0, pages.findIndex((p) => p.used));
}

/** A variable's value, with its hex form when it is a whole number. */
export function showValue(v: string): string {
  if (!/^-?\d+$/.test(v)) return v;
  const n = BigInt(v), bits = n >= -(2n ** 31n) && n < 2n ** 32n ? 32 : 64;
  return `${v}  (0x${BigInt.asUintN(bits, n).toString(16).toUpperCase()})`;
}

export class Inspector {
  private shown = '';
  private pending = '';
  private data: Inspection | null = null;
  private error = '';
  private sourceOf = -1;
  private hideZero = true;
  private renderedPage: number | null | undefined;
  private el: { root: HTMLElement; title: HTMLElement; note: HTMLElement; program: HTMLElement; source: HTMLElement; sourceBox: HTMLDetailsElement; vars: HTMLElement; mem: HTMLElement; status: HTMLElement };

  constructor(private model: ReplayModel, private ctl: Controller) {
    const root = document.getElementById('inspector')!, status = document.getElementById('resim')!;
    const close = h('button', { class: 'close', title: 'Close the inspector', 'aria-label': 'Close the inspector' }, '×');
    close.addEventListener('click', () => ctl.openInspector(false));
    const sourceBox = h('details', { class: 'source' }, h('summary', {}, 'Program source'), h('pre', { class: 'mono' })) as HTMLDetailsElement;
    this.el = {
      root, status, sourceBox,
      title: h('h2'), note: h('div', { class: 'note' }), program: h('dl', { class: 'program' }), source: sourceBox.querySelector('pre')!,
      vars: h('div', { class: 'vars' }), mem: h('div', { class: 'memory' }),
    };
    root.replaceChildren(h('header', {}, this.el.title, close), this.el.note, this.el.program, sourceBox,
      h('h3', {}, 'Variables'), this.el.vars, h('h3', {}, 'Memory'), this.el.mem);
    ctl.resimSource?.onStatus((s) => this.status(s));
    const s = ctl.resimSource?.status();
    if (s) this.status(s);
  }

  /** The re-simulation's word on whether it matches the recording. */
  private status(s: ResimStatus): void {
    const el = this.el.status, bad = s.mismatches[0];
    // A check that passes is for developers (?debug); spectators hear of it only when it fails.
    el.hidden = !bad && !new URLSearchParams(location.search).has('debug');
    el.classList.toggle('bad', !!bad);
    el.textContent = bad ? `Re-simulation differs from the recording from tick ${bad.tick}: what the inspector shows after that may be wrong.`
      : s.checked < s.hashes ? `Re-simulation: ${s.checked} of ${s.hashes} checkpoints match so far`
      : `Re-simulation matches the recording (${s.checked} checkpoints)`;
  }

  /** Call when the controller's state may have changed. */
  update(): void {
    const { inspector, selected, tick } = this.ctl.state;
    this.el.root.hidden = !inspector || selected === null || !this.ctl.resimSource;
    if (this.el.root.hidden) return;
    const key = `${tick}:${selected}`;
    if (key === this.shown) { if (this.renderedPage !== this.ctl.state.memoryPage) this.render(); return; }
    if (this.pending) { this.pending = key; return; } // asked again when the current request comes back
    this.fetch(key);
  }

  private fetch(key: string): void {
    this.pending = key;
    const [tick, id] = key.split(':').map(Number);
    this.ctl.inspect(id, tick).then((v) => { this.data = v; this.error = ''; }, (e: Error) => { this.data = null; this.error = e.message; }).finally(() => {
      const again = this.pending !== key ? this.pending : '';
      this.pending = '';
      this.shown = key;
      if (again) this.fetch(again);
      else this.render();
    });
  }

  private render(): void {
    this.renderedPage = this.ctl.state.memoryPage;
    const d = this.data, el = this.el, tick = this.model.tickOf(this.ctl.state.tick);
    el.root.dataset.frame = this.shown.split(':')[0];
    if (!d) {
      el.title.textContent = 'Inspector';
      el.note.textContent = this.error ? `Could not re-simulate: ${this.error}` : `Nothing with id #${this.ctl.state.selected} at tick ${tick}.`;
      for (const x of [el.program, el.vars, el.mem]) x.replaceChildren();
      el.sourceBox.hidden = true;
      return;
    }
    const faction = this.model.factions[d.faction]?.name ?? `faction ${d.faction}`;
    // A bot by its spectator name and its design; the id stays, as the tools and notes use it.
    const name = d.kind === 'base' ? 'base' : this.model.names.get(d.id) ? `${this.model.botName(d.id)} (${d.built?.name ?? 'bot'})` : d.built?.name ?? 'bot';
    el.title.textContent = `${d.state === 'wreck' ? 'Wreck of ' : ''}${faction}'s ${name}`;
    el.title.title = `#${d.id}`;
    el.note.textContent = d.state === 'wreck' ? `Destroyed. The memory and variables it died with.` : `At the end of tick ${d.frame}.`;
    el.program.replaceChildren(...[
      h('dt', {}, d.state === 'wreck' ? 'Ran' : 'Runs'), h('dd', {}, d.program ? `“${d.program.name}”` : 'no program'),
      d.built && d.built.id !== d.program?.id ? h('dt', {}, 'Built as') : null, d.built && d.built.id !== d.program?.id ? h('dd', {}, `“${d.built.name}”`) : null,
      d.firmware ? h('dt', {}, 'Firmware') : null, d.firmware ? h('dd', {}, `carries “${d.firmware.name}” to flash`) : null,
      d.stopped ? h('dt', {}, 'Stopped') : null, d.stopped ? h('dd', { class: 'trap' }, d.stopped) : null].filter((x): x is HTMLElement => !!x));
    el.sourceBox.hidden = !d.program;
    if (d.program && d.program.id !== this.sourceOf) { paint(el.source, d.program.source); this.sourceOf = d.program.id; }
    el.vars.replaceChildren(d.globals.length
      ? h('table', { class: 'mono' }, ...d.globals.map((g) => h('tr', { class: g.changed ? 'changed' : '' }, h('td', {}, g.name), h('td', {}, showValue(g.value)))))
      : h('div', { class: 'hint' }, d.program ? 'The program has no module-level variables.' : 'No program, so no variables.'));
    this.memory(d);
  }

  private memory(d: Inspection): void {
    const el = this.el.mem;
    if (!d.memory) { el.replaceChildren(h('div', { class: 'hint' }, 'No program, so no memory.')); return; }
    const mem = d.memory, changed = d.changed;
    const pages = pageSummary(mem, changed);
    const page = this.ctl.state.memoryPage ?? autoPage(pages);
    const strip = h('div', { class: 'pages', role: 'group', 'aria-label': 'Memory pages' }, ...pages.map((p, i) => {
      const b = h('button', { class: [p.used ? 'used' : '', p.changed ? 'changed' : '', i === page ? 'on' : ''].join(' ').trim(), title: `0x${hex(i * PAGE, 4)}–0x${hex(i * PAGE + PAGE - 1, 4)}${p.changed ? ', changed' : p.used ? '' : ', all zero'}`, 'data-page': String(i) });
      b.addEventListener('click', () => this.ctl.setMemoryPage(i));
      return b;
    }));
    const zero = h('input', { type: 'checkbox' }) as HTMLInputElement;
    zero.checked = this.hideZero;
    zero.addEventListener('change', () => { this.hideZero = zero.checked; this.memory(d); });
    const auto = h('button', { title: 'Follow the changes' }, 'Auto');
    auto.addEventListener('click', () => this.ctl.setMemoryPage(null));
    if (this.ctl.state.memoryPage === null) auto.classList.add('on');
    const summary = h('div', { class: 'memhead' },
      h('span', {}, changed ? `${d.changedCount} byte${d.changedCount === 1 ? '' : 's'} changed since the tick before` : d.state === 'wreck' ? 'as it died' : 'nothing to compare with'),
      h('span', { class: 'grow' }), auto, h('label', {}, zero, ' hide zero rows'));

    const rows: HTMLElement[] = [];
    let zeros = 0;
    const flush = () => { if (zeros) rows.push(h('div', { class: 'zeros' }, `… ${zeros} zero row${zeros === 1 ? '' : 's'}`)); zeros = 0; };
    for (let at = page * PAGE; at < (page + 1) * PAGE; at += ROW) {
      let any = false;
      for (let i = at; i < at + ROW; i++) if (mem[i] || changed?.[i]) { any = true; break; }
      if (!any && this.hideZero) { zeros++; continue; }
      flush();
      const hx = h('span', { class: 'hx' }), as = h('span', { class: 'as' });
      let run = '', runAs = '';
      for (let i = at; i < at + ROW; i++) {
        const b = mem[i], txt = hex(b, 2) + (i - at === 7 ? '  ' : ' ');
        if (changed?.[i]) {
          if (run) { hx.append(run); as.append(runAs); run = runAs = ''; }
          hx.append(h('b', { title: `0x${hex(i, 4)}` }, hex(b, 2)), i - at === 7 ? '  ' : ' ');
          as.append(h('b', {}, printable(b)));
        } else { run += txt; runAs += printable(b); }
      }
      if (run) { hx.append(run); as.append(runAs); }
      rows.push(h('div', { class: 'row' }, h('span', { class: 'off' }, hex(at, 4)), hx, as));
    }
    flush();
    el.replaceChildren(summary, strip, h('div', { class: 'hex mono', 'data-page': String(page) }, ...rows));
  }
}
