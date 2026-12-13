// Checking a match request. Everything a stranger can send is checked here, before anything runs.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RULES, type Budgets } from '../config';
import { DEFAULT_BUDGETS } from '../harness/match';
import { loadMap } from '../sim/map';
import type { MapFile } from '../sim/types';
import { baseUrlProblem, type Lookup } from './net';
import { LIMITS, type CommentaryCaps, type CommentaryRequest, type FactionRequest } from './protocol';

/** A request the runner will not serve. The message goes to the caller; it never holds a key. */
export class RequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
const bad = (message: string): never => { throw new RequestError(400, message); };

export interface ValidMatch {
  mapName: string; map: MapFile; seed: number;
  rules: { tickCap?: number }; tickCap: number;
  budgets: Budgets;
  factions: FactionRequest[];
  spendCapUsd?: number;
  /** The commentator and its budgets, each set and within the limits. */
  commentary?: CommentaryRequest & { budgets: CommentaryCaps };
}
export interface ValidateOptions { mapsDir: string; allowPrivate: boolean; lookup?: Lookup; maxBudgets?: Budgets; maxCommentary?: CommentaryCaps }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
function onlyKeys(v: Record<string, unknown>, allowed: string[], what: string): void {
  for (const k of Object.keys(v)) if (!allowed.includes(k)) bad(`${what}: "${k.slice(0, 40)}" is not a setting this server accepts (it takes ${allowed.join(', ')})`);
}
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'none'];
const FACTION_KEYS = ['name', 'adapter', 'model', 'baseUrl', 'apiKey', 'vision', 'effort'];
const BUDGET_KEYS = Object.keys(DEFAULT_BUDGETS) as (keyof Budgets)[];
const COMMENTARY_KEYS = ['adapter', 'model', 'baseUrl', 'apiKey', 'effort', 'budgets'];
const CAP_KEYS = Object.keys(LIMITS.commentary.max) as (keyof CommentaryCaps)[];

/** The settings of a model, as a faction and the commentator both give them: adapter, model, key, effort, base URL. */
async function checkModel(f: Record<string, unknown>, what: string, who: string, o: ValidateOptions): Promise<void> {
  if (typeof f.model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,99}$/.test(f.model)) return bad(`${what}.model: ${who} needs the model's name (up to 100 letters, digits and . _ : / @ -)`);
  // Printable and without spaces: it goes into a request header as it is.
  if (typeof f.apiKey !== 'string' || !/^[\x21-\x7e]{8,512}$/.test(f.apiKey)) return bad(`${what}.apiKey: ${who} needs its API key (8 to 512 printable characters, no spaces)`);
  if (f.effort !== undefined && f.adapter !== 'anthropic') return bad(`${what}.effort: only the anthropic adapter takes an effort`);
  if (f.effort !== undefined && (typeof f.effort !== 'string' || !EFFORTS.includes(f.effort))) return bad(`${what}.effort: must be one of ${EFFORTS.join(', ')}`);
  if (f.baseUrl !== undefined) {
    if (typeof f.baseUrl !== 'string' || f.baseUrl.length > 500) return bad(`${what}.baseUrl: must be a URL`);
    const problem = await baseUrlProblem(f.baseUrl, o);
    if (problem) return bad(`${what}.baseUrl: ${problem}`);
  }
}

/** The commentator a request asks for, with every budget filled in and none above the server's. */
async function checkCommentary(c: unknown, o: ValidateOptions): Promise<NonNullable<ValidMatch['commentary']>> {
  const what = 'commentary';
  if (!isObject(c)) return bad(`${what}: must be an object (leave it out for a match with no commentary)`);
  onlyKeys(c, COMMENTARY_KEYS, what);
  if (c.adapter !== 'openai' && c.adapter !== 'anthropic') return bad(`${what}.adapter: must be "openai" or "anthropic"`);
  await checkModel(c, what, 'the commentator', o);
  const max = o.maxCommentary ?? LIMITS.commentary.max;
  const budgets: CommentaryCaps = { ...LIMITS.commentary.defaults };
  if (c.budgets !== undefined) {
    if (!isObject(c.budgets)) return bad(`${what}.budgets: must be an object`);
    onlyKeys(c.budgets, CAP_KEYS, `${what}.budgets`);
    for (const k of CAP_KEYS) {
      const v = c.budgets[k];
      if (v === undefined) continue;
      if (k === 'maxUsd' ? typeof v !== 'number' || !Number.isFinite(v) || v <= 0 : typeof v !== 'number' || !Number.isInteger(v) || v < 1) return bad(`${what}.budgets.${k}: must be ${k === 'maxUsd' ? 'a number of dollars above 0' : 'a whole number, 1 or more'}`);
      budgets[k] = v as number;
    }
  }
  for (const k of CAP_KEYS) budgets[k] = Math.min(budgets[k], max[k]);
  return {
    adapter: c.adapter, model: c.model as string, apiKey: c.apiKey as string, budgets,
    ...(c.baseUrl !== undefined ? { baseUrl: c.baseUrl as string } : {}), ...(c.effort !== undefined ? { effort: c.effort as string } : {}),
  };
}

