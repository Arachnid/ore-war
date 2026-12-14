// What to call a model whose player label is not known: its catalogue id without the maker, words split and
// capitalised. "z-ai/glm-5.3" is "GLM 5.3", "google/gemini-3.5-flash" "Gemini 3.5 Flash". Shared by the pages and
// the Worker's link previews.
export function tidyModelId(model: string): string {
  const bare = model.slice(model.lastIndexOf('/') + 1);
  const words = bare.split(/[-_]+/).filter(Boolean);
  return words.map((w, i) => (i === 0 && /^[a-z]{2,3}$/.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1))).join(' ') || model;
}
