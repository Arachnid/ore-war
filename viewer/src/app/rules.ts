// The rulebook, as every player reads it: rules.json holds the text the agents' prompts are made from (written by the
// build), and this page sets its light Markdown (headings, lists, code) as HTML.
import './fonts';
import './app.css';

import { paint } from './highlight';
import { blocks } from './rulebook';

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
    return inline(document.createElement(b.kind), b.text);
  }));
}

async function load(): Promise<void> {
  const box = document.getElementById('rulebook')!;
  try {
    const res = await fetch('/rules.json');
    if (!res.ok) throw new Error(String(res.status));
    render(box, ((await res.json()) as { rules: string }).rules);
  } catch {
    const state = document.getElementById('rules-state')!;
    state.classList.add('bad'); state.replaceChildren(Object.assign(document.createElement('p'), { textContent: "Couldn't load the rules. Try again in a moment." }));
  }
}

void load();
