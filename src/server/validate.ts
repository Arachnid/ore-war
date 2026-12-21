// Checking a match request. Everything a stranger can send is checked here, before anything runs.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RULES, type Budgets } from '../config';
import { DEFAULT_BUDGETS } from '../harness/match';
import { loadMap } from '../sim/map';
import { generateMap, parseRandomMapName } from '../sim/mapgen';
import type { MapFile } from '../sim/types';
import { MODEL_ID } from '../harness/adapters/gateway';
import type { PrepFile } from '../harness/prep-file';
import { readForm, readTournament } from '../commentary/form';
import { readArenaContext } from '../commentary/scouting';
import { LIMITS, type CommentaryCaps, type CommentaryRequest, type DevBoxRef, type FactionRequest } from './protocol';

/** A request the runner will not serve. The message goes to the caller. */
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
  /** When the match itself may begin, ms since the epoch (MatchRequest.startAt). */
  startAt?: number;
  /** The commentator and its budgets, each set and within the limits. */
  commentary?: CommentaryRequest & { budgets: CommentaryCaps };
}
export interface ValidateOptions {
  mapsDir: string; maxBudgets?: Budgets; maxCommentary?: CommentaryCaps;
  /** Whether the runner has a gateway to call models through. Without one only scripted factions can play. */
  models: boolean;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
function onlyKeys(v: Record<string, unknown>, allowed: string[], what: string): void {
  for (const k of Object.keys(v)) if (!allowed.includes(k)) bad(`${what}: "${k.slice(0, 40)}" is not a setting this server accepts (it takes ${allowed.join(', ')})`);
}
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'none'];
const FACTION_KEYS = ['name', 'adapter', 'model', 'vision', 'effort', 'box', 'team'];
const BUDGET_KEYS = Object.keys(DEFAULT_BUDGETS) as (keyof Budgets)[];
const COMMENTARY_KEYS = ['model', 'effort', 'budgets', 'form', 'tournament', 'arena'];
const CAP_KEYS = Object.keys(LIMITS.commentary.max) as (keyof CommentaryCaps)[];

const NO_GATEWAY = 'this server has no AI Gateway set, so only scripted factions can play here, and no commentary can be written';
/** A model's name and effort, as a faction and the commentator both give them. */
function checkModel(f: Record<string, unknown>, what: string, who: string, o: ValidateOptions): void {
  if (typeof f.model !== 'string' || !MODEL_ID.test(f.model)) return bad(`${what}.model: ${who} needs the model's name in Cloudflare's catalogue, such as "anthropic/claude-opus-5.5"`);
  if (!o.models) throw new RequestError(503, NO_GATEWAY);
  if (f.effort !== undefined && (typeof f.effort !== 'string' || !EFFORTS.includes(f.effort))) return bad(`${what}.effort: must be one of ${EFFORTS.join(', ')}`);
}

