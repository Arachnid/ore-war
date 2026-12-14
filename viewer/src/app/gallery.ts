// The gallery: finished matches, newest first, a page at a time; matches still running, when the API lists them.
// A match whose commentary left a cut is marked, with a link that plays it.
import './fonts';
import './app.css';
import { FACTION_COLOURS } from '../../../src/palette';
import { ROUTES, listMatches, type MatchInfo } from './api';
import { $, cssColour, h } from './dom';
import { loadModelNames, modelLabel } from './names';
import { matchDate, placeLabels, spendLabel, ticksLabel } from './format';

const whenText = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const STATUS: Record<string, string> = { starting: 'Starting', prep: 'Writing programs', running: 'Running now', commentary: 'Over; commentary being written', failed: 'Failed' };
const isLive = (m: MatchInfo) => m.status === 'starting' || m.status === 'prep' || m.status === 'running' || m.status === 'commentary';

function card(m: MatchInfo): HTMLElement {
  const live = isLive(m);
  const date = matchDate(m);
  const factions = Array.isArray(m.factions) ? m.factions : [];
  const places = placeLabels(factions.map((f) => f.place));
  const what = h('div', { class: 'what' }, h('b', {}, String(m.map)));
  // The commentary's few words on the match, when it wrote some.
  if (m.commentary?.tagline) what.append(h('span', { class: 'tagline' }, String(m.commentary.tagline)));
  if (m.status !== 'done') what.append(h('span', { class: `status ${live ? 'live' : 'failed'}` }, STATUS[m.status] ?? String(m.status)));
  else if (m.void) what.append(h('span', { class: 'status failed', title: String(m.void) }, 'Void'));
  if (date) what.append(h('time', { datetime: date.toISOString() }, whenText.format(date)));
  const cut = m.status === 'done' && !!m.commentary?.shotsUrl;
  if (cut) what.append(h('span', { class: 'status cut', title: `A commentary by ${String(m.commentary!.model)}` }, 'Has a cut'));
  const sides = h('ul', { class: 'sides', 'aria-label': 'Factions' }, ...factions.map((f, i) => h('li', { style: `--c:${cssColour(FACTION_COLOURS[i % FACTION_COLOURS.length])}` },
    h('i', { 'aria-hidden': 'true' }),
    h('span', { class: 'name' }, String(f.name)),
    h('span', { class: 'model', title: f.model ? String(f.model) : null }, modelLabel(f.model)),
    places[i] && h('span', { class: 'place', title: places[i].endsWith('=') ? 'Shared place (a draw)' : null }, places[i]),
  )));
  const figures = h('dl', { class: 'figures' },
    h('dt', {}, 'Ticks'), h('dd', { class: 'mono' }, ticksLabel(m)),
    h('dt', {}, 'Spend'), h('dd', { class: 'mono' }, spendLabel(m.spend)),
  );
  const watch = h('a', { class: 'button watch', href: ROUTES.watch(String(m.id)), 'aria-label': `Watch the match on ${m.map} between ${factions.map((f) => f.name).join(', ')}` }, 'Watch');
  const names = factions.map((f) => f.name).join(', ');
  const watchCut = cut && h('a', { class: 'button cut', href: ROUTES.cut(String(m.id), !!m.commentary!.notesUrl, !!m.commentary!.voiceUrl), 'aria-label': `Watch the cut of the match on ${m.map} between ${names}` }, 'Watch the cut');
  return h('li', {}, h('article', { class: 'match', 'data-id': String(m.id), 'data-cut': cut ? 'yes' : null }, what, sides, figures, h('div', { class: 'links' }, watch, watchCut)));
}

const state = $('state'), list = $('matches'), more = $<HTMLButtonElement>('more'), running = $('running'), runningSection = $('running-section'), count = $('count');
let cursor: string | null = null, shown = 0, busy = false;
// `?tests`: also the matches a scripted faction played, which the list leaves out by default.
const tests = new URLSearchParams(location.search).has('tests');
const testsLink = $<HTMLAnchorElement>('tests');
testsLink.href = tests ? ROUTES.gallery : `${ROUTES.gallery}?tests`;
testsLink.textContent = tests ? 'Hide tests' : 'Show tests';

function show(kind: 'loading' | 'empty' | 'error' | 'none', message = ''): void {
  state.replaceChildren();
  state.hidden = kind === 'none';
  state.className = kind === 'error' ? 'state bad' : 'state';
  if (kind === 'loading') state.append(h('p', {}, 'Loading matches…'));
  if (kind === 'empty') state.append(h('p', {}, 'No matches have finished yet.'));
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
    const [page] = await Promise.all([listMatches(first ? null : cursor, undefined, tests), loadModelNames()]);
    const live = page.running ?? [], finished = page.matches;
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
    if (!first) firstNew?.querySelector<HTMLElement>('a.watch')?.focus(); // keep the keyboard where the new rows start
  } catch (e) {
    show('error', e instanceof Error ? e.message : '');
  } finally {
    busy = false; more.disabled = false;
  }
}

for (const a of document.querySelectorAll<HTMLAnchorElement>('a[data-route="gallery"]')) a.href = ROUTES.gallery;
more.addEventListener('click', () => { void load(false); });
void load(true);
