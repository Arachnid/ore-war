import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { main } from '../src/cli';

const root = join(__dirname, '..');
const tmp = () => mkdtempSync(join(tmpdir(), 'arena-cli-'));
async function cli(...argv: string[]): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const code = await main(argv, (l) => lines.push(l));
  return { code, out: lines.join('\n') };
}

describe('command line', () => {
  it('run writes a replay that verify accepts', async () => {
    const out = tmp();
    const run = await cli('run', join(root, 'examples/scripted.json'), '--out', out, '--ticks', '300');
    expect(run.code, run.out).toBe(0);
    const replay = join(out, 'match-1.replay.gz');
    expect(existsSync(replay)).toBe(true);
    expect(run.out).toMatch(/1st/);
    const verify = await cli('verify', replay);
    expect(verify.code, verify.out).toBe(0);
    expect(verify.out).toMatch(/verified/);
  });

  it('verify rejects a file that is not a replay', async () => {
    const bad = join(tmp(), 'bad.gz');
    writeFileSync(bad, 'not a replay');
    const r = await cli('verify', bad);
    expect(r.code).toBe(1);
  });

  it('a series writes one replay per match and a summary', async () => {
    const out = tmp();
    const r = await cli('run', join(root, 'examples/series.json'), '--out', out, '--ticks', '200');
    expect(r.code, r.out).toBe(0);
    for (const k of [1, 2, 3, 4]) expect(existsSync(join(out, `match-${k}.replay.gz`))).toBe(true);
    const summary = JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8'));
    expect(summary.matches.length).toBe(4);
    expect(summary.spend.factions.map((f: { name: string }) => f.name)).toEqual(['red', 'blue', 'amber', 'green']);
    expect(summary.spend.factions[0].usage).toEqual({ calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 });
    expect(summary.spend.usd).toBe(0);
    expect(summary.standings.map((s: { name: string }) => s.name).sort()).toEqual(['amber', 'blue', 'green', 'red']);
    // Each match lists every faction with its place (from 1, shared in a draw) and the points it earned.
    for (const m of summary.matches) {
      expect(m.results.map((x: { name: string }) => x.name).sort()).toEqual(['amber', 'blue', 'green', 'red']);
      for (const x of m.results) expect(x.points).toBe(m.results.filter((y: { place: number }) => y.place > x.place).length);
    }
    const total = (name: string) => summary.matches.reduce((a: number, m: { results: { name: string; points: number }[] }) => a + m.results.find((x) => x.name === name)!.points, 0);
    for (const s of summary.standings) expect(s.points).toBe(total(s.name));
  });

  /** Run `body` with the Cloudflare settings in the environment replaced by `env`, and put them back after. */
  async function withEnv<T>(env: Record<string, string>, body: () => Promise<T>): Promise<T> {
    const names = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'AI_GATEWAY_ID', 'AI_GATEWAY_URL', ...Object.keys(env)];
    const before = names.map((n) => process.env[n]);
    for (const n of names) delete process.env[n];
    Object.assign(process.env, env);
    try { return await body(); } finally { names.forEach((n, i) => { if (before[i] === undefined) delete process.env[n]; else process.env[n] = before[i]; }); }
  }
  const modelConfig = (dir: string, faction: object) => {
    const cfg = join(dir, 'c.json');
    writeFileSync(cfg, JSON.stringify({ map: join(root, 'maps/ridge-four.json'), out: dir, factions: [{ name: 'a', adapter: 'gateway', ...faction }, { name: 'b', adapter: 'scripted' }] }));
    return cfg;
  };

  it('says what to set instead of starting a model match with no gateway, or half of one', async () => {
    const dir = tmp(), cfg = modelConfig(dir, { model: 'anthropic/claude-opus-5.5' });
    const none = await withEnv({}, () => cli('run', cfg, '--out', dir));
    expect(none.code).toBe(1);
    expect(none.out).toMatch(/no AI Gateway is set to call anthropic\/claude-opus-5\.5 through. Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN/);
    const half = await withEnv({ CLOUDFLARE_API_TOKEN: 'cfat_fake-0123456789abcdef' }, () => cli('run', cfg, '--out', dir));
    expect(half.code).toBe(1);
    expect(half.out).toContain('CLOUDFLARE_ACCOUNT_ID is not');
    expect(half.out).not.toContain('cfat_fake');
    // A scripted match needs no gateway, so half a setting does not stop it.
    const scripted = await withEnv({ CLOUDFLARE_API_TOKEN: 'cfat_fake-0123456789abcdef' }, () => cli('run', join(root, 'examples/scripted.json'), '--out', dir, '--ticks', '100'));
    expect(scripted.code, scripted.out).toBe(0);
  });

  it('calls a model through the gateway and never writes the token, even when the gateway echoes it back', async () => {
    const seen: http.IncomingHttpHeaders[] = [];
    const server = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => { seen.push({ ...req.headers, path: req.url }); res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ errors: [{ message: `bad credentials ${req.headers.authorization}` }] })); });
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const dir = tmp(), cfg = modelConfig(dir, { model: 'anthropic/claude-opus-5.5' });
    try {
      const r = await withEnv({ AI_GATEWAY_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/ai/v1`, CLOUDFLARE_API_TOKEN: 'cfat_fake-0123456789abcdef', AI_GATEWAY_ID: 'ore-war' }, () => cli('prep', cfg));
      expect(r.code).toBe(1);
      expect(seen[0].path).toBe('/ai/v1/chat/completions');
      expect(seen[0].authorization).toBe('Bearer cfat_fake-0123456789abcdef');
      expect(seen[0]['cf-aig-gateway-id']).toBe('ore-war');
      expect(JSON.parse(String(seen[0]['cf-aig-metadata']))).toEqual({ app: 'ore-war-cli', who: 'faction "a" prep' });
      const file = readFileSync(join(dir, 'prep-a.json'), 'utf8');
      expect(file).toContain('401');
      expect(r.out + file).not.toContain('cfat_fake');
    } finally { server.close(); }
  });

  it('calls an endpoint of your own directly, with its key from the environment, and never writes the key', async () => {
    const seen: http.IncomingHttpHeaders[] = [];
    const server = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => { seen.push(req.headers); res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: `bad credentials ${req.headers.authorization}` } })); });
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const dir = tmp(), baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const keyed = modelConfig(dir, { model: 'local-model', baseUrl, apiKeyEnv: 'ARENA_TEST_FAKE_KEY' });
      const missing = await withEnv({}, () => cli('prep', keyed));
      expect(missing.code).toBe(1);
      expect(missing.out).toContain('environment variable ARENA_TEST_FAKE_KEY is not set');
      const r = await withEnv({ ARENA_TEST_FAKE_KEY: 'sk-fake-0123456789abcdef' }, () => cli('prep', keyed));
      expect(r.code).toBe(1);
      expect(seen[0].authorization).toBe('Bearer sk-fake-0123456789abcdef');
      expect(seen[0]['cf-aig-gateway-id']).toBeUndefined();
      const file = readFileSync(join(dir, 'prep-a.json'), 'utf8');
      expect(file).toContain('401');
      expect(r.out + file).not.toContain('sk-fake');
      // One that wants no key gets none.
      await withEnv({}, () => cli('prep', modelConfig(dir, { model: 'local-model', baseUrl })));
      expect(seen[seen.length - 1].authorization).toBeUndefined();
    } finally { server.close(); }
  });

  it('prep --count runs independent sessions and numbers their files', async () => {
    let calls = 0;
    const server = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => { calls++; res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'no' } })); });
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const dir = tmp();
    const cfg = modelConfig(dir, { model: 'm', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
    try {
      expect((await cli('prep', cfg, '--count', '0')).out).toContain('--count must be 1..9');
      expect((await cli('prep', cfg, '--count', '10')).out).toContain('--count must be 1..9');
      expect(calls).toBe(0);
      const r = await withEnv({}, () => cli('prep', cfg, '--count', '2'));
      expect(r.code).toBe(1); // the fake endpoint refuses every call; the files are written all the same
      expect(r.out).toContain('a (prep 1 of 2): prep with m');
      expect(r.out).toContain('a (prep 2 of 2): prep with m');
      for (const k of [1, 2]) expect(JSON.parse(readFileSync(join(dir, `prep-a-${k}.json`), 'utf8'))).toMatchObject({ version: 1, model: 'm' });
      expect(existsSync(join(dir, 'prep-a.json'))).toBe(false);
      expect(existsSync(join(dir, 'prep-a-3.json'))).toBe(false);
      expect(calls).toBeGreaterThanOrEqual(2);
    } finally { server.close(); }
  });

  it('explains a bad config and unknown commands', async () => {
    const dir = tmp();
    const cfg = join(dir, 'c.json');
    writeFileSync(cfg, JSON.stringify({ map: join(root, 'maps/ridge-four.json'), factions: [{ name: 'a', adapter: 'telepathy' }, { name: 'b', adapter: 'scripted' }] }));
    expect((await cli('run', cfg)).out).toMatch(/adapter must be/);
    // The adapters that are gone say where they went, and a bare model name says what one should look like.
    writeFileSync(cfg, JSON.stringify({ map: join(root, 'maps/ridge-four.json'), factions: [{ name: 'a', adapter: 'anthropic', model: 'claude-opus-5-5' }, { name: 'b', adapter: 'scripted' }] }));
    expect((await cli('run', cfg)).out).toMatch(/"anthropic" is gone: every model is now called through Cloudflare AI Gateway/);
    writeFileSync(cfg, JSON.stringify({ map: join(root, 'maps/ridge-four.json'), factions: [{ name: 'a', adapter: 'gateway', model: 'claude-opus-5-5' }, { name: 'b', adapter: 'scripted' }] }));
    expect((await cli('run', cfg)).out).toMatch(/"claude-opus-5-5" is not a model name the gateway takes/);
    writeFileSync(cfg, JSON.stringify({ map: join(root, 'maps/ridge-four.json'), factions: [{ name: 'a', adapter: 'gateway' }, { name: 'b', adapter: 'scripted' }] }));
    expect((await cli('run', cfg)).out).toMatch(/faction "a" needs a model/);
    expect((await cli('run', join(dir, 'nope.json'))).code).toBe(1);
    expect((await cli('dance')).out).toMatch(/Usage/);
    writeFileSync(cfg, JSON.stringify({ map: join(root, 'maps/ridge-four.json'), factions: [{ name: 'a', adapter: 'scripted' }] }));
    expect((await cli('run', cfg)).out).toMatch(/at least two factions/);
    writeFileSync(cfg, JSON.stringify({ map: join(root, 'maps/ridge-four.json'), factions: [1, 2, 3, 4, 5].map((i) => ({ name: 'f' + i, adapter: 'scripted' })) }));
    expect((await cli('run', cfg)).out).toMatch(/starting sites/);
  });
});
