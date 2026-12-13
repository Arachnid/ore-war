// The admin's fixtures desk: the scheduled matches by day, a form to add one, and what became of the earlier ones.
// The page and its API sit behind Cloudflare Access (Zero Trust), which signs the admin in before either is reached:
// the page holds no secret of its own.
import './fonts';
import './app.css';
import { FACTION_COLOURS, FACTION_COLOUR_NAMES } from '../../../src/palette';
import { ApiError, ROUTES, cancelFixture, createFixture, listFixtures, type Fixture } from './api';
import { $, cssColour, h } from './dom';
import { buildFixture, byDay, fixtureTitle, past, type FixtureField } from './fixtures';
import type { MapIndex } from './mapdata';
import { KNOWN_MODELS } from './request';

const MAX_SIDES = 8;
const dayText = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const timeText = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const whenText = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

let sites = new Map<string, number>();

/** The server refused the admin: Cloudflare Access has not signed this visitor in (or the sign-in ran out), or
 *  Access is not set up. The desk is put away and the reason shown; signing in again is a reload, which Access meets. */
function shut(status: number, message: string): void {
  $('desk').hidden = true;
  $('gate').hidden = false;
  $('gate-text').textContent = status === 401 ? 'Your sign-in has run out, or this page was opened without one. Sign in again to go on.' : `${message.charAt(0).toUpperCase()}${message.slice(1)}.`;
  $('gate-retry').hidden = status !== 401;
}

/** A failure of any admin call: a refusal shuts the desk; anything else is returned to show. */
function refused(e: unknown): string | null {
  if (e instanceof ApiError && (e.status === 401 || e.status === 403)) { shut(e.status, e.message); return null; }
  return e instanceof Error ? e.message : 'Something went wrong.';
}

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
    if (message) { $('gate').hidden = true; $('desk').hidden = false; say(`Could not load the fixtures. ${message}`, true); }
    return;
  }
  $('gate').hidden = true; $('desk').hidden = false;
  const days = byDay(fixtures), over = past(fixtures);
  say(days.length ? '' : 'Nothing scheduled.');
  $('days').replaceChildren(...days.map((d) => h('section', { class: 'day' }, h('h2', {}, dayText.format(d.fixtures[0].runAt)), h('ul', {}, ...d.fixtures.map(card)))));
  $('past').replaceChildren(...over.map(pastRow));
  $('past-none').hidden = over.length > 0;
}

// ---- The form ----
const sideInputs = (): HTMLInputElement[] => [...$('sides').querySelectorAll('input')];
function addSide(value = ''): void {
  const i = sideInputs().length;
  if (i >= MAX_SIDES) return;
  const name = FACTION_COLOUR_NAMES[i] ?? `faction-${i + 1}`;
  const input = h('input', { type: 'text', maxlength: 100, autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', list: 'known-models', 'aria-label': `${name}: model`, placeholder: 'scripted', value });
  const remove = h('button', { type: 'button', class: 'small', 'aria-label': `Remove ${name}` }, 'Remove');
  const row = h('div', { class: 'side', style: `--c:${cssColour(FACTION_COLOURS[i % FACTION_COLOURS.length])}` }, h('span', {}, name), input, i >= 2 && remove);
  remove.addEventListener('click', () => { const kept = sideInputs().filter((x) => x !== input).map((x) => x.value); $('sides').replaceChildren(); kept.forEach(addSide); });
  $('sides').append(row);
  $<HTMLButtonElement>('add-side').disabled = sideInputs().length >= MAX_SIDES;
}

const FIELD_IDS: Record<FixtureField, string> = { when: 'f-when', map: 'f-map', ticks: 'f-ticks', commentary: 'f-commentary', sides: 'sides' };
function showErrors(errors: Partial<Record<FixtureField, string>>): void {
  let first: HTMLElement | null = null;
  for (const field of Object.keys(FIELD_IDS) as FixtureField[]) {
    const box = $(`${FIELD_IDS[field]}-error`), text = errors[field] ?? '';
    box.textContent = text; box.hidden = !text;
    const input = field === 'sides' ? null : $(FIELD_IDS[field]);
    if (input) { if (text) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid'); }
    if (text && !first) first = input ?? sideInputs()[0] ?? null;
  }
  first?.focus();
}

async function submit(): Promise<void> {
  const map = $<HTMLSelectElement>('f-map').value;
  const built = buildFixture({
    when: $<HTMLInputElement>('f-when').value, map, ticks: $<HTMLInputElement>('f-ticks').value,
    commentary: $<HTMLInputElement>('f-commentary').value, sides: sideInputs().map((x) => x.value),
  }, Date.now(), sites.get(map));
  if ('errors' in built) { showErrors(built.errors); $('add-state').textContent = ''; return; }
  showErrors({});
  const button = $<HTMLButtonElement>('schedule'), note = $('add-state');
  button.disabled = true; note.textContent = 'Scheduling…';
  try {
    const made = await createFixture(built.body);
    note.textContent = `Scheduled for ${whenText.format(made.runAt)}.`;
    await load();
  } catch (e) {
    const message = refused(e);
    note.textContent = message ? `Not scheduled. ${message}` : '';
  } finally { button.disabled = false; }
}

async function loadMaps(): Promise<void> {
  const select = $<HTMLSelectElement>('f-map');
  try {
    const res = await fetch(new URL('/maps/index.json', location.origin));
    if (!res.ok) throw new Error(String(res.status));
    const index = await res.json() as MapIndex;
    sites = new Map(index.maps.map((m) => [m.name, m.sites.length]));
    select.replaceChildren(...index.maps.map((m) => h('option', { value: m.name }, `${m.name} (${m.sites.length} sides)`)));
  } catch {
    const error = $('f-map-error');
    error.textContent = 'Could not load the maps. Reload the page to try again.'; error.hidden = false;
  }
}

$('gate-retry').addEventListener('click', () => { location.reload(); });
$('add').addEventListener('submit', (e) => { e.preventDefault(); void submit(); });
$('add-side').addEventListener('click', () => addSide());
document.body.append(h('datalist', { id: 'known-models' }, ...KNOWN_MODELS.map((m) => h('option', { value: m }))));
addSide(); addSide();
void loadMaps();
void load();
