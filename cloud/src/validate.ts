// Checks a `POST /api/matches` body before anything is created. The runner checks again (it owns the maps and
// the budget maxima); this is the cheap first gate and the place the Worker's own limits apply.
// Nothing from Workers here: the local stand-in (scripts/dev-hosted.ts) uses it too.
import type { CreateMatchBody } from '../../src/server/api';
import { LIMITS, type AdapterName as Adapter, type CommentaryRequest, type FactionRequest, type MatchRequest } from '../../src/server/protocol';
import type { Limits } from './limits';

export class BadRequest extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

const ADAPTERS: readonly Adapter[] = ['anthropic', 'openai', 'scripted'];

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function onlyKeys(v: Record<string, unknown>, allowed: string[], where: string): void {
  for (const k of Object.keys(v)) if (!allowed.includes(k)) throw new BadRequest(`${where}: unknown field "${k.slice(0, 40)}"`);
}
function text(v: unknown, where: string, max: number, pattern?: RegExp): string {
  if (typeof v !== 'string' || v.length === 0 || v.length > max) throw new BadRequest(`${where}: must be a string of 1 to ${max} characters`);
  if (pattern && !pattern.test(v)) throw new BadRequest(`${where}: not an allowed value`);
  return v;
}

/** https only, and no host that is obviously private: the runner must not be pointed at internal services.
 *  The runner applies the full rule (it resolves names); this refuses the plain cases early. */
export function checkBaseUrl(raw: string, where: string): string {
  let url: URL;
  try { url = new URL(raw); } catch { throw new BadRequest(`${where}: not a URL`); }
  if (url.protocol !== 'https:') throw new BadRequest(`${where}: must be https`);
  if (url.username || url.password) throw new BadRequest(`${where}: must not carry credentials`);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const privateName = host === 'localhost' || !host.includes('.') && !host.includes(':')
    || /\.(localhost|local|internal|lan|home|intranet|corp)$/.test(host);
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  let privateAddress = host.includes(':'); // every IPv6 literal: public model endpoints have names
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    privateAddress = a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0)
      || (a === 198 && (b === 18 || b === 19));
  }
  if (privateName || privateAddress) throw new BadRequest(`${where}: must be a public host`);
  return raw;
}

function faction(v: unknown, i: number, allowPrivate: boolean): FactionRequest {
  const where = `factions[${i}]`;
  if (!isObject(v)) throw new BadRequest(`${where}: must be an object`);
  onlyKeys(v, ['name', 'adapter', 'model', 'baseUrl', 'apiKey', 'vision', 'effort'], where);
  const out: FactionRequest = {
    name: text(v.name, `${where}.name`, 40, /^[^\u0000-\u001f\u007f]+$/),
    adapter: text(v.adapter, `${where}.adapter`, 20) as Adapter,
  };
  if (!ADAPTERS.includes(out.adapter)) throw new BadRequest(`${where}.adapter: must be one of ${ADAPTERS.join(', ')}`);
  if (v.model !== undefined) out.model = text(v.model, `${where}.model`, 120, /^[\w.:\/@-]+$/);
  if (v.baseUrl !== undefined) {
    out.baseUrl = text(v.baseUrl, `${where}.baseUrl`, 300);
    if (!allowPrivate) checkBaseUrl(out.baseUrl, `${where}.baseUrl`);
  }
  if (v.apiKey !== undefined) out.apiKey = text(v.apiKey, `${where}.apiKey`, 400, /^[\x21-\x7e]+$/);
  if (v.vision !== undefined) {
    if (typeof v.vision !== 'boolean') throw new BadRequest(`${where}.vision: must be true or false`);
    out.vision = v.vision;
  }
  if (v.effort !== undefined) out.effort = text(v.effort, `${where}.effort`, 20, /^[a-z]+$/);
  if (out.adapter !== 'scripted' && !out.model) throw new BadRequest(`${where}.model: a model faction needs a model`);
  return out;
}

/** The commentator: a model's settings as a faction gives them, and budgets. The runner holds the budgets to its
 *  own maxima; the spending limit is always sent, held here to the Worker's (MAX_COMMENTARY_USD). */
