// A notes file's tagline, read on its own: the site keeps it with the match, for lists. Kept apart from notes.ts so
// that the Worker can read one without the rest of the notes code (and its replay digest).
/** A tagline's bounds: characters (code points) and words. */
export const TAGLINE_LIMITS = { chars: 48, words: 8 } as const;

/** The tagline of a notes file's text, cleaned, or null when it has none (or is not JSON). */
export function taglineOf(text: string): string | null {
  let json: unknown;
  try { json = JSON.parse(text); } catch { return null; }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return null;
  const t = (json as { tagline?: unknown }).tagline;
  if (typeof t !== 'string') return null;
  const clean = t.trim().replace(/\s+/g, ' ');
  if (!clean || [...clean].length > TAGLINE_LIMITS.chars || clean.split(' ').length > TAGLINE_LIMITS.words) return null;
  return clean;
}
