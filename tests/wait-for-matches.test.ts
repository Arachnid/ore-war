import { describe, expect, it } from 'vitest';
import { runningModelMatches, waitForMatches } from '../scripts/wait-for-matches';

const match = (id: string, status: string, adapters: string[]) => ({ id, status, factions: adapters.map((adapter) => ({ name: adapter, adapter })) });
const site = (...lists: object[][]) => {
  let n = 0;
  // Like the site: what is on now comes under `running`, finished matches under `matches`.
  const f = (async () => {
    const list = lists[Math.min(n++, lists.length - 1)] as { status: string }[];
    return Response.json({ matches: list.filter((m) => m.status !== 'running'), running: list.filter((m) => m.status === 'running') });
  }) as unknown as typeof fetch;
  return { f, calls: () => n };
};

describe('waiting for model matches before a deploy', () => {
  it('lists only running matches with a model side', async () => {
    const { f } = site([match('a', 'running', ['devbox', 'devbox']), match('b', 'running', ['scripted', 'scripted']), match('c', 'done', ['devbox', 'scripted'])]);
    expect(await runningModelMatches('https://x/', f)).toEqual(['a']);
  });

  it('waits until they are over, and gives up when the time is up', async () => {
    const lines: string[] = [];
    let t = 0;
    const busy = [match('a', 'running', ['devbox', 'devbox'])];
    const done = site(busy, busy, []);
    expect(await waitForMatches('https://x', 10_000, { fetch: done.f, sleep: async (ms) => { t += ms; }, now: () => t, pollMs: 1000, log: (l) => lines.push(l) })).toBe(true);
    expect(done.calls()).toBe(3);
    t = 0;
    const stuck = site(busy);
    expect(await waitForMatches('https://x', 3000, { fetch: stuck.f, sleep: async (ms) => { t += ms; }, now: () => t, pollMs: 1000, log: (l) => lines.push(l) })).toBe(false);
    expect(lines.at(-1)).toMatch(/still running: a/);
  });

  it('deploys anyway when the site cannot be asked', async () => {
    const f = (async () => new Response('no', { status: 503 })) as unknown as typeof fetch;
    const lines: string[] = [];
    expect(await waitForMatches('https://x', 1000, { fetch: f, log: (l) => lines.push(l) })).toBe(true);
    expect(lines[0]).toMatch(/503/);
  });
});
