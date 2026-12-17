// One tournament: what is on now or won it, how it runs, the playoffs, the standings, and every Swiss round.
import './fonts';
import './app.css';
import './tournaments.css';
import './admin-nav';
import { ApiError, ROUTES, getTournament, modelName, type Slot, type TournamentGame, type TournamentView } from './api';
import { $, h } from './dom';
import { ordinal } from './format';
import { tournamentOf } from '../../../src/pages';
import { byeCard, capital, crown, datesText, tableOrder, gameCard, placeText, placeholderCard, statusTag, whenText, type Name } from './tourney';

const dayText = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/** The format in a few sentences, from this tournament's own settings. */
export function howText(t: TournamentView): string {
  const out = [`${t.rounds} Swiss ${t.rounds === 1 ? 'round' : 'rounds'}: models on the same record meet, never twice.`];
  out.push(t.playoff === 0 ? 'No playoffs: the top of the table wins.'
    : t.playoff === 2 ? 'The top 2 by wins meet in the final.'
    : t.playoff === 4 ? 'Top 4 by wins go to semi-finals (1 v 4, 2 v 3), then the final.'
    : 'Top 8 by wins go to quarter-finals (1 v 8, 2 v 7 and so on), then semi-finals and the final.');
  out.push('Ties on wins: head-to-head, then enemy bot value destroyed or captured.');
  if (t.earlier && t.earlier.matchIds.length) out.push(`Matches already played between entrants since ${dayText.format(t.earlier.since)} counted as Swiss games.`);
  out.push('Void matches are replayed.');
  if (t.commentary === 'playoffs' && t.playoff) out.push('Opus commentary on the playoff matches.');
  if (t.commentary === 'seam') out.push('Commentary on the playoffs and on Swiss matches worth watching.');
  if (t.commentary === 'all') out.push('Commentary on every match.');
  return out.join(' ');
}

function summaryText(t: TournamentView): string {
  const format = `${t.entrants.length} models, ${t.rounds} Swiss ${t.rounds === 1 ? 'round' : 'rounds'}, ${t.playoff === 0 ? 'no playoffs' : t.playoff === 2 ? 'then a final' : `then the top ${t.playoff}`}.`;
  return [t.series.description ? `${capital(t.series.description.replace(/\.$/, ''))}.` : '', format, `${datesText(t)}.`].filter(Boolean).join(' ').replace(/ –\.$/, ' on.');
}

/** The dark card at the top: who won it, the game being played, or the next one to come. */
function hero(t: TournamentView, name: Name, seeds: Map<string, number>): HTMLElement[] | null {
  if (t.status === 'done' && t.winner) {
    const final = t.games.find((g) => g.stage === 'playoff' && g.status === 'done' && g.winner === t.winner && (g.a === t.runnerUp || g.b === t.runnerUp));
    return [h('div', { class: 'what' }, 'Winner'), h('div', { class: 'pair' }, h('span', { class: 'winner' }, crown(), name(t.winner))),
      h('p', {}, t.runnerUp ? `Beat ${name(t.runnerUp)} in the final.` : 'Top of the table.'),
      final?.matchId ? h('div', { class: 'go' }, h('a', { href: ROUTES.report(final.matchId) }, 'Watch the final')) : null].filter((x): x is HTMLDivElement => !!x);
  }
  const live = t.games.find((g) => g.status === 'live');
  const slot: Slot | null = live ? t.upcoming.find((s) => s.gameId === live.id) ?? null : t.next;
  if (!slot && !live) return null;
  const a = live?.a ?? slot?.a ?? null, b = live ? live.b : slot?.b ?? null;
  const label = live ? (slot?.label ?? 'Now') : slot!.label;
  const what = live ? `${label} · playing now` : `${label} · ${whenText(slot!.at)}`;
  const pair = a !== null && b !== null ? h('div', { class: 'pair' }, name(a), ' ', h('em', {}, 'v'), ' ', name(b)) : h('div', { class: 'pair' }, capital(slot?.pending ?? 'to be paired'));
  const notes: string[] = [];
  if (a !== null && b !== null && (live?.stage ?? slot?.stage) === 'playoff' && seeds.has(a) && seeds.has(b)) notes.push(`${ordinal(seeds.get(a)!)} seed v ${ordinal(seeds.get(b)!)} seed.`);
  const met = a !== null && b !== null ? t.games.find((g) => g.status === 'done' && g.stage !== 'playoff' && ((g.a === a && g.b === b) || (g.a === b && g.b === a))) : undefined;
  if (met) notes.push(`They met ${met.stage === 'prior' ? 'before' : `in round ${met.round}`}: ${met.winner ? `${name(met.winner)} won` : 'a draw'}.`);
  const commentary = (live?.stage ?? slot?.stage) === 'playoff' ? t.commentary !== 'none' : t.commentary === 'all';
  const go = live?.matchId || commentary ? h('div', { class: 'go' }, live?.matchId ? h('a', { href: ROUTES.report(live.matchId) }, 'Watch live') : null, commentary ? h('span', {}, 'With Opus commentary') : null) : null;
  return [h('div', { class: 'what' }, what), pair, notes.length ? h('p', {}, notes.join(' ')) : null, go].filter((x): x is HTMLDivElement => !!x);
}

