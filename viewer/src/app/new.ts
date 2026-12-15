// The admin's New match page: map, factions, limits, and when. Starts the match at once and shows where to watch, or
// schedules it as a fixture. The page and its API sit behind Cloudflare Access (Zero Trust): it holds no secret.
import './fonts';
import './app.css';
import { FACTION_COLOURS, FACTION_COLOUR_NAMES } from '../../../src/palette';
import { ROUTES, createFixture, createMatch, gatewayMatchCap, listEndpoints, listPlayers, listSuggestions, type Adapter, type CreateMatchResponse, type Suggestion } from './api';
import type { Player } from './players';
import { OTHER, defaultModel, modelGroups, nameFromLabel, pickFor, type ModelGroup } from './model-choice';
import { runAtOf } from './fixtures';
import { $, cssColour, h } from './dom';
import { describeMap, drawPreview, mapFacts, mapPreview, type MapFile, type MapIndex } from './mapdata';
import { RANDOM, RANDOM_BIOMES, RANDOM_STYLES, makeRandomMap, newSeed } from './random-map';
import { estimate, estimateLines, fittingCap } from '../../../src/harness/estimate';
import { KNOWN_MODELS, LIMITS, buildRequest, validate, type FactionForm, type FieldError, type MatchForm } from './request';
import { saveStopToken } from './stop-token';

const form = $<HTMLFormElement>('setup'), mapsBox = $('maps'), rowsBox = $('factions'), addButton = $<HTMLButtonElement>('add-faction');
const tickCap = $<HTMLInputElement>('tick-cap'), spendCap = $<HTMLInputElement>('spend-cap'), seed = $<HTMLInputElement>('seed');
const start = $<HTMLButtonElement>('start'), progress = $('progress'), errorsBox = $('errors'), errorsList = $('errors-list');
const whenNow = $<HTMLInputElement>('when-now'), whenAt = $<HTMLInputElement>('when-at');
const whenText = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const commentaryOn = $<HTMLInputElement>('commentary-on'), cModel = $<HTMLInputElement>('c-model'), cPick = $<HTMLSelectElement>('c-pick'), cMaxUsd = $<HTMLInputElement>('c-max-usd');
const cMinInterest = $<HTMLInputElement>('c-min-interest');
let maps: MapFile[] = [], uid = 0, sending = false, randomMap: MapFile | null = null;

const rows = () => [...rowsBox.querySelectorAll<HTMLFieldSetElement>('fieldset.faction')];
const part = <T extends HTMLElement = HTMLInputElement>(row: HTMLElement, name: string) => row.querySelector<T>(`[data-f="${name}"]`)!;
const chosenMap = (): MapFile | undefined => {
  const value = form.querySelector<HTMLInputElement>('input[name="map"]:checked')?.value;
  return value === RANDOM ? randomMap ?? undefined : maps.find((m) => m.name === value);
};
// A random map that cannot be made yet (a seed being typed) still holds the factions its sites have room for.
const maxFactions = () => chosenMap()?.sites.length ?? (form.querySelector<HTMLInputElement>('input[name="map"]:checked')?.value === RANDOM ? Number(rnd.sides.value) : LIMITS.minFactions);

// ---- map picker ----

function factsOf(map: MapFile): HTMLElement {
  const f = mapFacts(map);
  const n = (v: number) => v.toLocaleString('en-US');
  return h('dl', {},
    h('dt', {}, 'Size'), h('dd', {}, `${f.size} cells`),
    h('dt', {}, 'Factions'), h('dd', {}, `up to ${f.players}`),
    f.baseDistance !== null && h('dt', {}, 'Nearest bases'), f.baseDistance !== null && h('dd', {}, `${f.baseDistance} cells apart`),
    h('dt', {}, 'Ore'), h('dd', {}, `${n(f.ore)} in ${f.oreDeposits} deposits`),
    h('dt', {}, 'Crystal'), h('dd', {}, `${n(f.crystal)} in ${f.crystalDeposits} deposits`),
  );
}

function previewOf(map: MapFile): HTMLCanvasElement {
  const canvas = h('canvas', { role: 'img', 'aria-label': describeMap(map) });
  drawPreview(canvas, mapPreview(map));
  return canvas;
}

