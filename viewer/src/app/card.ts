// A match's share card, the picture its link shows in chats and feeds, in the match of the day's fight-card look
// (versus.ts): the poster beside the tagline, then the sides face off, each in its team colour with a robot its model
// designed, its name, Won or Lost and its place in the standings, a tilted "vs" between them.
// The render service (src/commentary/share-card.ts) serves this page with /card.json and /poster.jpg and takes a
// picture of it once window.__cardReady is set.
import './fonts';
import './app.css';
import './card.css';
import type { Fleet } from '../../../src/harness/repo';
import { cssColour, h } from './dom';
import { championOf } from './versus';

export interface CardSideData { label: string; colour: number; outcome: 'Won' | 'Lost' | 'Drew' | ''; rank: string; fleet?: Fleet | null }
export interface CardData { headline: string; foot: string; sides: CardSideData[] }

async function robot(side: CardSideData): Promise<HTMLCanvasElement | null> {
  const d = side.fleet ? championOf(side.fleet.designs ?? []) : null;
  if (!d) return null;
  const { portrait } = await import('./portrait');
  return portrait(d.look, d.parts, side.fleet?.livery, side.colour, 120, '');
}

export async function drawCard(data: CardData, root: HTMLElement): Promise<void> {
  const fighters = await Promise.all(data.sides.map(async (s) => {
    const bot = h('span', { class: 'bot', 'aria-hidden': 'true' });
    const c = await robot(s);
    if (c) bot.append(c);
    const card = h('div', { class: `fighter ${s.outcome.toLowerCase()}` },
      bot, h('b', { class: 'who' }, s.label), h('span', { class: 'line' }, s.outcome ? h('span', { class: 'outcome' }, s.outcome) : '', s.rank ? h('span', { class: 'rank' }, s.rank) : ''));
    card.style.setProperty('--team', cssColour(s.colour));
    return card;
  }));
  const vs = h('div', { class: 'vs' });
  fighters.forEach((f, i) => { if (i) vs.append(h('span', { class: 'v', 'aria-hidden': 'true' }, 'vs')); vs.append(f); });
  root.replaceChildren(
    h('div', { class: 'stage' }, h('img', { src: '/poster.jpg', alt: '' })),
    h('div', { class: 'motd side' },
      h('img', { class: 'logo', src: '/brand/logo.svg', alt: 'Ore Wars' }),
      h('h1', { class: 'headline' }, data.headline),
      vs,
      h('p', { class: 'foot' }, data.foot)),
  );
  // Long words make the headline smaller, so that it keeps to three lines.
  const head = root.querySelector<HTMLElement>('.headline')!;
  await document.fonts.ready;
  let size = 50;
  while (head.scrollHeight > head.clientHeight + 1 && size > 26) { size -= 2; head.style.fontSize = `${size}px`; }
  // And long names, so that each fits its card on one line.
  for (const who of root.querySelectorAll<HTMLElement>('.who')) {
    let px = parseFloat(getComputedStyle(who).fontSize);
    while (who.scrollWidth > who.clientWidth && px > 16) { px -= 1; who.style.fontSize = `${px}px`; }
  }
  await Promise.all([...root.querySelectorAll('img')].map((i) => i.decode().catch(() => {})));
}

const w = window as unknown as { __cardReady?: boolean; __cardError?: string };
if (document.getElementById('card')) {
  fetch('/card.json').then((r) => r.json() as Promise<CardData>).then((d) => drawCard(d, document.getElementById('card')!))
    .then(() => { w.__cardReady = true; }, (e: unknown) => { w.__cardError = String(e); });
}
