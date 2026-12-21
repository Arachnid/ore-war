// The hosted app's API: what the Worker (cloud/) and its local stand-in (scripts/dev-hosted.ts) serve under /api,
// and what the app pages and the viewer's live mode expect. Types and constants only, with nothing from Node or
// Workers, like protocol.ts beside it, so every side imports this file and there is one description of the wire.
import type { AdapterName, ErrorReply, FactionSpend, MatchRequest, RunnerEvent } from './protocol';
import type { CommentaryPlan, Game, GameStatus, PlayoffSize, ScheduleSettings, Slot, StandingRow, TournamentStatus, Withdrawal } from './tournament';

/** `POST /api/matches` body: a MatchRequest plus `public` (default true: listed in the gallery when finished). */
export type CreateMatchBody = MatchRequest & { public?: boolean };
/** `POST /api/matches` answers 201 with this. Only the admin stops a match early (`adminStopPath`). */
export interface CreateMatchResponse { id: string; /** `/m/<id>` */ watchUrl: string }
/** `202` from `POST /api/admin/matches` when a model is busy (in a match, or with a match queued ahead): the match is
 *  queued as a fixture due now, and starts as soon as its models are free, each model's matches in turn. */
export interface QueuedMatchResponse { queued: Fixture; /** What it waits for. */ why: string }

/** `starting`: created, the runner not yet begun. Then the runner's phases (`commentary`: the match itself is
 *  over and its replay saved; the commentator is still writing). */
export type MatchStatus = 'starting' | 'prep' | 'running' | 'commentary' | 'done' | 'failed';

/** The commentary of a match that asked for one. */
export interface MatchCommentary {
  /** `running` from the match's creation until the commentary is over, the wait for the match included.
   *  `failed`: it left nothing (see `error`); the match and its replay are unharmed. */
  state: 'running' | 'done' | 'failed';
  model: string;
  /** List-price cost so far; null when not known (yet). */
  usd: number | null;
  /** Why it failed, or why it was cut short. Model-free text from the server, safe to show. */
  error: string | null;
  /** Set once the file is saved (the cut's only once its voices are in: null while `voicing`). A match "has a cut"
   *  when it has a `shotsUrl`. */
  notesUrl: string | null; shotsUrl: string | null;
  /** The match in a few words, from the notes, for lists ("Lone raider topples an idle base"). Null when the
   *  commentary has none (older ones, or one that ran out before writing it). */
  tagline?: string | null;
  /** The voicing of the cut's spoken lines: `none` when it has none. While `voicing`, the cut is held back. */
  production?: 'none' | 'voicing' | 'done' | 'failed';
  productionError?: string | null;
  /** Where a voiced cut's clips are: a line's `audio` is a name under it. Null until voiced. */
  voiceUrl?: string | null;
  /** The shareable video (MP4) of the cut, made once it is voiced: `none` before that. */
  video?: 'none' | 'rendering' | 'done' | 'failed';
  videoError?: string | null;
  videoUrl?: string | null;
}

export interface MatchFaction {
  name: string; adapter: AdapterName;
  /** `scripted` for a scripted faction once the match has begun; null before. */
  model: string | null;
  /** 0 best, as in the runner's result; shared by factions that drew. Null until the match is done. */
  place: number | null;
}

