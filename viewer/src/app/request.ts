// The setup form's values, checked the way the server will check them, and turned into the request it takes.
import { HARNESS, RULES } from '../../../src/config';
import { PRICES } from '../../../src/harness/spend';
import { SPEND_CAPS } from '../../../src/server/api';
import { LIMITS as RUNNER } from '../../../src/server/protocol';
import type { Adapter, CommentaryRequest, FactionRequest, MatchRequest } from './api';

/** One faction as typed: every field as the text in its input. */
export interface FactionForm { name: string; adapter: Adapter; model: string; baseUrl: string; apiKey: string; vision: boolean }
/** The commentator as typed. `on` false: no commentary is asked for, and the rest is not looked at. */
export interface CommentaryForm { on: boolean; adapter: Exclude<Adapter, 'scripted'>; model: string; baseUrl: string; apiKey: string; maxUsd: string }
export interface MatchForm { map: string; seed: string; tickCap: string; spendCapUsd: string; factions: FactionForm[]; commentary?: CommentaryForm }
/** `field` names an input: `map`, `seed`, `tickCap`, `spendCapUsd`, `factions`, `factions.<n>.<name|model|baseUrl|apiKey>`,
 *  or `commentary.<model|baseUrl|apiKey|maxUsd>`. */
export interface FieldError { field: string; message: string }

export const LIMITS = {
  minFactions: 2,
  minTicks: RULES.wakeInterval,
  maxTicks: RUNNER.tickCap,
  defaultTicks: 3000,
  maxSpendUsd: SPEND_CAPS.maxUsd,
  defaultSpendUsd: SPEND_CAPS.defaultUsd,
  nameChars: 24, modelChars: 100, minKeyChars: 8, keyChars: 400, urlChars: 300,
  /** A commentary's own spending limit: what the form starts with, and the most the server allows. */
  commentaryUsd: RUNNER.commentary.defaults.maxUsd, maxCommentaryUsd: RUNNER.commentary.max.maxUsd, commentaryToolCalls: RUNNER.commentary.max.toolCalls,
  maxSeed: 0xffffffff,
};
export const KNOWN_MODELS = Object.keys(PRICES);

const whole = (s: string): number | null => (/^\d{1,10}$/.test(s.trim()) ? Number(s.trim()) : null);
const isModel = (f: FactionForm) => f.adapter !== 'scripted';

/** Why a base URL cannot be used for a hosted match, or null: it must be https and name a public host. */
export function baseUrlProblem(text: string): string | null {
  let u: URL;
  try { u = new URL(text); } catch { return 'is not a web address (it should look like https://api.example.com/v1)'; }
  if (u.protocol !== 'https:') return 'must start with https://';
  if (u.username || u.password) return 'must not contain a user name or password';
  if (u.search || u.hash) return 'must not contain ? or #';
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  const local = 'must be a public host, not this machine or a private network';
  if (host.startsWith('[')) {
    const a = host.slice(1, -1);
    if (a === '::' || a === '::1' || /^f[cd]/.test(a) || /^fe[89ab]/.test(a) || a.startsWith('::ffff:') || a.startsWith('64:ff9b:')) return local;
    return null;
  }
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19))) return local;
    return null;
  }
  if (!host.includes('.') || /(^|\.)(localhost|local|internal|lan|home|intranet|corp|localdomain|home\.arpa)$/.test(host)) return local;
  return null;
}