function mapCard(map: MapFile, checked: boolean): HTMLElement {
  return h('label', { class: 'map' },
    h('input', { type: 'radio', name: 'map', value: map.name, checked, 'aria-describedby': 'map-error' }),
    h('b', {}, map.name),
    h('span', { class: 'pic' }, previewOf(map)),
    factsOf(map),
  );
}

// A random map: made here from its options as the server will make it, so its picture and facts show before it starts.
const rnd = {
  sides: h('select', { id: 'r-sides', 'aria-label': 'Random map: sites' }, ...[2, 3, 4].map((n) => h('option', { value: String(n) }, `${n} sites`))),
  style: h('select', { id: 'r-style', 'aria-label': 'Random map: style' }, h('option', { value: '' }, 'Any style'), ...RANDOM_STYLES.map((x) => h('option', { value: x }, x))),
  biome: h('select', { id: 'r-biome', 'aria-label': 'Random map: biome' }, h('option', { value: '' }, 'Any biome'), ...RANDOM_BIOMES.map((x) => h('option', { value: x }, x))),
  seed: h('input', { type: 'text', inputmode: 'numeric', id: 'r-seed', maxlength: 9, 'aria-label': 'Random map: seed', value: newSeed() }),
  reroll: h('button', { type: 'button', class: 'small', id: 'r-new' }, 'New seed'),
  name: h('b', { id: 'r-name' }, 'Random'),
  pic: h('span', { class: 'pic' }),
  facts: h('div', { id: 'r-facts' }),
};
let remakeTimer = 0;
function remakeRandom(): void {
  const sides = Number(rnd.sides.value);
  const made = makeRandomMap({ sides, style: rnd.style.value, biome: rnd.biome.value, seed: rnd.seed.value });
  randomMap = typeof made === 'string' ? null : made;
  rnd.name.textContent = randomMap ? randomMap.name : 'Random';
  rnd.pic.replaceChildren(randomMap ? previewOf(randomMap) : h('span', { class: 'note' }, made as string));
  rnd.facts.replaceChildren(randomMap ? factsOf(randomMap) : '');
  fitFactions();
}
function randomCard(): HTMLElement {
  const radio = h('input', { type: 'radio', name: 'map', value: RANDOM, 'aria-describedby': 'map-error', 'aria-label': 'Random map' });
  const card = h('label', { class: 'map random' }, radio, rnd.name, rnd.pic,
    h('div', { class: 'rnd' }, rnd.sides, rnd.style, rnd.biome, h('div', { class: 'seed' }, rnd.seed, rnd.reroll)), rnd.facts);
  const changed = () => { radio.checked = true; clearTimeout(remakeTimer); remakeTimer = window.setTimeout(remakeRandom, 150); };
  for (const el of [rnd.sides, rnd.style, rnd.biome]) el.addEventListener('change', changed);
  // A mirror map is a half or quarter turn: no three-site one.
  rnd.sides.addEventListener('change', () => { for (const o of rnd.style.options) o.disabled = o.value === 'mirror' && rnd.sides.value === '3'; });
  rnd.seed.addEventListener('input', changed);
  // The button sits in the card's label: its click must not land on the radio as well.
  rnd.reroll.addEventListener('click', (e) => { e.preventDefault(); rnd.seed.value = newSeed(); clearTimeout(remakeTimer); radio.checked = true; remakeRandom(); });
  // Made again if chosen after a seed that would not do.
  radio.addEventListener('change', () => { if (radio.checked && !randomMap) remakeRandom(); });
  return card;
}

