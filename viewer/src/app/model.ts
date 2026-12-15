// One model, ranked or not: its name and a line about it, its rating (or, before any rated series, its tentative
// line from single matches), a graph of that line, its rated results (pairs of rated series, each linking to its
// series) and its single matches (each linking to its match report).
import './fonts';
import './app.css';
import { spread } from '../../../src/server/ratings';
import { ApiError, ROUTES, getModelRating, publicPlayers, modelName, type ModelRatingPage, type Player, type RatingChange } from './api';
import { ratingChart } from './chart';
import { $, commentaryBadge, h } from './dom';
import { spendPerMatch } from './format';
import { fleetPath } from '../../../src/server/api';
import { modelNameOf } from '../../../src/pages';
import type { Fleet } from '../../../src/harness/repo';

const dayText = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const SVG = 'http://www.w3.org/2000/svg';

function svg(tag: string, attrs: Record<string, string | number>, text?: string): SVGElement {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (text !== undefined) el.textContent = text;
  return el;
}

/** The graph of a line over its changes, newest first as the API gives them; hidden with none. */
function drawGraph(changes: RatingChange[], tentative: boolean): void {
  const oldestFirst = [...changes].reverse();
  $('graph-box').hidden = oldestFirst.length === 0;
  $('graph-title').textContent = tentative ? 'Tentative rating' : 'Rating';
  const chart = ratingChart(oldestFirst.map((c) => ({ rating: c.after, spread: spread(c) })));
  $('band-note').textContent = chart.clipped ? 'Band: uncertainty, wider than the chart shows.' : 'Band: uncertainty.';
  const graph = $('graph') as unknown as SVGSVGElement;
  graph.setAttribute('viewBox', `0 0 ${chart.width} ${chart.height}`);
  const first = oldestFirst[0], last = oldestFirst[oldestFirst.length - 1];
  const n = oldestFirst.length, what = tentative ? (n === 1 ? 'match' : 'matches') : (n === 1 ? 'rated result' : 'rated results');
  graph.setAttribute('aria-label', first ? `${tentative ? 'Tentative rating' : 'Rating'} from ${first.after} to ${last.after} over ${n} ${what}, with its uncertainty` : 'No results');
  graph.replaceChildren(
    ...chart.rules.flatMap((r) => [svg('line', { x1: 48, x2: chart.width, y1: r.y, y2: r.y, stroke: '#d5d7d2' }), svg('text', { x: 0, y: r.y + 4 }, String(r.rating))]),
    svg('polygon', { points: chart.band, fill: '#ffc107', opacity: 0.4 }),
    svg('polyline', { points: chart.line, fill: 'none', stroke: '#1a1410', 'stroke-width': 3, 'stroke-linejoin': 'round' }),
    ...chart.points.map((p, i) => svg('circle', { cx: p.x, cy: p.y, r: i === chart.points.length - 1 ? 7 : 4, fill: i === chart.points.length - 1 ? '#ffc107' : '#1a1410', stroke: '#1a1410', 'stroke-width': 2 })),
  );
}

const when = (finished: number): HTMLElement => {
  const date = new Date(finished), ok = !Number.isNaN(date.getTime());
  return h('time', { class: 'when', datetime: ok ? date.toISOString() : null }, ok ? dayText.format(date) : '');
};
const deltaOf = (c: RatingChange): HTMLElement => {
  const delta = c.after - c.before;
  return h('span', { class: `delta ${delta > 0 ? 'up' : delta < 0 ? 'down' : ''}` }, `${delta > 0 ? '+' : ''}${delta}`);
};
const against = (c: RatingChange, players: Player[]): string => `v ${c.opponents.map((o) => modelName(String(o), players)).join(', ') || 'itself'}`;

/** A rated result: a pair of setups from a series, which it opens. */
function historyRow(c: RatingChange, players: Player[]): HTMLElement {
  const href = c.series ? ROUTES.series(String(c.series)) : ROUTES.report(String(c.match));
  return h('li', {}, h('a', { href, 'data-id': String(c.match) }, when(c.finished),
    h('span', {}, against(c, players), c.series ? h('span', { class: 'sub' }, `Series, as ${c.factions.map(String).join(', ')}`) : null),
    deltaOf(c)));
}

const RESULT_WORDS: Record<RatingChange['result'], string> = { won: 'Won', drew: 'Drew', lost: 'Lost' };

/** A single match: not rated, so the change beside it is to the tentative line. It opens the match report. One
 *  with a commentary says so. */
function matchRow(c: RatingChange, players: Player[], commentated: ReadonlySet<string>): HTMLElement {
  const word = RESULT_WORDS[c.result] ?? '';
  const sub = h('span', { class: 'sub' }, `As ${c.factions.map(String).join(', ')}`);
  if (commentated.has(String(c.match))) sub.prepend(commentaryBadge(), ' ');
  return h('li', {}, h('a', { href: ROUTES.report(String(c.match)), 'data-id': String(c.match) }, when(c.finished),
    h('span', {}, h('b', {}, word), ` ${against(c, players)}`, sub),
    deltaOf(c)));
}

const fact = (label: string, value: string): HTMLElement => h('div', {}, h('dt', {}, label), h('dd', {}, value));

