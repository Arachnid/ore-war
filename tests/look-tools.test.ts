import { PNG } from 'pngjs';
import { afterEach, describe, expect, it } from 'vitest';
import { HARNESS } from '../src/config';
import { LlmAgent } from '../src/harness/agent';
import type { CompleteRequest, Completion, ModelAdapter } from '../src/harness/adapters/types';
import { Library, type PrepFile } from '../src/harness/library';
import { systemPrompt } from '../src/harness/prompt';
import { ToolExecutor } from '../src/harness/tools';
import { defaultLook, defaultTurret } from '../src/look/defaults';
import { repairLook } from '../src/look/repair';
import { DEFAULT_LIVERY } from '../src/look/types';
import { BASIC, IDLE, open, world } from './helpers';
import { PLAIN, hull, isValid } from './look-helpers';

const GUN = { ...BASIC, weapon: 1, cargo: 0 };
const BASE_LOOK = () => hull({ 10: ['......PPPPTT', '000000222244'], 11: ['......PPPPTT', '000000222244'] }, 24, 12);
const prep = () => { const lib = new Library(); return { lib, tools: new ToolExecutor(lib) }; };
const save = (tools: ToolExecutor, extra: Record<string, unknown> = {}) => tools.call('save_design', { name: 'w', kind: 'bot', parts: BASIC, source: IDLE, ...extra });
afterEach(() => { HARNESS.look.preview = true; });

describe('save_design with a look', () => {
  it('stores a valid look and returns a picture of it', async () => {
    const { lib, tools } = prep();
    const r = await save(tools, { look: PLAIN() });
    expect(r.isError).toBeUndefined();
    expect(r.text).toContain('Look saved.');
    expect(r.text).not.toContain('repaired');
    expect(r.text).toContain('Team colour shown: blue, a stand-in until a match assigns yours');
    expect(lib.designs.get('w')!.look).toEqual(PLAIN());
    const png = PNG.sync.read(Buffer.from(r.png!));
    expect(png.width).toBeGreaterThan(200);
  });
  it('saves the design whatever the look, and says what it repaired', async () => {
    const { lib, tools } = prep();
    const r = await save(tools, { look: { colour: ['PPPPPPPPPP', 'xx'], height: ['99'] } });
    expect(r.isError).toBeUndefined();
    expect(r.text).toMatch(/Look saved\. It was repaired where it did not fit the format:\n- hull: /);
    expect(isValid(lib.designs.get('w')!.look!, 'bot')).toBe(true);
    const junk = await save(tools, { look: 'a red tank please' });
    expect(junk.isError).toBeUndefined();
    expect(junk.text).toContain('- look: it must be an object with colour and height grids; the default look is used');
    expect(lib.designs.get('w')!.look).toBeNull();
    expect(lib.lookOf('w')).toEqual(defaultLook(BASIC));
  });
  it('keeps the look when a design is saved again without one, and clears it with null', async () => {
    const { lib, tools } = prep();
    await save(tools, { look: PLAIN() });
    const again = await save(tools, { source: IDLE + '\n// fixed' });
    expect(again.text).not.toContain('Look');
    expect(again.png).toBeUndefined();
    expect(lib.designs.get('w')!.look).toEqual(PLAIN());
    await save(tools, { look: null });
    expect(lib.designs.get('w')!.look).toBeNull();
  });
  it('gives a kept look a turret when the design gains a weapon, and takes it away again', async () => {
    const { lib, tools } = prep();
    await save(tools, { look: PLAIN() });
    const armed = await save(tools, { parts: GUN });
    expect(lib.designs.get('w')!.look!.turret).toEqual(defaultTurret());
    expect(armed.text).toContain('Its look was repaired: turret: none given; the standard turret is used.');
    await save(tools, { parts: BASIC });
    expect(lib.designs.get('w')!.look!.turret).toBeUndefined();
  });
  it('tells a base program it has no look', async () => {
    const { lib, tools } = prep();
    const r = await tools.call('save_design', { name: 'hq', kind: 'base', source: IDLE, look: PLAIN() });
    expect(r.text.split('\nCheck')[0]).toBe('saved base program "hq". Install it with set_base_program. look: a base program has none; set the look of your base with set_livery.');
    expect(lib.designs.get('hq')!.look).toBeNull();
  });
  it('returns no picture when previews are off', async () => {
    HARNESS.look.preview = false;
    const { tools } = prep();
    const r = await save(tools, { look: PLAIN() });
    expect(r.png).toBeUndefined();
    expect(r.text).toMatch(/Look saved\.\nsaved "w"\.$/);
  });
  it('shows the faction\'s own team colour in a match', async () => {
    const lib = new Library(), m = world(open(30, 12), { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] });
    const r = await save(new ToolExecutor(lib, { match: m, faction: 0 }), { look: PLAIN() });
    expect(r.text).toMatch(/Team colour shown: red\.\n/);
    // The result comes last, in one line, for an agent that reads only the end.
    expect(r.text.split('\n').at(-1)).toBe('saved "w": builds queued from now on use it; bots already built or queued keep their version.');
  });
});

