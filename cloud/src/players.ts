// The players: one per model, each keeping its repository and dev box for good. Anyone may list the enabled ones;
// the admin (behind Cloudflare Access) adds, changes and removes them. A player is given no play guidance: nothing
// here carries instructions, only who plays (and, with `narrate`, how it is asked to think).
import { THINKING_EFFORTS, type ApiError, type CreatePlayerBody, type Player, type PlayersPage, type PlayerTier, type ThinkingEffort, type UpdatePlayerBody } from '../../src/server/api';
import { accessGate } from './admin';
import { repoName } from './devbox';
import type { Env } from './env';
import { BadRequest, readLimitedJson } from './validate';

interface Row { model: string; repo: string; label: string; vendor: string; tier: PlayerTier; enabled: number; note: string | null; description: string | null; narrate: number; effort: string | null; created: number }

const TIERS: readonly PlayerTier[] = ['frontier', 'mid', 'cheap'];
/** A model id: a catalogue one ("vendor/name") or one on a custom endpoint ("custom-{slug}/name"), which plays but is never rated. */
const MODEL = /^[a-z0-9][a-z0-9._-]{0,63}\/[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const REPO = /^[a-z0-9-]{1,63}$/;
export const MAX_PLAYERS = 100;
const ORDER = "ORDER BY CASE tier WHEN 'frontier' THEN 0 WHEN 'mid' THEN 1 ELSE 2 END, vendor, label";

const json = (body: unknown, status = 200): Response => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const fail = (status: number, error: string, headers: Record<string, string> = {}): Response =>
  Response.json({ error } satisfies ApiError, { status, headers: { 'cache-control': 'no-store', ...headers } });

const playerOf = (r: Row): Player => ({ model: r.model, repo: r.repo, label: r.label, vendor: r.vendor, tier: r.tier, enabled: r.enabled === 1, note: r.note, description: r.description ?? null, narrate: r.narrate === 1, effort: (r.effort as ThinkingEffort | null) ?? null, created: r.created });

function object(v: unknown): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new BadRequest('the body must be a JSON object');
  return v as Record<string, unknown>;
}
function only(v: Record<string, unknown>, keys: readonly string[]): void {
  const extra = Object.keys(v).find((k) => !keys.includes(k));
  if (extra !== undefined) throw new BadRequest(`player: unknown field "${extra.slice(0, 40)}"`);
}
function words(v: unknown, field: string, max: number): string {
  if (typeof v !== 'string' || !v.trim() || v.length > max || /[\u0000-\u001f]/.test(v)) throw new BadRequest(`${field}: text of 1 to ${max} characters`);
  return v.trim();
}
const tier = (v: unknown): PlayerTier => { if (!TIERS.includes(v as PlayerTier)) throw new BadRequest(`tier: one of ${TIERS.join(', ')}`); return v as PlayerTier; };
const flag = (v: unknown, field = 'enabled'): boolean => { if (typeof v !== 'boolean') throw new BadRequest(`${field}: true or false`); return v; };
const effort = (v: unknown): ThinkingEffort | null => { if (v !== null && !THINKING_EFFORTS.includes(v as ThinkingEffort)) throw new BadRequest(`effort: one of ${THINKING_EFFORTS.join(', ')}, or null for the model's own`); return v as ThinkingEffort | null; };
const note = (v: unknown): string | null => (v === null ? null : words(v, 'note', 300));
const description = (v: unknown): string | null => (v === null ? null : words(v, 'description', 200));

export function parseCreatePlayer(v: unknown): CreatePlayerBody {
  const b = object(v);
  only(b, ['model', 'label', 'vendor', 'tier', 'enabled', 'note', 'description', 'narrate', 'effort']);
  if (typeof b.model !== 'string' || !MODEL.test(b.model)) throw new BadRequest('model: an AI Gateway catalogue id, like "anthropic/claude-opus-5.5", or a custom endpoint\'s, like "custom-lab/llama-4"');
  return {
    model: b.model, label: words(b.label, 'label', 60), vendor: words(b.vendor, 'vendor', 40), tier: tier(b.tier),
    enabled: b.enabled === undefined ? true : flag(b.enabled), note: b.note === undefined ? null : note(b.note),
    description: b.description === undefined ? null : description(b.description),
    narrate: b.narrate === undefined ? false : flag(b.narrate, 'narrate'),
    effort: b.effort === undefined ? null : effort(b.effort),
  };
}

export function parseUpdatePlayer(v: unknown): UpdatePlayerBody {
  const b = object(v);
  only(b, ['label', 'vendor', 'tier', 'enabled', 'note', 'description', 'narrate', 'effort']);
  const out: UpdatePlayerBody = {};
  if (b.label !== undefined) out.label = words(b.label, 'label', 60);
  if (b.vendor !== undefined) out.vendor = words(b.vendor, 'vendor', 40);
  if (b.tier !== undefined) out.tier = tier(b.tier);
  if (b.enabled !== undefined) out.enabled = flag(b.enabled);
  if (b.note !== undefined) out.note = note(b.note);
  if (b.description !== undefined) out.description = description(b.description);
  if (b.narrate !== undefined) out.narrate = flag(b.narrate, 'narrate');
  if (b.effort !== undefined) out.effort = effort(b.effort);
  if (!Object.keys(out).length) throw new BadRequest('player: nothing to change');
  return out;
}

