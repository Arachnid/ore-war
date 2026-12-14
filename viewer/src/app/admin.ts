// The admin's fixtures desk: the scheduled matches by day and what became of the earlier ones. New match
// (/admin/new) schedules them.
// The page and its API sit behind Cloudflare Access (Zero Trust), which signs the admin in before either is reached:
// the page holds no secret of its own.
import './fonts';
import './app.css';
import { ROUTES, cancelFixture, commentateMatch, listFixtures, matchIdIn, type Fixture } from './api';
import { $, h } from './dom';
import { open, refused } from './admin-gate';
import { byDay, fixtureTitle, past } from './fixtures';
import { KNOWN_MODELS } from './request';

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
  return h('li', { class: 'fx', 'data-id': String(f.id) },
    h('b', {}, f.status === 'starting' ? 'Starting' : timeText.format(f.runAt)), ' ', fixtureTitle(f),
    h('small', {}, [String(f.map), f.tickCap ? `${Number(f.tickCap).toLocaleString('en-US')} ticks` : '', f.commentary ? 'commentary' : '', f.public ? '' : 'not listed'].filter(Boolean).join(' · ')),
    f.status === 'scheduled' && cancel);
}

function pastRow(f: Fixture): HTMLElement {
  const inner = [
    h('time', { class: 'when', datetime: new Date(f.runAt).toISOString() }, whenText.format(f.runAt)),
    h('span', {}, fixtureTitle(f), h('span', { class: 'sub' }, f.status === 'failed' && f.error ? String(f.error) : String(f.map))),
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
  let fixtures: Fixture[];
  try { fixtures = await listFixtures(); } catch (e) {
    const message = refused(e);
    if (message) { open(); say(`Could not load the fixtures. ${message}`, true); }
    return;
  }
  open();
  const days = byDay(fixtures), over = past(fixtures);
  say(days.length ? '' : 'Nothing scheduled.');
  $('days').replaceChildren(...days.map((d) => h('section', { class: 'day' }, h('h2', {}, dayText.format(d.fixtures[0].runAt)), h('ul', {}, ...d.fixtures.map(card)))));
  $('past').replaceChildren(...over.map(pastRow));
  $('past-none').hidden = over.length > 0;
}

// ---- A commentary on a finished match ----
async function commentate(): Promise<void> {
  const note = $('late-state'), button = $<HTMLButtonElement>('late-go');
  const id = matchIdIn($<HTMLInputElement>('l-match').value), model = $<HTMLInputElement>('l-model').value.trim();
  if (!id) { note.textContent = 'Give the match\'s id, 16 letters and digits, or a link to it.'; return; }
  if (!model) { note.textContent = 'Name the commentator\'s model.'; return; }
  button.disabled = true; note.textContent = 'Starting…';
  try {
    await commentateMatch(id, model);
    note.textContent = `Started. The match's page shows the commentary when it is done, in about ten minutes.`;
  } catch (e) {
    const message = refused(e);
    note.textContent = message ? `Not started. ${message}` : '';
  } finally { button.disabled = false; }
}

$('late').addEventListener('submit', (e) => { e.preventDefault(); void commentate(); });
document.body.append(h('datalist', { id: 'known-models' }, ...KNOWN_MODELS.map((m) => h('option', { value: m }))));
void load();
