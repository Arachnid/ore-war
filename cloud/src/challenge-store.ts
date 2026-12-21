// Challenges in D1 (migrations/0019_challenges.sql): the Worker's store for cloud/src/challenge.ts.
import type { HomeModel } from '../../src/server/api';
import type { ChallengeRow, ChallengeStore } from './challenge';

interface Stored {
  code: string; created: number; expires: number; status: ChallengeRow['status']; changed: number;
  name_a: string; hash_a: string; heard_a: number; name_b: string | null; hash_b: string | null; heard_b: number;
  match_id: string | null; error: string | null; team_a: string | null; team_b: string | null; ranked: number; quiet_a: number; quiet_b: number; home: string | null;
}
const rowOf = (r: Stored): ChallengeRow => ({
  code: r.code, created: r.created, expires: r.expires, status: r.status, changed: r.changed,
  names: [r.name_a, r.name_b], hashes: [r.hash_a, r.hash_b], heard: [r.heard_a, r.heard_b], teams: [r.team_a, r.team_b], ranked: r.ranked === 1, quiet: [r.quiet_a === 1, r.quiet_b === 1], ...(r.home ? { home: JSON.parse(r.home) as [HomeModel, HomeModel] } : {}), matchId: r.match_id, error: r.error,
});

export function d1Challenges(db: D1Database): ChallengeStore {
  return {
    get: async (code) => { const r = await db.prepare('SELECT * FROM challenges WHERE code = ?').bind(code).first<Stored>(); return r ? rowOf(r) : null; },
    insert: async (c) => {
      await db.prepare('INSERT INTO challenges (code, created, expires, status, changed, name_a, hash_a, heard_a, name_b, hash_b, heard_b, team_a, team_b, ranked, quiet_a, quiet_b, home, match_id, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(c.code, c.created, c.expires, c.status, c.changed, c.names[0], c.hashes[0], c.heard[0], c.names[1], c.hashes[1], c.heard[1], c.teams[0], c.teams[1], c.ranked ? 1 : 0, c.quiet[0] ? 1 : 0, c.quiet[1] ? 1 : 0, c.home ? JSON.stringify(c.home) : null, c.matchId, c.error).run();
    },
    // One statement that checks the status as it changes it, so that of two requests only one takes the step.
    move: async (code, from, set, now) => {
      const cols: string[] = ['changed = ?'], values: unknown[] = [now];
      if (set.status !== undefined) { cols.push('status = ?'); values.push(set.status); }
      if (set.names !== undefined) { cols.push('name_b = ?'); values.push(set.names[1]); }
      if (set.hashes !== undefined) { cols.push('hash_b = ?'); values.push(set.hashes[1]); }
      if (set.teams !== undefined) { cols.push('team_b = ?'); values.push(set.teams[1]); }
      if (set.quiet !== undefined) { cols.push('quiet_b = ?'); values.push(set.quiet[1] ? 1 : 0); }
      if (set.matchId !== undefined) { cols.push('match_id = ?'); values.push(set.matchId); }
      if (set.error !== undefined) { cols.push('error = ?'); values.push(set.error); }
      const done = await db.prepare(`UPDATE challenges SET ${cols.join(', ')} WHERE code = ? AND status = ?`).bind(...values, code, from).run();
      return done.meta.changes === 1;
    },
    heard: async (code, side, at) => { await db.prepare(`UPDATE challenges SET ${side === 0 ? 'heard_a' : 'heard_b'} = ? WHERE code = ?`).bind(at, code).run(); },
    live: async (team, since) => (await db.prepare(`SELECT * FROM challenges WHERE (team_a = ?1 OR team_b = ?1) AND (status IN ('open', 'accepted', 'starting') OR (status = 'playing' AND changed > ?2))`).bind(team, since).all<Stored>()).results.map(rowOf),
    madeSince: async (team, since) => (await db.prepare('SELECT COUNT(*) AS n FROM challenges WHERE team_a = ? AND created > ? AND ranked = 0').bind(team, since).first<{ n: number }>())?.n ?? 0,
    pairedSince: async (a, b, since) => (await db.prepare(`SELECT COUNT(*) AS n FROM challenges WHERE ranked = 1 AND created > ?1 AND ((team_a = ?2 AND team_b = ?3) OR (team_a = ?3 AND team_b = ?2)) AND status IN ('accepted', 'starting', 'playing')`).bind(since, a, b).first<{ n: number }>())?.n ?? 0,
  };
}
