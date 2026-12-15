import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { contextOf, modelOf, pageLinks, priceOf } from '../src/harness/catalogue';
import { PRICES, usd } from '../src/harness/spend';

const page = (name: string) => readFileSync(new URL(`./fixtures/catalogue/${name}.md`, import.meta.url), 'utf8');

describe('catalogue prices', () => {
  it('reads a providers table with a column per kind of token, from the first provider', () => {
    expect(modelOf(page('table'))).toEqual({ id: 'anthropic/claude-opus-5.5', text: true });
    expect(priceOf(page('table'))).toEqual({ input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 });
  });

  it('reads a tiered list and keeps the short-context tier', () => {
    expect(modelOf(page('tiers'))?.id).toBe('anthropic/claude-haiku-5.5');
    expect(priceOf(page('tiers'))).toEqual({ input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 });
  });

  it('reads the pricing cell of the model info table', () => {
    expect(modelOf(page('info'))?.id).toBe('openai/o4-mini');
    expect(priceOf(page('info'))).toEqual({ input: 1.1, output: 4.4, cacheRead: 0.275 });
  });

  it('reads the context window from the model info table, where the page gives one', () => {
    expect(contextOf(page('table'))).toBe(1_000_000);
    expect(contextOf(page('info'))).toBe(200_000);
    expect(contextOf(page('image'))).toBeNull();
  });

  it('tells a model that is not text generation, and a page that is not a model', () => {
    expect(modelOf(page('image'))?.text).toBe(false);
    expect(modelOf('# AI Gateway\n\nNo model here.')).toBeNull();
  });

  it('every label form the catalogue uses for tiers', () => {
    const list = (items: string[]) => `| Pricing | <ul>${items.map(i => `<li>${i}</li>`).join('')}</ul> |`;
    expect(priceOf(list(['under\\_200k\\_per\\_1m\\_input\\_tokens: $2.00 per 1M tokens', 'under\\_200k\\_per\\_1m\\_input\\_cached\\_tokens: $0.20 per 1M tokens',
      'under\\_200k\\_per\\_1m\\_output\\_tokens: $12.00 per 1M tokens', 'over\\_200k\\_per\\_1m\\_input\\_tokens: $4.00 per 1M tokens'])))
      .toEqual({ input: 2, output: 12, cacheRead: 0.2 });
    expect(priceOf(list(['Over 512K tokens: input\\_tokens: $0.60 per 1M tokens', 'Up to 512K tokens: input\\_tokens: $0.30 per 1M tokens',
      'Up to 512K tokens: output\\_tokens: $1.20 per 1M tokens', 'Over 512K tokens: output\\_tokens: $2.40 per 1M tokens'])))
      .toEqual({ input: 0.3, output: 1.2 });
    expect(priceOf(list(['Input <200k: $2.00 per 1M tokens', 'Input >=200k: $4.00 per 1M tokens', 'Output <200k: $6.00 per 1M tokens',
      'short\\_context\\_input\\_cache\\_creation\\_tokens: $2.50 per 1M tokens']))).toEqual({ input: 2, output: 6, cacheWrite: 2.5 });
    expect(priceOf(list(['Input: $1,200.50 per 1M tokens', 'Output: $3 per 1M tokens']))).toEqual({ input: 1200.5, output: 3 });
    expect(priceOf(list(['Input: $1 per 1M tokens']))).toBeNull();   // no output price: not a price we can use
  });

  it('skips a provider that lists no price and takes the next', () => {
    const t = ['| Provider | ID | Input | Cached input | Output |', '| --- | --- | --- | --- | --- |',
      '| [Google](x) | `google-ai-studio` | —No price listed | —No price listed | —No price listed |',
      '| [Google](x) | `google-vertex-ai` | $4.00 | $0.20 | $20.00 |', '', 'Token prices are in USD per 1M tokens.'].join('\n');
    expect(priceOf(t)).toEqual({ input: 4, cacheRead: 0.2, output: 20 });
    expect(priceOf(t.replace(/\$[0-9.]+/g, '—'))).toBeNull();
    expect(priceOf('no prices at all')).toBeNull();
  });

  it('finds every model page in the index once', () => {
    const index = '- [a/b](https://developers.cloudflare.com/ai/models/a/b/index.md): x\n- [a/b](https://developers.cloudflare.com/ai/models/a/b/index.md)\n'
      + '- [c](https://developers.cloudflare.com/ai-gateway/index.md)\n- [d/e](https://developers.cloudflare.com/ai/models/d/e/index.md)';
    expect(pageLinks(index)).toEqual(['https://developers.cloudflare.com/ai/models/a/b/index.md', 'https://developers.cloudflare.com/ai/models/d/e/index.md']);
  });

  it('PRICES covers the catalogue models the matches use, so spend caps act on them', () => {
    for (const m of ['anthropic/claude-opus-5.5', 'anthropic/claude-sonnet-5.5', 'anthropic/claude-haiku-5.5', 'anthropic/claude-fable-5', 'openai/gpt-5.5', 'google/gemini-3.1-pro'])
      expect(usd({ calls: 1, input: 1e6, cacheRead: 0, cacheWrite: 0, output: 0 }, PRICES[m]), m).toBeGreaterThan(0);
    expect(Object.keys(PRICES).filter(m => m.includes('/')).length).toBeGreaterThan(50);
  });
});
