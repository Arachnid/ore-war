// Direct messages as speech bubbles: which are up at a tick, for how long, and how they fade (pure part).
import { describe, expect, it } from 'vitest';
import { BUBBLE_CHARS, BUBBLE_MAX, BUBBLE_MIN, bubbleTicks, bubblesAt, clipText } from '../viewer/src/bubbles';
import type { Dm } from '../viewer/src/feed';

const dm = (tick: number, from: number, text = 'truce?', to = 1 - from): Dm => ({ tick, from, to, text });

describe('speech bubbles', () => {
  it('stays up longer for a longer message, within bounds', () => {
    expect(bubbleTicks('')).toBe(BUBBLE_MIN);
    expect(bubbleTicks('x'.repeat(60))).toBeGreaterThan(BUBBLE_MIN);
    expect(bubbleTicks('x'.repeat(10_000))).toBeLessThanOrEqual(BUBBLE_MAX);
  });

  it('clips a long message to one line with an ellipsis', () => {
    expect(clipText('  hello\n\n there  ')).toBe('hello there');
    const long = clipText('word '.repeat(100));
    expect(long.length).toBe(BUBBLE_CHARS);
    expect(long.endsWith('…')).toBe(true);
  });

  it('shows a message from the tick it was sent until its time runs out, fading in and out', () => {
    const dms = [dm(100, 0)], life = bubbleTicks('truce?');
    expect(bubblesAt(dms, 99)).toEqual([]);
    const first = bubblesAt(dms, 100);
    expect(first).toHaveLength(1);
    expect(first[0].opacity).toBeGreaterThan(0);
    expect(first[0].opacity).toBeLessThan(1);
    expect(bubblesAt(dms, 100 + 20)[0].opacity).toBe(1);
    expect(bubblesAt(dms, 100 + life - 1)[0].opacity).toBeLessThan(1);
    expect(bubblesAt(dms, 100 + life)).toEqual([]);
  });

  it('keeps the two newest per sender, newest in slot 0, and every sender its own', () => {
    const dms = [dm(100, 0, 'a'), dm(100, 0, 'b'), dm(100, 1, 'c'), dm(110, 0, 'd'), dm(5, 1, 'long gone')];
    dms.sort((x, y) => x.tick - y.tick);
    const up = bubblesAt(dms, 115);
    expect(up.map((b) => [b.dm.text, b.slot])).toEqual([['d', 0], ['c', 0], ['b', 1]]);
    expect(bubblesAt([], 10)).toEqual([]);
  });
});
