// While a live match waits on its agents: which ones it is waiting on and what each is doing, as near to live as the
// runner can read their harnesses (src/harness/live.ts). Two places show it. Over the map, a "Waiting on ..." bar
// that says for how long, and opens the feed when pressed. At the top of the feed (the events drawer), each agent's
// newest steps: what it is thinking, writing and running, and what came back. Reads `controller.live`; text from
// agents goes on the page as text, never as HTML.
import type { AgentActivity, LiveStep } from '../../src/harness/live';
import { matchClock } from '../../src/replay/bot-names';
import type { Controller, LiveState } from './controller';

const STYLE = `
  #waiting { display: flex; margin-top: 2px; align-items: center; gap: 8px; max-width: min(640px, calc(100% - 16px));
    padding: 6px 12px; background: rgba(14, 16, 19, 0.92); border: 1px solid var(--accent, #D4651D); border-radius: 3px; color: var(--fg, #e5e7eb); font: inherit; font-size: 13px; cursor: pointer; text-align: left; }
  #waiting[hidden] { display: none; }
  body.drawers #top #waiting { pointer-events: auto; align-self: center; }
  @media (max-width: 700px), (max-height: 500px) { #waiting { font-size: 12px; padding: 4px 8px; margin-top: 4px; } }
  #waiting:hover { background: rgba(40, 30, 20, 0.95); }
  #waiting .dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--accent, #D4651D); animation: waiting-pulse 1.4s ease-in-out infinite; }
  #waiting .who { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #waiting .time { flex: none; font-variant-numeric: tabular-nums; color: var(--dim, #9ca3af); }
  #waiting .go { flex: none; color: var(--accent, #D4651D); font-weight: 600; white-space: nowrap; }
  #waiting-small { display: none; }
  body.layout-small #waiting-small:not([hidden]) { display: flex; align-items: center; gap: 6px; position: absolute; left: 10px; top: 40px; z-index: 2; max-width: calc(100% - 20px); padding: 4px 8px;
    background: rgba(14, 16, 19, 0.9); border-radius: 3px; color: var(--fg, #e5e7eb); font-size: 12px; pointer-events: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #waiting-small .dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--accent, #D4651D); animation: waiting-pulse 1.4s ease-in-out infinite; }
  body.show-feed #waiting .go { display: none; }
  #feed-toggle.busy::after { content: ''; display: inline-block; width: 7px; height: 7px; margin-left: 6px; border-radius: 50%; background: var(--accent, #D4651D); vertical-align: 1px; animation: waiting-pulse 1.4s ease-in-out infinite; }
  #now[hidden] { display: none; }
  #now { margin-bottom: 10px; padding-bottom: 8px; border-bottom: 1px solid var(--edge, #2a2f36); white-space: normal; }
  #now h3 { color: var(--accent, #D4651D) !important; }
  #now .agent { margin: 6px 0 0; border-left: 3px solid var(--c); padding-left: 8px; }
  #now .agent header { display: flex; flex-wrap: wrap; gap: 2px 8px; align-items: baseline; font-size: 12px; }
  #now .agent header b { font-size: 13px; }
  #now .agent header span { color: var(--dim, #9ca3af); }
  #now .agent.done { opacity: 0.6; }
  #now ol { list-style: none; margin: 4px 0 0; padding: 0; display: grid; gap: 4px; font-size: 12px; line-height: 1.35; }
  #now li { white-space: pre-wrap; overflow-wrap: anywhere; cursor: default; overflow: visible; text-overflow: clip; }
  #now li:hover { color: inherit; }
  #now li.think { color: var(--dim, #9ca3af); font-style: italic; }
  #now li .label { font-style: normal; font-size: 10px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--dim, #9ca3af); margin-right: 6px; }
  #now li.tool code { display: block; font-family: "IBM Plex Mono", ui-monospace, monospace; font-size: 11.5px; color: #e5e7eb; background: rgba(255, 255, 255, 0.05); padding: 2px 5px; border-radius: 2px; }
  #now li.tool.running code::after { content: ' …'; color: var(--accent, #D4651D); }
  #now li.tool.error code { border-left: 2px solid #f87171; }
  #now li.tool pre { margin: 2px 0 0; max-height: 7.5em; overflow: auto; font-family: "IBM Plex Mono", ui-monospace, monospace; font-size: 11px; color: var(--dim, #9ca3af); white-space: pre-wrap; }
  #now .empty { color: var(--dim, #9ca3af); font-size: 12px; margin-top: 3px; }
  body.drawers #feed.has-now { width: min(460px, calc(100% - 16px)); max-height: min(560px, 70%); }
  @keyframes waiting-pulse { 50% { opacity: 0.25; } }
  @media (prefers-reduced-motion: reduce) { #waiting .dot, #waiting-small .dot, #feed-toggle.busy::after { animation: none; } }
`;

