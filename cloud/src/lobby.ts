// The lobby: teams waiting for a ranked match (docs/decisions-centaur.md). `orewar queue` puts a team in it, and its
// `orewar wait` asks every few seconds whether it has been paired. A team is paired with the nearest team in rating
// that is waiting too, within a band that widens the longer either has waited; the pairing is a challenge like any
// other, marked ranked, whose match begins when both teams' waits reach its door (the same ready check). So the
// lobby adds nothing to how a match is played, only to who plays whom, and the ladder (ladder.ts) counts it.
//
// Pairing happens in whichever wait asks, not in a process of its own: each wait claims the other team's row, then
// its own, and gives the other back if its own was claimed first. Two waits pairing at once lose a round, not a team.
//
// Nothing from Workers or Node is used here, so the Worker (rows in D1: lobby-store.ts) and its stand-in run it.
import { HOME_MODEL_NAME, LOBBY_LEAVE_PATH, LOBBY_PATH, LOBBY_WAIT_PATH, challengePath, homeKey, type ApiError, type HomeModel, type LobbyReply } from '../../src/server/api';
import { RATING } from '../../src/server/ratings';
import { SIGN_IN, signedIn, type AccountStore, type TeamRow } from './accounts';
import { busyWith, newCode, type ChallengeDeps } from './challenge';
import { outdated } from './kit-version';
import { homeSkillOf, skillOf, type Ladder } from './ladder';
import { BadRequest, readLimitedJson } from './validate';

export const LOBBY = {
  /** How old a GitHub account must be to play ranked matches: a guard against throwaway accounts (Nick's sketch). */
  minAccountAgeMs: 30 * 24 * 3600_000,
  /** A team is waiting while its wait was heard within this; one not heard for `stayMs` is taken out of the queue. */
  heardMs: 20_000, heardEveryMs: 6_000, stayMs: 2 * 60_000,
  pollS: 3,
  /** The band of ratings a team is paired within: `start` points either side, `widen` more for each `everyMs` the
   *  longer-waiting of the two has waited, and any rating once one has waited `openAfterMs`. */
  band: { start: 150, widen: 100, everyMs: 30_000, openAfterMs: 5 * 60_000 },
  /** How many ranked matches two teams may be paired for in a day: win trading needs many. */
  pairsPerDay: 3,
  /** How long a pairing's ready check lasts: both teams' waits must reach its door within it. */
  readyMs: 5 * 60_000,
  /** How long a claimed row may wait for its challenge to be written: another wait claims both rows, then writes the
   *  challenge, so a team that asks in between finds its row claimed and no challenge yet. Past this, the pairing is
   *  taken as lost (the wait that claimed it failed before writing it). */
  claimGraceMs: 30_000,
} as const;

export interface QueueRow {
  team: string; joined: number; heard: number;
  /** SHA-256 of the token the kit made for its seat at the match's door. */
  seat: string;
  /** Its skill when it joined. */
  mu: number;
  /** The challenge it was paired into; null while it waits. */
  code: string | null;
  /** In the @home pool: the local model its machine plays with (`orewar home`). Null: a team in the ranked queue. */
  home: HomeModel | null;
}
export interface LobbyStore {
  get(team: string): Promise<QueueRow | null>;
  /** Adds the team's row, or replaces it. */
  put(row: QueueRow): Promise<void>;
  heard(team: string, at: number): Promise<void>;
  /** Teams not yet paired whose wait was heard since then. */
  waiting(since: number): Promise<QueueRow[]>;
  /** Pairs the team into this challenge, if it is not paired already; says whether it did. */
  claim(team: string, code: string): Promise<boolean>;
  /** Undoes a claim of this challenge. */
  unclaim(team: string, code: string): Promise<void>;
  remove(team: string): Promise<void>;
  /** Takes the team out if it has not been paired; says whether it did. */
  removeWaiting(team: string): Promise<boolean>;
  /** Drops the unpaired rows not heard since then; answers how many teams are still in the queue. */
  sweep(since: number): Promise<number>;
}

export interface LobbyHost {
  store: LobbyStore;
  challenges: ChallengeDeps;
  accounts: AccountStore;
  /** The ladder as it stands (ladder.ts). */
  ladder(): Promise<Ladder>;
  maxBodyBytes: number;
  now(): number;
  /** 0 or 1: which of two paired teams plays the first site. Default: a coin. */
  coin?: () => number;
}

const json = (body: LobbyReply, status = 200): Response => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const fail = (status: number, error: string): Response => Response.json({ error } satisfies ApiError, { status, headers: { 'cache-control': 'no-store' } });
const SEAT = /^[0-9a-f]{64}$/;

/** The local model an @home machine says it plays with, checked: a name of the usual shape, and a digest of 64 hex
 *  digits or none. Absent: not an @home machine. */
