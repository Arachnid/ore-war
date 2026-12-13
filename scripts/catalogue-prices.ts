// Fetch list prices for every text-generation model in Cloudflare's catalogue and write them to
// src/harness/catalogue-prices.json, which PRICES in src/harness/spend.ts is built from. Re-run when the catalogue
// changes (a new model, a price change) and commit the result.
// Usage: npx tsx scripts/catalogue-prices.ts [--check]   (--check: print the differences, write nothing)
import { readFileSync, writeFileSync } from 'node:fs';
import { modelOf, pageLinks, priceOf } from '../src/harness/catalogue';
import type { Price } from '../src/harness/spend';

const OUT = new URL('../src/harness/catalogue-prices.json', import.meta.url);
const INDEX = 'https://developers.cloudflare.com/ai/llms.txt';

async function text(url: string): Promise<string> {
  for (let i = 0; ; i++) {
    const r = await fetch(url);
    if (r.ok) return r.text();
    if (i === 3) throw new Error(`${url}: ${r.status}`);
    await new Promise(res => setTimeout(res, 1000 * 2 ** i));
  }
}

const links = pageLinks(await text(INDEX));
const prices: Record<string, Price> = {}, unpriced: string[] = [];
for (let i = 0; i < links.length; i += 16) {
  const pages = await Promise.all(links.slice(i, i + 16).map(text));
  for (const page of pages) {
    const m = modelOf(page);
    if (!m?.text) continue;
    const p = priceOf(page);
    if (p) prices[m.id] = p; else unpriced.push(m.id);
  }
}
const sorted = Object.fromEntries(Object.entries(prices).sort(([a], [b]) => a.localeCompare(b)));
const old: Record<string, Price> = JSON.parse(readFileSync(OUT, 'utf8'));
for (const id of new Set([...Object.keys(old), ...Object.keys(sorted)])) {
  const a = JSON.stringify(old[id]), b = JSON.stringify(sorted[id]);
  if (a !== b) console.log(`${id}: ${a ?? 'new'} -> ${b ?? 'gone'}`);
}
console.log(`${Object.keys(sorted).length} text models priced` + (unpriced.length ? `; no price listed for ${unpriced.sort().join(', ')}` : ''));
if (!process.argv.includes('--check')) writeFileSync(OUT, JSON.stringify(sorted, null, 1) + '\n');
