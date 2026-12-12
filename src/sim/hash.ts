import type { Match } from './sim';

function fnv(text: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/** A fingerprint of everything that must match for two runs to be the same match. */
export function stateHash(m: Match): string {
  const text = JSON.stringify(m.fingerprintParts());
  return fnv(text, 0x811c9dc5).toString(16).padStart(8, '0') + fnv(text, 0x9e3779b9).toString(16).padStart(8, '0');
}