/** The agents a live match is waiting on now: those still at work in an open match. */
export function waitingOn(live: LiveState | null): AgentActivity[] {
  if (!live || (live.phase !== 'running' && live.phase !== 'prep')) return [];
  return (live.agents ?? []).filter((a) => a.state === 'working');
}

/** How long, as "0:42" or "12:05". */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** How long an agent has been at it: by the wall clock, and never less than the runner itself last said. */
export function busyFor(a: AgentActivity, now: number): number { return Math.max(now - a.since, a.at - a.since); }

/** The words for what an agent is doing now: its newest step, in a few words. */
export function doingNow(a: AgentActivity): string {
  if (a.paused) return 'its model provider is down, so the game is paused';
  const s = a.steps[a.steps.length - 1];
  if (!s) return 'reading its report';
  if (s.kind === 'think') return 'thinking';
  if (s.kind === 'say') return 'writing';
  const what = s.text.split('\n')[0];
  return s.state === 'running' ? `running ${what}` : `ran ${what}`;
}

/** The bar's words: who the match is waiting on, and what it is doing when there is only one. */
export function waitingText(working: readonly AgentActivity[], name: (f: number) => string): string {
  if (!working.length) return '';
  if (working.length === 1) return `Waiting on ${name(working[0].faction)}: ${clip(doingNow(working[0]), 60)}`;
  return `Waiting on ${working.map((a) => name(a.faction)).join(' and ')}`;
}

const clip = (t: string, n: number) => (t.length <= n ? t : t.slice(0, n - 1) + '…');
const css = (colour: number) => '#' + colour.toString(16).padStart(6, '0');
type Kid = Node | string | null | undefined | false;
function h(tag: string, attrs: Record<string, string> = {}, ...kids: Kid[]): HTMLElement {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  for (const k of kids) if (k) e.append(k);
  return e;
}