/** A model's last column: its place, the playoff game it is still in, or why it left. */
function result(t: TournamentView, model: string): Node | string {
  const p = t.places.find((x) => x.model === model);
  const out = t.withdrawn.find((w) => w.model === model);
  if (out) return `Withdrawn${out.reason ? `: ${out.reason}` : ''}`;
  if (p?.place === 1) return h('span', { class: 'chip' }, crown(), 'WINNER');
  if (p && p.place !== null) return placeText(p.place, p.shared);
  const open = t.games.find((g) => g.stage === 'playoff' && (g.a === model || g.b === model) && ['waiting', 'scheduled', 'live'].includes(g.status));
  if (open) return h('span', { class: 'chip' }, `IN THE ${open.label.toUpperCase()}`);
  return '';
}

function standings(t: TournamentView, name: Name): HTMLElement[] {
  const order = tableOrder(t), byPlace = order.some((o) => o.place !== null);
  const playoffs = new Set(t.games.filter((g) => g.stage === 'playoff').flatMap((g) => [g.a, g.b]));
  return order.map(({ row: r, place }, i) => {
    const above = order[i - 1]?.row;
    const tied = r.decidedBy === 'value' || above?.decidedBy === 'value';
    // A place the playoffs decided needs no Swiss tiebreak beside it.
    const why = r.withdrawn || (byPlace && playoffs.has(r.model)) ? '' : r.decidedBy === 'head-to-head' ? 'Ahead on head-to-head' : tied && r.value !== null ? `${r.value.toLocaleString('en-US')} destroyed or captured` : r.decidedBy === 'seed' && t.status === 'done' ? 'Level: entry order' : '';
    const record = r.draws ? `${r.wins}-${r.draws}-${r.losses}` : `${r.wins}-${r.losses}`;
    return h('tr', { class: r.withdrawn ? 'out' : '' },
      h('td', { class: 'rank' }, r.withdrawn ? '–' : String(byPlace ? place ?? '–' : r.rank)),
      h('td', {}, h('a', { href: ROUTES.model(r.model), style: (byPlace ? playoffs.has(r.model) : i < Math.max(t.playoff, 1)) ? 'font-weight:600' : null }, name(r.model))),
      h('td', { class: 'num' }, r.withdrawn && !r.played ? '–' : record),
      h('td', { class: 'why' }, why),
      h('td', {}, result(t, r.model)));
  });
}

/** The playoff rounds side by side: each round's games, and placeholders for those not yet paired. */
function bracket(t: TournamentView, name: Name, seeds: Map<string, number>): HTMLElement[] {
  const at = expectedAt(t);
  const rounds = Math.log2(t.playoff);
  const cols: HTMLElement[] = [];
  for (let r = 1; r <= rounds; r++) {
    const games = t.games.filter((g) => g.stage === 'playoff' && g.round === r).sort((x, y) => x.slot - y.slot);
    const later = t.upcoming.filter((s) => s.stage === 'playoff' && s.round === r && !s.gameId);
    const col = h('div', {});
    const final = r === rounds;
    const slots = new Set([...games.map((g) => g.slot), ...later.map((s) => s.slot)]);
    const letters = slots.size > 1;
    for (const slot of [...slots].sort((x, y) => x - y)) {
      const label = games.find((g) => g.slot === slot)?.label ?? later.find((s) => s.slot === slot)?.label ?? '';
      col.append(h('div', { class: 'rd' }, letters ? `${label} ${String.fromCharCode(65 + slot)}` : label));
      for (const g of games.filter((x) => x.slot === slot)) { const c = gameCard(g, name, seeds, at.get(g.id)); if (final) c.classList.add('final'); col.append(c); }
      for (const s of later.filter((x) => x.slot === slot)) { const c = placeholderCard(s, name); if (final) c.classList.add('final'); col.append(c); }
    }
    cols.push(col);
  }
  return cols;
}

