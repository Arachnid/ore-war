// The model pulldowns on the New match page: the models the admin lists on the Models page (players), strongest tier
// first, and for a commentator also the rest of the catalogue models with a known price. Any other id can still be
// typed, under "Other".
import type { Player } from '../../../src/server/api';
import { TIER_NAMES, playable } from './players';

export interface ModelOption { value: string; label: string }
export interface ModelGroup { label: string; options: ModelOption[] }
/** The pulldown's value for "type an id instead". */
export const OTHER = '__other';

/** The groups of models to offer. `players` null (not loaded): the known catalogue models, as one group. */
export function modelGroups(players: readonly Player[] | null, known: readonly string[], endpoints: readonly { slug: string; enabled: boolean }[] | null, opts: { commentator?: boolean } = {}): ModelGroup[] {
  if (!players) return [{ label: 'Catalogue', options: known.map((m) => ({ value: m, label: m })) }];
  const groups: ModelGroup[] = [];
  for (const tier of ['frontier', 'mid', 'cheap'] as const) {
    const options = players.filter((p) => p.tier === tier && playable(p, endpoints).ok).map((p) => ({ value: p.model, label: `${p.label} (${p.model})` }));
    if (options.length) groups.push({ label: TIER_NAMES[tier], options });
  }
  if (opts.commentator) {
    const listed = new Set(players.map((p) => p.model));
    const rest = known.filter((m) => !listed.has(m)).map((m) => ({ value: m, label: m }));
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
