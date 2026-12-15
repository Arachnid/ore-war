// The runner's small helpers for dev boxes: reading a player's repository and its branch head over HTTP.
import { describe, expect, it } from 'vitest';
import { RepoError } from '../src/harness/repo';
import { Runner, httpRepo, readHead } from '../src/server/runner';

const C = 'a'.repeat(40);
const answer = (status: number, body: string) => async () => new Response(body, { status });

describe('the runner reading a dev box\'s repository', () => {
  it('reads a file at a commit, null when it is not there, and says why it cannot', async () => {
    const seen: string[] = [];
    const repo = httpRepo('http://box/_orewar/repo', async (url) => { seen.push(String(url)); return new Response('source'); })(C);
    expect(await repo.read('bots/a b.ts')).toBe('source');
    expect(seen).toEqual([`http://box/_orewar/repo?commit=${C}&path=bots%2Fa%20b.ts`]);
    expect(await httpRepo('http://box', answer(404, ''))(C).read('x')).toBeNull();
    await expect(httpRepo('http://box', answer(409, 'not on the branch'))(C).read('x')).rejects.toThrow(new RepoError('not on the branch'));
    await expect(httpRepo('http://box', answer(500, ''))(C).read('x')).rejects.toThrow(/answered 500/);
  });

  it('reads the setup at the branch head, and refuses an answer without a commit or a setup', async () => {
    const setup = { version: 1, designs: [] };
    expect(await readHead('http://box/head', answer(200, JSON.stringify({ commit: C, setup })))).toEqual({ commit: C, setup });
    await expect(readHead('http://box/head', answer(502, 'gone'))).rejects.toThrow(/502: gone/);
    await expect(readHead('http://box/head', answer(200, JSON.stringify({ commit: 'abc', setup })))).rejects.toThrow(/no commit/);
    await expect(readHead('http://box/head', answer(200, JSON.stringify({ commit: C, setup: { version: 2 } })))).rejects.toThrow(/no setup/);
  });

  it('takes one commentary or match in its lifetime', () => {
    const r = new Runner();
    (r as any).phase = 'running';
    expect(() => r.startCommentary({ model: 'lab/m', budgets: { toolCalls: 1, outputTokens: 1, maxUsd: 1 } } as never, new Uint8Array())).toThrow(/already has a match/);
  });
});

describe('shuffleSeats', () => {
  it('deals the sites in a random order, so the order the sides are listed in does not pick their seats', async () => {
    const { shuffleSeats } = await import('../src/sim/map');
    expect(shuffleSeats([0, 1], () => 0)).toEqual([1, 0]);
    expect(shuffleSeats([0, 1], () => 0.99)).toEqual([0, 1]);
    const four = shuffleSeats([3, 5, 7, 9], Math.random);
    expect([...four].sort()).toEqual([3, 5, 7, 9]);
  });
});