function homeOf(value: unknown): HomeModel | null {
  if (value === undefined || value === null) return null;
  const v = value as { model?: unknown; digest?: unknown };
  if (typeof v !== 'object' || typeof v.model !== 'string' || !HOME_MODEL_NAME.test(v.model)) throw new BadRequest('home.model: the local model\'s name, as its model server lists it (1 to 100 letters, digits and . _ : / @ + -)');
  if (v.digest !== null && v.digest !== undefined && (typeof v.digest !== 'string' || !/^[0-9a-f]{64}$/.test(v.digest))) throw new BadRequest('home.digest: the SHA-256 of its weights (64 hex digits), or null');
  return { model: v.model, digest: typeof v.digest === 'string' ? v.digest : null };
}

/** The rating band, in points either side, for a pair the longer-waiting of which has waited `ms`. */
export const bandOf = (ms: number): number => (ms >= LOBBY.band.openAfterMs ? Infinity : LOBBY.band.start + LOBBY.band.widen * Math.floor(ms / LOBBY.band.everyMs));
/** Two skills apart, in the points the ladder shows. */
const apart = (a: number, b: number): number => Math.abs(a - b) * RATING.scale;
const minutes = (ms: number): string => { const m = Math.floor(ms / 60_000); return m < 1 ? 'under a minute' : `${m} min`; };

/** Why a team may not play ranked matches yet, or null. */
function unfit(team: TeamRow, now: number): string | null {
  if (now - team.githubCreated < LOBBY.minAccountAgeMs) return `ranked matches need a GitHub account at least ${Math.round(LOBBY.minAccountAgeMs / 86_400_000)} days old; yours is ${Math.floor((now - team.githubCreated) / 86_400_000)}. Challenges (\`orewar challenge\`) are open to it now.`;
  return null;
}

/** `POST /api/lobby`, `/api/lobby/wait` and `/api/lobby/leave`, each with a team token. */
export async function lobbyApi(request: Request, path: string, host: LobbyHost): Promise<Response> {
  const stale = outdated(request);
  if (stale) { await request.body?.cancel().catch(() => {}); return stale; }
  if (request.method !== 'POST') { await request.body?.cancel().catch(() => {}); return fail(405, 'use POST'); }
  const now = host.now(), who = await signedIn(host.accounts, request, now);
  if (!who) { await request.body?.cancel().catch(() => {}); return fail(401, SIGN_IN); }
  const { store } = host, team = who.team;
  try {
    if (path === LOBBY_PATH) {
      const body = await readLimitedJson(request, host.maxBodyBytes);
      const seat = typeof body === 'object' && body !== null ? (body as { seat?: unknown }).seat : undefined;
      if (typeof seat !== 'string' || !SEAT.test(seat)) throw new BadRequest('seat: the SHA-256 (64 hex digits) of the token your kit made for the match');
      const home = homeOf(typeof body === 'object' && body !== null ? (body as { home?: unknown }).home : undefined);
      const why = unfit(team, now) ?? await busyWith(host.challenges, team.id);
      if (why) return fail(409, why);
      const had = await store.get(team.id);
      if (had?.code) return json(await paired(host, had));
      const ladder = await host.ladder();
      const mu = (home ? homeSkillOf(ladder, home) : skillOf(ladder, team.id)).mu;
      await store.put({ team: team.id, joined: had?.joined ?? now, heard: now, seat, mu, code: null, home });
      const others = (await store.sweep(now - LOBBY.stayMs)) - 1;
      return json({ waiting: true, retry: LOBBY.pollS, text: home
        ? `${team.handle} is in the @home queue with ${home.model}${others > 0 ? `; ${others} other team${others === 1 ? ' is' : 's are'} queued` : ''}. It is paired only with other @home machines.`
        : `${team.handle} is in the queue for a ranked match${others > 0 ? `, with ${others} other team${others === 1 ? '' : 's'}` : ''}. \`orewar wait\` holds until you are paired and your match begins.` });
    }
    if (path === LOBBY_LEAVE_PATH) {
      await request.body?.cancel().catch(() => {});
      if (await store.removeWaiting(team.id)) return json({ over: true, text: 'Out of the queue.' });
      const row = await store.get(team.id);
      return row?.code ? fail(409, `you have been paired already: your match is challenge ${row.code}, which begins when both teams run \`orewar wait\``) : json({ over: true, text: 'You were not in the queue.' });
    }
    if (path !== LOBBY_WAIT_PATH) return fail(404, 'not found');
    await request.body?.cancel().catch(() => {});
    const row = await store.get(team.id);
    if (!row) return json({ over: true, text: 'You are not in the queue: `orewar queue` joins it.' });
    if (row.code) return json(await paired(host, row));
    if (now - row.heard >= LOBBY.heardEveryMs) await store.heard(team.id, now);
    const made = await pair(host, team, { ...row, heard: now });
    if (made) return json(made);
    const others = (await store.sweep(now - LOBBY.stayMs)) - 1, band = bandOf(now - row.joined);
    return json({
      waiting: true, retry: LOBBY.pollS,
      text: `In the queue for ${minutes(now - row.joined)}, ${others > 0 ? `with ${others} other team${others === 1 ? '' : 's'}` : 'alone so far'}; looking for a team ${band === Infinity ? 'of any rating' : `within ${band} points of yours`}.`,
    });
  } catch (e) {
    if (e instanceof BadRequest) return fail(e.status, e.message);
    throw e;
  }
}

