// The gallery: finished matches, newest first, a page at a time; matches still running, when the API lists them.
// Each row leads with the result and the commentary's tagline, beside the match's poster; a match whose commentary
// left a cut links to it first.
import './fonts';
import './app.css';
import './admin-nav';
import { FACTION_COLOURS } from '../../../src/palette';
import { ROUTES, listMatches, type MatchInfo } from './api';
import { $, commentaryBadge, cssColour, h, richnessBadge } from './dom';
import { loadModelNames, modelLabel } from './names';
import { RICHNESS, commentaryComing, hasCommentary, wrappingUp, mapLabel, matchClock, matchDate } from './format';
import { describeMap, drawPreview, mapPreview, type MapIndex } from './mapdata';
import { mapNamed } from './random-map';

/** The map files' index, fetched once, for the rows that have no poster yet. */
let mapIndex: Promise<MapIndex | null> | null = null;
const maps = (): Promise<MapIndex | null> => (mapIndex ??= fetch('/maps/index.json').then((r) => (r.ok ? r.json() as Promise<MapIndex> : null)).catch(() => null));

const STATUS: Record<string, string> = { starting: 'Starting', prep: 'Writing programs', running: 'Running now', commentary: 'Over; commentary being written', failed: 'Failed' };
/** Still being played. A match whose game is over (debriefs or commentary to come) is shown as the result it is. */
const isLive = (m: MatchInfo) => (m.status === 'starting' || m.status === 'prep' || m.status === 'running' || m.status === 'commentary') && !wrappingUp(m);

const thisYear = new Date().getFullYear();
const whenText = (d: Date): string => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() === thisYear ? {} : { year: 'numeric' }), hour: 'numeric', minute: '2-digit' }).format(d);

/** The match's poster, linking to its report; before it has one, its map drawn flat. A match with a commentary
 *  wears the microphone in the corner. */
function thumb(m: MatchInfo): HTMLElement {
  const link = h('a', { class: 'thumb', href: ROUTES.report(String(m.id)), tabindex: '-1', 'aria-hidden': 'true' });
  if (hasCommentary(m)) link.append(commentaryBadge(true));
  if (m.posterUrl) link.append(h('img', { src: String(m.posterUrl), alt: '', loading: 'lazy', width: '1200', height: '630' }));
  else {
    void maps().then((index) => {
      const map = mapNamed(index, String(m.map));
      if (!map) return;
      const canvas = h('canvas', { class: 'map', 'aria-label': describeMap(map) }) as HTMLCanvasElement;
      drawPreview(canvas, mapPreview(map), 240);
      link.append(canvas);
    });
  }
  return link;
}

/** Names in a sentence: "A", "A and B", "A, B and C". */
function listed(parts: HTMLElement[]): (HTMLElement | string)[] {
  return parts.flatMap((p, i) => (i === 0 ? [p] : [i === parts.length - 1 ? ' and ' : ', ', p]));
}

/** Who beat whom, each side once with its colour, the winners first and in bold; or, before the end, who is playing.
 *  The row names the sides nowhere else: the whole order of a match of more than two is on its page. */
function headline(m: MatchInfo): HTMLElement {
  const factions = Array.isArray(m.factions) ? m.factions : [];
  // Models by name; two sides on one model are told apart by their colours, not by the factions' own names.
  const labels = factions.map((f) => modelLabel(f.model));
  const side = (i: number, won: boolean): HTMLElement => {
    const c = `--c:${cssColour(FACTION_COLOURS[i % FACTION_COLOURS.length])}`;
    return h('span', { class: 'team', style: c }, won ? h('b', {}, labels[i]) : labels[i]);
  };
  const line = h('a', { class: 'result', href: ROUTES.report(String(m.id)) });
  const placed = factions.length > 0 && factions.every((f) => typeof f.place === 'number');
  if (!placed) { factions.forEach((_, i) => line.append(...(i ? [' v '] : []), side(i, false))); return line; }
  const order = factions.map((_, i) => i).sort((a, b) => Number(factions[a].place) - Number(factions[b].place));
  const won = order.filter((i) => factions[i].place === 0), rest = order.filter((i) => factions[i].place !== 0);
  if (!rest.length) line.append(...listed(won.map((i) => side(i, false))), ' drew');
  else line.append(...listed(won.map((i) => side(i, true))), ' beat ', ...listed(rest.map((i) => side(i, false))));
  return line;
}

