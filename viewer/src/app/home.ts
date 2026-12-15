// The front page: the standings, what is on air, and the latest results.
import './fonts';
import './app.css';
import './tournaments.css';
import './admin-nav';
import { ROUTES, listTournaments, listMatches, upcomingFixtures, publicPlayers, listRatings, modelName, type MatchInfo, type ModelRating, type Player, type TournamentSummary } from './api';
import { $, commentaryBadge, h, richnessBadge } from './dom';
import { autoplayOf, commentaryComing, hasCommentary, wrappingUp, lengthLabel, mapLabel, matchDate, matchOfTheDay, resultDetail, resultWords, standingPlaces, whenNext } from './format';
import { loadModelNames, modelLabel } from './names';
import { versusCard } from './versus';
import { winChips, winsByModel } from './tourney';

const dayText = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const RESULTS = 5;
/** How many of the latest commentated matches bid for the match of the day (format.ts featureWeight). */
const FEATURE_CANDIDATES = 40;

/** The standings: the table and the match of the day's card both use them. Asked for again when the table retries. */
let ratings = listRatings(), ratingsUsed = false;
/** The tournaments, asked for once: they lend the standings their crowns and the on-air bar its next game. */
const tournamentsOnce = listTournaments().then((t) => t.tournaments).catch((): TournamentSummary[] => []);

type Wins = Map<string, TournamentSummary[]>;
/** A model's name in the standings, with a crown chip for each tournament it won. */
function who(model: string, players: Player[], wins: Wins): HTMLElement {
  const won = wins.get(model) ?? [];
  return h('th', { scope: 'row', class: 'who' }, h('a', { href: ROUTES.model(model) }, modelName(model, players)),
    won.length ? h('span', { class: 'crowns' }, ...winChips(won, ROUTES.model(model))) : null);
}

function standingRow(m: ModelRating, place: string, players: Player[], wins: Wins): HTMLElement {
  return h('tr', {},
    h('td', { class: 'pos' }, place),
    who(String(m.model), players, wins),
    h('td', { class: 'num rating', title: `±${m.spread}` }, String(m.rating)),
    h('td', { class: 'num' }, `${m.wins}-${m.draws}-${m.losses}`),
    h('td', { class: 'num hm' }, String(m.matches)),
  );
}

/** A model with no rated series yet: its tentative place and line. The uncertainty is on its page (and on hover). */
function unrankedRow(m: ModelRating, place: string, players: Player[], wins: Wins): HTMLElement {
  return h('tr', {},
    h('td', { class: 'pos' }, place),
    who(String(m.model), players, wins),
    h('td', { class: 'num rating tentative', title: `±${m.spread}` }, String(m.rating)),
    h('td', { class: 'num' }, `${m.wins}-${m.draws}-${m.losses}`),
    h('td', { class: 'num hm' }, String(m.matches)),
  );
}

/** Players that have not played yet, in one line of links rather than a table of dashes. */
function idleLine(models: string[], players: Player[]): HTMLElement[] {
  const out: HTMLElement[] = [];
  models.forEach((model, i) => {
    if (i) out.push(h('span', {}, i === models.length - 1 ? ' and ' : ', '));
    out.push(h('a', { href: ROUTES.model(model) }, modelName(model, players)));
  });
  return out;
}

function resultRow(m: MatchInfo): HTMLElement {
  const date = matchDate(m), words = resultWords(m.factions);
  const line = h('span', {});
  // The winners in bold: split the sentence at "beat" rather than build markup from names.
  const [before, after] = words.winners.length ? words.text.split(' beat ') : [words.text || 'No result', ''];
  if (words.winners.length) line.append(h('b', {}, before), ` beat ${after}`); else line.append(before);
  const tagline = m.commentary?.tagline || m.interest?.tagline; // the commentary's words, else the scorer's
  if (tagline) line.append(h('span', { class: 'sub tagline' }, String(tagline)));
  const detail = h('span', { class: 'sub' }, resultDetail(m));
  if (hasCommentary(m)) detail.prepend(commentaryBadge(), ' ');
  line.append(detail);
  const still = m.posterUrl ?? m.overviewUrl;
  const pic = still ? h('span', { class: 'thumb', 'aria-hidden': 'true' }) : null;
  if (pic) pic.style.backgroundImage = `url("${CSS.escape(String(still))}")`;
  return h('li', {}, h('a', { href: ROUTES.report(String(m.id)), 'data-id': String(m.id) },
    h('time', { class: 'when', datetime: date ? date.toISOString() : null }, date ? dayText.format(date) : ''), line, pic));
}