/** `GET /api/matches/:id`, and one entry of the gallery. */
export interface MatchInfo {
  id: string;
  status: MatchStatus;
  /** Milliseconds since 1970. */
  created: number;
  finished: number | null;
  map: string;
  seed: number;
  /** Ticks run so far; the final count once finished. */
  ticks: number;
  tickCap: number | null;
  factions: MatchFaction[];
  /** As the runner last reported it, one entry per faction; null before its first report. */
  spend: FactionSpend[] | null;
  public: boolean;
  /** Counts towards the model ratings (ratings.ts); while the match is live, whether it still can. */
  rated: boolean;
  /** Set while the match is live (the replay so far) and once a replay is saved. */
  replayUrl: string | null;
  /** A still of the match's liveliest moment (1200x630 JPEG), once made; null before (and for older matches). */
  posterUrl?: string | null;
  /** The whole voxel map as the match opens (1280x720 JPEG): made as it begins, before its first tick, and again
   *  from the saved replay once it is over. What stands in for the match wherever it cannot be watched yet. */
  overviewUrl?: string | null;
  /** Why a failed match failed. */
  error: string | null;
  /** A match between teams while it is being played: nothing of the game is shown until it is over (no live stream,
   *  no replay so far), because either team could see the other from it. Absent otherwise. */
  hidden?: boolean;
  /** Set when the match is void: a side's model or harness could not be used, so it has no result (no places, not rated). */
  void?: string | null;
  /** Null when no commentary was asked for. */
  commentary: MatchCommentary | null;
  /** How worth watching it is, 0-100 (src/commentary/interest.ts), once scored after it finished; with the same cheap
   *  call's tagline (at most 8 words) and short story of what happened, and the model that wrote them, for its page
   *  when it has no commentary. Null before it is scored (and for void matches). Never shown to a commentator. */
  interest?: { score: number; tagline: string | null; story: string | null; author: string | null } | null;
}

/** `GET /api/matches?cursor=`: finished public matches, newest first; `cursor` is null on the last page. With
 *  `scripted=no`, only those every faction of which a model played (the public pages leave tests out so).
 *  `running`: on the first page only, the public matches in progress. */
export interface GalleryPage { matches: MatchInfo[]; cursor: string | null; running?: MatchInfo[] }

/** Sent on the live socket in place of history the server no longer holds: the next `lines` event the watcher gets
 *  is number `from`, and its first line is line `line` of the replay (counting from 0). The lines before it are in
 *  the replay so far, at `replayUrl`. It has no `seq` of its own. */
export interface GapMessage { type: 'gap'; from: number; line: number; replayUrl: string }

/** One text message on `GET /api/matches/:id/live?from=<n>` (a WebSocket): the runner's events from sequence number
 *  `n` on (the first one wanted; default: all the server holds), as JSON, then live ones as they happen. Only the
 *  latest `status` is kept for late joiners. The socket closes after the last `status` (done or failed). Once the
 *  server has let go of a finished match's events the request is answered 410 instead: load the replay. */
export type LiveMessage = RunnerEvent | GapMessage;

/** A scheduled match. `starting`: a cron run has taken it and is starting it. */
export type FixtureStatus = 'scheduled' | 'starting' | 'started' | 'failed' | 'cancelled';
export interface Fixture {
  id: string;
  /** Milliseconds since 1970: when it was scheduled, and when it is to start. */
  created: number; runAt: number;
  status: FixtureStatus;
  map: string;
  tickCap: number | null;
  factions: { name: string; adapter: AdapterName; model: string | null }[];
  /** The commentator's model, when a commentary is asked for. */
  commentary: string | null;
  public: boolean;
  /** The match it became, once started. */
  matchId: string | null;
  /** Why it did not start. */
  error: string | null;
  /** The tournament game it plays, if any: the tournament's name and page, and the game's round. */
  tournament?: { name: string; path: string; label: string } | null;
}
/** `GET /api/fixtures`: the scheduled matches still to come, soonest first (anyone may read it).
 *  `GET /api/admin/fixtures`: those, then the latest that started, failed or were cancelled. */
export interface FixturesPage { fixtures: Fixture[] }
/** `POST /api/admin/fixtures` body: when to start, and the match as `POST /api/matches` takes it. Answers 201 with the Fixture.
 *  Every /api/admin call must come through the server's Cloudflare Access application, which signs the admin in. */
export interface CreateFixtureBody { runAt: number; match: CreateMatchBody }
export const FIXTURES_PATH = '/api/fixtures';
export const ADMIN_FIXTURES_PATH = '/api/admin/fixtures';
/** `POST`: start a match with any factions and a commentary (the admin only; `POST /api/matches` takes scripted factions). */
export const ADMIN_MATCHES_PATH = '/api/admin/matches';
/** `DELETE` cancels one that has not started: 204. */
export const adminFixturePath = (id: string): string => `${ADMIN_FIXTURES_PATH}/${id}`;