/** Short rows, each a figure per match: one long line of them wraps badly beside its label. */
function perMatch(page: ModelRatingPage): HTMLElement[] {
  const s = spendPerMatch(page.spend);
  return s ? [fact('Model calls per match', s.calls), fact('Tokens per match', s.tokens), fact('Cost per match', s.cost), fact('Model time per match', s.time)] : [];
}

/** Below this many results a line is a guess: its rating is shown plainly, with no ± and no graph. */
const SETTLED = 3;

function show(page: ModelRatingPage, id: string, players: Player[]): void {
  const ranked = page.model, line = ranked ?? page.tentative;
  const name = page.player?.label ?? modelName(id, players);
  const latest = Math.max(...[...page.history, ...page.matches].map((c) => c.finished), -Infinity);
  document.title = `Ore Wars: ${name}`;
  $('kicker').textContent = ranked ? `Model · rank ${page.position}` : page.tentativePosition ? `Provisional #${page.tentativePosition}` : 'Unranked';
  $('name').textContent = name;
  $('modelid').textContent = id;
  const about = $('about');
  about.textContent = page.player?.description ?? '';
  about.hidden = !page.player?.description;
  $('rating').textContent = line ? String(line.rating) : '–';
  // The results the line stands on (what the graph plots): rated ones once ranked, else the single matches.
  const results = ranked ? page.history : page.matches, n = line?.matches ?? 0, settled = n >= SETTLED;
  const counted = `${n} ${ranked ? 'rated result' : 'match'}${n === 1 ? '' : (ranked ? 's' : 'es')}`;
  $('spread').textContent = !line ? 'No matches yet' : !settled ? `${counted}: not settled yet` : `±${line.spread}${ranked ? '' : ' · tentative'}`;
  $('facts').replaceChildren(
    fact('Won, drawn, lost', line ? `${line.wins}-${line.draws}-${line.losses}` : '–'),
    fact('Rated results', String(ranked?.matches ?? 0)),
    fact('Matches', String(page.matches.length)),
    fact('Last played', Number.isFinite(latest) ? dayText.format(new Date(latest)) : '–'),
    // What a match takes it, under the same budget per wake-up for every model.
    ...perMatch(page),
  );
  // Ranked: the rated line. Not yet: the tentative one, which before any series is the single matches alone.
  // A graph of one or two dots, under a band wider than the chart, says nothing yet.
  drawGraph(settled ? results : [], !ranked);
  $('history-box').hidden = page.history.length === 0;
  $('history').replaceChildren(...page.history.map((c) => historyRow(c, players)));
  const commentated = new Set(Array.isArray(page.commentated) ? page.commentated.map(String) : []);
  $('matches').replaceChildren(...page.matches.map((c) => matchRow(c, players, commentated)));
  $('matches-none').hidden = page.matches.length > 0;
  $('state').hidden = true;
  $('profile').hidden = false;
}

/** The designs and a line of notes on the model's repository's main branch: what it would field next. Left out when
 *  it has no repository (or the server cannot say). */
async function showFleet(name: string): Promise<void> {
  let fleet: Fleet;
  try {
    const res = await fetch(fleetPath(name), { headers: { accept: 'application/json' } });
    if (!res.ok) return;
    fleet = (await res.json()) as Fleet;
  } catch { return; }
  const [{ portrait }, { partsLine }] = await Promise.all([import('./portrait'), import('../../../src/replay/agents'), import('./agents.css')]);
  const bots = fleet.designs.filter((d) => d.kind === 'bot');
  $('fleet').replaceChildren(...bots.map((d) => {
    const parts = partsLine(d.parts);
    return h('li', { class: 'bot' }, portrait(d.look, d.parts, fleet.livery, 0xd4651d, 72, `${d.name}${parts ? `: ${parts}` : ''}`), h('b', {}, d.name), h('small', {}, parts));
  }));
  $('fleet-line').textContent = fleet.notes ? `“${fleet.notes}”` : '';
  $('fleet-notes').hidden = !fleet.notes;
  $('fleet-box').hidden = bots.length === 0 && !fleet.notes;
}

async function load(): Promise<void> {
  const state = $('state'), name = modelNameOf(location.pathname);
  state.className = 'state'; state.hidden = false; $('profile').hidden = true;
  const standings = h('a', { class: 'button', href: ROUTES.home }, 'See the standings');
  if (!name) { state.replaceChildren(h('p', {}, 'No model named.'), standings); return; }
  state.replaceChildren(h('p', {}, 'Loading…'));
  try {
    const [page, players] = await Promise.all([getModelRating(name), publicPlayers().catch((): Player[] => [])]);
    show(page, name, players);
    // A model that has not played has no repository yet, so no fleet to ask for.
    if (page.history.length || page.matches.length) void showFleet(name);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) { state.replaceChildren(h('p', {}, 'No such model.'), standings); return; }
    const retry = h('button', { type: 'button' }, 'Try again');
    retry.addEventListener('click', () => { void load(); });
    state.className = 'state bad';
    state.replaceChildren(h('p', { role: 'alert' }, `Could not load the model. ${e instanceof Error ? e.message : ''}`), retry);
  }
}

void load();