/** Where a dev-box faction's harness is. Sent by the hosted app, which made the box; checked all the same. */
function checkBox(b: unknown, what: string): DevBoxRef {
  if (!isObject(b)) return bad(`${what}: must be an object`);
  onlyKeys(b, ['url', 'token', 'setup', 'directory', 'branch', 'meter', 'repo', 'commit', 'firstMatch', 'head', 'restart', 'seenVersion', 'strandedBranch'], what);
  if (typeof b.url !== 'string' || !/^https?:\/\/[^\s]+$/.test(b.url)) return bad(`${what}.url: must be an http(s) address`);
  if (typeof b.token !== 'string' || !/^[A-Za-z0-9_-]{16,200}$/.test(b.token)) return bad(`${what}.token: must be 16 to 200 letters, digits, "_" or "-"`);
  if (!isObject(b.setup) || b.setup.version !== 1 || !Array.isArray(b.setup.designs)) return bad(`${what}.setup: must be a setup (a prep file)`);
  if (b.directory !== undefined && (typeof b.directory !== 'string' || !b.directory.startsWith('/'))) return bad(`${what}.directory: must be an absolute path`);
  if (b.branch !== undefined && (typeof b.branch !== 'string' || !/^[A-Za-z0-9._/-]{1,100}$/.test(b.branch))) return bad(`${what}.branch: must be a branch name`);
  if (b.meter !== undefined && (typeof b.meter !== 'string' || !/^https?:\/\/[^\s]+$/.test(b.meter))) return bad(`${what}.meter: must be an http(s) address`);
  if (b.repo !== undefined && (typeof b.repo !== 'string' || !/^https?:\/\/[^\s]+$/.test(b.repo))) return bad(`${what}.repo: must be an http(s) address`);
  if (b.commit !== undefined && (typeof b.commit !== 'string' || !/^[0-9a-f]{40}$/.test(b.commit))) return bad(`${what}.commit: must be a full commit id`);
  if (b.head !== undefined && (typeof b.head !== 'string' || !/^https?:\/\/[^\s]+$/.test(b.head))) return bad(`${what}.head: must be an http(s) address`);
  if (b.restart !== undefined && (typeof b.restart !== 'string' || !/^https?:\/\/[^\s]+$/.test(b.restart))) return bad(`${what}.restart: must be an http(s) address`);
  if (b.firstMatch !== undefined && typeof b.firstMatch !== 'boolean') return bad(`${what}.firstMatch: must be true or false`);
  if (b.firstMatch && !b.head) return bad(`${what}.firstMatch: needs head, to read the setup it makes`);
  if (b.seenVersion !== undefined && (typeof b.seenVersion !== 'number' || !Number.isInteger(b.seenVersion) || b.seenVersion < 0)) return bad(`${what}.seenVersion: must be a whole number`);
  if (b.seenVersion !== undefined && !b.head) return bad(`${what}.seenVersion: needs head, to read the setup an update turn leaves`);
  if (b.strandedBranch !== undefined && (typeof b.strandedBranch !== 'string' || !/^[A-Za-z0-9._/-]{1,100}$/.test(b.strandedBranch))) return bad(`${what}.strandedBranch: must be a branch name`);
  return { url: b.url, token: b.token, ...(b.firstMatch ? { firstMatch: true } : {}), ...(b.seenVersion !== undefined ? { seenVersion: b.seenVersion } : {}), ...(b.head ? { head: b.head as string } : {}), ...(b.restart ? { restart: b.restart as string } : {}), setup: b.setup as unknown as PrepFile, ...(b.directory ? { directory: b.directory as string } : {}), ...(b.branch ? { branch: b.branch as string } : {}), ...(b.meter ? { meter: b.meter as string } : {}), ...(b.repo ? { repo: b.repo as string } : {}), ...(b.commit ? { commit: b.commit as string } : {}), ...(b.strandedBranch ? { strandedBranch: b.strandedBranch as string } : {}) };
}

/** The commentator a request asks for, with every budget filled in and none above the server's. */
function checkCommentary(c: unknown, o: ValidateOptions): NonNullable<ValidMatch['commentary']> {
  const what = 'commentary';
  if (!isObject(c)) return bad(`${what}: must be an object (leave it out for a match with no commentary)`);
  onlyKeys(c, COMMENTARY_KEYS, what);
  checkModel(c, what, 'the commentator', o);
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
    model: c.model as string, budgets, ...(c.effort !== undefined ? { effort: c.effort as string } : {}),
    ...(c.form !== undefined ? { form: readForm(c.form) } : {}),
    ...(readTournament(c.tournament) ? { tournament: readTournament(c.tournament)! } : {}),
    ...(c.arena !== undefined ? { arena: readArenaContext(c.arena) } : {}),
  };
}

/** A commentary asked for on a match that is already over (`POST /commentary`), checked as a match's would be. */
export function validateCommentary(c: unknown, o: Omit<ValidateOptions, 'mapsDir'>): NonNullable<ValidMatch['commentary']> {
  return checkCommentary(c, { ...o, mapsDir: '' });
}