describe('set_look', () => {
  it('changes the look alone, as a new version of the design', async () => {
    const { lib, tools } = prep();
    await save(tools);
    const before = lib.designs.get('w')!;
    const r = await tools.call('set_look', { design: 'w', look: PLAIN() });
    const after = lib.designs.get('w')!;
    expect(r.text).toMatch(/^look of "w" saved\./);
    expect(r.png).toBeDefined();
    expect(after).not.toBe(before);
    expect(after.wasm).toBe(before.wasm);
    expect([after.source, after.cost, after.parts]).toEqual([before.source, before.cost, before.parts]);
    expect(after.look).toEqual(PLAIN());
    expect((await tools.call('set_look', { design: 'w', look: null })).text).toBe('"w" is back to the default look.');
    expect(lib.designs.get('w')!.look).toBeNull();
  });
  it('refuses a design that is not there, or is a base program', async () => {
    const { tools } = prep();
    await tools.call('save_design', { name: 'hq', kind: 'base', source: IDLE });
    expect((await tools.call('set_look', { design: 'nope', look: PLAIN() })).text).toBe('no design named "nope" in your library. Saved: hq');
    expect((await tools.call('set_look', { design: 7, look: PLAIN() })).isError).toBe(true);
    expect((await tools.call('set_look', { design: 'hq', look: PLAIN() })).text).toBe('"hq" is a base program, which has no look; set the look of your base with set_livery');
    expect((await tools.call('set_look', { design: 'hq' })).text).toBe('missing argument "look". set_look takes design (required), look (required)');
  });
});

describe('set_livery', () => {
  it('sets what it is given and keeps the rest', async () => {
    const { lib, tools } = prep();
    expect(lib.livery).toEqual(DEFAULT_LIVERY);
    expect((await tools.call('set_livery', { primary: '#AA3300' })).text).toBe(`livery: primary #aa3300, accent ${DEFAULT_LIVERY.accent}; base look: the default.`);
    await tools.call('set_livery', { accent: '#00ff88' });
    expect(lib.livery).toEqual({ primary: '#aa3300', accent: '#00ff88' });
    const bad = await tools.call('set_livery', { primary: 'crimson' });
    expect(bad.isError).toBeUndefined();
    expect(bad.text).toContain('Not everything fitted:\n- livery: primary must be a colour like "#c8372d"; unchanged');
    expect(lib.livery.primary).toBe('#aa3300');
  });
  it('sets the base look, shows it, and keeps it when a later one is unusable', async () => {
    const { lib, tools } = prep();
    const r = await tools.call('set_livery', { base: BASE_LOOK() });
    expect(r.text).toMatch(/base look: your own\./);
    expect(r.png).toBeDefined();
    expect(lib.baseLook).toEqual(BASE_LOOK());
    expect(lib.baseLookOrDefault()).toEqual(BASE_LOOK());
    const bad = await tools.call('set_livery', { base: { colour: 3 } });
    expect(bad.text).toContain('- look: it has no colour grid; your base look is unchanged');
    expect(lib.baseLook).toEqual(BASE_LOOK());
    await tools.call('set_livery', { base: null });
    expect(lib.baseLook).toBeNull();
    expect(lib.baseLookOrDefault()).toEqual(defaultLook(null));
  });
});