/** Everything wrong with the form, in the order the fields appear. Empty when it can be sent. */
export function validate(form: MatchForm, maps: readonly { name: string; sites: readonly unknown[] }[]): FieldError[] {
  const errors: FieldError[] = [];
  const bad = (field: string, message: string) => { errors.push({ field, message }); };
  const map = maps.find((m) => m.name === form.map);
  if (!map) bad('map', 'Choose a map.');

  const n = form.factions.length;
  if (n < LIMITS.minFactions) bad('factions', `A match needs at least ${LIMITS.minFactions} factions.`);
  else if (map && n > map.sites.length) bad('factions', `${map.name} has room for ${map.sites.length} factions; remove ${n - map.sites.length}.`);
  const seen = new Set<string>();
  form.factions.forEach((f, i) => {
    const at = `factions.${i}`, who = `Faction ${i + 1}`;
    const name = f.name.trim();
    if (!name) bad(`${at}.name`, `${who}: give it a name.`);
    else if (name.length > LIMITS.nameChars || !/^[A-Za-z0-9][A-Za-z0-9 _-]*$/.test(name)) bad(`${at}.name`, `${who}: the name can be up to ${LIMITS.nameChars} unaccented letters, digits, spaces, dashes or underscores, starting with a letter or digit.`);
    else if (seen.has(name.toLowerCase())) bad(`${at}.name`, `${who}: another faction is already called "${name}".`);
    seen.add(name.toLowerCase());
    if (!isModel(f)) return;
    const model = f.model.trim();
    if (!model) bad(`${at}.model`, `${who}: say which model plays, for example ${KNOWN_MODELS[0]}.`);
    else if (model.length > LIMITS.modelChars || !/^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/.test(model)) bad(`${at}.model`, `${who}: a model name is at most ${LIMITS.modelChars} letters, digits and . _ : / @ - with no spaces.`);
    const url = f.adapter === 'openai' ? f.baseUrl.trim() : '';
    if (url) {
      const why = url.length > LIMITS.urlChars ? `is longer than ${LIMITS.urlChars} characters` : baseUrlProblem(url);
      if (why) bad(`${at}.baseUrl`, `${who}: the base URL ${why}.`);
    }
    const key = f.apiKey.trim();
    if (!key) bad(`${at}.apiKey`, `${who}: enter the API key for this model.`);
    else if (!/^[\x21-\x7e]+$/.test(key) || key.length < LIMITS.minKeyChars || key.length > LIMITS.keyChars) bad(`${at}.apiKey`, `${who}: an API key is ${LIMITS.minKeyChars} to ${LIMITS.keyChars} characters with no spaces.`);
  });

  const ticks = whole(form.tickCap);
  if (ticks === null || ticks < LIMITS.minTicks || ticks > LIMITS.maxTicks) bad('tickCap', `The tick cap must be a whole number from ${LIMITS.minTicks} to ${LIMITS.maxTicks}.`);
  if (form.factions.some(isModel)) {
    const cap = /^\d{1,4}(\.\d{1,2})?$/.test(form.spendCapUsd.trim()) ? Number(form.spendCapUsd.trim()) : null;
    if (cap === null || cap <= 0 || cap > LIMITS.maxSpendUsd) bad('spendCapUsd', `The spend cap must be an amount in dollars above 0 and no more than ${LIMITS.maxSpendUsd}, for example ${LIMITS.defaultSpendUsd}.`);
  }
  if (form.seed.trim()) {
    const seed = whole(form.seed);
    if (seed === null || seed > LIMITS.maxSeed) bad('seed', `The seed must be a whole number from 0 to ${LIMITS.maxSeed}, or left empty.`);
  }
  const c = form.commentary;
  if (c?.on) {
    const who = 'Commentary', model = c.model.trim();
    if (!model) bad('commentary.model', `${who}: say which model writes it, for example ${KNOWN_MODELS[0]}.`);
    else if (model.length > LIMITS.modelChars || !/^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/.test(model)) bad('commentary.model', `${who}: a model name is at most ${LIMITS.modelChars} letters, digits and . _ : / @ - with no spaces.`);
    const url = c.adapter === 'openai' ? c.baseUrl.trim() : '';
    if (url) {
      const why = url.length > LIMITS.urlChars ? `is longer than ${LIMITS.urlChars} characters` : baseUrlProblem(url);
      if (why) bad('commentary.baseUrl', `${who}: the base URL ${why}.`);
    }
    const key = c.apiKey.trim();
    if (!key) bad('commentary.apiKey', `${who}: enter the API key for this model.`);
    else if (!/^[\x21-\x7e]+$/.test(key) || key.length < LIMITS.minKeyChars || key.length > LIMITS.keyChars) bad('commentary.apiKey', `${who}: an API key is ${LIMITS.minKeyChars} to ${LIMITS.keyChars} characters with no spaces.`);
    const usd = /^\d{1,4}(\.\d{1,2})?$/.test(c.maxUsd.trim()) ? Number(c.maxUsd.trim()) : null;
    if (usd === null || usd <= 0 || usd > LIMITS.maxCommentaryUsd) bad('commentary.maxUsd', `${who}: the spending limit must be an amount in dollars above 0 and no more than ${LIMITS.maxCommentaryUsd}, for example ${LIMITS.commentaryUsd}.`);
  }
  return errors;
}

