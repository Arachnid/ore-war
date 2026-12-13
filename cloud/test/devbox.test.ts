// Dev boxes: the three hosts a box may reach, the runner's way to its OpenCode, and starting one for a player.
import { describe, expect, it } from 'vitest';
import { repoFiles, starterSetup } from '../../src/harness/repo';
import { artifactsSnapshot, bootBox, boxFetch, gatewayFetch, gitFetch, repoName, type ArtifactsNamespace, type ArtifactsRepo, type DevBoxEnv } from '../src/devbox';

const ACCOUNT = 'acct123', TOKEN = 'cfat_worker-token';
const env: DevBoxEnv = { CLOUDFLARE_ACCOUNT_ID: ACCOUNT, AI_GATEWAY_ID: 'default', GATEWAY_ADMIN_TOKEN: TOKEN };
function recorder() {
  const seen: Request[] = [];
  const fetcher = (async (input: RequestInfo, init?: RequestInit) => { seen.push(new Request(input, init)); return new Response('ok'); }) as typeof fetch;
  return { seen, fetcher };
}
/** A repository holding `files` on main. */
function fakeRepo(files: Map<string, string> | null): ArtifactsRepo {
  return {
    info: async () => ({ remote: 'https://acct.artifacts.cloudflare.net/git/players/m.git' }),
    createToken: async () => ({ plaintext: 'art_v2_secret?expires=1' }),
    readFile: async ({ path }) => (files?.has(path) ? new Blob([files.get(path)!]) : null),
  };
}

describe('dev boxes', () => {
  it('send model calls to this account\'s gateway with the Worker\'s token in place of the stand-in', async () => {
    const { seen, fetcher } = recorder();
    const res = await gatewayFetch(new Request(`https://gateway.ai.cloudflare.com/v1/${ACCOUNT}/default/compat/chat/completions`, { method: 'POST', headers: { 'cf-aig-authorization': 'Bearer set-by-the-worker', authorization: 'Bearer x' }, body: '{}' }), env, fetcher);
    expect(res.status).toBe(200);
    expect(seen[0].url).toBe(`https://gateway.ai.cloudflare.com/v1/${ACCOUNT}/default/compat/chat/completions`);
    expect(seen[0].headers.get('cf-aig-authorization')).toBe(`Bearer ${TOKEN}`);
    expect(seen[0].headers.get('authorization')).toBeNull();
    expect(await seen[0].text()).toBe('{}');
    expect((await gatewayFetch(new Request('https://gateway.ai.cloudflare.com/v1/someone-else/default/x'), env, fetcher)).status).toBe(403);
    expect((await gatewayFetch(new Request(`https://gateway.ai.cloudflare.com/v1/${ACCOUNT}/default/x`), {}, fetcher)).status).toBe(503);
  });

  it('reach the player\'s repository with a token added on the way out, and nothing else there', async () => {
    const { seen, fetcher } = recorder();
    await gitFetch(new Request('http://git.internal/repo.git/info/refs?service=git-upload-pack'), fakeRepo(null), fetcher);
    expect(seen[0].url).toBe('https://acct.artifacts.cloudflare.net/git/players/m.git/info/refs?service=git-upload-pack');
    expect(seen[0].headers.get('authorization')).toBe(`Basic ${btoa('x:art_v2_secret')}`);
    expect((await gitFetch(new Request('http://git.internal/other.git/info/refs'), fakeRepo(null), fetcher)).status).toBe(404);
  });

  it('are reached by the runner by match and faction', async () => {
    const names: string[] = [], paths: string[] = [];
    const DEVBOX = { idFromName: (n: string) => (names.push(n), n), get: () => ({ fetch: async (r: Request) => (paths.push(new URL(r.url).pathname + new URL(r.url).search), new Response('hi')) }) } as unknown as DurableObjectNamespace;
    expect(await (await boxFetch(new Request('http://box.internal/m%201/1/session/ses_1/message?directory=%2Fwork'), { DEVBOX })).text()).toBe('hi');
    expect(names).toEqual(['m 1:1']);
    expect(paths).toEqual(['/session/ses_1/message?directory=%2Fwork']);
    expect((await boxFetch(new Request('http://box.internal/nope'), { DEVBOX })).status).toBe(404);
  });

  it('name a player\'s repository after its model', () => {
    expect(repoName('anthropic/claude-opus-5.5')).toBe('anthropic-claude-opus-5-5');
    expect(repoName('///')).toBe('player');
  });

  it('start from the setup on the repository\'s main branch, making the repository for a new player', async () => {
    const files = repoFiles(starterSetup());
    const created: string[] = [], booted: unknown[] = [];
    let exists = false;
    const ARTIFACTS: ArtifactsNamespace = {
      get: async () => { if (!exists) throw new Error('not found'); return fakeRepo(files); },
      create: async (name) => { created.push(name); exists = true; },
    };
    const DEVBOX = { idFromName: (n: string) => n, get: () => ({ boot: async (cfg: unknown) => { booted.push(cfg); } }) } as unknown as DurableObjectNamespace;
    const setup = await bootBox({ ARTIFACTS, DEVBOX }, 'm1', 0, 'anthropic/claude-haiku-5.5', 'tok');
    expect(created).toEqual(['anthropic-claude-haiku-5-5']);
    expect(booted).toEqual([{ matchId: 'm1', faction: 0, repo: 'anthropic-claude-haiku-5-5', token: 'tok' }]);
    expect(setup.baseProgram).toBe('base');
    expect(setup.designs.map((d) => d.name)).toEqual(starterSetup().designs.map((d) => d.name));
    await expect(bootBox({}, 'm1', 0, 'x', 't')).rejects.toThrow(/not set up/);
    expect(await artifactsSnapshot(fakeRepo(files), 'main').read('nope')).toBeNull();
  });
});
