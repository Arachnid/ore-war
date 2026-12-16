// The agent panel: what each faction's agent saw, thought, said and did, synchronised to playback,
// and every direct message in one list. Reads the AgentFeed model; acts only through the controller.
// Everything shown here was written by a model: it goes on the page as text (textContent, text nodes),
// never as HTML. Wake-up bodies are built only when opened, and long texts are cut until asked for.
import './agents.css';
import type { AgentPanelState, AgentView, Controller } from './controller';
import type { AgentFeed, Dm, FeedItem, WakeEntry } from './feed';
import type { ReplayModel } from './model';

const PAGE = 20;          // wake-ups or messages shown before "show earlier"
const CLIP_RESULT = 600;  // characters of a tool result shown before "show all"
const CLIP_TEXT = 2000;   // of reasoning, replies, reports and tool arguments

type Kid = Node | string | null | undefined | false;
function h(tag: string, attrs: Record<string, string> = {}, ...kids: Kid[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const k of kids) if (k) el.append(k);
  return el;
}
const css = (colour: number) => '#' + colour.toString(16).padStart(6, '0');
const k = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const money = (x: number | null) => (x === null ? '' : `$${x < 0.1 ? x.toFixed(3) : x.toFixed(2)}`);

/** Text, cut to `n` characters with a button that shows the rest. */
function clipped(text: string, n: number, cls: string, tag = 'pre'): HTMLElement {
  const el = h(tag, { class: cls });
  if (text.length <= n) { el.textContent = text; return el; }
  el.textContent = text.slice(0, n) + '…';
  const more = h('button', { class: 'more' }, `Show all ${text.length.toLocaleString()} characters`);
  more.addEventListener('click', () => { el.textContent = text; more.remove(); });
  return h('div', {}, el, more);
}
/** A <details> whose body is made the first time it is opened. */
function lazy(cls: string, summary: Kid[], body: () => Kid[], open = false): HTMLDetailsElement {
  const d = h('details', { class: cls }, h('summary', {}, ...summary)) as HTMLDetailsElement;
  let built = false;
  const build = () => { if (built || !d.open) return; built = true; d.append(...body().filter((x): x is Node | string => !!x)); };
  d.addEventListener('toggle', build);
  if (open) { d.open = true; build(); }
  return d;
}

export class AgentPanel {
  private dirty = true;
  private rendered = '';
  private seen: AgentPanelState | null = null;
  private limit = PAGE;
  private cards = new Map<string, HTMLDetailsElement>();
  private tabs: HTMLElement;
  private body: HTMLElement;

  constructor(private feed: AgentFeed, private model: ReplayModel, private ctl: Controller, private root: HTMLElement, toggle?: HTMLElement) {
    ctl.onChange(() => { this.dirty = true; });
    this.tabs = h('nav', { class: 'tabs', role: 'tablist' });
    const close = h('button', { class: 'close', title: 'Close (a)', 'aria-label': 'Close the agent panel' }, '×');
    close.addEventListener('click', () => ctl.hideAgent());
    this.body = h('div', { class: 'body' });
    root.replaceChildren(h('header', {}, this.tabs, close), this.body);
    const views: AgentView[] = [...model.factions.map((_f, i) => i), 'dms'];
    for (const v of views) {
      const f = typeof v === 'number' ? model.factions[v] : undefined;
      const b = h('button', { role: 'tab', 'data-view': String(v), ...(f ? { style: `--c:${css(f.colour)}` } : {}) }, f ? f.name : 'Messages');
      b.addEventListener('click', () => ctl.showAgent(v));
      this.tabs.append(b);
    }
    toggle?.addEventListener('click', () => ctl.toggleAgent());
    window.addEventListener('keydown', (e) => {
      const on = (e.target as HTMLElement | null)?.tagName;
      if (e.key === 'a' && !e.ctrlKey && !e.metaKey && !e.altKey && on !== 'INPUT' && on !== 'TEXTAREA') { ctl.toggleAgent(); e.preventDefault(); }
    });
  }

