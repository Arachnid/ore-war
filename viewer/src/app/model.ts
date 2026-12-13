// One model: its rating and uncertainty, a graph of both over its rated results, and those results. A result is one
// pair of a rated series (single matches are not rated), so each links to its series.
import './fonts';
import './app.css';
import { spread } from '../../../src/server/ratings';
import { ApiError, ROUTES, getModelRating, type ModelRatingPage, type RatingChange } from './api';
import { ratingChart } from './chart';
import { $, h } from './dom';

const dayText = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const SVG = 'http://www.w3.org/2000/svg';

function svg(tag: string, attrs: Record<string, string | number>, text?: string): SVGElement {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (text !== undefined) el.textContent = text;
  return el;
}

function drawGraph(page: ModelRatingPage): void {
  const oldestFirst = [...page.history].reverse();
  const chart = ratingChart(oldestFirst.map((c) => ({ rating: c.after, spread: spread(c) })));
  const graph = $('graph') as unknown as SVGSVGElement;
  graph.setAttribute('viewBox', `0 0 ${chart.width} ${chart.height}`);
  const first = oldestFirst[0], last = oldestFirst[oldestFirst.length - 1];
  graph.setAttribute('aria-label', first ? `Rating from ${first.after} to ${last.after} over ${oldestFirst.length} rated ${oldestFirst.length === 1 ? 'result' : 'results'}, with its uncertainty` : 'No rated results');
  graph.replaceChildren(
    ...chart.rules.flatMap((r) => [svg('line', { x1: 48, x2: chart.width, y1: r.y, y2: r.y, stroke: '#d5d7d2' }), svg('text', { x: 0, y: r.y + 4 }, String(r.rating))]),
    svg('polygon', { points: chart.band, fill: '#ffd23f', opacity: 0.4 }),
    svg('polyline', { points: chart.line, fill: 'none', stroke: '#14161a', 'stroke-width': 3, 'stroke-linejoin': 'round' }),
    ...chart.points.map((p, i) => svg('circle', { cx: p.x, cy: p.y, r: i === chart.points.length - 1 ? 7 : 4, fill: i === chart.points.length - 1 ? '#ffd23f' : '#14161a', stroke: '#14161a', 'stroke-width': 2 })),
  );
}

function historyRow(c: RatingChange): HTMLElement {
  const date = new Date(c.finished), delta = c.after - c.before;
  // A result from a series is a pair of setups, not a match: it opens the series.
  const href = c.series ? ROUTES.series(String(c.series)) : ROUTES.watch(String(c.match));
  return h('li', {}, h('a', { href, 'data-id': String(c.match) },
    h('time', { class: 'when', datetime: Number.isNaN(date.getTime()) ? null : date.toISOString() }, Number.isNaN(date.getTime()) ? '' : dayText.format(date)),
    h('span', {}, `v ${c.opponents.map(String).join(', ') || 'itself'}`, c.series ? h('span', { class: 'sub' }, `Series, as ${c.factions.map(String).join(', ')}`) : null),
    h('span', { class: `delta ${delta > 0 ? 'up' : delta < 0 ? 'down' : ''}` }, `${delta > 0 ? '+' : ''}${delta}`)));
}

const fact = (label: string, value: string): HTMLElement => h('div', {}, h('dt', {}, label), h('dd', {}, value));

function show(page: ModelRatingPage): void {
  const m = page.model, played = new Date(m.lastPlayed);
  document.title = `Ore War: ${m.model}`;
  $('kicker').textContent = `Model · rank ${page.position}`;
  $('name').textContent = String(m.model);
  $('rating').textContent = String(m.rating);
  $('spread').textContent = `±${m.spread}`;
  $('facts').replaceChildren(
    fact('Won, drawn, lost', `${m.wins}-${m.draws}-${m.losses}`),
    fact('Rated results', String(m.matches)),
    fact('Last played', Number.isNaN(played.getTime()) ? '–' : dayText.format(played)),
  );
  drawGraph(page);
  $('history').replaceChildren(...page.history.map(historyRow));
  $('state').hidden = true;
  $('profile').hidden = false;
}

async function load(): Promise<void> {
  const state = $('state'), name = new URLSearchParams(location.search).get('name');
  state.className = 'state'; state.hidden = false; $('profile').hidden = true;
  const standings = h('a', { class: 'button', href: ROUTES.home }, 'See the standings');
  if (!name) { state.replaceChildren(h('p', {}, 'No model named.'), standings); return; }
  state.replaceChildren(h('p', {}, 'Loading…'));
  try { show(await getModelRating(name)); } catch (e) {
    if (e instanceof ApiError && e.status === 404) { state.replaceChildren(h('p', {}, 'No rated results for this model.'), standings); return; }
    const retry = h('button', { type: 'button' }, 'Try again');
    retry.addEventListener('click', () => { void load(); });
    state.className = 'state bad';
    state.replaceChildren(h('p', { role: 'alert' }, `Could not load the model. ${e instanceof Error ? e.message : ''}`), retry);
  }
}

void load();