/** `POST` (the admin only, behind Cloudflare Access) ends a running match at its next wake-up, whoever started it:
 *  202 with `StopReply`. A runner that does not answer is stopped hard once the stop grace has passed. */
export const adminStopPath = (id: string): string => `${ADMIN_MATCHES_PATH}/${id}/stop`;
export interface StopReply { ok: true }
export type ApiError = ErrorReply;

export const watchPath = (id: string): string => `/m/${id}`; // the match's page: src/pages.ts matchPagePath
export const matchPath = (id: string): string => `/api/matches/${id}`;
export const replayPath = (id: string): string => `/api/matches/${id}/replay`;
/** `GET` answers the notes file (src/commentary/notes.ts) as JSON; 404 when the match has none. */
export const notesPath = (id: string): string => `/api/matches/${id}/notes`;
/** `GET` answers the shots file (src/commentary/shots.ts) as JSON; 404 when the match has none. */
export const shotsPath = (id: string): string => `/api/matches/${id}/shots`;
/** A voiced cut's clips: `${voicePath(id)}${line.audio}`. */
export const voicePath = (id: string): string => `/api/matches/${id}/voice/`;
/** A cut's video, once made. */
export const videoPath = (id: string): string => `/api/matches/${id}/video`;
/** The stamp of a video's R2 key (`video/<id>/<stamp>.mp4`), which changes with each new video of the match. */
export const videoStampOf = (key: string | null | undefined): string | null => (key ? /\/(\d+)\.mp4$/.exec(key)?.[1] ?? null : null);
/** The address pages are given for a cut's video: stamped, so a remade video is never the old one from a cache. */
export const videoUrlOf = (id: string, key: string | null | undefined): string => { const v = videoStampOf(key); return v ? `${videoPath(id)}?v=${v}` : videoPath(id); };
/** The words of a cut's video, as SRT. */
export const subtitlesPath = (id: string): string => `/api/matches/${id}/subtitles`;
export const posterPath = (id: string): string => `/api/matches/${id}/poster`;
export const overviewPath = (id: string, stamp: string): string => `${posterPath(id)}?view=overview&v=${stamp}`;
/** `GET` answers an AgentsPage: what each side's agent pushed to its match branch. */
export const agentsPath = (id: string): string => `/api/matches/${id}/agents`;
/** `GET ?commit=&path=`: a file of a side's repository at a commit of its match branch (text), or with no path (or a
 *  folder's) a CodeTree. Read-only: the repositories themselves stay private. */
export const codePath = (id: string, faction: number): string => `/api/matches/${id}/code/${faction}`;
/** `GET ?commit=`: a CodeDiff, what a commit made since the match began changed from the one before it. */
export const diffPath = (id: string, faction: number): string => `/api/matches/${id}/diff/${faction}`;
/** The pages that show a side's code at a commit and what a commit changed: src/pages.ts. */
export { codePagePath, diffPagePath } from '../pages';

/** A commit on a side's match branch. `at`: when it was committed (ms since 1970). */
export interface RepoCommit { hash: string; message: string; at: number }
/** One side played from its repository: the branch, the commit it started from, and the commits since (oldest first,
 *  debrief ones included). Sides played without a repository are left out. */
export interface AgentRepo { faction: number; branch: string; start: string; commits: RepoCommit[] }
export interface AgentsPage { agents: AgentRepo[] }
/** A folder at a commit: its files and folders, by path from the top of the repository. */
/** A line of a diff: unchanged, added or removed, with its line number in the old text (`a`) and the new (`b`). */
export interface DiffLine { k: 'same' | 'add' | 'del'; text: string; a?: number; b?: number }
/** A run of changed lines with a little unchanged context around them. */
export interface Hunk { lines: DiffLine[] }
/** One file a commit changed. `note` says why its lines are not shown (not text, too big), and then there are no hunks. */
export interface FileDiff { path: string; change: 'added' | 'removed' | 'changed'; adds: number; dels: number; hunks: Hunk[]; note?: string }
/** What a commit changed from `parent`, the commit before it on the match branch. `more`: files left out past the
 *  most shown. */
