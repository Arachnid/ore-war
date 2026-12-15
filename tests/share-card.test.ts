// A match's share card (src/commentary/share-card.ts): who to name and how, the page quoting names as text, and the
// card drawn by Chromium at the poster's size.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cardAssets, cardHtml, cardLines, cardSides, drawCard } from '../src/commentary/share-card';
import { POSTER } from '../src/commentary/poster';

const root = join(__dirname, '..');
const side = (label: string, place: number | null) => ({ label, colour: '#e5484d', place });

describe('a share card', () => {
  it('names the winners over the rest; a draw "drew with"; a match with no result "v"', () => {
    expect(cardLines([side('A', 1), side('B', 0)])).toEqual({ top: [side('B', 0)], word: 'beat', bottom: [side('A', 1)] });
    expect(cardLines([side('A', 0), side('B', 0)]).word).toBe('drew with');
    expect(cardLines([side('A', null), side('B', null)]).word).toBe('v');
  });
  it('labels sides by the players\' labels, else the tidied id; scripted by its own name; in faction colours', () => {
    const sides = cardSides([{ name: 'Red', model: 'anthropic/claude-opus-5.5', place: 0 }, { name: 'Blue', model: 'scripted', place: 1 }, { name: 'X', model: 'moonshotai/kimi-k9', place: 2 }], new Map([['anthropic/claude-opus-5.5', 'Opus']]));
    expect(sides.map((s) => s.label)).toEqual(['Opus', 'Blue', 'Kimi K9']);
    expect(sides[0].colour).toBe('#e5484d');
  });
  it('quotes names as text', () => {
    const html = cardHtml({ poster: new Uint8Array([1]), sides: [side('<b>evil</b>', 0), side('B', 1)], foot: 'orewars.ai' }, { logoSvg: '<svg/>', display: new Uint8Array([1]), mono: new Uint8Array([1]) });
    expect(html).toContain('&lt;b&gt;evil&lt;/b&gt;');
    expect(html).not.toContain('<b>evil');
  });
  it('is drawn as a JPEG of the poster\'s size, fetching nothing', async () => {
    const poster = new Uint8Array(readFileSync(join(root, 'viewer/public/brand/icon-192.png')));
    const jpeg = await drawCard(cardHtml({ poster, sides: [side('A very long model name indeed, longer than the card', 0), side('B', 1)], foot: 'orewars.ai · a 3-minute match' }, cardAssets(root)));
    expect([jpeg[0], jpeg[1]]).toEqual([0xff, 0xd8]);
    // The JPEG's frame header holds its size.
    const at = Buffer.from(jpeg).indexOf(Buffer.from([0xff, 0xc0]));
    const b = Buffer.from(jpeg);
    expect({ height: b.readUInt16BE(at + 5), width: b.readUInt16BE(at + 7) }).toEqual({ width: POSTER.width, height: POSTER.height });
  }, 60_000);
});
