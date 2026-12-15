// The setup form's values, checked the way the server will check them, and turned into the request it takes.
import { RULES } from '../../../src/config';
import { PRICES } from '../../../src/harness/spend';
import { SPEND_CAPS } from '../../../src/server/api';
import { LIMITS as RUNNER } from '../../../src/server/protocol';
import type { Adapter, CommentaryRequest, FactionRequest, MatchRequest } from './api';
import { RICHNESS } from './format';

/** One faction as typed: every field as the text in its input. */
export interface FactionForm { name: string; adapter: Adapter; model: string; vision: boolean }
/** The commentator as typed. `on` false: no commentary is asked for, and the rest is not looked at. */
export interface CommentaryForm { on: boolean; model: string; maxUsd: string; /** 0-100 as the slider has it; "0" or left out: always. */ minInterest?: string }
export interface MatchForm { map: string; seed: string; tickCap: string; spendCapUsd: string; factions: FactionForm[]; commentary?: CommentaryForm }
/** `field` names an input: `map`, `seed`, `tickCap`, `spendCapUsd`, `factions`, `factions.<n>.<name|model>`,
 *  or `commentary.<model|maxUsd>`. */
export interface FieldError { field: string; message: string }

export const LIMITS = {
  minFactions: 2,
  minTicks: RULES.wakeInterval,
  maxTicks: RUNNER.tickCap,
  /** What a match plays to when the form is left as it is: the game's own setting. */
  defaultTicks: RULES.tickCap,
  maxSpendUsd: SPEND_CAPS.maxUsd,
  defaultSpendUsd: SPEND_CAPS.defaultUsd,
  nameChars: 24, modelChars: 100,
  /** A commentary's own spending limit: what the form starts with, and the most the server allows. */
  commentaryUsd: RUNNER.commentary.defaults.maxUsd, maxCommentaryUsd: RUNNER.commentary.max.maxUsd, commentaryToolCalls: RUNNER.commentary.max.toolCalls,
  maxSeed: 0xffffffff,
};
import { MODEL_ID } from '../../../src/harness/adapters/gateway';
/** The models the form offers first, and fills in by default (a faction takes the second, the commentator the first). */
const FEATURED = ['anthropic/claude-opus-5.5', 'anthropic/claude-sonnet-5.5'];
/** The catalogue names with a built-in list price: the featured ones, then the rest of the catalogue in order. */
export const KNOWN_MODELS = [...FEATURED.filter((m) => PRICES[m]), ...Object.keys(PRICES).filter((m) => m.includes('/') && !FEATURED.includes(m)).sort()];

/** Every commentary is written by Opus (Nick, 2026-12-15). */
export const COMMENTATOR_MODEL = 'anthropic/claude-opus-5.5';

/** The New match page's commentary slider, left to right: none, then only the richest matches, then poorer ones too,
 *  then every match. A tier's commentary is written once the finished match scores at least its `minInterest`. */
export interface CommentaryStop { label: string; on: boolean; minInterest: number; text: string }
export const COMMENTARY_STOPS: readonly CommentaryStop[] = [
  { label: 'None', on: false, minInterest: 0, text: 'No commentary.' },
  ...RICHNESS.map((r) => ({ label: r.short, on: true, minInterest: r.min, text: `Only if the match is a ${r.name.toLowerCase()} or richer (interest ${r.min} or more).` })),
  { label: 'Always', on: true, minInterest: 0, text: 'Whatever the match is like.' },
];

/** The commentary a slider stop asks for, at the commentary's usual spending limit. */
export function commentaryAt(stop: number): CommentaryForm {
  const s = COMMENTARY_STOPS[Math.max(0, Math.min(COMMENTARY_STOPS.length - 1, Math.round(stop)))] ?? COMMENTARY_STOPS[0];
  return { on: s.on, model: COMMENTATOR_MODEL, maxUsd: String(LIMITS.commentaryUsd), minInterest: String(s.minInterest) };
}

