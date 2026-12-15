// The admin's fixtures desk: the scheduled matches by day and what became of the earlier ones. New match
// (/admin/new) schedules them.
// The page and its API sit behind Cloudflare Access (Zero Trust), which signs the admin in before either is reached:
// the page holds no secret of its own.
import './fonts';
import './app.css';
import { interestText } from './format';
import { ROUTES, cancelFixture, commentateMatch, remakeVideo, listFixtures, listMatches, listPlayers, matchIdIn, type Fixture, type MatchInfo } from './api';
import { OTHER, defaultModel, modelGroups, pickFor } from './model-choice';
import { commentaryState, matchTitle } from './fixtures';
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

// ---- A commentary on a finished match: pick one from the list, or give its id ----
const lPick = $<HTMLSelectElement>('l-pick'), lModel = $<HTMLInputElement>('l-model');
let commentatorGroups = modelGroups(null, KNOWN_MODELS, null, { commentator: true }), cursor: string | null = null;

function fillCommentators(): void {
  lPick.replaceChildren(
    ...commentatorGroups.map((g) => h('optgroup', { label: g.label }, ...g.options.map((o) => h('option', { value: o.value }, o.label)))),
    h('option', { value: OTHER }, 'Other: type its id'));
  if (!lModel.value) lModel.value = defaultModel(commentatorGroups, KNOWN_MODELS);
  lPick.value = pickFor(lModel.value, commentatorGroups);
  lModel.hidden = lPick.value !== OTHER;
}

async function loadCommentators(): Promise<void> {
  const players = await listPlayers().catch(() => null);
  if (!players?.length) return;
  commentatorGroups = modelGroups(players, KNOWN_MODELS, null, { commentator: true });
  fillCommentators();
}

/** Asks for a commentary on match `id` by the chosen model; `say` shows how it went. */
async function commentate(id: string, button: HTMLButtonElement, say: (text: string) => void): Promise<boolean> {
  const model = lModel.value.trim();
  if (!model) { say('Name the commentator\'s model.'); return false; }
  button.disabled = true; say('Starting…');
  try {
    await commentateMatch(id, model);
    say(`Started with ${model.split('/').pop()}. Ready in about ten minutes.`);
    return true;
  } catch (e) {
    const message = refused(e);
    say(message ? `Not started. ${message}` : '');
    return false;
  } finally { button.disabled = false; }
}

function finishedRow(m: MatchInfo): HTMLElement {
  const title = matchTitle(m), c = m.commentary;
  const status = h('span', { class: 'sub' }, c ? commentaryState(c) : 'No commentary');
  const go = h('button', { type: 'button', class: 'small', 'aria-label': `Write a commentary on ${title}, ${m.map}` }, c ? 'Again' : 'Commentate');
  go.disabled = c?.state === 'running';
  go.addEventListener('click', () => { void commentate(String(m.id), go, (t) => { status.textContent = t; }).then((ok) => { if (ok) go.disabled = true; }); });
  // A cut's video, made again on the render queue: after a failed render, or a change to how videos look.
  const video = h('button', { type: 'button', class: 'small', 'aria-label': `Make the video of ${title} again` }, 'Video');
  video.hidden = c?.state !== 'done' || c.video === 'rendering';
  video.addEventListener('click', () => {
    video.disabled = true; status.textContent = 'Queuing the video…';
    remakeVideo(String(m.id)).then(() => { status.textContent = 'Video queued. It starts when a renderer is free.'; }, (e) => { video.disabled = false; status.textContent = `Not queued. ${refused(e) ?? ''}`; });
  });
  return h('li', { 'data-id': String(m.id) }, h('div', { class: 'plain' },
    h('time', { class: 'when', datetime: new Date(m.finished ?? m.created).toISOString() }, whenText.format(m.finished ?? m.created)),
    h('span', {}, h('a', { href: ROUTES.report(String(m.id)), class: 'inline' }, title), h('span', { class: 'sub' }, `${m.map} · ${Number(m.ticks).toLocaleString('en-US')} ticks`),
      ...(m.interest ? [h('span', { class: 'sub interest' }, interestText(m.interest))] : []), status),
    video, go));
}

async function loadFinished(more = false): Promise<void> {
  const state = $('finished-state');
  try {
    const page = await listMatches(more ? cursor : null, undefined, true);
    cursor = page.cursor;
    const rows = page.matches.filter((m) => m.status === 'done').map(finishedRow);
    if (more) $('finished').append(...rows); else $('finished').replaceChildren(...rows);
    state.textContent = $('finished').childElementCount ? '' : 'No finished matches yet.';
    $('finished-more').hidden = !cursor;
  } catch (e) {
    state.textContent = `Could not load the matches. ${e instanceof Error ? e.message : ''}`;
  }
}

lPick.addEventListener('change', () => { if (lPick.value !== OTHER) lModel.value = lPick.value; lModel.hidden = lPick.value !== OTHER; if (!lModel.hidden) lModel.focus(); });
$('finished-more').addEventListener('click', () => { void loadFinished(true); });
$('late').addEventListener('submit', (e) => {
  e.preventDefault();
  const id = matchIdIn($<HTMLInputElement>('l-match').value), note = $('late-state');
  if (!id) { note.textContent = 'Give the match\'s id, 16 letters and digits, or a link to it.'; return; }
  void commentate(id, $<HTMLButtonElement>('late-go'), (t) => { note.textContent = t; });
});
fillCommentators();
void loadCommentators();
void loadFinished();
document.body.append(h('datalist', { id: 'known-models' }, ...KNOWN_MODELS.map((m) => h('option', { value: m }))));
void load();
