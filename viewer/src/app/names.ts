// What the pages call a model: its player label ("Claude Opus 5.5") rather than its catalogue id
// ("anthropic/claude-opus-5.5"). The labels come from the public players list; a model not on it gets a tidied id.
import { PLAYERS_PATH, type PlayersPage } from '../../../src/server/api';

const labels = new Map<string, string>();

/** The id without its maker, words split and capitalised: "z-ai/glm-5.3" is "GLM 5.3", "google/gemini-3.5-flash" "Gemini 3.5 Flash". */
export function tidyModelId(model: string): string {
  const bare = model.slice(model.lastIndexOf('/') + 1);
  const words = bare.split(/[-_]+/).filter(Boolean);
  return words.map((w, i) => (i === 0 && /^[a-z]{2,3}$/.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1))).join(' ') || model;
}

/** A model's name to show. Null or undefined (a scripted faction) is "Scripted". */
export function modelLabel(model: string | null | undefined): string {
  if (!model || model === 'scripted') return 'Scripted';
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
