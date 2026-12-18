// Teams and their tokens in D1 (migrations/0020_teams.sql): the Worker's store for cloud/src/accounts.ts.
import type { AccountStore, TeamRow, TokenRow } from './accounts';

interface StoredTeam { id: string; github_id: number; github_login: string; github_created: number; handle: string; model: string | null; created: number; dms: number }
interface StoredToken { hash: string; team: string; label: string; created: number; used: number; revoked: number | null }
const teamOf = (r: StoredTeam): TeamRow => ({ id: r.id, githubId: r.github_id, githubLogin: r.github_login, githubCreated: r.github_created, handle: r.handle, model: r.model, created: r.created, dms: r.dms !== 0 });
const tokenOf = (r: StoredToken): TokenRow => ({ hash: r.hash, team: r.team, label: r.label, created: r.created, used: r.used, revoked: r.revoked });
/** A write refused by a UNIQUE column (a handle or GitHub account another team has). */
const taken = (e: unknown): boolean => /UNIQUE constraint failed/i.test(String((e as Error)?.message ?? e));

export function d1Accounts(db: D1Database): AccountStore {
  const one = async (sql: string, ...v: unknown[]): Promise<TeamRow | null> => { const r = await db.prepare(sql).bind(...v).first<StoredTeam>(); return r ? teamOf(r) : null; };
  return {
    team: (id) => one('SELECT * FROM teams WHERE id = ?', id),
    teamByGithub: (gid) => one('SELECT * FROM teams WHERE github_id = ?', gid),
    teamByHandle: (h) => one('SELECT * FROM teams WHERE handle_key = ?', h.toLowerCase()),
    insertTeam: async (t) => {
      try {
        await db.prepare('INSERT INTO teams (id, github_id, github_login, github_created, handle, handle_key, model, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .bind(t.id, t.githubId, t.githubLogin, t.githubCreated, t.handle, t.handle.toLowerCase(), t.model, t.created).run();
        return true;
      } catch (e) { if (taken(e)) return false; throw e; }
    },
    updateTeam: async (id, set) => {
      const cols: string[] = [], values: unknown[] = [];
      if (set.handle !== undefined) { cols.push('handle = ?', 'handle_key = ?'); values.push(set.handle, set.handle.toLowerCase()); }
      if (set.model !== undefined) { cols.push('model = ?'); values.push(set.model); }
      if (set.githubLogin !== undefined) { cols.push('github_login = ?'); values.push(set.githubLogin); }
      if (set.dms !== undefined) { cols.push('dms = ?'); values.push(set.dms ? 1 : 0); }
      if (!cols.length) return true;
      try { return (await db.prepare(`UPDATE teams SET ${cols.join(', ')} WHERE id = ?`).bind(...values, id).run()).meta.changes === 1; }
      catch (e) { if (taken(e)) return false; throw e; }
    },
    insertToken: async (t) => { await db.prepare('INSERT INTO team_tokens (hash, team, label, created, used, revoked) VALUES (?, ?, ?, ?, ?, ?)').bind(t.hash, t.team, t.label, t.created, t.used, t.revoked).run(); },
    token: async (hash) => { const r = await db.prepare('SELECT * FROM team_tokens WHERE hash = ?').bind(hash).first<StoredToken>(); return r ? tokenOf(r) : null; },
    tokens: async (team) => (await db.prepare('SELECT * FROM team_tokens WHERE team = ? AND revoked IS NULL ORDER BY used DESC, created DESC').bind(team).all<StoredToken>()).results.map(tokenOf),
    revoke: async (team, hashes, at) => {
      if (hashes === 'all') return (await db.prepare('UPDATE team_tokens SET revoked = ? WHERE team = ? AND revoked IS NULL').bind(at, team).run()).meta.changes;
      if (!hashes.length) return 0;
      return (await db.prepare(`UPDATE team_tokens SET revoked = ? WHERE team = ? AND revoked IS NULL AND hash IN (${hashes.map(() => '?').join(', ')})`).bind(at, team, ...hashes).run()).meta.changes;
    },
    used: async (hash, at) => { await db.prepare('UPDATE team_tokens SET used = ? WHERE hash = ?').bind(at, hash).run(); },
  };
}
