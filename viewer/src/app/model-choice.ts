// The model pulldowns on the New match page: the models the admin lists on the Models page (players), strongest tier
// first, and for a commentator also the rest of the catalogue models with a known price, with the cheap models test
// matches rotate through ahead of them all and each model's list price beside it. Any other id can still be typed,
// under "Other".
import { PRICES, type Price } from '../../../src/harness/spend';
import type { Player } from '../../../src/server/api';
import { TIER_NAMES, playable } from './players';

export interface ModelOption { value: string; label: string }
export interface ModelGroup { label: string; options: ModelOption[] }
/** The pulldown's value for "type an id instead". */
export const OTHER = '__other';

/** The cheap models that test matches and test commentaries rotate through (Nick's standing rule). */
export const TEST_ROTATION: readonly string[] = ['anthropic/claude-haiku-5.5', 'openai/gpt-6-luna', 'deepseek-ai/deepseek-v4.1-flash-1017', 'minimax/m4'];

const dollars = (v: number): string => `$${v < 0.1 ? +v.toPrecision(2) : v.toFixed(2)}`;
/** A model's list price in a few words, for choosing between models by cost. */
export const priceHint = (p: Price): string => `${dollars(p.input)} in, ${dollars(p.output)} out per million tokens`;

/** The groups of models to offer. `players` null (not loaded): the known catalogue models, as one group. A
 *  commentator's list starts with the test rotation and gives each model's list price where it is known. */
export function modelGroups(players: readonly Player[] | null, known: readonly string[], endpoints: readonly { slug: string; enabled: boolean }[] | null, opts: { commentator?: boolean; prices?: Record<string, Price> } = {}): ModelGroup[] {
  const prices = opts.prices ?? PRICES;
  const playerOf = (m: string) => players?.find((p) => p.model === m);
  const option = (m: string, label: string): ModelOption => {
    const p = opts.commentator ? prices[m] : undefined;
    return { value: m, label: p ? `${label} · ${priceHint(p)}` : label };
  };
  const named = (m: string) => { const p = playerOf(m); return option(m, p ? `${p.label} (${m})` : m); };
  const cheap = opts.commentator ? TEST_ROTATION.filter((m) => known.includes(m) || playerOf(m)) : [];
  const groups: ModelGroup[] = cheap.length ? [{ label: 'Cheap (test rotation)', options: cheap.map(named) }] : [];
  const later = (m: string) => !cheap.includes(m);
  if (!players) return [...groups, { label: 'Catalogue', options: known.filter(later).map(named) }];
  for (const tier of ['frontier', 'mid', 'cheap'] as const) {
    const options = players.filter((p) => p.tier === tier && playable(p, endpoints).ok && later(p.model)).map((p) => named(p.model));
    if (options.length) groups.push({ label: TIER_NAMES[tier], options });
  }
  if (opts.commentator) {
    const listed = new Set(players.map((p) => p.model));
    const rest = known.filter((m) => !listed.has(m) && later(m)).map(named);
    if (rest.length) groups.push({ label: 'Other catalogue models', options: rest });
  }
  return groups;
}

/** What the pulldown shows for a model id: the id itself when offered, else OTHER (with the id typed beside it). */
export function pickFor(model: string, groups: readonly ModelGroup[]): string {
  return model && groups.some((g) => g.options.some((o) => o.value === model)) ? model : OTHER;
}

/** The first offered of `preferred`, else the first offered at all; '' when nothing is offered. */
export function defaultModel(groups: readonly ModelGroup[], preferred: readonly string[]): string {
  const all = groups.flatMap((g) => g.options.map((o) => o.value));
  return preferred.find((m) => all.includes(m)) ?? all[0] ?? '';
}

/** A faction name from a model's label on the Models page, in the letters a name may have (the server's rule): "Claude
 *  Opus 5.5" is "Claude Opus 5 5". Null for a model with no label. */
export function nameFromLabel(label: string | undefined, max: number): string | null {
  const name = (label ?? '').replace(/[^A-Za-z0-9 _-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();
  return name || null;
}
