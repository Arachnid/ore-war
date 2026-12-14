// Which name tags the map draws when they would overlap (viewer/src/tags.ts).
import { describe, expect, it } from 'vitest';
import { placeTags, type Tag } from '../viewer/src/tags';

const tag = (x: number, y: number, rank: number, w = 60): Tag => ({ x, y, w, h: 10, rank });

describe('name tags', () => {
  it('keeps the tag nearest the middle of a pile and leaves out those it would cover', () => {
    // Two tags that run into each other, a third just below the first, a fourth well clear.
    const tags = [tag(100, 100, 50), tag(140, 92, 20), tag(100, 108, 10), tag(400, 100, 90)];
    expect(placeTags(tags)).toEqual([2, 1, 3]); // 0 runs into 1 (beside it) and 2 (under it)
  });

  it('keeps the selected unit\'s tag before any other', () => {
    expect(placeTags([tag(100, 100, 5), tag(110, 100, -Infinity)])).toEqual([1]);
  });

  it('keeps tags that only come near each other', () => {
    expect(placeTags([tag(100, 100, 1), tag(165, 100, 2), tag(100, 113, 3)])).toEqual([0, 1, 2]);
  });
});
