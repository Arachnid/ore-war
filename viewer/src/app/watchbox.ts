// The viewer on a match's page: small, in a frame, with no controls of its own; a press on it (or Full screen)
// opens it over the whole screen, and Shrink, Esc or the browser's back brings it back. The Commentary / Timeline
// switch under it and the one in the viewer's own bar say the same. The viewer and this page talk by messages
// (viewer/src/frame.ts says which); a tick link in the page's notes sends the viewer to that moment.
import type { FrameMessage, LiveScore, Mode } from '../frame';
import { $ } from './dom';
import { matchClock } from './format';

export interface WatchBox {
  /** Send the viewer to a moment of the match, on the timeline, and bring it into view. */
  goTo(tick: number): void;
  expand(): void;
  shrink(): void;
  readonly full: boolean;
  readonly mode: Mode | null;
}

/** The viewer's address for match `id`: its small frame, at tick `t` if a link asked for one. */
export function frameSrc(id: string, t: number | null): string {
  return `/m/${encodeURIComponent(id)}?frame=small${t !== null ? `&t=${t}` : ''}`;
}

/** Put the viewer for match `id` in the page's box and wire it up. `live`: the match is still being played;
 *  `onLive` hears how it stands, as the viewer follows it. */
export function openWatchBox(id: string, t: number | null, live: boolean, onLive?: (score: LiveScore) => void): WatchBox {
  const box = $('watchbox'), wrap = $('viewer'), frame = $<HTMLIFrameElement>('viewer-frame'), modes = $('view-modes'), note = $('view-note');
  let full = false, mode: Mode | null = null, cut = false, clock: number | null = null;
  const tell = (m: FrameMessage) => frame.contentWindow?.postMessage(m, location.origin);

  const showMode = () => {
    for (const b of modes.querySelectorAll<HTMLButtonElement>('button')) {
      b.classList.toggle('on', b.dataset.mode === mode);
      b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
    }
    const c = modes.querySelector<HTMLButtonElement>('[data-mode="commentary"]')!;
    c.disabled = !cut;
    c.title = cut ? 'The commentator\'s cut of the match' : live ? 'The commentary comes after the match' : 'This match has no commentary';
    note.textContent = !live ? '' : clock === null ? 'Live.' : `Live · ${matchClock(clock)}`;
  };
  const expand = () => {
    if (full) return;
    full = true;
    // While the press is being handled, so that the browser lets the viewer's voices sound (it would not from the
    // message below, which arrives after it).
    try { (frame.contentWindow as (Window & { oreWarPress?: () => void }) | null)?.oreWarPress?.(); } catch { /* not loaded yet */ }
    wrap.classList.add('full');
    document.body.classList.add('viewer-full');
    tell({ oreWar: 'layout', layout: 'full' });
    history.pushState({ viewer: 'full' }, '');
    // The browser's own full screen where it has one for an element; the box over the page does where not.
    wrap.requestFullscreen?.().catch(() => { /* refused, or none: the box covers the page */ });
    frame.focus();
  };
  const shrink = (fromHistory = false) => {
    if (!full) return;
    full = false;
    wrap.classList.remove('full');
    document.body.classList.remove('viewer-full');
    tell({ oreWar: 'layout', layout: 'small' });
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    if (!fromHistory && history.state?.viewer === 'full') history.back();
  };

  for (const b of modes.querySelectorAll<HTMLButtonElement>('button')) b.addEventListener('click', () => {
    mode = b.dataset.mode as Mode;
    showMode();
    tell({ oreWar: 'mode', mode });
  });
  $('expand').addEventListener('click', expand);
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin || e.source !== frame.contentWindow) return;
    const m = e.data as FrameMessage;
    if (m?.oreWar === 'expand') expand();
    else if (m?.oreWar === 'shrink') shrink();
    else if (m?.oreWar === 'ready' || m?.oreWar === 'mode') { mode = m.mode; cut = !!m.cut; showMode(); }
    else if (m?.oreWar === 'live' && m.score) {
      // Over once the runner says so: the viewer goes on as the explorer.
      if (m.score.phase === 'done' || m.score.phase === 'failed') live = false;
      if (m.score.phase === 'running') clock = m.score.tick;
      showMode();
      onLive?.(m.score);
    }
  });
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && full) shrink(); });
  window.addEventListener('popstate', () => { if (full) shrink(true); });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && full) shrink();
    // Full screen with the focus on this page rather than in the viewer: Space plays and pauses it all the same.
    else if (e.key === ' ' && full && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); tell({ oreWar: 'toggle' }); }
  });

  frame.src = frameSrc(id, t);
  box.hidden = false;
  showMode();
  return {
    goTo(tick: number) {
      tell({ oreWar: 'goto', tick });
      box.scrollIntoView({ block: 'nearest' });
    },
    expand, shrink: () => shrink(),
    get full() { return full; },
    get mode() { return mode; },
  };
}
