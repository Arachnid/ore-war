// One model, ranked or not: its name and a line about it, its rating (or, before any rated series, its tentative
// line from single matches), a graph of that line, and its matches in one list: single matches (each linking to its
// match report) and pairs of rated series (each linking to its series).
import './fonts';
import './app.css';
import './tournaments.css';
import './admin-nav';
import { spread } from '../../../src/server/ratings';
import { ApiError, ROUTES, getModelRating, listMatches, modelTournaments, publicPlayers, modelName, type MatchInfo, type ModelRatingPage, type ModelTournament, type ModelTournamentsPage, type Player, type RatingChange } from './api';
import { capital, crown, datesText, placeText, whenText, winChips } from './tourney';
import { ratingChart } from './chart';
import { $, commentaryBadge, h } from './dom';
import { ordinal, spendPerMatch, wrappingUp } from './format';
import { fleetPath } from '../../../src/server/api';
import { modelNameOf, repoGitPath } from '../../../src/pages';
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

const RESULT_WORDS: Record<RatingChange['result'], string> = { won: 'Won', drew: 'Drew', lost: 'Lost' };

/** One row of the model's matches: a single match (opens its report; one with a commentary says so) or a pair of a
 *  rated series (opens the series). The change beside it is to the line the graph shows. */
/** A tournament game's tag in the list of matches: "Open Weights Cup · Final". */
type Tags = Map<string, { text: string }>;
function matchRow(c: RatingChange, players: Player[], commentated: ReadonlySet<string>, tags: Tags = new Map()): HTMLElement {
  const word = RESULT_WORDS[c.result] ?? '';
  const href = c.series ? ROUTES.series(String(c.series)) : ROUTES.report(String(c.match));
  const sub = h('span', { class: 'sub' }, `${c.series ? 'Series, as' : 'As'} ${c.factions.map(String).join(', ')}`);
  if (!c.series && commentated.has(String(c.match))) sub.prepend(commentaryBadge(), ' ');
  const tag = c.series ? undefined : tags.get(String(c.match));
  if (tag) sub.prepend(h('span', { class: 't-tag small' }, tag.text), ' ');
  return h('li', {}, h('a', { href, 'data-id': String(c.match) }, when(c.finished),
    h('span', {}, h('b', {}, word), ` ${against(c, players)}`, sub),
    deltaOf(c)));
}

/** Rated results and single matches as one list, newest first. A single match that is also rated shows once, with
 *  its change to the rated line once the model is ranked (what the graph plots), else to its tentative line. */
function oneList(history: RatingChange[], matches: RatingChange[], ranked: boolean): RatingChange[] {
  const rated = new Map(history.map((c) => [String(c.match), c]));
  const singles = matches.map((c) => (ranked && rated.has(String(c.match)) ? { ...c, before: rated.get(String(c.match))!.before, after: rated.get(String(c.match))!.after } : c));
  const seen = new Set(matches.map((c) => String(c.match)));
  return [...singles, ...history.filter((c) => !seen.has(String(c.match)))].sort((x, y) => y.finished - x.finished);
}

/** A match the model is playing now (or that is over and wrapping up, not yet on record): the top of its list, with
 *  no change to its line yet. The ratings only know finished matches, so these come from the gallery's live list. */
function liveRow(m: MatchInfo, name: string, players: Player[]): HTMLElement {
  const own = m.factions.filter((f) => f.model === name), others = m.factions.filter((f) => f.model !== name);
  const over = wrappingUp(m);
  const word = over ? 'Just finished' : m.status === 'running' ? 'Live now' : 'Starting now';
  const versus = `v ${others.map((f) => (f.model && f.model !== 'scripted' ? modelName(f.model, players) : 'Scripted')).join(', ') || 'itself'}`;
  return h('li', { class: over ? 'now over' : 'now' }, h('a', { href: ROUTES.report(String(m.id)), 'data-id': String(m.id) }, when(m.created),
    h('span', {}, h('b', {}, word), ` ${versus}`, h('span', { class: 'sub' }, `As ${own.map((f) => String(f.name)).join(', ')}`)),
    h('span', { class: 'delta' }, over ? 'not on record yet' : 'watch')));
}

