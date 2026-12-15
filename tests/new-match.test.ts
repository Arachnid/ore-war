// The New match page's pure parts: the commentary slider's stops and a side's name from its model.
import { describe, expect, it } from 'vitest';
import { COMMENTARY_STOPS, COMMENTATOR_MODEL, LIMITS, buildRequest, commentaryAt, sideName } from '../viewer/src/app/request';

describe('the commentary slider', () => {
  it('runs from none, through the richness tiers richest first, to always', () => {
    expect(COMMENTARY_STOPS.map((s) => [s.label, s.on, s.minInterest])).toEqual([['None', false, 0], ['Lode', true, 65], ['Vein', true, 50], ['Seam', true, 40], ['Always', true, 0]]);
    expect(commentaryAt(0).on).toBe(false);
    expect(commentaryAt(2)).toEqual({ on: true, model: COMMENTATOR_MODEL, maxUsd: String(LIMITS.commentaryUsd), minInterest: '50' });
    expect(commentaryAt(9).minInterest).toBe('0'); // held to the ends
    expect(commentaryAt(-1).on).toBe(false);
    const base = { map: 'random-2p-1', seed: '', tickCap: '3000', spendCapUsd: '9', factions: [{ name: 'a', adapter: 'devbox' as const, model: 'x/a', vision: false }, { name: 'b', adapter: 'devbox' as const, model: 'x/b', vision: false }] };
    expect(buildRequest({ ...base, commentary: commentaryAt(3) }).commentary).toEqual({ model: 'anthropic/claude-opus-5.5', budgets: { maxUsd: LIMITS.commentaryUsd }, minInterest: 40 });
    expect(buildRequest({ ...base, commentary: commentaryAt(4) }).commentary).toEqual({ model: 'anthropic/claude-opus-5.5', budgets: { maxUsd: LIMITS.commentaryUsd } });
    expect(buildRequest({ ...base, commentary: commentaryAt(0) }).commentary).toBeUndefined();
  });
});

describe("a side's name", () => {
  it("comes from its model's label, else its id, else its colour", () => {
    expect(sideName('anthropic/claude-opus-5.5', 'Claude Opus 5.5', 'red')).toBe('Claude Opus 5 5');
    expect(sideName('openai/gpt-x', undefined, 'red')).toBe('gpt-x');
    expect(sideName('lab/', undefined, 'blue')).toBe('blue');
    expect(sideName('lab/__', undefined, 'blue')).toBe('blue');
    expect(sideName('lab/a-very-long-model-name-that-goes-on', undefined, 'red')).toHaveLength(LIMITS.nameChars);
  });
});
