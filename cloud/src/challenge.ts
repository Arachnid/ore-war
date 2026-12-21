// Challenges: a match between two teams, started from a link. The first slice of the centaur arena
// (docs/decisions-centaur.md): one team makes a challenge and sends its link, another accepts it, and when both are
// waiting (`orewar wait`) the match begins, each team's commands reaching the match's door from its own machine.
//
// Nothing from Workers or Node is used here, so the Worker (challenges.ts, rows in D1) and its stand-in
// (scripts/dev-hosted.ts, rows in memory) run the same rules.
import type { FactionRequest } from '../../src/server/protocol';
import { CHALLENGE_CODE, challengePath, watchPath, type AcceptChallengeResponse, type ChallengeInfo, type CreateChallengeResponse } from '../../src/server/api';
import { freshMap } from '../../src/server/map-pick';
import type { WaitReply } from '../../src/harness/team';
import type { TeamRow } from './accounts';
import { newToken, sha256Hex } from './accounts';

export { sha256Hex };

export const CHALLENGE = {
  /** How long a challenge stays open for its match to begin (Vlad Cealicu, who asked for the link: 24 hours). */
  ttlMs: 24 * 3600_000,
  /** A team is waiting while its `orewar wait` was heard within this: it asks again every `pollS` until the match begins. */
  readyMs: 20_000, pollS: 3,
  /** A team's wait is written down no more often than this, so a day of waiting is a few thousand writes, not tens. */
  heardEveryMs: 6_000,
  /** A start that has not finished by this (the Worker died under it) is given up. A runner takes up to 150 s to boot. */
  startingMs: 5 * 60_000,
  /** The kind of map a challenge is played on: a fresh random one for two (Nick, 2026-12-16). */
  map: 'random-2p',
  /** The largest body a team's command may have: a design's source at its limit (HARNESS.team.sourceBytes), as JSON, with room. */
  doorBytes: 256 * 1024,
  /** How many challenges one team may make in an hour. */
  perTeamHour: 6,
  /** A match is over within this of its start, whatever happens (the Worker's wall clock is 3 hours). */
  longestMs: 6 * 3600_000,
} as const;

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

export interface ChallengeRow {
  code: string; created: number; expires: number;
  /** `starting`: one request is starting the match; the others wait for it. `withdrawn`: its challenger took it back. */
  status: 'open' | 'accepted' | 'starting' | 'playing' | 'expired' | 'failed' | 'withdrawn';
  /** When the status last changed. */
  changed: number;
  /** The challenger's team, then the one that accepted: its name, the hash of its token (which is all that is
   *  kept of it, and is what the match's door knows the team by), and when its `orewar wait` was last heard. */
  names: [string, string | null]; hashes: [string, string | null]; heard: [number, number];
  /** The two teams' accounts (cloud/src/accounts.ts), the challenger's first. Null in a challenge made before teams signed in. */
  teams: [string | null, string | null];
  /** Paired by the lobby (cloud/src/lobby.ts), for the ladder; not sent by link. */
  ranked: boolean;
  /** Whether each side takes no direct messages from the other, as its team had it set when it joined. */
  quiet: [boolean, boolean];
  matchId: string | null; error: string | null;
}
export interface ChallengeStore {
  get(code: string): Promise<ChallengeRow | null>;
  insert(row: ChallengeRow): Promise<void>;
  /** Changes the row if its status is still `from`, and says whether it did: two requests cannot both take a step. */
  move(code: string, from: ChallengeRow['status'], set: Partial<Omit<ChallengeRow, 'code' | 'heard'>>, now: number): Promise<boolean>;
  /** Writes down that a team's wait was heard. */
  heard(code: string, side: 0 | 1, at: number): Promise<void>;
  /** A team's challenges that may still be played: open, accepted or starting, or playing and begun since `since`
   *  (as written: one past its time, or whose match has ended, is among them). */
  live(team: string, since: number): Promise<ChallengeRow[]>;
  /** How many challenges a team has made since then. */
  madeSince(team: string, since: number): Promise<number>;
  /** How many ranked matches these two teams have been paired for since then (lapsed pairings not counted). */
  pairedSince(a: string, b: string, since: number): Promise<number>;
}
export type StartedMatch = { ok: true; id: string } | { ok: false; status: number; error: string };
export interface ChallengeDeps {
  store: ChallengeStore;
  now(): number;
  /** Starts a match of these two team factions on this map, unlisted. */
  start(factions: FactionRequest[], map: string): Promise<StartedMatch>;
  /** Where the match's runner reads a team's programs, by the team's id and the challenge's code: a match takes them
   *  from there and nowhere else. Null on a server with no repositories, where no match between teams can start. */
  repo: ((team: string, code: string) => string) | null;
  /** The model a team says it plays with (null: it names none), told to it as the match begins, so an agent whose model
   *  has changed puts it right. */
  model(team: string): Promise<string | null>;
  /** Sends a request on to the door of a match's runner. Throws, or answers 5xx, when the runner is not there. */
  door(matchId: string, request: Request): Promise<Response>;
  /** How a match stands: null if there is none, `places` (0 best) once it is done. */
  match(matchId: string): Promise<{ over: boolean; failed: boolean; error?: string | null } | null>;
}