/** The request for a form that `validate` passed. Fields that do not apply are left out, not sent empty. */
export function buildRequest(form: MatchForm): MatchRequest {
  const factions = form.factions.map((f): FactionRequest => {
    const name = f.name.trim();
    if (!isModel(f)) return { name, adapter: 'scripted' };
    const out: FactionRequest = { name, adapter: f.adapter, model: f.model.trim() };
    if (f.adapter === 'openai' && f.baseUrl.trim()) out.baseUrl = f.baseUrl.trim();
    if (f.apiKey.trim()) out.apiKey = f.apiKey.trim();
    out.vision = f.vision;
    return out;
  });
  const c = form.commentary;
  const commentary: CommentaryRequest | null = c?.on ? {
    adapter: c.adapter, model: c.model.trim(),
    ...(c.adapter === 'openai' && c.baseUrl.trim() ? { baseUrl: c.baseUrl.trim() } : {}),
    apiKey: c.apiKey.trim(), budgets: { maxUsd: Number(c.maxUsd.trim()) },
  } : null;
  return {
    map: form.map,
    ...(form.seed.trim() ? { seed: Number(form.seed.trim()) } : {}),
    rules: { tickCap: Number(form.tickCap.trim()) },
    factions,
    ...(form.factions.some(isModel) ? { spendCapUsd: Number(form.spendCapUsd.trim()) } : {}),
    ...(commentary ? { commentary } : {}),
  };
}

/** A copy that is safe to print: every key replaced. Nothing on these pages logs a request; this is for anyone who must. */
export function redacted(request: MatchRequest): MatchRequest {
  return {
    ...request, factions: request.factions.map((f) => (f.apiKey === undefined ? { ...f } : { ...f, apiKey: '[key]' })),
    ...(request.commentary ? { commentary: { ...request.commentary, apiKey: '[key]' } } : {}),
  };
}

export interface Estimate {
  /** Wake-ups each faction gets: one every `RULES.wakeInterval` ticks. */
  wakes: number;
  /** For each model with a list price: the most its output could cost over the match, prep included. */
  output: { model: string; usd: number }[];
  /** Models with no list price. */
  unpriced: string[];
}

export function estimate(tickCap: number, models: readonly string[]): Estimate {
  const wakes = Math.max(0, Math.ceil(tickCap / RULES.wakeInterval));
  const tokens = wakes * HARNESS.outputTokensPerWake + HARNESS.prep.outputTokens;
  const output: Estimate['output'] = [], unpriced: string[] = [];
  for (const model of models) {
    const price = PRICES[model];
    if (price) output.push({ model, usd: (tokens * price.output) / 1e6 });
    else if (model && !unpriced.includes(model)) unpriced.push(model);
  }
  return { wakes, output, unpriced };
}

/** The estimate in plain words, one sentence per entry. */
export function estimateNote(tickCap: number, models: readonly string[]): string[] {
  if (!models.length) return ['Scripted factions call no model, so this match costs nothing.'];
  const e = estimate(tickCap, models);
  const n = (v: number) => v.toLocaleString('en-US');
  const lines = [
    `Each model faction writes its programs before the match (up to ${n(HARNESS.prep.outputTokens)} tokens of output), then is woken every ${RULES.wakeInterval} ticks: ${n(e.wakes)} wake-ups at this tick cap, each up to ${n(HARNESS.toolCallsPerWake)} tool calls and ${n(HARNESS.outputTokensPerWake)} tokens of output.`,
  ];
  for (const o of e.output) lines.push(`${o.model}: at most about $${o.usd.toFixed(2)} of output at list price. What it reads (its report and context, up to ${n(HARNESS.contextTokens)} tokens a call, mostly at the cached rate) comes on top.`);
  if (e.unpriced.length) lines.push(`No list price is built in for ${e.unpriced.join(', ')}, so its spend cannot be counted towards the cap; the tick cap is what limits it. Check your provider's usage page.`);
  lines.push('The match stops at the next wake-up once the counted spend passes the cap, so the last wake-up can take it a little over.');
  return lines;
}
