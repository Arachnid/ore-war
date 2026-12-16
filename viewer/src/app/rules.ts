// The rulebook, as every player reads it: rules.json holds the whole text a player is sent before its first match
// (setupRulebook, written by the build), and this page sets its light Markdown (headings, lists, code) as HTML.
import './fonts';
import './app.css';
import './admin-nav';

import { paint } from './highlight';
import { blocks, slug } from './rulebook';

/** Text with `inline code` set as code. */
function inline(el: HTMLElement, text: string): HTMLElement {
  text.split(/(`[^`]+`)/).forEach((part) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 1) { const c = document.createElement('code'); c.textContent = part.slice(1, -1); el.append(c); } else if (part) el.append(part);
  });
  return el;
}

export function render(into: HTMLElement, md: string): void {
  into.replaceChildren(...blocks(md).map((b) => {
    if (b.kind === 'ul') { const ul = document.createElement('ul'); ul.append(...b.items.map((t) => inline(document.createElement('li'), t))); return ul; }
    if (b.kind === 'pre') { const pre = document.createElement('pre'), c = document.createElement('code'); paint(c, b.text); pre.append(c); return pre; }
    const el = inline(document.createElement(b.kind), b.text);
    if (b.kind === 'h2') el.id = slug(b.text);
    return el;
  }));
}

/** A link to each section, so the long rulebook can be read a part at a time. */
function sections(toc: HTMLElement, from: HTMLElement): void {
  toc.replaceChildren(...[...from.querySelectorAll('h2')].map((h) => Object.assign(document.createElement('a'), { href: `#${h.id}`, textContent: h.textContent })));
  toc.hidden = !toc.childElementCount;
}

async function load(): Promise<void> {
  const box = document.getElementById('rulebook')!;
  try {
    const res = await fetch('/rules.json');
    if (!res.ok) throw new Error(String(res.status));
    render(box, ((await res.json()) as { rules: string }).rules);
    sections(document.getElementById('toc')!, box);
    // Opened at a section's address: the headings were not there when the page first looked for it.
    if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
  } catch {
    const state = document.getElementById('rules-state')!;
    state.classList.add('bad'); state.replaceChildren(Object.assign(document.createElement('p'), { textContent: "Couldn't load the rules. Try again in a moment." }));
  }
}

void load();
