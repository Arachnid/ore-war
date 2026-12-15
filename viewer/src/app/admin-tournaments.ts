// The admin's tournaments: those open now, with pause, withdraw and cancel; those over; and the form that makes a
// new one, with its name, models, format, earlier matches to count, schedule, and what it will likely cost.
// The page and its API sit behind Cloudflare Access, as the other admin pages do.
import './fonts';
import './app.css';
import './tournaments.css';
import { adminTournaments, createTournament, earlierMatches, listPlayers, tournamentAction, type AdminTournamentsPage, type CreateTournamentBody, type EarlierMatch, type TournamentView } from './api';
import type { Player } from './players';
import { $, h } from './dom';
import { open, refused } from './admin-gate';
import { dollars, estimate, estimateTournament, range, type TournamentEstimate } from '../../../src/harness/estimate';
import { RELEASES } from '../../../src/harness/releases';
import { gamesToPlay, monthOf, slugOf, suggestedRounds, tournamentName, upcoming, type CommentaryPlan, type Game, type PlayoffSize, type Tournament } from '../../../src/server/tournament';
import { MATCH_MS } from '../../../src/server/tournament-view';
import { tournamentPagePath } from '../../../src/pages';
import { LIMITS } from './request';
import { capital, statusTag, whenText } from './tourney';

const NEW_SERIES = '__new';
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/London';
const dayText = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const OPEN = new Set(['scheduled', 'running', 'paused']);

let page: AdminTournamentsPage = { tournaments: [], series: [] };
let players: Player[] = [];
const chosen = new Set<string>();
let earlier: EarlierMatch[] = [];
const unticked = new Set<string>();
let roundsTyped = false;

const name = (m: string): string => players.find((p) => p.model === m)?.label ?? m.split('/').pop() ?? m;

function say(text: string, bad = false): void {
  const state = $('state');
  state.className = bad ? 'state bad' : 'state';
  state.replaceChildren(text ? h('p', bad ? { role: 'alert' } : {}, text) : '');
  state.hidden = !text;
}

// ---- the list ----

function costOf(t: TournamentView, games: { swiss: number; playoff: number }): TournamentEstimate {
  return estimateTournament({ models: t.entrants, swiss: games.swiss, playoff: games.playoff, commentary: t.commentary, commentaryMaxUsd: LIMITS.commentaryUsd });
}

/** An inline form to withdraw one of its models, with a reason. */
function withdrawForm(t: TournamentView, done: () => void): HTMLElement {
  const out = new Set(t.withdrawn.map((w) => w.model));
  const pick = h('select', { 'aria-label': 'Model to withdraw' }, ...t.entrants.filter((m) => !out.has(m)).map((m) => h('option', { value: m }, name(m))));
  const reason = h('input', { type: 'text', maxlength: 200, placeholder: 'Why (shown on its page)', 'aria-label': 'Reason' });
  const go = h('button', { type: 'submit', class: 'small' }, 'Withdraw');
  const form = h('form', { class: 'withdraw' }, pick, reason, go);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    go.disabled = true;
    tournamentAction(t.id, 'withdraw', { model: pick.value, reason: reason.value.trim() }).then(done, (err: unknown) => { go.disabled = false; const m = refused(err); if (m) say(`Could not withdraw it. ${m}`, true); });
  });
  return form;
}

