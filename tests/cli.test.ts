import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
    expect(summary.standings.map((s: { name: string }) => s.name).sort()).toEqual(['amber', 'blue', 'green', 'red']);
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
