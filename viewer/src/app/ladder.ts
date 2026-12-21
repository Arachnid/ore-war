// The team ladder (`/ladder`) and one team's page (`/t/<handle>`): ranked matches between teams, each a person and
// the agent they bring (the centaur arena: docs/decisions-centaur.md). Read from GET /api/ladder and /api/teams/:handle.
import './fonts';
import './app.css';
import './admin-nav';
import { LADDER_PATH, teamApiPath, teamPagePath, type LadderPage, type LadderTeam, type TeamPage } from '../../../src/server/api';
import { ROUTES } from './api';
import { $, h } from './dom';

const dayText = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/** The handle in `/t/<handle>`, or null on the ladder itself. */
export function handleOf(path: string): string | null {
  const m = /^\/t\/([^/]+)\/?$/.exec(path);
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return null; }
}
export const record = (t: Pick<LadderTeam, 'wins' | 'draws' | 'losses'>): string => `${t.wins}–${t.draws}–${t.losses}`;
/** A rating, or how far through placement the team is. */
export const ratingText = (t: LadderTeam, placement: number): string => (t.rating === null ? `placement ${Math.min(t.matches, placement)}/${placement}` : `${t.rating} ± ${t.spread}`);

function showLadder(p: LadderPage): void {
  document.title = 'Ore Wars: the team ladder';
  $('queued').textContent = p.queued ? `${p.queued} team${p.queued === 1 ? '' : 's'} in the queue now.` : 'Nobody is in the queue now.';
  $('rows').replaceChildren(...(p.teams.length ? p.teams.map((t, i) => h('tr', {},
    h('td', { class: 'pos' }, String(i + 1)),
    h('td', { class: 'who' }, h('a', { href: teamPagePath(t.handle) }, t.handle)),
    h('td', {}, t.model ?? '—'),
    h('td', { class: 'num rating' }, String(t.rating), h('small', {}, ` ± ${t.spread}`)),
    h('td', { class: 'num' }, record(t)),
  )) : [h('tr', {}, h('td', { colspan: '5', class: 'note' }, `No team has played its ${p.placementMatches} placement matches yet.`))]));
  $('placement-box').hidden = !p.placement.length;
  $('placement-note').textContent = `A team's rating is shown once it has played ${p.placementMatches} ranked matches.`;
  $('placement').replaceChildren(...p.placement.map((t) => h('li', {}, h('a', { href: teamPagePath(t.handle) }, h('b', {}, t.handle)), h('span', { class: 'note' }, ` ${ratingText(t, p.placementMatches)}, ${record(t)}`))));
  $('home-box').hidden = !p.home?.length;
  $('home-rows').replaceChildren(...(p.home ?? []).map((m, i) => h('tr', {},
    h('td', { class: 'pos' }, m.rating === null ? '' : String(i + 1)),
    h('td', { class: 'who' }, m.model, ' ', h('span', { class: 'note digest', title: m.digest ? `weights sha256:${m.digest}` : 'its server gave no digest for the weights' }, m.digest ? m.digest.slice(0, 12) : 'weights not given')),
    m.rating === null ? h('td', { class: 'num note' }, `placement ${Math.min(m.matches, p.placementMatches)}/${p.placementMatches}`) : h('td', { class: 'num rating' }, String(m.rating), h('small', {}, ` ± ${m.spread}`)),
    h('td', { class: 'num' }, record(m)),
    h('td', { class: 'num' }, String(m.machines)),
  )));
  $('models-box').hidden = !p.models.length;
  $('models').replaceChildren(...p.models.map((m) => h('li', {}, h('b', {}, m.model), h('span', { class: 'note' }, ` ${m.teams} team${m.teams === 1 ? '' : 's'}`))));
  $('ladder').hidden = false;
}

function showTeam(p: TeamPage): void {
  const t = p.team;
  document.title = `Ore Wars: ${t.handle}`;
  $('handle').textContent = t.handle;
  $('team-model').textContent = t.model ? `Plays with ${t.model}, by its own word.` : 'Has not said which model it plays with.';
  $('team-rating').textContent = ratingText(t, p.placementMatches);
  $('team-record').textContent = `${record(t)} in ${t.matches} ranked match${t.matches === 1 ? '' : 'es'} · a team since ${dayText.format(t.created)}`;
  $('matches').replaceChildren(...p.matches.map((m) => h('tr', {},
    h('td', {}, h('a', { href: ROUTES.report(m.id) }, dayText.format(m.finished))),
    h('td', {}, h('a', { href: teamPagePath(m.opponent) }, m.opponent)),
    h('td', {}, m.result),
    h('td', { class: 'num' }, `${m.before} → ${m.after}`),
  )));
  $('no-matches').hidden = p.matches.length > 0;
  $('team').hidden = false;
}

async function load(): Promise<void> {
  const state = $('state'), handle = handleOf(location.pathname);
  let res: Response;
  try { res = await fetch(handle ? teamApiPath(handle) : LADDER_PATH, { headers: { accept: 'application/json' } }); }
  catch { state.replaceChildren(h('p', {}, 'The ladder could not be loaded: try again in a moment.')); return; }
  if (res.status === 404) { state.replaceChildren(h('p', {}, 'No such team.'), h('a', { class: 'button', href: '/ladder' }, 'The team ladder')); return; }
  if (!res.ok) { state.replaceChildren(h('p', {}, 'The ladder could not be loaded: try again in a moment.')); return; }
  state.hidden = true;
  if (handle) showTeam(await res.json() as TeamPage);
  else showLadder(await res.json() as LadderPage);
}

if (typeof document !== 'undefined' && document.getElementById('ladder')) void load();