describe('looks in the prep file', () => {
  it('round-trips looks, livery and the base look', async () => {
    const { lib, tools } = prep();
    await save(tools, { look: PLAIN() });
    await tools.call('save_design', { name: 'plain', kind: 'bot', parts: BASIC, source: IDLE });
    await tools.call('set_livery', { primary: '#aa3300', base: BASE_LOOK() });
    const file = JSON.parse(JSON.stringify(lib.toFile('m'))) as PrepFile;
    expect(file.designs.map((d) => 'look' in d)).toEqual([true, false]);
    const back = await Library.fromFile(file);
    expect(back.designs.get('w')!.look).toEqual(PLAIN());
    expect(back.designs.get('plain')!.look).toBeNull();
    expect(back.livery).toEqual({ primary: '#aa3300', accent: DEFAULT_LIVERY.accent });
    expect(back.baseLook).toEqual(BASE_LOOK());
    expect(back.toFile('m')).toEqual(file);
  });
  it('loads a file from before looks, and writes it back without them', async () => {
    const old: PrepFile = { version: 1, model: 'm', notes: '', baseProgram: null, designs: [{ name: 'w', kind: 'bot', parts: BASIC, source: IDLE }], tests: [] };
    const lib = await Library.fromFile(old);
    expect(lib.designs.get('w')!.look).toBeNull();
    expect(lib.livery).toEqual(DEFAULT_LIVERY);
    expect(lib.baseLook).toBeNull();
    const file = lib.toFile('m');
    expect(Object.keys(file)).not.toEqual(expect.arrayContaining(['livery']));
    expect('baseLook' in file || 'livery' in file || 'look' in file.designs[0]).toBe(false);
  });
  it('repairs a malformed look in a file instead of refusing the file', async () => {
    const file = { version: 1, model: 'm', notes: '', baseProgram: null, tests: [], livery: 'pink', baseLook: [1, 2],
      designs: [{ name: 'w', kind: 'bot', parts: GUN, source: IDLE, look: { colour: ['PPPPPPPPPPPP'], height: 4 } }, { name: 'x', kind: 'bot', parts: BASIC, source: IDLE, look: 12 }] } as unknown as PrepFile;
    const lib = await Library.fromFile(file);
    expect(repairLook(lib.designs.get('w')!.look, 'bot', true)).toEqual({ look: lib.designs.get('w')!.look, warnings: [] });
    expect(lib.designs.get('x')!.look).toBeNull();
    expect(lib.livery).toEqual(DEFAULT_LIVERY);
    expect(lib.baseLook).toBeNull();
  });
});

describe('looks in the rulebook and the conversation', () => {
  it.each([['prep', false], ['match', false], ['match', true]] as const)('the %s rules (one-shot: %s) describe looks', (mode, oneShot) => {
    const text = systemPrompt({ mode, budgets: HARNESS, oneShot });
    expect(text).toContain('# Looks');
    expect(text).toContain('This is optional and changes nothing in play');
    expect(text).toContain('T  your team colour, which the game assigns for each match');
    expect(text).toContain('16 strings of exactly 8 characters');
    expect(text).toContain('at least 4 cells of T');
    expect(text).toMatch(/Tools: save_design, edit_design, set_parts, set_look, set_livery, /);
  });
  it('the syntax example in the rules is itself a valid look', () => {
    const text = systemPrompt({ mode: 'prep', budgets: HARNESS });
    const rows = (key: string) => JSON.parse(text.match(new RegExp(`  ${key}: (\\[.*\\])`))![1]) as string[];
    const look = { colour: rows('colour'), height: rows('height') };
    expect(repairLook(look, 'bot', false)).toEqual({ look, warnings: [] });
  });

  class Script implements ModelAdapter {
    seen: CompleteRequest[] = [];
    private step = 0;
    async complete(req: CompleteRequest): Promise<Completion> {
      this.seen.push(JSON.parse(JSON.stringify(req)));
      const usage = { input: 10, output: 10 };
      if (this.step++ === 0) return { stop: 'tool_use', usage, content: [{ type: 'tool_use', id: 't1', name: 'save_design', input: { name: 'w', kind: 'bot', parts: BASIC, source: IDLE, look: PLAIN() } }] };
      return { stop: 'tool_use', usage, content: [{ type: 'tool_use', id: 't2', name: 'end_turn', input: {} }] };
    }
  }
  it.each([[true], [false]])('a model with vision %s gets the picture with the tool result, or not', async (vision) => {
    const adapter = new Script(), lib = new Library();
    const agent = new LlmAgent(adapter, { system: 's', model: 'm', vision, budgets: HARNESS });
    const record = await agent.wake({ tick: 0, text: 'go', data: {} as never }, new ToolExecutor(lib));
    const result = adapter.seen[1].messages[2].content[0] as { type: string; text: string; pngBase64?: string };
    expect(result.type).toBe('tool_result');
    expect(result.text).toContain('Look saved.');
    expect(typeof result.pngBase64).toBe(vision ? 'string' : 'undefined');
    expect(JSON.stringify(record.transcript)).not.toContain('pngBase64'); // pictures are not stored in the replay
    expect(JSON.stringify(record.transcript)).toContain('Look saved.');
  });
});
