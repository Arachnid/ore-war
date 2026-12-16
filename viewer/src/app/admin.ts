// The admin's fixtures desk: the scheduled matches by day and what became of the earlier ones. New match
// (/admin/new) schedules them; a finished match's commentary is written from its own page (admin-tools.ts).
// The page and its API sit behind Cloudflare Access (Zero Trust), which signs the admin in before either is reached:
// the page holds no secret of its own.
import './fonts';
import './app.css';
import './tournaments.css';
import { ROUTES, adminTournaments, cancelFixture, listFixtures, type Fixture, type Slot, type TournamentView } from './api';
import { $, h } from './dom';
import { open, refused } from './admin-gate';
import { fixtureTitle, groupByDay, past } from './fixtures';

const dayText = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const timeText = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const whenText = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function card(f: Fixture): HTMLElement {
  const cancel = h('button', { type: 'button', class: 'small', 'aria-label': `Cancel ${fixtureTitle(f)} at ${timeText.format(f.runAt)}` }, 'Cancel');
  cancel.addEventListener('click', () => {
    cancel.disabled = true;
    cancelFixture(String(f.id)).then(load, (e: unknown) => {
      const message = refused(e);
      if (message) { cancel.disabled = false; say(`Could not cancel it. ${message}`, true); void load(); }
    });
  });
  const t = f.tournament;
  // A tournament's game is cancelled from the tournament (pause, withdraw, cancel), not here.
  return h('li', { class: t ? 'fx t' : 'fx', 'data-id': String(f.id) },
    t ? h('a', { class: 'tt', href: t.path }, `${t.name} · ${t.label}`) : null,
    h('b', {}, f.status === 'starting' ? 'Starting' : timeText.format(f.runAt)), ' ', fixtureTitle(f),
    h('small', {}, [String(f.map), f.tickCap ? `${Number(f.tickCap).toLocaleString('en-US')} ticks` : '', f.commentary ? 'commentary' : '', f.public ? '' : 'not listed'].filter(Boolean).join(' · ')),
    // A due fixture whose model is busy keeps what it waits for in its error: it starts by itself when that is over.
    f.status === 'scheduled' && f.error && f.runAt <= Date.now() ? h('small', { class: 'waiting' }, `Queued, ${String(f.error)}`) : null,
    f.status === 'scheduled' && !t && cancel);
}

/** A tournament game with no fixture yet: known sides waiting for a slot, or a placeholder for one to be paired.
 *  Its time is expected, not set, so it reads "~". */
function slotCard(t: TournamentView, s: Slot): HTMLElement {
  const who = s.a !== null ? `${t.labels[s.a] ?? s.a} v ${s.b === null ? 'bye' : t.labels[s.b] ?? s.b}` : capital(s.pending ?? 'to be paired');
  return h('li', { class: s.a !== null ? 'fx t' : 'fx t ph' },
    h('a', { class: 'tt', href: t.path }, `${t.name} · ${s.label}`),
    h('b', {}, `~${timeText.format(s.at)}`), ' ', who,
    h('small', {}, s.a !== null ? 'waiting for a slot' : 'placeholder'));
}
const capital = (x: string): string => x.charAt(0).toUpperCase() + x.slice(1);

function pastRow(f: Fixture): HTMLElement {
  const inner = [
    h('time', { class: 'when', datetime: new Date(f.runAt).toISOString() }, whenText.format(f.runAt)),
    h('span', {}, f.tournament ? h('span', { class: 'tt' }, `${f.tournament.name} · ${f.tournament.label}`) : null, fixtureTitle(f), h('span', { class: 'sub' }, f.status === 'failed' && f.error ? String(f.error) : String(f.map))),
    h('span', { class: `delta status ${f.status === 'failed' ? 'bad' : ''}` }, String(f.status)),
  ];
  return h('li', {}, f.matchId ? h('a', { href: ROUTES.report(String(f.matchId)) }, ...inner) : h('div', { class: 'plain' }, ...inner));
}

function say(text: string, bad = false): void {
  const state = $('state');
  state.className = bad ? 'state bad' : 'state';
  state.replaceChildren(text ? h('p', bad ? { role: 'alert' } : {}, text) : '');
  state.hidden = !text;
}

async function load(): Promise<void> {
  let fixtures: Fixture[], tournaments: TournamentView[];
  // The tournaments only add their games still to be queued: without them the desk stands.
  try { [fixtures, tournaments] = await Promise.all([listFixtures(), adminTournaments().then((p) => p.tournaments).catch((): TournamentView[] => [])]); } catch (e) {
    const message = refused(e);
    if (message) { open(); say(`Could not load the fixtures. ${message}`, true); }
    return;
  }
  open();
  const coming = fixtures.filter((x) => x.status === 'scheduled' || x.status === 'starting').map((f) => ({ at: f.runAt, el: () => card(f) }));
  for (const t of tournaments) {
    if (t.status !== 'running' && t.status !== 'scheduled') continue;
    for (const s of t.upcoming) if (s.status === 'waiting' || s.status === 'planned') coming.push({ at: s.at, el: () => slotCard(t, s) });
  }
  const days = groupByDay(coming, (x) => x.at), over = past(fixtures);
  say(days.length ? '' : 'Nothing scheduled.');
  $('days').replaceChildren(...days.map((d) => h('section', { class: 'day' }, h('h2', {}, dayText.format(d.items[0].at)), h('ul', {}, ...d.items.map((x) => x.el())))));
  $('past').replaceChildren(...over.map(pastRow));
  $('past-none').hidden = over.length > 0;
}

void load();