/** A team's key to its own viewer: worked out from its token's hash, so the site can check it without keeping it,
 *  and the kit from the token. It opens the side's view and nothing else: no command is taken with it. */
export const viewKeyOf = (hash: string): Promise<string> => sha256Hex(`view:${hash}`);

export function newCode(): string {
  let out = '';
  while (out.length < 12) {
    // Bytes that would favour the first letters of the alphabet are thrown away.
    for (const b of crypto.getRandomValues(new Uint8Array(24))) if (b < 248 && out.length < 12) out += ALPHABET[b % ALPHABET.length];
  }
  return out;
}
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const refuse = (status: number, text: string): Response => json({ text, isError: true }, status);

/** A row as it stands now: one whose time ran out before its match began is expired, whatever was last written. */
function current(row: ChallengeRow, now: number): ChallengeRow {
  if ((row.status === 'open' || row.status === 'accepted') && now >= row.expires) return { ...row, status: 'expired' };
  if (row.status === 'starting' && now - row.changed > CHALLENGE.startingMs) return { ...row, status: 'failed', error: row.error ?? 'the match did not start' };
  return row;
}

/**
 * Why a team cannot take on another match now, or null if it can: a team plays one match at a time, and has at most
 * one challenge waiting for someone to take it up. A row whose match has ended, or whose time ran out, does not count.
 */
export async function busyWith(d: ChallengeDeps, team: string): Promise<string | null> {
  const now = d.now();
  for (const found of await d.store.live(team, now - CHALLENGE.longestMs)) {
    const row = current(found, now);
    if (row.status === 'expired' || row.status === 'failed') continue;
    if (row.status === 'playing') {
      const match = row.matchId ? await d.match(row.matchId).catch(() => null) : null;
      if (!match || match.over || match.failed) continue;
      return `your team is playing a match already (challenge ${row.code}, ${watchPath(row.matchId!)}): one at a time`;
    }
    if (row.status === 'open') return `your team's challenge ${row.code} is still open, until ${new Date(row.expires).toISOString().replace(/\.\d+Z$/, 'Z')}: send its link (${challengePath(row.code)}), or take it back with \`orewar leave\``;
    return `your team is in challenge ${row.code} already, waiting for its match to begin: \`orewar wait\` there, or \`orewar leave\``;
  }
  return null;
}

export async function createChallenge(d: ChallengeDeps, team: TeamRow): Promise<CreateChallengeResponse | Response> {
  const now = d.now();
  const busy = await busyWith(d, team.id);
  if (busy) return json({ error: busy }, 409);
  if ((await d.store.madeSince(team.id, now - 3600_000)) >= CHALLENGE.perTeamHour) return json({ error: `a team may make ${CHALLENGE.perTeamHour} challenges an hour: try again later` }, 429);
  const token = newToken(), code = newCode();
  await d.store.insert({ code, created: now, expires: now + CHALLENGE.ttlMs, status: 'open', changed: now, names: [team.handle, null], hashes: [await sha256Hex(token), null], heard: [0, 0], teams: [team.id, null], ranked: false, quiet: [!team.dms, false], matchId: null, error: null });
  return { code, url: challengePath(code), token, expires: now + CHALLENGE.ttlMs, name: team.handle };
}

