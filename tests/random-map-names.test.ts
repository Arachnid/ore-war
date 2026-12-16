import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { validateMatchRequest } from '../src/server/validate';
import { generateMap } from '../src/sim/mapgen';

const root = join(__dirname, '..');
async function cli(...argv: string[]): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const code = await main(argv, (l) => lines.push(l));
  return { code, out: lines.join('\n') };
}
const scripted = (n: number) => Array.from({ length: n }, (_v, i) => ({ name: 'f' + i, adapter: 'scripted' }));

describe('random maps by name', () => {
  it('arena run plays a match on a random map named in the config', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arena-random-'));
    writeFileSync(join(dir, 'c.json'), JSON.stringify({ map: 'random-4p-11-frost', seed: 3, factions: scripted(4) }));
    const r = await cli('run', join(dir, 'c.json'), '--out', join(dir, 'out'), '--ticks', '200');
    expect(r.code, r.out).toBe(0);
    const replay = join(dir, 'out', 'match-1.replay.gz');
    expect(existsSync(replay)).toBe(true);
    // The replay carries the map itself, so it plays back without the generator.
    const head = JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(replay))).split('\n')[0]);
    expect(JSON.stringify(head)).toContain('"random-4p-11-frost"');
    expect((await cli('verify', replay)).code).toBe(0);
  });

  it('a map file wins over a random name, and an unknown name is still refused', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arena-random-'));
    const mine = { ...JSON.parse(readFileSync(join(root, 'maps/ridge-four.json'), 'utf8')), name: 'mine' };
    writeFileSync(join(dir, 'random-4p-1'), JSON.stringify(mine));
    writeFileSync(join(dir, 'c.json'), JSON.stringify({ map: 'random-4p-1', seed: 3, factions: scripted(4) }));
    const r = await cli('run', join(dir, 'c.json'), '--out', join(dir, 'out'), '--ticks', '50');
    expect(r.code, r.out).toBe(0);
    const replay = readFileSync(join(dir, 'out', 'match-1.replay.gz'));
    expect(new TextDecoder().decode(gunzipSync(replay)).split('\n')[0]).toContain('"mine"');
    writeFileSync(join(dir, 'd.json'), JSON.stringify({ map: 'random-5p-1', factions: scripted(2) }));
    expect(await cli('run', join(dir, 'd.json'))).toMatchObject({ code: 1, out: expect.stringContaining('no such map file') });
    // A two-faction random map cannot hold four factions.
    writeFileSync(join(dir, 'e.json'), JSON.stringify({ map: 'random-2p-1', factions: scripted(4) }));
    expect(await cli('run', join(dir, 'e.json'))).toMatchObject({ code: 1, out: expect.stringContaining('starting sites') });
  });

  it('arena prep takes a random practice map', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arena-random-'));
    writeFileSync(join(dir, 'c.json'), JSON.stringify({
      map: 'random-2p-4', practiceMap: 'random-2p-5-mesa',
      factions: [{ name: 'a', adapter: 'gateway', model: 'local-m', baseUrl: 'http://127.0.0.1:1', apiKeyEnv: 'ORE_WAR_TEST_NO_SUCH_KEY' }, { name: 'b', adapter: 'scripted' }],
    }));
    // A good practice map gets as far as needing the key.
    expect(await cli('prep', join(dir, 'c.json'))).toMatchObject({ code: 1, out: expect.stringContaining('ORE_WAR_TEST_NO_SUCH_KEY') });
  });

  it('the runner service accepts a random map name', () => {
    const o = { mapsDir: join(root, 'maps'), models: true };
    const body = (map: string, n = 2) => ({ map, seed: 1, factions: scripted(n) });
    const m = validateMatchRequest(body('random-2p-17'), o);
    expect(m.mapName).toBe('random-2p-17');
    expect(m.map).toEqual(generateMap({ seed: 17, factions: 2 }));
    expect(validateMatchRequest(body('random-4p-2-meadow', 4), o).map.biome).toBe('meadow');
    expect(validateMatchRequest(body('faultline'), o).map.name).toBe('faultline');
    expect(() => validateMatchRequest(body('random-5p-1'), o)).toThrow(/no map called "random-5p-1"/);
    expect(() => validateMatchRequest(body('random-2p-1', 4), o)).toThrow(/has room for 2/);
  }, 120_000); // generates 4-player maps: a few seconds here, but near a minute on a busy CI runner
});