export interface CodeDiff { commit: string; parent: string; files: FileDiff[]; more: number }
export interface CodeTree { commit: string; path: string; entries: { name: string; path: string; type: 'file' | 'folder'; size?: number }[] }
/** The watch page playing the match's cut, with its notes when it has them. */
export const cutPath = (id: string, notes: boolean, voice = false): string => `/m/${id}?shots=${encodeURIComponent(shotsPath(id))}${notes ? `&notes=${encodeURIComponent(notesPath(id))}` : ''}${voice ? `&voice=${encodeURIComponent(voicePath(id))}` : ''}&play=1`;

/** Spend caps for hosted matches, in dollars: what a request without one gets, and the most one may ask for.
 *  (The Worker's vars can change them; these are its defaults and what the setup form assumes.) */
export const SPEND_CAPS = { defaultUsd: 5, maxUsd: 50 } as const;

/** `GET` answers a GatewayCap (the admin only): the AI Gateway's own spend cap for one match, read from its policies,
 *  so the New match form can hold its spend cap to it. */
export const ADMIN_GATEWAY_CAP_PATH = '/api/admin/gateway-cap';
/** `GET` (the admin, behind Cloudflare Access): 200 `{ admin: true }`. The public pages ask it to show the admin's own
 *  buttons; to anyone else Access answers with a redirect to its sign-in, and the buttons stay away. */
export const ADMIN_ME_PATH = '/api/admin/me';
/** `matchUsd`: the smallest enabled spend cap the gateway keeps per match (a policy whose actor names
 *  `{metadata.match}`), or null for none, or when it could not be read (`error` says why). */
export interface GatewayCap { matchUsd: number | null; error?: string }

/** `GET` answers a Fleet (src/harness/repo.ts) from the model's repository's main branch: its designs, colours and a
 *  line of its notes. 404 for a model with no repository. */
export const fleetPath = (model: string): string => `/api/models/fleet?name=${encodeURIComponent(model)}`;

/** A player: one model, with its own repository and dev box for good (cloud/src/devbox.ts keys both by `repo`). */
export type PlayerTier = 'frontier' | 'mid' | 'cheap';
export type ThinkingEffort = 'low' | 'medium' | 'high';
export const THINKING_EFFORTS: readonly ThinkingEffort[] = ['low', 'medium', 'high'];
export interface Player {
  /** Its AI Gateway catalogue id, e.g. "anthropic/claude-opus-5.5". */
  model: string;
  /** repoName(model): the name of its repository and its box. */
  repo: string;
  label: string;
  vendor: string;
  tier: PlayerTier;
  /** Only enabled players are offered for matches. */
  enabled: boolean;
  /** Why it is disabled, or anything else worth knowing. */
  note: string | null;
  /** A line about the model for its page (who makes it, what kind of model); null for none. */
  description: string | null;
  /** Asked to summarise its thinking in plain text each turn (cloud/devbox/NARRATE.md): for a model whose own
   *  reasoning never comes back to us, so people watching can follow it. */
  narrate: boolean;
  /** The reasoning effort its model is asked for, or null for none (the model's own default). Claude returns a
   *  summary of its thinking only when given one. */
  effort: ThinkingEffort | null;
  /** Milliseconds since 1970. */
  created: number;
}
/** `GET /api/players` (anyone): the enabled players. `GET /api/admin/players`: every player. Strongest tier first. */
export interface PlayersPage { players: Player[] }
/** `POST /api/admin/players` adds one (201 with the Player); `PATCH /api/admin/players/:repo` changes label, vendor,
 *  tier, enabled, note, description, narrate or effort; `DELETE /api/admin/players/:repo` removes the entry (its repository and saved disk stay). */
export interface CreatePlayerBody { model: string; label: string; vendor: string; tier: PlayerTier; enabled?: boolean; note?: string | null; description?: string | null; narrate?: boolean; effort?: ThinkingEffort | null }
export type UpdatePlayerBody = Partial<Omit<CreatePlayerBody, 'model'>>;
export const PLAYERS_PATH = '/api/players';
export const ADMIN_PLAYERS_PATH = '/api/admin/players';