function failed(box: HTMLElement, what: string, e: unknown, again: () => void): void {
  const retry = h('button', { type: 'button' }, 'Try again');
  retry.addEventListener('click', again);
  box.className = 'state bad'; box.hidden = false;
  box.replaceChildren(h('p', { role: 'alert' }, `Could not load ${what}. ${e instanceof Error ? e.message : ''}`), retry);
}

async function standings(): Promise<void> {
  const box = $('standings-state'), table = $('standings'), note = $('standings-note'), waiting = $('unranked-box');
  box.className = 'state'; box.hidden = false; box.replaceChildren(h('p', {}, 'Loading standings…'));
  try {
    // The players only lend names and fill in those that have not played: without them the ids stand.
    // Tournaments only add crowns: without them the table stands.
    const [page, players, tournaments] = await Promise.all([ratingsUsed ? (ratings = listRatings()) : ((ratingsUsed = true), ratings), publicPlayers().catch((): Player[] => []),
      tournamentsOnce]);
    const wins = winsByModel(tournaments);
    // Equal ratings share a place ("=1"): ranking them 1, 2, 3 would claim an order the ratings do not have.
    const places = standingPlaces(page.models.map((m) => m.rating)), waits = standingPlaces(page.unranked.map((m) => m.rating));
    $('standings-rows').replaceChildren(...page.models.map((m, i) => standingRow(m, places[i], players, wins)));
    const rated = page.models.length > 0, tentative = page.unranked.length > 0;
    table.hidden = note.hidden = !rated;
    // While nothing is rated, the tentative table is the standings: no empty box above it.
    box.hidden = rated || tentative;
    if (!rated && !tentative) box.replaceChildren(h('p', {}, 'No rated matches yet.'));
    $('unranked-title').textContent = rated ? 'Unranked' : 'Provisional standings';
    const listed = new Set([...page.models, ...page.unranked].map((m) => m.model));
    const idle = players.filter((p) => !listed.has(p.model)).map((p) => p.model);
    $('unranked-rows').replaceChildren(...page.unranked.map((m, i) => unrankedRow(m, waits[i], players, wins)));
    $('unranked-table').hidden = $('unranked-note').hidden = !tentative;
    $('idle').hidden = idle.length === 0;
    $('idle-names').replaceChildren(...idleLine(idle, players));
    waiting.hidden = !tentative && idle.length === 0;
  } catch (e) { table.hidden = note.hidden = waiting.hidden = true; failed(box, 'the standings', e, () => { void standings(); }); }
}

function onAir(m: MatchInfo | undefined): void {
  const bar = $<HTMLAnchorElement>('onair');
  bar.hidden = !m;
  if (!m) return;
  bar.href = ROUTES.watch(String(m.id));
  $('onair-who').textContent = (Array.isArray(m.factions) ? m.factions : []).map((f) => modelLabel(f.model)).join(' v ');
  $('onair-where').textContent = [typeof m.ticks === 'number' ? lengthLabel(m) : '', mapLabel(String(m.map))].filter(Boolean).join(' · ');
}

/** With nothing on air, the bar says what is next: the soonest public scheduled match with a commentary. The front
 *  page only features matches that will have one. */
