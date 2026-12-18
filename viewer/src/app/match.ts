// One match's page, at /m/<id>: who won, the viewer small on the page (watchbox.ts), what it did to
// the ratings, and the commentator's account of it with links that send the viewer to each moment.
import './fonts';
import './app.css';
import './admin-nav';
import { FACTION_COLOURS } from '../../../src/palette';
import { matchIdOf } from '../../../src/pages';
import type { LiveScore } from '../frame';
import { ApiError, ROUTES, getMatch, getMatchRatings, getMatchTournament, getNotes, type MatchInfo, type MatchTournamentPage, type NotesFile, type RatingChange } from './api';
import { tourneyCard, tourneyChip } from './match-tourney';
import { subtitlesPath } from '../../../src/server/api';
import { $, commentaryBadge, cssColour, h, richnessBadge } from './dom';
import { aModel, loadModelNames, modelLabel, plainSideName, sideNames } from './names';
import { TEAM } from '../../../src/server/protocol';
import { commentaryComing, hasCommentary, unrankedWords, wrappingUp, lengthLabel, mapLabel, matchClock, matchDate, placeLabels, resultWords, storyParagraphs } from './format';
import { openWatchBox, type WatchBox } from './watchbox';
import { shareButton } from './share';
import { adminBox, isAdmin } from './admin-tools';

let viewer: WatchBox | null = null;
/** The match as last shown, for the Share button. */
let shown: MatchInfo | null = null;
/** How a live match stands, as the viewer last told it; null for a finished one, or before the viewer has said. */
let score: LiveScore | null = null;
/** Each side's agent in short (agents-view.ts), by faction: shown under its row beside the viewer. */
let crew: (HTMLElement | null)[] = [];
/** The rating changes the rows were last drawn with, to draw them again with each side's agent. */
let lastChanges: readonly RatingChange[] = [];
/** The tournament game the match plays, once asked for; null when none (or not yet known). */
let tourney: MatchTournamentPage | null = null;

const dayText = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
const STATUS: Record<string, string> = { starting: 'Starting', prep: 'Writing programs', running: 'Running now', commentary: 'Over; commentary being written', failed: 'Failed' };

/** Above the model's name: the side's own name when it says something the label does not; what Scripted is. */
function sideNote(f: MatchInfo['factions'][number]): string {
  if (!f.model || f.model === 'scripted') return 'The example programs, no model';
  if (f.adapter === 'team' || f.model === TEAM) return 'A team: a person and the agent they bring';
  return plainSideName(String(f.name), modelLabel(f.model)) ? '' : String(f.name);
}

/** A side's live score in a line: its base, bots and kills. */
function liveLine(s: LiveScore['sides'][number]): string {
  const n = (k: number, one: string) => `${k.toLocaleString('en-US')} ${one}${k === 1 ? '' : 's'}`;
  return [s.alive ? `Base ${s.baseHp.toLocaleString('en-US')} hp` : 'Base destroyed', n(s.bots, 'bot'), n(s.kills, 'kill')].join(' · ');
}

