// What the page shows of a match in progress: a LIVE mark with the phase, the tick the runner has reached and
// what the agents have spent, how its commentary is coming on, and a button that follows the newest tick. Reads `controller.live`; acts only
// through the controller. Its elements and their styles are made here, so the page itself does not change.
import { stopMatch } from './app/api';
import { forgetStopToken, stopTokenFor } from './app/stop-token';
import type { Controller, LiveState } from './controller';
import { waitingOn } from './activity-view';

const STYLE = `
  #live { display: flex; flex-direction: column; justify-content: center; padding-right: 10px; border-right: 1px solid var(--edge); font-size: 11px; color: var(--dim); white-space: nowrap; }
  #live[hidden], #follow[hidden], #stop[hidden] { display: none; }
  #stop { align-self: center; margin: 0 10px; padding: 3px 10px; background: #3a1f1f; border: 1px solid #f87171; border-radius: 3px; color: #fecaca; cursor: pointer; white-space: nowrap; }
  #stop:disabled { opacity: 0.6; cursor: default; }
  #live b { font-size: 12px; letter-spacing: 0.12em; color: #f87171; }
  #live b::before { content: ''; display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: currentColor; margin-right: 6px; animation: live-pulse 1.4s ease-in-out infinite; }
  #live.over b { color: var(--dim); } #live.over b::before { animation: none; }
  #live.failed span { color: #f87171; white-space: normal; max-width: 320px; }
  #live.commentary b { color: var(--accent); }
  #live.over span { white-space: normal; max-width: 420px; }
  #live.away b::before { animation: none; opacity: 0.4; }
  @keyframes live-pulse { 50% { opacity: 0.25; } }
  @media (prefers-reduced-motion: reduce) { #live b::before { animation: none; } }
`;
const money = (n: number) => `$${n < 10 ? n.toFixed(2) : n.toFixed(0)}`;

/** The words for a live match's state, apart from the page: the headline and the line under it. */
export function liveText(live: LiveState, names: readonly string[] = []): { head: string; detail: string } {
  const spent = live.spend.filter((x): x is number => typeof x === 'number');
  const total = spent.reduce((a, b) => a + b, 0);
  const spend = spent.length && total > 0 ? ` · spent ${money(total)}` : '';
  const ticks = live.tickCap ? `tick ${live.tick} / ${live.tickCap}` : `tick ${live.tick}`;
  // The commentary's own words: what it has written, or why there is none. Text from the server, shown as text.
  const c = live.commentary;
  const written = c ? `${c.notes} ${c.notes === 1 ? 'note' : 'notes'}, ${c.shots} ${c.shots === 1 ? 'shot' : 'shots'}` : '';
  const commentary = !c ? '' : c.state === 'failed' ? ` · no commentary: ${c.message ?? 'it failed'}` : c.state === 'done' ? ` · commentary: ${written}${c.finished === false ? ' (cut short)' : ''}` : '';
  // History is still arriving (a match joined late): the viewer is not at the live edge yet, so it does not say LIVE's tick.
  if (live.catchingUp && (live.phase === 'connecting' || live.phase === 'running')) return { head: 'LIVE', detail: 'catching up…' };
  switch (live.phase) {
    case 'connecting': return { head: 'LIVE', detail: live.error ?? 'connecting…' };
    case 'prep': return { head: 'LIVE', detail: `prep: the agents are writing their programs${spend}` };
    case 'running': {
      const working = waitingOn(live).map((a) => names[a.faction] ?? `faction ${a.faction}`);
      const state = !live.connected ? live.error ?? 'reconnecting…' : working.length ? `waiting on ${working.join(' and ')}` : 'running';
      return { head: 'LIVE', detail: `${state} · ${ticks}${spend}` };
    }
    case 'commentary': return { head: 'COMMENTARY', detail: `${live.connected ? 'the match is over; the commentator is studying it' : live.error ?? 'reconnecting…'} · ${written || 'starting'}${typeof c?.usd === 'number' && c.usd > 0 ? ` · spent ${money(c.usd)}` : ''}` };
    case 'done': return { head: 'ENDED', detail: `${ticks}${spend}${commentary}` };
    case 'failed': return { head: 'FAILED', detail: live.error ?? 'the match failed' };
  }
}

export class LiveView {
  private box = document.createElement('div');
  private head = document.createElement('b');
  private detail = document.createElement('span');
  private button = document.createElement('button');
  private shown = '';

  /** `stop`: the creator's Stop button (see stopButton), shown beside the mark while the match is live. */
  constructor(private ctl: Controller, private factions: readonly string[], private stop: HTMLElement | null = null) {
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.append(style);
    this.box.id = 'live'; this.box.hidden = true;
    this.box.setAttribute('role', 'status');
    this.box.append(this.head, this.detail);
    document.getElementById('brand')!.after(this.box);
    if (stop) this.box.after(stop);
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
    this.button.hidden = !open || live.phase === 'commentary'; // no newer tick will come
    if (this.stop) this.stop.hidden = !open;
    if (!live) return;
    const { head, detail } = liveText(live, this.factions);
    this.head.textContent = head; this.detail.textContent = detail;
    this.box.className = [live.phase === 'done' ? 'over' : '', live.phase === 'failed' ? 'failed over' : '', live.phase === 'commentary' ? 'commentary' : '', open && !live.connected ? 'away' : ''].filter(Boolean).join(' ');
    this.box.dataset.commentary = live.commentary?.state ?? '';
    this.box.dataset.phase = live.phase;
    const spent = live.spend.map((x, i) => `${this.factions[i] ?? `faction ${i}`}: ${typeof x === 'number' ? money(x) : 'unknown'}`).join(' · ');
    this.box.title = spent ? `Spend at list prices: ${spent}` : '';
    // Lit only at the live edge: while the history is still arriving it says so instead.
    const catching = !!live.catchingUp && open, lit = live.following && !catching;
    this.button.textContent = catching ? 'Catching up…' : 'Live';
    this.button.classList.toggle('on', lit);
    this.button.classList.toggle('catching', catching);
    this.button.title = catching ? 'The match so far is still arriving; it goes to the newest tick once it has' : live.following ? 'Following the newest tick; scrub back or pause to stop' : 'Go to the newest tick and stay with it (End)';
    this.button.setAttribute('aria-pressed', String(lit));
  }
}

/** The Stop button for a hosted match, for the tab that created it: null when this tab holds no stop token for it
 *  (the setup page keeps the token in sessionStorage). Stopping ends the match at its next wake-up; the replay is kept. */
export function stopButton(id: string): HTMLButtonElement | null {
  const token = stopTokenFor(id);
  if (!token) return null;
  const button = document.createElement('button');
  button.id = 'stop';
  const idle = () => { button.disabled = false; button.textContent = 'Stop match'; };
  idle();
  button.title = 'End this match at its next wake-up (or its commentary, once the match is over). The replay is kept.';
  button.addEventListener('click', () => {
    button.disabled = true; button.textContent = 'Stopping…';
    stopMatch(id, token).then(() => forgetStopToken(id), (e: unknown) => { idle(); button.title = `The match was not stopped. ${e instanceof Error ? e.message : ''}`; });
  });
  return button;
}