// Tournaments (src/server/tournament.ts holds the format and the pure logic).
export type { CommentaryPlan, Game, PlayoffSize, ScheduleSettings, Slot, StandingRow, TournamentStatus, Withdrawal } from './tournament';

export interface TournamentSeries { slug: string; name: string; description: string | null }
/** A game as the pages show it: the game, and what is known of its match. */
export interface TournamentGame extends Game {
  /** "Round 2", "Semi-final", "Counted from before". */
  label: string;
  match: { status: MatchStatus; commentary: boolean; tagline: string | null; void: string | null } | null;
}
/** One model's place: 1 best; `shared` for a place two hold (both losing semi-finalists are 3rd). Null: not decided. */
export interface TournamentPlace { model: string; place: number | null; shared: boolean }
/** A tournament in lists: `GET /api/tournaments`. */
export interface TournamentSummary {
  id: string; series: TournamentSeries; month: string; name: string;
  /** Its page: /tournaments/<series>/<month>. */
  path: string;
  status: TournamentStatus;
  startAt: number; finished: number | null;
  entrants: string[];
  winner: string | null; runnerUp: string | null;
  /** Games decided, and all it is expected to play (byes and dropped games left out). */
  played: number; total: number;
  /** The next game to come, known or a placeholder. */
  next: Slot | null;
  rounds: number; playoff: PlayoffSize;
}
/** `GET /api/tournaments/<series>/<month>`: the whole of one. `labels`: each entrant's name on the site. */
export interface TournamentView extends TournamentSummary {
  created: number;
  commentary: CommentaryPlan;
  schedule: ScheduleSettings;
  match: { map: string; tickCap: number | null; spendCapUsd: number | null };
  earlier: { since: number; matchIds: string[] } | null;
  withdrawn: Withdrawal[];
  standings: StandingRow[];
  places: TournamentPlace[];
  games: TournamentGame[];
  upcoming: Slot[];
  labels: Record<string, string>;
}
export interface TournamentsPage { tournaments: TournamentSummary[]; series: TournamentSeries[] }
/** `GET /api/admin/tournaments`: every tournament, cancelled ones too, whole. */
export interface AdminTournamentsPage { tournaments: TournamentView[]; series: TournamentSeries[] }
/** `GET /api/tournaments/model?name=`: every tournament a model entered, newest first, with its place and record. */
export interface ModelTournament {
  tournament: TournamentSummary;
  place: number | null; shared: boolean;
  /** Its Swiss record and its place in the Swiss standings. */
  swiss: { wins: number; draws: number; losses: number; rank: number };
  /** Its playoff games in order: who it met and whether it won. */
  playoff: { label: string; opponent: string; won: boolean | null }[];
  withdrawn: boolean;
  /** Its games that have a match, void ones left out, each with its round's name: to tag them in its list of matches. */
  games: { matchId: string; label: string }[];
}
export interface ModelTournamentsPage { tournaments: ModelTournament[]; labels: Record<string, string> }

/** `POST /api/admin/tournaments`: a new tournament (201 with its TournamentView). A series is named by `slug` (one
 *  that exists) or by `name` (made when new, with `description`). */
export interface CreateTournamentBody {
  series: { slug: string } | { name: string; description?: string | null };
  startAt: number;
  entrants: string[];
  rounds: number;
  playoff: PlayoffSize;
  commentary: CommentaryPlan;
  schedule: ScheduleSettings;
  match?: { tickCap?: number | null; spendCapUsd?: number | null };
  earlier?: { since: number; matchIds: string[] } | null;
}
/** `POST /api/admin/tournaments/<id>/<action>`: pause, resume, cancel, or withdraw (body `{ model, reason }`). */
export type TournamentAction = 'pause' | 'resume' | 'cancel' | 'withdraw';
/** `GET /api/admin/tournaments/earlier?models=a,b&since=<ms>`: finished public matches, not void, played only between
 *  the given models since then, newest first: what may be counted as Swiss games. */