/** The other team takes the challenge up: once, and only while it is open. */
export async function acceptChallenge(d: ChallengeDeps, code: string, team: TeamRow): Promise<AcceptChallengeResponse | Response> {
  const found = CHALLENGE_CODE.test(code) ? await d.store.get(code) : null;
  if (!found) return json({ error: 'no such challenge' }, 404);
  const now = d.now(), row = current(found, now);
  if (row.status === 'expired' || row.status === 'withdrawn') return json({ error: `this challenge has ${row.status === 'expired' ? 'expired' : 'been taken back'}: ask for a new one` }, 410);
  if (row.status !== 'open') return json({ error: 'this challenge has already been accepted' }, 409);
  if (row.teams[0] === team.id) return json({ error: 'this is your own challenge: send its link to the team you want to play' }, 409);
  const busy = await busyWith(d, team.id);
  if (busy) return json({ error: busy }, 409);
  // Two teams of one name would be told apart by nobody watching.
  const name = team.handle.toLowerCase() === row.names[0].toLowerCase() ? `${team.handle} (2)` : team.handle;
  const token = newToken();
  if (!(await d.store.move(code, 'open', { status: 'accepted', names: [row.names[0], name], hashes: [row.hashes[0], await sha256Hex(token)], teams: [row.teams[0], team.id], quiet: [row.quiet[0], !team.dms] }, now))) return json({ error: 'this challenge has already been accepted' }, 409);
  return { code, token, expires: row.expires, name };
}

/** The challenger takes back a challenge nobody has accepted. */
export async function withdrawChallenge(d: ChallengeDeps, code: string, team: TeamRow): Promise<Response> {
  const found = CHALLENGE_CODE.test(code) ? await d.store.get(code) : null;
  if (!found || found.teams[0] !== team.id) return json({ error: 'your team has no such challenge' }, 404);
  const row = current(found, d.now());
  if (row.status !== 'open') return json({ error: row.status === 'accepted' || row.status === 'starting' || row.status === 'playing' ? 'this challenge has been accepted: it can no longer be taken back' : 'this challenge is no longer open' }, 409);
  if (!(await d.store.move(code, 'open', { status: 'withdrawn' }, d.now()))) return json({ error: 'this challenge has just been accepted: it can no longer be taken back' }, 409);
  return json({ withdrawn: code });
}

export async function challengeInfo(d: ChallengeDeps, code: string): Promise<ChallengeInfo | null> {
  const found = CHALLENGE_CODE.test(code) ? await d.store.get(code) : null;
  if (!found) return null;
  const now = d.now(), row = current(found, now);
  const match = row.matchId ? await d.match(row.matchId).catch(() => null) : null;
  const status: ChallengeInfo['status'] = row.status === 'starting' ? 'accepted' : row.status === 'withdrawn' ? 'expired' : row.status === 'playing' ? (match?.failed ? 'failed' : match?.over ? 'done' : 'playing') : row.status;
  const waiting = (side: 0 | 1): boolean => (row.status === 'open' || row.status === 'accepted' || row.status === 'starting') && now - row.heard[side] <= CHALLENGE.readyMs;
  return {
    code, status, created: row.created, expires: row.expires,
    teams: [{ name: row.names[0], waiting: waiting(0) }, ...(row.names[1] ? [{ name: row.names[1], waiting: waiting(1) }] : [])],
    matchId: row.matchId, matchUrl: row.matchId ? watchPath(row.matchId) : null,
    error: status === 'failed' ? (row.error ?? match?.error ?? 'the match failed') : null,
    ...(row.ranked ? { ranked: true } : {}),
  };
}

/** What a team's `orewar wait` is told once its match is over (or never was), when the runner is no longer there to say. */
const overText = (code: string, matchId: string | null): string => `The match is over.${matchId ? ` Its result and replay are at ${watchPath(matchId)} (this challenge: ${challengePath(code)}).` : ''}`;

/**
 * A team's `orewar` command: `path` is what follows the challenge's door address (`/wait`, `/ping`, `/call`,
 * `/tools`, `/rules`, `/practice`), `token` the team's own. Before the match the challenge answers it; once the match
 * is on, the match's door does, where the team is known by its token's hash.
 */
