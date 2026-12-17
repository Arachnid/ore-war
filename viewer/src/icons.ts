// The viewer's button icons, as inline SVG in the text colour. Each button that shows one also has an aria-label
// and a title, so it still says what it does to a screen reader and on hover.
const svg = (body: string) => `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">${body}</svg>`;
const SPEAKER = '<path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor"/>';
export const ICONS = {
  play: svg('<path d="M7 4l13 8-13 8z" fill="currentColor"/>'),
  pause: svg('<path d="M6 4h4v16H6zM14 4h4v16h-4z" fill="currentColor"/>'),
  /** Back to the start: a bar and a triangle pointing at it. */
  restart: svg('<path d="M5 4h3v16H5zM20 4v16L9 12z" fill="currentColor"/>'),
  /** Captions: the usual "CC" in a box, solid while they are on. */
  captionsOn: svg('<rect x="2" y="5" width="20" height="14" rx="2" fill="currentColor"/><path d="M10.5 10.2a2.6 2.6 0 1 0 0 3.6M17.5 10.2a2.6 2.6 0 1 0 0 3.6" fill="none" stroke="#1a1410" stroke-width="1.8" stroke-linecap="round"/>'),
  captionsOff: svg('<rect x="3" y="6" width="18" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M10.5 10.2a2.6 2.6 0 1 0 0 3.6M17.5 10.2a2.6 2.6 0 1 0 0 3.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>'),
  /** Filter: a funnel. */
  filter: svg('<path d="M3 5h18l-7 8v6l-4 2v-8z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>'),
  /** Filter with something hidden: the funnel filled. */
  filtered: svg('<path d="M3 5h18l-7 8v6l-4 2v-8z" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>'),
  /** Fit the whole map in view: four corners pointing out. */
  fit: svg('<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'),
  /** Leave full screen: four corners pointing in. */
  shrink: svg('<path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'),
  on: svg(`${SPEAKER}<path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`),
  off: svg(`${SPEAKER}<path d="M16 9l6 6M22 9l-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`),
};

/** The scoreboard's stat icons, each in its own colour: small enough to sit inline with a number. */
const stat = (body: string) => `<svg viewBox="0 0 16 16" width="1em" height="1em" aria-hidden="true">${body}</svg>`;
export const STAT_ICONS = {
  /** Ore: a rough nugget. */
  ore: stat('<path d="M3 6l4-3 5 1 2 5-3 4-6 0-3-3z" fill="#d98a3d"/><path d="M7 3l1 5 6 1M8 8l-3 5" fill="none" stroke="#8a4f1a" stroke-width="1"/>'),
  /** Crystal: a cut gem. */
  crystal: stat('<path d="M8 1l5 6-5 8-5-8z" fill="#4cc3d9"/><path d="M3 7h10M8 1v14" fill="none" stroke="#1d7f93" stroke-width="1"/>'),
  /** Bots on the map: a robot's head. */
  bots: stat('<rect x="3" y="5" width="10" height="8" rx="2" fill="#cbd5e1"/><circle cx="6" cy="9" r="1.2" fill="#1a1410"/><circle cx="10" cy="9" r="1.2" fill="#1a1410"/><path d="M8 5V2" stroke="#cbd5e1" stroke-width="1.5"/><circle cx="8" cy="2" r="1.2" fill="#cbd5e1"/>'),
  /** Enemy bots shot down: a crosshair. */
  kills: stat('<circle cx="8" cy="8" r="5" fill="none" stroke="#ef4444" stroke-width="1.6"/><path d="M8 1v4M8 11v4M1 8h4M11 8h4" stroke="#ef4444" stroke-width="1.6"/>'),
  /** The ore those bots had cost: a burst. */
  destroyed: stat('<path d="M8 1l1.6 4 4.4-1.4-2.4 3.9 3.4 2.5-4.3.4.2 4.6L8 11.6 5.1 15l.2-4.6L1 10l3.4-2.5L2 3.6 6.4 5z" fill="#ffc107"/>'),
  /** Enemy bots taken over by flashing: a bolt. */
  taken: stat('<path d="M9 1L3 9h4l-1 6 7-9H9z" fill="#a78bfa"/>'),
  /** What an agent has left of its token and time budgets: an hourglass. */
  budget: stat('<path d="M4 1.5h8M4 14.5h8" stroke="#ffc107" stroke-width="1.6" stroke-linecap="round"/><path d="M5 2.5c0 3 3 4 3 5.5S5 10.5 5 13.5h6c0-3-3-4-3-5.5s3-2.5 3-5.5z" fill="none" stroke="#ffc107" stroke-width="1.3" stroke-linejoin="round"/><path d="M6.4 12.6h3.2L8 10.4z" fill="#ffc107"/>'),
};

export type Stat = keyof typeof STAT_ICONS;
/** A stat as an icon and its number, saying what it is to a screen reader and on hover. Shared by the cut's
 *  scoreboard and the explorer's faction cards, so the two read alike. */
export function statItem(stat: Stat, label: string, value: number): HTMLElement {
  const item = document.createElement('span'), num = document.createElement('b');
  item.className = 'stat'; item.dataset.stat = stat; item.title = label; item.setAttribute('aria-label', `${label} ${value}`);
  item.innerHTML = STAT_ICONS[stat]; // our own markup, no text from the match
  num.textContent = String(value);
  item.append(num);
  return item;
}