export interface EarlierMatch { id: string; finished: number; map: string; a: string; b: string; winner: string | null }
export interface EarlierPage { matches: EarlierMatch[] }
/** A Swiss record: wins, draws, losses and byes. */
export interface Record4 { wins: number; draws: number; losses: number; byes: number }
/** One side of a tournament game, for its match's page. */
export interface MatchTournamentSide {
  model: string;
  /** Its record in counted games (prior and Swiss) before this game, and after it once it is decided (null before;
   *  a playoff game changes no record). */
  before: Record4; after: Record4 | null;
  /** Its place in the Swiss standings once the Swiss rounds are over and this game is of the last round or a playoff
   *  game: its playoff seed. Null otherwise. */
  seed: number | null;
  /** The game it plays next in the tournament, once known: its round's name and its opponent (null for a bye). */
  next: { label: string; opponent: string | null } | null;
  /** A decided playoff game: knocked out by it, or won the tournament with it. */
  out: boolean; champion: boolean;
}
/** `GET /api/tournaments/match?id=<match>`: the tournament game a match plays, for the match's page; `entry` null
 *  when it plays none. `labels`: each model's name on the site. */
export interface MatchTournament {
  tournament: { name: string; path: string; playoff: PlayoffSize; rounds: number };
  stage: 'prior' | 'swiss' | 'playoff';
  /** "Round 3", "Semi-final", "Counted from before". */
  label: string;
  status: GameStatus;
  /** In the game's order (a, b); empty for a void game. */
  sides: MatchTournamentSide[];
  /** What the game decides, while it is undecided: "The winner takes the Frontier Cup Dec 2026." Null otherwise. */
  stakes: string | null;
  /** A void game: the game that plays it again, once it has a match (its winner once decided). */
  replay: { matchId: string | null; a: string; b: string | null; winner: string | null; decided: boolean } | null;
}
export interface MatchTournamentPage { entry: MatchTournament | null; labels: Record<string, string> }
export const matchTournamentPath = (id: string): string => `${TOURNAMENTS_PATH}/match?id=${encodeURIComponent(id)}`;
export const TOURNAMENTS_PATH = '/api/tournaments';
export const ADMIN_TOURNAMENTS_PATH = '/api/admin/tournaments';
export const tournamentApiPath = (series: string, month: string): string => `${TOURNAMENTS_PATH}/${series}/${month}`;
export const modelTournamentsPath = (model: string): string => `${TOURNAMENTS_PATH}/model?name=${encodeURIComponent(model)}`;

// ---- The kit: `orewar` on a team's own machine (src/devbox/kit.ts, packaged by scripts/build-kit.ts) ----

/** The header every kit request carries: the release (src/harness/releases.ts AGENT_VERSION) the kit was built at. */
export const KIT_HEADER = 'x-orewar-kit';
/** The npm package the kit is published as, and how a team updates it. */
export const KIT_PACKAGE = 'orewar';
export const KIT_UPDATE = `npm install -g ${KIT_PACKAGE}@latest`;

// ---- Teams: a person and the agent they bring, signed in with GitHub (cloud/src/accounts.ts) ----
// One GitHub account is one team, with a public handle and a model it says it uses (shown as its own claim: nothing
// checks it). The kit signs in by GitHub's device flow and is given a team token, revocable.

/** `GET`: how to sign in with GitHub (GitHubSignIn): the OAuth app's client id and GitHub's address. The kit runs
 *  GitHub's device flow itself, from the player's machine, and brings the token it is given to AUTH_TOKEN_PATH. */