function commentary(v: unknown, limits: Limits, allowPrivate: boolean): CommentaryRequest {
  const where = 'commentary';
  if (limits.maxCommentaryUsd <= 0) throw new BadRequest(`${where}: this server writes no commentaries`);
  if (!isObject(v)) throw new BadRequest(`${where}: must be an object`);
  onlyKeys(v, ['adapter', 'model', 'baseUrl', 'apiKey', 'effort', 'budgets'], where);
  if (v.adapter !== 'anthropic' && v.adapter !== 'openai') throw new BadRequest(`${where}.adapter: must be one of anthropic, openai`);
  const out: CommentaryRequest = {
    adapter: v.adapter,
    model: text(v.model, `${where}.model`, 120, /^[\w.:\/@-]+$/),
    apiKey: text(v.apiKey, `${where}.apiKey`, 400, /^[\x21-\x7e]+$/),
  };
  if (v.baseUrl !== undefined) {
    out.baseUrl = text(v.baseUrl, `${where}.baseUrl`, 300);
    if (!allowPrivate) checkBaseUrl(out.baseUrl, `${where}.baseUrl`);
  }
  if (v.effort !== undefined) out.effort = text(v.effort, `${where}.effort`, 20, /^[a-z]+$/);
  const budgets: NonNullable<CommentaryRequest['budgets']> = {};
  if (v.budgets !== undefined) {
    if (!isObject(v.budgets)) throw new BadRequest(`${where}.budgets: must be an object`);
    onlyKeys(v.budgets, ['toolCalls', 'outputTokens', 'maxUsd'], `${where}.budgets`);
    for (const k of ['toolCalls', 'outputTokens', 'maxUsd'] as const) {
      const n = v.budgets[k];
      if (n === undefined) continue;
      if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) throw new BadRequest(`${where}.budgets.${k}: must be a number above 0`);
      budgets[k] = n;
    }
  }
  budgets.maxUsd = Math.min(budgets.maxUsd ?? LIMITS.commentary.defaults.maxUsd, limits.maxCommentaryUsd);
  out.budgets = budgets;
  return out;
}

/** The request for the runner (rebuilt field by field, so nothing unexpected passes through) and the gallery flag.
 *  `allowPrivate` leaves the base URLs to the runner: only for the local stand-in, whose runner is told the same. */
export function validateCreate(body: unknown, limits: Limits, allowPrivate = false): { request: MatchRequest & { seed: number; spendCapUsd: number }; isPublic: boolean } {
  if (!isObject(body)) throw new BadRequest('the body must be a JSON object');
  onlyKeys(body, ['map', 'seed', 'rules', 'budgets', 'factions', 'spendCapUsd', 'commentary', 'public'], 'match');
  const map = text(body.map, 'map', 64, /^[a-z0-9][a-z0-9-]*$/);

  let seed: number;
  if (body.seed === undefined) seed = crypto.getRandomValues(new Uint32Array(1))[0] >>> 1;
  else if (typeof body.seed === 'number' && Number.isSafeInteger(body.seed) && body.seed >= 0) seed = body.seed;
  else throw new BadRequest('seed: must be a whole number, 0 or more');

  let rules: MatchRequest['rules'];
  if (body.rules !== undefined) {
    if (!isObject(body.rules)) throw new BadRequest('rules: must be an object');
    onlyKeys(body.rules, ['tickCap'], 'rules');
    rules = {};
    const cap = body.rules.tickCap;
    if (cap !== undefined) {
      if (typeof cap !== 'number' || !Number.isInteger(cap) || cap < 1) throw new BadRequest('rules.tickCap: must be a whole number, 1 or more');
      if (cap > limits.maxTickCap) throw new BadRequest(`rules.tickCap: at most ${limits.maxTickCap}`);
      rules.tickCap = cap;
    }
  }

  let budgets: Record<string, number> | undefined;
  if (body.budgets !== undefined) {
    if (!isObject(body.budgets)) throw new BadRequest('budgets: must be an object');
    budgets = {};
    const entries = Object.entries(body.budgets);
    if (entries.length > 32) throw new BadRequest('budgets: too many entries');
    for (const [k, v] of entries) {
      if (!/^[A-Za-z]\w{0,39}$/.test(k) || typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new BadRequest('budgets: each entry must be a name and a number, 0 or more');
      budgets[k] = v;
    }
  }

  if (!Array.isArray(body.factions) || body.factions.length < 2 || body.factions.length > limits.maxFactions) {
    throw new BadRequest(`factions: must be a list of 2 to ${limits.maxFactions}`);
  }
  const factions = body.factions.map((f, i) => faction(f, i, allowPrivate));
  if (new Set(factions.map((f) => f.name)).size !== factions.length) throw new BadRequest('factions: names must differ');

  let spendCapUsd = limits.defaultSpendCapUsd;
  if (body.spendCapUsd !== undefined) {
    if (typeof body.spendCapUsd !== 'number' || !Number.isFinite(body.spendCapUsd) || body.spendCapUsd <= 0) throw new BadRequest('spendCapUsd: must be a number above 0');
    if (body.spendCapUsd > limits.maxSpendCapUsd) throw new BadRequest(`spendCapUsd: at most ${limits.maxSpendCapUsd}`);
    spendCapUsd = body.spendCapUsd;
  }
  if (body.public !== undefined && typeof body.public !== 'boolean') throw new BadRequest('public: must be true or false');

  const request: MatchRequest & { seed: number; spendCapUsd: number } = { map, seed, factions, spendCapUsd };
  if (rules) request.rules = rules;
  if (budgets) request.budgets = budgets;
  if (body.commentary !== undefined) request.commentary = commentary(body.commentary, limits, allowPrivate);
  return { request, isPublic: body.public !== false };
}

/** Reads a body of at most `max` bytes, whatever Content-Length claims. */
export async function readLimitedJson(request: Request, max: number): Promise<unknown> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > max) throw new BadRequest(`the body is larger than ${max} bytes`, 413);
  if (!request.body) throw new BadRequest('a JSON body is required');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new BadRequest(`the body is larger than ${max} bytes`, 413);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
  try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new BadRequest('the body is not JSON'); }
}
