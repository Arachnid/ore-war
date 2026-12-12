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

  it('names the missing environment variable instead of starting a match without a key', async () => {
    const dir = tmp();
    const cfg = join(dir, 'c.json');
    writeFileSync(cfg, JSON.stringify({ map: join(root, 'maps/ridge-four.json'), factions: [
      { name: 'a', adapter: 'anthropic', model: 'claude-opus-5-5', apiKeyEnv: 'ARENA_TEST_NO_SUCH_KEY' }, { name: 'b', adapter: 'scripted' }] }));
    const r = await cli('run', cfg, '--out', dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain('ARENA_TEST_NO_SUCH_KEY');
  });

  it('never writes the key into a prep file, even when the endpoint echoes it back', async () => {
    const server = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => { res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: `bad credentials ${req.headers.authorization} ${req.headers['x-api-key']}` } })); });
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const dir = tmp();
    const cfg = join(dir, 'c.json');
    process.env.ARENA_TEST_FAKE_KEY = 'sk-fake-0123456789abcdef';
    writeFileSync(cfg, JSON.stringify({ map: join(root, 'maps/ridge-four.json'), out: dir, factions: [
      { name: 'a', adapter: 'anthropic', model: 'm', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, apiKeyEnv: 'ARENA_TEST_FAKE_KEY' }, { name: 'b', adapter: 'scripted' }] }));
    try {
      const r = await cli('prep', cfg);
      expect(r.code).toBe(1);
      expect(r.out).not.toContain('sk-fake');
      const file = readFileSync(join(dir, 'prep-a.json'), 'utf8');
      expect(file).toContain('401');
      expect(file).not.toContain('sk-fake');
    } finally { server.close(); delete process.env.ARENA_TEST_FAKE_KEY; }
  });

  it('explains a bad config and unknown commands', async () => {
    const dir = tmp();
    const cfg = join(dir, 'c.json');
    writeFileSync(cfg, JSON.stringify({ map: join(root, 'maps/ridge-four.json'), factions: [{ name: 'a', adapter: 'telepathy' }, { name: 'b', adapter: 'scripted' }] }));
    expect((await cli('run', cfg)).out).toMatch(/adapter must be/);
    expect((await cli('run', join(dir, 'nope.json'))).code).toBe(1);
    expect((await cli('dance')).out).toMatch(/Usage/);
    writeFileSync(cfg, JSON.stringify({ map: join(root, 'maps/ridge-four.json'), factions: [{ name: 'a', adapter: 'scripted' }] }));
    expect((await cli('run', cfg)).out).toMatch(/at least two factions/);
    writeFileSync(cfg, JSON.stringify({ map: join(root, 'maps/ridge-four.json'), factions: [1, 2, 3, 4, 5].map((i) => ({ name: 'f' + i, adapter: 'scripted' })) }));
    expect((await cli('run', cfg)).out).toMatch(/starting sites/);
  });
});