export class ActivityView {
  private bar = h('button', { id: 'waiting', type: 'button', hidden: '', title: 'See what the agents are doing: their newest thinking, writing and commands, in the feed' });
  private barText = h('span', { class: 'who' });
  private barTime = h('span', { class: 'time' });
  /** The small viewer's line, over the map's corner: the whole small viewer is a button that opens the full one. */
  private small = h('div', { id: 'waiting-small', hidden: '' });
  private smallText = h('span');
  private now = document.getElementById('now') ?? h('div', { id: 'now' });
  private shown = '';
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private ctl: Controller, private factions: readonly { name: string; model: string; colour: number }[], private clock: () => number = Date.now) {
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.append(style);
    this.bar.append(h('i', { class: 'dot' }), this.barText, this.barTime, h('span', { class: 'go' }, 'See what it’s doing ›'));
    this.bar.addEventListener('click', () => this.openFeed());
    // Under the faction cards (in Timeline, frame.ts puts them over the map).
    const top = document.getElementById('top');
    if (top) top.append(this.bar); else document.getElementById('stage')?.append(this.bar);
    this.small.append(h('i', { class: 'dot' }), this.smallText);
    document.getElementById('stage')?.append(this.small);
    const feed = document.getElementById('feed');
    if (feed && !this.now.parentElement) feed.prepend(this.now);
    this.now.hidden = true;
    ctl.onChange(() => this.update());
    this.update();
  }

  /** Opens the events drawer (Feed) if it is closed, and shows its top. */
  private openFeed(): void {
    if (!document.body.classList.contains('show-feed')) document.getElementById('feed-toggle')?.click();
    document.getElementById('feed')?.scrollTo?.({ top: 0 });
  }

  private name(f: number): string { return this.factions[f]?.name ?? `faction ${f}`; }

  update(): void {
    const live = this.ctl.live, open = !!live && (live.phase === 'running' || live.phase === 'prep');
    const agents = open ? live!.agents ?? [] : [];
    const working = waitingOn(live);
    const key = JSON.stringify(agents);
    if (key !== this.shown) { this.shown = key; this.draw(agents, working.length > 0); }
    this.tick(working);
    // The clock in the bar and the cards moves on while anyone is at work.
    if (working.length && this.timer === null) this.timer = setInterval(() => this.tick(waitingOn(this.ctl.live)), 1000);
    if (!working.length && this.timer !== null) { clearInterval(this.timer); this.timer = null; }
  }

  /** The words that change with the clock. */
  private tick(working: AgentActivity[]): void {
    const now = this.clock();
    this.bar.hidden = !working.length;
    const name = (f: number) => this.name(f);
    this.barText.textContent = waitingText(working, name);
    this.barTime.textContent = working.length ? elapsed(Math.max(...working.map((a) => busyFor(a, now)))) : '';
    this.smallText.textContent = working.length ? `${waitingText(working, name)} · ${this.barTime.textContent}` : '';
    this.small.hidden = !working.length;
    document.getElementById('feed-toggle')?.classList.toggle('busy', working.length > 0);
    for (const el of this.now.querySelectorAll<HTMLElement>('[data-since]')) el.textContent = elapsed(Math.max(now - Number(el.dataset.since), Number(el.dataset.least)));
  }

  private draw(agents: AgentActivity[], anyWorking: boolean): void {
    const feed = document.getElementById('feed');
    feed?.classList.toggle('has-now', agents.length > 0 && anyWorking);
    if (!agents.length || !anyWorking) { this.now.hidden = true; this.now.replaceChildren(); return; }
    const cards = agents.map((a) => this.card(a));
    const names = agents.filter((a) => a.state === 'working').map((a) => this.name(a.faction));
    this.now.replaceChildren(h('h3', {}, `Live · waiting on ${names.join(' and ')}`), ...cards);
    this.now.hidden = false;
  }

  private card(a: AgentActivity): HTMLElement {
    const f = this.factions[a.faction];
    const time = h('span', { 'data-since': String(a.since), 'data-least': String(a.at - a.since) }, elapsed(busyFor(a, this.clock())));
    const head = h('header', {}, h('b', {}, this.name(a.faction)),
      a.state === 'working'
        ? h('span', {}, 'at work for ', time, ` · woken at ${matchClock(a.tick)} · ${a.commands} of ${a.budget} game commands`)
        : h('span', {}, `turn over (${a.commands} game commands); waiting on the others`));
    const steps = a.state === 'working' ? a.steps : [];
    const list = a.paused ? h('div', { class: 'empty' }, `Its model provider did not answer (${clip(a.paused, 120)}). The game is paused until it does; it will be woken again shortly.`)
      : steps.length ? h('ol', {}, ...steps.map(stepItem))
      : a.state === 'working' ? h('div', { class: 'empty' }, 'Woken: reading its report. Its first steps show here as it takes them.') : null;
    return h('article', { class: `agent ${a.state}`, style: `--c:${css(f?.colour ?? 0x9ca3af)}`, 'data-faction': String(a.faction) }, head, list);
  }
}

function stepItem(s: LiveStep): HTMLElement {
  if (s.kind === 'think') return h('li', { class: 'think' }, h('span', { class: 'label' }, 'thinking'), s.text);
  if (s.kind === 'say') return h('li', { class: 'say' }, s.text);
  const call = s.tool === 'bash' ? `$ ${s.text}` : `${s.tool ?? 'tool'}${s.text ? ` ${s.text}` : ''}`;
  return h('li', { class: `tool ${s.state ?? 'done'}` }, h('code', {}, call), s.out ? h('pre', {}, s.out) : null);
}
