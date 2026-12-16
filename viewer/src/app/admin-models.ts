// The admin's models page: every model that can play (the players), from Cloudflare's catalogue or on a custom
// endpoint, and below them the custom endpoints themselves, the model servers that matches use as custom-{slug}/{model}.
// Each endpoint lives in AI Gateway with its key in Cloudflare's Secrets Store, so a key is written here once and never
// read back. Like the fixtures desk the page holds no secret: Cloudflare Access signs the admin in (admin-gate.ts).
import './fonts';
import './app.css';
import { createEndpoint, createPlayer, deleteEndpoint, deletePlayer, listEndpoints, listPlayers, updateEndpoint, updatePlayer } from './api';
import { $, h } from './dom';
import { open, refused } from './admin-gate';
import { buildEndpoint, customModel, slugFrom, type Endpoint, type EndpointField } from './endpoints';
import { buildPlayer, EFFORT_STOPS, effortLabel, endpointOf, guessPlayer, playable, TIER_NAMES, type Player, type PlayerField, type ThinkingEffort } from './players';
import { KNOWN_MODELS } from './request';

let editing: Endpoint | null = null;
let endpoints: Endpoint[] | null = null, players: Player[] = [];
let slugTouched = false;
const input = (id: string): HTMLInputElement => $<HTMLInputElement>(id);

function say(text: string, bad = false): void {
  const state = $('state');
  state.className = bad ? 'state bad' : 'state';
  state.replaceChildren(text ? h('p', bad ? { role: 'alert' } : {}, text) : '');
  state.hidden = !text;
}

/** Runs one change, then reloads the list; a failure is said, a refusal shuts the desk. */
async function act(button: HTMLButtonElement, what: string, run: () => Promise<unknown>): Promise<void> {
  button.disabled = true;
  try { await run(); await load(); } catch (e) {
    const message = refused(e);
    if (message) { say(`Could not ${what}. ${message}`, true); button.disabled = false; }
  }
}

function row(e: Endpoint): HTMLElement {
  const name = String(e.name), slug = String(e.slug);
  const edit = h('button', { type: 'button', class: 'small', 'aria-label': `Change ${name}` }, 'Change');
  const toggle = h('button', { type: 'button', class: 'small', 'aria-label': `${e.enabled ? 'Turn off' : 'Turn on'} ${name}` }, e.enabled ? 'Turn off' : 'Turn on');
  const remove = h('button', { type: 'button', class: 'small', 'aria-label': `Delete ${name}` }, 'Delete');
  const addModel = h('button', { type: 'button', class: 'small', 'aria-label': `Add a model on ${name}` }, 'Add a model');
  addModel.addEventListener('click', () => { resetPlayer(); input('p-model').value = customModel(slug, ''); input('p-vendor').value = name; $('m-edit').scrollIntoView({ block: 'start' }); input('p-model').focus({ preventScroll: true }); });
  edit.addEventListener('click', () => startEdit(e));
  toggle.addEventListener('click', () => { void act(toggle, `turn ${name} ${e.enabled ? 'off' : 'on'}`, () => updateEndpoint(slug, { enabled: !e.enabled })); });
  // Deleting asks twice, on the button itself: no dialog.
  remove.addEventListener('click', () => {
    if (remove.dataset.armed) { void act(remove, `delete ${name}`, () => deleteEndpoint(slug)); return; }
    remove.dataset.armed = '1'; remove.classList.add('danger'); remove.textContent = 'Delete for good';
    setTimeout(() => { if (remove.isConnected && !remove.disabled) { delete remove.dataset.armed; remove.classList.remove('danger'); remove.textContent = 'Delete'; } }, 5000);
  });
  return h('tr', { class: e.enabled ? '' : 'off', 'data-slug': slug },
    h('th', { scope: 'row', class: 'who' }, name, h('small', {}, customModel(slug))),
    h('td', { class: 'addr hm' }, String(e.baseUrl)),
    h('td', {}, e.hasKey ? 'Yes' : 'No'),
    h('td', {}, e.enabled ? 'On' : 'Off'),
    h('td', {}, h('div', { class: 'acts' }, addModel, edit, toggle, remove)));
}