  private tickNow(): number { return this.model.tickOf(this.ctl.state.tick); }
  /** The frame at which a tick was recorded (the last one at or before it). */
  private frameOf(tick: number): number {
    const ticks = this.model.replay.ticks;
    let lo = 0, hi = ticks.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (ticks[mid].t <= tick) lo = mid + 1; else hi = mid; }
    return Math.max(0, lo - 1);
  }
  private name(f: number): string { return this.model.factions[f]?.name ?? `faction ${f}`; }
  private swatch(f: number): HTMLElement { return h('i', { class: 'sw', style: `--c:${css(this.model.factions[f]?.colour ?? 0xffffff)}` }); }

  /** Redraw if anything it shows has changed. Call once per drawn frame. */
  flush(): void {
    if (!this.dirty) return;
    this.dirty = false;
    const a = this.ctl.agent, fresh = a !== this.seen;
    if (fresh && this.seen && a.view !== this.seen.view) this.limit = PAGE;
    this.seen = a;
    this.root.hidden = !a.open;
    if (!a.open) return;
    for (const b of this.tabs.children) b.setAttribute('aria-selected', String((b as HTMLElement).dataset.view === String(a.view)));
    const tick = this.tickNow();
    // Messages: redrawn when one is sent or read, not at every tick.
    const dms = a.view === 'dms' ? this.feed.dmsUpTo(tick) : [];
    const count = a.view === 'dms' ? dms.length : this.feed.countUpTo(a.view, tick);
    const key = `${a.view}:${count}:${this.limit}:${a.view === 'dms' ? dms.filter((d) => d.read !== undefined && d.read <= tick).length : ''}`;
    if (key !== this.rendered) {
      this.rendered = key;
      if (a.view === 'dms') this.renderDms(tick); else this.renderFaction(a.view, count);
    }
    if (fresh && a.focus !== null && a.view !== 'dms') {
      const e = this.feed.wakeAt(a.view, this.model.tickOf(a.focus));
      const card = e && this.cards.get(`${e.faction}:${e.index}`);
      if (card) { card.open = true; this.body.scrollTop = card.offsetTop; } // not scrollIntoView: that would scroll the page too
    }
  }

  private more(left: number): HTMLElement {
    const b = h('button', { class: 'more' }, `Show ${Math.min(PAGE, left)} earlier (${left} more)`);
    b.addEventListener('click', () => { this.limit += PAGE; this.dirty = true; this.flush(); });
    return b;
  }

  private renderFaction(f: number, count: number): void {
    const list = this.feed.wakes(f), latest = list[count - 1];
    const top = latest
      ? h('div', { class: 'sum' }, `${count} wake-up${count === 1 ? '' : 's'} so far`,
        latest.total.usage.calls ? ` · ${latest.total.usage.calls} model calls · ${k(latest.total.usage.input)} tokens in, ${k(latest.total.usage.output)} out` : ' · no model calls',
        latest.total.cost !== null ? ` · ${money(latest.total.cost)}` : latest.total.usage.calls ? ' · no price known for this model' : '')
      : h('div', { class: 'sum' }, `${this.name(f)} has not woken yet.`);
    const cards: HTMLElement[] = [];
    for (let i = count - 1; i >= Math.max(0, count - this.limit); i--) {
      const id = `${f}:${i}`;
      let card = this.cards.get(id);
      if (!card) { card = this.card(list[i], i === count - 1); this.cards.set(id, card); }
      cards.push(card);
    }
    this.body.replaceChildren(h('div', { class: 'who', style: `--c:${css(this.model.factions[f]?.colour ?? 0xffffff)}` }, this.name(f), h('small', {}, this.model.factions[f]?.model ?? '')),
      top, ...cards, ...(count > this.limit ? [this.more(count - this.limit)] : []));
  }

  private card(e: WakeEntry, open: boolean): HTMLDetailsElement {
    const u = e.usage;
    const bits: Kid[] = [h('span', { class: 't mono' }, `tick ${e.tick}`)];
    if (e.skipped) bits.push(h('span', { class: 'lost' }, 'lost'));
    if (e.commands.length) bits.push(h('span', { class: 'chip' }, `${e.commands.length} command${e.commands.length === 1 ? '' : 's'}`));
    if (e.dmsSent.length) bits.push(h('span', { class: 'chip' }, `${e.dmsSent.length} sent`));
    if (e.dmsReceived.length) bits.push(h('span', { class: 'chip' }, `${e.dmsReceived.length} received`));
    if (e.studied.length) bits.push(h('span', { class: 'chip wreck', title: e.studied.map((s) => `read ${this.name(s.from)}'s ${s.design} #${s.id}`).join('; ') }, `read ${e.studied.length === 1 ? 'a wreck' : `${e.studied.length} wrecks`}`));
    if (e.notesChanged) bits.push(h('span', { class: 'chip' }, 'notes'));
    if (u) bits.push(h('span', { class: 'use', title: `${u.calls} model calls; ${u.input} tokens in (${u.cacheRead} read from cache, ${u.cacheWrite} written to it), ${u.output} out. Running total: ${e.total.usage.input} in, ${e.total.usage.output} out.` },
      `${k(u.input)} in · ${k(u.output)} out${e.cost !== null ? ` · ${money(e.cost)}` : ''}${e.total.cost !== null ? ` (Σ ${money(e.total.cost)})` : ''}`));
    const card = lazy('wake', bits, () => this.wakeBody(e), open);
    card.dataset.tick = String(e.tick);
    return card;
  }

  private wakeBody(e: WakeEntry): Kid[] {
    const out: Kid[] = [];
    if (e.skipped) out.push(h('div', { class: 'lost-why' }, `Lost wake-up: ${e.skipped}`));
    const img = e.observation.image && /^[A-Za-z0-9+/]+=*$/.test(e.observation.image) ? e.observation.image : undefined;
    out.push(lazy('report', [`Report${img ? ' and map image' : ''} (${e.observation.text.split('\n').length} lines)`], () => [
      img ? h('img', { src: `data:image/png;base64,${img}`, alt: 'The map image the agent was shown' }) : null,
      clipped(e.observation.text, CLIP_TEXT * 4, 'report-text'),
    ]));
    for (const d of e.dmsReceived) out.push(h('div', { class: 'dm in' }, this.swatch(d.from), h('b', {}, `From ${this.name(d.from)}${d.parting ? ', on conceding' : ''}`), h('span', { class: 't' }, ` (sent at tick ${d.tick})`), clipped(d.text, CLIP_TEXT, 'text', 'div')));
    for (const s of e.studied) out.push(h('div', { class: 'studied' }, this.swatch(s.from), h('b', {}, 'Read a captured wreck: '), `${this.name(s.from)}'s ${s.design} #${s.id} (memory, variables and program)`));
    for (const item of e.items) out.push(this.item(item));
    if (e.commands.length) out.push(h('h4', {}, 'Commands'), h('ul', { class: 'cmds mono' }, ...e.commands.map((c) => h('li', {}, c))));
    for (const d of e.dmsSent) out.push(h('div', { class: 'dm out' }, this.swatch(d.to), h('b', {}, `To ${this.name(d.to)}${d.parting ? ', on conceding' : ''}`), clipped(d.text, CLIP_TEXT, 'text', 'div')));
    out.push(this.notes(e));
    return out;
  }

  private item(it: FeedItem): HTMLElement {
    switch (it.kind) {
      case 'reasoning': return h('div', { class: 'reasoning' }, h('span', { class: 'label' }, 'thinking'), clipped(it.text, CLIP_TEXT, 'text', 'div'));
      case 'text': return h('div', { class: 'said' }, clipped(it.text, CLIP_TEXT, 'text', 'div'));
      case 'notice': return h('div', { class: 'notice' }, clipped(it.text, CLIP_TEXT, 'text', 'div'));
      case 'raw': return clipped(it.text, CLIP_RESULT, 'raw');
      case 'call': return lazy('call' + (it.isError ? ' error' : ''), [h('code', {}, it.name), h('span', { class: 'args' }, it.summary ? ` ${it.summary}` : ''), it.result === undefined ? h('span', { class: 'chip' }, 'no result') : it.isError ? h('span', { class: 'chip err' }, 'error') : null], () => [
        it.args ? clipped(it.args, CLIP_TEXT, 'args') : null,
        it.result !== undefined ? clipped(it.result, CLIP_RESULT, 'result') : null,
      ]);
    }
  }

  private notes(e: WakeEntry): HTMLElement {
    if (!e.notesChanged) return h('div', { class: 'notes-same' }, e.notes ? 'Notes unchanged.' : 'No notes.');
    const diff = e.notesDiff;
    const full = lazy('notes', ['Notes, in full'], () => [clipped(e.notes, CLIP_TEXT * 4, 'text')]);
    if (!diff) return h('div', {}, h('h4', {}, 'Notes changed'), full);
    const lines = diff.map((l) => h('div', { class: l.op === '+' ? 'add' : l.op === '-' ? 'del' : 'same' }, `${l.op} ${l.text}`));
    return h('div', {}, h('h4', {}, 'Notes changed'), h('div', { class: 'diff mono' }, ...lines), full);
  }

  private renderDms(tick: number): void {
    const all = this.feed.dmsUpTo(tick);
    const rows: HTMLElement[] = [];
    for (let i = all.length - 1; i >= Math.max(0, all.length - this.limit); i--) rows.push(this.dmRow(all[i], tick));
    this.body.replaceChildren(
      h('div', { class: 'sum' }, all.length ? `${all.length} direct message${all.length === 1 ? '' : 's'} so far, newest first` : 'No direct messages yet.'),
      ...rows, ...(all.length > this.limit ? [this.more(all.length - this.limit)] : []));
  }

  private dmRow(d: Dm, tick: number): HTMLElement {
    const go = h('button', { class: 'link', title: `Show ${this.name(d.from)}'s wake-up at tick ${d.tick}` }, `tick ${d.tick}`);
    go.addEventListener('click', () => this.ctl.showAgent(d.from, this.frameOf(d.tick)));
    const status = d.read === undefined ? 'never read' : d.read <= tick ? `read at tick ${d.read}` : 'not read yet';
    return h('div', { class: 'dm-row' }, h('div', { class: 'head' }, go, ' ', this.swatch(d.from), h('b', {}, this.name(d.from)), ' → ', this.swatch(d.to), h('b', {}, this.name(d.to)), h('span', { class: 't' }, `${d.parting ? ' · on conceding' : ''} ${status}`)),
      clipped(d.text, CLIP_TEXT, 'text', 'div'));
  }
}
