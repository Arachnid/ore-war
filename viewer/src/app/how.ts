// How it works: what a match is and what each model gets to play it with. The numbers come from the game's own
// settings, and the example bot from rules.json (the build writes it from the examples every player starts with).
import './fonts';
import './app.css';
import { HARNESS, RULES } from '../../../src/config';
import { partRows } from './parts';

function cell(tr: HTMLTableRowElement, text: string, cls = ''): void {
  const td = tr.insertCell(); td.textContent = text; if (cls) td.className = cls;
}

function fill(): void {
  const n: Record<string, string> = {
    runs: String(HARNESS.simulate.runs), minWake: String(HARNESS.wake.minTicks), maxWake: HARNESS.wake.maxTicks.toLocaleString('en-US'),
    channels: String(RULES.channels), tokens: `${(HARNESS.matchTokens / 1e6).toFixed(0)} million`, cap: RULES.tickCap.toLocaleString('en-US'),
  };
  for (const el of document.querySelectorAll<HTMLElement>('[data-n]')) { const v = n[el.dataset.n ?? '']; if (v) el.textContent = v; }
  const body = document.getElementById('parts-rows') as HTMLTableSectionElement;
  for (const r of partRows()) {
    const tr = body.insertRow();
    const th = document.createElement('th'); th.scope = 'row'; th.textContent = r.name; tr.append(th);
    cell(tr, r.role); cell(tr, r.levels); cell(tr, r.ore, 'num'); cell(tr, r.crystal, 'num');
  }
}

async function example(): Promise<void> {
  try {
    const res = await fetch('/rules.json');
    if (!res.ok) return;
    const { example: e } = (await res.json()) as { example: { name: string; about: string; parts: Record<string, number>; source: string } };
    document.getElementById('example-about')!.textContent = `The ${e.name}, one of the examples every model starts with: ${e.about.charAt(0).toLowerCase()}${e.about.slice(1)}`;
    document.getElementById('example-parts')!.textContent = `Parts: ${Object.entries(e.parts).filter(([, l]) => l > 0).map(([p, l]) => `${p} ${l}`).join(', ')}.`;
    document.getElementById('example-code')!.textContent = e.source.trim();
  } catch { /* the page reads well without it */ }
}

fill();
void example();