export async function validateMatchRequest(body: unknown, o: ValidateOptions): Promise<ValidMatch> {
  if (!isObject(body)) return bad('the request body must be a JSON object');
  onlyKeys(body, ['map', 'seed', 'rules', 'budgets', 'factions', 'spendCapUsd', 'commentary'], 'request');

  // The map is a name, never a path: only letters, digits, "-" and "_" get as far as the file system.
  const named = typeof body.map === 'string' ? /^([A-Za-z0-9][A-Za-z0-9_-]{0,63})(\.json)?$/.exec(body.map) : null;
  if (!named) return bad('map: must be the name of a map in maps/, such as "faultline"');
  const mapPath = join(o.mapsDir, `${named[1]}.json`);
  if (!existsSync(mapPath)) return bad(`map: there is no map called "${named[1]}"`);
  const map = JSON.parse(readFileSync(mapPath, 'utf8')) as MapFile;

  const seed = body.seed === undefined ? Math.floor(Math.random() * 0x7fffffff) + 1 : body.seed;
  if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) return bad('seed: must be a whole number from 0 to 4294967295');

  const rules: { tickCap?: number } = {};
  if (body.rules !== undefined) {
    if (!isObject(body.rules)) return bad('rules: must be an object');
    onlyKeys(body.rules, ['tickCap'], 'rules');
    const cap = body.rules.tickCap;
    if (cap !== undefined) {
      if (typeof cap !== 'number' || !Number.isInteger(cap) || cap < RULES.wakeInterval || cap > LIMITS.tickCap) return bad(`rules.tickCap: must be a whole number from ${RULES.wakeInterval} to ${LIMITS.tickCap}`);
      rules.tickCap = cap;
    }
  }

  const max = o.maxBudgets ?? LIMITS.budgets;
  const budgets: Budgets = { ...DEFAULT_BUDGETS };
  if (body.budgets !== undefined) {
    if (!isObject(body.budgets)) return bad('budgets: must be an object');
    onlyKeys(body.budgets, BUDGET_KEYS, 'budgets');
    for (const k of BUDGET_KEYS) {
      const v = body.budgets[k];
      if (v === undefined) continue;
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) return bad(`budgets.${k}: must be a whole number, 1 or more`);
      budgets[k] = Math.min(v, max[k]);
    }
  }

  if (!Array.isArray(body.factions) || body.factions.length < 2) return bad('factions: a match needs at least two factions');
  if (body.factions.length > map.sites.length) return bad(`factions: the map "${named[1]}" has room for ${map.sites.length}`);
  const factions: FactionRequest[] = [];
  const names = new Set<string>();
  for (const [i, f] of body.factions.entries()) {
    const what = `factions[${i}]`;
    if (!isObject(f)) return bad(`${what}: must be an object`);
    onlyKeys(f, FACTION_KEYS, what);
    if (typeof f.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 _-]{0,23}$/.test(f.name)) return bad(`${what}.name: must be 1 to 24 letters, digits, spaces, "_" or "-"`);
    if (names.has(f.name.toLowerCase())) return bad(`${what}.name: two factions are called "${f.name}"`);
    names.add(f.name.toLowerCase());
    if (f.adapter !== 'scripted' && f.adapter !== 'openai' && f.adapter !== 'anthropic') return bad(`${what}.adapter: must be "scripted", "openai" or "anthropic"`);
    if (f.adapter === 'scripted') {
      for (const k of FACTION_KEYS.slice(2)) if (f[k] !== undefined) return bad(`${what}.${k}: a scripted faction has no ${k}`);
      factions.push({ name: f.name, adapter: 'scripted' });
      continue;
    }
    await checkModel(f, what, 'a model faction', o);
    if (f.vision !== undefined && typeof f.vision !== 'boolean') return bad(`${what}.vision: must be true or false`);
    factions.push({
      name: f.name, adapter: f.adapter, model: f.model as string, apiKey: f.apiKey as string,
      ...(f.baseUrl !== undefined ? { baseUrl: f.baseUrl as string } : {}), ...(f.vision ? { vision: true } : {}), ...(f.effort !== undefined ? { effort: f.effort as string } : {}),
    });
  }
  try { loadMap(map, factions.length); } catch (e) { return bad(`map: ${(e as Error).message}`); }

  const cap = body.spendCapUsd;
  if (cap !== undefined && (typeof cap !== 'number' || !Number.isFinite(cap) || cap <= 0)) return bad('spendCapUsd: must be a number of dollars above 0');
  const commentary = body.commentary === undefined ? undefined : await checkCommentary(body.commentary, o);
  return { mapName: named[1], map, seed, rules, tickCap: rules.tickCap ?? RULES.tickCap, budgets, factions, ...(cap !== undefined ? { spendCapUsd: cap as number } : {}), ...(commentary ? { commentary } : {}) };
}