/** The public matches the model is in that are still going (or wrapping up), from the gallery's first page. */
async function liveMatches(name: string): Promise<MatchInfo[]> {
  try {
    // With tests: a match against the example programs is one of its matches here too (its list shows them).
    const page = await listMatches(null, undefined, true, { limit: 1 });
    return (page.running ?? []).filter((m) => m.status !== 'done' && m.status !== 'failed' && Array.isArray(m.factions) && m.factions.some((f) => f.model === name));
  } catch { return []; }
}

const fact = (label: string, value: string): HTMLElement => h('div', {}, h('dt', {}, label), h('dd', {}, value));

/** Short rows, each a figure per match: one long line of them wraps badly beside its label. */
function perMatch(page: ModelRatingPage): HTMLElement[] {
  const s = spendPerMatch(page.spend);
  return s ? [fact('Model calls per match', s.calls), fact('Tokens per match', s.tokens), fact('Cost per match', s.cost), fact('Model time per match', s.time)] : [];
}

/** Below this many results a line is a guess: its rating is shown plainly, with no ± and no graph. */
const SETTLED = 3;

/** What a model did in a tournament's playoffs: "Beat MiMo, then Muse in the final", "Lost the semi-final to GLM". */
export function playoffText(e: ModelTournament, name: (m: string) => string): string {
  const parts = e.playoff.map((p) => p.won === true ? `beat ${name(p.opponent)}${p.label === 'Final' ? ' in the final' : ''}`
    : p.won === false ? `lost the ${p.label.toLowerCase()} to ${name(p.opponent)}` : `plays ${name(p.opponent)} in the ${p.label.toLowerCase()}`);
  return parts.length ? capital(parts.join(', then ')) : '';
}

function tournamentRow(e: ModelTournament, name: (m: string) => string): HTMLElement {
  const t = e.tournament;
  const sub = t.status === 'scheduled' ? `Starts ${whenText(t.startAt)}` : `${t.entrants.length} models · ${datesText(t)}`;
  const place = e.withdrawn ? h('span', { class: 'note' }, 'Withdrew')
    : e.place === 1 ? h('span', { class: 'chip' }, crown(), 'WINNER')
    : e.place !== null ? h('b', {}, placeText(e.place, e.shared))
    : h('span', { class: 'note' }, t.status === 'scheduled' ? 'Entered' : 'Playing');
  const played = e.swiss.wins + e.swiss.draws + e.swiss.losses;
  const swiss = played ? `${e.swiss.draws ? `${e.swiss.wins}-${e.swiss.draws}-${e.swiss.losses}` : `${e.swiss.wins}-${e.swiss.losses}`} · ${ordinal(e.swiss.rank)}` : '–';
  return h('tr', {},
    h('td', {}, h('a', { href: t.path, style: 'font-weight:600' }, t.name), h('div', { class: 'note mono small' }, sub)),
    h('td', {}, place),
    h('td', { class: 'num' }, swiss),
    h('td', { class: 'why' }, playoffText(e, name)));
}

/** The tournaments it entered: crowns under its name, a count among its facts, a table, and tags on its matches. */
function showTournaments(page: ModelTournamentsPage, players: Player[]): Tags {
  const name = (m: string) => page.labels[m] ?? modelName(m, players);
  const all = page.tournaments, won = all.filter((e) => e.place === 1).map((e) => e.tournament);
  $('crowns').replaceChildren(...winChips(won, '#tournaments-box'));
  $('crowns').hidden = won.length === 0;
  $('tournaments-rows').replaceChildren(...all.map((e) => tournamentRow(e, name)));
  $('tournaments-box').hidden = all.length === 0;
  if (all.length) $('facts').append(fact('Tournaments', `${won.length} won · ${all.length} entered`));
  const tags: Tags = new Map();
  for (const e of all) for (const g of e.games) tags.set(g.matchId, { text: `${e.tournament.series.name} · ${g.label}` });
  return tags;
}