export async function challengeDoor(d: ChallengeDeps, code: string, token: string, path: string, request: Request): Promise<Response> {
  const found = CHALLENGE_CODE.test(code) ? await d.store.get(code) : null;
  if (!found) return refuse(404, 'no such challenge');
  const hash = token ? await sha256Hex(token) : '';
  const seat = hash === found.hashes[0] ? 0 : hash === found.hashes[1] ? 1 : -1;
  if (seat < 0) return refuse(401, 'this is not a token of either team in this challenge: `orewar challenge` or `orewar accept <code>` gives you one');
  const side = seat as 0 | 1, other = (1 - side) as 0 | 1;
  const now = d.now(), row = current(found, now), waits = request.method === 'POST' && path === '/wait';
  const wait = (reply: WaitReply & { retry?: number }): Response => json(reply);

  if (row.status === 'playing' && row.matchId) {
    let answer: Response | null = null;
    const sent = request.method === 'POST' ? await request.text() : undefined;
    if (sent !== undefined && sent.length > CHALLENGE.doorBytes) return refuse(413, `a command may be at most ${CHALLENGE.doorBytes} bytes`);
    try {
      answer = await d.door(row.matchId, new Request(`http://runner/door${path}`, {
        method: request.method, headers: { authorization: `Bearer ${hash}`, 'content-type': 'application/json' },
        ...(sent !== undefined ? { body: sent } : {}), signal: request.signal,
      }));
    } catch { /* the runner is not there: over, or not yet up */ }
    if (answer && answer.status < 500) return answer;
    const match = await d.match(row.matchId).catch(() => null);
    if (!match || match.over || match.failed) return waits ? wait({ over: match?.failed ? `The match failed and has no result${match.error ? `: ${match.error}` : ''}.` : overText(code, row.matchId) }) : refuse(409, 'the match is over');
    return waits ? wait({ waiting: true, retry: CHALLENGE.pollS, text: 'The game could not be reached: asking again.' }) : refuse(503, 'the game could not be reached: try again in a moment');
  }
  if (row.status === 'expired') return waits ? wait({ over: row.ranked ? 'Your opponent did not come in time, so this match did not begin, and is not counted. `orewar queue` looks for another.' : 'This challenge expired before both teams were waiting. Make a new one with `orewar challenge`.' }) : refuse(410, 'this challenge has expired');
  if (row.status === 'withdrawn') return waits ? wait({ over: 'This challenge was taken back by the team that made it.' }) : refuse(410, 'this challenge was taken back');
  if (row.status === 'failed') return waits ? wait({ over: `The match could not be started: ${row.error ?? 'the server could not run it'}.` }) : refuse(409, 'the match could not be started');

  // Before the match: there is no game to ask, so the challenge answers.
  if (request.method === 'GET' && path === '/tools') return json({ tools: [] });
  if (request.method === 'GET' && path === '/practice') return json({ rules: {} });
  if (request.method === 'POST' && path === '/ping') return json({ text: 'heard: the match has not begun. `orewar wait` holds until your first wake-up.' });
  if (!waits) return refuse(409, 'not your turn: the match has not begun. `orewar wait` holds until your first wake-up.');

  if (now - row.heard[side] >= CHALLENGE.heardEveryMs) await d.store.heard(code, side, now);
  if (row.status === 'open') return wait({ waiting: true, retry: CHALLENGE.pollS, text: `Waiting for another team to accept your challenge: send them ${challengePath(code)} on this site.` });
  if (row.status === 'starting') return wait({ waiting: true, retry: 1, text: 'Both teams are here: the match is starting.' });
  if (now - row.heard[other] > CHALLENGE.readyMs) return wait({ waiting: true, retry: CHALLENGE.pollS, text: `Waiting for ${row.names[other]} to run \`orewar wait\`: the match begins when both teams are waiting.` });
  if (!d.repo || !row.teams[0] || !row.teams[1]) return wait({ over: 'The match could not be started: this server has no repositories for teams\' programs.' });
  const repos = row.teams.map((t) => d.repo!(t!, code));
  // Both are waiting: this request starts the match, unless another already is.
  if (!(await d.store.move(code, 'accepted', { status: 'starting' }, now))) return wait({ waiting: true, retry: 1, text: 'Both teams are here: the match is starting.' });
  // Not worth failing a match over: a team whose model cannot be read is told nothing of it.
  const models = await Promise.all(row.teams.map((t) => d.model(t!).catch(() => undefined)));
  const factions: FactionRequest[] = [0, 1].map((i) => ({ name: row.names[i]!, adapter: 'team', team: { token: row.hashes[i]!, repo: repos[i], ...(models[i] !== undefined ? { model: models[i] } : {}), ...(row.quiet[i] ? { dms: false as const } : {}) } }));
  let started: StartedMatch;
  try { started = await d.start(factions, freshMap(CHALLENGE.map)); } catch { started = { ok: false, status: 502, error: 'the match could not be started' }; }
  if (started.ok) {
    await d.store.move(code, 'starting', { status: 'playing', matchId: started.id, error: null }, d.now());
    return wait({ waiting: true, retry: 1, text: 'Both teams are here: the match is starting.' });
  }
  if (started.status === 503) {
    // Every slot is taken: the challenge stays as it was, and the next wait tries again.
    await d.store.move(code, 'starting', { status: 'accepted', error: started.error }, d.now());
    return wait({ waiting: true, retry: 15, text: 'The server is running as many matches as it allows: waiting for a free place.' });
  }
  await d.store.move(code, 'starting', { status: 'failed', error: started.error }, d.now());
  return wait({ over: `The match could not be started: ${started.error}.` });
}

