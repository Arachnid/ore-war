// The admin's endpoint editor: the custom model servers that matches can use as custom-{slug}/{model}. Each lives in
// AI Gateway with its key in Cloudflare's Secrets Store, so a key is written here once and never read back. Like the
// fixtures desk it holds no secret: Cloudflare Access signs the admin in (admin-gate.ts).
import './fonts';
import './app.css';
import { createEndpoint, deleteEndpoint, listEndpoints, updateEndpoint } from './api';
import { $, h } from './dom';
import { open, refused } from './admin-gate';
import { buildEndpoint, customModel, slugFrom, type Endpoint, type EndpointField } from './endpoints';

let editing: Endpoint | null = null;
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
    h('td', {}, h('div', { class: 'acts' }, edit, toggle, remove)));
}

async function load(): Promise<void> {
  let list: Endpoint[];
  try { list = await listEndpoints(); } catch (e) {
    const message = refused(e);
    if (message) { open(); $('table').hidden = true; say(`Could not load the endpoints. ${message}`, true); }
    return;
  }
  open();
  say(list.length ? '' : 'No endpoints yet.');
  $('rows').replaceChildren(...list.map(row));
  $('table').hidden = list.length === 0;
}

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
void load();