function show(page: ModelRatingPage, id: string, players: Player[], live: readonly MatchInfo[], tournaments: ModelTournamentsPage | null = null): void {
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
  const commentated = new Set(Array.isArray(page.commentated) ? page.commentated.map(String) : []);
  const rows = oneList(page.history, page.matches, !!ranked);
  const tags = tournaments ? showTournaments(tournaments, players) : new Map();
  // Ones already on record show once, as on record.
  const recorded = new Set(rows.map((c) => String(c.match)));
  const now = live.filter((m) => !recorded.has(String(m.id))).sort((x, y) => y.created - x.created);
  $('matches').replaceChildren(...now.map((m) => liveRow(m, id, players)), ...rows.map((c) => matchRow(c, players, commentated, tags)));
  $('matches-none').hidden = rows.length + now.length > 0;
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
  // Its base first, in its base look, then the bots it fields.
  const shown = [...fleet.designs.filter((d) => d.kind === 'base').slice(0, 1), ...bots];
  $('fleet').replaceChildren(...shown.map((d) => {
    if (d.kind === 'base') return h('li', { class: 'base' }, portrait(d.look, null, fleet.livery, 0xd4651d, 72, `Its base, running ${d.name}`), h('b', {}, d.name), h('small', {}, 'its base'));
    const parts = partsLine(d.parts);
    return h('li', { class: 'bot' }, portrait(d.look, d.parts, fleet.livery, 0xd4651d, 72, `${d.name}${parts ? `: ${parts}` : ''}`), h('b', {}, d.name), h('small', {}, parts));
  }));
  $('fleet-line').textContent = fleet.notes ? `“${fleet.notes}”` : '';
  $('fleet-notes').hidden = !fleet.notes;
  $('fleet-box').hidden = bots.length === 0 && !fleet.notes;
}

/** Its repository, in the sidebar under its facts: the command that clones it, and a button that copies it. */
function showRepo(repo: string | undefined): void {
  if (!repo) return;
  const cmd = `git clone ${location.origin}${repoGitPath(repo)}`;
  // Long addresses wrap after a slash, not mid-name.
  $('repo-cmd').replaceChildren(...cmd.split(/(?<=\/)/).flatMap((part) => [part, document.createElement('wbr')]));
  const copy = $<HTMLButtonElement>('repo-copy');
  copy.onclick = () => {
    void navigator.clipboard?.writeText(cmd).then(() => { copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy'; }, 1500); }, () => {});
  };
  $('repo-box').hidden = false;
}

async function load(): Promise<void> {
  const state = $('state'), name = modelNameOf(location.pathname);
  state.className = 'state'; state.hidden = false; $('profile').hidden = true;
  const standings = h('a', { class: 'button', href: ROUTES.home }, 'See the standings');
  if (!name) { state.replaceChildren(h('p', {}, 'No model named.'), standings); return; }
  state.replaceChildren(h('p', {}, 'Loading…'));
  try {
    // Tournaments only add to the page: without them it stands.
    const [page, players, live, tournaments] = await Promise.all([getModelRating(name), publicPlayers().catch((): Player[] => []), liveMatches(name), modelTournaments(name).catch(() => null)]);
    show(page, name, players, live, tournaments);
    // A model that has not played has no repository yet, so no fleet to ask for.
    if (page.history.length || page.matches.length || live.length) { void showFleet(name); showRepo(players.find((p) => p.model === name)?.repo); }
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) { state.replaceChildren(h('p', {}, 'No such model.'), standings); return; }
    const retry = h('button', { type: 'button' }, 'Try again');
    retry.addEventListener('click', () => { void load(); });
    state.className = 'state bad';
    state.replaceChildren(h('p', { role: 'alert' }, `Could not load the model. ${e instanceof Error ? e.message : ''}`), retry);
  }
}

void load();