/** The player for a model, enabled or not; null for a model that is not one. */
export const playerFor = async (env: Env, model: string): Promise<Player | null> => {
  const row = await env.DB.prepare('SELECT * FROM players WHERE model = ?').bind(model).first<Row>();
  return row ? playerOf(row) : null;
};

/** How a model's player is asked to think: whether to summarise its thinking, and the reasoning effort its calls ask
 *  for (none for a model that is not a player). */
export async function thinkingOf(env: Pick<Env, 'DB'>, model: string): Promise<{ narrate: boolean; effort: ThinkingEffort | null }> {
  const row = await env.DB.prepare('SELECT narrate, effort FROM players WHERE model = ?').bind(model).first<{ narrate: number; effort: string | null }>();
  return { narrate: row?.narrate === 1, effort: (row?.effort as ThinkingEffort | null | undefined) ?? null };
}

/** The players' labels by model, for the models given. */
export async function labelsFor(env: Env, models: readonly string[]): Promise<Map<string, string>> {
  const wanted = [...new Set(models)];
  if (!wanted.length) return new Map();
  const rows = await env.DB.prepare(`SELECT model, label FROM players WHERE model IN (${wanted.map(() => '?').join(', ')})`).bind(...wanted).all<{ model: string; label: string }>();
  return new Map(rows.results.map((r) => [r.model, r.label]));
}

const one = (env: Env, repo: string) => env.DB.prepare('SELECT * FROM players WHERE repo = ?').bind(repo).first<Row>();

async function add(request: Request, env: Env): Promise<Response> {
  const p = parseCreatePlayer(await readLimitedJson(request, 4096));
  const repo = repoName(p.model);
  // Two models that make the same repository name would share a box: refused, as is a model already listed.
  const added = await env.DB.prepare(
    `INSERT INTO players (model, repo, label, vendor, tier, enabled, note, description, narrate, effort, created)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?10, ?11, ?12, ?8 WHERE (SELECT COUNT(*) FROM players) < ?9
       AND NOT EXISTS (SELECT 1 FROM players WHERE model = ?1 OR repo = ?2)`,
  ).bind(p.model, repo, p.label, p.vendor, p.tier, p.enabled === false ? 0 : 1, p.note ?? null, Date.now(), MAX_PLAYERS, p.description ?? null, p.narrate ? 1 : 0, p.effort ?? null).run();
  if (added.meta.changes !== 1) {
    const clash = await env.DB.prepare('SELECT model FROM players WHERE model = ? OR repo = ?').bind(p.model, repo).first<{ model: string }>();
    return clash ? fail(409, `${clash.model} is already a player${clash.model === p.model ? '' : ` with the same repository name (${repo})`}`) : fail(409, `there are already ${MAX_PLAYERS} players`);
  }
  return json(playerOf((await one(env, repo))!), 201);
}

async function update(request: Request, env: Env, repo: string): Promise<Response> {
  const u = parseUpdatePlayer(await readLimitedJson(request, 4096));
  const sets: string[] = [], values: unknown[] = [];
  for (const [k, v] of Object.entries(u)) { sets.push(`${k} = ?`); values.push(typeof v === 'boolean' ? (v ? 1 : 0) : v); }
  const done = await env.DB.prepare(`UPDATE players SET ${sets.join(', ')} WHERE repo = ?`).bind(...values, repo).run();
  return done.meta.changes === 1 ? json(playerOf((await one(env, repo))!)) : fail(404, 'no such player');
}

/** `/api/players` and everything under `/api/admin/players`. */
export async function playersApi(request: Request, env: Env, path: string): Promise<Response> {
  const method = request.method;
  if (path === '/api/players') {
    if (method !== 'GET') return fail(405, 'method not allowed', { allow: 'GET' });
    const rows = await env.DB.prepare(`SELECT * FROM players WHERE enabled = 1 ${ORDER}`).all<Row>();
    return json({ players: rows.results.map(playerOf) } satisfies PlayersPage);
  }
  const admin = await accessGate(request, env);
  if ('status' in admin) { request.body?.cancel().catch(() => {}); return fail(admin.status, admin.error); }
  if (path === '/api/admin/players') {
    if (method === 'POST') return add(request, env);
    if (method !== 'GET') return fail(405, 'method not allowed', { allow: 'GET, POST' });
    const rows = await env.DB.prepare(`SELECT * FROM players ${ORDER}`).all<Row>();
    return json({ players: rows.results.map(playerOf) } satisfies PlayersPage);
  }
  const repo = /^\/api\/admin\/players\/([^/]+)$/.exec(path)?.[1];
  if (!repo || !REPO.test(repo)) return fail(404, 'no such player');
  if (method === 'GET') { const row = await one(env, repo); return row ? json(playerOf(row)) : fail(404, 'no such player'); }
  if (method === 'PATCH') return update(request, env, repo);
  if (method === 'DELETE') {
    const done = await env.DB.prepare('DELETE FROM players WHERE repo = ?').bind(repo).run();
    return done.meta.changes === 1 ? new Response(null, { status: 204 }) : fail(404, 'no such player');
  }
  return fail(405, 'method not allowed', { allow: 'GET, PATCH, DELETE' });
}
