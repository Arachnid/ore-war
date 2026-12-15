// Every tournament: how one runs, those open now, and all of them by series with their winners.
import './fonts';
import './app.css';
import './tournaments.css';
import './admin-nav';
import { ROUTES, listTournaments, modelName, publicPlayers, type Player, type TournamentSummary, type TournamentsPage } from './api';
import { $, h } from './dom';
import { crown, datesText, instanceName, statusTag, whenText, type Name } from './tourney';

const OPEN = new Set<TournamentSummary['status']>(['scheduled', 'running', 'paused']);

/** What the card says of when: the next game's time, or when it starts. */
function whenLine(t: TournamentSummary): string {
  if (t.status === 'scheduled') return `Starts ${whenText(t.startAt)}`;
  if (t.status === 'paused') return 'Paused for now';
  if (!t.next) return 'Under way';
  return t.next.status === 'live' ? `${t.next.label}: playing now` : `${t.next.label} ${whenText(t.next.at)}`;
}

function card(t: TournamentSummary, name: Name): HTMLElement {
  const tag = statusTag(t), n = t.next;
  const games = t.total ? `${t.entrants.length} models · ${t.total} matches` : `${t.entrants.length} models`;
  const who = n && n.a !== null && n.b !== null && t.status !== 'scheduled'
    ? h('div', { class: 'pair' }, name(n.a), h('span', { class: 'vs-chip' }, 'VS'), name(n.b))
    : h('div', { class: 'who' }, t.entrants.length > 5 ? `${t.entrants.slice(0, 4).map(name).join(', ')} and ${t.entrants.length - 4} more` : t.entrants.map(name).join(', '));
  return h('a', { class: `t-card${tag.live ? ' live' : ''}`, href: t.path },
    h('div', { class: 'top' }, h('span', { class: `t-tag${tag.live ? ' live' : ''}` }, tag.text), games),
    h('div', { class: 'name' }, t.series.name, h('br'), instanceName(t)),
    h('div', { class: 'when' }, whenLine(t)),
    who);
}

function row(t: TournamentSummary, name: Name): HTMLElement {
  const status = t.status === 'scheduled' ? 'Not started' : t.status === 'cancelled' ? 'Cancelled' : t.status === 'paused' ? 'Paused' : t.status === 'running' ? whenLine(t) : '';
  const model = (m: string) => h('a', { href: ROUTES.model(m) }, name(m));
  return h('tr', {},
    h('td', {}, h('a', { class: 'month', href: t.path }, instanceName(t))),
    h('td', {}, t.winner ? h('span', { class: 'winner' }, crown(), model(t.winner)) : h('span', { class: 'note' }, status)),
    h('td', {}, t.runnerUp ? model(t.runnerUp) : ''),
    h('td', { class: 'num' }, String(t.entrants.length)),
    h('td', { class: 'num' }, t.played === 0 && t.status === 'scheduled' ? '–' : t.status === 'done' ? String(t.played) : `${t.played}/${t.total}`),
    h('td', { class: 'when' }, datesText(t)));
}

export function show(page: TournamentsPage, players: readonly Player[]): void {
  const name: Name = (m) => modelName(m, players);
  const open = page.tournaments.filter((t) => OPEN.has(t.status)).sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || a.startAt - b.startAt);
  $('open-box').hidden = open.length === 0;
  $('open-title').textContent = open.length === 1 ? 'Now' : 'Now and next';
  $('open').replaceChildren(...open.map((t) => card(t, name)));
  const rows: HTMLElement[] = [];
  for (const s of page.series) {
    const mine = page.tournaments.filter((t) => t.series.slug === s.slug).sort((a, b) => b.startAt - a.startAt);
    if (!mine.length) continue;
    rows.push(h('tr', { class: 'series' }, h('td', { colspan: 6 }, s.name, s.description ? ' ' : null, s.description ? h('small', {}, s.description) : null)));
    rows.push(...mine.map((t) => row(t, name)));
  }
  $('all-rows').replaceChildren(...rows);
  const state = $('state');
  state.hidden = rows.length > 0;
  state.replaceChildren(h('p', {}, 'No tournaments yet.'));
  $('all-box').hidden = rows.length === 0;
}

async function load(): Promise<void> {
  const state = $('state');
  try {
    const [page, players] = await Promise.all([listTournaments(), publicPlayers().catch(() => [] as Player[])]);
    show(page, players);
  } catch (e) {
    const retry = h('button', { type: 'button' }, 'Try again');
    retry.addEventListener('click', () => { state.className = 'state'; state.replaceChildren(h('p', {}, 'Loading…')); void load(); });
    state.className = 'state bad';
    state.replaceChildren(h('p', { role: 'alert' }, `Could not load the tournaments. ${e instanceof Error ? e.message : ''}`), retry);
  }
}

void load();