async function load(): Promise<void> {
  let list: Endpoint[];
  try { list = await listEndpoints(); } catch (e) {
    const message = refused(e);
    if (message) { open(); $('table').hidden = true; say(`Could not load the endpoints. ${message}`, true); }
    return;
  }
  open();
  endpoints = list;
  say(list.length ? '' : 'No endpoints yet.');
  $('rows').replaceChildren(...list.map(row));
  $('table').hidden = list.length === 0;
  showPlayers();
  fillModelIds();
}

// ---- The models that play ----
function sayModels(text: string, bad = false): void {
  const state = $('m-state');
  state.className = bad ? 'state bad' : 'state';
  state.replaceChildren(text ? h('p', bad ? { role: 'alert' } : {}, text) : '');
  state.hidden = !text;
}

async function loadPlayers(): Promise<void> {
  try { players = await listPlayers(); } catch (e) {
    const message = refused(e);
    if (message) { open(); $('m-table').hidden = true; sayModels(`Could not load the models. ${message}`, true); }
    return;
  }
  open();
  sayModels(players.length ? '' : 'No models yet.');
  showPlayers();
  fillModelIds();
}

function showPlayers(): void {
  $('m-rows').replaceChildren(...players.map(playerRow));
  $('m-table').hidden = players.length === 0;
}

/** The ids the model field offers: the catalogue's known ones and each endpoint's prefix, less those listed already. */
function fillModelIds(): void {
  const listed = new Set(players.map((p) => p.model));
  const ids = [...KNOWN_MODELS, ...(endpoints ?? []).map((e) => customModel(e.slug, ''))].filter((m) => !listed.has(m));
  $('model-ids').replaceChildren(...ids.map((m) => h('option', { value: m })));
}

function playerRow(p: Player): HTMLElement {
  const slug = endpointOf(p.model), state = playable(p, endpoints);
  const via = slug ? (endpoints?.find((e) => e.slug === slug)?.name ?? slug) : 'Catalogue';
  const edit = h('button', { type: 'button', class: 'small', 'aria-label': `Change ${p.label}` }, 'Change');
  const toggle = h('button', { type: 'button', class: 'small', 'aria-label': `${p.enabled ? 'Turn off' : 'Turn on'} ${p.label}` }, p.enabled ? 'Turn off' : 'Turn on');
  const remove = h('button', { type: 'button', class: 'small', 'aria-label': `Delete ${p.label}` }, 'Delete');
  edit.addEventListener('click', () => startPlayerEdit(p));
  toggle.addEventListener('click', () => { void actPlayer(toggle, `turn ${p.label} ${p.enabled ? 'off' : 'on'}`, () => updatePlayer(p.repo, { enabled: !p.enabled })); });
  remove.addEventListener('click', () => {
    if (remove.dataset.armed) { void actPlayer(remove, `delete ${p.label}`, () => deletePlayer(p.repo)); return; }
    remove.dataset.armed = '1'; remove.classList.add('danger'); remove.textContent = 'Delete for good';
    setTimeout(() => { if (remove.isConnected && !remove.disabled) { delete remove.dataset.armed; remove.classList.remove('danger'); remove.textContent = 'Delete'; } }, 5000);
  });
  return h('tr', { class: state.ok ? '' : 'off', 'data-model': p.model },
    h('th', { scope: 'row', class: 'who' }, p.label, h('small', {}, p.model), p.note ? h('small', { class: 'pnote' }, p.note) : '', p.narrate ? h('small', { class: 'pnote' }, 'Thinks out loud') : '', p.effort ? h('small', { class: 'pnote' }, `Thinking effort: ${effortLabel(p.effort)}`) : ''),
    h('td', { class: 'hm' }, TIER_NAMES[p.tier]),
    h('td', { class: 'hm' }, via),
    h('td', {}, state.why),
    h('td', {}, h('div', { class: 'acts' }, edit, toggle, remove)));
}

