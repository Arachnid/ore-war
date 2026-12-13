// The setup form: map, factions, limits; sends one MatchRequest and shows where to watch.
// An API key typed here lives only in its input and in the body of the one request: never in the address, storage or the console.
import './fonts';
import './app.css';
import { FACTION_COLOURS, FACTION_COLOUR_NAMES } from '../../../src/palette';
import { ROUTES, createMatch, type Adapter, type CreateMatchResponse } from './api';
import { $, cssColour, h } from './dom';
import { describeMap, drawPreview, mapFacts, mapPreview, type MapFile, type MapIndex } from './mapdata';
import { KNOWN_MODELS, LIMITS, buildRequest, estimateNote, validate, type CommentaryForm, type FactionForm, type FieldError, type MatchForm } from './request';
import { saveStopToken } from './stop-token';

const form = $<HTMLFormElement>('setup'), mapsBox = $('maps'), rowsBox = $('factions'), addButton = $<HTMLButtonElement>('add-faction');
const tickCap = $<HTMLInputElement>('tick-cap'), spendCap = $<HTMLInputElement>('spend-cap'), seed = $<HTMLInputElement>('seed');
const start = $<HTMLButtonElement>('start'), progress = $('progress'), errorsBox = $('errors'), errorsList = $('errors-list');
const commentaryOn = $<HTMLInputElement>('commentary-on'), cAdapter = $<HTMLSelectElement>('c-adapter'), cModel = $<HTMLInputElement>('c-model');
const cBaseUrl = $<HTMLInputElement>('c-base-url'), cKey = $<HTMLInputElement>('c-key'), cMaxUsd = $<HTMLInputElement>('c-max-usd');
let maps: MapFile[] = [], uid = 0, sending = false;

const rows = () => [...rowsBox.querySelectorAll<HTMLFieldSetElement>('fieldset.faction')];
const part = <T extends HTMLElement = HTMLInputElement>(row: HTMLElement, name: string) => row.querySelector<T>(`[data-f="${name}"]`)!;
const chosenMap = () => maps.find((m) => m.name === form.querySelector<HTMLInputElement>('input[name="map"]:checked')?.value);
const maxFactions = () => chosenMap()?.sites.length ?? LIMITS.minFactions;

// ---- map picker ----

function mapCard(map: MapFile, checked: boolean): HTMLElement {
  const f = mapFacts(map);
  const canvas = h('canvas', { role: 'img', 'aria-label': describeMap(map) });
  drawPreview(canvas, mapPreview(map));
  const n = (v: number) => v.toLocaleString('en-US');
  return h('label', { class: 'map' },
    h('input', { type: 'radio', name: 'map', value: map.name, checked, 'aria-describedby': 'map-error' }),
    h('b', {}, map.name),
    h('span', { class: 'pic' }, canvas),
    h('dl', {},
      h('dt', {}, 'Size'), h('dd', {}, `${f.size} cells`),
      h('dt', {}, 'Factions'), h('dd', {}, `up to ${f.players}`),
      f.baseDistance !== null && h('dt', {}, 'Nearest bases'), f.baseDistance !== null && h('dd', {}, `${f.baseDistance} cells apart`),
      h('dt', {}, 'Ore'), h('dd', {}, `${n(f.ore)} in ${f.oreDeposits} deposits`),
      h('dt', {}, 'Crystal'), h('dd', {}, `${n(f.crystal)} in ${f.crystalDeposits} deposits`),
    ),
  );
}

async function loadMaps(): Promise<void> {
  mapsBox.replaceChildren(h('p', { class: 'note' }, 'Loading maps…'));
  start.disabled = true;
  try {
    const res = await fetch(new URL('maps/index.json', document.baseURI));
    if (!res.ok) throw new Error(String(res.status));
    const index = await res.json() as MapIndex;
    if (!Array.isArray(index.maps) || !index.maps.length) throw new Error('empty');
    maps = index.maps;
    mapsBox.replaceChildren(...maps.map((m, i) => mapCard(m, i === 0)));
    start.disabled = false;
    fitFactions();
  } catch {
    const retry = h('button', { type: 'button' }, 'Try again');
    retry.addEventListener('click', () => { void loadMaps(); });
    mapsBox.replaceChildren(h('p', { class: 'error', role: 'alert' }, 'Could not load the maps.'), retry);
  }
}