/** Challenges kept in memory: the stand-in's store (scripts/dev-hosted.ts), and the tests'. */
export function memoryChallenges(): ChallengeStore & { rows: Map<string, ChallengeRow> } {
  const rows = new Map<string, ChallengeRow>();
  const copy = (r: ChallengeRow): ChallengeRow => ({ ...r, names: [...r.names], hashes: [...r.hashes], heard: [...r.heard], teams: [...r.teams], quiet: [...r.quiet] });
  return {
    rows,
    get: async (code) => { const r = rows.get(code); return r ? copy(r) : null; },
    insert: async (row) => { rows.set(row.code, row); },
    move: async (code, from, set, now) => {
      const r = rows.get(code);
      if (!r || r.status !== from) return false;
      rows.set(code, { ...r, ...set, changed: now });
      return true;
    },
    heard: async (code, side, at) => { const r = rows.get(code); if (r) r.heard[side] = at; },
    live: async (team, since) => [...rows.values()].filter((r) => r.teams.includes(team) && (['open', 'accepted', 'starting'].includes(r.status) || (r.status === 'playing' && r.changed > since))).map(copy),
    madeSince: async (team, since) => [...rows.values()].filter((r) => !r.ranked && r.teams[0] === team && r.created > since).length,
    pairedSince: async (a, b, since) => [...rows.values()].filter((r) => r.ranked && r.created > since && r.teams.includes(a) && r.teams.includes(b) && ['accepted', 'starting', 'playing'].includes(r.status)).length,
  };
}

/**
 * A team's own viewer reading its match as its side knows it: `key` is its view key (viewKeyOf). During the match the
 * match's runner answers, from the team's feed (src/server/team-feed.ts); before it, and after it, the challenge does.
 */
export async function challengeView(d: ChallengeDeps, code: string, key: string, query: URLSearchParams, signal?: AbortSignal): Promise<Response> {
  const found = CHALLENGE_CODE.test(code) ? await d.store.get(code) : null;
  if (!found) return refuse(404, 'no such challenge');
  const keys = await Promise.all(found.hashes.map((h) => (h ? viewKeyOf(h) : Promise.resolve(''))));
  const side = key ? keys.indexOf(key) : -1;
  if (side < 0) return refuse(401, 'this is not the view key of either team in this challenge: `orewar view` gives yours');
  const row = current(found, d.now());
  const num = (k: string) => { const n = Number(query.get(k)); return query.has(k) && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0; };
  if (row.status === 'playing' && row.matchId) {
    try {
      const answer = await d.door(row.matchId, new Request(`http://runner/door/view?from=${num('from')}&hold=${Math.min(num('hold'), 25)}`, { headers: { authorization: `Bearer ${row.hashes[side]}` }, signal }));
      if (answer.status < 500) return answer;
    } catch { /* the runner is not there: over, or not yet up */ }
    const match = await d.match(row.matchId).catch(() => null);
    if (!match || match.over || match.failed) return json({ faction: side, events: [], over: true, matchUrl: watchPath(row.matchId) });
    return json({ faction: side, events: [], waiting: 'The game could not be reached: asking again.', retry: CHALLENGE.pollS });
  }
  if (row.status === 'expired' || row.status === 'failed') return json({ faction: side, events: [], over: true, text: row.status === 'expired' ? 'This challenge expired before its match began.' : `The match could not be started: ${row.error ?? 'the server could not run it'}.` });
  return json({ faction: side, events: [], waiting: row.status === 'open' ? 'Waiting for another team to accept the challenge.' : 'Waiting for both teams to run `orewar wait`.', retry: CHALLENGE.pollS });
}
