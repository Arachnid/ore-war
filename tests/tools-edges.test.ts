import { describe, expect, it } from 'vitest';
import { HARNESS, RULES } from '../src/config';
import { Library } from '../src/harness/library';
import { ToolExecutor } from '../src/harness/tools';
import { addDesign, BASIC, IDLE, open, world } from './helpers';

async function linked() {
  const m = world(open(30, 12), { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] });
  const lib = await Library.withExamples();
  return { m, lib, tools: new ToolExecutor(lib, { match: m, faction: 0 }) };
}

describe('tools: library and notes', () => {
  it('list_designs shows designs, their costs, the base program and saved tests', async () => {
    const lib = new Library();
    const tools = new ToolExecutor(lib);
    expect((await tools.call('list_designs', {})).text).toBe('\nbase program at match start: none\nblueprints: none\ntests: none');
    await tools.call('save_design', { name: 'w', kind: 'bot', parts: BASIC, source: IDLE });
    await tools.call('save_design', { name: 'h', kind: 'base', source: IDLE });
    await tools.call('set_base_program', { design: 'h' });
    lib.tests.set('t', 'x');
    const t = (await tools.call('list_designs', {})).text;
    expect(t).toMatch(/^w \(bot, 75 ore, parts \{/);
    expect(t).toContain('h (base)');
    expect(t).toContain('base program at match start: h');
    expect(t).toContain('tests: t');
  });

  it('get_design shows a saved test, says when nothing has that name, and checks from_line', async () => {
    const lib = new Library();
    lib.tests.set('t1', 'line one\nline two');
    const tools = new ToolExecutor(lib);
    expect((await tools.call('get_design', { name: 't1' })).text).toBe('test "t1"\n\nline one\nline two');
    expect(await tools.call('get_design', { name: 'nope' })).toEqual({ isError: true, text: 'nothing saved under "nope"' });
    expect((await tools.call('get_design', { name: 't1', from_line: 0 })).text).toMatch(/from_line must be/);
    expect((await tools.call('get_design', { name: 't1', from_line: 1.5 })).text).toMatch(/from_line must be/);
    expect((await tools.call('get_design', { name: 't1', from_line: 3 })).text).toBe('the source has only 2 lines');
    expect((await tools.call('get_design', { name: 't1', from_line: 2 })).text).toBe('test "t1"\n\nline two\n… lines 2-2 of 2. That is the end.');
  });

  it('get_design cuts a single line too long to show', async () => {
    const lib = new Library();
    lib.tests.set('wide', 'x'.repeat(HARNESS.toolResultChars * 2));
    const r = await new ToolExecutor(lib).call('get_design', { name: 'wide' });
    expect(r.text).toMatch(/line 1 is too long to show in full/);
    expect(r.text.length).toBeLessThanOrEqual(HARNESS.toolResultChars + 20);
  });

  it('write_notes saves notes and says when it had to cut them', async () => {
    const lib = new Library();
    const tools = new ToolExecutor(lib);
    expect((await tools.call('write_notes', { text: 'plan A' })).text).toBe('notes saved');
    expect(lib.notes).toBe('plan A');
    expect((await tools.call('write_notes', { text: 'z'.repeat(HARNESS.notesChars + 1) })).text).toMatch(/cut to/);
    expect(lib.notes.length).toBe(HARNESS.notesChars);
    expect((await tools.call('write_notes', { text: 5 })).isError).toBe(true);
  });

  it('run_test checks its arguments and reports a test that does not compile without saving it', async () => {
    const lib = new Library();
    const tools = new ToolExecutor(lib);
    expect((await tools.call('run_test', { name: 1, source: 'x' })).text).toBe('name and source must be strings');
    expect((await tools.call('run_test', { name: 'big', source: 'x'.repeat(HARNESS.sourceChars + 1) })).text).toMatch(/limited/);
    const bad = await tools.call('run_test', { name: 'bad', source: 'export function run(): void { nosuch(); }' });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/^test did not run\./);
    expect(lib.tests.has('bad')).toBe(false);
  });

  it('every call is logged, and an overlong result is cut', async () => {
    const lib = new Library();
    const tools = new ToolExecutor(lib);
    await tools.call('nosuch', {});
    await tools.call('end_turn', {});
    expect(tools.ended).toBe(true);
    expect(tools.log.map((l) => [l.name, !!l.isError])).toEqual([['nosuch', true], ['end_turn', false]]);
    tools.beginWake();
    expect([tools.ended, tools.log.length]).toEqual([false, 0]);
    for (let i = 0; i < 20; i++) await tools.call('save_design', { name: `long_name_number_${i}`, kind: 'bot', parts: BASIC, source: IDLE });
    for (let i = 0; i < 200; i++) lib.tests.set(`test_with_a_long_name_${i}`.padEnd(40, '_'), 'x');
    const r = await tools.call('list_designs', {});
    expect(r.text.endsWith('\n… (cut off)')).toBe(true);
    expect(r.text.length).toBe(HARNESS.toolResultChars + '\n… (cut off)'.length);
  });
});

describe('tools: match commands', () => {
  it('cancel_build removes a queued build and refuses a bad index', async () => {
    const { m, tools } = await linked();
    await tools.call('queue_build', { design: 'miner', count: 2 });
    expect((await tools.call('cancel_build', { index: 1.5 })).text).toBe('index must be a whole number');
    expect(await tools.call('cancel_build', { index: 9 })).toEqual({ isError: true, text: 'no build at position 9' });
    expect((await tools.call('cancel_build', { index: 1 })).text).toBe('cancelled');
    expect(m.state.factions[0].queue).toHaveLength(1);
  });

  it('firmware must be a bot design, and a message valid bytes', async () => {
    const { tools } = await linked();
    expect((await tools.call('queue_build', { design: 'miner', firmware: 'base' })).text).toMatch(/base design/);
    expect((await tools.call('queue_build', { design: 'miner', firmware: 'relay', message: [256] })).text).toMatch(/message must be/);
    expect(tools.commands).toEqual([]);
  });

  it('reflash, touch_send and scrap check their unit and byte arguments', async () => {
    const { m, tools } = await linked();
    const d = await addDesign(m, 0, IDLE);
    const bot = m.spawn(0, d, 3, 3);
    expect((await tools.call('reflash', { unit: 'x', design: 'miner' })).text).toBe('unit must be a unit id');
    expect((await tools.call('reflash', { unit: bot.id, design: 'ghost' })).text).toMatch(/no design named/);
    expect((await tools.call('reflash', { unit: bot.id, design: 'miner', message: 'abc' })).text).toMatch(/message must be an array/);
    expect((await tools.call('reflash', { unit: bot.id, design: 'miner', firmware: 'base' })).text).toMatch(/base design/);
    expect((await tools.call('touch_send', { unit: 1.2, data: [] })).text).toBe('unit must be a unit id');
    expect((await tools.call('touch_send', { unit: bot.id, data: Array(257).fill(0) })).text).toMatch(/data must be an array of at most 256/);
    expect((await tools.call('touch_send', { unit: 9999, data: [] })).text).toMatch(/not one of your bots/);
    expect((await tools.call('scrap', { unit: 'x' })).text).toBe('unit must be a unit id');
    expect((await tools.call('scrap', { unit: m.state.factions[0].baseId })).text).toMatch(/not one of your bots/);
    expect(tools.commands).toEqual([]);
    const T = m.state.tick;
    expect((await tools.call('touch_send', { unit: bot.id, data: [] })).text).toBe(`your base will hand unit ${bot.id} these 0 bytes the next time its program runs: tick ${T}, the next tick played`);
    // To a bot waiting out a reflash, the tick its new program first runs (tests/api-wording.test.ts checks the sim).
    expect((await tools.call('reflash', { unit: bot.id, design: 'miner' })).isError).toBeFalsy();
    expect((await tools.call('touch_send', { unit: bot.id, data: [1] })).text).toBe(`your base will hand unit ${bot.id} these 1 bytes the next time its program runs: tick ${T + RULES.reflashTicks}, when its reflash is done`);
  });

  it('set_base_program during a match refuses unknown or bot designs and installs base designs', async () => {
    const { lib, tools } = await linked();
    expect((await tools.call('set_base_program', { design: 'miner' })).isError).toBe(true);
    expect((await tools.call('set_base_program', { design: 7 })).text).toBe('design must be the name of a saved design');
    lib.baseProgram = null;
    expect((await tools.call('set_base_program', { design: 'base' })).text).toBe('base program is now "base". Blueprints: 0 miner, 1 relay, 2 raider, 3 heavy, 4 fighter');
    expect(lib.baseProgram).toBe('base');
    expect(tools.commands.map((c) => c.t)).toEqual(['baseProgram']);
  });

  it('radio_log filters by tick and channel, limits rows, and checks its arguments', async () => {
    const { m, tools } = await linked();
    const heard = m.state.factions[0].heard;
    for (let t = 0; t < 10; t++) heard.push({ tick: t, ch: t % 2, word: t === 9 ? -1 : t, bearing: 3, strength: 7 });
    const all = (await tools.call('radio_log', {})).text;
    expect(all.split('\n')[0]).toBe('10 word(s) match; showing 10');
    expect(all).toMatch(/^9 1 0xffffffff 3$/m);
    const odd = (await tools.call('radio_log', { channel: 1, since: 4 })).text;
    expect(odd.split('\n')[0]).toBe('3 word(s) match; showing 3');
    expect(odd.split('\n').slice(2).map((l) => l.split(' ')[0])).toEqual(['5', '7', '9']);
    const last = (await tools.call('radio_log', { limit: 2 })).text.split('\n');
    expect(last[0]).toBe('10 word(s) match; showing 2');
    expect(last.slice(2).map((l) => l.split(' ')[0])).toEqual(['8', '9']);
    expect((await tools.call('radio_log', { limit: 0 })).text.split('\n')[0]).toBe('10 word(s) match; showing 1');
    expect((await tools.call('radio_log', { since: 'x' })).text).toBe('since must be a whole number');
  });

  it('read_map checks its arguments and refuses a corner outside the map', async () => {
    const { tools } = await linked();
    expect((await tools.call('read_map', { width: 2.5 })).text).toBe('width must be a whole number');
    expect((await tools.call('read_map', { x: 30, y: 0 })).text).toBe('(30,0) is outside the map, which is 30 by 12');
    expect((await tools.call('read_map', { x: -1 })).isError).toBe(true);
    const r = (await tools.call('read_map', { x: 0, y: 0, width: 3, height: 2 })).text.split('\n');
    expect(r.slice(1)).toHaveLength(2);
    expect(r[1]).toMatch(/^ {2}0 .{3}$/);
  });

  it('read_map with nothing known says so', async () => {
    const m = world(open(30, 12), { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] });
    const tools = new ToolExecutor(new Library(), { match: m, faction: 0 });
    m.knownTo(0).fill(0);
    expect((await tools.call('read_map', {})).text).toBe('Nothing of the map is known yet.');
  });

  it('read_memory and read_capture check offset and length', async () => {
    const { m, tools } = await linked();
    const d = await addDesign(m, 0, IDLE);
    const bot = m.spawn(0, d, 3, 3);
    expect((await tools.call('read_memory', { unit: bot.id, length: 0 })).text).toMatch(/offset and length must be whole numbers/);
    expect((await tools.call('read_memory', { unit: bot.id, offset: -1 })).isError).toBe(true);
    const end = await tools.call('read_memory', { unit: bot.id, offset: 65530, length: 100 });
    expect(end.text).toMatch(/bytes 65530\.\.65535 of 65536/);
    const memory = new Uint8Array(64);
    m.state.factions[0].captures.push({ id: 5, fromFaction: 1, designId: d, partsDesign: d, firmware: d, memory, globals: [], tick: 1 });
    expect((await tools.call('read_capture', { id: 5, offset: 1.5 })).text).toMatch(/offset and length/);
    const cap = (await tools.call('read_capture', { id: 5 })).text;
    expect(cap).toMatch(/--- variables \(module level\) ---\nnone/);
  });

  it('read_capture notes each enemy wreck read once per wake-up, for spectators, and not a failed read or an own wreck', async () => {
    const { m, tools } = await linked();
    const d = await addDesign(m, 1, IDLE), name = m.designs[d].name;
    const cap = (id: number, fromFaction: number) => m.state.factions[0].captures.push({ id, fromFaction, designId: d, partsDesign: d, firmware: d, memory: new Uint8Array(8), globals: [], tick: 1 });
    cap(5, 1); cap(6, 0);
    await tools.call('read_capture', { id: 5, offset: -1 }); // refused
    expect(tools.studied).toEqual([]);
    await tools.call('read_capture', { id: 5 });
    await tools.call('read_capture', { id: 5, offset: 4 });
    await tools.call('read_capture', { id: 6 }); // its own
    expect(tools.studied).toEqual([{ id: 5, from: 1, design: name }]);
    tools.beginWake();
    expect(tools.studied).toEqual([]);
  });

  it('read_capture shows at most 60 variables and says how many more there were', async () => {
    const { m, tools } = await linked();
    const d = await addDesign(m, 1, IDLE);
    const globals = Array.from({ length: 65 }, (_x, i) => [`v${i}`, String(i)] as [string, string]);
    m.state.factions[0].captures.push({ id: 9, fromFaction: 1, designId: d, partsDesign: d, firmware: d, memory: new Uint8Array(8), globals, tick: 1 });
    const t = (await tools.call('read_capture', { id: 9, length: 8 })).text;
    expect(t).toContain('v59 = 59');
    expect(t).not.toContain('v60 = 60');
    expect(t).toContain('… and 5 more');
  });

  it('send_dm refuses an empty message and a faction that does not exist', async () => {
    const { tools } = await linked();
    expect((await tools.call('send_dm', { to: 1, text: '' })).text).toBe('text must be a non-empty string');
    expect((await tools.call('send_dm', { to: 'f1', text: 'hi' })).text).toBe('message to f1 will arrive at their next wake-up');
    expect((await tools.call('send_dm', { to: 'nobody', text: 'hi' })).text).toMatch(/^no such faction\. Factions: 0 f0, 1 f1/);
    expect((await tools.call('send_dm', { to: 1.5, text: 'hi' })).text).toMatch(/no such faction/);
    expect(tools.dms).toEqual([{ to: 1, text: 'hi' }]);
  });
});