async function nextUp(): Promise<void> {
  const bar = $<HTMLAnchorElement>('onair');
  try {
    const [fixtures, tournaments] = await Promise.all([upcomingFixtures(), tournamentsOnce, loadModelNames()]);
    const f = fixtures.find((x) => x.public && x.status === 'scheduled' && !!x.commentary);
    // Else a tournament under way: its next game, which is queued only when its turn comes.
    const t = f ? undefined : tournaments.filter((x) => x.status === 'running' && x.next).sort((a, b) => a.next!.at - b.next!.at)[0];
    if ((!f && !t) || !bar.hidden) return;
    bar.classList.add('next');
    $('onair-tag').textContent = 'NEXT';
    if (f) {
      bar.href = f.tournament?.path ?? ROUTES.gallery;
      $('onair-who').textContent = f.factions.map((x) => modelLabel(x.model)).join(' v ');
      $('onair-where').textContent = f.tournament ? `${f.tournament.name} · ${f.tournament.label} · ${whenNext(f.runAt, Date.now())}` : `${whenNext(f.runAt, Date.now())} · ${String(f.map)}`;
    } else {
      const n = t!.next!;
      bar.href = t!.path;
      $('onair-who').textContent = n.a !== null && n.b !== null ? `${modelLabel(n.a)} v ${modelLabel(n.b)}` : t!.name;
      $('onair-where').textContent = `${n.a !== null ? `${t!.name} · ` : ''}${n.label} · ${whenNext(n.at, Date.now())}`;
    }
    bar.hidden = false;
  } catch { /* nothing next to say */ }
}

/** The watch kept on the playing match; cleared when the match of the day changes. */
let watching: ReturnType<typeof setInterval> | undefined;
let listening: ((e: MessageEvent) => void) | undefined;
/** How long the viewer may take to say it is ready before the map is left in its place. */
const READY_MS = 30_000;
/** A cut that has ended starts again after this long. */
const CUT_AGAIN_MS = 4_000;

/** The viewer's small frame: shown once it says it is ready, opened full size when it is pressed, started again when
 *  its cut ends (the cut's own `__cut`, same origin), and taken away, leaving the map, if it never gets ready. */
function watchFrame(box: HTMLElement, frame: HTMLIFrameElement, src: string, open: string): void {
  let ready = false, ended = 0;
  const since = Date.now();
  listening = (e: MessageEvent) => {
    if (e.origin !== location.origin || e.source !== frame.contentWindow) return;
    const kind = (e.data as { oreWar?: unknown } | null)?.oreWar;
    if (kind === 'ready') { ready = true; box.classList.remove('waiting'); }
    else if (kind === 'expand') location.assign(open);
  };
  window.addEventListener('message', listening);
  watching = setInterval(() => {
    if (!ready) { if (Date.now() - since > READY_MS) stopPlaying(); return; }
    let done = false;
    try { done = !!(frame.contentWindow as unknown as { __cut?: { done?: boolean } } | null)?.__cut?.done; } catch { /* not ours */ }
    if (!done) { ended = 0; return; }
    ended ||= Date.now();
    if (Date.now() - ended > CUT_AGAIN_MS) { ended = 0; ready = false; box.classList.add('waiting'); frame.src = src; }
  }, 500);
}

function stopPlaying(): void {
  clearInterval(watching);
  watching = undefined;
  if (listening) window.removeEventListener('message', listening);
  listening = undefined;
  const box = $('motd-play');
  box.hidden = true;
  box.replaceChildren();
  if ($('motd-pic').hidden) $('motd-stage').hidden = true;
}

/** The match of the day plays by itself, muted, over its map: its video, or the viewer's small frame (the cut, or
 *  the match at speed). Not for someone who asked for less motion: then its map stands still. Whether it plays. */
function autoplay(m: MatchInfo): boolean {
  stopPlaying();
  const box = $('motd-play');
  const play = autoplayOf(m, (id) => `${ROUTES.watch(id)}?frame=small`);
  const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!play || still) return false;
  const label = `${resultWords(m.factions).text || 'The match of the day'}: playing, muted`;
  box.hidden = false;
  box.classList.add('waiting');
  if (play.kind === 'video') {
    const video = h('video', { src: play.src, autoplay: '', muted: '', loop: '', playsinline: '', 'aria-hidden': 'true' });
    video.muted = true; // the attribute alone is not always honoured
    video.addEventListener('playing', () => box.classList.remove('waiting'), { once: true });
    video.addEventListener('error', stopPlaying, { once: true });
    // A video is only a picture: a press on it opens the match.
    box.replaceChildren(video, h('a', { class: 'cover', href: ROUTES.watch(String(m.id)), 'aria-label': label }));
    return true;
  }
  // The small viewer takes its own presses: it asks to be opened, and this page opens the match.
  const frame = h('iframe', { src: play.src, title: label });
  box.replaceChildren(frame);
  watchFrame(box, frame, play.src, ROUTES.watch(String(m.id)));
  return true;
}

