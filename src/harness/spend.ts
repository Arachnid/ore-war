// What a game cost: tokens per model call, added up, and priced when the price is known.
import CATALOGUE from './catalogue-prices.json';

/** `input` is every prompt token, cached or not; cacheRead and cacheWrite are the parts of it that were. */
export interface Usage { calls: number; input: number; cacheRead: number; cacheWrite: number; output: number }
/** US dollars per million tokens. Cache prices default to the input price. */
export interface Price { input: number; output: number; cacheRead?: number; cacheWrite?: number }

/** List prices, by the model's name in Cloudflare's catalogue (developers.cloudflare.com/ai/models): every
 *  text-generation model there, read from the catalogue by scripts/catalogue-prices.ts (re-run it when the catalogue
 *  changes). Tiered prices keep the short-context tier. A faction's `price` in the config overrides them. Workers AI
 *  models (`@cf/…`) and custom providers (`custom-…`) have none. */
export const PRICES: Record<string, Price> = {
  ...(CATALOGUE as Record<string, Price>),
  // The names in replays recorded before model calls went through the gateway, so their spend still shows.
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
};

export const noUsage = (): Usage => ({ calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 });
export function addUsage(into: Usage, u: Usage | undefined): Usage {
  if (u) { into.calls += u.calls; into.input += u.input; into.cacheRead += u.cacheRead; into.cacheWrite += u.cacheWrite; into.output += u.output; }
  return into;
}
/** Tokens counted against a match budget: each prompt token once (those not read from the cache) plus output. */
export const budgetTokens = (u: Pick<Usage, 'input' | 'cacheRead' | 'output'>): number => Math.max(0, u.input - u.cacheRead) + u.output;
/** Cost in dollars, or null when no price is known for the model. */
export function usd(u: Usage, p: Price | undefined): number | null {
  if (!p) return null;
  // Never below nothing: a total counted the other way (cached tokens left out of `input`) would price as a refund.
  const fresh = Math.max(0, u.input - u.cacheRead - u.cacheWrite);
  return (fresh * p.input + u.cacheRead * (p.cacheRead ?? p.input) + u.cacheWrite * (p.cacheWrite ?? p.input) + u.output * p.output) / 1e6;
}
export const describeUsage = (u: Usage, cost: number | null): string =>
  `${u.calls} model calls, ${u.input} tokens in (${u.cacheRead} read from cache, ${u.cacheWrite} written to it), ${u.output} out` + (cost === null ? '' : `, $${cost.toFixed(2)}`);
