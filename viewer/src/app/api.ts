// The hosted API as the app pages use it. The shapes are the server's own: src/server/api.ts and protocol.ts.
import { ADMIN_FIXTURES_PATH, ADMIN_GATEWAY_CAP_PATH, ADMIN_MATCHES_PATH, FIXTURES_PATH, ADMIN_PLAYERS_PATH, PLAYERS_PATH, type CreatePlayerBody, type Player, type PlayersPage, type UpdatePlayerBody, adminFixturePath, adminStopPath, cutPath, matchPath, watchPath, type CreateFixtureBody, type Fixture, type FixturesPage, type CreateMatchBody, type CreateMatchResponse, type QueuedMatchResponse, type GalleryPage, type GatewayCap, type MatchInfo } from '../../../src/server/api';
import type { NotesFile } from '../../../src/commentary/notes';
import { ADMIN_SUGGESTIONS_PATH, type Suggestion, type SuggestionsPage } from '../../../src/server/suggest';
import type { CreateEndpointBody, Endpoint, UpdateEndpointBody } from './endpoints';
import { seriesListPath, seriesPath, type SeriesInfo, type SeriesListPage } from '../../../src/server/series';
import { matchRatingsPath, modelRatingPath, ratingsPath, type MatchRatingsPage, type ModelRating, type ModelRatingPage, type RatingChange, type RatingsPage } from '../../../src/server/ratings';

export type { AdapterName as Adapter, CommentaryRequest, FactionRequest, FactionSpend, MatchRequest } from '../../../src/server/protocol';
export type { Player, Suggestion, SeriesInfo, CreateFixtureBody, Fixture, FixturesPage, CreateMatchBody, CreateMatchResponse, QueuedMatchResponse, GalleryPage, MatchInfo, MatchRatingsPage, ModelRating, ModelRatingPage, NotesFile, RatingChange, RatingsPage };

import { tidyModelId } from './names';
import { TOURNAMENTS_PAGE, matchPagePath, modelPagePath, seriesPagePath, tournamentPagePath } from '../../../src/pages';
import { ADMIN_TOURNAMENTS_PATH, TOURNAMENTS_PATH, matchTournamentPath, modelTournamentsPath, type MatchTournamentPage, tournamentApiPath, type AdminTournamentsPage, type CreateTournamentBody, type EarlierPage, type ModelTournamentsPage, type TournamentAction, type TournamentView, type TournamentsPage } from '../../../src/server/api';
export type { AdminTournamentsPage, MatchTournament, MatchTournamentPage, MatchTournamentSide, Record4, CreateTournamentBody, EarlierMatch, TournamentAction, TournamentSeries, ModelTournament, ModelTournamentsPage, Slot, StandingRow, TournamentGame, TournamentPlace, TournamentSummary, TournamentView, TournamentsPage } from '../../../src/server/api';

export const API = '/api';

/** The app's own addresses, in one place. `watch` is the viewer's live and explorer page; `cut` is that page
 *  playing the commentator's cut of the match. */
export const ROUTES = { home: '/', series: seriesPagePath, gallery: '/matches', report: matchPagePath, model: modelPagePath, newMatch: '/admin/new', admin: '/admin', tournaments: TOURNAMENTS_PAGE, tournament: tournamentPagePath, models: '/admin/models', watch: watchPath, cut: cutPath };

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** A failed response as an error whose message is safe to show: the server's `error` text, or the status. */
async function failure(res: Response): Promise<ApiError> {
  let message = '';
  try {
    const body: unknown = await res.json();
    if (body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string') message = (body as { error: string }).error;
  } catch { /* not JSON */ }
  if (!message) message = res.status === 429 ? 'Too many matches started from this address. Try again in a while.' : `The server answered ${res.status}${res.statusText ? ' ' + res.statusText : ''}.`;
  return new ApiError(message.slice(0, 500), res.status);
}

async function json<T>(doFetch: Fetch, url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try { res = await doFetch(url, init); } catch { throw new ApiError('Could not reach the server. Check your connection and try again.', 0); }
  // An admin address asked with `redirect: 'manual'` by someone Cloudflare Access has not signed in: it sends them to its sign-in page.
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) throw new ApiError(`Only the admin can do this. Sign in at ${ROUTES.admin} first, then try again.`, 401);
  if (!res.ok) throw await failure(res);
  try { return await res.json() as T; } catch { throw new ApiError('The server sent an answer this page could not read.', res.status); }
}