function card(m: MatchInfo): HTMLElement {
  const live = isLive(m);
  const date = matchDate(m);
  const factions = Array.isArray(m.factions) ? m.factions : [];
  const what = h('div', { class: 'what' }, headline(m));
  // A few words on the match: the commentary's when it wrote some, else those written when the match was scored.
  const tagline = m.commentary?.tagline || m.interest?.tagline;
  if (tagline) what.append(h('span', { class: 'tagline' }, String(tagline)));
  if (wrappingUp(m)) what.append(h('span', { class: 'status' }, m.status === 'commentary' ? STATUS.commentary : 'Over; wrapping up'));
  else if (m.status !== 'done') what.append(h('span', { class: `status ${live ? 'live' : 'failed'}` }, STATUS[m.status] ?? String(m.status)));
  else if (m.void) what.append(h('span', { class: 'status failed', title: String(m.void) }, 'Void'));
  const meta = [mapLabel(String(m.map)), typeof m.ticks === 'number' ? matchClock(m.ticks) : ''].filter(Boolean).join(' · ');
  const cut = hasCommentary(m);
  // Said in words too: a commentated match, or a live one that will be.
  const said = cut || ((live || wrappingUp(m)) && commentaryComing(m)) ? [commentaryBadge(), ' '] : [];
  // How rich it is, when it reaches a tier: the stone and its name, the score in the tooltip.
  const rich = m.status === 'done' && !m.void ? richnessBadge(m.interest?.score) : null;
  if (rich) said.unshift(rich, ' ');
  what.append(h('span', { class: 'meta' }, ...said, meta, date ? ' · ' : '', date ? h('time', { datetime: date.toISOString() }, whenText(date)) : ''));
  const names = factions.map((f) => modelLabel(f.model)).join(', ');
  // One button a row: the commentated highlights when there are some, else the whole match. Both go to the match's
  // page, which plays the cut when there is one: a plain address, to copy and share.
  const button = cut
    ? h('a', { class: 'button primary cut', href: ROUTES.report(String(m.id)), 'aria-label': `Highlights of the match on ${m.map} between ${names}` }, 'Highlights')
    : h('a', { class: 'button primary watch', href: ROUTES.watch(String(m.id)), 'aria-label': `Watch the match on ${m.map} between ${names}` }, live ? 'Watch live' : 'Full match');
  return h('li', {}, h('article', { class: 'match', 'data-id': String(m.id), 'data-cut': cut ? 'yes' : null }, thumb(m), what, h('div', { class: 'links' }, button)));
}

