// The site's page addresses (src/pages.ts): made and read back, and old query addresses moved to them.
import { describe, expect, it } from 'vitest';
import { DATA_PAGE, repoGitPath, codeAddressOf, codePagePath, diffPagePath, matchIdOf, matchPagePath, modelNameOf, modelPagePath, movedPage, seriesIdOf, seriesPagePath } from '../src/pages';

const ID = 'abcdefgh12345678', C = '0123456789abcdef0123456789abcdef01234567';

describe('page addresses', () => {
  it('reads back what it makes', () => {
    expect(matchIdOf(matchPagePath(ID))).toBe(ID);
    expect(matchIdOf(`/m/${ID}/`)).toBe(ID);
    expect(matchIdOf('/m/short')).toBeNull();
    for (const name of ['claude-opus-5-5', 'openai/gpt-6-luna', 'custom-mine/org/model v2', '<b>x</b>']) expect(modelNameOf(modelPagePath(name))).toBe(name);
    expect(modelPagePath('openai/gpt-6-luna')).toBe('/models/openai/gpt-6-luna');
    expect(modelNameOf('/models')).toBeNull();
    expect(modelNameOf('/models/%E0%A4%A')).toBeNull();
    expect(seriesIdOf(seriesPagePath('s 1'))).toBe('s 1');
    expect(seriesIdOf('/series')).toBeNull();
  });
  it('names a player\'s public git repository and the data page', () => {
    expect(repoGitPath('openai-gpt-6-luna')).toBe('/git/openai-gpt-6-luna.git');
    expect(DATA_PAGE).toBe('/data');
  });
  it('names a side\'s code, a file in it, and what a commit changed', () => {
    expect(codePagePath(ID, 1, C)).toBe(`/m/${ID}/code/1/${C}`);
    expect(codePagePath(ID, 1, C, 'bots/my miner.ts')).toBe(`/m/${ID}/code/1/${C}/bots/my%20miner.ts`);
    expect(diffPagePath(ID, 0, C)).toBe(`/m/${ID}/commit/0/${C}`);
    expect(codeAddressOf(codePagePath(ID, 1, C, 'bots/my miner.ts'))).toEqual({ match: ID, side: 1, commit: C, path: 'bots/my miner.ts', diff: false });
    expect(codeAddressOf(`/m/${ID}/code/1/${C}/`)).toEqual({ match: ID, side: 1, commit: C, path: '', diff: false });
    expect(codeAddressOf(diffPagePath(ID, 0, C))).toEqual({ match: ID, side: 0, commit: C, path: '', diff: true });
    expect(codeAddressOf(`/m/${ID}/commit/0/${C}/x.ts`)).toBeNull();
    expect(codeAddressOf(`/m/${ID}/code/0/abc`)).toBeNull();
    expect(codeAddressOf(`/m/${ID}/code/-1/${C}`)).toBeNull();
    expect(codeAddressOf(`/m/nope/code/0/${C}`)).toBeNull();
  });
  it('moves each old query address to its path', () => {
    const q = (path: string, query: string) => movedPage(path, new URLSearchParams(query));
    expect(q('/match', `id=${ID}&t=40`)).toBe(`/m/${ID}?t=40`);
    expect(q('/models/', 'name=openai%2Fgpt-6-luna')).toBe('/models/openai/gpt-6-luna');
    expect(q('/series', 'id=s1')).toBe('/series/s1');
    expect(q('/code', `match=${ID}&side=0&commit=${C}`)).toBe(`/m/${ID}/code/0/${C}`);
    expect(q('/code', `match=${ID}&side=0&commit=${C}&path=%2Fbots%2Fa.ts`)).toBe(`/m/${ID}/code/0/${C}/bots/a.ts`);
    expect(q('/code', `match=${ID}&side=2&commit=${C}&diff=1`)).toBe(`/m/${ID}/commit/2/${C}`);
    expect(q('/code', `match=${ID}&side=x&commit=${C}`)).toBeNull();
    expect(q('/series', '')).toBeNull();
    expect(q('/how', 'id=1')).toBeNull();
  });
});