async function loadMaps(): Promise<void> {
  mapsBox.replaceChildren(h('p', { class: 'note' }, 'Loading maps…'));
  start.disabled = true;
  try {
    const res = await fetch('/maps/index.json');
    if (!res.ok) throw new Error(String(res.status));
    const index = await res.json() as MapIndex;
    if (!Array.isArray(index.maps) || !index.maps.length) throw new Error('empty');
    maps = index.maps;
    // Random maps are the standard (Nick, 2026-12-14): a fresh one is chosen to start with; the fixed maps follow.
    const random = randomCard();
    mapsBox.replaceChildren(random, ...maps.map((m) => mapCard(m, false)));
    random.querySelector<HTMLInputElement>('input[name="map"]')!.checked = true;
    remakeRandom();
    start.disabled = false;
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
    h('option', { value: 'scripted' }, 'Scripted bot (no model)'),
    h('option', { value: 'devbox' }, 'A model, in its own dev box'));
  select.value = adapter;
  const vision = h('input', { type: 'checkbox', id: `${id}-vision`, 'data-f': 'vision', 'aria-describedby': `${id}-vision-hint` });
  const remove = h('button', { type: 'button', class: 'small remove' }, 'Remove');
  const row = h('fieldset', { class: 'faction' }, h('legend', {}),
    h('div', { class: 'grid' },
      field('Name', 'name', h('input', { type: 'text', value: name, maxlength: LIMITS.nameChars, required: true, autocomplete: 'off' })),
      field('Played by', 'adapter', select),
      modelField(id),
      h('div', { class: 'field', 'data-wrap': 'vision', hidden: true }, vision),
    ), remove);
  select.addEventListener('change', () => { syncRow(row); updateEstimate(); });
  // Named after its model until the admin types a name of their own.
  row.dataset.colour = name;
  part(row, 'name').addEventListener('input', () => { row.dataset.named = 'typed'; });
  remove.addEventListener('click', () => {
    const all = rows(), at = all.indexOf(row);
    row.remove();
    fitFactions();
    (rows()[Math.min(at, all.length - 2)]?.querySelector<HTMLElement>('[data-f="name"]') ?? addButton).focus();
  });
  syncRow(row);
  return row;
}

/** A faction's model: a pulldown of the listed models, and the id typed in when "Other" is picked. The typed field
 *  (data-f="model") always holds the model the form sends. */