/** The match of the day: its result as the headline, beside it its map with the match playing over it when it can. */
function feature(m: MatchInfo | null): void {
  const box = $('motd'), stage = $('motd-stage');
  box.hidden = !m;
  if (!m) { stopPlaying(); return; }
  // The site's two words for watching: Highlights (the commentary's cut) and Full match (the timeline). The match's
  // page plays the cut when there is one; at a moment (`?t=`) it opens on the timeline.
  const href = ROUTES.report(String(m.id)), cut = !!m.commentary?.shotsUrl;
  const link = $<HTMLAnchorElement>('motd-link'), pic = $<HTMLAnchorElement>('motd-pic'), watch = $<HTMLAnchorElement>('motd-watch'), full = $<HTMLAnchorElement>('motd-full');
  watch.href = href;
  watch.textContent = cut ? 'Highlights' : 'Full match';
  link.href = pic.href = href;
  // The tagline leads: why to watch. The result is on the card below it, side against side.
  const tagline = m.commentary?.tagline || m.interest?.tagline;
  link.textContent = tagline ? String(tagline) : resultWords(m.factions).text || `A match on ${String(m.map)}`;
  $('motd-vs').replaceWith(Object.assign(versusCard(m, ratings.catch(() => null)), { id: 'motd-vs' }));
  $('motd-rich').replaceChildren(...[richnessBadge(m.interest?.score)].filter((b): b is HTMLElement => !!b));
  $('motd-detail').textContent = resultDetail(m);
  full.hidden = !cut;
  full.href = `${href}?t=0`;
  if (autoplay(m)) stage.hidden = false;
  still(m, pic, stage);
}

/** The picture under the playing match, and the whole of it for someone who asked for less motion: the voxel map as
 *  the match opens (the overview the render service makes beside the poster), else the poster. A match with neither
 *  shows none: the dark stage stands until the match plays. Never the map drawn flat. */
function still(m: MatchInfo, pic: HTMLElement, stage: HTMLElement): void {
  const img = $<HTMLImageElement>('motd-still');
  pic.hidden = true;
  img.onload = img.onerror = null;
  img.removeAttribute('src');
  if (!m.posterUrl && !m.overviewUrl) return;
  img.alt = `${String(m.map)}, the match's map`;
  const poster = m.posterUrl ? new URL(String(m.posterUrl), location.href).href : null, overview = new URL(String(m.overviewUrl ?? poster), location.href);
  if (!m.overviewUrl) overview.searchParams.set('view', 'overview');
  img.onload = () => { pic.hidden = stage.hidden = false; };
  img.onerror = () => {
    if (img.src === overview.href && poster) { img.src = poster; return; }
    img.onload = img.onerror = null;
    pic.hidden = true;
    if ($('motd-play').hidden) stage.hidden = true;
  };
  img.src = overview.href;
}

async function results(): Promise<void> {
  const box = $('results-state'), list = $('results');
  box.className = 'state'; box.hidden = false; box.replaceChildren(h('p', {}, 'Loading matches…'));
  try {
    // The match of the day comes from its own list: only matches with a commentary are featured, and the latest
    // results may hold none. It weighs interest against age, so it looks past the newest few. Without that list the
    // page goes on without a feature.
    const [page, featured] = await Promise.all([listMatches(), listMatches(null, undefined, false, { commentary: true, limit: FEATURE_CANDIDATES }).catch(() => null), loadModelNames()]);
    // On air: only a live match that will have a commentary.
    const live = (page.running ?? []).find((m) => (m.status === 'running' || m.status === 'prep' || m.status === 'starting') && !wrappingUp(m) && commentaryComing(m));
    onAir(live);
    if (!live) void nextUp();
    feature(featured ? matchOfTheDay(featured.matches) : null);
    const done = page.matches.filter((m) => m.status === 'done').slice(0, RESULTS);
    list.replaceChildren(...done.map(resultRow));
    box.hidden = done.length > 0;
    if (!done.length) box.replaceChildren(h('p', {}, 'No matches have finished yet.'));
  } catch (e) { list.replaceChildren(); feature(null); failed(box, 'matches', e, () => { void results(); }); }
}

void standings();
void results();
