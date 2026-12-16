// The admin's New match page: a few random maps to pick from, the models that play, when Opus writes a commentary,
// what it all may cost, the limits, and when. Starts the match at once and shows where to watch, or schedules it as a
// fixture. The page and its API sit behind Cloudflare Access (Zero Trust): it holds no secret.
import './fonts';
import './app.css';
import { FACTION_COLOURS, FACTION_COLOUR_NAMES } from '../../../src/palette';
import { ROUTES, createFixture, createMatch, gatewayMatchCap, listEndpoints, listPlayers, listSuggestions, type CreateMatchResponse, type Suggestion } from './api';
import type { Player } from './players';
import { OTHER, defaultModel, modelGroups, pickFor, type ModelGroup } from './model-choice';
import { runAtOf } from './fixtures';
import { $, cssColour, h } from './dom';
import { describeMap, drawPreview, mapFacts, mapPreview, type MapFile } from './mapdata';
import { newSeed, type RandomPick } from './random-map';
import type { MapAnswer, MapAsk } from './map-worker';
import { dollars, estimate, estimateTotal, fittingCap, range, type Estimate } from '../../../src/harness/estimate';
import { COMMENTARY_STOPS, COMMENTATOR_MODEL, KNOWN_MODELS, LIMITS, buildRequest, commentaryAt, sideName, validate, type FactionForm, type FieldError, type MatchForm } from './request';
import { saveStopToken } from './stop-token';

/** How many random maps are offered at once (Nick, 2026-12-15: several, with one button to roll them all again). */
const MAP_CHOICES = 4;
/** The most sides a match can have: a random map has at most four sites. */
const MAX_SIDES = 4;

const form = $<HTMLFormElement>('setup'), mapsBox = $('maps'), rowsBox = $('factions'), addButton = $<HTMLButtonElement>('add-faction');
const tickCap = $<HTMLInputElement>('tick-cap'), spendCap = $<HTMLInputElement>('spend-cap'), seed = $<HTMLInputElement>('seed');
const start = $<HTMLButtonElement>('start'), progress = $('progress'), errorsBox = $('errors'), errorsList = $('errors-list');
const whenNow = $<HTMLInputElement>('when-now'), whenAt = $<HTMLInputElement>('when-at');
const tier = $<HTMLInputElement>('c-tier');
const whenText = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
let uid = 0, sending = false;

const rows = () => [...rowsBox.querySelectorAll<HTMLFieldSetElement>('fieldset.faction')];
const part = <T extends HTMLElement = HTMLInputElement>(row: HTMLElement, name: string) => row.querySelector<T>(`[data-f="${name}"]`)!;

// ---- the maps: a few random ones, one site for each side, made off the page's thread ----

/** The maps on offer, in their cards' order: null while being made. */
let offered: (MapFile | null)[] = [];
let worker: Worker | null = null, made = 0, mapSides = 0;

function previewOf(map: MapFile): HTMLCanvasElement {
  const canvas = h('canvas', { role: 'img', 'aria-label': describeMap(map) });
  drawPreview(canvas, mapPreview(map));
  return canvas;
}

function factsOf(map: MapFile): HTMLElement {
  const f = mapFacts(map), n = (v: number) => v.toLocaleString('en-US');
  return h('dl', {},
    h('dt', {}, 'Size'), h('dd', {}, `${f.size} cells`),
    f.baseDistance !== null && h('dt', {}, 'Nearest bases'), f.baseDistance !== null && h('dd', {}, `${f.baseDistance} cells apart`),
    h('dt', {}, 'Ore'), h('dd', {}, `${n(f.ore)} in ${f.oreDeposits} deposits`),
    h('dt', {}, 'Crystal'), h('dd', {}, `${n(f.crystal)} in ${f.crystalDeposits} deposits`),
  );
}

const chosenIndex = (): number => Number(form.querySelector<HTMLInputElement>('input[name="map"]:checked')?.value ?? -1);
const chosenMap = (): MapFile | undefined => offered[chosenIndex()] ?? undefined;

