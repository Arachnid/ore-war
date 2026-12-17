// Anyone can clone a player's repository through the Worker, read-only.
import { describe, expect, it } from 'vitest';
import { publicGitFetch, publicGitPath } from '../src/git';
import type { ArtifactsRepo } from '../src/devbox';

const REMOTE = 'https://acct.artifacts.cloudflare.net/git/players/openai-gpt-6-luna.git';
function setup() {
  const seen: Request[] = [], tokens: [string | undefined, number | undefined][] = [];
  const fetcher = (async (input: RequestInfo, init?: RequestInit) => {
    seen.push(new Request(input, init));
    return new Response('001e# service=git-upload-pack\n', { headers: { 'content-type': 'application/x-git-upload-pack-advertisement', 'set-cookie': 'a=b' } });
  }) as typeof fetch;
  const repo: ArtifactsRepo = {
    info: async () => ({ remote: REMOTE }),
    createToken: async (scope, ttl) => { tokens.push([scope, ttl]); return { plaintext: 'art_v2_read?expires=1' }; },
    readFile: async () => null,
  };
  const opened: string[] = [];
  const open = async (name: string) => { opened.push(name); if (name !== 'openai-gpt-6-luna') throw new Error('no such repo'); return repo; };
  return { seen, tokens, opened, fetch: (req: Request) => publicGitFetch(req, open, fetcher) };
}

describe('public git', () => {
  it('reads the repository and git path from an address, with or without .git', () => {
    expect(publicGitPath('/git/openai-gpt-6-luna.git/info/refs')).toEqual({ repo: 'openai-gpt-6-luna', rest: '/info/refs' });
    expect(publicGitPath('/git/openai-gpt-6-luna/git-upload-pack')).toEqual({ repo: 'openai-gpt-6-luna', rest: '/git-upload-pack' });
    expect(publicGitPath('/git/openai-gpt-6-luna.git')).toEqual({ repo: 'openai-gpt-6-luna', rest: '' });
    expect(publicGitPath('/git/')).toBeNull();
    expect(publicGitPath('/git/Bad_Name/info/refs')).toBeNull();
    expect(publicGitPath('/git/../x/info/refs')).toBeNull();
  });

  it('answers a clone with a read token added, and nothing of the caller\'s own credentials', async () => {
    const t = setup();
    const res = await t.fetch(new Request('https://orewars.ai/git/openai-gpt-6-luna.git/info/refs?service=git-upload-pack', { headers: { authorization: 'Bearer mine', cookie: 'c=d', 'git-protocol': 'version=2' } }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/x-git-upload-pack-advertisement');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(t.tokens).toEqual([['read', 600]]);
    const sent = t.seen[0];
    expect(sent.url).toBe(`${REMOTE}/info/refs?service=git-upload-pack`);
    expect(sent.headers.get('authorization')).toBe(`Basic ${btoa('x:art_v2_read')}`);
    expect(sent.headers.get('cookie')).toBeNull();
    expect(sent.headers.get('git-protocol')).toBe('version=2');
  });

  it('passes on an upload-pack request with its body', async () => {
    const t = setup();
    const res = await t.fetch(new Request('https://orewars.ai/git/openai-gpt-6-luna/git-upload-pack', { method: 'POST', headers: { 'content-type': 'application/x-git-upload-pack-request' }, body: '0009done\n' }));
    expect(res.status).toBe(200);
    expect(t.seen[0].method).toBe('POST');
    expect(t.seen[0].url).toBe(`${REMOTE}/git-upload-pack`);
    expect(new TextDecoder().decode(await t.seen[0].arrayBuffer())).toBe('0009done\n');
  });

  it('refuses pushes, the dumb protocol and repositories that are not there', async () => {
    const t = setup();
    expect((await t.fetch(new Request('https://orewars.ai/git/openai-gpt-6-luna.git/info/refs?service=git-receive-pack'))).status).toBe(403);
    expect((await t.fetch(new Request('https://orewars.ai/git/openai-gpt-6-luna.git/git-receive-pack', { method: 'POST', body: 'x' }))).status).toBe(403);
    expect((await t.fetch(new Request('https://orewars.ai/git/openai-gpt-6-luna.git/info/refs'))).status).toBe(404);
    expect((await t.fetch(new Request('https://orewars.ai/git/openai-gpt-6-luna.git/HEAD'))).status).toBe(404);
    expect((await t.fetch(new Request('https://orewars.ai/git/openai-gpt-6-luna.git/git-upload-pack'))).status).toBe(404);
    expect((await t.fetch(new Request('https://orewars.ai/git/Nope!/info/refs?service=git-upload-pack'))).status).toBe(404);
    const missing = await t.fetch(new Request('https://orewars.ai/git/nobody.git/info/refs?service=git-upload-pack'));
    expect(missing.status).toBe(404);
    expect(await missing.text()).toContain('nobody');
    expect(t.seen).toHaveLength(0);
    expect(t.opened).toEqual(['nobody']);
  });
});