const theFetch: Fetch = (input, init) => fetch(input, init);

/** `tests`: also the matches a scripted faction played (tests, mostly), and void ones; the public pages leave them out. */
export async function listMatches(cursor?: string | null, doFetch: Fetch = theFetch, tests = false, only: { commentary?: boolean; limit?: number; richest?: boolean; minInterest?: number } = {}): Promise<GalleryPage> {
  const query = new URLSearchParams();
  if (cursor) query.set('cursor', cursor);
  if (!tests) { query.set('scripted', 'no'); query.set('void', 'no'); }
  if (only.commentary) query.set('commentary', 'yes');
  if (only.richest) query.set('sort', 'interest');
  if (only.minInterest) query.set('min', String(only.minInterest));
  if (only.limit) query.set('limit', String(only.limit));
  const list = await json<GalleryPage>(doFetch, `${API}/matches?${query.toString()}`, { headers: { accept: 'application/json' } });
  if (!list || !Array.isArray(list.matches)) throw new ApiError('The server sent an answer this page could not read.', 200);
  return list;
}

/** The standings: every rated model, best first, then the unranked ones by their tentative line. */
export async function listRatings(doFetch: Fetch = theFetch): Promise<RatingsPage> {
  const page = await json<RatingsPage>(doFetch, ratingsPath, { headers: { accept: 'application/json' } });
  if (!page || !Array.isArray(page.models)) throw new ApiError('The server sent an answer this page could not read.', 200);
  // A server from before unranked models were listed sends none.
  return { ...page, unranked: Array.isArray(page.unranked) ? page.unranked : [] };
}

/** One model, ranked or not: its lines, its rated results and its single matches, newest first. A model that is
 *  neither a player nor in any match is a 404. */
export async function getModelRating(name: string, doFetch: Fetch = theFetch): Promise<ModelRatingPage> {
  const page = await json<ModelRatingPage>(doFetch, modelRatingPath(name), { headers: { accept: 'application/json' } });
  if (!page || !Array.isArray(page.history)) throw new ApiError('The server sent an answer this page could not read.', 200);
  return { ...page, model: page.model ?? null, position: page.position ?? null, tentative: page.tentative ?? null, tentativePosition: page.tentativePosition ?? null, matches: Array.isArray(page.matches) ? page.matches : [], player: page.player ?? null, spend: page.spend ?? null };
}

/** The players offered for matches, strongest tier first: their names and descriptions for the pages. */
export async function publicPlayers(doFetch: Fetch = theFetch): Promise<Player[]> {
  const page = await json<PlayersPage>(doFetch, PLAYERS_PATH, { headers: { accept: 'application/json' } });
  if (!page || !Array.isArray(page.players)) throw new ApiError('The server sent an answer this page could not read.', 200);
  return page.players;
}

/** What to call a model on the site: its player label, or its catalogue id tidied ("z-ai/glm-5.3" is "GLM 5.3"). */
export function modelName(model: string, players: readonly Pick<Player, 'model' | 'label'>[] = []): string {
  return players.find((p) => p.model === model)?.label ?? tidyModelId(model);
}

// The admin calls carry no secret of their own: the admin pages sit behind Cloudflare Access, whose sign-in rides
// along with requests to this site. A 401 means that sign-in is missing or has run out.

/** The scheduled matches still to come, soonest first (anyone may read them). */
export async function upcomingFixtures(doFetch: Fetch = theFetch): Promise<Fixture[]> {
  const page = await json<FixturesPage>(doFetch, FIXTURES_PATH, { headers: { accept: 'application/json' } });
  if (!page || !Array.isArray(page.fixtures)) throw new ApiError('The server sent an answer this page could not read.', 200);
  return page.fixtures;
}