/** Card `i` as it stands: being made, made, or why it could not be. */
function fillCard(i: number, map: MapFile | string | null): void {
  const card = mapsBox.children[i] as HTMLElement | undefined;
  if (!card) return;
  const radio = card.querySelector<HTMLInputElement>('input')!;
  card.querySelector('b')!.textContent = typeof map === 'object' && map ? map.name : `Map ${i + 1}`;
  card.querySelector('.pic')!.replaceChildren(map === null ? h('span', { class: 'note' }, 'Making the map…') : typeof map === 'string' ? h('span', { class: 'note' }, map) : previewOf(map));
  card.querySelector('.facts')!.replaceChildren(map && typeof map === 'object' ? factsOf(map) : '');
  radio.setAttribute('aria-label', map && typeof map === 'object' ? map.name : `Map ${i + 1}, ${map === null ? 'being made' : 'not made'}`);
}

/** A fresh set of maps with a site for each side, the first chosen. Any set still being made is dropped. */
function rollMaps(): void {
  worker?.terminate();
  const sides = Math.max(LIMITS.minFactions, Math.min(MAX_SIDES, rows().length)), keep = Math.max(0, chosenIndex());
  offered = Array.from({ length: MAP_CHOICES }, () => null);
  mapsBox.replaceChildren(...offered.map((_, i) => h('label', { class: 'map' },
    h('input', { type: 'radio', name: 'map', value: String(i), checked: i === keep, 'aria-describedby': 'map-error' }),
    h('b', {}), h('span', { class: 'pic' }), h('div', { class: 'facts' }))));
  offered.forEach((_, i) => fillCard(i, null));
  const round = ++made;
  worker = new Worker(new URL('./map-worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e: MessageEvent<MapAnswer>) => {
    if (round !== made) return;
    const { n, map } = e.data;
    offered[n] = typeof map === 'string' ? null : map;
    fillCard(n, map);
    $('maps-hint').textContent = `${offered.filter(Boolean).length} random maps with ${sides} sites, one for each side. Pick one, or roll a fresh set.`;
  };
  for (let n = 0; n < MAP_CHOICES; n++) {
    const pick: RandomPick = { sides, style: '', biome: '', seed: newSeed() };
    worker.postMessage({ n, pick } satisfies MapAsk);
  }
}

// ---- the sides: one model each ----

function sideRow(model: string): HTMLFieldSetElement {
  const id = `f${++uid}`;
  const pick = h('select', { id: `${id}-pick`, 'data-f': 'pick', 'aria-describedby': `${id}-model-error` });
  const typed = h('input', { type: 'text', id: `${id}-model`, 'data-f': 'model', value: model, maxlength: LIMITS.modelChars, autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', 'aria-label': 'Model id', list: 'known-models', placeholder: 'vendor/model', 'aria-describedby': `${id}-model-error` });
  const remove = h('button', { type: 'button', class: 'small remove' }, 'Remove');
  const row = h('fieldset', { class: 'faction' }, h('legend', {}),
    h('div', { class: 'side' }, h('label', { for: pick.id, class: 'sr' }, 'Model'), pick, typed, remove),
    h('p', { class: 'error', id: `${id}-model-error`, hidden: true }));
  pick.addEventListener('change', () => { if (pick.value !== OTHER) typed.value = pick.value; typed.hidden = pick.value !== OTHER; if (!typed.hidden) typed.focus(); updateEstimate(); });
  remove.addEventListener('click', () => {
    const all = rows(), at = all.indexOf(row);
    row.remove();
    sidesChanged();
    (rows()[Math.min(at, all.length - 2)]?.querySelector<HTMLElement>('[data-f="pick"]') ?? addButton).focus();
  });
  fillPick(pick, typed, groups);
  return row;
}

/** Fills a model pulldown with the groups, keeping the model it shows. */
function fillPick(pick: HTMLSelectElement, typed: HTMLInputElement, offeredGroups: ModelGroup[]): void {
  pick.replaceChildren(
    ...offeredGroups.map((g) => h('optgroup', { label: g.label }, ...g.options.map((o) => h('option', { value: o.value }, o.label)))),
    h('option', { value: OTHER }, 'Other: type its id'));
  pick.value = pickFor(typed.value.trim(), offeredGroups);
  typed.hidden = pick.value !== OTHER;
}

/** A model for a new side: the first offered that no side plays yet. */
function freshModel(): string {
  const used = new Set(rows().map((r) => part(r, 'model').value.trim()));
  const all = groups.flatMap((g) => g.options.map((o) => o.value));
  return [defaultModel(groups, ['anthropic/claude-sonnet-5.5', ...KNOWN_MODELS]), ...all, ...KNOWN_MODELS].find((m) => m && !used.has(m)) ?? '';
}

function addSide(model = freshModel()): HTMLFieldSetElement {
  const row = sideRow(model);
  rowsBox.append(row);
  return row;
}

/** Renumbers the sides, and makes maps again when their number changed. */
function sidesChanged(): void {
  const all = rows();
  all.forEach((row, i) => {
    row.style.setProperty('--c', cssColour(FACTION_COLOURS[i % FACTION_COLOURS.length]));
    row.querySelector('legend')!.textContent = `Side ${i + 1}`;
    const remove = row.querySelector<HTMLButtonElement>('button.remove')!;
    remove.setAttribute('aria-label', `Remove side ${i + 1}`);
    remove.hidden = all.length <= LIMITS.minFactions;
  });
  addButton.disabled = all.length >= MAX_SIDES;
  $('factions-note').textContent = `${all.length} sides, up to ${MAX_SIDES}.`;
  // The maps have a site for each side: a side more or fewer, and they are made again.
  if (mapSides !== all.length) { mapSides = all.length; rollMaps(); }
  updateEstimate();
}

// ---- the models offered ----

let groups = modelGroups(null, KNOWN_MODELS, null);
let players: Player[] | null = null;
const labelOf = (model: string): string | undefined => players?.find((p) => p.model === model)?.label;

/** The models listed on the Models page, once they come; until then (or if they cannot be read) the known catalogue ones. */
async function loadModels(): Promise<void> {
  const [listed, endpoints] = await Promise.all([listPlayers().catch(() => null), listEndpoints().catch(() => null)]);
  if (!listed?.length) return;
  players = listed;
  void loadSuggestions(players);
  groups = modelGroups(players, KNOWN_MODELS, endpoints);
  for (const row of rows()) fillPick(part<HTMLSelectElement>(row, 'pick'), part(row, 'model'), groups);
  updateEstimate();
}

// ---- suggestions: pairs worth a match next, from their skill and whether they have met ----

function useSuggestion(s: Suggestion): void {
  while (rows().length > 2) rows().at(-1)!.remove();
  while (rows().length < 2) addSide();
  [s.a, s.b].forEach((model, i) => {
    const row = rows()[i];
    part(row, 'model').value = model;
    fillPick(part<HTMLSelectElement>(row, 'pick'), part(row, 'model'), groups);
  });
  sidesChanged();
  rows()[0].scrollIntoView({ block: 'start' });
  part<HTMLSelectElement>(rows()[0], 'pick').focus({ preventScroll: true });
}

async function loadSuggestions(listed: Player[]): Promise<void> {
  let list: Suggestion[];
  try { list = await listSuggestions(); } catch { return; }
  const name = (m: string) => listed.find((p) => p.model === m)?.label ?? m;
  $('suggestions').replaceChildren(...list.map((s) => {
    const title = `${name(s.a)} v ${name(s.b)}`;
    const use = h('button', { type: 'button', class: 'small', 'aria-label': `Use ${title}` }, 'Use');
    use.addEventListener('click', () => useSuggestion(s));
    const num = (i: 0 | 1) => `${s.rated[i] ? 'rated' : 'form'} ${s.shown[i]}`;
    return h('li', {}, h('b', {}, title), h('span', { class: 'sub' }, `${num(0)} v ${num(1)}`), h('span', { class: 'sub' }, s.reasons.join(' · ')), use);
  }));
  // Once the match is sent the form is gone, and its suggestions go with it, even if they arrive late.
  $('suggest').hidden = list.length === 0 || form.hidden;
}

// ---- reading ----

function readForm(): MatchForm {
  const taken = new Set<string>();
  const factions = rows().map((row, i): FactionForm => {
    const model = part(row, 'model').value;
    const colour = FACTION_COLOUR_NAMES[i % FACTION_COLOUR_NAMES.length];
    // Named after its model: two sides can't share a model, but two labels could still clash.
    let name = sideName(model.trim(), labelOf(model.trim()), colour);
    if (taken.has(name.toLowerCase())) name = colour;
    taken.add(name.toLowerCase());
    return { name, adapter: 'devbox', model, vision: false };
  });
  return { map: chosenMap()?.name ?? '', seed: seed.value, tickCap: tickCap.value, spendCapUsd: spendCap.value, factions, commentary: commentaryAt(Number(tier.value)) };
}

// ---- the gateway's own cap ----

/** The AI Gateway's spend cap per match, once read: the form's spend cap is held to it. */
let gatewayCap: number | null = null;
/** Whether the admin has typed a spend cap: until then it follows the sides' models (fittingCap). */
let spendTyped = false;
async function loadGatewayCap(): Promise<void> {
  try { gatewayCap = await gatewayMatchCap(); } catch { gatewayCap = null; }
  if (gatewayCap === null) return;
  if (Number(spendCap.value.trim()) > gatewayCap) spendCap.value = String(gatewayCap);
  $('spend-cap-hint').textContent = `${SPEND_HINT} At most ${gatewayCap}: the AI Gateway refuses a match's model calls past that.`;
  updateEstimate();
}
const SPEND_HINT = 'All sides together, at list prices. Filled in so that every side can spend its whole token budget: a normal match ends on the budget, not on this cap.';

// ---- the cost ----

const cells = (label: string | HTMLElement, likely: string, most: string, head = false): HTMLTableRowElement =>
  h('tr', {}, h(head ? 'th' : 'td', head ? { scope: 'row' } : {}, label), h('td', { class: 'num' }, likely), h('td', { class: 'num' }, most));

/** The cost table, its notes, and the total by the Start button. */
function showCost(e: Estimate, stopText: string): void {
  const body: HTMLTableRowElement[] = [];
  for (const s of e.sides) {
    const who = h('span', {}, labelOf(s.model) ?? s.model);
    body.push(cells(who, s.likely ? range(s.likely) : 'no list price', s.most !== null ? dollars(s.most) : '–', true));
  }
  if (e.match?.capped) body.push(cells('Held to the spend cap', '', dollars(e.match.most), true));
  const c = e.commentary;
  body.push(cells(h('span', {}, 'Commentary by Opus', h('small', {}, stopText)), c?.likely ? range(c.likely) : 'none', c?.most ? dollars(c.most) : '–', true));
  $('cost-rows').replaceChildren(...body);
  const total = estimateTotal(e);
  $('cost-total-row').replaceChildren(total ? cells('Total', range(total.likely), dollars(total.most), true) : '');
  const notes: string[] = [];
  if (e.setup) notes.push(`A model's first match also has a setup turn: likely ${range(e.setup.likely)} more for ${e.sides.length > 1 ? 'all of them' : 'it'}, at most about ${dollars(e.setup.most)}.`);
  if (e.match?.capped) notes.push('The spend cap stops the match before every side has spent its token budget (the last wake-up can take it a little over).');
  if (e.unpriced.length) notes.push(`No list price is built in for ${e.unpriced.join(', ')}, so its spend is not counted here or towards the spend cap.`);
  if (c && COMMENTARY_STOPS[Number(tier.value)]?.minInterest) notes.push("The commentary's cost counts only if the match reaches its tier.");
  notes.push('Likely figures come from the matches and commentaries played so far, at list prices.');
  $('estimate').replaceChildren(...notes.map((line) => h('li', {}, line)));
  $('cost-total').replaceChildren(...(total
    ? [h('span', { class: 'kicker' }, 'Estimated cost'), h('b', {}, range(total.likely)), h('span', { class: 'note' }, `at most about ${dollars(total.most)}`)]
    : [h('span', { class: 'kicker' }, 'Estimated cost'), h('b', {}, 'unknown'), h('span', { class: 'note' }, 'no list price for these models')]));
}

function updateEstimate(): void {
  const f = readForm();
  const models = f.factions.map((x) => x.model.trim()).filter((m) => m);
  const amount = (t: string) => (/^\d{1,4}(\.\d{1,2})?$/.test(t.trim()) ? Number(t.trim()) : undefined);
  // A cap of $5 would stop two frontier sides long before their token budgets: it follows the models until typed.
  if (!spendTyped) spendCap.value = f.spendCapUsd = String(fittingCap(models, LIMITS.defaultSpendUsd, Math.min(LIMITS.maxSpendUsd, gatewayCap ?? Infinity)));
  const cap = amount(f.spendCapUsd), stop = COMMENTARY_STOPS[Number(tier.value)];
  const e = estimate({ models, ...(cap !== undefined ? { spendCapUsd: cap } : {}), commentary: f.commentary?.on ? { model: COMMENTATOR_MODEL, maxUsd: LIMITS.commentaryUsd } : null });
  $('c-tier-value').textContent = `${stop.label}: ${stop.text}`;
  tier.setAttribute('aria-valuetext', stop.label);
  showCost(e, stop.on && stop.minInterest ? ` (if ${stop.label.toLowerCase()} or richer)` : '');
}

// ---- checking and sending ----

/** The input a field error belongs to, and the paragraph under it that says so. */
function target(field: string): { input: HTMLElement | null; note: HTMLElement | null } {
  const byId = (input: string, note: string) => ({ input: document.getElementById(input), note: document.getElementById(note) });
  if (field === 'map') return { input: form.querySelector<HTMLElement>('input[name="map"]:checked') ?? form.querySelector<HTMLElement>('input[name="map"]'), note: $('map-error') };
  if (field === 'factions') return { input: addButton, note: $('factions-error') };
  if (field === 'tickCap') return byId('tick-cap', 'tick-cap-error');
  if (field === 'spendCapUsd') return byId('spend-cap', 'spend-cap-error');
  if (field === 'seed') return byId('seed', 'seed-error');
  if (field === 'when') return byId('when-at', 'when-at-error');
  const m = /^factions\.(\d+)\.(\w+)$/.exec(field), row = m ? rows()[Number(m[1])] : undefined;
  if (!row) return { input: null, note: null };
  const typed = part(row, 'model'), note = document.getElementById(`${typed.id}-error`);
  // A model picked from the pulldown: its error is shown, and focus goes, there.
  return { input: typed.hidden ? part(row, 'pick') : typed, note };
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
  $('suggest').hidden = true;
  const done = $('done');
  done.hidden = false;
  done.focus();
}

function showScheduled(runAt: number): void {
  $('scheduled-text').textContent = `It starts ${whenText.format(runAt)}.`;
  form.hidden = true;
  $('suggest').hidden = true;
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
  const ready = offered.filter((m): m is MapFile => !!m);
  const errors = validate(values, ready, gatewayCap === null ? {} : { maxSpendUsd: gatewayCap });
  const fixMap = errors.find((e) => e.field === 'map');
  if (fixMap) fixMap.message = offered[chosenIndex()] === null ? 'The chosen map is still being made: wait a moment, or pick another.' : 'Choose a map.';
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
$('reroll').addEventListener('click', rollMaps);
addButton.addEventListener('click', () => { const row = addSide(); sidesChanged(); part<HTMLSelectElement>(row, 'pick').focus(); });
form.addEventListener('input', updateEstimate);
spendCap.addEventListener('input', () => { spendTyped = true; });
$('spend-cap-hint').textContent = `${SPEND_HINT} At most ${LIMITS.maxSpendUsd}.`;
// The game's own setting, so a match left as it is plays as long as the rules say.
if (!tickCap.value) tickCap.value = String(LIMITS.defaultTicks);
addSide(); addSide();
sidesChanged();
void loadModels();
void loadGatewayCap();
