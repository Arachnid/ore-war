import { describe, expect, it } from 'vitest';
import { HARNESS, designCost } from '../src/config';
import { Library } from '../src/harness/library';
import { systemPrompt } from '../src/harness/prompt';
import { ToolExecutor } from '../src/harness/tools';
import { BASIC, IDLE, open, world } from './helpers';

async function saved() {
  const lib = new Library();
  const tools = new ToolExecutor(lib);
  await tools.call('save_design', { name: 'w', kind: 'bot', parts: BASIC, source: IDLE });
  return { lib, tools };
}

describe('set_parts', () => {
  it('changes only the part levels named, keeps the program as compiled, and gives the new cost', async () => {
    const { lib, tools } = await saved();
    const before = lib.designs.get('w')!;
    const r = await tools.call('set_parts', { design: 'w', parts: { cargo: 2, weapon: 1 } });
    expect(r.isError).toBeUndefined();
    const parts = { ...BASIC, cargo: 2, weapon: 1 };
    expect(r.text).toMatch(new RegExp(`^parts of "w" changed \\(weapon 0 to 1, cargo 1 to 2\\): cost ${designCost(parts)} ore \\(was 75\\), .*weapon range \\d+ damage \\d+\\. Power: plant \\d+ W\\..* Bots already built keep the parts they were built with\\.$`));
    const d = lib.designs.get('w')!;
    expect(d.parts).toEqual(parts);
    expect(d.cost).toBe(designCost(parts));
    expect(d.source).toBe(IDLE);
    expect(d.wasm).toBe(before.wasm);
    expect(d).not.toBe(before); // a new version, so a match registers it again
  });

  it('takes a full parts list too, and says when nothing changes', async () => {
    const { lib, tools } = await saved();
    expect((await tools.call('set_parts', { design: 'w', parts: { ...BASIC, drive: 2 } })).text).toMatch(/^parts of "w" changed \(drive 1 to 2\)/);
    const now = lib.designs.get('w');
    expect((await tools.call('set_parts', { design: 'w', parts: { drive: 2 } })).text).toBe('"w" already has those parts: nothing changed.');
    expect(lib.designs.get('w')).toBe(now);
  });

  it('refuses unknown designs, base programs, unknown parts and levels out of range, changing nothing', async () => {
    const { lib, tools } = await saved();
    await tools.call('save_design', { name: 'hq', kind: 'base', source: IDLE });
    const before = lib.designs.get('w');
    expect((await tools.call('set_parts', { design: 'nope', parts: { cargo: 2 } })).text).toMatch(/^no design named "nope"/);
    expect((await tools.call('set_parts', { design: 'hq', parts: { cargo: 2 } })).text).toBe('"hq" is a base program, which has no parts');
    expect((await tools.call('set_parts', { design: 'w', parts: { wings: 2 } })).text).toMatch(/^unknown part "wings"\. Parts: drive, /);
    expect((await tools.call('set_parts', { design: 'w', parts: { cargo: 99 } })).isError).toBe(true);
    expect((await tools.call('set_parts', { design: 'w', parts: { drive: 0 } })).isError).toBe(true);
    expect((await tools.call('set_parts', { design: 'w', parts: [] })).text).toMatch(/parts must be an object/);
    expect((await tools.call('set_parts', { design: 'w', parts: {} })).text).toMatch(/parts must be an object/);
    expect(lib.designs.get('w')).toBe(before);
  });

  it('a look loses its turret with the weapon, and the answer says how it was repaired', async () => {
    const { lib, tools } = await saved();
    await tools.call('set_parts', { design: 'w', parts: { weapon: 1 } });
    const row = (s: string, n: number) => Array.from({ length: n }, () => s);
    lib.setLook('w', { colour: row('PPPPTTTT', 16), height: row('11111111', 16), turret: { colour: row('LL', 4), height: row('11', 4), pivot_row: 2, mount_row: 8 } });
    expect(lib.designs.get('w')!.look!.turret).toBeDefined();
    const r = await tools.call('set_parts', { design: 'w', parts: { weapon: 0 } });
    expect(r.text).toContain('Its look was repaired: ');
    expect(lib.designs.get('w')!.look!.turret).toBeUndefined();
  });

  it('in a match, new builds get the new parts and the base is said to hold the old blueprint', async () => {
    const m = world(open(30, 12), { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] });
    const lib = new Library();
    const tools = new ToolExecutor(lib, { match: m, faction: 0 });
    await tools.call('save_design', { name: 'w', kind: 'bot', parts: BASIC, source: IDLE });
    await tools.call('save_design', { name: 'hq', kind: 'base', source: IDLE });
    await tools.call('set_base_program', { design: 'hq', blueprints: ['w'] });
    await tools.call('queue_build', { design: 'w' });
    const r = await tools.call('set_parts', { design: 'w', parts: { cargo: 2 } });
    expect(r.text).toContain('call set_base_program again');
    await tools.call('queue_build', { design: 'w' });
    const q = m.state.factions[0].queue;
    expect(m.designs[q[0].designId].parts!.cargo).toBe(1);
    expect(m.designs[q[1].designId].parts!.cargo).toBe(2);
  });

  it('is offered in prep and in a match, and named in the rules', async () => {
    const lib = new Library();
    expect(new ToolExecutor(lib).defs().map((d) => d.name)).toContain('set_parts');
    expect(new ToolExecutor(lib, { match: world(open(12, 12)), faction: 0 }).defs().map((d) => d.name)).toContain('set_parts');
    const text = systemPrompt({ mode: 'prep', budgets: HARNESS });
    expect(text).toMatch(/Tools: save_design, edit_design, set_parts, /);
    expect(text).toContain('set_parts changes part levels');
  });
});
