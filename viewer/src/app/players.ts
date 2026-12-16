// The models page's rules for players, apart from the page: every model that can play, whether from Cloudflare's
// catalogue ("vendor/name") or on one of the admin's custom endpoints ("custom-{slug}/name"). The admin API
// (cloud/src/players.ts) checks the same again. A new player is created whole; a changed one sends only what changed.
import { THINKING_EFFORTS, type CreatePlayerBody, type Player, type PlayerTier, type ThinkingEffort, type UpdatePlayerBody } from '../../../src/server/api';

export type { CreatePlayerBody, Player, PlayerTier, ThinkingEffort, UpdatePlayerBody };

/** The thinking effort slider's stops, from 0: none sent (the model's own), then each effort. */
export const EFFORT_STOPS: readonly (ThinkingEffort | null)[] = [null, ...THINKING_EFFORTS];
export const effortLabel = (e: ThinkingEffort | null): string => (e ? e[0].toUpperCase() + e.slice(1) : 'Default');
export const TIERS: readonly PlayerTier[] = ['frontier', 'mid', 'cheap'];
export const TIER_NAMES: Record<PlayerTier, string> = { frontier: 'Frontier', mid: 'Mid', cheap: 'Cheap' };
const MODEL = /^[a-z0-9][a-z0-9._-]{0,63}\/[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;

export type PlayerField = 'model' | 'label' | 'vendor' | 'tier' | 'note';
export interface PlayerForm { model: string; label: string; vendor: string; tier: string; note: string; enabled: boolean; narrate?: boolean; effort?: ThinkingEffort | null }

/** The custom endpoint a model plays through, or null for a catalogue model. */
export function endpointOf(model: string): string | null {
  return /^custom-([a-z0-9-]+)\//.exec(model)?.[1] ?? null;
}

const VENDORS: Record<string, string> = {
  anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', 'google-ai-studio': 'Google', 'x-ai': 'xAI', xai: 'xAI', 'z-ai': 'Z.ai',
  deepseek: 'DeepSeek', mistral: 'Mistral', moonshotai: 'Moonshot AI', qwen: 'Qwen', minimax: 'MiniMax', meta: 'Meta', 'workers-ai': 'Workers AI',
};

/** A first guess at a new model's label and vendor, from its id; `endpointName` names a custom endpoint's owner. */
export function guessPlayer(model: string, endpointName?: string): { label: string; vendor: string } {
  const [vendor = '', name = ''] = model.trim().split('/', 2);
  const label = name.replace(/[-_]+/g, ' ').replace(/\b([a-z])/g, (c) => c.toUpperCase()).trim();
  if (endpointOf(model.trim())) return { label, vendor: endpointName ?? vendor.slice('custom-'.length) };
  return { label, vendor: VENDORS[vendor] ?? vendor.replace(/\b([a-z])/g, (c) => c.toUpperCase()) };
}

const text = (v: string, max: number, what: string): string | null => {
  const t = v.trim();
  if (!t) return `Give it ${what}.`;
  return t.length > max || /[\u0000-\u001f]/.test(t) ? `At most ${max} characters.` : null;
};

/** The form as a body to send, or what is wrong with it. `editing` is the player being changed, or null for a new one. */
export function buildPlayer(form: PlayerForm, editing: Player | null, known: readonly Player[] = []):
  { create: CreatePlayerBody } | { update: UpdatePlayerBody } | { errors: Partial<Record<PlayerField, string>> } {
  const errors: Partial<Record<PlayerField, string>> = {};
  const model = form.model.trim();
  if (!editing) {
    if (!MODEL.test(model)) errors.model = 'A catalogue id with the provider first, such as anthropic/claude-opus-5.5, or custom-<slug>/<model> for an endpoint below.';
    else if (known.some((p) => p.model === model)) errors.model = 'That model is already listed.';
  }
  const label = text(form.label, 60, 'a name'), vendor = text(form.vendor, 40, 'a maker');
  if (label) errors.label = label;
  if (vendor) errors.vendor = vendor;
  if (!TIERS.includes(form.tier as PlayerTier)) errors.tier = 'Choose a tier.';
  const note = form.note.trim();
  if (note.length > 300 || /[\u0000-\u001f]/.test(note)) errors.note = 'At most 300 characters, on one line.';
  if (Object.keys(errors).length) return { errors };
  const tier = form.tier as PlayerTier;
  if (!editing) return { create: { model, label: form.label.trim(), vendor: form.vendor.trim(), tier, enabled: form.enabled, note: note || null, ...(form.narrate ? { narrate: true } : {}), ...(form.effort ? { effort: form.effort } : {}) } };
  const update: UpdatePlayerBody = {};
  if (form.label.trim() !== editing.label) update.label = form.label.trim();
  if (form.vendor.trim() !== editing.vendor) update.vendor = form.vendor.trim();
  if (tier !== editing.tier) update.tier = tier;
  if (form.enabled !== editing.enabled) update.enabled = form.enabled;
  if (form.narrate !== undefined && form.narrate !== editing.narrate) update.narrate = form.narrate;
  if (form.effort !== undefined && form.effort !== editing.effort) update.effort = form.effort;
  if ((note || null) !== editing.note) update.note = note || null;
  return { update };
}

/** Whether a player can play now, and if not, why: off itself, or its endpoint missing or off. */
export function playable(p: Player, endpoints: readonly { slug: string; enabled: boolean }[] | null): { ok: boolean; why: string } {
  if (!p.enabled) return { ok: false, why: 'Off' };
  const slug = endpointOf(p.model);
  if (!slug || endpoints === null) return { ok: true, why: 'On' };
  const e = endpoints.find((x) => x.slug === slug);
  if (!e) return { ok: false, why: `No endpoint ${slug}` };
  return e.enabled ? { ok: true, why: 'On' } : { ok: false, why: `Endpoint ${slug} off` };
}
