import { describe, expect, it } from 'vitest';
import { HARNESS } from '../src/config';
import { Library } from '../src/harness/library';
import { systemPrompt } from '../src/harness/prompt';
import { ToolExecutor } from '../src/harness/tools';
import { BASIC, IDLE, open, world } from './helpers';

const NO_NEED = 'no need to call set_base_program again';
const V2 = 'export function tick(): void { logi(1, 2); }';

async function prep() {
  const lib = new Library();
  const tools = new ToolExecutor(lib);
  await tools.call('save_design', { name: 'w', kind: 'bot', parts: BASIC, source: IDLE });
  await tools.call('save_design', { name: 'spare', kind: 'bot', parts: BASIC, source: IDLE });
  await tools.call('save_design', { name: 'hq', kind: 'base', source: IDLE });
  await tools.call('set_base_program', { design: 'hq', blueprints: ['w'] });
  return { lib, tools };
}

describe('in prep the starting setup follows design names', () => {
  it('the prep rules say a re-saved design needs no second set_base_program, and the match rules do not', () => {
    const p = systemPrompt({ mode: 'prep', budgets: HARNESS });
    expect(p).toContain('Your starting setup is held by name');
    expect(p).toContain(NO_NEED);
    const m = systemPrompt({ mode: 'match', budgets: HARNESS, map: { name: 'm', width: 12, height: 12, rows: open(12, 12), deposits: [], sites: [{ x: 1, y: 1 }, { x: 10, y: 10 }] }, faction: 0, names: ['a', 'b'], site: 0 });
    expect(m).not.toContain('Your starting setup is held by name');
    expect(m).toContain('until you call set_base_program again');
  });

  it('saving, editing or re-parting a blueprint in prep says the setup already uses the new version', async () => {
    const { tools } = await prep();
    expect((await tools.call('save_design', { name: 'w', kind: 'bot', parts: BASIC, source: V2 })).text).toContain(`"w" is one of your starting blueprints, which are held by name: ${NO_NEED}.`);
    expect((await tools.call('edit_design', { name: 'w', edits: [{ old_string: '2', new_string: '3' }] })).text).toContain(NO_NEED);
    expect((await tools.call('set_parts', { design: 'w', parts: { cargo: 2 } })).text).toContain(NO_NEED);
    expect((await tools.call('save_design', { name: 'spare', kind: 'bot', parts: BASIC, source: V2 })).text).not.toContain('set_base_program');
  });

  it('saving or editing the starting base program in prep says so too; another base program is still to be installed', async () => {
    const { tools } = await prep();
    expect((await tools.call('save_design', { name: 'hq', kind: 'base', source: V2 })).text.split('\nCheck')[0]).toBe(`saved base program "hq". It is your base's starting program, which is held by name: ${NO_NEED}.`);
    expect((await tools.call('edit_design', { name: 'hq', edits: [{ old_string: '2', new_string: '3' }] })).text.split('\nCheck')[0]).toBe(`edited "hq" (1 replacement) and saved it. It is your base's starting program, which is held by name: ${NO_NEED}.`);
    expect((await tools.call('save_design', { name: 'hq2', kind: 'base', source: IDLE })).text.split('\nCheck')[0]).toBe('saved base program "hq2". Install it with set_base_program.');
  });

  it('a practice match plays the version saved last, with no second set_base_program', async () => {
    const { lib, tools } = await prep();
    await tools.call('save_design', { name: 'hq', kind: 'base', source: 'let n: i32 = 0;\nexport function tick(): void { if (n++ == 0) buildBot(0); }' });
    await tools.call('set_parts', { design: 'w', parts: { cargo: 2 } });
    const r = await tools.call('simulate_match', { opponent: 'mirror', ticks: 200 });
    expect(r.isError).toBeUndefined();
    expect(r.text).toMatch(/built[^\n]*w/);
    expect(lib.baseProgram).toBe('hq');
  });

  it('in a match a re-saved base program has to be installed again, and the tools say so', async () => {
    const lib = new Library();
    const tools = new ToolExecutor(lib, { match: world(open(30, 12), { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] }), faction: 0 });
    await tools.call('save_design', { name: 'hq', kind: 'base', source: IDLE });
    await tools.call('set_base_program', { design: 'hq' });
    const r = await tools.call('save_design', { name: 'hq', kind: 'base', source: V2 });
    expect(r.text.split('\nCheck')[0]).toBe('saved base program "hq". Your base still runs the old version: call set_base_program again to run this one.');
    expect(tools.defs().find((d) => d.name === 'set_base_program')!.description).toContain('In a match the base holds each design as it was saved when given');
  });

  it('in a dev box outside a match, the answers say a match starts from orewar.json, not from this library', async () => {
    const lib = new Library();
    const tools = new ToolExecutor(lib, undefined, { repo: true });
    await tools.call('save_design', { name: 'w', kind: 'bot', parts: BASIC, source: IDLE });
    await tools.call('save_design', { name: 'hq', kind: 'base', source: IDLE });
    // As orewar.json had them when the turn began (Library.fromFile).
    lib.baseProgram = 'hq'; lib.blueprints = ['w'];
    const manifest = 'a match starts from the "base" and "blueprints" that orewar.json names at the head of your match branch';
    const listed = (await tools.call('list_designs', {})).text;
    expect(listed).toContain('base program in orewar.json as this turn began: hq');
    expect(listed).toContain(manifest);
    expect(listed).not.toContain('at match start');
    const saved = (await tools.call('save_design', { name: 'hq', kind: 'base', source: V2 })).text;
    expect(saved).toContain(`It is your base program in orewar.json as this turn began; ${manifest}.`);
    expect(saved).not.toContain(NO_NEED);
    expect((await tools.call('save_design', { name: 'w', kind: 'bot', parts: BASIC, source: V2 })).text).toContain(`"w" was one of your blueprints in orewar.json as this turn began; ${manifest}.`);
    // set_base_program chooses nothing here: it says where the choice is made, and changes nothing.
    await tools.call('save_design', { name: 'hq2', kind: 'base', source: IDLE });
    const set = await tools.call('set_base_program', { design: 'hq2', blueprints: [] });
    expect(set.isError).toBeUndefined();
    expect(set.text).toBe(`nothing set: "hq2" with those blueprints would be accepted, but ${manifest}. Set them there, commit and push.`);
    expect(lib.baseProgram).toBe('hq');
    expect(lib.blueprints).toEqual(['w']);
    expect((await tools.call('set_base_program', { design: 'nope' })).isError).toBe(true);
  });
});