function sideRow(m: MatchInfo, i: number, places: string[], changes: readonly RatingChange[], live: boolean): HTMLElement {
  const f = m.factions[i], model = f.model ?? 'scripted';
  const change = changes.find((c) => c.model === model && c.factions.includes(f.name)), delta = change ? change.after - change.before : 0;
  const now = score?.sides[i];
  return h('li', { style: `--c:${cssColour(FACTION_COLOURS[i % FACTION_COLOURS.length])}` },
    // While it is played there is no place yet: its score instead, once the viewer has said.
    live ? null : h('span', { class: 'place' }, places[i] || '–'),
    // A team has no model page: it goes by its own name.
    h('span', { class: 'who' }, h('small', {}, sideNote(f)), f.adapter === 'team' || f.model === TEAM ? h('span', {}, String(f.name)) : h('a', { href: ROUTES.model(model), title: model }, modelLabel(f.model))),
    change && h('span', { class: `delta ${delta > 0 ? 'up' : delta < 0 ? 'down' : ''}` }, `${change.before} to ${change.after} (${delta > 0 ? '+' : ''}${delta})`),
    live && now ? h('span', { class: 'live' }, liveLine(now)) : null,
    crew[i] ?? null,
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

/** A match with no commentary: the short tagline and story the interest call wrote when it was scored
 *  (src/commentary/interest.ts), with no moment-by-moment notes. Nothing when it has neither. */
function showShortStory(m: MatchInfo): void {
  const i = m.interest, words = String(i?.tagline ?? '').trim(), story = String(i?.story ?? '').trim();
  if (!i || (!words && !story)) return;
  const tagline = $('tagline');
  tagline.textContent = words;
  tagline.hidden = !words;
  $('summary').replaceChildren(...storyParagraphs(story).map((p) => h('p', {}, p)));
  $('analysis').hidden = true;
  const author = $('story-author');
  author.textContent = i.author ? `Written by ${modelLabel(i.author)} from the match record.` : 'Written from the match record.';
  author.hidden = false;
  $('story').hidden = false;
}

/** Still being played: followed live. A match whose game is over (its debriefs or commentary still to come) is not. */
const isLive = (m: MatchInfo): boolean => m.status !== 'done' && m.status !== 'failed' && !wrappingUp(m);
/** What a match between teams says while it is played (MatchInfo.hidden). */
const HIDDEN = 'Being played; hidden until it ends, so that neither team can watch the other';
const HIDDEN_POLL_MS = 15_000;
let unhiding = false;
/** A hidden match has no viewer to say when it is over: the page asks now and then, and shows it once it can. */
function whenShown(id: string): void {
  if (unhiding) return;
  unhiding = true;
  const ask = (): void => { void getMatch(id).then((m) => { if (m.hidden) window.setTimeout(ask, HIDDEN_POLL_MS); else location.reload(); }).catch(() => window.setTimeout(ask, HIDDEN_POLL_MS * 2)); };
  window.setTimeout(ask, HIDDEN_POLL_MS);
}

/** Played to its end, with a result and a replay: on record as done, or wrapping up. */
const played = (m: MatchInfo): boolean => (m.status === 'done' || wrappingUp(m)) && !!m.replayUrl;
/** What a match that is over but not yet on record says above its title. */
const wrapUpWords = (m: MatchInfo): string => m.status === 'commentary' ? 'Over; commentary being written' : commentaryComing(m) ? 'Over; debriefs, then the commentary' : 'Over; the agents are debriefing';

/** The title, the line above it and the sides: for a live match, who plays whom and how it stands. */
function head(m: MatchInfo, changes: readonly RatingChange[]): void {
  lastChanges = changes;
  const date = matchDate(m), words = resultWords(m.factions).text, live = isLive(m);
  const headline = m.void ? unrankedWords(m.void) : words || (live ? sideNames(m.factions).join(' v ') : STATUS[m.status] ?? (mapLabel(String(m.map)) ? `A match on ${mapLabel(String(m.map))}` : 'A match'));
  document.title = `Ore Wars: ${headline}`;
  const ticks = score ? { ticks: score.tick, tickCap: score.tickCap } : m;
  const kicker = $('kicker');
  kicker.textContent = [m.hidden ? HIDDEN : live ? STATUS[m.status] ?? '' : wrappingUp(m) ? wrapUpWords(m) : '', date ? dayText.format(date) : '', mapLabel(String(m.map)), lengthLabel(ticks), m.rated ? 'rated' : m.status === 'done' ? 'unranked' : ''].filter(Boolean).join(' · ');
  // A match with a commentary (or a live one that will have one) says so first.
  if (hasCommentary(m) || ((live || wrappingUp(m)) && commentaryComing(m))) kicker.prepend(commentaryBadge(), ' ');
  // A tournament game says which, before all of that.
  if (tourney?.entry) kicker.prepend(tourneyChip(tourney.entry), ' ');
  // How rich it is, when it reaches a tier, first of all.
  const rich = m.status === 'done' && !m.void ? richnessBadge(m.interest?.score) : null;
  if (rich) kicker.prepend(rich, ' ');
  $('headline').textContent = headline;
  const places = placeLabels(m.factions.map((f) => f.place));
  $('sides').replaceChildren(...m.factions.map((_, i) => sideRow(m, i, places, changes, live)));
}

function show(m: MatchInfo, changes: readonly RatingChange[]): void {
  const id = String(m.id);
  head(m, changes);
  if (!shown) $('expand').before(shareButton(() => ({
    url: `${location.origin}${ROUTES.report(id)}`, title: $('headline').textContent ?? '', tagline: $('tagline').textContent || undefined,
    video: shown?.commentary?.videoUrl ? `${location.origin}${shown.commentary.videoUrl}` : null,
  })));
  shown = m;
  const replay = $<HTMLAnchorElement>('replay');
  // The viewer, small at the top: a finished match from its replay, one being played as it runs. A failed match
  // with no replay has nothing to show.
  const live = isLive(m);
  // A match between teams shows nothing while it is played: either team could watch the other.
  if (!viewer && !m.hidden && (live || m.replayUrl)) {
    const t = Number(new URLSearchParams(location.search).get('t'));
    viewer = openWatchBox(id, new URLSearchParams(location.search).has('t') && Number.isFinite(t) ? t : null, live, live ? (s) => onLive(m, s) : undefined);
  }
  // The cut as a video, made on the server for sharing: a link to pass on, and a press to save it.
  const video = $<HTMLAnchorElement>('video'), videoUrl = m.commentary?.videoUrl;
  video.hidden = !videoUrl;
  if (videoUrl) { video.href = videoUrl; video.title = 'The cut as a video (MP4) to share'; }
  // The video's words, for a site or a player that wants them as a file (the MP4 carries them too).
  const subs = $<HTMLAnchorElement>('subtitles');
  subs.hidden = !videoUrl;
  if (videoUrl) { subs.href = `${subtitlesPath(m.id)}?download=1`; subs.title = 'The words of the video, as subtitles (SRT)'; }
  replay.hidden = !(m.status === 'done' && m.replayUrl);
  $('replay-how').hidden = replay.hidden;
  if (m.replayUrl) replay.href = m.replayUrl;
  // The admin's commentary and video buttons, once the match is over and on record.
  if (m.status === 'done' && m.replayUrl) void isAdmin().then((admin) => { if (admin && shown === m) { document.getElementById('admin-box')?.remove(); $('replay').closest('p')!.after(adminBox(m)); } });
  // A match between teams carries strangers' words (names, messages, notes, comments): anyone can report them.
  if (m.status === 'done' && m.factions.some((f) => f.adapter === 'team') && !document.getElementById('report-text')) $('replay').closest('p')!.after(reportControl(id));
  $('state').hidden = true;
  $('report').hidden = false;
}

/** "Report this match's text": a reason, sent for the admin to read. */
export function reportControl(id: string): HTMLElement {
  const note = h('span', { class: 'note', role: 'status' });
  const reason = h('input', { type: 'text', maxlength: 500, placeholder: 'What is wrong with it?', 'aria-label': 'What is wrong with this match\'s text' });
  const send = h('button', { type: 'submit', class: 'small' }, 'Send');
  const form = h('form', { class: 'report-form', hidden: true }, reason, send);
  const open = h('button', { type: 'button', class: 'linklike' }, 'Report this match\'s text');
  open.addEventListener('click', () => { form.hidden = false; open.hidden = true; reason.focus(); });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!reason.value.trim()) { note.textContent = 'Say in a few words what is wrong.'; return; }
    send.disabled = true;
    void fetch(`/api/matches/${encodeURIComponent(id)}/report`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: reason.value }) })
      .then(async (r) => { note.textContent = r.ok ? 'Thank you: the admin will read it.' : ((await r.json().catch(() => ({}))) as { error?: string }).error ?? 'It could not be sent: try again later.'; form.hidden = r.ok; send.disabled = false; })
      .catch(() => { note.textContent = 'It could not be sent: try again later.'; send.disabled = false; });
  });
  return h('p', { id: 'report-text', class: 'links report-text' }, open, form, note);
}