/** A side's name from its model: the model's label (nameFromLabel), else the last part of its id, else `fallback`. */
export function sideName(model: string, label: string | undefined, fallback: string): string {
  const from = (label ?? model.split('/').pop() ?? '').replace(/[^A-Za-z0-9 _-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, LIMITS.nameChars).trim();
  return /^[A-Za-z0-9]/.test(from) ? from : fallback;
}

const whole = (s: string): number | null => (/^\d{1,10}$/.test(s.trim()) ? Number(s.trim()) : null);
const isModel = (f: FactionForm) => f.adapter !== 'scripted';

/** Everything wrong with the form, in the order the fields appear. Empty when it can be sent. */
/** `maxSpendUsd`: the most the spend cap may be, where it is below LIMITS.maxSpendUsd (the gateway's cap per match). */
export function validate(form: MatchForm, maps: readonly { name: string; sites: readonly unknown[] }[], o: { maxSpendUsd?: number } = {}): FieldError[] {
  const maxSpend = Math.min(LIMITS.maxSpendUsd, o.maxSpendUsd ?? Infinity);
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
    else if (model.length > LIMITS.modelChars || !MODEL_ID.test(model)) bad(`${at}.model`, `${who}: use the model's name in Cloudflare's catalogue, which has the provider first, for example ${KNOWN_MODELS[0]}.`);
    else if (f.adapter === 'devbox' && form.factions.slice(0, i).some((g) => g.adapter === 'devbox' && g.model.trim() === model)) bad(`${at}.model`, `${who}: ${model} already plays in this match; a model has one dev box and one repository, so it plays one side.`);
  });

  const ticks = whole(form.tickCap);
  if (ticks === null || ticks < LIMITS.minTicks || ticks > LIMITS.maxTicks) bad('tickCap', `The tick cap must be a whole number from ${LIMITS.minTicks} to ${LIMITS.maxTicks}.`);
  if (form.factions.some(isModel)) {
    const cap = /^\d{1,4}(\.\d{1,2})?$/.test(form.spendCapUsd.trim()) ? Number(form.spendCapUsd.trim()) : null;
    if (cap === null || cap <= 0 || cap > maxSpend) bad('spendCapUsd', `The spend cap must be an amount in dollars above 0 and no more than ${maxSpend}${maxSpend < LIMITS.maxSpendUsd ? ", the AI Gateway's own cap per match" : ''}, for example ${Math.min(LIMITS.defaultSpendUsd, maxSpend)}.`);
  }
  if (form.seed.trim()) {
    const seed = whole(form.seed);
    if (seed === null || seed > LIMITS.maxSeed) bad('seed', `The seed must be a whole number from 0 to ${LIMITS.maxSeed}, or left empty.`);
  }
  const c = form.commentary;
  if (c?.on) {
    const who = 'Commentary', model = c.model.trim();
    if (!model) bad('commentary.model', `${who}: say which model writes it, for example ${KNOWN_MODELS[0]}.`);
    else if (model.length > LIMITS.modelChars || !MODEL_ID.test(model)) bad('commentary.model', `${who}: use the model's name in Cloudflare's catalogue, which has the provider first, for example ${KNOWN_MODELS[0]}.`);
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
    if (f.adapter === 'gateway') out.vision = f.vision;
    return out;
  });
  const c = form.commentary;
  const min = Math.round(Number(c?.minInterest ?? 0));
  const commentary: CommentaryRequest | null = c?.on ? { model: c.model.trim(), budgets: { maxUsd: Number(c.maxUsd.trim()) }, ...(min > 0 && min <= 100 ? { minInterest: min } : {}) } : null;
  return {
    map: form.map,
    ...(form.seed.trim() ? { seed: Number(form.seed.trim()) } : {}),
    rules: { tickCap: Number(form.tickCap.trim()) },
    factions,
    ...(form.factions.some(isModel) ? { spendCapUsd: Number(form.spendCapUsd.trim()) } : {}),
    ...(commentary ? { commentary } : {}),
  };
}
