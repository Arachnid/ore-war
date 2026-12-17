// What the pages call a model: its player label ("Claude Opus 5.5") rather than its catalogue id
// ("anthropic/claude-opus-5.5"). The labels come from the public players list; a model not on it gets a tidied id.
import { PLAYERS_PATH, type PlayersPage } from '../../../src/server/api';
import { plainSideName, sideNames as sharedSideNames, tidyModelId } from '../../../src/model-name';
import { TEAM } from '../../../src/server/protocol';

export { plainSideName, tidyModelId };

const labels = new Map<string, string>();

/** The model a side names, when it is one: not the example programs' side, nor a team (a person and the agent they
 *  bring, whose model is its own business). */
export const aModel = (model: string | null | undefined): string | null => (model && model !== 'scripted' && model !== TEAM ? model : null);

/** A model's name to show. Null or undefined (a scripted faction) is "Scripted"; a team's side is "A team". */
export function modelLabel(model: string | null | undefined): string {
  if (!model || model === 'scripted') return 'Scripted';
  if (model === TEAM) return 'A team';
  return labels.get(model) ?? tidyModelId(model);
}

/** Learns the labels from a players list. */
export function learnModelNames(players: readonly { model: string; label: string }[]): void {
  for (const p of players) if (typeof p.model === 'string' && typeof p.label === 'string' && p.label.trim()) labels.set(p.model, p.label.trim());
}

/** Fetches the players list once and learns its labels. Never fails: without it the pages show tidied ids. */
let loading: Promise<void> | null = null;
export function loadModelNames(doFetch: typeof fetch = fetch): Promise<void> {
  loading ??= doFetch(PLAYERS_PATH, { headers: { accept: 'application/json' } })
    .then((res) => (res.ok ? res.json() as Promise<PlayersPage> : null))
    .then((page) => { if (page && Array.isArray(page.players)) learnModelNames(page.players); })
    .catch(() => { /* tidied ids will do */ });
  return loading;
}

/** What to call each side of a match, by the shared rule (src/model-name.ts) with the labels learnt here. */
export function sideNames(factions: readonly { name: string; model?: string | null }[]): string[] {
  return sharedSideNames(factions, (model) => {
    if (model === TEAM) return null; // a team goes by the name it took
    if (!model || model === 'scripted' || labels.has(model)) return modelLabel(model);
    // No label learnt (a recording made away from the site): a side already named for its model keeps that name,
    // which the match got from the labels when it started ("MiMo V2.6 Pro", not the tidied id "Mimo V2.6 Pro").
    const own = factions.find((f) => f.model === model)?.name ?? '', tidy = tidyModelId(model);
    return own && !COLOUR.test(own.trim()) && plainSideName(own, tidy) ? null : tidy;
  });
}
const COLOUR = /^(red|blue|green|amber|yellow|purple|orange|[a-d])$/i;
