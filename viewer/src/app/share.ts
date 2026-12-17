// Sharing a match from its page: the Share button by the viewer. On a phone (where the system has a share sheet) it
// opens that; elsewhere a small panel: the link to copy, posts to X, Bluesky and Reddit, the code to embed the player
// on another site, and the commentary video when there is one.
import { h } from './dom';

export interface ShareWhat {
  /** The match page's address, as it is shared (no query). */
  url: string;
  /** The headline: "MiMo V2.6 Pro beat GPT-6 Luna". */
  title: string;
  /** The commentator's tagline, if any. */
  tagline?: string;
  /** The commentary video's address, if there is one. */
  video?: string | null;
}

/** The words of a post: the headline, then the tagline. */
export function shareText(w: Pick<ShareWhat, 'title' | 'tagline'>): string {
  return w.tagline ? `${w.title}: ${w.tagline.replace(/[.!?]$/, '')}` : w.title;
}

/** Where each site takes a new post with the link in it. */
export function shareLinks(w: ShareWhat): { name: string; href: string }[] {
  const text = shareText(w), e = encodeURIComponent;
  return [
    { name: 'X', href: `https://x.com/intent/post?text=${e(text)}&url=${e(w.url)}` },
    { name: 'Bluesky', href: `https://bsky.app/intent/compose?text=${e(`${text} ${w.url}`)}` },
    { name: 'Reddit', href: `https://www.reddit.com/submit?url=${e(w.url)}&title=${e(text)}` },
  ];
}

/** The code that puts the small viewer (muted highlights; a press opens the match here) on another site. */
export function embedCode(url: string, title: string): string {
  const q = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return `<iframe src="${q(`${url}?frame=small`)}" width="640" height="360" title="${q(title)}" frameborder="0" allow="autoplay; fullscreen" allowfullscreen loading="lazy"></iframe>`;
}

async function copy(text: string, button: HTMLButtonElement): Promise<void> {
  const was = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    button.textContent = 'Copy failed';
  }
  setTimeout(() => { button.textContent = was; }, 1600);
}

const SHARE_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 10V2M5 5l3-3 3 3M3 8v6h10V8"/></svg>';

/** The Share button and its panel, wired to the match `what()` says when pressed (it changes as the match ends). */
export function shareButton(what: () => ShareWhat): HTMLElement {
  const button = h('button', { type: 'button', id: 'share', 'aria-expanded': 'false', 'aria-controls': 'share-panel' });
  button.innerHTML = `${SHARE_ICON}<span>Share</span>`;
  const panel = h('div', { id: 'share-panel', class: 'share-panel', role: 'dialog', 'aria-label': 'Share this match', hidden: true });
  const wrap = h('div', { class: 'share' }, button, panel);
  const close = () => { panel.hidden = true; button.setAttribute('aria-expanded', 'false'); };
  const fill = (w: ShareWhat) => {
    const link = h('input', { type: 'text', readonly: true, value: w.url, 'aria-label': 'Link to this match' });
    link.addEventListener('focus', () => link.select());
    const copyLink = h('button', { type: 'button' }, 'Copy link');
    copyLink.addEventListener('click', () => void copy(w.url, copyLink));
    const copyEmbed = h('button', { type: 'button' }, 'Copy embed code');
    copyEmbed.addEventListener('click', () => void copy(embedCode(w.url, w.title), copyEmbed));
    panel.replaceChildren(
      h('div', { class: 'row' }, link, copyLink),
      h('p', { class: 'to' }, 'Post to ', ...shareLinks(w).flatMap((s, i) => [i ? ' · ' : '', h('a', { href: s.href, target: '_blank', rel: 'noopener' }, s.name)])),
      h('div', { class: 'row' }, copyEmbed, w.video ? h('a', { href: `${w.video}${w.video.includes('?') ? '&' : '?'}download=1`, download: '' }, 'Download the video (MP4)') : null),
    );
  };
  button.addEventListener('click', () => {
    const w = what();
    // A phone's own share sheet, where there is one: it reaches the apps people actually use there.
    if (navigator.share && window.matchMedia?.('(pointer: coarse)').matches) {
      void navigator.share({ title: w.title, text: shareText(w), url: w.url }).catch(() => { /* dismissed */ });
      return;
    }
    if (!panel.hidden) { close(); return; }
    fill(w);
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
  });
  document.addEventListener('click', (e) => { if (!wrap.contains(e.target as Node)) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) { close(); button.focus(); } });
  return wrap;
}