export function validateMatchRequest(body: unknown, o: ValidateOptions): ValidMatch {
  if (!isObject(body)) return bad('the request body must be a JSON object');
  onlyKeys(body, ['map', 'seed', 'rules', 'budgets', 'factions', 'spendCapUsd', 'commentary', 'startAt'], 'request');

  // The map is a name, never a path: only letters, digits, "-" and "_" get as far as the file system.
  const named = typeof body.map === 'string' ? /^([A-Za-z0-9][A-Za-z0-9_-]{0,63})(\.json)?$/.exec(body.map) : null;
  if (!named) return bad('map: must be the name of a map in maps/, such as "faultline", or of a random map, such as "random-2p-17"');
  const mapPath = join(o.mapsDir, `${named[1]}.json`);
  const random = parseRandomMapName(named[1]);
  if (!random && !existsSync(mapPath)) return bad(`map: there is no map called "${named[1]}"`);
  const map = random ? generateMap(random) : JSON.parse(readFileSync(mapPath, 'utf8')) as MapFile;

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
    // The hosted app names a model's side by its player's label ("GLM 5.3", up to 40 characters: src/model-name.ts
    // sideNames), so dots are allowed. Still nothing that could be a path, a control character or markup.
    if (typeof f.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/.test(f.name)) return bad(`${what}.name: must be 1 to 40 letters, digits, spaces, ".", "_" or "-"`);
    if (names.has(f.name.toLowerCase())) return bad(`${what}.name: two factions are called "${f.name}"`);
    names.add(f.name.toLowerCase());
    // "gateway" (the built-in agent loop) is gone: a model plays from its own dev box.
    // "team" is the hosted app's to send, for a challenge's match: no caller of its own API can ask for one.
    if (f.adapter !== 'scripted' && f.adapter !== 'devbox' && f.adapter !== 'team') return bad(`${what}.adapter: must be "scripted" or "devbox" (a model plays from its own dev box)`);
    if ((f.adapter === 'devbox') !== (f.box !== undefined)) return bad(`${what}.box: ${f.adapter === 'devbox' ? 'a dev-box faction needs one' : 'only a dev-box faction has one'}`);
    if ((f.adapter === 'team') !== (f.team !== undefined)) return bad(`${what}.team: ${f.adapter === 'team' ? 'a team faction needs one' : 'only a team faction has one'}`);
    if (f.adapter === 'team') {
      // A team plays from its own machine and calls its own model, if it has one: nothing of a model is said here.
      for (const k of ['model', 'vision', 'effort']) if (f[k] !== undefined) return bad(`${what}.${k}: a team faction has no ${k}`);
      const t = f.team;
      if (!isObject(t)) return bad(`${what}.team: must be an object`);
      onlyKeys(t, ['token', 'repo', 'model', 'dms'], `${what}.team`);
      // Never left out: without it the team's programs could be sent as text, and played with no record of them.
      if (typeof t.repo !== 'string' || !/^https?:\/\/[^\s?#]{1,300}$/.test(t.repo)) return bad(`${what}.team.repo: must be the address its programs are read at`);
      if (t.model !== undefined && t.model !== null && (typeof t.model !== 'string' || !t.model || t.model.length > 100 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(t.model))) return bad(`${what}.team.model: the model the team says it plays with (one line, at most 100 characters), or null`);
      if (t.dms !== undefined && t.dms !== false) return bad(`${what}.team.dms: false (it takes no direct messages), or left out`);
      if (typeof t.token !== 'string' || !/^[A-Za-z0-9_-]{16,200}$/.test(t.token)) return bad(`${what}.team.token: must be 16 to 200 letters, digits, "_" or "-"`);
      if (factions.some((o) => o.team?.token === t.token)) return bad(`${what}.team.token: two teams have the same token`);
      factions.push({ name: f.name, adapter: 'team', team: { token: t.token, repo: t.repo, ...(t.model !== undefined ? { model: t.model as string | null } : {}), ...(t.dms === false ? { dms: false as const } : {}) } });
      continue;
    }
    if (f.adapter === 'scripted') {
      for (const k of FACTION_KEYS.slice(2)) if (f[k] !== undefined) return bad(`${what}.${k}: a scripted faction has no ${k}`);
      factions.push({ name: f.name, adapter: 'scripted' });
      continue;
    }
    // A dev box calls its model itself, so it needs no gateway here.
    checkModel(f, what, 'a model faction', { ...o, models: true });
    if (f.vision !== undefined || f.effort !== undefined) return bad(`${what}: a dev-box faction takes no vision or effort`);
    factions.push({ name: f.name, adapter: 'devbox', model: f.model as string, box: checkBox(f.box, `${what}.box`) });
  }
  try { loadMap(map, factions.length); } catch (e) { return bad(`map: ${(e as Error).message}`); }

  const cap = body.spendCapUsd;
  if (cap !== undefined && (typeof cap !== 'number' || !Number.isFinite(cap) || cap <= 0)) return bad('spendCapUsd: must be a number of dollars above 0');
  const startAt = body.startAt;
  if (startAt !== undefined && (typeof startAt !== 'number' || !Number.isSafeInteger(startAt) || startAt < 0)) return bad('startAt: must be a time in milliseconds since 1970');
  const commentary = body.commentary === undefined ? undefined : checkCommentary(body.commentary, o);
  return { mapName: named[1], map, seed, rules, tickCap: rules.tickCap ?? RULES.tickCap, budgets, factions, ...(cap !== undefined ? { spendCapUsd: cap as number } : {}), ...(startAt !== undefined ? { startAt: startAt as number } : {}), ...(commentary ? { commentary } : {}) };
}
