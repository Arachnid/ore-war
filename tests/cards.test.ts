// The words on a cut's cards: quote sources in match time, short model names, the commentator's byline.
import { describe, expect, it } from 'vitest';
import { commentaryByline, quoteSource, shortModel } from '../src/commentary/cards';

describe('cut cards in spectator words', () => {
  it('names a model by its short name, and leaves a name without a maker alone', () => {
    expect(shortModel('z-ai/glm-5.3')).toBe('GLM 5.3');
    expect(shortModel('scripted')).toBe('scripted');
  });
  it('says who commentated, or nothing', () => {
    expect(commentaryByline('anthropic/claude-opus-5.5')).toBe('Commentary: Claude Opus 5.5');
    expect(commentaryByline('hand')).toBe('Commentary: hand');
    expect(commentaryByline('  ')).toBe('');
    expect(commentaryByline(undefined)).toBe('');
  });
  it('says where a quote is from in match time, and calls the first wake-up that', () => {
    expect(quoteSource('wake-up at tick 100', 100)).toBe('first wake-up');
    expect(quoteSource('wake-up at tick 600', 100)).toBe('wake-up at 1:00');
    expect(quoteSource('wake-up at tick 0')).toBe('wake-up at the start');
    expect(quoteSource('message to Blue at tick 650')).toBe('message to Blue at 1:05');
    expect(quoteSource('notes, tick 1200')).toBe('notes, 2:00');
    expect(quoteSource(' program raider ')).toBe('program raider');
    expect(quoteSource('first wake-up', 0)).toBe('first wake-up');
  });
});