async function actPlayer(button: HTMLButtonElement, what: string, run: () => Promise<unknown>): Promise<void> {
  button.disabled = true;
  try { await run(); await loadPlayers(); } catch (e) {
    const message = refused(e);
    if (message) { sayModels(`Could not ${what}. ${message}`, true); button.disabled = false; }
  }
}

let editingPlayer: Player | null = null;
let guessed = { label: '', vendor: '' };
function resetPlayer(): void {
  editingPlayer = null; guessed = { label: '', vendor: '' };
  ($('m-edit') as HTMLFormElement).reset();
  $('m-form-title').textContent = 'Add a model';
  $('p-save').textContent = 'Add';
  input('p-model').readOnly = false;
  $('p-cancel').hidden = true;
  $('p-save-state').textContent = '';
  showPlayerErrors({});
  setEffort(null);
}

/** The thinking effort slider, at an effort, and the words beside it. */
function setEffort(e: ThinkingEffort | null): void {
  input('p-effort').value = String(Math.max(0, EFFORT_STOPS.indexOf(e)));
  showEffort();
}
function showEffort(): void {
  const e = EFFORT_STOPS[Number(input('p-effort').value)] ?? null;
  $('p-effort-value').textContent = e ? `${effortLabel(e)}: every call asks for ${e} reasoning effort.` : 'Default: no effort is sent.';
  input('p-effort').setAttribute('aria-valuetext', effortLabel(e));
}
input('p-effort').addEventListener('input', showEffort);
showEffort();

function startPlayerEdit(p: Player): void {
  resetPlayer();
  editingPlayer = p;
  $('m-form-title').textContent = `Change ${p.label}`;
  $('p-save').textContent = 'Save';
  input('p-model').value = p.model; input('p-model').readOnly = true;
  input('p-label').value = p.label; input('p-vendor').value = p.vendor;
  $<HTMLSelectElement>('p-tier').value = p.tier;
  input('p-note').value = p.note ?? '';
  input('p-enabled').checked = p.enabled;
  input('p-narrate').checked = p.narrate;
  setEffort(p.effort);
  $('p-cancel').hidden = false;
  $('m-edit').scrollIntoView({ block: 'start' });
  input('p-label').focus({ preventScroll: true });
}

const PLAYER_IDS: Record<PlayerField, string> = { model: 'p-model', label: 'p-label', vendor: 'p-vendor', tier: 'p-tier', note: 'p-note' };
function showPlayerErrors(errors: Partial<Record<PlayerField, string>>): void {
  let first: HTMLElement | null = null;
  for (const field of Object.keys(PLAYER_IDS) as PlayerField[]) {
    const id = PLAYER_IDS[field], box = $(`${id}-error`), text = errors[field] ?? '';
    box.textContent = text; box.hidden = !text;
    if (text) $(id).setAttribute('aria-invalid', 'true'); else $(id).removeAttribute('aria-invalid');
    if (text && !first) first = $(id);
  }
  first?.focus();
}

async function submitPlayer(): Promise<void> {
  const built = buildPlayer({
    model: input('p-model').value, label: input('p-label').value, vendor: input('p-vendor').value,
    tier: $<HTMLSelectElement>('p-tier').value, note: input('p-note').value, enabled: input('p-enabled').checked, narrate: input('p-narrate').checked, effort: EFFORT_STOPS[Number(input('p-effort').value)] ?? null,
  }, editingPlayer, players);
  const note = $('p-save-state');
  if ('errors' in built) { showPlayerErrors(built.errors); note.textContent = ''; return; }
  showPlayerErrors({});
  if ('update' in built && Object.keys(built.update).length === 0) { note.textContent = 'Nothing changed.'; return; }
  const button = $<HTMLButtonElement>('p-save');
  button.disabled = true; note.textContent = 'Saving…';
  try {
    const saved = 'create' in built ? await createPlayer(built.create) : await updatePlayer(editingPlayer!.repo, built.update);
    resetPlayer();
    note.textContent = `Saved ${saved.label}.`;
    await loadPlayers();
  } catch (e) {
    const message = refused(e);
    note.textContent = message ? `Not saved. ${message}` : '';
  } finally { button.disabled = false; }
}

