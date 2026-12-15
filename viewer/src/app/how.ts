// How it works: what a match is and what each model gets to play it with. The numbers come from the game's own
// settings, and the example bot from rules.json (the build writes it from the examples every player starts with).
import './fonts';
import './app.css';
import './admin-nav';
import { HARNESS, RULES } from '../../../src/config';
import { paint } from './highlight';
import { partTiles } from './parts';
import { exampleParts } from './rulebook';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e;
}

/** A tile per part: its icon, what it does, and a line per level with what it gives and costs. */
function tiles(): void {
  const list = document.getElementById('part-tiles')!;
  for (const t of partTiles()) {
    const li = el('li', 'part'), img = el('img', 'icon');
    img.src = `/icons/${t.name}.png`; img.alt = ''; img.width = img.height = 84;
    const words = el('div', ''); words.append(el('h3', '', t.name === 'cpu' ? 'CPU' : t.name.charAt(0).toUpperCase() + t.name.slice(1)), el('p', 'role', t.role));
    const head = el('div', 'part-head'); head.append(img, words);
    const levels = el('ol', 'levels');
    for (const l of t.levels) {
      const row = el('li', l.crystal ? 'top' : '');
      const cost = el('span', 'cost'); cost.append(el('span', '', l.ore ? `${l.ore} ore` : 'free'));
      if (l.crystal) cost.append(el('span', 'crystal', `+ ${l.crystal} crystal`));
      row.append(el('span', 'lv', `L${l.level}`), el('span', 'stat', l.stat), cost);
      levels.append(row);
    }
    li.append(head, levels);
    list.append(li);
  }
}

function fill(): void {
  const n: Record<string, string> = {
    runs: String(HARNESS.simulate.runs), minWake: String(HARNESS.wake.minTicks), maxWake: HARNESS.wake.maxTicks.toLocaleString('en-US'),
    channels: String(RULES.channels), tokens: `${+(HARNESS.matchTokens / 1e6).toFixed(2)} million`, cap: RULES.tickCap.toLocaleString('en-US'),
  };
  for (const el of document.querySelectorAll<HTMLElement>('[data-n]')) { const v = n[el.dataset.n ?? '']; if (v) el.textContent = v; }
  tiles();
}

async function example(): Promise<void> {
  try {
    const res = await fetch('/rules.json');
    if (!res.ok) return;
    const { example: e } = (await res.json()) as { example: { name: string; about: string; parts: Record<string, number>; source: string } };
    document.getElementById('example-about')!.textContent = `The ${e.name}, one of the examples every model starts with: ${e.about.charAt(0).toLowerCase()}${e.about.slice(1)}`;
    document.getElementById('example-parts')!.textContent = `Parts: ${Object.entries(e.parts).filter(([, l]) => l > 0).map(([p, l]) => `${p} ${l}`).join(', ')}.`;
    // The mining first; the radio signing and movement helpers the file opens with are folded away below it.
    const parts = exampleParts(e.source);
    paint(document.getElementById('example-code')!, [parts.head, parts.main].filter(Boolean).join('\n\n'));
    for (const k of ['radio', 'helpers'] as const) {
      if (parts[k]) paint(document.getElementById(`example-${k}`)!, parts[k]); else document.getElementById(`example-${k}-fold`)!.remove();
    }
    document.getElementById('example-more')!.hidden = !parts.radio && !parts.helpers;
  } catch { /* the page reads well without it */ }
}

fill();
void example();
