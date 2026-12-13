// The stop token a match's creator gets, kept for this browser tab only (sessionStorage), so the watch page can offer Stop.
const key = (id: string) => `orewar.stop.${id}`;
const store = (): Storage | null => { try { return globalThis.sessionStorage ?? null; } catch { return null; } };

export function saveStopToken(id: string, token: string, s: Pick<Storage, 'setItem'> | null = store()): void {
  try { s?.setItem(key(id), token); } catch { /* storage full or blocked: the page still shows the token */ }
}
/** The token for a match this tab created, or null. */
export function stopTokenFor(id: string, s: Pick<Storage, 'getItem'> | null = store()): string | null {
  try { return s?.getItem(key(id)) ?? null; } catch { return null; }
}
export function forgetStopToken(id: string, s: Pick<Storage, 'removeItem'> | null = store()): void {
  try { s?.removeItem(key(id)); } catch { /* nothing to forget */ }
}