/** When each game still waiting to be played is expected to start, by game id. */
const expectedAt = (t: TournamentView): Map<string, number> =>
  new Map(t.upcoming.filter((s) => s.gameId && s.status === 'waiting' && s.at).map((s) => [s.gameId!, s.at]));

function swissRounds(t: TournamentView, name: Name): HTMLElement[] {
  const cols: HTMLElement[] = [];
  const at = expectedAt(t);
  const column = (label: string, cards: HTMLElement[]) => { if (cards.length) cols.push(h('div', {}, h('div', { class: 'rd' }, label), ...cards)); };
  column('Counted from before', t.games.filter((g) => g.stage === 'prior').map((g) => gameCard(g, name)));
  // With an odd number of models left, a round not yet paired has a bye as well as its games.
  const gone = new Set(t.withdrawn.map((w) => w.model));
  const odd = t.entrants.filter((m) => !gone.has(m)).length % 2 === 1;
  for (let r = 1; r <= t.rounds; r++) {
    const games = t.games.filter((g) => g.stage === 'swiss' && g.round === r).sort((x, y) => x.slot - y.slot);
    const later = t.upcoming.filter((s) => s.stage === 'swiss' && s.round === r && !s.gameId);
    const cards = [...games.map((g) => gameCard(g, name, undefined, at.get(g.id))), ...later.map((s) => placeholderCard(s, name))];
    if (!games.length && later.length && odd) cards.push(byeCard(r));
    column(`Round ${r}`, cards);
  }
  return cols;
}

export function show(t: TournamentView): void {
  const name: Name = (m) => t.labels[m] ?? modelName(m);
  const seeds = new Map(t.standings.filter((r) => !r.withdrawn).map((r) => [r.model, r.rank]));
  document.title = `Ore Wars: ${t.name}`;
  $('series-name').textContent = t.series.name;
  $('headline').textContent = t.name;
  const tag = statusTag(t);
  $('tag').textContent = tag.text;
  $('tag').classList.toggle('live', tag.live);
  $('summary').textContent = summaryText(t);
  $('how').textContent = howText(t);
  const top = hero(t, name, seeds);
  $('hero').hidden = !top;
  $('hero').replaceChildren(...(top ?? []));
  $('playoffs-box').hidden = t.playoff === 0;
  if (t.playoff) $('bracket').replaceChildren(...bracket(t, name, seeds));
  $('standings-title').textContent = t.status === 'done' ? 'Final standings' : 'Standings';
  $('standings-rows').replaceChildren(...standings(t, name));
  $('rounds').replaceChildren(...swissRounds(t, name));
  $('state').hidden = true;
  $('tournament').hidden = false;
}

async function load(): Promise<void> {
  const state = $('state'), which = tournamentOf(location.pathname);
  const back = h('a', { class: 'button', href: ROUTES.tournaments }, 'See every tournament');
  if (!which) { state.replaceChildren(h('p', {}, 'No tournament named.'), back); return; }
  try { show(await getTournament(which.series, which.month)); } catch (e) {
    if (e instanceof ApiError && e.status === 404) { state.replaceChildren(h('p', {}, 'No such tournament.'), back); return; }
    const retry = h('button', { type: 'button' }, 'Try again');
    retry.addEventListener('click', () => { state.className = 'state'; state.replaceChildren(h('p', {}, 'Loading…')); void load(); });
    state.className = 'state bad';
    state.replaceChildren(h('p', { role: 'alert' }, `Could not load the tournament. ${e instanceof Error ? e.message : ''}`), retry);
  }
}

void load();