const state = $('state'), list = $('matches'), more = $<HTMLButtonElement>('more'), running = $('running'), runningSection = $('running-section'), count = $('count');
let cursor: string | null = null, shown = 0, busy = false;
// `?tests`: also the matches a scripted faction played, which the list leaves out by default. `?commentary`: only
// the finished matches with a commentary. `?sort=richest`: the richest first. `?atleast=seam|vein|lode`: only matches
// that rich (format.ts RICHNESS). Each control is a link to the same page with its choice changed, so the address
// says what is shown and can be shared.
const query = new URLSearchParams(location.search);
const tests = query.has('tests'), onlyCommentary = query.has('commentary'), richest = query.get('sort') === 'richest';
const least = RICHNESS.find((r) => r.key === query.get('atleast')) ?? null;
interface Choice { tests: boolean; commentary: boolean; richest: boolean; least: string | null }
const addressWith = (over: Partial<Choice>): string => {
  const c: Choice = { tests, commentary: onlyCommentary, richest, least: least?.key ?? null, ...over };
  const q = new URLSearchParams();
  if (c.richest) q.set('sort', 'richest');
  if (c.least) q.set('atleast', c.least);
  const flags = [c.tests ? 'tests' : '', c.commentary ? 'commentary' : ''].filter(Boolean);
  const text = [q.toString(), ...flags].filter(Boolean).join('&');
  return text ? `${ROUTES.gallery}?${text}` : ROUTES.gallery;
};
const testsLink = $<HTMLAnchorElement>('tests');
testsLink.href = addressWith({ tests: !tests });
testsLink.textContent = tests ? 'Hide tests' : 'Show tests';
const commentaryLink = $<HTMLAnchorElement>('only-commentary');
commentaryLink.href = addressWith({ commentary: !onlyCommentary });
if (onlyCommentary) commentaryLink.setAttribute('aria-current', 'true');
/** One choice of a group: a link, marked when it is what is shown. */
const option = (text: string, href: string, on: boolean, title?: string): HTMLElement =>
  h('a', { href, 'aria-current': on ? 'true' : null, title: title ?? null }, text);
$('sort').replaceChildren(option('Newest', addressWith({ richest: false }), !richest), option('Richest', addressWith({ richest: true }), richest));
$('least').replaceChildren(option('Any', addressWith({ least: null }), !least),
  ...[...RICHNESS].reverse().map((r) => option(r.short, addressWith({ least: r.key }), least?.key === r.key, `${r.name} or richer`)));

function show(kind: 'loading' | 'empty' | 'error' | 'none', message = ''): void {
  state.replaceChildren();
  state.hidden = kind === 'none';
  state.className = kind === 'error' ? 'state bad' : 'state';
  if (kind === 'loading') state.append(h('p', {}, 'Loading matches…'));
  if (kind === 'empty') {
    const sifted = onlyCommentary || least;
    state.append(h('p', {}, sifted ? 'No finished match fits these choices. ' : 'No matches have finished yet.', sifted ? h('a', { href: addressWith({ commentary: false, least: null }) }, 'Show all matches') : ''));
  }
  if (kind === 'error') {
    const retry = h('button', { type: 'button' }, 'Try again');
    retry.addEventListener('click', () => { void load(shown === 0); });
    state.append(h('p', { role: 'alert' }, `Could not load matches. ${message}`), retry);
  }
}

async function load(first: boolean): Promise<void> {
  if (busy) return;
  busy = true; more.disabled = true;
  if (first) show('loading'); else show('none');
  try {
    const [page] = await Promise.all([listMatches(first ? null : cursor, undefined, tests, { commentary: onlyCommentary, richest, minInterest: least?.min }), loadModelNames()]);
    const live = (page.running ?? []).filter((m) => !least && (!onlyCommentary || commentaryComing(m))), finished = page.matches;
    if (first) {
      list.replaceChildren(); shown = 0;
      running.replaceChildren(...live.map(card));
      runningSection.hidden = live.length === 0;
    }
    const firstNew = finished.length ? card(finished[0]) : null;
    if (firstNew) list.append(firstNew, ...finished.slice(1).map(card));
    shown += finished.length;
    cursor = page.cursor || null;
    more.hidden = cursor === null;
    show(shown === 0 ? 'empty' : 'none');
    count.textContent = shown === 0 ? '' : `${shown} ${shown === 1 ? 'match' : 'matches'} shown${cursor === null ? '' : ', more to load'}.`;
    if (!first) firstNew?.querySelector<HTMLElement>('.links a')?.focus(); // keep the keyboard where the new rows start
  } catch (e) {
    show('error', e instanceof Error ? e.message : '');
  } finally {
    busy = false; more.disabled = false;
  }
}

for (const a of document.querySelectorAll<HTMLAnchorElement>('a[data-route="gallery"]')) a.href = ROUTES.gallery;
more.addEventListener('click', () => { void load(false); });
void load(true);
