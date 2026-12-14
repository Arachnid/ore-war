// What the pages call a model: its player label ("Claude Opus 5.5") rather than its catalogue id
// ("anthropic/claude-opus-5.5"). The labels come from the public players list; a model not on it gets a tidied id.
import { PLAYERS_PATH, type PlayersPage } from '../../../src/server/api';
import { tidyModelId } from '../../../src/model-name';

export { tidyModelId };

const labels = new Map<string, string>();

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

/** Whether a side's name says nothing its model's label does not: a colour or a letter (red, B), or a shortening of the
 *  label (Kimi for Kimi K3.1 Pro). */
export function plainSideName(name: string, label: string): boolean {
  if (/^(red|blue|green|amber|yellow|purple|orange|[a-d])$/i.test(name.trim())) return true;
  const words = (s: string) => s.toLowerCase().split(/[\s/._-]+/).filter(Boolean);
  const all = new Set(words(label)), own = words(name);
  return own.length > 0 && own.every((w) => all.has(w));
}

/** What to call each side of a match: its model's label where the side's own name adds nothing, else that name.
 *  If two sides would then share a name (two scripted sides), the sides' own names stand. */
export function sideNames(factions: readonly { name: string; model?: string | null }[]): string[] {
  const out = factions.map((f) => { const label = modelLabel(f.model); return plainSideName(String(f.name), label) ? label : String(f.name); });
  return new Set(out).size === out.length ? out : factions.map((f) => String(f.name));
}