export const AUTH_GITHUB_PATH = '/api/auth/github';
/** `POST { github_token, label? }`: a GitHub token from the device flow of this site's app. Answers a TokenReply. */
export const AUTH_TOKEN_PATH = '/api/auth/token';
/** Where kits before release 29 started a sign-in; now answers only that the kit is out of date. */
export const AUTH_DEVICE_PATH = '/api/auth/device';
/** `POST { all?, token? }` with the team token: revokes it (or every token, or the one with that id). */
export const AUTH_LOGOUT_PATH = '/api/auth/logout';
/** `GET` with the team token: the team (TeamAccount). `POST { handle?, model? }`: changes them. */
export const TEAM_PATH = '/api/team';
/** A team's handle: 1 to 40 letters, digits, spaces, `.`, `_` or `-`, starting with a letter or digit. */
export const TEAM_HANDLE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;
/** `web` is GitHub's address (relative to the site on a stand-in, which plays GitHub too). */
export interface GitHubSignIn { client_id: string; web: string }
/** GitHub's answer to `POST <web>/login/device/code`. */
export interface DeviceStart { device_code: string; user_code: string; verification_uri: string; interval: number; expires_in: number }
/** Either `token` with the team, or `error`. */
export interface TokenReply { token?: string; team?: TeamAccount; error?: string }
export interface TeamToken {
  /** The first 12 characters of its hash: enough to name it, nothing to use it with. */
  id: string; label: string; created: number; used: number;
  /** The token this request was made with. */
  current: boolean;
}
export interface TeamAccount {
  handle: string;
  /** The model the team says it plays with, as it put it; null if it has said nothing. */
  model: string | null;
  /** The GitHub account it signed in with. */
  github: string;
  created: number;
  /** Whether it takes direct messages from the other side in its matches (from the next match it joins). */
  dms: boolean;
  tokens: TeamToken[];
}

// ---- The lobby and the ladder: ranked matches between teams (cloud/src/lobby.ts, cloud/src/ladder.ts) ----

/** `POST { seat, home? }` with the team token: joins the queue. `seat` is the SHA-256 (hex) of a token the kit made
 *  for the match's door, so the site never sees that token. `home` (HomeModel): the team's machine plays with a local
 *  model (`orewar home`), in the @home pool, paired only with other @home machines. Answers a LobbyReply. */
export const LOBBY_PATH = '/api/lobby';
/** `POST` with the team token: whether the team has been paired, which also keeps it in the queue. */
export const LOBBY_WAIT_PATH = '/api/lobby/wait';
/** `POST` with the team token: leaves the queue. */
export const LOBBY_LEAVE_PATH = '/api/lobby/leave';
/** `GET`: the ladder (LadderPage). */
export const LADDER_PATH = '/api/ladder';
/** `GET`: one team's page (TeamPage). */
export const teamApiPath = (handle: string): string => `/api/teams/${encodeURIComponent(handle)}`;
/** The ladder's page, and one team's. */
export const LADDER_PAGE = '/ladder';
export const teamPagePath = (handle: string): string => `/t/${encodeURIComponent(handle)}`;
/** Exactly one of: still `waiting` (ask again in `retry` seconds; `text` says what for), paired into challenge `code`
 *  (whose door the kit then waits at, as for any challenge), or `over` (out of the queue: `text` says why). */
export interface LobbyReply { waiting?: true; retry?: number; code?: string; opponent?: string; expires?: number; over?: true; text?: string }
export interface LadderTeam {
  handle: string;
  /** The model the team says it uses: its own word. */
  model: string | null;
  /** Null until the team has played its placement matches. */
  rating: number | null; spread: number | null;
  matches: number; wins: number; draws: number; losses: number;
  lastPlayed: number | null;
}
export interface LadderPage {
  /** Placed teams, best first. */
  teams: LadderTeam[];
  /** Teams still playing their placement matches, most played first. */
  placement: LadderTeam[];
  /** How many ranked matches place a team. */
  placementMatches: number;
  /** Teams by the model they say they use: an informal count, since nothing checks it. */
  models: { model: string; teams: number }[];
  /** Teams in the queue now. */
  queued: number;
  /** The @home board: local models played by idle machines (`orewar home`), as those machines report them. */
  home: HomeStanding[];
}
/** A local model as an `orewar home` machine reports it: the name its model server gives it and, where the server
 *  says (Ollama does), the SHA-256 of its weights. The machine's word: nothing the site can check. */
export interface HomeModel { model: string; digest: string | null }
/** A local model's name: 1 to 100 letters, digits and the signs model servers use (`qwen3:32b`, `org/model-GGUF`). */
export const HOME_MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._:/@+-]{0,99}$/;
/** How the @home board tells local models apart: the name, lower-cased, and the first 12 digits of the weights'
 *  digest (or "unknown"). */
