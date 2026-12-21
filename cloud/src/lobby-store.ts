// The lobby's queue and the ladder's results in D1 (migrations/0021_lobby.sql): the Worker's stores for lobby.ts and
// ladder.ts.
import type { HomeModel, MatchFaction } from '../../src/server/api';
import type { TeamRow } from './accounts';
import { rankedResult, type LadderSource } from './ladder';
import type { LobbyStore, QueueRow } from './lobby';

export function d1Lobby(db: D1Database): LobbyStore {
  return {
    get: async (t) => { const r = await db.prepare('SELECT * FROM lobby WHERE team = ?').bind(t).first<Stored>(); return r ? rowOf(r) : null; },
    put: async (r) => { await db.prepare('INSERT OR REPLACE INTO lobby (team, joined, heard, seat, mu, code, home) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(r.team, r.joined, r.heard, r.seat, r.mu, r.code, r.home ? JSON.stringify(r.home) : null).run(); },
    heard: async (t, at) => { await db.prepare('UPDATE lobby SET heard = ? WHERE team = ?').bind(at, t).run(); },
    waiting: async (since) => (await db.prepare('SELECT * FROM lobby WHERE code IS NULL AND heard > ?').bind(since).all<Stored>()).results.map(rowOf),
    // One statement each, checking as it writes: of two waits claiming one team, one does.
    claim: async (t, code) => (await db.prepare('UPDATE lobby SET code = ? WHERE team = ? AND code IS NULL').bind(code, t).run()).meta.changes === 1,
    unclaim: async (t, code) => { await db.prepare('UPDATE lobby SET code = NULL WHERE team = ? AND code = ?').bind(t, code).run(); },
    remove: async (t) => { await db.prepare('DELETE FROM lobby WHERE team = ?').bind(t).run(); },
    removeWaiting: async (t) => (await db.prepare('DELETE FROM lobby WHERE team = ? AND code IS NULL').bind(t).run()).meta.changes === 1,
    sweep: async (since) => {
      const [, n] = await db.batch<{ n: number }>([
        db.prepare('DELETE FROM lobby WHERE code IS NULL AND heard <= ?').bind(since),
        db.prepare('SELECT COUNT(*) AS n FROM lobby WHERE code IS NULL'),
      ]);
      return n.results[0]?.n ?? 0;
    },
  };
}

interface Joined { id: string; finished: number; factions: string; team_a: string; team_b: string; home: string | null }
/** A queue row as D1 keeps it: the @home model as JSON. */
type Stored = Omit<QueueRow, 'home'> & { home: string | null };
const rowOf = (r: Stored): QueueRow => ({ ...r, home: r.home ? JSON.parse(r.home) as HomeModel : null });
interface StoredTeam { id: string; github_id: number; github_login: string; github_created: number; handle: string; model: string | null; created: number; dms: number }

/** The ladder's results: the ranked challenges whose matches finished with a place for each side and are not void. */
export function d1Ladder(db: D1Database): LadderSource {
  return {
    results: async () => {
      const rows = (await db.prepare(`SELECT m.id, m.finished, m.factions, c.team_a, c.team_b, c.home FROM challenges c JOIN matches m ON m.id = c.match_id
        WHERE c.ranked = 1 AND c.team_a IS NOT NULL AND c.team_b IS NOT NULL AND m.status = 'done' AND m.finished IS NOT NULL AND m.void_reason IS NULL ORDER BY m.finished, m.id`).all<Joined>()).results;
      return rows.flatMap((r) => rankedResult(r.id, r.finished, [r.team_a, r.team_b], JSON.parse(r.factions) as MatchFaction[], r.home ? JSON.parse(r.home) as [HomeModel, HomeModel] : null));
    },
    teams: async (ids) => {
      const out: TeamRow[] = [];
      for (let i = 0; i < ids.length; i += 90) {
        const part = ids.slice(i, i + 90);
        if (!part.length) break;
        const rows = (await db.prepare(`SELECT * FROM teams WHERE id IN (${part.map(() => '?').join(', ')})`).bind(...part).all<StoredTeam>()).results;
        out.push(...rows.map((r) => ({ id: r.id, githubId: r.github_id, githubLogin: r.github_login, githubCreated: r.github_created, handle: r.handle, model: r.model, created: r.created, dms: r.dms !== 0 })));
      }
      return out;
    },
    queued: async () => (await db.prepare('SELECT COUNT(*) AS n FROM lobby WHERE code IS NULL').first<{ n: number }>())?.n ?? 0,
  };
}

