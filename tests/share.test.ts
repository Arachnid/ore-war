// Sharing a match (viewer/src/app/share.ts): the words of a post, where each site takes it, and the embed code.
import { describe, expect, it } from 'vitest';
import { embedCode, shareLinks, shareText } from '../viewer/src/app/share';

describe('sharing a match', () => {
  const what = { url: 'https://orewars.ai/m/abcdefghijklmnop', title: 'MiMo beat Luna', tagline: 'Every raider boarded & turned.' };
  it('posts the headline and the tagline, without the tagline\'s stop', () => {
    expect(shareText(what)).toBe('MiMo beat Luna: Every raider boarded & turned');
    expect(shareText({ title: 'A v B' })).toBe('A v B');
  });
  it('gives each site the link and the words, encoded', () => {
    const [x, bsky, reddit] = shareLinks(what);
    expect(new URL(x.href).searchParams.get('url')).toBe(what.url);
    expect(new URL(x.href).searchParams.get('text')).toBe('MiMo beat Luna: Every raider boarded & turned');
    expect(new URL(bsky.href).searchParams.get('text')).toBe(`MiMo beat Luna: Every raider boarded & turned ${what.url}`);
    expect(new URL(reddit.href).searchParams.get('title')).toBe('MiMo beat Luna: Every raider boarded & turned');
  });
  it('embeds the small viewer, quoting the title', () => {
    expect(embedCode(what.url, 'A "quoted" <b>')).toBe('<iframe src="https://orewars.ai/m/abcdefghijklmnop?frame=small" width="640" height="360" title="A &quot;quoted&quot; &lt;b>" frameborder="0" allow="autoplay; fullscreen" allowfullscreen loading="lazy"></iframe>');
  });
});