// A new model's name and maker follow its id until the admin types their own.
input('p-model').addEventListener('input', () => {
  if (editingPlayer) return;
  const slug = endpointOf(input('p-model').value.trim());
  const next = guessPlayer(input('p-model').value, slug ? endpoints?.find((e) => e.slug === slug)?.name : undefined);
  if (input('p-label').value === guessed.label) input('p-label').value = next.label;
  if (input('p-vendor').value === guessed.vendor) input('p-vendor').value = next.vendor;
  guessed = next;
});
$('m-edit').addEventListener('submit', (e) => { e.preventDefault(); void submitPlayer(); });
$('p-cancel').addEventListener('click', resetPlayer);
document.body.append(h('datalist', { id: 'model-ids' }));

// ---- The form: adds one, or changes the one picked ----
function reset(): void {
  editing = null; slugTouched = false;
  ($('edit') as HTMLFormElement).reset();
  $('form-title').textContent = 'Add an endpoint';
  $('save').textContent = 'Add';
  input('e-slug').readOnly = false;
  $('e-key-hint').textContent = 'Blank if it needs none. Never shown again.';
  $('remove-key-row').hidden = true;
  $('cancel').hidden = true;
  showErrors({});
}

function startEdit(e: Endpoint): void {
  reset();
  editing = e;
  $('form-title').textContent = `Change ${e.name}`;
  $('save').textContent = 'Save';
  input('e-name').value = e.name;
  input('e-slug').value = e.slug; input('e-slug').readOnly = true;
  input('e-base').value = e.baseUrl;
  input('e-enabled').checked = e.enabled;
  $('e-key-hint').textContent = e.hasKey ? 'Blank keeps the key it has.' : 'Blank if it needs none.';
  $('remove-key-row').hidden = !e.hasKey;
  $('cancel').hidden = false;
  $('save-state').textContent = '';
  $('edit').scrollIntoView({ block: 'start' });
  input('e-name').focus({ preventScroll: true });
}

const FIELD_IDS: Record<EndpointField, string> = { name: 'e-name', slug: 'e-slug', baseUrl: 'e-base', key: 'e-key' };
function showErrors(errors: Partial<Record<EndpointField, string>>): void {
  let first: HTMLElement | null = null;
  for (const field of Object.keys(FIELD_IDS) as EndpointField[]) {
    const id = FIELD_IDS[field], box = $(`${id}-error`), text = errors[field] ?? '';
    box.textContent = text; box.hidden = !text;
    if (text) $(id).setAttribute('aria-invalid', 'true'); else $(id).removeAttribute('aria-invalid');
    if (text && !first) first = $(id);
  }
  first?.focus();
}

async function submit(): Promise<void> {
  const built = buildEndpoint({
    name: input('e-name').value, slug: input('e-slug').value, baseUrl: input('e-base').value, key: input('e-key').value,
    enabled: input('e-enabled').checked, removeKey: input('e-remove-key').checked,
  }, editing);
  const note = $('save-state');
  if ('errors' in built) { showErrors(built.errors); note.textContent = ''; return; }
  showErrors({});
  if ('update' in built && Object.keys(built.update).length === 0) { note.textContent = 'Nothing changed.'; return; }
  const button = $<HTMLButtonElement>('save');
  button.disabled = true; note.textContent = 'Saving…';
  try {
    const saved = 'create' in built ? await createEndpoint(built.create) : await updateEndpoint(editing!.slug, built.update);
    reset();
    note.textContent = `Saved ${saved.name}.`;
    await load();
  } catch (e) {
    const message = refused(e);
    note.textContent = message ? `Not saved. ${message}` : '';
  } finally { button.disabled = false; }
}

input('e-name').addEventListener('input', () => { if (!editing && !slugTouched) input('e-slug').value = slugFrom(input('e-name').value); });
input('e-slug').addEventListener('input', () => { slugTouched = true; });
$('edit').addEventListener('submit', (e) => { e.preventDefault(); void submit(); });
$('cancel').addEventListener('click', () => { reset(); $('save-state').textContent = ''; });
void loadPlayers();
void load();