/** Every fixture, for the admin: those to come, then the latest that are over. */
export async function listFixtures(doFetch: Fetch = theFetch): Promise<Fixture[]> {
  const page = await json<FixturesPage>(doFetch, ADMIN_FIXTURES_PATH, { headers: { accept: 'application/json' } });
  if (!page || !Array.isArray(page.fixtures)) throw new ApiError('The server sent an answer this page could not read.', 200);
  return page.fixtures;
}

export function createFixture(body: CreateFixtureBody, doFetch: Fetch = theFetch): Promise<Fixture> {
  return json<Fixture>(doFetch, ADMIN_FIXTURES_PATH, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

/** The match id in what the admin pasted: an id, or a link to the match's page. */
export function matchIdIn(text: string): string | null {
  const t = text.trim();
  const m = /(?:^|[/=])([a-z0-9]{16})(?:[/?#&]|$)/.exec(t) ?? /^([a-z0-9]{16})$/.exec(t);
  return m ? m[1] : null;
}

/** Asks for a commentary on a finished match (the admin only): the server answers once its runner has the replay. */
export function commentateMatch(id: string, model: string, doFetch: Fetch = theFetch): Promise<{ ok: true; model: string }> {
  return json<{ ok: true; model: string }>(doFetch, `${ADMIN_MATCHES_PATH}/${encodeURIComponent(id)}/commentary`, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify({ model }) });
}

/** Puts a finished match's video on the render queue again (the admin only). */
export function remakeVideo(id: string, doFetch: Fetch = theFetch): Promise<{ ok: true }> {
  return json<{ ok: true }>(doFetch, `${ADMIN_MATCHES_PATH}/${encodeURIComponent(id)}/video`, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: '{}' });
}

/** Cancels a fixture that has not started. */
export async function cancelFixture(id: string, doFetch: Fetch = theFetch): Promise<void> {
  let res: Response;
  try { res = await doFetch(adminFixturePath(encodeURIComponent(id)), { method: 'DELETE', headers: { accept: 'application/json' } }); } catch { throw new ApiError('Could not reach the server. Check your connection and try again.', 0); }
  if (!res.ok) throw await failure(res);
}

const ADMIN_ENDPOINTS = '/api/admin/endpoints';
const endpointPath = (slug: string): string => `${ADMIN_ENDPOINTS}/${encodeURIComponent(slug)}`;
const sendJson = (method: string, body: unknown): RequestInit => ({ method, headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** The custom endpoints, by slug. */
export async function listEndpoints(doFetch: Fetch = theFetch): Promise<Endpoint[]> {
  const page = await json<{ endpoints: Endpoint[] }>(doFetch, ADMIN_ENDPOINTS, { headers: { accept: 'application/json' } });
  if (!page || !Array.isArray(page.endpoints)) throw new ApiError('The server sent an answer this page could not read.', 200);
  return page.endpoints;
}
export const createEndpoint = (body: CreateEndpointBody, doFetch: Fetch = theFetch): Promise<Endpoint> => json<Endpoint>(doFetch, ADMIN_ENDPOINTS, sendJson('POST', body));
export const updateEndpoint = (slug: string, body: UpdateEndpointBody, doFetch: Fetch = theFetch): Promise<Endpoint> => json<Endpoint>(doFetch, endpointPath(slug), sendJson('PATCH', body));
export async function deleteEndpoint(slug: string, doFetch: Fetch = theFetch): Promise<void> {
  await json<unknown>(doFetch, endpointPath(slug), { method: 'DELETE', headers: { accept: 'application/json' } });
}

/** Every model that can play, on or off, strongest tier first. */
export async function listPlayers(doFetch: Fetch = theFetch): Promise<Player[]> {
  const page = await json<PlayersPage>(doFetch, ADMIN_PLAYERS_PATH, { headers: { accept: 'application/json' } });
  if (!page || !Array.isArray(page.players)) throw new ApiError('The server sent an answer this page could not read.', 200);
  return page.players;
}
const playerPath = (repo: string): string => `${ADMIN_PLAYERS_PATH}/${encodeURIComponent(repo)}`;
export const createPlayer = (body: CreatePlayerBody, doFetch: Fetch = theFetch): Promise<Player> => json<Player>(doFetch, ADMIN_PLAYERS_PATH, sendJson('POST', body));
export const updatePlayer = (repo: string, body: UpdatePlayerBody, doFetch: Fetch = theFetch): Promise<Player> => json<Player>(doFetch, playerPath(repo), sendJson('PATCH', body));
export async function deletePlayer(repo: string, doFetch: Fetch = theFetch): Promise<void> {
  const res = await doFetch(playerPath(repo), { method: 'DELETE', headers: { accept: 'application/json' } }).catch(() => { throw new ApiError('Could not reach the server. Check your connection and try again.', 0); });
  if (!res.ok) throw await failure(res);
}

/** Pairs of listed models worth a match next (the admin only). */
/** The AI Gateway's spend cap per match, in dollars: null when it has none or it could not be read. */
export async function gatewayMatchCap(doFetch: Fetch = theFetch): Promise<number | null> {
  const page = await json<GatewayCap>(doFetch, ADMIN_GATEWAY_CAP_PATH, { headers: { accept: 'application/json' } });
  return page && typeof page.matchUsd === 'number' && page.matchUsd > 0 ? page.matchUsd : null;
}

export async function listSuggestions(doFetch: Fetch = theFetch): Promise<Suggestion[]> {
  const page = await json<SuggestionsPage>(doFetch, ADMIN_SUGGESTIONS_PATH, { headers: { accept: 'application/json' } });
  if (!page || !Array.isArray(page.suggestions)) throw new ApiError('The server sent an answer this page could not read.', 200);
  return page.suggestions;
}

/** One rated series: its setups, pairs and verdicts, without the games. A series that does not exist is a 404. */
export async function getSeries(id: string, doFetch: Fetch = theFetch): Promise<SeriesInfo> {
  const info = await json<SeriesInfo>(doFetch, seriesPath(encodeURIComponent(id)), { headers: { accept: 'application/json' } });
  if (!info || !info.summary || !Array.isArray(info.summary.pairs) || !Array.isArray(info.summary.entries)) throw new ApiError('The server sent an answer this page could not read.', 200);
  return info;
}

/** The rated series, newest first. */
export async function listSeries(doFetch: Fetch = theFetch): Promise<SeriesInfo[]> {
  const page = await json<SeriesListPage>(doFetch, seriesListPath, { headers: { accept: 'application/json' } });
  if (!page || !Array.isArray(page.series)) throw new ApiError('The server sent an answer this page could not read.', 200);
  return page.series;
}

/** One match as the API has it. A match that does not exist is a 404. */
export async function getMatch(id: string, doFetch: Fetch = theFetch): Promise<MatchInfo> {
  const info = await json<MatchInfo>(doFetch, matchPath(encodeURIComponent(id)), { headers: { accept: 'application/json' } });
  if (!info || typeof info.id !== 'string' || !Array.isArray(info.factions)) throw new ApiError('The server sent an answer this page could not read.', 200);
  return info;
}

/** What a match did to its models' ratings; nothing for a match that is not rated. */
export async function getMatchRatings(id: string, doFetch: Fetch = theFetch): Promise<MatchRatingsPage> {
  const page = await json<MatchRatingsPage>(doFetch, matchRatingsPath(encodeURIComponent(id)), { headers: { accept: 'application/json' } });
  return { changes: page && Array.isArray(page.changes) ? page.changes : [] };
}

/** A match's commentary notes, from the address the match gives for them. They are a model's words: show them as text. */
export async function getNotes(url: string, doFetch: Fetch = theFetch): Promise<NotesFile> {
  const file = await json<NotesFile>(doFetch, url, { headers: { accept: 'application/json' } });
  if (!file || !Array.isArray(file.notes)) throw new ApiError('The server sent an answer this page could not read.', 200);
  return file;
}

/** Starts a match. One that spends the server's AI credits (a model, a commentary) goes to the admin address, which
 *  Cloudflare Access lets through only for the admin: their sign-in at /admin goes with it as a cookie. */
export async function createMatch(request: CreateMatchBody, doFetch: Fetch = theFetch, admin = false): Promise<CreateMatchResponse | QueuedMatchResponse> {
  const res = await json<CreateMatchResponse | QueuedMatchResponse>(doFetch, admin ? ADMIN_MATCHES_PATH : `${API}/matches`, {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(request),
    cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'no-referrer', redirect: 'manual',
  });
  // A model that is busy: the admin's match waits in the queue and starts when its models are free.
  if (res && 'queued' in res && res.queued && typeof res.queued.id === 'string' && typeof res.why === 'string') return res;
  if (!res || !('id' in res) || typeof res.id !== 'string' || !res.id || typeof res.watchUrl !== 'string') throw new ApiError('The server sent an answer this page could not read.', 200);
  return res;
}

/** Ends a running match at its next wake-up: the admin only (Cloudflare Access checks who asks). */
export async function stopMatch(id: string, doFetch: Fetch = theFetch): Promise<void> {
  await json<unknown>(doFetch, adminStopPath(encodeURIComponent(id)), {
    method: 'POST', cache: 'no-store', credentials: 'same-origin', redirect: 'manual',
  });
}

/** Every tournament, newest first, and the series they belong to. */
export async function listTournaments(doFetch: Fetch = theFetch): Promise<TournamentsPage> {
  const page = await json<TournamentsPage>(doFetch, TOURNAMENTS_PATH, { headers: { accept: 'application/json' } });
  if (!page || !Array.isArray(page.tournaments) || !Array.isArray(page.series)) throw new ApiError('The server sent an answer this page could not read.', 200);
  return page;
}
/** One tournament, whole: standings, games, what is still to come. A 404 when there is no such tournament. */
export const getTournament = (series: string, month: string, doFetch: Fetch = theFetch): Promise<TournamentView> =>
  json<TournamentView>(doFetch, tournamentApiPath(series, month), { headers: { accept: 'application/json' } });
/** Every tournament a model entered, with its place in each. */
export async function modelTournaments(model: string, doFetch: Fetch = theFetch): Promise<ModelTournamentsPage> {
  const page = await json<ModelTournamentsPage>(doFetch, modelTournamentsPath(model), { headers: { accept: 'application/json' } });
  if (!page || !Array.isArray(page.tournaments)) throw new ApiError('The server sent an answer this page could not read.', 200);
  return page;
}

// The admin's tournament calls (behind Cloudflare Access, as the fixtures are).
export async function adminTournaments(doFetch: Fetch = theFetch): Promise<AdminTournamentsPage> {
  const page = await json<AdminTournamentsPage>(doFetch, ADMIN_TOURNAMENTS_PATH, { headers: { accept: 'application/json' } });
  if (!page || !Array.isArray(page.tournaments) || !Array.isArray(page.series)) throw new ApiError('The server sent an answer this page could not read.', 200);
  return page;
}
export const createTournament = (body: CreateTournamentBody, doFetch: Fetch = theFetch): Promise<TournamentView> =>
  json<TournamentView>(doFetch, ADMIN_TOURNAMENTS_PATH, sendJson('POST', body));
export const tournamentAction = (id: string, action: TournamentAction, body: { model: string; reason: string } | Record<string, never> = {}, doFetch: Fetch = theFetch): Promise<TournamentView> =>
  json<TournamentView>(doFetch, `${ADMIN_TOURNAMENTS_PATH}/${encodeURIComponent(id)}/${action}`, sendJson('POST', body));
/** Finished public matches between two of `models` since `since`: the ones a new tournament may count. */
export async function earlierMatches(models: readonly string[], since: number, doFetch: Fetch = theFetch): Promise<EarlierPage['matches']> {
  const page = await json<EarlierPage>(doFetch, `${ADMIN_TOURNAMENTS_PATH}/earlier?models=${models.map(encodeURIComponent).join(',')}&since=${since}`, { headers: { accept: 'application/json' } });
  return Array.isArray(page?.matches) ? page.matches : [];
}

/** The tournament game a match plays, if any: for the match's page. */
export async function getMatchTournament(id: string, doFetch: Fetch = theFetch): Promise<MatchTournamentPage> {
  const page = await json<MatchTournamentPage>(doFetch, matchTournamentPath(id), { headers: { accept: 'application/json' } });
  if (!page || typeof page !== 'object' || !('entry' in page)) throw new ApiError('The server sent an answer this page could not read.', 200);
  return page;
}
