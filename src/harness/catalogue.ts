// Reads list prices and context windows out of the pages of Cloudflare's model catalogue
// (developers.cloudflare.com/ai/models), for scripts/catalogue-prices.ts. Pure: the script fetches, this parses, so it can be tested on saved pages.
import type { Price } from './spend';

/** The model's catalogue name and whether the page is a text-generation model, or null for a page that is not a model. */
export function modelOf(page: string): { id: string; text: boolean } | null {
  const id = /Model ID\s*`([^`]+)`/.exec(page)?.[1];
  if (!id) return null;
  return { id, text: /^Text Generation\b/m.test(page) };
}

/** The model's context window in tokens, from its model info table, or null when the page gives none. */
export function contextOf(page: string): number | null {
  const m = /^\|\s*Context Window\b[^|]*\|\s*([0-9][0-9,]*)\s*tokens/m.exec(page);
  return m ? Number(m[1].replace(/,/g, '')) : null;
}

const dollars = (s: string): number | null => {
  const m = /\$\s*([0-9][0-9,]*(?:\.[0-9]+)?)/.exec(s);
  return m ? Number(m[1].replace(/,/g, '')) : null;
};

/** Which price a label names, or null for one we do not keep (a long-context tier, audio, images…). */
function kindOf(label: string): keyof Price | null {
  const l = label.toLowerCase().replace(/\\_/g, '_').replace(/_/g, ' ');
  // Tiered prices: keep the first (short-context) tier only; the matches here never send 200,000 tokens at once.
  if (/long[- ]context|over |>|above/.test(l)) return null;
  if (/audio|image|video|search|reasoning/.test(l)) return null;
  if (/cache (write|creation)|cache[d]? creation|input cache creation/.test(l)) return 'cacheWrite';
  if (/cached|cache read|cache hit/.test(l)) return 'cacheRead';
  if (/input/.test(l)) return 'input';
  if (/output/.test(l)) return 'output';
  return null;
}

/** The first provider's prices from a page, in dollars per million tokens, or null when the page lists none. Two
 *  layouts occur: a providers table with one column per kind of token, and a bulleted list per provider (often with
 *  short- and long-context tiers). The first provider is the one the gateway prefers. */
export function priceOf(page: string): Price | null {
  const lines = page.split('\n');
  // Layout 1: | Provider | ID | Input | Cached input | Cache write | Output |
  const head = lines.findIndex(l => /^\|\s*Provider\s*\|\s*ID\s*\|/.test(l));
  if (head >= 0) {
    const cols = cells(lines[head]);
    if (!/pricing/i.test(cols[2] ?? '')) {
      for (const row of lines.slice(head + 2)) {
        if (!row.startsWith('|')) break;
        const vals = cells(row), p: Partial<Price> = {};
        cols.forEach((c, i) => { if (i < 2) return; const k = kindOf(c), v = dollars(vals[i] ?? ''); if (k && v !== null) p[k] = v; });
        if (complete(p)) return tidy(p);
      }
      return null;
    }
  }
  // Layout 2: a list per provider, in a "Pricing" cell (providers table or the model info table).
  for (const line of lines) {
    if (!/<ul>/.test(line) || !/\$/.test(line)) continue;
    const lists = line.match(/<ul>.*?<\/ul>/g) ?? [];
    for (const list of lists) {
      const p: Partial<Price> = {};
      for (const m of list.matchAll(/<li>(.*?)<\/li>/g)) {
        const text = m[1].replace(/<[^>]+>/g, ''), cut = text.search(/\$/);
        const k = kindOf(cut > 0 ? text.slice(0, cut) : text), v = dollars(text);
        if (k && v !== null && p[k] === undefined) p[k] = v;
      }
      if (complete(p)) return tidy(p);
    }
  }
  return null;
}

const cells = (row: string): string[] => row.split('|').slice(1, -1).map(c => c.trim());
const complete = (p: Partial<Price>): p is Price => p.input !== undefined && p.output !== undefined;
const tidy = (p: Price): Price => {
  const out: Price = { input: p.input, output: p.output };
  if (p.cacheRead !== undefined) out.cacheRead = p.cacheRead;
  if (p.cacheWrite !== undefined) out.cacheWrite = p.cacheWrite;
  return out;
};

/** The links to model pages in the catalogue's llms.txt index. */
export const pageLinks = (index: string): string[] =>
  [...new Set([...index.matchAll(/\((https:\/\/developers\.cloudflare\.com\/ai\/models\/[^)\s]+\/index\.md)\)/g)].map(m => m[1]))];
