// One match's page, at /m/<id>: who won, the viewer small on the page (watchbox.ts), what it did to
// the ratings, and the commentator's account of it with links that send the viewer to each moment.
import './fonts';
import './app.css';
import { FACTION_COLOURS } from '../../../src/palette';
import { matchIdOf } from '../../../src/pages';
import { ApiError, ROUTES, getMatch, getMatchRatings, getNotes, type MatchInfo, type NotesFile, type RatingChange } from './api';
import { $, cssColour, h } from './dom';
import { loadModelNames, modelLabel, plainSideName, sideNames } from './names';
import { lengthLabel, mapLabel, matchClock, matchDate, placeLabels, resultWords, storyParagraphs } from './format';
import { openWatchBox, type WatchBox } from './watchbox';

let viewer: WatchBox | null = null;

const dayText = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
const STATUS: Record<string, string> = { starting: 'Starting', prep: 'Writing programs', running: 'Running now', commentary: 'Over; commentary being written', failed: 'Failed' };

/** Above the model's name: the side's own name when it says something the label does not; what Scripted is. */
function sideNote(f: MatchInfo['factions'][number]): string {
  if (!f.model || f.model === 'scripted') return 'The example programs, no model';
  return plainSideName(String(f.name), modelLabel(f.model)) ? '' : String(f.name);
}

function sideRow(m: MatchInfo, i: number, places: string[], changes: readonly RatingChange[]): HTMLElement {
  const f = m.factions[i], model = f.model ?? 'scripted';
  const change = changes.find((c) => c.model === model && c.factions.includes(f.name)), delta = change ? change.after - change.before : 0;
  return h('li', { style: `--c:${cssColour(FACTION_COLOURS[i % FACTION_COLOURS.length])}` },
    h('span', { class: 'place' }, places[i] || '–'),
    h('span', { class: 'who' }, h('small', {}, sideNote(f)), h('a', { href: ROUTES.model(model), title: model }, modelLabel(f.model))),
    change && h('span', { class: `delta ${delta > 0 ? 'up' : delta < 0 ? 'down' : ''}` }, `${change.before} to ${change.after} (${delta > 0 ? '+' : ''}${delta})`),
  );
}

function showNotes(id: string, file: NotesFile): void {
  // The story first: the commentator's few words and its summary. The moment-by-moment notes fold away.
  const tagline = $('tagline'), words = String(file.tagline ?? '').trim();
  tagline.textContent = words;
  tagline.hidden = !words;
  // Short paragraphs, each as text: the writer's own breaks, or a long block cut between sentences.
  $('summary').replaceChildren(...storyParagraphs(String(file.summary ?? '')).map((p) => h('p', {}, p)));
  $('analysis-title').textContent = `Full analysis · ${file.notes.length} ${file.notes.length === 1 ? 'moment' : 'moments'}`;
  $('analysis').hidden = file.notes.length === 0;
  $('notes').replaceChildren(...file.notes.map((n) => {
    const tick = Number(n.tick), end = Number(n.endTick), when = matchClock(tick) + (end > tick ? `–${matchClock(end)}` : '');
    const link = h('a', { class: 'tick', href: `${ROUTES.watch(id)}?t=${encodeURIComponent(String(n.tick))}`, 'aria-label': `Show the match at ${matchClock(tick)}` }, when);
    // The viewer on this page goes there; the address still works on its own, to share.
    link.addEventListener('click', (e) => { if (!viewer || e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); viewer.goTo(tick); });
    return h('li', {}, link, h('p', {}, h('b', {}, String(n.title)), ' ', String(n.text)));
  }));
  $('author').textContent = file.author ? `By ${modelLabel(String(file.author))}.` : '';
  $('story').hidden = false;
}

