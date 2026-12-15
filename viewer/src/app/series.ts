// One rated series: setups prepared by models, played against each other over many games, and what the games show.
import './fonts';
import './app.css';
import './admin-nav';
import { ApiError, ROUTES, getSeries, type SeriesInfo } from './api';
import { $, h } from './dom';
import { seriesIdOf } from '../../../src/pages';
import { pct, seriesTitle, verdictWord } from './format';

const dayText = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
type Row = { a: string; b: string; wins: number; draws: number; losses: number; score: number; interval: { lo: number; hi: number }; verdict: 'ahead' | 'behind' | 'even' };

function row(r: Row, who: (x: string) => Node | string, rated?: boolean): HTMLElement {
  return h('tr', {},
    h('th', { scope: 'row', class: 'who' }, who(r.a), h('span', { class: 'vs' }, ' v '), who(r.b)),
    h('td', { class: r.verdict === 'even' ? 'note' : '' }, verdictWord(r.verdict, r.a, r.b)),
    h('td', { class: 'num' }, pct(r.score), h('small', {}, ` ${pct(r.interval.lo)}–${pct(r.interval.hi)}`)),
    h('td', { class: 'num hm' }, `${r.wins}-${r.draws}-${r.losses}`),
    rated !== undefined && h('td', { class: 'num hm' }, rated ? 'Yes' : 'No'));
}

function show(s: SeriesInfo): void {
  const sum = s.summary, models = new Map(sum.entries.map((e) => [e.id, e.model]));
  const modelLink = (m: string) => h('a', { href: ROUTES.model(m) }, m);
  const setup = (id: string) => { const m = models.get(id); return m ? h('a', { href: ROUTES.model(m) }, String(id)) : String(id); };
  document.title = `Ore Wars: ${seriesTitle(sum)}`;
  $('kicker').textContent = [dayText.format(s.created), `${sum.maps.length} ${sum.maps.length === 1 ? 'map' : 'maps'}`, `${sum.games} games a pair`].join(' · ');
  $('headline').textContent = seriesTitle(sum);
  $('format').textContent = `${sum.maps.join(', ')}. ${sum.seeds} seeds a map, each from both sides, ${Number(sum.ticks).toLocaleString('en-US')} ticks a game.`;
  $('models-rows').replaceChildren(...sum.models.map((m) => row(m, modelLink)));
  $('models-box').hidden = sum.models.length === 0;
  $('pairs-rows').replaceChildren(...sum.pairs.map((p) => row(p, setup, p.rated)));
  $<HTMLAnchorElement>('file').href = s.fileUrl;
  $('state').hidden = true;
  $('series').hidden = false;
}

async function load(): Promise<void> {
  const state = $('state'), id = seriesIdOf(location.pathname);
  const back = h('a', { class: 'button', href: ROUTES.home }, 'See the standings');
  if (!id) { state.replaceChildren(h('p', {}, 'No series named.'), back); return; }
  try { show(await getSeries(id)); } catch (e) {
    if (e instanceof ApiError && e.status === 404) { state.replaceChildren(h('p', {}, 'No such series.'), back); return; }
    const retry = h('button', { type: 'button' }, 'Try again');
    retry.addEventListener('click', () => { state.className = 'state'; state.replaceChildren(h('p', {}, 'Loading…')); void load(); });
    state.className = 'state bad';
    state.replaceChildren(h('p', { role: 'alert' }, `Could not load the series. ${e instanceof Error ? e.message : ''}`), retry);
  }
}

void load();
