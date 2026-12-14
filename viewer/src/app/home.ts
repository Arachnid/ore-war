// The front page: the standings, what is on air, and the latest results.
import './fonts';
import './app.css';
import { ROUTES, listMatches, publicPlayers, listRatings, modelName, type MatchInfo, type ModelRating, type Player } from './api';
import { $, h } from './dom';
import { matchDate, matchOfTheDay, resultDetail, resultWords } from './format';
import { describeMap, drawPreview, mapPreview, type MapIndex } from './mapdata';

const dayText = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const RESULTS = 5;

function standingRow(m: ModelRating, i: number, players: Player[]): HTMLElement {
  return h('tr', {},
    h('td', { class: 'pos' }, String(i + 1)),
    h('th', { scope: 'row', class: 'who' }, h('a', { href: ROUTES.model(String(m.model)) }, modelName(String(m.model), players))),
    h('td', { class: 'num rating' }, String(m.rating), ' ', h('small', {}, `±${m.spread}`)),
    h('td', { class: 'num' }, `${m.wins}-${m.draws}-${m.losses}`),
    h('td', { class: 'num hm' }, String(m.matches)),
  );
}

/** A model with no rated series yet: its tentative place and line, or dashes for a player that has not played. */
function unrankedRow(m: ModelRating | null, model: string, i: number, players: Player[]): HTMLElement {
  return h('tr', {},
    h('td', { class: 'pos' }, m ? String(i + 1) : '–'),
    h('th', { scope: 'row', class: 'who' }, h('a', { href: ROUTES.model(model) }, modelName(model, players))),
    h('td', { class: 'num rating' }, m ? String(m.rating) : '–', m ? ' ' : '', m ? h('small', {}, `±${m.spread}`) : null),
    h('td', { class: 'num' }, m ? `${m.wins}-${m.draws}-${m.losses}` : '–'),
    h('td', { class: 'num hm' }, m ? String(m.matches) : '0'),
  );
}

function resultRow(m: MatchInfo): HTMLElement {
  const date = matchDate(m), words = resultWords(m.factions);
  const line = h('span', {});
  // The winners in bold: split the sentence at "beat" rather than build markup from names.
  const [before, after] = words.winners.length ? words.text.split(' beat ') : [words.text || 'No result', ''];
  if (words.winners.length) line.append(h('b', {}, before), ` beat ${after}`); else line.append(before);
  line.append(h('span', { class: 'sub' }, resultDetail(m)));
  return h('li', {}, h('a', { href: ROUTES.report(String(m.id)), 'data-id': String(m.id) },
    h('time', { class: 'when', datetime: date ? date.toISOString() : null }, date ? dayText.format(date) : ''), line));
}

function failed(box: HTMLElement, what: string, e: unknown, again: () => void): void {
  const retry = h('button', { type: 'button' }, 'Try again');
  retry.addEventListener('click', again);
  box.className = 'state bad'; box.hidden = false;
  box.replaceChildren(h('p', { role: 'alert' }, `Could not load ${what}. ${e instanceof Error ? e.message : ''}`), retry);
}

async function standings(): Promise<void> {
  const box = $('standings-state'), table = $('standings'), note = $('standings-note'), waiting = $('unranked-box');
  box.className = 'state'; box.hidden = false; box.replaceChildren(h('p', {}, 'Loading standings…'));
  try {
    // The players only lend names and fill in those that have not played: without them the ids stand.
    const [page, players] = await Promise.all([listRatings(), publicPlayers().catch((): Player[] => [])]);
    $('standings-rows').replaceChildren(...page.models.map((m, i) => standingRow(m, i, players)));
    table.hidden = note.hidden = page.models.length === 0;
    box.hidden = page.models.length > 0;
    if (!page.models.length) box.replaceChildren(h('p', {}, 'No rated series yet.'));
    const listed = new Set([...page.models, ...page.unranked].map((m) => m.model));
    const idle = players.filter((p) => !listed.has(p.model));
    $('unranked-rows').replaceChildren(
      ...page.unranked.map((m, i) => unrankedRow(m, String(m.model), i, players)),
      ...idle.map((p, i) => unrankedRow(null, p.model, page.unranked.length + i, players)));
    waiting.hidden = page.unranked.length + idle.length === 0;
  } catch (e) { table.hidden = note.hidden = waiting.hidden = true; failed(box, 'the standings', e, () => { void standings(); }); }
}

function onAir(m: MatchInfo | undefined): void {
  const bar = $<HTMLAnchorElement>('onair');
  bar.hidden = !m;
  if (!m) return;
  bar.href = ROUTES.watch(String(m.id));
  $('onair-who').textContent = (Array.isArray(m.factions) ? m.factions : []).map((f) => f.model ?? 'scripted').join(' v ');
  const ticks = typeof m.ticks === 'number' ? `tick ${m.ticks.toLocaleString('en-US')}${typeof m.tickCap === 'number' ? ` / ${m.tickCap.toLocaleString('en-US')}` : ''} · ` : '';
  $('onair-where').textContent = `${ticks}${String(m.map)}`;
}

/** The match of the day: its result as the headline, a picture of its map when the maps can be had. */
function feature(m: MatchInfo | null): void {
  const box = $('motd');
  box.hidden = !m;
  if (!m) return;
  const href = ROUTES.watch(String(m.id)), cut = m.commentary?.shotsUrl ? ROUTES.cut(String(m.id), !!m.commentary.notesUrl, !!m.commentary.voiceUrl) : null;
  const link = $<HTMLAnchorElement>('motd-link'), pic = $<HTMLAnchorElement>('motd-pic'), cutLink = $<HTMLAnchorElement>('motd-cut');
  $<HTMLAnchorElement>('motd-watch').href = href;
  link.href = pic.href = ROUTES.report(String(m.id));
  link.textContent = resultWords(m.factions).text || `A match on ${String(m.map)}`;
  $('motd-detail').textContent = resultDetail(m);
  cutLink.hidden = !cut;
  if (cut) cutLink.href = cut;
  void fetch(new URL('maps/index.json', document.baseURI)).then((res) => (res.ok ? res.json() as Promise<MapIndex> : null)).then((index) => {
    const map = index?.maps.find((x) => x.name === m.map);
    if (!map) return;
    const canvas = $<HTMLCanvasElement>('motd-map');
    canvas.setAttribute('aria-label', describeMap(map));
    drawPreview(canvas, mapPreview(map), 420);
    pic.hidden = false;
  }).catch(() => { /* no picture: the words stand alone */ });
}

async function results(): Promise<void> {
  const box = $('results-state'), list = $('results');
  box.className = 'state'; box.hidden = false; box.replaceChildren(h('p', {}, 'Loading matches…'));
  try {
    const page = await listMatches();
    onAir((page.running ?? []).find((m) => m.status === 'running' || m.status === 'prep' || m.status === 'starting'));
    feature(matchOfTheDay(page.matches));
    const done = page.matches.filter((m) => m.status === 'done').slice(0, RESULTS);
    list.replaceChildren(...done.map(resultRow));
    box.hidden = done.length > 0;
    if (!done.length) box.replaceChildren(h('p', {}, 'No matches have finished yet.'));
  } catch (e) { list.replaceChildren(); feature(null); failed(box, 'matches', e, () => { void results(); }); }
}

void standings();
void results();