function modelField(id: string): HTMLElement {
  const pick = h('select', { id: `${id}-pick`, 'data-f': 'pick', 'aria-describedby': `${id}-model-hint ${id}-model-error` });
  const typed = h('input', { type: 'text', id: `${id}-model`, 'data-f': 'model', maxlength: LIMITS.modelChars, autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', 'aria-label': 'Model id', list: 'known-models', placeholder: 'vendor/model', 'aria-describedby': `${id}-model-hint ${id}-model-error` });
  pick.addEventListener('change', () => { if (pick.value !== OTHER) typed.value = pick.value; typed.hidden = pick.value !== OTHER; if (!typed.hidden) typed.focus(); nameRow(pick.closest('fieldset.faction')!); updateEstimate(); });
  typed.addEventListener('change', () => nameRow(typed.closest('fieldset.faction')!));
  return h('div', { class: 'field', 'data-wrap': 'model' }, h('label', { for: pick.id }, 'Model'), pick, typed,
    h('p', { class: 'hint', id: `${id}-model-hint` }, 'It plays from its own repository and dev box, kept between matches. Add models on the Models page.'),
    h('p', { class: 'error', id: `${id}-model-error`, hidden: true }));
}

/** Fills a model pulldown with the groups, keeping the model it shows. */
function fillPick(pick: HTMLSelectElement, typed: HTMLInputElement, groups: ModelGroup[]): void {
  pick.replaceChildren(
    ...groups.map((g) => h('optgroup', { label: g.label }, ...g.options.map((o) => h('option', { value: o.value }, o.label)))),
    h('option', { value: OTHER }, 'Other: type its id'));
  pick.value = pickFor(typed.value.trim(), groups);
  typed.hidden = pick.value !== OTHER;
}

/** Shows the inputs that apply to the row's kind of player. */
function syncRow(row: HTMLFieldSetElement): void {
  const adapter = part<HTMLSelectElement>(row, 'adapter').value as Adapter;
  const wrap = (key: string) => row.querySelector<HTMLElement>(`[data-wrap="${key}"]`)!;
  wrap('model').hidden = adapter === 'scripted';
  const model = part(row, 'model');
  if (adapter === 'devbox' && !model.value) model.value = defaultModel(factionGroups, ['anthropic/claude-sonnet-5.5', ...KNOWN_MODELS]);
  fillPick(part<HTMLSelectElement>(row, 'pick'), model, factionGroups);
  nameRow(row);
}

/** A row the admin has not named takes its model's name, or its colour when no model plays it. */
function nameRow(row: HTMLElement): void {
  if (row.dataset.named === 'typed') return;
  const model = part<HTMLSelectElement>(row, 'adapter').value === 'scripted' ? '' : part(row, 'model').value.trim();
  const label = nameFromLabel(players?.find((p) => p.model === model)?.label, LIMITS.nameChars);
  const taken = new Set(rows().filter((r) => r !== row).map((r) => part(r, 'name').value.trim().toLowerCase()));
  part(row, 'name').value = label && !taken.has(label.toLowerCase()) ? label : row.dataset.colour ?? part(row, 'name').value;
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
  // A side named after its model still holds its colour's name, for when it goes back to a colour.
  const used = new Set(rows().flatMap((r) => [part(r, 'name').value.trim().toLowerCase(), r.dataset.colour ?? '']));
  const name = FACTION_COLOUR_NAMES.find((n) => !used.has(n)) ?? `faction-${rows().length + 1}`;
  const row = factionRow(name, adapter);
  rowsBox.append(row);
  return row;
}

// ---- commentary ----

/** Shows the commentator's inputs when a commentary is wanted. */
function syncCommentary(): void {
  $('commentary-fields').hidden = !commentaryOn.checked;
  if (commentaryOn.checked && !cModel.value) cModel.value = defaultModel(commentatorGroups, KNOWN_MODELS);
  fillPick(cPick, cModel, commentatorGroups);
}

// ---- the models offered ----

let factionGroups = modelGroups(null, KNOWN_MODELS, null), commentatorGroups = modelGroups(null, KNOWN_MODELS, null, { commentator: true });
let players: Player[] | null = null;
/** The models listed on the Models page, once they come; until then (or if they cannot be read) the known catalogue ones. */
async function loadModels(): Promise<void> {
  const [listed, endpoints] = await Promise.all([listPlayers().catch(() => null), listEndpoints().catch(() => null)]);
  if (!listed?.length) return;
  players = listed;
  void loadSuggestions(players);
  factionGroups = modelGroups(players, KNOWN_MODELS, endpoints);
  commentatorGroups = modelGroups(players, KNOWN_MODELS, endpoints, { commentator: true });
  for (const row of rows()) syncRow(row);
  syncCommentary();
}

// ---- suggestions: pairs worth a match next, from their skill and whether they have met ----

/** Two factions, one model each: what "Use" does with a suggestion. The map and limits stay as they are. */
function useSuggestion(s: Suggestion): void {
  while (rows().length > 2) rows().at(-1)!.remove();
  while (rows().length < 2) addFaction();
  [s.a, s.b].forEach((model, i) => {
    const row = rows()[i];
    part<HTMLSelectElement>(row, 'adapter').value = 'devbox';
    part(row, 'model').value = model;
    syncRow(row);
  });
  fitFactions();
  updateEstimate();
  rows()[0].scrollIntoView({ block: 'start' });
  part<HTMLSelectElement>(rows()[0], 'pick').focus({ preventScroll: true });
}

async function loadSuggestions(players: Player[]): Promise<void> {
  let list: Suggestion[];
  try { list = await listSuggestions(); } catch { return; }
  const name = (m: string) => players.find((p) => p.model === m)?.label ?? m;
  $('suggestions').replaceChildren(...list.map((s) => {
    const title = `${name(s.a)} v ${name(s.b)}`;
    const use = h('button', { type: 'button', class: 'small', 'aria-label': `Use ${title}` }, 'Use');
    use.addEventListener('click', () => useSuggestion(s));
    const num = (i: 0 | 1) => `${s.rated[i] ? 'rated' : 'form'} ${s.shown[i]}`;
    return h('li', {}, h('b', {}, title), h('span', { class: 'sub' }, `${num(0)} v ${num(1)}`), h('span', { class: 'sub' }, s.reasons.join(' · ')), use);
  }));
  $('suggest').hidden = list.length === 0;
}

// ---- reading, checking, sending ----

function readForm(): MatchForm {
  return {
    map: chosenMap()?.name ?? '', seed: seed.value, tickCap: tickCap.value, spendCapUsd: spendCap.value,
    factions: rows().map((row): FactionForm => ({
      name: part(row, 'name').value, adapter: part<HTMLSelectElement>(row, 'adapter').value as Adapter, model: part(row, 'model').value,
      vision: part(row, 'vision').checked,
    })),
    commentary: { on: commentaryOn.checked, model: cModel.value, maxUsd: cMaxUsd.value, minInterest: cMinInterest.value },
  };
}

// ---- the gateway's own cap ----

/** The AI Gateway's spend cap per match, once read: the form's spend cap is held to it. */
let gatewayCap: number | null = null;
/** Whether the admin has typed a spend cap: until then it follows the factions' models (fittingCap). */
let spendTyped = false;
async function loadGatewayCap(): Promise<void> {
  try { gatewayCap = await gatewayMatchCap(); } catch { gatewayCap = null; }
  if (gatewayCap === null) return;
  if (Number(spendCap.value.trim()) > gatewayCap) spendCap.value = String(gatewayCap);
  $('spend-cap-hint').textContent = `${SPEND_HINT} At most ${gatewayCap}: the AI Gateway refuses a match's model calls past that.`;
  updateEstimate();
}
const SPEND_HINT = "All factions together, at list prices. Filled in so that every side can spend its whole token budget: a normal match ends on the budget, not on this cap.";

function updateEstimate(): void {
  const f = readForm();
  const models = f.factions.filter((x) => x.adapter !== 'scripted').map((x) => x.model.trim()).filter((m) => m);
  const amount = (t: string | undefined) => (t !== undefined && /^\d{1,4}(\.\d{1,2})?$/.test(t.trim()) ? Number(t.trim()) : undefined);
  // A cap of $5 would stop two frontier sides long before their token budgets: it follows the models until typed.
  if (!spendTyped) spendCap.value = f.spendCapUsd = String(fittingCap(models, LIMITS.defaultSpendUsd, Math.min(LIMITS.maxSpendUsd, gatewayCap ?? Infinity)));
  const cap = amount(f.spendCapUsd), cUsd = amount(f.commentary?.maxUsd) ?? LIMITS.commentaryUsd;
  const e = estimate({ models, ...(cap !== undefined ? { spendCapUsd: cap } : {}), commentary: f.commentary?.on && f.commentary.model.trim() ? { model: f.commentary.model.trim(), maxUsd: cUsd } : null });
  $('estimate').replaceChildren(...estimateLines(e).map((line) => h('li', {}, line)));
  spendCap.disabled = f.factions.every((x) => x.adapter === 'scripted');
}

/** The input a field error belongs to, and the paragraph under it that says so. */
function target(field: string): { input: HTMLElement | null; note: HTMLElement | null } {
  const byId = (input: string, note: string) => ({ input: document.getElementById(input), note: document.getElementById(note) });
  if (field === 'map') return { input: form.querySelector<HTMLElement>('input[name="map"]:checked') ?? form.querySelector<HTMLElement>('input[name="map"]'), note: $('map-error') };
  if (field === 'factions') return { input: addButton.disabled ? rows()[0]?.querySelector<HTMLElement>('[data-f="name"]') ?? null : addButton, note: $('factions-error') };
  if (field === 'tickCap') return byId('tick-cap', 'tick-cap-error');
  if (field === 'spendCapUsd') return byId('spend-cap', 'spend-cap-error');
  if (field === 'seed') return byId('seed', 'seed-error');
  if (field === 'when') return byId('when-at', 'when-at-error');
  const c = /^commentary\.(\w+)$/.exec(field)?.[1];
  if (c) { const id = { model: 'c-model', maxUsd: 'c-max-usd' }[c]; const t = byId(id ?? '', `${id}-error`); return c === 'model' && cModel.hidden ? { ...t, input: cPick } : t; }
  const m = /^factions\.(\d+)\.(\w+)$/.exec(field), row = m ? rows()[Number(m[1])] : undefined;
  let input = row && m ? row.querySelector<HTMLElement>(`[data-f="${m[2]}"]`) : null;
  // A model picked from the pulldown: its error is shown, and focus goes, there.
  if (row && input?.hidden && m?.[2] === 'model') return { input: row.querySelector<HTMLElement>('[data-f="pick"]'), note: document.getElementById(`${input.id}-error`) };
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

function showScheduled(runAt: number): void {
  $('scheduled-text').textContent = `It starts ${whenText.format(runAt)}.`;
  form.hidden = true;
  const done = $('scheduled');
  done.hidden = false;
  done.focus();
}

/** Start now or schedule: the time field and the button follow the choice. */
function syncWhen(): void {
  $('when-fields').hidden = whenNow.checked;
  start.textContent = whenNow.checked ? 'Start the match' : 'Schedule the match';
}

form.addEventListener('submit', (ev) => {
  ev.preventDefault();
  if (sending) return;
  const values = readForm();
  const errors = validate(values, randomMap ? [...maps, randomMap] : maps, gatewayCap === null ? {} : { maxSpendUsd: gatewayCap });
  const when = whenNow.checked ? null : runAtOf(whenAt.value, Date.now());
  if (when && 'error' in when) errors.push({ field: 'when', message: when.error });
  showErrors(errors);
  if (errors.length) return;
  sending = true; start.disabled = true; progress.textContent = when ? 'Scheduling the match…' : 'Starting the match…';
  const request = buildRequest(values);
  const sent = when && 'runAt' in when
    ? createFixture({ runAt: when.runAt, match: request }).then((f) => showScheduled(f.runAt))
    : createMatch(request, undefined, true).then(showStarted);
  sent.catch((e: unknown) => {
    showErrors([{ field: '', message: `The match was not ${when ? 'scheduled' : 'started'}. ${e instanceof Error ? e.message : ''}` }]);
  }).finally(() => { sending = false; start.disabled = false; progress.textContent = ''; });
});

for (const input of [whenNow, $<HTMLInputElement>('when-later')]) input.addEventListener('change', () => { syncWhen(); if (!whenNow.checked) whenAt.focus(); });
syncWhen();

$('copy-token').addEventListener('click', () => {
  const said = $('copied');
  const token = $('stop-token').textContent ?? '';
  (navigator.clipboard ? navigator.clipboard.writeText(token) : Promise.reject(new Error('no clipboard'))).then(
    () => { said.textContent = 'Copied.'; },
    () => { said.textContent = 'Could not copy. Select the token and copy it by hand.'; },
  );
});

for (const a of document.querySelectorAll<HTMLAnchorElement>('a[data-route="gallery"]')) a.href = ROUTES.gallery;
document.body.append(h('datalist', { id: 'known-models' }, ...KNOWN_MODELS.map((m) => h('option', { value: m }))));
mapsBox.addEventListener('change', fitFactions);
addButton.addEventListener('click', () => { const row = addFaction(); fitFactions(); part(row, 'name').focus(); });
form.addEventListener('input', updateEstimate);
spendCap.addEventListener('input', () => { spendTyped = true; });
$('spend-cap-hint').textContent = `${SPEND_HINT} At most ${LIMITS.maxSpendUsd}.`;
commentaryOn.addEventListener('change', () => { syncCommentary(); updateEstimate(); });
/** The threshold slider's reading: "Always" at 0, else the score it needs. */
const thresholdText = (v: number): string => (v > 0 ? `Score ${v} or more` : 'Always');
cMinInterest.addEventListener('input', () => { $('c-min-interest-value').textContent = thresholdText(Number(cMinInterest.value)); });
syncCommentary();
addFaction('devbox'); addFaction('scripted');
cPick.addEventListener('change', () => { if (cPick.value !== OTHER) cModel.value = cPick.value; cModel.hidden = cPick.value !== OTHER; if (!cModel.hidden) cModel.focus(); updateEstimate(); });
fitFactions();
void loadMaps();
void loadModels();
void loadGatewayCap();
// The game's own setting, so a match left as it is plays as long as the rules say.
if (!tickCap.value) tickCap.value = String(LIMITS.defaultTicks);