/** The latest commit message of each side, by faction, while the match is live: asked for now and then. */
let commits: (string | null)[] = [];
let commitsAsked = 0;
const COMMITS_EVERY_MS = 30_000;

/** The viewer has said how the live match stands: the score, the clock and the agents beside it follow. */
function onLive(m: MatchInfo, s: LiveScore): void {
  score = s;
  if (s.phase === 'running' || s.phase === 'commentary') m.status = s.phase;
  head(m, []);
  const id = String(m.id);
  void import('./agents-view').then((v) => {
    if (score !== s) return;
    crew = m.factions.map((f, i) => v.liveCrewOf({ model: aModel(f.model), colour: FACTION_COLOURS[i % FACTION_COLOURS.length], wakes: s.sides[i]?.wakes ?? 0, usd: s.sides[i]?.usd ?? null, commit: commits[i] ?? null }));
    head(m, []);
    if (Date.now() - commitsAsked < COMMITS_EVERY_MS || !m.factions.some((f) => f.adapter === 'devbox')) return;
    commitsAsked = Date.now();
    void v.getAgents(id).then((page) => {
      if (!page) return;
      commits = m.factions.map((_, i) => page.agents.find((a) => a.faction === i)?.commits.at(-1)?.message ?? null);
      if (score) onLive(m, score);
    });
  });
  // Over: the finished match's page, once the server has put the result on record.
  if ((s.phase === 'done' || s.phase === 'failed') && !settling) { settling = true; void settle(id); }
}
let settling = false;

/** Asks for the match until it is on record as over (a few times, a while apart), then shows it as finished. A
 *  match wrapping up (debriefs and commentary can take half an hour) is asked about less often, for longer. */
