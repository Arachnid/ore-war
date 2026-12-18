// A stand-in for the M3 Worker: serves the built app pages and the API (src/server/api.ts) with canned data, for tests and for
// working on the pages. It runs no matches; scripts/dev-hosted.ts does.
//   npm run build:viewer && npx tsx tests/fake-api.ts [port]     then open http://127.0.0.1:8788/
import { existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { movedTo, pagePath } from '../cloud/src/routes';
import type { AgentsPage, CreateTournamentBody, EarlierMatch, CodeDiff, CodeTree, CreateFixtureBody, CreatePlayerBody, Fixture, FixturesPage, CreateMatchResponse, GalleryPage, MatchInfo, Player, PlayersPage } from '../src/server/api';
import type { NotesFile } from '../src/commentary/notes';
import type { Fleet } from '../src/harness/repo';
import type { Suggestion, SuggestionsPage } from '../src/server/suggest';
import type { SeriesInfo } from '../src/server/series';
import type { CreateEndpointBody, Endpoint, UpdateEndpointBody } from '../viewer/src/app/endpoints';
import type { MatchRatingsPage, ModelRating, ModelRatingPage, ModelSpend, RatingChange, RatingsPage } from '../src/server/ratings';
import type { MatchRequest } from '../src/server/protocol';
import { monthOf, slugOf, tournamentName, type Game, type Tournament } from '../src/server/tournament';
import { labelsFor, matchEntry, modelEntry, summaryOf, viewOf, type MatchFacts } from '../src/server/tournament-view';

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.wasm': 'application/wasm' };

type Side = [name: string, model: string | null, place: number | null, usd: number | null];
/** One match as the API lists it. Places count from 0. A side's `usd` null with a model: no list price is known. */
function info(n: number, daysAgo: number, status: MatchInfo['status'], map: string, seed: number, ticks: number, tickCap: number, sides: Side[], spent = true): MatchInfo {
  const at = Date.UTC(2026, 11, 13 - daysAgo, 18, 30), over = status === 'done' || status === 'failed';
  const usage = { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  return {
    id: fakeId(n), status, created: at, finished: over ? at : null, map, seed, ticks, tickCap, public: true, rated: false,
    factions: sides.map(([name, model, place]) => ({ name, adapter: model ? 'devbox' : 'scripted', model, place })),
    spend: spent ? sides.map(([name, model, , usd]) => ({ name, model: model ?? 'scripted', usage, usd })) : null,
    replayUrl: over ? `/api/matches/${fakeId(n)}/replay` : null, error: status === 'failed' ? 'the model could not be used' : null, commentary: null,
  };
}
/** Match ids as the Worker makes them: 16 letters and digits. */
export const fakeId = (n: number): string => `m${String(n).padStart(15, '0')}`;

/** Seven finished matches, newest first: a win, a draw, a four-way, a failure, one with odd text in its names. */
export function cannedMatches(): MatchInfo[] {
  return [
    info(107, 0, 'done', 'faultline', 7, 4312, 6000, [['red', 'claude-opus-5-5', 0, 6.42], ['blue', 'claude-sonnet-5-5', 1, 2.18]]),
    info(106, 1, 'done', 'faultline', 3, 6000, 6000, [['red', 'claude-sonnet-5-5', 0, 3.05], ['blue', 'gpt-x', 0, null]]),
    info(105, 2, 'done', 'ridge-four', 11, 9000, 9000, [['red', 'claude-opus-5-5', 1, 9.1], ['blue', null, 3, 0], ['amber', 'claude-sonnet-5-5', 0, 4.4], ['green', null, 1, 0]]),
    info(104, 3, 'failed', 'highlands', 1, 300, 3000, [['red', 'claude-opus-5-5', null, 0.31], ['blue', null, null, 0]]),
    info(103, 4, 'done', 'faultline', 5, 2788, 3000, [['<img src=x onerror="window.__xss=1">', '<b>bold</b>', 1, 1.5], ['blue', null, 0, 0]]),
    info(102, 5, 'done', 'highlands', 2, 6000, 6000, [['red', null, 0, 0], ['blue', null, 0, 0], ['amber', null, 2, 0]], false),
    info(101, 6, 'done', 'ridge-four', 9, 5120, 6000, [['red', null, 1, 0], ['blue', null, 0, 0]]),
  ];
}
const rating = (model: string, value: number, spread: number, wins: number, draws: number, losses: number): ModelRating => ({
  model, rating: value, spread, mu: 25, sigma: spread / 120, matches: wins + draws + losses, wins, draws, losses, lastPlayed: Date.UTC(2026, 11, 13, 18, 30),
});
export function cannedRatings(): ModelRating[] {
  return [rating('claude-opus-5-5', 1104, 212, 3, 1, 0), rating('claude-sonnet-5-5', 1010, 240, 1, 1, 2), rating('scripted', 962, 198, 0, 0, 2)];
}
/** A model's rated matches, newest first: its rating climbing to where it stands, the uncertainty narrowing. */
export function cannedHistory(m: ModelRating): RatingChange[] {
  return Array.from({ length: m.matches }, (_, i): RatingChange => {
    const left = m.matches - 1 - i; // matches still to come after this one
    return {
      ...(i % 2 ? { match: fakeId(100 + left) } : { match: `${fakeId(700)}.${i}`, series: fakeId(700) }), finished: m.lastPlayed - i * 86_400_000, model: m.model, factions: ['red'], place: i % 2, result: i % 2 ? 'lost' : 'won', opponents: ['gpt-x'],
      before: m.rating - 30 * (i + 1) + (i % 2 ? 50 : 0), after: m.rating - 30 * i, mu: 25, sigma: m.sigma * (1 + 0.15 * i),
    };
  });
}
/** Models with no rated series yet, by their tentative line. */
export function cannedUnranked(): ModelRating[] {
  return [rating('moonshotai/kimi-k3.1-pro', 1031, 262, 2, 0, 0), rating('google/gemini-3.5-flash', 978, 251, 1, 2, 2)];
}
/** Public players: one that has played (unranked), one that has not. Labels and lines for the pages. */
export function cannedPublicPlayers(): Player[] {
  const p = (model: string, label: string, vendor: string, tier: Player['tier'], description: string | null): Player => ({
    model, repo: model.replace(/[^a-z0-9]+/g, '-'), label, vendor, tier, enabled: true, note: null, description, narrate: false, effort: null, created: Date.UTC(2026, 11, 13),
  });
  return [p('moonshotai/kimi-k3.1-pro', 'Kimi K3.1 Pro', 'Moonshot AI', 'mid', 'Mid-tier model from Moonshot AI.'), p('openai/gpt-6-luna', 'GPT-6 Luna', 'OpenAI', 'cheap', null)];
}
/** Two tournaments: the Frontier Cup of November, finished (Sonnet won the final), and the Open Weights Cup of
 *  December, in its last Swiss round (one game live, one replaying a void match) with the final to come. */
export function cannedTournaments(now = Date.now()): Tournament[] {
  let n = 0;
  const g = (stage: Game['stage'], round: number, slot: number, a: string, b: string | null, status: Game['status'], winner: string | null, matchId: string | null = null, over: Partial<Game> = {}): Game =>
    ({ id: `g${++n}`, stage, round, slot, a, b, status, winner, matchId, fixtureId: null, replayOf: null, started: matchId ? now - 3_600_000 : null, note: null, ...over });
  const schedule = { concurrent: 1, gapMinutes: 0, window: null, timeZone: 'Europe/London' };
  const match = { map: 'random-2p', tickCap: null, spendCapUsd: null };
  const [opus, sonnet, gpt, kimi] = ['anthropic/claude-opus-5.5', 'anthropic/claude-sonnet-5.5', 'openai/gpt-5.5', 'moonshotai/kimi-k3.1-pro'];
  const frontier: Tournament = {
    id: 't1', series: { slug: 'frontier-cup', name: 'Frontier Cup', description: 'the biggest models from each lab' }, month: '2026-11', name: 'Frontier Cup Nov 2026',
    status: 'done', startAt: Date.UTC(2026, 10, 3, 9), created: Date.UTC(2026, 10, 1), finished: Date.UTC(2026, 10, 5, 20),
    config: { entrants: [opus, sonnet, gpt, kimi], rounds: 2, playoff: 2, commentary: 'playoffs', schedule, match, earlier: null }, withdrawn: [], winner: sonnet,
    games: [g('swiss', 1, 0, opus, kimi, 'done', opus, fakeId(101)), g('swiss', 1, 1, sonnet, gpt, 'done', sonnet, fakeId(102)), g('swiss', 2, 0, opus, sonnet, 'done', opus, fakeId(103)),
      g('swiss', 2, 1, gpt, kimi, 'done', gpt, fakeId(104)), g('playoff', 1, 0, opus, sonnet, 'done', sonnet, fakeId(105))],
  };
  const [luna, glm, llama] = ['openai/gpt-6-luna', 'z-ai/glm-5.3', 'custom-lab/llama-4'];
  const void1 = g('swiss', 2, 1, luna, llama, 'void', null, fakeId(106), { note: 'Void: provider outage' });
  const open: Tournament = {
    id: 't2', series: { slug: 'open-weights-cup', name: 'Open Weights Cup', description: 'open-weights and low-cost models' }, month: '2026-12', name: 'Open Weights Cup Dec 2026',
    status: 'running', startAt: now - 86_400_000, created: now - 2 * 86_400_000, finished: null,
    config: { entrants: [kimi, luna, glm, llama], rounds: 2, playoff: 2, commentary: 'playoffs', schedule: { ...schedule, concurrent: 2 }, match, earlier: null }, withdrawn: [], winner: null,
    games: [g('swiss', 1, 0, kimi, luna, 'done', kimi, fakeId(107)), g('swiss', 1, 1, glm, llama, 'done', glm, fakeId(101)), g('swiss', 2, 0, kimi, glm, 'live', null, fakeId(200)),
      void1, g('swiss', 2, 1, luna, llama, 'waiting', null, null, { replayOf: void1.id, note: 'Replay of a void match' })],
  };
  return [open, frontier];
}
/** A model's single matches, newest first: what each did to its tentative line. */
export function cannedSingles(m: ModelRating): RatingChange[] {
  const results: RatingChange['result'][] = ['won', 'drew', 'lost'];
  return Array.from({ length: Math.min(m.matches, 3) }, (_, i): RatingChange => ({
    match: fakeId(107 - i), finished: m.lastPlayed - i * 3_600_000, model: m.model, factions: ['red'], place: i === 2 ? 1 : 0, result: results[i],
    opponents: [i ? 'scripted' : 'google/gemini-3.5-flash'], before: m.rating - 20 * (i + 1), after: m.rating - 20 * i, mu: 25, sigma: m.sigma * (1 + 0.1 * i),
  }));
}
/** A rated series of three setups from two models and one from a third. */
export function cannedSeries(): SeriesInfo {
  const t = (wins: number, draws: number, losses: number, lo: number, hi: number, verdict: 'ahead' | 'behind' | 'even') => {
    const n = wins + draws + losses;
    return { n, wins, draws, losses, score: (wins + draws / 2) / n, interval: { lo, hi }, margin: { mean: 0, lo: -10, hi: 10 }, verdict };
  };
  return {
    id: fakeId(700), created: Date.UTC(2026, 11, 13, 10), fileUrl: `/api/series/${fakeId(700)}/file`,
    summary: {
      version: 1, maps: ['faultline', 'ridge'], seeds: 8, firstSeed: 1, ticks: 4000, rules: {}, games: 32,
      entries: [
        { id: 'claude-opus-5-5#1', model: 'claude-opus-5-5', prep: 'p1', ...t(40, 8, 16, 0.5, 0.74, 'ahead'), series: { ahead: 2, even: 0, behind: 0 } },
        { id: 'claude-sonnet-5-5#1', model: 'claude-sonnet-5-5', prep: 'p2', ...t(20, 10, 34, 0.25, 0.5, 'even'), series: { ahead: 0, even: 1, behind: 1 } },
        { id: 'gpt-x#1', model: 'gpt-x', prep: 'p3', ...t(10, 6, 16, 0.24, 0.58, 'even'), series: { ahead: 0, even: 1, behind: 0 } },
      ],
      pairs: [
        { a: 'claude-opus-5-5#1', b: 'claude-sonnet-5-5#1', ...t(22, 4, 6, 0.58, 0.86, 'ahead'), rated: true },
        { a: 'claude-sonnet-5-5#1', b: 'gpt-x#1', ...t(14, 6, 12, 0.36, 0.68, 'even'), rated: true },
        { a: 'claude-opus-5-5#1', b: 'gpt-x#1', ...t(4, 2, 4, 0.24, 0.76, 'even'), rated: false },
      ],
      models: [
        { a: 'claude-opus-5-5', b: 'claude-sonnet-5-5', ...t(22, 4, 6, 0.58, 0.86, 'ahead'), series: { ahead: 1, even: 0, behind: 0 } },
        { a: 'claude-sonnet-5-5', b: 'gpt-x', ...t(14, 6, 12, 0.36, 0.68, 'even'), series: { ahead: 0, even: 1, behind: 0 } },
      ],
    },
  };
}
/** A commentary's notes: a summary and three notes in tick order, one with markup in it to show it stays text. */
export function cannedNotes(): NotesFile {
  return {
    version: 1, replay: 'a'.repeat(64), author: 'claude-opus-5-5', summary: 'Red built fighters early and blue never recovered.', tagline: 'Early fighters, dry factory',
    notes: [
      { id: 1, tick: 500, kind: 'combat', title: 'First wave', text: 'Red reaches the pass.' },
      { id: 2, tick: 1600, kind: 'economy', title: 'Dry factory', text: 'Blue runs out of <b>ore</b>.' },
      { id: 3, tick: 4250, endTick: 4312, kind: 'turning-point', title: 'The end', text: 'The base falls.' },
    ],
  };
}
export function cannedSuggestions(): Suggestion[] {
  return [
    { a: 'openai/gpt-5.5', b: 'anthropic/claude-sonnet-5.5', score: 1.1, quality: 0.8, shown: [1000, 1000], rated: [false, false], met: 0, record: [0, 0, 0], lastMet: null, reasons: ['Never met', 'Close on form'] },
    { a: 'anthropic/claude-opus-5.5', b: 'openai/gpt-5.5', score: 0.6, quality: 0.5, shown: [1080, 1010], rated: [true, false], met: 2, record: [1, 1, 0], lastMet: 1_797_000_000_000, reasons: ['Close on form', 'Met 2 times: 1-1'] },
  ];
}

/** A few players: two catalogue models, one held back, and one on a custom endpoint. */
export function cannedPlayers(): Player[] {
  const p = (model: string, label: string, vendor: string, tier: Player['tier'], enabled = true, note: string | null = null): Player => ({ model, repo: model.toLowerCase().replace(/[^a-z0-9]+/g, '-'), label, vendor, tier, enabled, note, description: null, narrate: false, effort: null, created: 1_797_000_000_000 });
  return [
    p('anthropic/claude-opus-5.5', 'Claude Opus 5.5', 'Anthropic', 'frontier'),
    p('openai/gpt-5.5', 'GPT-5.5', 'OpenAI', 'frontier'),
    p('anthropic/claude-sonnet-5.5', 'Claude Sonnet 5.5', 'Anthropic', 'mid'),
    p('z-ai/glm-5.3', 'GLM 5.3', 'Z.ai', 'mid', false, 'OpenCode cannot drive it yet'),
    p('custom-lab/llama-4', 'Llama 4 (lab)', 'Lab', 'cheap'),
  ];
}

export function cannedRunning(): MatchInfo[] {
  return [info(108, 0, 'running', 'highlands', 4, 1200, 6000, [['red', 'claude-opus-5-5', null, 1.1], ['blue', 'claude-opus-5-5', null, 1.1]])];
}

export interface FakeApi {
  server: http.Server; url: string;
  /** What the gallery lists; change these between page loads to stage a case. */
  matches: MatchInfo[]; running: MatchInfo[]; pageSize: number;
  /** What the standings show; `ratingsError` makes GET /api/ratings answer 500 with that message. */
  ratings: ModelRating[]; ratingsError: string | null;
  /** Models with no rated series yet (tentative lines), and the players (GET /api/players; `playersError` fails it). */
  unranked: ModelRating[]; publicPlayers: Player[]; playersError: string | null;
  /** What /api/ratings/model says each model spent; none by default. */
  modelSpend: Record<string, ModelSpend>;
  /** The scheduled matches. `adminRefusal` makes every admin call answer with that status, as a server does to a
   *  request Cloudflare Access did not sign in (401) or with Access not set up (403). */
  /** The tournaments (GET /api/tournaments and the rest), made with the format's own logic. */
  tournaments: Tournament[];
  /** What GET /api/admin/tournaments/earlier answers, and every tournament made and action asked for, in order. */
  earlier: EarlierMatch[]; tournamentPosts: CreateTournamentBody[]; tournamentActions: string[];
  fixtures: Fixture[]; endpoints: (Endpoint & { key?: string })[]; players: Player[]; adminRefusal: { status: number; error: string } | null;
  /** A replay file served for every finished match; without one, a replay is a 501. */
  replay: Uint8Array | null;
  /** What GET /api/models/fleet answers, by model; a model not here is a 404 (no repository). */
  fleets: Record<string, Fleet>;
  /** What GET /api/matches/:id/agents answers for every match; null: a 404, as a match with no replay gets. */
  agents: AgentsPage | null;
  /** What GET /api/matches/:id/code/:side answers, by `path` (a folder's tree, or a file's text); a missing path is a 404. */
  code: Record<string, CodeTree | string>;
  /** What GET /api/matches/:id/diff/:side answers, by commit; a missing commit is a 404. */
  diffs: Record<string, CodeDiff>;
  /** When set, GET /api/matches answers 500 with this message. */
  listError: string | null;
  /** When set, POST /api/matches (and /api/admin/matches) answers 400 with this message. */
  createError: string | null;
  /** Every match request received, parsed, in order. */
  posts: MatchRequest[]; fixturePosts: CreateFixtureBody[]; endpointPatches: UpdateEndpointBody[];
  /** What GET /api/admin/suggestions answers. */
  suggestions: Suggestion[];
  /** What GET /api/admin/gateway-cap answers: the gateway's spend cap per match, or null for none. */
  gatewayCap: number | null;
  /** Commentaries asked for afterwards, in order. */
  commentaryPosts: { id: string; model: string }[];
  /** The address each match request went to (/api/matches or /api/admin/matches), in step with `posts`. */
  paths: string[];
  /** When true, /api/admin/matches answers as Cloudflare Access does to someone it has not signed in: a redirect to its sign-in page. */
  signedOut: boolean;
  /** Whether GET /api/admin/me lets the visitor in, as Cloudflare Access does the signed-in admin; else Access's redirect. */
  admin: boolean;
  /** Matches whose video was asked to be made again, in order. */
  videoPosts: string[];
  /** Every request line received ("GET /path?query"), to check nothing secret reached an address. */
  requests: string[];
  /** The matches the admin asked to stop (POST /api/admin/matches/:id/stop), in order. */
  stops: string[];
  close(): Promise<void>;
}

export async function startFakeApi(dist: string, port = 0): Promise<FakeApi> {
  const root = resolve(dist);
  let next = 200;
  const api: FakeApi = {
    server: http.createServer((req, res) => { void handle(req, res); }), url: '',
    matches: cannedMatches(), running: cannedRunning(), pageSize: 3, ratings: cannedRatings(), ratingsError: null, unranked: cannedUnranked(), tournaments: cannedTournaments(), earlier: [], tournamentPosts: [], tournamentActions: [], publicPlayers: cannedPublicPlayers(), playersError: null, modelSpend: {}, replay: null, fleets: {}, agents: null, code: {}, diffs: {}, fixtures: [], endpoints: [], players: cannedPlayers(), adminRefusal: null, listError: null, createError: null, posts: [], fixturePosts: [], endpointPatches: [], commentaryPosts: [], suggestions: cannedSuggestions(), gatewayCap: null, paths: [], signedOut: false, admin: false, videoPosts: [], requests: [], stops: [],
    close: () => new Promise((ok) => { api.server.close(() => ok()); api.server.closeAllConnections(); }),
  };
  const send = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const read = (req: http.IncomingMessage) => new Promise<string>((ok) => { let s = ''; req.on('data', (c) => { s += c; }); req.on('end', () => ok(s)); });

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://fake');
    const path = url.pathname, method = req.method ?? 'GET';
    api.requests.push(`${method} ${req.url}`);
    if (path === '/api/models/fleet' && method === 'GET') {
      const fleet = api.fleets[url.searchParams.get('name') ?? ''];
      return fleet ? send(res, 200, fleet) : send(res, 404, { error: 'that model has no repository yet' });
    }
    if (path === '/api/matches' && method === 'GET') {
      if (api.listError) return send(res, 500, { error: api.listError });
      const from = Number(url.searchParams.get('cursor') ?? 0) || 0;
      // `scripted=no` leaves out the matches a scripted faction played, as the Worker does.
      // `void=no` leaves out void matches, as the Worker does.
      const modelsOnly = url.searchParams.get('scripted') === 'no', noVoid = url.searchParams.get('void') === 'no';
      const kept = (m: MatchInfo) => (!modelsOnly || m.factions.every((f) => f.adapter !== 'scripted')) && !(noVoid && m.void);
      // `commentary=yes` keeps only the finished matches whose commentary left a cut; `limit` sets the page's size.
      const cutOnly = url.searchParams.get('commentary') === 'yes', size = Number(url.searchParams.get('limit')) || api.pageSize;
      // `min` keeps the matches scored at least that; `sort=interest` puts the richest first (unscored last), as the Worker does.
      const min = Number(url.searchParams.get('min')) || 0, rich = (m: MatchInfo) => m.interest?.score ?? -1;
      const listed = api.matches.filter((m) => kept(m) && (!cutOnly || (m.status === 'done' && !!m.commentary?.shotsUrl)) && (!min || rich(m) >= min));
      if (url.searchParams.get('sort') === 'interest') listed.sort((a, b) => rich(b) - rich(a));
      const page: GalleryPage = { matches: listed.slice(from, from + size), cursor: from + size < listed.length ? String(from + size) : null };
      if (from === 0) page.running = api.running.filter(kept);
      return send(res, 200, page);
    }
    if (path === '/api/ratings' && method === 'GET') {
      if (api.ratingsError) return send(res, 500, { error: api.ratingsError });
      const page: RatingsPage = { models: api.ratings, matches: api.ratings.reduce((n, m) => n + m.matches, 0) / 2, unranked: api.unranked };
      return send(res, 200, page);
    }
    if (path === '/api/players' && method === 'GET') {
      if (api.playersError) return send(res, 500, { error: api.playersError });
      return send(res, 200, { players: api.publicPlayers } satisfies PlayersPage);
    }
    if (path === '/api/ratings/model' && method === 'GET') {
      if (api.ratingsError) return send(res, 500, { error: api.ratingsError });
      const name = url.searchParams.get('name');
      const at = api.ratings.findIndex((m) => m.model === name), waiting = api.unranked.findIndex((m) => m.model === name);
      const player = api.publicPlayers.find((p) => p.model === name) ?? null;
      if (at < 0 && waiting < 0 && !player) return send(res, 404, { error: 'no matches for this model' });
      const ranked = at < 0 ? null : api.ratings[at], tentative = ranked ?? (waiting < 0 ? null : api.unranked[waiting]);
      const page: ModelRatingPage = {
        model: ranked, position: ranked ? at + 1 : null, history: ranked ? cannedHistory(ranked) : [],
        tentative, tentativePosition: !ranked && tentative ? waiting + 1 : null, matches: tentative ? cannedSingles(tentative) : [], player,
        spend: api.modelSpend[name ?? ''] ?? null,
        // Its single matches with a cut, as the Worker lists them.
        commentated: (tentative ? cannedSingles(tentative) : []).map((c) => c.match).filter((id) => api.matches.some((m) => m.id === id && m.status === 'done' && !!m.commentary?.shotsUrl)),
      };
      return send(res, 200, page);
    }
    if (path.startsWith('/api/admin/tournaments')) {
      if (api.adminRefusal) return send(res, api.adminRefusal.status, { error: api.adminRefusal.error });
      const now = Date.now(), values = new Map<string, Map<string, number>>(), labels = new Map([...cannedPlayers(), ...api.publicPlayers].map((p) => [p.model, p.label]));
      const view = (t: Tournament) => viewOf(t, now, values, new Map(), labels);
      if (path === '/api/admin/tournaments' && method === 'GET') {
        const series = [...new Map(api.tournaments.map((t) => [t.series.slug, t.series])).values()].sort((a, b) => a.name.localeCompare(b.name));
        return send(res, 200, { tournaments: api.tournaments.map(view), series });
      }
      if (path === '/api/admin/tournaments' && method === 'POST') {
        const body = JSON.parse(await read(req)) as CreateTournamentBody;
        api.tournamentPosts.push(body);
        if (api.createError) return send(res, 400, { error: api.createError });
        const series = 'slug' in body.series ? api.tournaments.find((t) => t.series.slug === (body.series as { slug: string }).slug)!.series : { slug: slugOf(body.series.name), name: body.series.name, description: body.series.description ?? null };
        const month = monthOf(body.startAt, body.schedule.timeZone);
        const t: Tournament = { id: `t${api.tournaments.length + 1}`, series, month, name: tournamentName(series.name, month), status: 'scheduled', startAt: body.startAt, created: now, finished: null, winner: null, withdrawn: [], games: [],
          config: { entrants: body.entrants, rounds: body.rounds, playoff: body.playoff, commentary: body.commentary, schedule: body.schedule, match: { map: 'random-2p', tickCap: null, spendCapUsd: null }, earlier: body.earlier ?? null } };
        api.tournaments.push(t);
        return send(res, 201, view(t));
      }
      if (path === '/api/admin/tournaments/earlier' && method === 'GET') {
        const models = (url.searchParams.get('models') ?? '').split(',');
        return send(res, 200, { matches: api.earlier.filter((m) => models.includes(m.a) && models.includes(m.b)) });
      }
      const act = /^\/api\/admin\/tournaments\/([^/]+)\/([a-z]+)$/.exec(path);
      const t = act && api.tournaments.find((x) => x.id === act[1]);
      if (!t || method !== 'POST') return send(res, 404, { error: 'no such tournament' });
      const got = await read(req);
      api.tournamentActions.push(`${act![2]} ${t.id}${got && got !== '{}' ? ` ${got}` : ''}`);
      if (act![2] === 'pause') t.status = 'paused';
      if (act![2] === 'resume') t.status = 'running';
      if (act![2] === 'cancel') t.status = 'cancelled';
      return send(res, 200, view(t));
    }
    if (path.startsWith('/api/tournaments') && method === 'GET') {
      const now = Date.now(), values = new Map<string, Map<string, number>>(), shown = api.tournaments.filter((t) => t.status !== 'cancelled');
      const labels = new Map([...cannedPlayers(), ...api.publicPlayers].map((p) => [p.model, p.label]));
      if (path === '/api/tournaments') {
        const series = [...new Map(shown.map((t) => [t.series.slug, t.series])).values()].sort((a, b) => a.name.localeCompare(b.name));
        return send(res, 200, { tournaments: shown.map((t) => summaryOf(t, now, values)), series });
      }
      if (path === '/api/tournaments/model') {
        const model = url.searchParams.get('name') ?? '', mine = shown.filter((t) => t.config.entrants.includes(model));
        return send(res, 200, { tournaments: mine.map((t) => modelEntry(t, model, now, values)), labels: labelsFor(mine, labels) });
      }
      if (path === '/api/tournaments/match') {
        const id = url.searchParams.get('id') ?? '', t = shown.find((x) => x.games.some((g) => g.matchId === id));
        return send(res, 200, { entry: t ? matchEntry(t, id, values, labels) : null, labels: t ? labelsFor([t], labels) : {} });
      }
      const t = shown.find((x) => path === `/api/tournaments/${x.series.slug}/${x.month}`);
      if (!t) return send(res, 404, { error: 'no such tournament' });
      const facts: MatchFacts = new Map(t.games.filter((x) => x.matchId).map((x) => [x.matchId!, { status: x.status === 'live' ? 'running' : 'done', commentary: x.stage === 'playoff', tagline: null, void: x.status === 'void' ? 'provider outage' : null }]));
      return send(res, 200, viewOf(t, now, values, facts, labels));
    }
    if (path === '/api/series' && method === 'GET') return send(res, 200, { series: [cannedSeries()] });
    const oneSeries = /^\/api\/series\/([^/]+)$/.exec(path);
    if (oneSeries && method === 'GET') return oneSeries[1] === fakeId(700) ? send(res, 200, cannedSeries()) : send(res, 404, { error: 'no such series' });
    if ((path === '/api/matches' || path === '/api/admin/matches') && method === 'POST') {
      if (path === '/api/admin/matches' && api.signedOut) { await read(req); res.writeHead(302, { location: 'https://team.cloudflareaccess.com/cdn-cgi/access/login' }); return void res.end(); }
      let body: MatchRequest;
      try { body = JSON.parse(await read(req)); } catch { return send(res, 400, { error: 'the request is not JSON' }); }
      api.posts.push(body);
      api.paths.push(path);
      if (api.createError) return send(res, 400, { error: api.createError });
      if (!body || typeof body.map !== 'string' || !Array.isArray(body.factions) || body.factions.length < 2) return send(res, 400, { error: 'a match needs a map and at least two factions' });
      const id = fakeId(++next);
      api.running.unshift({
        id, status: 'starting', created: Date.now(), finished: null, map: body.map, seed: body.seed ?? 1, ticks: 0, tickCap: body.rules?.tickCap ?? null, public: true, rated: false,
        factions: body.factions.map((f) => ({ name: f.name, adapter: f.adapter, model: f.model ?? null, place: null })), spend: null, replayUrl: null, error: null, commentary: null,
      });
      const created: CreateMatchResponse = { id, watchUrl: `/m/${id}` };
      return send(res, 201, created);
    }
    const code = /^\/api\/matches\/([^/]+)\/code\/(\d+)$/.exec(path);
    if (code && method === 'GET') {
      const got = api.code[url.searchParams.get('path') ?? ''];
      if (got === undefined) return send(res, 404, { error: 'that is not in this commit' });
      if (typeof got !== 'string') return send(res, 200, got);
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }); res.end(got); return;
    }
    const diff = /^\/api\/matches\/([^/]+)\/diff\/(\d+)$/.exec(path);
    if (diff && method === 'GET') {
      const got = api.diffs[url.searchParams.get('commit') ?? ''];
      return got ? send(res, 200, got) : send(res, 404, { error: 'that is the commit the side started from' });
    }
    const one = /^\/api\/matches\/([^/]+)(\/replay|\/live|\/notes|\/ratings|\/agents|\/poster)?$/.exec(path);
    if (one) {
      const id = decodeURIComponent(one[1]), match = [...api.running, ...api.matches].find((m) => m.id === id);
      if (!match) return send(res, 404, { error: 'no such match' });
      if (!one[2] && method === 'GET') return send(res, 200, match);
      if (one[2] === '/agents' && method === 'GET') return api.agents ? send(res, 200, api.agents) : send(res, 404, { error: 'this match has no replay yet' });
      if (one[2] === '/notes' && method === 'GET') return match.commentary?.notesUrl ? send(res, 200, cannedNotes()) : send(res, 404, { error: 'this match has no commentary' });
      if (one[2] === '/ratings' && method === 'GET') {
        const page: MatchRatingsPage = { changes: match.rated ? match.factions.filter((f) => f.model).map((f, i): RatingChange => ({
          match: id, finished: match.finished ?? 0, model: f.model!, factions: [f.name], place: f.place ?? 0, result: f.place ? 'lost' : 'won', opponents: [], before: 1000, after: 1000 + (i ? -18 : 24), mu: 25, sigma: 5,
        })) : [] };
        return send(res, 200, page);
      }
      if (one[2] === '/poster' && method === 'GET') {
        // Any picture will do: a grey pixel, for the poster and for the overview beside it.
        if (url.searchParams.get('view') === 'overview' ? !match.overviewUrl && !match.posterUrl : !match.posterUrl) return send(res, 404, { error: 'this match has no poster yet' });
        res.writeHead(200, { 'content-type': 'image/png' });
        res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==', 'base64'));
        return;
      }
      if (one[2] === '/replay' && method === 'GET' && api.replay) { res.writeHead(200, { 'content-type': 'application/gzip' }); res.end(api.replay); return; }
      return send(res, 501, { error: 'the fake API has no replays or live stream' });
    }
    if (path === '/api/admin/endpoints' || path.startsWith('/api/admin/endpoints/')) {
      if (api.adminRefusal) return send(res, api.adminRefusal.status, { error: api.adminRefusal.error });
      const view = ({ key, ...e }: Endpoint & { key?: string }): Endpoint => ({ ...e, hasKey: !!key });
      const slug = decodeURIComponent(path.slice('/api/admin/endpoints/'.length));
      if (path === '/api/admin/endpoints') {
        if (method === 'GET') return send(res, 200, { endpoints: [...api.endpoints].sort((a, b) => a.slug.localeCompare(b.slug)).map(view) });
        const body = JSON.parse(await read(req)) as CreateEndpointBody;
        if (api.endpoints.some((e) => e.slug === body.slug)) return send(res, 409, { error: 'an endpoint with that slug exists' });
        const made = { slug: body.slug, name: body.name, baseUrl: body.baseUrl, enabled: body.enabled, hasKey: false, created: Date.now(), key: body.key };
        api.endpoints.push(made);
        return send(res, 201, view(made));
      }
      const found = api.endpoints.find((e) => e.slug === slug);
      if (!found) return send(res, 404, { error: 'no such endpoint' });
      if (method === 'DELETE') { api.endpoints = api.endpoints.filter((e) => e !== found); return send(res, 200, { ok: true }); }
      if (method === 'PATCH') {
        const body = JSON.parse(await read(req)) as UpdateEndpointBody;
        api.endpointPatches.push(body);
        Object.assign(found, { ...body, key: body.key === null ? undefined : body.key ?? found.key });
        return send(res, 200, view(found));
      }
      return send(res, 200, view(found));
    }
    const late = /^\/api\/admin\/matches\/([^/]+)\/commentary$/.exec(path);
    if (late && method === 'POST') {
      const body = JSON.parse(await read(req)) as { model: string };
      if (api.adminRefusal) return send(res, api.adminRefusal.status, { error: api.adminRefusal.error });
      api.commentaryPosts.push({ id: late[1], model: body.model });
      if (api.createError) return send(res, 409, { error: api.createError });
      return send(res, 202, { ok: true, model: body.model });
    }
    if (path === '/api/admin/me' && method === 'GET') {
      if (!api.admin) { res.writeHead(302, { location: 'https://team.cloudflareaccess.com/cdn-cgi/access/login' }); return void res.end(); }
      return send(res, 200, { admin: true });
    }
    const video = /^\/api\/admin\/matches\/([^/]+)\/video$/.exec(path);
    if (video && method === 'POST') { await read(req); api.videoPosts.push(video[1]); return send(res, 202, { ok: true }); }
    const halt = /^\/api\/admin\/matches\/([^/]+)\/stop$/.exec(path);
    if (halt && method === 'POST') {
      await read(req);
      if (!api.admin) { res.writeHead(302, { location: 'https://team.cloudflareaccess.com/cdn-cgi/access/login' }); return void res.end(); }
      api.stops.push(decodeURIComponent(halt[1]));
      return send(res, 202, { ok: true });
    }
    if (path === '/api/admin/gateway-cap' && method === 'GET') return send(res, 200, { matchUsd: api.gatewayCap });
    if (path === '/api/admin/suggestions' && method === 'GET') {
      if (api.adminRefusal) return send(res, api.adminRefusal.status, { error: api.adminRefusal.error });
      return send(res, 200, { suggestions: api.suggestions } satisfies SuggestionsPage);
    }
    if (path === '/api/admin/players' || path.startsWith('/api/admin/players/')) {
      const body = method === 'POST' || method === 'PATCH' ? JSON.parse(await read(req)) : null;
      if (api.adminRefusal) return send(res, api.adminRefusal.status, { error: api.adminRefusal.error });
      if (path === '/api/admin/players') {
        if (method === 'GET') return send(res, 200, { players: api.players } satisfies PlayersPage);
        const asked = body as CreatePlayerBody;
        if (api.players.some((p) => p.model === asked.model)) return send(res, 409, { error: `${asked.model} is already a player` });
        const made: Player = { model: asked.model, repo: asked.model.toLowerCase().replace(/[^a-z0-9]+/g, '-'), label: asked.label, vendor: asked.vendor, tier: asked.tier, enabled: asked.enabled !== false, note: asked.note ?? null, description: asked.description ?? null, narrate: asked.narrate ?? false, effort: asked.effort ?? null, created: Date.now() };
        api.players.push(made);
        return send(res, 201, made);
      }
      const found = api.players.find((p) => p.repo === decodeURIComponent(path.split('/')[4]));
      if (!found) return send(res, 404, { error: 'no such player' });
      if (method === 'DELETE') { api.players = api.players.filter((p) => p !== found); res.writeHead(204); res.end(); return; }
      if (method === 'PATCH') { Object.assign(found, body); return send(res, 200, found); }
      return send(res, 200, found);
    }
    if (path === '/api/fixtures' && method === 'GET') return send(res, 200, { fixtures: api.fixtures.filter((f) => f.public && f.status === 'scheduled').sort((a, b) => a.runAt - b.runAt) } satisfies FixturesPage);
    if (path === '/api/admin/fixtures' || path.startsWith('/api/admin/fixtures/')) {
      const body = method === 'POST' ? await read(req) : '';
      if (api.adminRefusal) return send(res, api.adminRefusal.status, { error: api.adminRefusal.error });
      const id = path.split('/')[4];
      if (!id && method === 'GET') return send(res, 200, { fixtures: api.fixtures } satisfies FixturesPage);
      if (!id && method === 'POST') {
        const asked = JSON.parse(body) as CreateFixtureBody;
        api.fixturePosts.push(asked);
        if (api.createError) return send(res, 400, { error: api.createError });
        const made: Fixture = {
          id: fakeId(800 + api.fixtures.length), created: Date.now(), runAt: asked.runAt, status: 'scheduled', map: asked.match.map, tickCap: asked.match.rules?.tickCap ?? null,
          factions: asked.match.factions.map((f) => ({ name: f.name, adapter: f.adapter, model: f.model ?? null })), commentary: asked.match.commentary?.model ?? null, public: true, matchId: null, error: null,
        };
        api.fixtures.push(made);
        return send(res, 201, made);
      }
      const found = api.fixtures.find((f) => f.id === id);
      if (method !== 'DELETE' || !found) return send(res, 404, { error: 'no such fixture' });
      if (found.status !== 'scheduled') return send(res, 409, { error: `this fixture is ${found.status}, not scheduled` });
      found.status = 'cancelled';
      res.writeHead(204); res.end(); return;
    }
    if (path.startsWith('/api/')) return send(res, 404, { error: 'not found' });
    // The Worker's page routes; `/new` is new.html and `/matches` is matches.html, as the assets serve them.
    const to = pagePath(path, url.searchParams, '/index.html', '/home.html', '/match.html');
    const moved = movedTo(path, url.searchParams);
    if (moved) { res.writeHead(301, { location: moved }); res.end(); return; }
    // A page's address without .html, as the assets serve it.
    const file = resolve(root, '.' + (/^\/[a-z-]+$/.test(to) && existsSync(resolve(root, `.${to}.html`)) ? `${to}.html` : to));
    if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  }

  await new Promise<void>((ok, fail) => { api.server.once('error', fail); api.server.listen(port, '127.0.0.1', () => ok()); });
  api.url = `http://127.0.0.1:${(api.server.address() as AddressInfo).port}`;
  return api;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dist = join(fileURLToPath(new URL('..', import.meta.url)), 'viewer', 'dist');
  if (!existsSync(join(dist, 'home.html'))) { console.error('Build the pages first: npm run build:viewer'); process.exit(1); }
  void startFakeApi(dist, Number(process.argv[2] ?? 8788)).then((api) => { console.log(`Ore Wars pages with a fake API: ${api.url}/   (Ctrl-C to stop)`); });
}
