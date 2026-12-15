// What to call a model whose player label is not known: its catalogue id without the maker, words split and
// capitalised. "z-ai/glm-5.3" is "GLM 5.3", "google/gemini-3.5-flash" "Gemini 3.5 Flash". Shared by the pages and
// the Worker's link previews.
export function tidyModelId(model: string): string {
  const bare = model.slice(model.lastIndexOf('/') + 1);
  const words = bare.split(/[-_]+/).filter(Boolean);
  return words.map((w, i) => (i === 0 && /^[a-z]{2,3}$/.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1))).join(' ') || model;
}

/** Whether a side's name says nothing its model's label does not: a colour or a letter (red, B), or a shortening of the
 *  label (Kimi for Kimi K3.1 Pro, Haiku 4-5 for Claude Haiku 4.5). */
export function plainSideName(name: string, label: string): boolean {
  if (/^(red|blue|green|amber|yellow|purple|orange|[a-d])$/i.test(name.trim())) return true;
  const words = (s: string) => s.toLowerCase().split(/[\s/._-]+/).filter(Boolean);
  const all = new Set(words(label)), own = words(name);
  return own.length > 0 && own.every((w) => all.has(w));
}

/** What to call each side of a match: its model's label (from `labelOf`) where the side's own name adds nothing, else
 *  that name; a side `labelOf` gives no label (null) keeps its name. If two sides would then share a name (two scripted
 *  sides), the sides' own names stand. Shared by the pages, the viewer and the Worker, which names a match's sides
 *  this way when it starts. */
export function sideNames(factions: readonly { name: string; model?: string | null }[], labelOf: (model: string | null | undefined) => string | null): string[] {
  const out = factions.map((f) => { const label = labelOf(f.model); return label !== null && plainSideName(String(f.name), label) ? label : String(f.name); });
  return new Set(out).size === out.length ? out : factions.map((f) => String(f.name));
}

/** Who makes a model, from its catalogue id's maker: "xiaomi/mimo-v2.6-pro" is "Xiaomi"; null when the id has no maker. */
const MAKERS: Record<string, string> = {
  anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', 'z-ai': 'Z.ai', minimax: 'MiniMax', xiaomi: 'Xiaomi', meta: 'Meta',
  'meta-llama': 'Meta', 'deepseek-ai': 'DeepSeek', deepseek: 'DeepSeek', moonshotai: 'Moonshot AI', qwen: 'Qwen', 'x-ai': 'xAI',
  xai: 'xAI', mistralai: 'Mistral', mistral: 'Mistral', cohere: 'Cohere', amazon: 'Amazon', microsoft: 'Microsoft', nvidia: 'NVIDIA',
};
export function modelMaker(model: string): string | null {
  const i = model.indexOf('/');
  if (i <= 0) return null;
  const who = model.slice(0, i).toLowerCase();
  return MAKERS[who] ?? who.split(/[-_]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}
