// Draws a match's box score and base hit point chart from its replay. Loaded only when a match has a replay.
import { parseReplay } from '../../../src/replay/reader';
import { ReplayModel } from '../model';
import { STATS, boxScore, statChart, type Box, type StatKey } from './box';
import { $, cssColour, h } from './dom';

const SVG = 'http://www.w3.org/2000/svg';
function svg(tag: string, attrs: Record<string, string | number>, text?: string): SVGElement {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (text !== undefined) el.textContent = text;
  return el;
}
const count = (n: number): string => n.toLocaleString('en-US');

function draw(box: Box): void {
  $('box-rows').replaceChildren(...box.rows.map((r) => h('tr', {},
    h('th', { scope: 'row', class: 'side', style: `--c:${cssColour(r.colour)}` }, r.name),
    h('td', { class: 'num' }, r.baseHp > 0 ? h('span', {}, count(r.baseHp), h('span', { class: 'of' }, ` / ${count(box.baseMax)}`)) : 'Destroyed'),
    h('td', { class: 'num' }, count(r.bots)),
    h('td', { class: 'num' }, count(r.built)),
    h('td', { class: 'num' }, count(r.lost)),
    h('td', { class: 'num' }, count(r.ore)))));
  const picks = $('stat-picks');
  picks.replaceChildren(...STATS.map((s) => {
    const b = h('button', { type: 'button', 'data-stat': s.key, 'aria-pressed': 'false' }, s.label);
    b.addEventListener('click', () => plot(box, s.key));
    return b;
  }));
  $('box').hidden = false;
  shown = 'hp';
  plot(box, 'hp');
  // The chart is drawn at the width it has, so its labels stay readable on a phone; drawn again when that changes.
  let wide = $('chart').clientWidth;
  new ResizeObserver(() => {
    const now = $('chart').clientWidth;
    if (now && now !== wide) { wide = now; plot(box, shown); }
  }).observe($('chart'));
}

let shown: StatKey = 'hp';
/** The chart's drawing width: the space it has, between a phone's and the page's. */
const chartWidth = (): number => Math.max(300, Math.min(960, $('chart').clientWidth || 760));

/** Draws one figure on the chart and marks its button as the one shown. */
function plot(box: Box, key: StatKey): void {
  shown = key;
  const label = STATS.find((s) => s.key === key)!.label, chart = statChart(box, key, chartWidth()), graph = $('hp') as unknown as SVGSVGElement;
  for (const b of $('stat-picks').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.stat === key));
  $('chart-title').textContent = `${label} by tick`;
  const end = box.stats[key].map((s) => s[s.length - 1] ?? 0);
  graph.setAttribute('viewBox', `0 0 ${chart.width} ${chart.height}`);
  graph.setAttribute('aria-label', `${label} over the match. At the end: ${box.rows.map((r, i) => `${r.name} ${end[i]}`).join(', ')}.`);
  graph.replaceChildren(
    ...chart.rules.flatMap((r) => [svg('line', { x1: 48, x2: chart.width, y1: r.y, y2: r.y, stroke: '#d5d7d2' }), svg('text', { x: 0, y: r.y + 4 }, count(r.value))]),
    ...chart.marks.map((m, i) => svg('text', { x: m.x, y: chart.height - 4, 'text-anchor': i === 0 ? 'start' : i === chart.marks.length - 1 ? 'end' : 'middle' }, count(m.tick))),
    ...chart.lines.map((points, i) => svg('polyline', { points, fill: 'none', stroke: cssColour(box.rows[i].colour), 'stroke-width': 3, 'stroke-linejoin': 'round' })),
    ...chart.ends.map((p, i) => svg('circle', { cx: p.x, cy: p.y, r: 5, fill: cssColour(box.rows[i].colour), stroke: '#1a1410', 'stroke-width': 2 })),
  );
}

/** Fetches the replay and shows the box score, its sides called by `names` when there is one for each; throws if the
 *  replay cannot be had or read. */
export async function showBox(replayUrl: string, names: readonly string[] = []): Promise<void> {
  const res = await fetch(replayUrl);
  if (!res.ok) throw new Error(`replay: ${res.status}`);
  const box = boxScore(new ReplayModel(parseReplay(new Uint8Array(await res.arrayBuffer()))));
  if (names.length === box.rows.length) box.rows.forEach((r, i) => { r.name = names[i]; });
  draw(box);
}