/** A team the lobby has paired is told its challenge, once: its row goes. */
async function paired(host: LobbyHost, row: QueueRow): Promise<LobbyReply> {
  const c = await host.challenges.store.get(row.code!);
  if (!c) {
    // Claimed by another team's wait that has not written the challenge yet (or that has just given the claim back):
    // keep the row and ask again. Its `heard` stopped moving when it was claimed, so it says how long that has been.
    if (host.now() - row.heard < LOBBY.claimGraceMs) return { waiting: true, retry: LOBBY.pollS, text: 'Being paired with another team: asking again.' };
    await host.store.remove(row.team);
    return { over: true, text: 'Your pairing was lost: `orewar queue` again.' };
  }
  await host.store.remove(row.team);
  const side = c.teams[0] === row.team ? 1 : 0;
  return { code: c.code, opponent: c.names[side] ?? 'a team', expires: c.expires, text: pairedText(c.names[side] ?? 'a team', c.code) };
}
const pairedText = (opponent: string, code: string): string => `Paired with ${opponent} for a ranked match (${challengePath(code)}). It begins when both teams are waiting at it.`;

/** Pairs the team with the nearest team waiting within the band, if there is one. */
async function pair(host: LobbyHost, team: TeamRow, me: QueueRow): Promise<LobbyReply | null> {
  const { store } = host, now = host.now(), deps = host.challenges;
  // Each pool pairs only within itself: teams with teams, @home machines with @home machines. At home, two machines
  // with the same local model come last: a model against itself rates nothing.
  const same = (c: QueueRow): number => (me.home && c.home && homeKey(c.home) === homeKey(me.home) ? 1 : 0);
  const near = (await store.waiting(now - LOBBY.heardMs))
    .filter((c) => c.team !== me.team && !c.home === !me.home && apart(c.mu, me.mu) <= bandOf(now - Math.min(c.joined, me.joined)))
    .sort((a, b) => same(a) - same(b) || apart(a.mu, me.mu) - apart(b.mu, me.mu) || a.joined - b.joined);
  for (const other of near) {
    if ((await deps.store.pairedSince(me.team, other.team, now - 24 * 3600_000)) >= LOBBY.pairsPerDay) continue;
    const them = await host.accounts.team(other.team);
    if (!them) { await store.remove(other.team); continue; }
    // A team that has taken on a match some other way since it joined is no longer waiting for one.
    if (await busyWith(deps, other.team)) { await store.remove(other.team); continue; }
    if (await busyWith(deps, me.team)) { await store.remove(me.team); return { over: true, text: 'Out of the queue: your team has another match.' }; }
    const code = newCode();
    if (!(await store.claim(other.team, code))) continue;
    if (!(await store.claim(me.team, code))) { await store.unclaim(other.team, code); return null; }
    const first = (host.coin ?? (() => (crypto.getRandomValues(new Uint8Array(1))[0] & 1)))();
    const rows = first === 0 ? [[team, me], [them, other]] as const : [[them, other], [team, me]] as const;
    await deps.store.insert({
      code, created: now, expires: now + LOBBY.readyMs, status: 'accepted', changed: now, ranked: true,
      names: [rows[0][0].handle, rows[1][0].handle.toLowerCase() === rows[0][0].handle.toLowerCase() ? `${rows[1][0].handle} (2)` : rows[1][0].handle],
      hashes: [rows[0][1].seat, rows[1][1].seat], heard: [0, 0], teams: [rows[0][0].id, rows[1][0].id], quiet: [!rows[0][0].dms, !rows[1][0].dms], matchId: null, error: null,
      ...(rows[0][1].home && rows[1][1].home ? { home: [rows[0][1].home, rows[1][1].home] as [HomeModel, HomeModel] } : {}),
    });
    await store.remove(me.team);
    return { code, opponent: them.handle, expires: now + LOBBY.readyMs, text: pairedText(them.handle, code) };
  }
  return null;
}

/** The queue in memory: the stand-in's, and the tests'. */
export function memoryLobby(): LobbyStore & { rows: Map<string, QueueRow> } {
  const rows = new Map<string, QueueRow>();
  return {
    rows,
    get: async (t) => (rows.has(t) ? { ...rows.get(t)! } : null),
    put: async (r) => { rows.set(r.team, { ...r, home: r.home ?? null }); },
    heard: async (t, at) => { const r = rows.get(t); if (r) r.heard = at; },
    waiting: async (since) => [...rows.values()].filter((r) => r.code === null && r.heard > since).map((r) => ({ ...r })),
    claim: async (t, code) => { const r = rows.get(t); if (!r || r.code !== null) return false; r.code = code; return true; },
    unclaim: async (t, code) => { const r = rows.get(t); if (r?.code === code) r.code = null; },
    remove: async (t) => { rows.delete(t); },
    removeWaiting: async (t) => { const r = rows.get(t); if (!r || r.code !== null) return false; rows.delete(t); return true; },
    sweep: async (since) => { for (const [t, r] of rows) if (r.code === null && r.heard <= since) rows.delete(t); return [...rows.values()].filter((r) => r.code === null).length; },
  };
}
