// A match's share card (src/commentary/share-card.ts, viewer/card.html): the fight card's data for a match, and the
// card drawn by Chromium from the viewer build at the poster's size.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cardData, drawCard, resultHeadline } from '../src/commentary/share-card';
import { POSTER } from '../src/commentary/poster';
import { viewerDist } from './viewer-build';

const root = join(__dirname, '..');
const f = (name: string, model: string | null, place: number | null) => ({ name, adapter: 'devbox' as const, model, place });
const facts = { labels: new Map([['anthropic/claude-opus-5.5', 'Claude Opus 5.5']]), fleets: new Map(), ratings: null };

describe('a share card', () => {
  it('leads with the tagline, else the result', () => {
    const info = { factions: [f('A', 'anthropic/claude-opus-5.5', 1), f('B', 'moonshotai/kimi-k9', 0)], ticks: 1926, rated: true };
    expect(cardData({ ...info, interest: { score: 50, tagline: 'Not this one', story: null, author: null }, commentary: { tagline: 'Every raider boarded' } as never }, facts)).toMatchObject({
      headline: 'Every raider boarded', foot: 'orewars.ai · 3:12 match · rated',
      sides: [{ label: 'Claude Opus 5.5', outcome: 'Lost', colour: 0xe5484d, rank: '' }, { label: 'Kimi K9', outcome: 'Won', colour: 0x3b82f6 }],
    });
    expect(cardData({ ...info, interest: { score: 50, tagline: 'A quiet one', story: null, author: null } }, facts).headline).toBe('A quiet one');
    expect(cardData(info, facts).headline).toBe('Kimi K9 beat Claude Opus 5.5');
    expect(resultHeadline(['A', 'B'], ['Drew', 'Drew'])).toBe('A drew with B');
    expect(resultHeadline(['A', 'B'], ['', ''])).toBe('A v B');
  });
  it('places a side in the standings and names a scripted side by its own name', () => {
    const rating = (model: string, r: number) => ({ model, rating: r, spread: 0, matches: 1, mu: 0, sigma: 0 });
    const d = cardData({ factions: [f('A', 'anthropic/claude-opus-5.5', 0), f('Blue', 'scripted', 1)], ticks: 600, rated: false },
      { ...facts, ratings: { models: [rating('x', 1500), rating('anthropic/claude-opus-5.5', 1400)], unranked: [] } as never });
    expect(d.sides.map((s) => [s.label, s.rank])).toEqual([['Claude Opus 5.5', '#2 · 1400'], ['Blue', '']]);
    expect(d.foot).toBe('orewars.ai · 1:00 match');
  });
  it('is drawn from the viewer build as a JPEG of the poster\'s size', async () => {
    const dist = viewerDist();
    const poster = new Uint8Array(readFileSync(join(root, 'viewer/public/brand/icon-192.png')));
    const data = cardData({ factions: [f('A', 'anthropic/claude-opus-5.5', 0), f('B', 'a-very/long-model-name-that-goes-on-and-on', 1)], ticks: 1200, rated: true }, facts);
    const jpeg = Buffer.from(await drawCard(dist, poster, data));
    expect([jpeg[0], jpeg[1]]).toEqual([0xff, 0xd8]);
    const at = jpeg.indexOf(Buffer.from([0xff, 0xc0]));
    expect({ height: jpeg.readUInt16BE(at + 5), width: jpeg.readUInt16BE(at + 7) }).toEqual({ width: POSTER.width, height: POSTER.height });
  }, 120_000);
});
