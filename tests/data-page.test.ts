// The data page (viewer/data.html) tells people how to read a replay: it must name every kind of line one can hold.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('the data page', () => {
  it('describes every kind of replay line in src/replay/format.ts', () => {
    const kinds = [...read('src/replay/format.ts').matchAll(/\bk: '([a-z]+)'/g)].map((m) => m[1]);
    expect(kinds.length).toBeGreaterThanOrEqual(11);
    const page = read('viewer/data.html');
    const described = [...page.matchAll(/<tr><td><code>([a-z]+)<\/code><\/td>/g)].map((m) => m[1]);
    expect([...described].sort()).toEqual([...new Set(kinds)].sort());
  });
});
