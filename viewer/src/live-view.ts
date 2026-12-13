// What the page shows of a match in progress: a LIVE mark with the phase, the tick the runner has reached and
// what the agents have spent, and a button that follows the newest tick. Reads `controller.live`; acts only
// through the controller. Its elements and their styles are made here, so the page itself does not change.
import type { Controller, LiveState } from './controller';

const STYLE = `
  #live { display: flex; flex-direction: column; justify-content: center; padding-right: 10px; border-right: 1px solid var(--edge); font-size: 11px; color: var(--dim); white-space: nowrap; }
  #live[hidden], #follow[hidden] { display: none; }
  #live b { font-size: 12px; letter-spacing: 0.12em; color: #f87171; }
  #live b::before { content: ''; display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: currentColor; margin-right: 6px; animation: live-pulse 1.4s ease-in-out infinite; }
  #live.over b { color: var(--dim); } #live.over b::before { animation: none; }
  #live.failed span { color: #f87171; white-space: normal; max-width: 320px; }
  #live.away b::before { animation: none; opacity: 0.4; }
  @keyframes live-pulse { 50% { opacity: 0.25; } }
  @media (prefers-reduced-motion: reduce) { #live b::before { animation: none; } }
`;
const money = (n: number) => `$${n < 10 ? n.toFixed(2) : n.toFixed(0)}`;

/** The words for a live match's state, apart from the page: the headline and the line under it. */
export function liveText(live: LiveState): { head: string; detail: string } {
  const spent = live.spend.filter((x): x is number => typeof x === 'number');
  const total = spent.reduce((a, b) => a + b, 0);
  const spend = spent.length && total > 0 ? ` · spent ${money(total)}` : '';
  const ticks = live.tickCap ? `tick ${live.tick} / ${live.tickCap}` : `tick ${live.tick}`;
  switch (live.phase) {
    case 'connecting': return { head: 'LIVE', detail: live.error ?? 'connecting…' };
    case 'prep': return { head: 'LIVE', detail: `prep: the agents are writing their programs${spend}` };
    case 'running': return { head: 'LIVE', detail: `${live.connected ? 'running' : live.error ?? 'reconnecting…'} · ${ticks}${spend}` };
    case 'done': return { head: 'ENDED', detail: `${ticks}${spend}` };
    case 'failed': return { head: 'FAILED', detail: live.error ?? 'the match failed' };
  }
}

export class LiveView {
  private box = document.createElement('div');
  private head = document.createElement('b');
  private detail = document.createElement('span');
  private button = document.createElement('button');
  private shown = '';

  constructor(private ctl: Controller, private factions: readonly string[]) {
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.append(style);
    this.box.id = 'live'; this.box.hidden = true;
    this.box.setAttribute('role', 'status');
    this.box.append(this.head, this.detail);
    document.getElementById('brand')!.after(this.box);
    this.button.id = 'follow'; this.button.hidden = true;
    this.button.textContent = 'Live';
    this.button.addEventListener('click', () => ctl.follow(!ctl.live?.following));
    document.getElementById('tick')!.before(this.button);
    ctl.onChange(() => this.update());
    this.update();
  }

  update(): void {
    const live = this.ctl.live;
    const key = JSON.stringify(live);
    if (key === this.shown) return;
    this.shown = key;
    this.box.hidden = !live;
    const open = !!live && live.phase !== 'done' && live.phase !== 'failed';
    this.button.hidden = !open;
    if (!live) return;
    const { head, detail } = liveText(live);
    this.head.textContent = head; this.detail.textContent = detail;
    this.box.className = [live.phase === 'done' ? 'over' : '', live.phase === 'failed' ? 'failed over' : '', open && !live.connected ? 'away' : ''].filter(Boolean).join(' ');
    this.box.dataset.phase = live.phase;
    const spent = live.spend.map((x, i) => `${this.factions[i] ?? `faction ${i}`}: ${typeof x === 'number' ? money(x) : 'unknown'}`).join(' · ');
    this.box.title = spent ? `Spend at list prices: ${spent}` : '';
    this.button.classList.toggle('on', live.following);
    this.button.title = live.following ? 'Following the newest tick; scrub back or pause to stop' : 'Go to the newest tick and stay with it (End)';
    this.button.setAttribute('aria-pressed', String(live.following));
  }
}
