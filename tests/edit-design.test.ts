import { describe, expect, it } from 'vitest';
import { HARNESS } from '../src/config';
import { Library } from '../src/harness/library';
import { systemPrompt } from '../src/harness/prompt';
import { ToolExecutor } from '../src/harness/tools';
import { BASIC, open, world } from './helpers';

const SRC = `let speed: i32 = 1;
export function tick(): void {
  if (speed > 0) move(N);
  if (speed > 1) move(N);
}`;

async function saved() {
  const lib = new Library();
  const tools = new ToolExecutor(lib);
  await tools.call('save_design', { name: 'w', kind: 'bot', parts: BASIC, source: SRC });
  return { lib, tools };
}

describe('edit_design', () => {
  it('replaces one piece of a saved source, recompiles it, and keeps the parts and the look', async () => {
    const { lib, tools } = await saved();
    lib.setLook('w', { colour: Array.from({ length: 16 }, () => 'PPPPTTTT'), height: Array.from({ length: 16 }, () => '11111111') });
    const before = lib.designs.get('w')!;
    const r = await tools.call('edit_design', { name: 'w', edits: [{ old_string: 'let speed: i32 = 1;', new_string: 'let speed: i32 = 2;' }] });
    expect(r.isError).toBeUndefined();
    expect(r.text).toMatch(/^edited "w" \(1 replacement\) and saved it: cost 75 ore, /);
    const d = lib.designs.get('w')!;
    expect(d.source).toBe(SRC.replace('= 1;', '= 2;'));
    expect(d.parts).toEqual(BASIC);
    expect(d.look).toEqual(before.look);
    expect(d.wasm).not.toEqual(before.wasm);
  });

  it('applies several edits in order and compiles once, so edits that only compile together work', async () => {
    const { lib, tools } = await saved();
    const r = await tools.call('edit_design', { name: 'w', edits: [
      { old_string: 'let speed: i32', new_string: 'let pace: i32' },
      { old_string: 'speed', new_string: 'pace', replace_all: true },
    ] });
    expect(r.text).toMatch(/^edited "w" \(3 replacements\) and saved it/);
    expect(lib.designs.get('w')!.source).toBe(SRC.replaceAll('speed', 'pace'));
  });

  it('edits a base program', async () => {
    const { lib, tools } = await saved();
    await tools.call('save_design', { name: 'hq', kind: 'base', source: 'export function tick(): void { logi(1, 1); }' });
    const r = await tools.call('edit_design', { name: 'hq', edits: [{ old_string: 'logi(1, 1)', new_string: 'logi(1, 2)' }] });
    expect(r.text).toMatch(/^edited "hq" \(1 replacement\) and saved it\./);
    expect(lib.designs.get('hq')!.source).toContain('logi(1, 2)');
  });

  it('leaves the design as it was when the text is missing, is found more than once, or changes nothing', async () => {
    const { lib, tools } = await saved();
    const before = lib.designs.get('w');
    const edit = (e: unknown) => tools.call('edit_design', { name: 'w', edits: [e] });
    expect(await edit({ old_string: 'speed > 5', new_string: 'x' })).toEqual({ isError: true, text: 'not edited. edit 1: old_string was not found in "w". It must match the saved source exactly, spaces and line breaks included; get_design shows the source.' });
    expect((await edit({ old_string: 'move(N)', new_string: 'move(S)' })).text).toBe('not edited. edit 1: old_string is found 2 times in "w" (lines 3, 4). Give more of the text around the one you mean, or set replace_all to change every one.');
    expect((await edit({ old_string: 'move(N)', new_string: 'move(N)' })).text).toBe('not edited. edit 1: old_string and new_string are the same');
    expect((await edit({ old_string: '', new_string: 'x' })).text).toMatch(/^not edited\. edit 1: old_string must be a non-empty string/);
    expect((await edit({ old_string: 'move(N)' })).text).toMatch(/^not edited\. edit 1: .*new_string must be a string/);
    expect((await edit('move')).text).toMatch(/^not edited\. edit 1: /);
    expect((await tools.call('edit_design', { name: 'w', edits: [] })).text).toMatch(/edits must be a list of 1 to \d+ edits/);
    expect((await tools.call('edit_design', { name: 'w', edits: 'x' })).text).toMatch(/edits must be a list/);
    expect((await tools.call('edit_design', { name: 'nope', edits: [{ old_string: 'a', new_string: 'b' }] })).text).toMatch(/^no design named "nope" in your library\. Saved: w$/);
    expect(lib.designs.get('w')).toBe(before);
  });

  it('a later edit that fails undoes the earlier ones', async () => {
    const { lib, tools } = await saved();
    const r = await tools.call('edit_design', { name: 'w', edits: [{ old_string: '= 1;', new_string: '= 2;' }, { old_string: 'nowhere', new_string: 'x' }] });
    expect(r.text).toMatch(/^not edited\. edit 2: old_string was not found/);
    expect(lib.designs.get('w')!.source).toBe(SRC);
  });

  it('keeps the saved version when the edited source does not compile, and shows the errors', async () => {
    const { lib, tools } = await saved();
    const r = await tools.call('edit_design', { name: 'w', edits: [{ old_string: 'move(N);\n  if (speed > 1)', new_string: 'moov(N);\n  if (speed > 1)' }] });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^not saved: "w" is as it was\.\n/);
    expect(r.text).toContain('moov');
    expect(lib.designs.get('w')!.source).toBe(SRC);
  });

  it('refuses an edit that makes the source too long', async () => {
    const { lib, tools } = await saved();
    const r = await tools.call('edit_design', { name: 'w', edits: [{ old_string: '= 1;', new_string: `= 1; //${'x'.repeat(HARNESS.sourceChars)}` }] });
    expect(r.text).toMatch(/^not saved: .*source is limited to/s);
    expect(lib.designs.get('w')!.source).toBe(SRC);
  });

  it('in a match, new builds get the edited version and the base is said to hold the old blueprint', async () => {
    const m = world(open(30, 12), { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] });
    const lib = new Library();
    const tools = new ToolExecutor(lib, { match: m, faction: 0 });
    await tools.call('save_design', { name: 'w', kind: 'bot', parts: BASIC, source: SRC });
    await tools.call('save_design', { name: 'hq', kind: 'base', source: 'export function tick(): void {}' });
    await tools.call('set_base_program', { design: 'hq', blueprints: ['w'] });
    await tools.call('queue_build', { design: 'w' });
    const r = await tools.call('edit_design', { name: 'w', edits: [{ old_string: '= 1;', new_string: '= 2;' }] });
    expect(r.text).toContain('Bots already built keep the old version until reflashed.');
    expect(r.text).toContain('call set_base_program again');
    await tools.call('queue_build', { design: 'w' });
    const q = m.state.factions[0].queue;
    expect(q[0].designId).not.toBe(q[1].designId);
    expect(m.designs[q[1].designId].source).toContain('= 2;');
  });

  it('is offered in prep and in a match, and named in the rules', async () => {
    const lib = new Library();
    expect(new ToolExecutor(lib).defs().map((d) => d.name)).toContain('edit_design');
    expect(new ToolExecutor(lib, { match: world(open(12, 12)), faction: 0 }).defs().map((d) => d.name)).toContain('edit_design');
    const text = systemPrompt({ mode: 'prep', budgets: HARNESS });
    expect(text).toMatch(/Tools: save_design, edit_design, /);
    expect(text).toContain('edit_design changes part of a saved source');
  });
});
