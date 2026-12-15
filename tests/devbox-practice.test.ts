import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { orewar } from '../src/devbox/orewar';
import { localSimulateDef, simulateHere } from '../src/devbox/simulate';
import { TurnDoor } from '../src/harness/door';
import { Library } from '../src/harness/library';
import { repoFiles, starterSetup, prepFromRepo, type RepoSnapshot } from '../src/harness/repo';
import { ToolExecutor } from '../src/harness/tools';

const C1 = '1'.repeat(40), C2 = '2'.repeat(40);
/** A repository with two commits: the starter setup, then one whose base is the rusher with the wrong blueprints. */
function repo(): (commit: string) => RepoSnapshot {
  const start = repoFiles(starterSetup());
  const broken = new Map(start);
  const m = JSON.parse(start.get('orewar.json')!);
  m.base = 'rusher';
  broken.set('orewar.json', JSON.stringify(m));
  const at: Record<string, Map<string, string>> = { [C1]: start, [C2]: broken };
  return (commit) => ({ commit, read: async (path) => at[commit]?.get(path) ?? null });
}

/** A working tree holding the starter setup, not a git repository. */
function tree(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orewar-sim-'));
  for (const [path, body] of repoFiles(starterSetup())) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), body); }
  return dir;
}

describe('practice in a dev box', () => {
  it('is played in the box, not at the door: the door neither lists nor plays it, and tells the box the match\'s rules', async () => {
    const door = new TurnDoor(), slot = door.slot();
    slot.repo = repo();
    slot.open(new ToolExecutor(new Library(), undefined, { rules: { tickCap: 700 } }), 10);
    expect(slot.defs().map((d) => d.name)).not.toContain('simulate_match');
    const r = await slot.call('simulate_match', { commit: C1, ticks: 30 });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/`orewar simulate_match` plays it in your dev box/);
    expect(slot.practiceRules).toEqual({ tickCap: 700 });
    const server = http.createServer(door.handler());
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/practice`, { headers: { authorization: `Bearer ${slot.token}` } });
      expect(await res.json()).toEqual({ rules: { tickCap: 700 } });
    } finally { server.close(); }
  });

  it('plays the working tree, uncommitted changes and all, as often as asked, by the rules it is given', async () => {
    const dir = tree();
    const said: string[] = [];
    const out = (t: string) => said.push(t);
    expect(await simulateHere({ ticks: 30, opponent: 'mirror' }, dir, out, { tickCap: 700 })).toBe(0);
    expect(said[0]).toMatch(/^Practice match against mirror, seed 1, starting at site 0, played here from your working tree in [\d.]+ s\.\n/);
    expect(said[0]).toContain('The match ran 30 ticks.');
    // No ration: a second, a third...
    for (let i = 0; i < 3; i++) expect(await simulateHere({ ticks: 10, opponent: 'mirror', seed: i }, dir, out, undefined)).toBe(0);
    expect(said.at(-1)).toContain('(the game could not be asked for this match\'s rules: standard rules)');
    // The rusher with the starter's blueprints, unsaved in the working tree: refused, saying which slot is wrong.
    const m = JSON.parse(readFileSync(join(dir, 'orewar.json'), 'utf8'));
    writeFileSync(join(dir, 'orewar.json'), JSON.stringify({ ...m, base: 'rusher' }));
    expect(await simulateHere({ ticks: 30 }, dir, out, undefined)).toBe(1);
    expect(said.at(-1)).toMatch(/not played: your setup's base program does not fit its blueprints: "rusher" builds by slot number/);
    // A source file missing: said in terms of the working tree, not a commit.
    rmSync(join(dir, m.designs.find((d: { name: string }) => d.name === 'miner').source));
    expect(await simulateHere({ ticks: 30 }, dir, out, undefined)).toBe(1);
    expect(said.at(-1)).toMatch(/^not played: your setup cannot be used: .* is not in your working tree$/);
  });

  it('is an orewar command that needs no game, with its own help', async () => {
    const dir = tree();
    const said: string[] = [];
    expect(await orewar(['simulate_match', '--ticks', '20', '--opponent', 'mirror'], { OREWAR_GAME_URL: 'http://127.0.0.1:9' }, (t) => said.push(t), dir)).toBe(0);
    expect(said.join('\n')).toMatch(/^Practice match against mirror/);
    said.length = 0;
    expect(await orewar(['help', 'simulate_match'], { OREWAR_GAME_URL: 'http://127.0.0.1:9' }, (t) => said.push(t), dir)).toBe(0);
    expect(said[0]).toMatch(/there is no limit on runs/);
    expect(said[0]).not.toMatch(/runs per session|--commit/);
    expect(localSimulateDef().description).not.toContain('At most');
  });

  it('keeps a base design\'s slots through the repository, the library and a prep file', async () => {
    const prep = await prepFromRepo(repo()(C1), 'm');
    expect(prep.designs.find((d) => d.name === 'rusher')!.slots).toEqual(['miner', 'fighter']);
    expect(prep.designs.find((d) => d.name === 'base')!.slots).toBeUndefined();
    const lib = await Library.fromFile(prep);
    expect(lib.designs.get('foreman')!.slots).toEqual(['miner', 'relay', 'raider', 'heavy']);
    expect(lib.toFile('m').designs.find((d) => d.name === 'foreman')!.slots).toEqual(['miner', 'relay', 'raider', 'heavy']);
    const tools = new ToolExecutor(lib);
    // Saved again with no slots it keeps them; [] clears them; a bot has none.
    const src = lib.designs.get('rusher')!.source;
    await tools.call('save_design', { name: 'rusher', kind: 'base', source: src });
    expect(lib.designs.get('rusher')!.slots).toEqual(['miner', 'fighter']);
    await tools.call('save_design', { name: 'rusher', kind: 'base', source: src, slots: [] });
    expect(lib.designs.get('rusher')!.slots).toBeUndefined();
    expect((await tools.call('save_design', { name: 'x', kind: 'bot', parts: lib.designs.get('miner')!.parts, source: lib.designs.get('miner')!.source, slots: ['a'] })).text).toMatch(/only a base program has blueprint slots/);
  });
});