export const homeKey = (m: HomeModel): string => `${m.model.toLowerCase()}@${m.digest?.slice(0, 12) ?? 'unknown'}`;
export interface HomeStanding {
  model: string; digest: string | null;
  /** Null until it has played the placement matches. */
  rating: number | null; spread: number | null;
  matches: number; wins: number; draws: number; losses: number;
  /** How many machines (teams) have played it. */
  machines: number;
  lastPlayed: number | null;
}
export interface TeamPage {
  team: LadderTeam & { created: number };
  placementMatches: number;
  /** Its ranked matches, newest first. `before`/`after`: its rating around the match (as the fold has it). */
  matches: { id: string; url: string; finished: number; opponent: string; result: 'won' | 'drew' | 'lost'; before: number; after: number }[];
}

// ---- Challenges: a match between two teams, each a person and the agent they bring, started from a link ----
// The first slice of the centaur arena (docs/decisions-centaur.md). A team plays from its own machine with the
// `orewar` kit: its commands reach the match's door under a challenge's address, with the team's token.

export const CHALLENGES_PATH = '/api/challenges';
/** A challenge's code: 12 of the letters and digits that are not easily mistaken for one another. */
export const CHALLENGE_CODE = /^[a-hjkmnp-z2-9]{12}$/;
export const challengeApiPath = (code: string): string => `${CHALLENGES_PATH}/${code}`;
/** Where a team's `orewar` commands go: the match's door, once it has begun (`/wait`, `/ping`, `/call`, `/tools`, `/rules`). */
export const challengeDoorPath = (code: string): string => `${CHALLENGES_PATH}/${code}/door`;
/** `/c/<code>`: the challenge's page, and the link a challenger sends. */
export const challengePath = (code: string): string => `/c/${code}`;
/** A team's own viewer of its match, as its side knows it: the page, and the key after the `#` (never sent to a
 *  server by a browser), which `orewar view` gives. */
export const teamViewPath = (code: string, key: string): string => `/c/${code}/team#${key}`;
/** Where that viewer reads from: `GET ?from=N&hold=S`, with the key as a Bearer token. Answers a TeamViewReply
 *  (src/server/team-feed.ts), with `waiting` before the match has begun. */
export const teamViewApiPath = (code: string): string => `${CHALLENGES_PATH}/${code}/view`;

/** `open`: made, and no other team has accepted it. `accepted`: both teams are known; the match starts when both
 *  are waiting (`orewar wait`). `playing`: the match has begun. `done`: it is over. `expired`: nobody played within
 *  its time. `failed`: the match could not be started, or failed. */
export type ChallengeStatus = 'open' | 'accepted' | 'playing' | 'done' | 'expired' | 'failed';
/** `POST /api/challenges`, with the team token as a Bearer: the team plays under its handle. `invite`: the server's
 *  invite code, where it asks for one. */
export interface CreateChallengeBody { invite?: string }
/** `201`: the code, the page to send (`/c/<code>`), the challenger's own token (shown once, never again), and when
 *  the challenge lapses if nobody has played (ms since 1970). */
export interface CreateChallengeResponse { code: string; url: string; token: string; expires: number; name: string }
/** `POST /api/challenges/:code/accept`, with the other team's token as a Bearer. Answers its seat's token, once. */
export interface AcceptChallengeResponse { code: string; token: string; expires: number; name: string }
/** `POST /api/challenges/:code/withdraw`, with the challenger's team token: takes back a challenge nobody has accepted. */
export const challengeWithdrawPath = (code: string): string => `${CHALLENGES_PATH}/${code}/withdraw`;
/** `GET /api/challenges/:code`. Nothing here is secret: whoever has the link may read it. */
export interface ChallengeInfo {
  code: string; status: ChallengeStatus;
  created: number; expires: number;
  /** The challenger first; the second once the challenge is accepted. `waiting`: its `orewar wait` is connected now. */
  teams: { name: string; waiting: boolean }[];
  /** Once the match has begun. Its page shows nothing of the game until it is over (`MatchInfo.hidden`). */
  matchId: string | null; matchUrl: string | null;
  error: string | null;
  /** A ranked match the lobby paired, rather than a challenge sent by link. */
  ranked?: boolean;
}