function card(t: TournamentView): HTMLElement {
  const tag = statusTag(t), left = t.total - t.played;
  const voids = t.games.filter((g) => g.status === 'void').length;
  const e = costOf(t, gamesToPlay(t.entrants.length, t.rounds, t.playoff, t.games.filter((g) => g.stage === 'prior').length));
  const rows: [string, string][] = [
    ['Matches', t.status === 'scheduled' ? `${t.total} planned` : `${t.played} of ${t.total}${voids ? ` · ${voids} void, replayed` : ''}`],
    ['Estimate', `${range(e.total.likely)} likely · at most ${dollars(e.total.most)}`],
    t.status === 'scheduled' ? ['Starts', whenText(t.startAt)] : ['Next', t.next ? `${t.next.label}, ${t.next.status === 'live' ? 'playing now' : whenText(t.next.at)}` : left ? '–' : 'Nothing left'],
  ];
  const act = (label: string, action: 'pause' | 'resume' | 'cancel', danger = false) => {
    const b = h('button', { type: 'button', class: `small${danger ? ' danger' : ''}` }, label);
    b.addEventListener('click', () => {
      // Cancelling cannot be undone: the first press asks again.
      if (danger && b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Press again to cancel it'; return; }
      b.disabled = true;
      tournamentAction(t.id, action).then(load, (err: unknown) => { b.disabled = false; const m = refused(err); if (m) say(`Could not ${action} it. ${m}`, true); });
    });
    return b;
  };
  const withdraw = h('button', { type: 'button', class: 'small' }, 'Withdraw a model…');
  const box = h('section', { class: `t-card admin${tag.live ? ' live' : ''}`, 'data-id': t.id },
    h('div', { class: 'top' }, h('span', { class: `t-tag${tag.live ? ' live' : ''}` }, tag.text), h('a', { href: t.path }, 'Public page')),
    h('div', { class: 'name' }, t.name),
    h('table', { class: 'facts-table' }, ...rows.map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', { class: 'num' }, v)))),
    h('div', { class: 'row' }, t.status === 'paused' ? act('Resume', 'resume') : act('Pause', 'pause'), t.status !== 'scheduled' ? withdraw : null, act('Cancel tournament', 'cancel', true)));
  withdraw.addEventListener('click', () => { withdraw.replaceWith(withdrawForm(t, load)); });
  return box;
}

function overRow(t: TournamentView): HTMLElement {
  const what = t.status === 'cancelled' ? 'Cancelled' : t.winner ? `Won by ${name(t.winner)}` : 'Finished';
  return h('li', {}, h('a', { href: t.status === 'cancelled' ? '#' : t.path },
    h('time', { class: 'when', datetime: new Date(t.startAt).toISOString() }, dayText.format(t.startAt)),
    h('span', {}, t.name, h('span', { class: 'sub' }, `${t.entrants.length} models · ${t.played} matches`)),
    h('span', { class: 'delta status' }, what)));
}

function showList(): void {
  const open = page.tournaments.filter((t) => OPEN.has(t.status)), over = page.tournaments.filter((t) => !OPEN.has(t.status));
  $('open').replaceChildren(...open.map(card));
  $('over').replaceChildren(...over.map(overRow));
  $('over-box').hidden = over.length === 0;
  if (!open.length && !over.length) say('No tournaments yet.');
}

// ---- the form ----

const input = (id: string) => $<HTMLInputElement>(id);
const select = (id: string) => $<HTMLSelectElement>(id);

function startAt(): number {
  const d = input('start-date').value, t = input('start-time').value || '00:00';
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T${t}`).getTime() : NaN;
}
function seriesNow(): { slug: string; name: string } {
  const v = select('series').value;
  if (v !== NEW_SERIES) return { slug: v, name: page.series.find((s) => s.slug === v)?.name ?? v };
  const typed = input('series-name').value.trim();
  return { slug: slugOf(typed), name: typed };
}
/** The month key it will get: the month it starts in, with -2 and on when the series has one that month already. */
function monthKey(slug: string, at: number): string {
  const m = monthOf(at, TZ);
  const taken = page.tournaments.filter((t) => t.series.slug === slug && (t.month === m || t.month.startsWith(`${m}-`))).length;
  return taken ? `${m}-${taken + 1}` : m;
}
const priors = (): EarlierMatch[] => (input('early').checked ? earlier.filter((m) => !unticked.has(m.id) && chosen.has(m.a) && chosen.has(m.b)) : []);

function body(): CreateTournamentBody {
  const s = select('series').value;
  const from = input('window-from').value, to = input('window-to').value;
  return {
    series: s === NEW_SERIES ? { name: input('series-name').value.trim(), description: input('series-about').value.trim() || null } : { slug: s },
    startAt: startAt(),
    entrants: players.map((p) => p.model).filter((m) => chosen.has(m)),
    rounds: Number(input('rounds').value),
    playoff: Number(select('playoff').value) as PlayoffSize,
    commentary: select('commentary').value as CommentaryPlan,
    schedule: { concurrent: Number(select('concurrent').value), gapMinutes: Number(select('gap').value), window: from && to ? { from, to } : null, timeZone: TZ },
    earlier: input('early').checked ? { since: new Date(`${input('since').value}T00:00`).getTime(), matchIds: priors().map((m) => m.id) } : null,
  };
}

/** When it would likely finish: the format's own expected times, for a tournament with no game played yet. */
function finishAt(b: CreateTournamentBody): number | null {
  if (!Number.isFinite(b.startAt) || b.entrants.length < 2) return null;
  const games: Game[] = priors().map((m, i) => ({ id: `p${i}`, stage: 'prior', round: 0, slot: i, a: m.a, b: m.b, status: 'done', winner: m.winner, matchId: m.id, fixtureId: null, replayOf: null, started: null, note: null }));
  const t: Tournament = {
    id: 'new', series: { slug: 'x', name: 'x', description: null }, month: '2000-01', name: 'x', status: 'scheduled', startAt: b.startAt, created: Date.now(), withdrawn: [], winner: null, finished: null, games,
    config: { entrants: b.entrants, rounds: b.rounds, playoff: b.playoff, commentary: b.commentary, schedule: b.schedule, match: { map: 'random-2p', tickCap: null, spendCapUsd: null }, earlier: null },
  };
  const slots = upcoming(t, Math.max(Date.now(), b.startAt), MATCH_MS);
  return slots.length ? slots[slots.length - 1].at + MATCH_MS : null;
}

const costRow = (label: string, n: string, likely: string, most: string, head = 'td'): HTMLElement =>
  h('tr', {}, h(head === 'th' ? 'th' : 'td', head === 'th' ? { scope: 'row' } : {}, label), h('td', { class: 'num' }, n), h('td', { class: 'num' }, likely), h('td', { class: 'num' }, most));

function update(): void {
  const b = body(), s = seriesNow();
  const n = b.entrants.length;
  $('models-legend').textContent = `Models · ${n} chosen`;
  for (const card of document.querySelectorAll<HTMLElement>('#models .pick')) card.classList.toggle('on', chosen.has(card.dataset.model!));
  // Its name, from the series and the month it starts in.
  const at = startAt();
  const key = Number.isFinite(at) && s.name ? monthKey(s.slug, at) : null;
  $('t-name').textContent = key ? tournamentName(s.name, key) : '–';
  $('t-path').textContent = key && s.slug ? tournamentPagePath(s.slug, key) : '';
  $('tz-hint').textContent = `Your time (${TZ}).`;
  // The format: rounds follow the number of models until typed.
  const suggested = suggestedRounds(n);
  if (!roundsTyped) input('rounds').value = String(suggested);
  $('rounds-hint').textContent = `Suggested for ${n} models: ${suggested}.${n % 2 ? ' With an odd number, one sits out each round and scores a win.' : ''}`;
  // Earlier matches: the cards of those between two chosen models.
  const shown = earlier.filter((m) => chosen.has(m.a) && chosen.has(m.b));
  $('early-found').replaceChildren(h('b', {}, `${shown.length} found`), ` among these models. ${shown.length - shown.filter((m) => !unticked.has(m.id)).length} left out.`);
  $('early-cards').replaceChildren(...shown.map(earlyCard));
  // The plan and the cost.
  const games = gamesToPlay(n, b.rounds || 0, b.playoff, priors().length);
  const end = finishAt(b);
  $('plan').replaceChildren('Plan: ', h('b', {}, `${games.swiss} Swiss ${games.swiss === 1 ? 'game' : 'games'}${priors().length ? ` (and ${priors().length} counted)` : ''}, ${games.playoff} in the playoffs${end ? `, finishing about ${whenText(end)}` : ''}`), '. Later rounds are paired when the round before ends.');
  const e = estimateTournament({ models: b.entrants, swiss: games.swiss, playoff: games.playoff, commentary: b.commentary, commentaryMaxUsd: LIMITS.commentaryUsd });
  $('cost-rows').replaceChildren(
    costRow('Swiss games to play', String(games.swiss), range(e.swiss.likely), dollars(e.swiss.most)),
    costRow('Playoffs', String(games.playoff), range(e.playoff.likely), dollars(e.playoff.most)),
    costRow('Commentary by Opus', e.commentary.upTo === e.commentary.games ? String(e.commentary.games) : `${e.commentary.games} to ${e.commentary.upTo}`, range(e.commentary.likely), dollars(e.commentary.most)),
    costRow(`Void matches played again (${Math.round(e.margin.share * 100)}%)`, String(e.margin.games), range(e.margin.likely), dollars(e.margin.most)));
  $('cost-total-row').replaceChildren(costRow('Total', String(games.swiss + games.playoff + e.margin.games), range(e.total.likely), dollars(e.total.most), 'th'));
  const notes = ['Likely: an average pairing of these models at their usual match cost, at list prices. At most: every match runs to its spend cap.'];
  if (b.commentary === 'seam') notes.push('Seam or richer: about half the Swiss matches are counted as likely to get a commentary.');
  if (e.unpriced.length) notes.push(`No list price is built in for ${e.unpriced.map(name).join(', ')}, so its spend is not counted.`);
  notes.push("A model's first match also has its setup turn, not counted here.");
  $('cost-notes').replaceChildren(...notes.map((x) => h('li', {}, x)));
  $('cost-total').replaceChildren(h('span', { class: 'kicker' }, 'Estimated cost'), h('b', {}, range(e.total.likely)), h('span', { class: 'note' }, `at most ${dollars(e.total.most)} · ${games.swiss + games.playoff} matches`));
}

function earlyCard(m: EarlierMatch): HTMLElement {
  const box = h('input', { type: 'checkbox', 'aria-label': `Count ${name(m.a)} v ${name(m.b)}` }) as HTMLInputElement;
  box.checked = !unticked.has(m.id);
  box.addEventListener('change', () => { if (box.checked) unticked.delete(m.id); else unticked.add(m.id); update(); });
  const [w, l] = m.winner === m.b ? [m.b, m.a] : [m.a, m.b];
  return h('label', { class: `pick${box.checked ? ' on' : ''}` }, box, h('span', {},
    h('span', { class: m.winner ? 'w' : '' }, `${m.winner ? '✓ ' : ''}${name(w)}`), h('span', {}, m.winner ? name(l) : `${name(l)} · draw`),
    h('small', {}, `${dayText.format(m.finished)} · ${m.id}`)));
}

function modelCard(p: Player): HTMLElement {
  const box = h('input', { type: 'checkbox', value: p.model }) as HTMLInputElement;
  box.checked = chosen.has(p.model);
  box.addEventListener('change', () => { if (box.checked) chosen.add(p.model); else chosen.delete(p.model); update(); void loadEarlier(); });
  const side = estimate({ models: [p.model] }).sides[0];
  return h('label', { class: 'pick', 'data-model': p.model }, box, h('span', {}, h('span', {}, p.label), h('small', {}, `${p.vendor} · ${p.tier} · ${side?.likely ? `likely ${range(side.likely)} a side` : 'no list price'}`)));
}

let asked = 0;
async function loadEarlier(): Promise<void> {
  if (!input('early').checked) { update(); return; }
  const models = [...chosen], since = new Date(`${input('since').value}T00:00`).getTime(), mine = ++asked;
  try {
    const got = models.length >= 2 && Number.isFinite(since) ? await earlierMatches(models, since) : [];
    if (mine === asked) earlier = got;
  } catch (e) { const m = refused(e); if (m) say(`Could not look for earlier matches. ${m}`, true); }
  update();
}

function showForm(on: boolean): void {
  $('new').hidden = !on;
  $('list-box').hidden = on;
  $('title').textContent = on ? 'New tournament' : 'Tournaments';
  if (on) update();
}

function setUpForm(): void {
  const s = select('series');
  s.replaceChildren(...page.series.map((x) => h('option', { value: x.slug }, x.name)), h('option', { value: NEW_SERIES }, 'New series…'));
  if (!page.series.length) s.value = NEW_SERIES;
  $('new-series').hidden = s.value !== NEW_SERIES;
  const tomorrow = new Date(Date.now() + 86_400_000);
  input('start-date').value = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
  const last = new Date(`${RELEASES[RELEASES.length - 1].date.replace(' ', 'T')}:00Z`);
  input('since').value = `${last.getFullYear()}-${String(last.getMonth() + 1).padStart(2, '0')}-${String(last.getDate()).padStart(2, '0')}`;
  $('models').replaceChildren(...players.map(modelCard));
}

function pick(which: string): void {
  chosen.clear();
  for (const p of players) if (which === 'all' || (which === 'frontier' && p.tier === 'frontier') || (which === 'value' && p.tier !== 'frontier')) chosen.add(p.model);
  for (const box of document.querySelectorAll<HTMLInputElement>('#models input')) box.checked = chosen.has(box.value);
  update();
  void loadEarlier();
}

async function submit(): Promise<void> {
  const err = $('form-error'), go = $<HTMLButtonElement>('submit');
  err.hidden = true;
  go.disabled = true;
  try {
    const t = await createTournament(body());
    showForm(false);
    history.replaceState(null, '', location.pathname);
    await load();
    say(`Scheduled the ${t.name}.`);
  } catch (e) {
    const m = refused(e);
    if (m) { err.textContent = capital(m); err.hidden = false; }
  } finally { go.disabled = false; }
}

async function load(): Promise<void> {
  try { [page, players] = await Promise.all([adminTournaments(), listPlayers().then((ps) => ps.filter((p) => p.enabled))]); } catch (e) {
    const m = refused(e);
    if (m) { open(); say(`Could not load the tournaments. ${m}`, true); }
    return;
  }
  open();
  say('');
  showList();
}

function wire(): void {
  const form = $<HTMLFormElement>('new');
  form.addEventListener('input', (e) => { if ((e.target as HTMLElement).id === 'rounds') roundsTyped = true; update(); });
  form.addEventListener('submit', (e) => { e.preventDefault(); void submit(); });
  select('series').addEventListener('change', () => { $('new-series').hidden = select('series').value !== NEW_SERIES; update(); });
  input('early').addEventListener('change', () => { $('early-box').hidden = !input('early').checked; void loadEarlier(); });
  input('since').addEventListener('change', () => { void loadEarlier(); });
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-pick]')) b.addEventListener('click', () => pick(b.dataset.pick!));
  window.addEventListener('hashchange', () => showForm(location.hash === '#new'));
}

void load().then(() => { setUpForm(); wire(); showForm(location.hash === '#new'); });