// ---- factions ----

function factionRow(name: string, adapter: Adapter): HTMLFieldSetElement {
  const id = `f${++uid}`;
  const field = (label: string, key: string, input: HTMLElement, hint?: string) => {
    input.id = `${id}-${key}`; input.dataset.f = key;
    input.setAttribute('aria-describedby', `${id}-${key}-hint ${id}-${key}-error`);
    return h('div', { class: 'field', 'data-wrap': key }, h('label', { for: input.id }, label), input,
      h('p', { class: 'hint', id: `${id}-${key}-hint` }, hint ?? ''), h('p', { class: 'error', id: `${id}-${key}-error`, hidden: true }));
  };
  const select = h('select', {},
    h('option', { value: 'scripted' }, 'Scripted bot (no model, no key)'),
    h('option', { value: 'anthropic' }, 'Anthropic model'),
    h('option', { value: 'openai' }, 'OpenAI-compatible model'));
  select.value = adapter;
  const vision = h('input', { type: 'checkbox', id: `${id}-vision`, 'data-f': 'vision', 'aria-describedby': `${id}-vision-hint` });
  const remove = h('button', { type: 'button', class: 'small remove' }, 'Remove');
  const row = h('fieldset', { class: 'faction' }, h('legend', {}),
    h('div', { class: 'grid' },
      field('Name', 'name', h('input', { type: 'text', value: name, maxlength: LIMITS.nameChars, required: true, autocomplete: 'off' })),
      field('Played by', 'adapter', select),
      field('Model', 'model', h('input', { type: 'text', maxlength: LIMITS.modelChars, autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' }), 'The model name as the provider spells it.'),
      field('Base URL (optional)', 'baseUrl', h('input', { type: 'url', maxlength: LIMITS.urlChars, autocomplete: 'off', spellcheck: 'false', placeholder: 'https://api.openai.com/v1' }), 'For another OpenAI-compatible provider. It must be https and a public host.'),
      // No name attribute: the key is read by the script only, so the browser never submits or remembers it as form data.
      field('API key', 'apiKey', h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off', maxlength: LIMITS.keyChars, 'data-key': true }), 'Used for this match only. See the note below.'),
      h('div', { class: 'field', 'data-wrap': 'vision' }, h('span', { class: 'label', 'aria-hidden': 'true' }, 'Vision'),
        h('label', { class: 'check', for: vision.id }, vision, 'Send map images'),
        h('p', { class: 'hint', id: `${id}-vision-hint` }, 'For models that read images. Costs more tokens.')),
    ), remove);
  select.addEventListener('change', () => { syncRow(row); updateEstimate(); });
  remove.addEventListener('click', () => {
    const all = rows(), at = all.indexOf(row);
    row.remove();
    fitFactions();
    (rows()[Math.min(at, all.length - 2)]?.querySelector<HTMLElement>('[data-f="name"]') ?? addButton).focus();
  });
  syncRow(row);
  return row;
}

/** Shows the inputs that apply to the row's kind of player. */
function syncRow(row: HTMLFieldSetElement): void {
  const adapter = part<HTMLSelectElement>(row, 'adapter').value as Adapter;
  const wrap = (key: string) => row.querySelector<HTMLElement>(`[data-wrap="${key}"]`)!;
  for (const key of ['model', 'apiKey', 'vision']) wrap(key).hidden = adapter === 'scripted';
  wrap('baseUrl').hidden = adapter !== 'openai';
  const model = part(row, 'model');
  if (adapter === 'anthropic') { model.setAttribute('list', 'known-models'); if (!model.value) model.value = KNOWN_MODELS[1] ?? KNOWN_MODELS[0] ?? ''; }
  else model.removeAttribute('list');
  if (adapter === 'scripted') part(row, 'apiKey').value = ''; // a key that no longer applies is not kept around
}

/** Renumbers the rows and holds their count to what the chosen map has room for. */
function fitFactions(): void {
  const max = maxFactions();
  let dropped = 0;
  for (const extra of rows().slice(Math.max(max, LIMITS.minFactions))) { extra.remove(); dropped++; }
  const all = rows();
  all.forEach((row, i) => {
    row.style.setProperty('--c', cssColour(FACTION_COLOURS[i % FACTION_COLOURS.length]));
    row.querySelector('legend')!.textContent = `Faction ${i + 1}`;
    const remove = row.querySelector<HTMLButtonElement>('button.remove')!;
    remove.textContent = `Remove faction ${i + 1}`;
    remove.hidden = all.length <= LIMITS.minFactions;
  });
  addButton.disabled = all.length >= max;
  const map = chosenMap();
  $('factions-note').textContent = (map ? `${all.length} of up to ${max} factions on ${map.name}.` : '') + (dropped ? ` Removed ${dropped} that did not fit this map.` : '');
  updateEstimate();
}

function addFaction(adapter: Adapter = 'scripted'): HTMLFieldSetElement {
  const used = new Set(rows().map((r) => part(r, 'name').value.trim().toLowerCase()));
  const name = FACTION_COLOUR_NAMES.find((n) => !used.has(n)) ?? `faction-${rows().length + 1}`;
  const row = factionRow(name, adapter);
  rowsBox.append(row);
  return row;
}

// ---- commentary ----

/** Shows the commentator's inputs when a commentary is wanted, and of those the ones that apply. */
function syncCommentary(): void {
  $('commentary-fields').hidden = !commentaryOn.checked;
  $('c-base-url-wrap').hidden = cAdapter.value !== 'openai';
  if (cAdapter.value === 'anthropic') { cModel.setAttribute('list', 'known-models'); if (!cModel.value) cModel.value = KNOWN_MODELS[0] ?? ''; }
  else cModel.removeAttribute('list');
  if (!commentaryOn.checked) cKey.value = ''; // a key that no longer applies is not kept around
}

// ---- reading, checking, sending ----

function readForm(): MatchForm {
  return {
    map: chosenMap()?.name ?? '', seed: seed.value, tickCap: tickCap.value, spendCapUsd: spendCap.value,
    factions: rows().map((row): FactionForm => ({
      name: part(row, 'name').value, adapter: part<HTMLSelectElement>(row, 'adapter').value as Adapter, model: part(row, 'model').value,
      baseUrl: part(row, 'baseUrl').value, apiKey: part(row, 'apiKey').value, vision: part(row, 'vision').checked,
    })),
    commentary: { on: commentaryOn.checked, adapter: cAdapter.value as CommentaryForm['adapter'], model: cModel.value, baseUrl: cBaseUrl.value, apiKey: cKey.value, maxUsd: cMaxUsd.value },
  };
}

function updateEstimate(): void {
  const f = readForm();
  const models = f.factions.filter((x) => x.adapter !== 'scripted').map((x) => x.model.trim() || 'a model not yet named');
  const ticks = /^\d{1,5}$/.test(f.tickCap.trim()) ? Math.min(Number(f.tickCap.trim()), LIMITS.maxTicks) : LIMITS.defaultTicks;
  const lines = estimateNote(ticks, models);
  if (f.commentary?.on) lines.push(`The commentary is paid for with its own key, apart from the match: one session of at most ${LIMITS.commentaryToolCalls} tool calls, which stops once it has cost its spending limit (where its model has a list price).`);
  $('estimate').replaceChildren(...lines.map((line) => h('li', {}, line)));
  spendCap.disabled = models.length === 0;
}

/** The input a field error belongs to, and the paragraph under it that says so. */
function target(field: string): { input: HTMLElement | null; note: HTMLElement | null } {
  const byId = (input: string, note: string) => ({ input: document.getElementById(input), note: document.getElementById(note) });
  if (field === 'map') return { input: form.querySelector<HTMLElement>('input[name="map"]:checked') ?? form.querySelector<HTMLElement>('input[name="map"]'), note: $('map-error') };
  if (field === 'factions') return { input: addButton.disabled ? rows()[0]?.querySelector<HTMLElement>('[data-f="name"]') ?? null : addButton, note: $('factions-error') };
  if (field === 'tickCap') return byId('tick-cap', 'tick-cap-error');
  if (field === 'spendCapUsd') return byId('spend-cap', 'spend-cap-error');
  if (field === 'seed') return byId('seed', 'seed-error');
  const c = /^commentary\.(\w+)$/.exec(field)?.[1];
  if (c) { const id = { model: 'c-model', baseUrl: 'c-base-url', apiKey: 'c-key', maxUsd: 'c-max-usd' }[c]; return byId(id ?? '', `${id}-error`); }
  const m = /^factions\.(\d+)\.(\w+)$/.exec(field), row = m ? rows()[Number(m[1])] : undefined;
  const input = row && m ? row.querySelector<HTMLElement>(`[data-f="${m[2]}"]`) : null;
  return { input, note: input ? document.getElementById(`${input.id}-error`) : null };
}

function showErrors(errors: FieldError[]): void {
  for (const note of form.querySelectorAll<HTMLElement>('p.error')) { note.hidden = true; note.textContent = ''; }
  for (const el of form.querySelectorAll('[aria-invalid]')) el.removeAttribute('aria-invalid');
  errorsList.replaceChildren();
  errorsBox.hidden = errors.length === 0;
  for (const e of errors) {
    const { input, note } = target(e.field);
    if (note && note.hidden) { note.textContent = e.message; note.hidden = false; }
    if (input && e.field !== 'factions') input.setAttribute('aria-invalid', 'true');
    const item = h('li');
    if (input) {
      const link = h('a', { href: `#${input.id}` }, e.message);
      link.addEventListener('click', (ev) => { ev.preventDefault(); input.focus(); });
      item.append(link);
    } else item.append(e.message);
    errorsList.append(item);
  }
  if (errors.length) errorsBox.focus();
}

function clearKeys(): void {
  for (const input of form.querySelectorAll<HTMLInputElement>('input[data-key]')) input.value = '';
}

function showStarted(res: CreateMatchResponse): void {
  // The address is made here from the id, not taken from the answer: the same path, and never somewhere else.
  const href = ROUTES.watch(res.id), token = res.stopToken;
  if (token) saveStopToken(res.id, token);
  const link = $<HTMLAnchorElement>('watch-link');
  link.href = href; link.textContent = new URL(href, location.href).href;
  $<HTMLAnchorElement>('watch-go').href = href;
  $('stop-token').textContent = token;
  for (const el of [$('stop-token').closest('dd')!, $('stop-token').closest('dd')!.previousElementSibling as HTMLElement, $('keep-note')]) el.hidden = !token;
  $('no-token-note').hidden = !!token;
  form.hidden = true;
  const done = $('done');
  done.hidden = false;
  done.focus();
}

form.addEventListener('submit', (ev) => {
  ev.preventDefault();
  if (sending) return;
  const values = readForm();
  const errors = validate(values, maps);
  showErrors(errors);
  if (errors.length) return;
  sending = true; start.disabled = true; progress.textContent = 'Starting the match…';
  createMatch(buildRequest(values)).then((res) => {
    clearKeys();
    showStarted(res);
  }, (e: unknown) => {
    // Keys stay in their fields so a refused request can be corrected and sent again; they are cleared once a match starts.
    showErrors([{ field: '', message: `The match was not started. ${e instanceof Error ? e.message : ''}` }]);
  }).finally(() => { sending = false; start.disabled = false; progress.textContent = ''; });
});

$('copy-token').addEventListener('click', () => {
  const said = $('copied');
  const token = $('stop-token').textContent ?? '';
  (navigator.clipboard ? navigator.clipboard.writeText(token) : Promise.reject(new Error('no clipboard'))).then(
    () => { said.textContent = 'Copied.'; },
    () => { said.textContent = 'Could not copy. Select the token and copy it by hand.'; },
  );
});

for (const a of document.querySelectorAll<HTMLAnchorElement>('a[data-route="new"]')) a.href = ROUTES.newMatch;
for (const a of document.querySelectorAll<HTMLAnchorElement>('a[data-route="gallery"]')) a.href = ROUTES.gallery;
document.body.append(h('datalist', { id: 'known-models' }, ...KNOWN_MODELS.map((m) => h('option', { value: m }))));
mapsBox.addEventListener('change', fitFactions);
addButton.addEventListener('click', () => { const row = addFaction(); fitFactions(); part(row, 'name').focus(); });
form.addEventListener('input', updateEstimate);
commentaryOn.addEventListener('change', () => { syncCommentary(); updateEstimate(); });
cAdapter.addEventListener('change', syncCommentary);
syncCommentary();
addFaction('anthropic'); addFaction('scripted');
fitFactions();
void loadMaps();
