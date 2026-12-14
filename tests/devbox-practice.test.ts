import { describe, expect, it } from 'vitest';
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

describe('practice in a dev box', () => {
  it('plays the setup as the repository has it at the commit, not the library', async () => {
    const slot = new TurnDoor().slot();
    slot.repo = repo();
    const tools = new ToolExecutor(new Library());   // an empty library: anything played came from the repository
    slot.open(tools, 10);
    const def = slot.defs().find((d) => d.name === 'simulate_match')!;
    expect(def.description).toContain('orewar.json and its source files at commit');
    expect((def.schema as { properties: Record<string, unknown> }).properties.commit).toBeDefined();
    const r = await slot.call('simulate_match', { commit: C1, ticks: 30, opponent: 'mirror' });
    expect(r.text).toMatch(/^Your setup at 111111111111\. Practice match 1 against mirror/);
    // The rusher with the starter's blueprints: refused, saying which slot is wrong, and no run is spent.
    const bad = await slot.call('simulate_match', { commit: C2, ticks: 30, opponent: 'mirror' });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/not played: your setup's base program does not fit its blueprints: "rusher" builds by slot number and expects blueprints 0 miner, 1 fighter: slot 1 should be "fighter", not "relay"/);
    expect((await slot.call('simulate_match', { commit: C1, ticks: 30, opponent: 'mirror' })).text).toContain('Practice match 2 ');
    expect((await slot.call('simulate_match', { ticks: 30 })).text).toMatch(/commit must be a full commit id/);
    expect((await slot.call('simulate_match', { commit: '3'.repeat(40), ticks: 30 })).text).toMatch(/^not played: your setup at 333333333333 cannot be used/);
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
