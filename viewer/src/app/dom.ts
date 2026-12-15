// Builds elements without ever parsing HTML: every string from the server, a model or the user becomes text or an attribute value.
import { richnessOf } from './format';
type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string | number | boolean | null | undefined> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

export function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
}

export const cssColour = (c: number): string => '#' + c.toString(16).padStart(6, '0');

const SVG = 'http://www.w3.org/2000/svg';

/** The mark a match with a commentary carries in every list: a microphone and a word, so it reads without colour or
 *  hover. `short` drops the word to its title, for tight rows. */
/** The mark of a match rich enough to watch (format.ts RICHNESS): a stone and its tier's name; the score itself only
 *  in the tooltip. Null for a match with no tier. */
export function richnessBadge(score: number | null | undefined): HTMLElement | null {
  const tier = richnessOf(score);
  if (!tier) return null;
  const icon = document.createElementNS(SVG, 'svg');
  icon.setAttribute('viewBox', '0 0 12 12'); icon.setAttribute('aria-hidden', 'true'); icon.setAttribute('class', 'stone');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', 'M6 .5 11 3.3v5.4L6 11.5 1 8.7V3.3z');
  icon.append(path);
  return h('span', { class: `badge rich ${tier.key}`, title: `Interest ${score} of 100` }, icon, tier.name);
}

export function commentaryBadge(short = false): HTMLElement {
  const icon = document.createElementNS(SVG, 'svg');
  icon.setAttribute('viewBox', '0 0 16 16'); icon.setAttribute('aria-hidden', 'true'); icon.setAttribute('class', 'mic');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', 'M8 1a2.5 2.5 0 0 0-2.5 2.5v4a2.5 2.5 0 0 0 5 0v-4A2.5 2.5 0 0 0 8 1zM3.5 7a.75.75 0 0 1 1.5 0 3 3 0 0 0 6 0 .75.75 0 0 1 1.5 0 4.5 4.5 0 0 1-3.75 4.44V13.5h2a.75.75 0 0 1 0 1.5h-5.5a.75.75 0 0 1 0-1.5h2v-2.06A4.5 4.5 0 0 1 3.5 7z');
  icon.append(path);
  const badge = h('span', { class: `badge commentary${short ? ' short' : ''}`, title: 'With commentary: the highlights, called by the commentators' }, icon);
  if (short) badge.append(h('span', { class: 'sr' }, 'With commentary'));
  else badge.append('Commentary');
  return badge;
}
