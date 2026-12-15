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
  on: svg(`${SPEAKER}<path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`),
  off: svg(`${SPEAKER}<path d="M16 9l6 6M22 9l-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`),
};