function show(m: MatchInfo, changes: readonly RatingChange[]): void {
  const id = String(m.id), date = matchDate(m), words = resultWords(m.factions).text;
  const headline = m.void ? String(m.void) : words || (STATUS[m.status] ?? 'A match');
  document.title = `Ore Wars: ${headline}`;
  $('kicker').textContent = [date ? dayText.format(date) : '', mapLabel(String(m.map)), lengthLabel(m), m.rated ? 'rated' : ''].filter(Boolean).join(' · ');
  $('headline').textContent = headline;
  const places = placeLabels(m.factions.map((f) => f.place));
  $('sides').replaceChildren(...m.factions.map((_, i) => sideRow(m, i, places, changes)));
  const replay = $<HTMLAnchorElement>('replay');
  // The viewer, small at the top: a finished match from its replay, one being played as it runs. A failed match
  // with no replay has nothing to show.
  const live = m.status !== 'done' && m.status !== 'failed';
  if (!viewer && (live || m.replayUrl)) {
    const t = Number(new URLSearchParams(location.search).get('t'));
    viewer = openWatchBox(id, new URLSearchParams(location.search).has('t') && Number.isFinite(t) ? t : null, live);
  }
  // The cut as a video, made on the server for sharing: a link to pass on, and a press to save it.
  const video = $<HTMLAnchorElement>('video'), videoUrl = m.commentary?.videoUrl;
  video.hidden = !videoUrl;
  if (videoUrl) { video.href = videoUrl; video.title = 'The cut as a video (MP4) to share'; }
  replay.hidden = !(m.status === 'done' && m.replayUrl);
  if (m.replayUrl) replay.href = m.replayUrl;
  $('state').hidden = true;
  $('report').hidden = false;
}

async function showAgents(id: string, m: MatchInfo, url: string): Promise<void> {
  const [v, { loadReplay }] = await Promise.all([import('./agents-view'), import('./replay-file')]);
  const [replay, page] = await Promise.all([loadReplay(url), v.getAgents(id)]).catch(() => [null, null] as const);
  if (replay) v.drawAgents(id, v.sidesOf(replay, m, page), (tick) => viewer?.goTo(tick));
}

async function load(): Promise<void> {
  // At /m/<id> (the old /match?id=<id> redirects there).
  const state = $('state'), id = matchIdOf(location.pathname);
  state.className = 'state'; state.hidden = false; $('report').hidden = true; $('story').hidden = true; $('box').hidden = true;
  const all = h('a', { class: 'button', href: ROUTES.gallery }, 'See all matches');
  if (!id) { state.replaceChildren(h('p', {}, 'No match named.'), all); return; }
  state.replaceChildren(h('p', {}, 'Loading…'));
  try {
    const [m] = await Promise.all([getMatch(id), loadModelNames()]);
    // The ratings and the notes are extras: the report stands without either.
    const changes = m.rated && m.status === 'done' ? (await getMatchRatings(id).catch(() => ({ changes: [] }))).changes : [];
    show(m, changes);
    // The box score needs the whole replay: fetched and read only here, and the report stands without it.
    if (m.status === 'done' && m.replayUrl) { const url = m.replayUrl; void import('./box-view').then((v) => v.showBox(url, sideNames(m.factions))).catch(() => { /* no replay to read */ }); }
    // What each side's agent made: from the same replay, and the commits its repository lists.
    if (m.status === 'done' && m.replayUrl) void showAgents(id, m, m.replayUrl);
    if (m.commentary?.notesUrl) void getNotes(m.commentary.notesUrl).then((file) => showNotes(id, file)).catch(() => { /* no account: the result stands alone */ });
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) { state.replaceChildren(h('p', {}, 'No such match.'), all); return; }
    const retry = h('button', { type: 'button' }, 'Try again');
    retry.addEventListener('click', () => { void load(); });
    state.className = 'state bad';
    state.replaceChildren(h('p', { role: 'alert' }, `Could not load the match. ${e instanceof Error ? e.message : ''}`), retry);
  }
}

void load();