async function settle(id: string, tries = 12, waitMs = 5000): Promise<void> {
  for (let i = 0; i < tries; i++) {
    const m = await getMatch(id).catch(() => null);
    if (m && (m.status === 'done' || m.status === 'failed')) { score = null; await fill(id, m); return; }
    await new Promise((ok) => setTimeout(ok, waitMs));
  }
}
const WRAP_UP_POLLS = 160, WRAP_UP_POLL_MS = 15_000;

async function showAgents(id: string, m: MatchInfo, url: string): Promise<void> {
  const [v, { loadReplay }] = await Promise.all([import('./agents-view'), import('./replay-file')]);
  const [replay, page] = await Promise.all([loadReplay(url), v.getAgents(id)]).catch(() => [null, null] as const);
  if (!replay) return;
  crew = v.drawAgents(id, v.sidesOf(replay, m, page), (tick) => viewer?.goTo(tick));
  $('crew-more').hidden = crew.length === 0;
  if (shown) head(shown, lastChanges);
}

/** Asks which tournament game the match plays, and shows it: the label above the headline, the card under the sides. */
async function showTourney(id: string, m: MatchInfo): Promise<void> {
  const page = await getMatchTournament(id).catch(() => null);
  if (!page?.entry) return;
  tourney = page;
  const colours = new Map(m.factions.flatMap((f, i) => (f.model ? [[f.model, cssColour(FACTION_COLOURS[i % FACTION_COLOURS.length])] as [string, string]] : [])));
  const box = $('tourney');
  box.replaceChildren(tourneyCard(page, colours));
  box.hidden = false;
  if (shown) head(shown, lastChanges);
}

/** Shows the match, and what comes with a finished one: its ratings, box score, agents and story. */
async function fill(id: string, m: MatchInfo): Promise<void> {
  // The ratings and the notes are extras: the report stands without either.
  const changes = m.rated && m.status === 'done' ? (await getMatchRatings(id).catch(() => ({ changes: [] }))).changes : [];
  show(m, changes);
  void showTourney(id, m);
  if (m.hidden) whenShown(id);
  // The box score needs the whole replay: fetched and read only here, and the report stands without it.
  if (played(m)) { const url = m.replayUrl!; void import('./box-view').then((v) => v.showBox(url, sideNames(m.factions))).catch(() => { /* no replay to read */ }); }
  // What each side's agent made: from the same replay, and the commits its repository lists.
  if (played(m)) void showAgents(id, m, m.replayUrl!);
  // Over but not yet on record: its ratings and commentary come when it is.
  if (wrappingUp(m) && !settling) { settling = true; void settle(id, WRAP_UP_POLLS, WRAP_UP_POLL_MS); }
  if (m.commentary?.notesUrl) void getNotes(m.commentary.notesUrl).then((file) => showNotes(id, file)).catch(() => showShortStory(m));
  else showShortStory(m);
  // Just finished: its score, tagline and story are written a minute or two after the end. Asked for again until
  // they come, so the page does not stay bare.
  if (m.status === 'done' && !m.void && !m.interest && !m.commentary?.notesUrl && justFinished(m) && !extrasAsked) { extrasAsked = true; void awaitStory(id, changes); }
}

/** Whether the match ended recently enough that what is written after the end may still be coming. */
const justFinished = (m: MatchInfo): boolean => typeof m.finished === 'number' && Date.now() - m.finished < STORY_WAIT_MS;
const STORY_WAIT_MS = 20 * 60_000, STORY_POLL_MS = 20_000;
let extrasAsked = false;

/** Asks for the match now and then until its story is written (or it is too long since the end), then shows it. */
async function awaitStory(id: string, changes: readonly RatingChange[]): Promise<void> {
  for (;;) {
    await new Promise((ok) => setTimeout(ok, STORY_POLL_MS));
    const m = await getMatch(id).catch(() => null);
    if (!m) continue;
    if (m.interest || m.commentary?.notesUrl) { head(m, changes); shown = m; if (m.commentary?.notesUrl) void getNotes(m.commentary.notesUrl).then((file) => showNotes(id, file)).catch(() => showShortStory(m)); else showShortStory(m); return; }
    if (!justFinished(m)) return;
  }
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
    await fill(id, m);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) { state.replaceChildren(h('p', {}, 'No such match.'), all); return; }
    const retry = h('button', { type: 'button' }, 'Try again');
    retry.addEventListener('click', () => { void load(); });
    state.className = 'state bad';
    state.replaceChildren(h('p', { role: 'alert' }, `Could not load the match. ${e instanceof Error ? e.message : ''}`), retry);
  }
}

void load();
