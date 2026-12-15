import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, strFromU8 } from 'fflate';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { HARNESS, RULES, type Budgets } from '../src/config';
import type { Block, CompleteRequest, Completion, ModelAdapter, Msg } from '../src/harness/adapters/types';
import { LlmAgent } from '../src/harness/agent';
import { Library, readPrep, writePrep } from '../src/harness/library';
import { runMatch, runSeries, type FactionSetup } from '../src/harness/match';
import { FactionView, IMAGE_LEGEND, observe, type Observation } from '../src/harness/observe';
import { COLOURS } from '../src/palette';
import { runPrep } from '../src/harness/prep';
import { compileProgram } from '../src/bot/compile';
import { LANGUAGE_NOTES, systemPrompt } from '../src/harness/prompt';
import { ScriptedAgent, defaultPolicy, type Policy } from '../src/harness/scripted';
import { argProblem, ToolExecutor } from '../src/harness/tools';
import { parseReplay } from '../src/replay/reader';
import { verifyReplay } from '../src/replay/verify';
import type { MapFile } from '../src/sim/types';
import type { Match } from '../src/sim/sim';
import { BASIC, IDLE, addDesign, open, run, world } from './helpers';

const BUDGETS: Budgets = { toolCallsPerWake: 6, outputTokensPerWake: 10_000, maxTokensPerCall: 2_000, contextTokens: 100_000 };
const OBS = (text: string): Observation => ({ tick: 0, text, data: { ore: 0, crystal: 0, hp: 0, queue: 0, own: [], enemies: [] } });
const use = (name: string, input: unknown, id = 'c' + Math.random()): Block => ({ type: 'tool_use', id, name, input });
const SMALL: MapFile = { name: 'small', width: 30, height: 12, rows: open(30, 12), deposits: [{ x: 6, y: 4, kind: 'ore', amount: 300 }, { x: 23, y: 7, kind: 'ore', amount: 300 }], sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] };

/** A model that answers from a script and remembers what it was sent. */
class Fake implements ModelAdapter {
  requests: CompleteRequest[] = [];
  constructor(private reply: (req: CompleteRequest, n: number) => Block[] | Error, private inputTokens: (req: CompleteRequest) => number = () => 100) {}
  async complete(req: CompleteRequest): Promise<Completion> {
    this.requests.push(structuredClone(req));
    const r = this.reply(req, this.requests.length - 1);
    if (r instanceof Error) throw r;
    return { content: r, stop: r.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end', usage: { input: this.inputTokens(req), output: 50 } };
  }
}
const lastResults = (req: CompleteRequest) => req.messages[req.messages.length - 1].content.filter((b) => b.type === 'tool_result') as Extract<Block, { type: 'tool_result' }>[];
const agentWith = (fake: Fake, budgets: Partial<Budgets> = {}) => new LlmAgent(fake, { system: 'sys', model: 'fake', vision: false, budgets: { ...BUDGETS, ...budgets } });

describe('agent turn loop', () => {
  it('answers an unknown tool and malformed arguments with errors and carries on', async () => {
    const fake = new Fake((_r, n) => (<Block[][]>[
      [use('launch_missiles', {})],
      [{ type: 'tool_use', id: 'b', name: 'save_design', input: null, badJson: '{"name": ' }],
      [use('queue_build', { design: 'miner' })],
      [use('end_turn', {})],
    ])[n]);
    const tools = new ToolExecutor(await Library.withExamples());
    const rec = await agentWith(fake).wake(OBS('wake'), tools);
    expect(rec.skipped).toBeUndefined();
    expect(fake.requests.length).toBe(4);
    expect(lastResults(fake.requests[1])[0]).toMatchObject({ isError: true, text: expect.stringContaining('unknown tool') });
    expect(lastResults(fake.requests[2])[0]).toMatchObject({ isError: true, text: expect.stringContaining('not valid JSON') });
    expect(lastResults(fake.requests[3])[0]).toMatchObject({ isError: true, text: expect.stringContaining('not available during prep') });
    expect(tools.ended).toBe(true);
  });

  it('ends the turn when the tool-call budget is spent', async () => {
    const fake = new Fake(() => [use('list_designs', {})]);
    const agent = agentWith(fake, { toolCallsPerWake: 3 });
    const rec = await agent.wake(OBS('wake'), new ToolExecutor(await Library.withExamples()));
    expect(fake.requests.length).toBe(3);
    expect(rec.calls).toBe(3);
    expect(JSON.stringify(rec.transcript[rec.transcript.length - 1])).toContain('budget');
  });

  it('refuses calls beyond the budget within one reply', async () => {
    const fake = new Fake(() => [use('list_designs', {}), use('list_designs', {}), use('list_designs', {})]);
    const rec = await agentWith(fake, { toolCallsPerWake: 2 }).wake(OBS('wake'), new ToolExecutor(await Library.withExamples()));
    expect(rec.calls).toBe(2);
    const last = rec.transcript[rec.transcript.length - 1] as Msg;
    expect(last.content.filter((b) => b.type === 'tool_result').map((b) => !!(b as { isError?: boolean }).isError)).toEqual([false, false, true]);
  });

  it('ends the turn when the output-token budget is spent', async () => {
    const fake = new Fake(() => [use('list_designs', {})]);
    await agentWith(fake, { outputTokensPerWake: 120, toolCallsPerWake: 50 }).wake(OBS('wake'), new ToolExecutor(await Library.withExamples()));
    expect(fake.requests.length).toBe(3); // 50 tokens a reply: the third passes 120
  });

  it('records a skipped wake-up when the model call fails, and recovers on the next', async () => {
    let fail = true;
    const fake = new Fake(() => (fail ? new Error('endpoint answered 503') : [{ type: 'text', text: 'ok' }]));
    const agent = agentWith(fake);
    const tools = new ToolExecutor(await Library.withExamples());
    const first = await agent.wake(OBS('wake zero'), tools);
    expect(first.skipped).toContain('503');
    fail = false;
    const second = await agent.wake(OBS('wake one'), tools);
    expect(second.skipped).toBeUndefined();
    const sent = fake.requests[1].messages;
    expect(sent[0].role).toBe('user');
    expect(JSON.stringify(sent)).not.toContain('wake zero'); // the failed turn left nothing half-finished behind
  });

  it('keeps the finished part of a turn when a later call in it fails', async () => {
    const fake = new Fake((_r, n) => (n === 0 ? [use('write_notes', { text: 'hello' }, 'w1')] : n === 1 ? new Error('boom') : [{ type: 'text', text: 'ok' }]));
    const agent = agentWith(fake);
    const tools = new ToolExecutor(await Library.withExamples());
    expect((await agent.wake(OBS('wake zero'), tools)).skipped).toContain('boom');
    await agent.wake(OBS('wake one'), tools);
    const roles = fake.requests[2].messages.map((m) => m.role);
    expect(roles).toEqual(['user', 'assistant', 'user', 'user']);
  });

  it('warns near the context limit, then drops the oldest turns and provider-only blocks', async () => {
    const think: Block = { type: 'opaque', provider: 'anthropic', data: { type: 'thinking' } };
    const fake = new Fake(() => [think, { type: 'text', text: 'noted' }], (req) => req.messages.length * 1000);
    const agent = agentWith(fake, { contextTokens: 8000 });
    const tools = new ToolExecutor(await Library.withExamples());
    for (let i = 0; i < 8; i++) await agent.wake(OBS(`wake number ${i}`), tools);
    const texts = fake.requests.map((r) => JSON.stringify(r.messages));
    expect(texts.some((t) => t.includes('Your context is'))).toBe(true);
    const last = texts[texts.length - 1];
    expect(last).not.toContain('wake number 0');
    expect(last).toContain('wake number 7');
    expect(fake.requests[fake.requests.length - 1].messages[0].role).toBe('user');
    // Before anything was dropped the reasoning blocks went back unchanged; afterwards none of the kept ones do.
    expect(texts[1]).toContain('"opaque"');
    const dropAt = texts.findIndex((t) => !t.includes('wake number 0'));
    expect(texts[dropAt]).not.toContain('"opaque"');
  });

  it('sends the map image only to models with vision', async () => {
    const png = new Uint8Array([1, 2, 3]);
    const seeing = new Fake(() => [{ type: 'text', text: 'ok' }]);
    await new LlmAgent(seeing, { system: 's', model: 'm', vision: true, budgets: BUDGETS }).wake({ ...OBS('w'), png }, new ToolExecutor(new Library()));
    expect(seeing.requests[0].messages[0].content.some((b) => b.type === 'image')).toBe(true);
    const blind = new Fake(() => [{ type: 'text', text: 'ok' }]);
    await agentWith(blind).wake({ ...OBS('w'), png }, new ToolExecutor(new Library()));
    expect(blind.requests[0].messages[0].content.some((b) => b.type === 'image')).toBe(false);
  });
});

async function linked(): Promise<{ m: Match; lib: Library; tools: ToolExecutor }> {
  const m = world(open(30, 12), { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] });
  const lib = await Library.withExamples();
  return { m, lib, tools: new ToolExecutor(lib, { match: m, faction: 0 }) };
}

describe('tools', () => {
  it('save_design returns compile errors, part errors, or the cost', async () => {
    const tools = new ToolExecutor(new Library());
    const bad = await tools.call('save_design', { name: 'x', kind: 'bot', parts: BASIC, source: 'export function tick(): void { nope(); }' });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/nope/);
    const parts = await tools.call('save_design', { name: 'x', kind: 'bot', parts: { ...BASIC, weapon: 9 }, source: IDLE });
    expect(parts.text).toMatch(/parts\.weapon must be 0\.\.3/);
    const good = await tools.call('save_design', { name: 'x', kind: 'bot', parts: BASIC, source: IDLE });
    expect(good.isError).toBeUndefined();
    expect(good.text).toMatch(/cost 75 ore/);
  });

  it('rejects arguments of the wrong shape', async () => {
    const { tools } = await linked();
    expect((await tools.call('queue_build', { design: 5 })).isError).toBe(true);
    expect((await tools.call('queue_build', { design: 'miner', count: 99 })).text).toMatch(/count must be/);
    expect((await tools.call('queue_build', { design: 'miner', message: [300] })).text).toMatch(/bytes/);
    expect((await tools.call('queue_build', {})).text).toMatch(/missing argument "design"/);
    expect((await tools.call('queue_build', { design: 'miner', extra: 1 })).text).toMatch(/unknown argument/);
    expect((await tools.call('queue_build', 'miner')).text).toMatch(/JSON object/);
    expect(tools.commands).toEqual([]);
  });

  it('names the arguments a command takes when one is missing or unknown, the unknown one first', async () => {
    const { tools } = await linked();
    expect((await tools.call('set_base_program', {})).text).toBe('missing argument "design". set_base_program takes design (required), blueprints ["a","b","c"]');
    // A misspelt argument is why the required one is missing: it is named first.
    expect((await tools.call('set_base_program', { desing: 'base' })).text).toBe('unknown argument "desing". set_base_program takes design (required), blueprints ["a","b","c"]');
    expect((await tools.call('list_designs', { all: true })).text).toBe('unknown argument "all". list_designs takes no arguments');
    expect(argProblem(tools.defs().find((d) => d.name === 'set_base_program')!, { design: 'base', blueprints: 'a,b' }, '--')).toBe('blueprints must be a list of at most 16 names: --blueprints a,b,c');
    expect(argProblem(tools.defs().find((d) => d.name === 'end_turn')!, { next_wak: 5 }, '--')).toBe('unknown argument "next_wak". end_turn takes --next_wake');
  });

  it('queue_build rejects unknown designs and queues known ones with their message', async () => {
    const { m, tools } = await linked();
    const no = await tools.call('queue_build', { design: 'ghost' });
    expect(no).toMatchObject({ isError: true, text: expect.stringContaining('no design named "ghost"') });
    expect((await tools.call('queue_build', { design: 'base' })).text).toMatch(/base design/);
    const yes = await tools.call('queue_build', { design: 'relay', count: 2, message: [9, 4] });
    expect(yes.isError).toBeUndefined();
    const q = m.state.factions[0].queue;
    expect(q.length).toBe(2);
    expect(q[0].message).toEqual([9, 4]);
    expect(m.designs[q[0].designId].name).toBe('relay');
    expect(tools.commands.length).toBe(2);
  });

  it('registers a design again after it is re-saved, so new builds get the new version', async () => {
    const { m, tools } = await linked();
    await tools.call('queue_build', { design: 'miner' });
    await tools.call('save_design', { name: 'miner', kind: 'bot', parts: BASIC, source: IDLE });
    await tools.call('queue_build', { design: 'miner' });
    const q = m.state.factions[0].queue;
    expect(q[0].designId).not.toBe(q[1].designId);
    expect(m.designs[q[1].designId].source).toBe(IDLE);
    // Same program, different parts: still a new version.
    await tools.call('save_design', { name: 'miner', kind: 'bot', parts: { ...BASIC, cargo: 3 }, source: IDLE });
    await tools.call('queue_build', { design: 'miner' });
    expect(m.designs[q[2].designId].parts!.cargo).toBe(3);
  });

  it('read_memory works for the base and docked own bots only', async () => {
    const { m, tools } = await linked();
    const mine = await addDesign(m, 0, `const mark = memory.data<u8>([0xAB, 0xCD]); export function tick(): void {}`);
    const docked = m.spawn(0, mine, 3, 2), away = m.spawn(0, mine, 9, 2);
    const theirs = m.spawn(1, await addDesign(m, 1, IDLE), 3, 3); // enemy bot right beside our base
    const base = m.state.factions[0].baseId;
    expect((await tools.call('read_memory', { unit: base })).text).toMatch(/runs no program/);
    await tools.call('set_base_program', { design: 'base' });
    expect((await tools.call('read_memory', { unit: base, length: 64 })).isError).toBeUndefined();
    const ok = await tools.call('read_memory', { unit: docked.id, length: 65536 });
    expect(ok.isError).toBeUndefined();
    expect(ok.text).toMatch(/bytes 0\.\.1023 of 65536/);
    const all = (await Promise.all([0, 1024, 2048].map((offset) => tools.call('read_memory', { unit: docked.id, offset, length: 1024 })))).map((r) => r.text).join('');
    expect(all).toContain('abcd');
    for (const unit of [away.id, theirs.id, m.state.factions[1].baseId, 9999])
      expect(await tools.call('read_memory', { unit })).toMatchObject({ isError: true, text: 'that is not a unit of yours that the base can reach' });
  });

  it('read_capture returns the wreck\'s source and memory', async () => {
    const { m, tools } = await linked();
    const src = `// secret plan\nexport function tick(): void {}`;
    const theirs = await addDesign(m, 1, src);
    const memory = new Uint8Array(65536); memory[0] = 0xEE; memory[1] = 0xFF;
    m.state.factions[0].captures.push({ id: 77, fromFaction: 1, designId: theirs, partsDesign: theirs, firmware: theirs, memory, globals: [['nonce', '12345']], tick: 5 });
    const r = await tools.call('read_capture', { id: 77, length: 32 });
    expect(r.text).toContain('// secret plan');
    expect(r.text).toContain('0000: eeff00');
    expect(r.text).toContain('nonce = 12345');
    expect((await tools.call('read_capture', { id: 78 })).isError).toBe(true);
  });

  it('long sources are read a page at a time, and a capture\'s memory is never crowded out', async () => {
    const { m, tools } = await linked();
    const lines = Array.from({ length: 400 }, (_x, i) => `// line ${i + 1} of a long program, padded to be long enough`);
    const src = lines.join('\n') + '\nexport function tick(): void {}';
    expect(src.length).toBeGreaterThan(2 * HARNESS.toolResultChars);
    const theirs = await addDesign(m, 1, src);
    const memory = new Uint8Array(65536); memory[0] = 0xAB;
    m.state.factions[0].captures.push({ id: 80, fromFaction: 1, designId: theirs, partsDesign: theirs, firmware: theirs, memory, globals: [], tick: 5 });
    const first = await tools.call('read_capture', { id: 80, length: 32 });
    expect(first.text).toContain('0000: ab00');
    expect(first.text).toContain('// line 1 of');
    expect(first.text).not.toContain('(cut off)');
    const next = Number(/from_line[ =:]+(\d+)/.exec(first.text)![1]);
    expect(next).toBeGreaterThan(1);
    const second = await tools.call('read_capture', { id: 80, from_line: next });
    expect(second.text).toContain(`// line ${next} of`);
    expect(second.text).not.toContain(`// line ${next - 1} of`);

    expect((await tools.call('save_design', { name: 'long', kind: 'base', source: src })).isError).toBeUndefined();
    let seen = '', from = 1, calls = 0;
    for (; from && calls < 20; calls++) {
      const page = await tools.call('get_design', { name: 'long', from_line: from });
      expect(page.text).not.toContain('(cut off)');
      seen += page.text;
      from = Number(/from_line[ =:]+(\d+)/.exec(page.text)?.[1] ?? 0);
    }
    for (const n of [1, 137, 400]) expect(seen).toContain(`// line ${n} of`);
    expect(seen).toContain('export function tick(): void {}');
  });

  it('read_memory also lists the program\'s variables', async () => {
    const { m, tools } = await linked();
    const base = m.unit(m.state.factions[0].baseId)!;
    const id = await addDesign(m, 0, `let count: i32 = 0; export function tick(): void { count += 3; }`, {}, 'base');
    m.apply([{ t: 'baseProgram', faction: 0, designId: id }]);
    run(m, 2);
    const r = await tools.call('read_memory', { unit: base.id, length: 32 });
    expect(r.text).toContain('count = 6');
  });

  it('queue_build and reflash can load a different design as the firmware a bot will write to others', async () => {
    const { m, tools } = await linked();
    expect((await tools.call('queue_build', { design: 'raider', firmware: 'nosuch' })).isError).toBe(true);
    expect((await tools.call('queue_build', { design: 'raider', firmware: 'base' })).text).toMatch(/base design/);
    const r = await tools.call('queue_build', { design: 'raider', message: [1], firmware: 'miner' });
    expect(r.text).toMatch(/with a message of 1 bytes for the first tick it runs, carrying "miner" as firmware/);
    expect(m.state.factions[0].queue[0]).toMatchObject({ message: [1] });
    expect(m.designs[m.state.factions[0].queue[0].firmware!].name).toBe('miner');
    const plain = m.spawn(0, await addDesign(m, 0, IDLE), 3, 2);
    const ok = await tools.call('reflash', { unit: plain.id, design: 'raider', firmware: 'relay' });
    expect(ok.text).toMatch(/now runs "raider", carrying "relay" as firmware/);
    expect([m.designs[plain.programDesign].name, m.designs[plain.firmware].name]).toEqual(['raider', 'relay']);
  });

  it('read_capture says what firmware a wreck carried, and shows that source on request', async () => {
    const { m, tools } = await linked();
    const runs = await addDesign(m, 1, `// the boarder\nexport function tick(): void {}`);
    const carried = m.registerDesign({ ...m.designs[await addDesign(m, 1, `// the cargo of code\nexport function tick(): void { move(N); }`)], name: 'sleeper' });
    m.state.factions[0].captures.push({ id: 81, fromFaction: 1, designId: runs, partsDesign: runs, firmware: carried, memory: new Uint8Array(65536), globals: [], tick: 5 });
    const r = await tools.call('read_capture', { id: 81, length: 16 });
    expect(r.text).toContain('// the boarder');
    expect(r.text).not.toContain('// the cargo of code');
    expect(r.text).toMatch(/carried "sleeper" as firmware to write to other bots\. read_capture with firmware: true shows that source/);
    const f = await tools.call('read_capture', { id: 81, firmware: true });
    expect(f.text).toContain('// the cargo of code');
    expect(f.text).not.toContain('// the boarder');
  });

  it('reflash needs a docked bot of one\'s own', async () => {
    const { m, tools } = await linked();
    const id = await addDesign(m, 0, IDLE);
    const far = m.spawn(0, id, 9, 2), near = m.spawn(0, id, 3, 2);
    expect((await tools.call('reflash', { unit: far.id, design: 'miner' })).isError).toBe(true);
    expect((await tools.call('reflash', { unit: near.id, design: 'miner' })).isError).toBeUndefined();
    expect(m.designs[m.unit(near.id)!.programDesign].name).toBe('miner');
  });

  it('send_dm queues a message and refuses self and strangers', async () => {
    const { tools } = await linked();
    expect((await tools.call('send_dm', { to: 0, text: 'hi me' })).isError).toBe(true);
    expect((await tools.call('send_dm', { to: 'nobody', text: 'hi' })).isError).toBe(true);
    expect((await tools.call('send_dm', { to: 'f1', text: 'truce?' })).isError).toBeUndefined();
    expect(tools.dms).toEqual([{ to: 1, text: 'truce?' }]);
  });

  it('send_dm accepts a faction number written as text', async () => {
    const { tools } = await linked();
    expect((await tools.call('send_dm', { to: '1', text: 'peace?' })).isError).toBeUndefined();
    expect(tools.dms).toEqual([{ to: 1, text: 'peace?' }]);
  });

  it('run_test reports passes, failures and bot logs, and saves the test', async () => {
    const tools = new ToolExecutor(await Library.withExamples());
    const src = (limit: number) => `export function run(): void { world(16, 10); const b = base(0, 2, 2); deposit(6, 2, ORE, 100); spawn("miner", 0, 3, 2); step(200); check(unitCargoOre(b) > ${limit}, "ore should arrive"); }`;
    const pass = await tools.call('run_test', { name: 'hauls', source: src(400) });
    expect(pass.text).toMatch(/^PASSED/);
    const fail = await tools.call('run_test', { name: 'hauls', source: src(100000) });
    expect(fail).toMatchObject({ isError: true, text: expect.stringContaining('failed: ore should arrive') });
    expect(tools.lib.tests.has('hauls')).toBe(true);
  });

  it('offers no match tools during prep', async () => {
    const prep = new ToolExecutor(new Library()).defs().map((d) => d.name);
    expect(prep).toContain('save_design');
    expect(prep).not.toContain('queue_build');
    expect(prep).not.toContain('send_dm');
  });
});

describe('observation', () => {
  // East along the row above the base's, clear of the deposit in the base's own row.
  const WALK = `export function tick(): void { if (posY() == baseY()) move(N); else move(E); }`;
  const ANT = { ...BASIC, antenna: 1, sensor: 1, drive: 2 };

  async function scene() {
    const m = world(open(40, 12), { sites: [{ x: 2, y: 2 }, { x: 37, y: 9 }], deposits: [{ x: 10, y: 2, kind: 'ore', amount: 50 }], rules: { spawn: 'middle' } });
    const lib = await Library.withExamples();
    const view = new FactionView(0);
    const step = (n: number) => { for (let i = 0; i < n; i++) { m.tick(); view.track(m); } };
    return { m, lib, view, step, see: (image = false) => observe(m, view, lib, { image }) };
  }

  it('lists the base, linked units and what they see; hides what nobody linked sees', async () => {
    const { m, step, see } = await scene();
    const idle = await addDesign(m, 0, IDLE, ANT);
    const scout = m.spawn(0, idle, 7, 2);                  // 5 from the base: linked. Sees 3 cells.
    const foe = await addDesign(m, 1, IDLE);
    const seen = m.spawn(1, foe, 9, 3), hidden = m.spawn(1, foe, 20, 6);
    step(1);
    const o = see();
    expect(o.text).toMatch(new RegExp(`^${scout.id} +\\S+ +\\S+ +7 +2 `, 'm'));
    expect(o.data.own).toEqual([expect.objectContaining({ id: scout.id, linked: true, x: 7, y: 2 })]);
    expect(o.data.enemies.map((e) => e.id)).toEqual([seen.id]);
    expect(o.text).not.toMatch(new RegExp(`^${hidden.id} `, 'm'));
    expect(o.text).toMatch(/10 +2 +ore +50 +\d+ +now/);
  });

  it('shows an own unit with no radio link where it is, while the base can see it', async () => {
    const { m, lib, step, see } = await scene();
    // No antenna, so it is never linked. It steps away from the factory and parks in plain view of the base.
    await lib.save('mute', 'bot', { ...BASIC, antenna: 0 }, `let n = 0; export function tick(): void { if (n < 4) { n++; move(E); } }`);
    const tools = new ToolExecutor(lib, { match: m, faction: 0 });
    await tools.call('queue_build', { design: 'mute' });
    step(80);
    const mute = m.state.units.find((u) => u.faction === 0 && u.kind === 'bot')!;
    expect(mute.linked).toBe(false);
    expect(mute.x).toBeGreaterThan(3);
    expect((mute.x - 2) ** 2 + (mute.y - 2) ** 2).toBeLessThanOrEqual(m.rules.base.sight ** 2);
    const o = see();
    expect(o.data.own.find((u) => u.id === mute.id)).toMatchObject({ linked: false, x: mute.x, y: mute.y, tick: m.state.tick });
    expect(o.text).toMatch(new RegExp(`^${mute.id} +mute +${mute.x} +${mute.y} +in sight now`, 'm'));
  });

  it('shows an unlinked unit only at its last known position, even after it has died', async () => {
    const { m, lib, step, see } = await scene();
    await lib.save('walker', 'bot', { ...ANT, antenna: 0 }, WALK); // no antenna: never linked
    const tools = new ToolExecutor(lib, { match: m, faction: 0 });
    await tools.call('queue_build', { design: 'walker' });
    step(60);
    const walker = m.state.units.find((u) => u.faction === 0 && u.kind === 'bot')!;
    expect(walker.linked).toBe(false);
    expect(walker.x).toBeGreaterThan(7);
    const row = (o: Observation) => o.data.own.find((u) => u.id === walker.id)!;
    const before = row(see());
    // Last known is where it left the base's sight, which reaches further than the radio link did.
    expect(before.linked).toBe(false);
    expect(walker.lastLinked).toBeNull();
    expect(before.tick).toBeLessThan(m.state.tick);
    expect(before.x).toBeLessThan(walker.x);
    expect(see().text).toMatch(/Out of contact/);

    walker.hp = 0;                                         // dies out of contact
    step(2);
    expect(m.unit(walker.id)).toBeUndefined();
    const after = see();
    expect(row(after)).toEqual(before);                    // the owner cannot tell
    expect(after.text).not.toMatch(/lost/i);
  });

  it('reports a unit lost while linked and stops listing it', async () => {
    const { m, step, see } = await scene();
    const u = m.spawn(0, await addDesign(m, 0, IDLE, ANT), 4, 2);
    step(1);
    u.hp = 0;
    step(1);
    const o = see();
    expect(o.data.own).toEqual([]);
    expect(o.text).toMatch(new RegExp(`unit ${u.id} \\(\\S+\\) lost at \\(4,2\\)`));
  });

  it('a bot flashed in the field by its own side is still listed under the program its base gave it; reading it at the base tells the truth', async () => {
    const { m, lib, step, see } = await scene();
    const tools = new ToolExecutor(lib, { match: m, faction: 0 });
    // It flashes only in its first two ticks, so that the carrier does not flash the same bot again and again.
    const PATCH = `let marker: i32 = 0; export function tick(): void { marker += 7; if (marker > ${7 * RULES.flashTicks}) return; const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT) { flash(seenId(i)); return; } }`;
    const hauler = await addDesign(m, 0, IDLE, ANT);
    const patch = m.registerDesign({ ...m.designs[await addDesign(m, 0, PATCH, ANT)], name: 'patched' });
    const mine = m.spawn(0, hauler, 3, 3, 0);              // docked, battery flat (so it can be flashed), at our base, and in contact
    const carrier = m.spawn(0, patch, 4, 4);               // one of ours beside it, carrying the new program
    step(RULES.flashTicks + RULES.reflashTicks + 2);
    expect(m.unit(mine.id)!.programDesign).toBe(patch);
    const o = see();
    expect(o.text).toMatch(new RegExp(`^${mine.id} +${m.designs[hauler].name} `, 'm'));
    expect(o.text).toMatch(new RegExp(`^${carrier.id} +patched `, 'm'));
    expect(o.text).not.toMatch(/Since the last wake-up:\n.*(lost|took over)/);
    const read = await tools.call('read_memory', { unit: mine.id, length: 16 });
    expect(read.text).toContain('This is not the program your base gave it');
    expect(read.text).toMatch(/marker = (7|14|21)\b/);
  });

  it('a bot in contact that another faction takes over is reported taken over and leaves the list; its tools stop answering for it', async () => {
    const { m, lib, step, see } = await scene();
    const tools = new ToolExecutor(lib, { match: m, faction: 0 });
    const VIRUS = `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) != faction()) { flash(seenId(i)); return; } }`;
    const mine = m.spawn(0, await addDesign(m, 0, IDLE, ANT), 3, 3, 0); // battery flat, so it can be flashed
    const thief = m.spawn(1, await addDesign(m, 1, VIRUS, { antenna: 0 }), 4, 4); // no antenna: out of contact
    step(RULES.flashTicks + 1);
    expect(m.unit(mine.id)!.faction).toBe(1);
    const o = see();
    expect(o.text).toMatch(new RegExp(`unit ${mine.id} \\(\\S+\\) taken over at \\(3,3\\): flashed by f1 \\(faction 1\\); it now runs their program`));
    expect(o.data.own.find((u) => u.id === mine.id)).toBeUndefined();
    // It is in plain view of the base, in its new colours, under the id it always had.
    expect(o.data.enemies.find((u) => u.id === mine.id)).toMatchObject({ faction: 1, x: 3, y: 3 });
    // Its battery is shown as a percentage, as seenCharge gives it to programs.
    expect(o.data.enemies.find((u) => u.id === mine.id)!.charge).toBe(m.chargePct(m.unit(mine.id)!));
    expect(o.text).toMatch(/in sight now \(charge_pct/);
    expect((await tools.call('read_memory', { unit: mine.id })).text).toMatch(/not a unit of yours/);
    // Its new owner was not told of the taking (the thief has no antenna), but the prize has an antenna: from the next
    // tick it is linked to its new base, wherever it is, and in that faction's report.
    const theirs = observe(m, new FactionView(1), lib, { image: false });
    expect(theirs.text).not.toMatch(/took over/);
    expect(m.unit(mine.id)!.linked).toBe(true);
    expect(thief.faction).toBe(1);
  });

  it('a faction whose bot in contact takes one over is told, and lists the prize at once', async () => {
    const { m, lib, view, step } = await scene();
    const VIRUS = `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) != faction()) { flash(seenId(i)); return; } }`;
    const ours = m.spawn(0, m.registerDesign({ ...m.designs[await addDesign(m, 0, VIRUS, ANT)], name: 'boarder' }), 3, 3);
    const prize = m.spawn(1, m.registerDesign({ ...m.designs[await addDesign(m, 1, IDLE, { antenna: 0 })], name: 'theirminer' }), 4, 4, 0);
    step(RULES.flashTicks + 1);
    const o = observe(m, view, lib, { image: false });
    expect(o.text).toMatch(new RegExp(`unit ${ours.id} took over unit ${prize.id} of f1 \\(faction 1\\) at \\(4,4\\)`));
    expect(o.data.own.find((u) => u.id === prize.id)).toMatchObject({ x: 4, y: 4, design: 'theirminer>boarder' });
    expect(o.data.enemies.find((u) => u.id === prize.id)).toBeUndefined();
  });

  it('scrap breaks up a docked bot of one\'s own, says what came back, and the bot leaves the report without being called lost', async () => {
    const { m, lib, step, see } = await scene();
    const tools = new ToolExecutor(lib, { match: m, faction: 0 });
    const id = await addDesign(m, 0, IDLE, ANT);
    const near = m.spawn(0, id, 3, 3), far = m.spawn(0, id, 9, 5);
    step(2);
    expect(see().data.own.map((u) => u.id).sort()).toEqual([near.id, far.id].sort());
    expect((await tools.call('scrap', { unit: far.id })).isError).toBe(true);
    const r = await tools.call('scrap', { unit: near.id });
    expect(r.text).toMatch(new RegExp(`unit ${near.id} scrapped: \\d+ ore and \\d+ crystal back to the base`));
    step(1);
    const o = see();
    expect(o.data.own.map((u) => u.id)).toEqual([far.id]);
    expect(o.text).not.toMatch(/lost/);
    expect(tools.defs().some((d) => d.name === 'scrap')).toBe(true);
    expect(systemPrompt({ mode: 'prep', budgets: BUDGETS })).toContain('Scrapping:');
  });

  it('remembers a deposit at the amount last seen', async () => {
    const { m, step, see } = await scene();
    const scout = m.spawn(0, await addDesign(m, 0, IDLE, ANT), 7, 2);
    step(3);
    scout.hp = 0;
    step(1);
    m.state.deposits[0].amount = 20;                       // mined by someone else, unseen
    step(5);
    expect(see().text).toMatch(/10 +2 +ore +50 +\d+ +tick 3\b/);
  });

  it('shows notes, messages, the queue and the radio count', async () => {
    const { m, lib, view, step, see } = await scene();
    lib.notes = 'KEY IS 0xBEEF';
    view.inbox.push({ from: 1, text: 'truce until tick 500?', tick: 0 });
    const tools = new ToolExecutor(lib, { match: m, faction: 0 });
    await tools.call('queue_build', { design: 'miner' });
    m.injectTx({ from: 0, x: 4, y: 2, ch: 3, word: 7, power: 5 });
    step(2);
    const o = see();
    expect(o.text).toContain('KEY IS 0xBEEF');
    expect(o.text).toContain('from f1 (faction 1): truce until tick 500?');
    expect(o.text).toMatch(/miner/);
    expect(o.text).toMatch(/1 word\(s\) heard/);
    expect(see().text).not.toContain('truce until tick 500?'); // delivered once
  });

  it('reports how much of the map is known, shows it while it is small, and read_map shows any part of it', async () => {
    const rows = open(40, 12); rows[4] = '........#...............................'; rows[9] = '..~.....................................';
    const m = world(rows, { sites: [{ x: 2, y: 2 }, { x: 37, y: 9 }] });
    const lib = await Library.withExamples(), view = new FactionView(0);
    const tools = new ToolExecutor(lib, { match: m, faction: 0 });
    m.tick(); view.track(m);
    const known = m.knownTo(0).reduce((a, b) => a + b, 0);
    const first = observe(m, view, lib, { image: false });
    expect(first.text).toContain(`Map: ${known} of 480 cells known (${known} new since the last wake-up), within x 0..9, y 0..9.`);
    // Shown in the report while it is small: row 4 has the mountain, row 9 the water, and nothing past x = 9.
    expect(first.text).toMatch(/^ +4 \.{8}#\?$/m);
    expect(first.text).toMatch(/^ +9 \?\?~\?\?\?\?\?\?\?$/m);
    expect(first.text).toContain("'?' not yet seen");

    const scout = m.spawn(0, await addDesign(m, 0, IDLE, ANT), 12, 5);   // linked, sees 3 cells
    m.tick(); view.track(m);
    const second = observe(m, view, lib, { image: false });
    expect(second.text).toMatch(/Map: \d+ of 480 cells known \((\d+) new since the last wake-up\), within x 0\.\.15, y 0\.\.9\./);
    expect(Number(second.text.match(/\((\d+) new/)![1])).toBe(m.knownTo(0).reduce((a, b) => a + b, 0) - known);
    expect(scout.linked).toBe(true);

    const part = await tools.call('read_map', { x: 4, y: 2, width: 5, height: 3 });
    expect(part.isError).toBeFalsy();
    expect(part.text.split('\n').slice(-3)).toEqual(['  2 .....', '  3 .....', '  4 ....#']);
    expect(part.text).toContain('x 4..8');
    const all = await tools.call('read_map', {});
    expect(all.text).toMatch(/^ +2 \.{10}\?/m);
    expect((await tools.call('read_map', { x: 50, y: 0 })).isError).toBe(true);
    expect(tools.defs().some((d) => d.name === 'read_map')).toBe(true);
  });

  it('a map too large for one answer comes in parts, each saying where the next begins', async () => {
    const m = world(open(96, 96), { sites: [{ x: 2, y: 2 }, { x: 93, y: 93 }] });
    m.knownTo(0).fill(1);
    const tools = new ToolExecutor(await Library.withExamples(), { match: m, faction: 0 });
    const top = await tools.call('read_map', {});
    expect(top.text.length).toBeLessThanOrEqual(HARNESS.toolResultChars);
    const next = Number(top.text.match(/call read_map again with y: (\d+)/)![1]);
    expect(next).toBeGreaterThan(20);
    const rest = await tools.call('read_map', { y: next });
    expect(rest.text).toMatch(new RegExp(`^ *${next} \\.{96}$`, 'm'));
    expect(rest.text).toMatch(/^ *95 \.{96}$/m);
    // A report does not carry a map this size.
    const view = new FactionView(0); m.tick(); view.track(m);
    const report = observe(m, view, await Library.withExamples(), { image: false }).text;
    expect(report).toContain('read_map shows it');
    expect(report).not.toMatch(/\.{96}/);
  });

  it('the map image leaves ground nobody has reported dark', async () => {
    const rows = open(40, 12); rows[6] = '....~~~~................####............';
    const m = world(rows, { sites: [{ x: 2, y: 2 }, { x: 37, y: 9 }] });
    const view = new FactionView(0);
    m.tick(); view.track(m);
    const img = PNG.sync.read(Buffer.from(observe(m, view, await Library.withExamples(), { image: true }).png!));
    const C = HARNESS.image.cell, at = (x: number, y: number) => { const i = ((y * C + (C >> 1)) * img.width + x * C + (C >> 1)) * 4; return (img.data[i] << 16) | (img.data[i + 1] << 8) | img.data[i + 2]; };
    expect(at(5, 6)).toBe(COLOURS.water);
    expect(at(25, 6)).toBe(COLOURS.unknown);                // a mountain the base cannot see
    expect(at(30, 3)).toBe(COLOURS.unknown);                // open ground it cannot see
    expect(COLOURS.unknown).not.toBe(COLOURS.ground);
    expect(IMAGE_LEGEND).toMatch(/not yet seen/i);
  });

  it('the map image shows water in its own colour', async () => {
    const rows = open(30, 12); rows[6] = '....~~~~......................'; rows[8] = '....####......................';
    const m = world(rows, { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] });
    const view = new FactionView(0);
    m.tick(); view.track(m);
    const img = PNG.sync.read(Buffer.from(observe(m, view, await Library.withExamples(), { image: true }).png!));
    const C = HARNESS.image.cell, at = (x: number, y: number) => { const i = ((y * C + (C >> 1)) * img.width + x * C + (C >> 1)) * 4; return (img.data[i] << 16) | (img.data[i + 1] << 8) | img.data[i + 2]; };
    expect(at(5, 6)).toBe(COLOURS.water);
    expect(at(5, 8)).toBe(COLOURS.wall);
    expect(IMAGE_LEGEND).toMatch(/water/i);
  });

  it('draws a map image of the expected size only when asked', async () => {
    const { step, see } = await scene();
    step(1);
    expect(see(false).png).toBeUndefined();
    const img = PNG.sync.read(Buffer.from(see(true).png!));
    expect([img.width, img.height]).toEqual([40 * HARNESS.image.cell, 12 * HARNESS.image.cell]);
  });
});

describe('system prompt', () => {
  it('carries the rules, the bot API, the test API and the examples', () => {
    const p = systemPrompt({ mode: 'prep', budgets: BUDGETS });
    for (const s of ['pathDir(', 'transmit(', 'sendTouch', 'touch_send', 'can be given a false post', 'export function tick(): void', 'XOR', 'queue_build']) expect(p).toContain(s);
    const m = systemPrompt({ mode: 'match', budgets: BUDGETS, map: SMALL, faction: 1, names: ['red', 'blue'], site: 1 });
    expect(m).toContain('You are faction 1 (blue)');
  });
  it('does not hand over the map: an agent is told its size and its own base, and that the ground has to be explored', () => {
    const rows = open(30, 12); rows[6] = '....~~~~......................'; rows[8] = '....####......................';
    const m = systemPrompt({ mode: 'match', budgets: BUDGETS, map: { ...SMALL, name: 'secretname', rows }, faction: 0, names: ['red', 'blue'], site: 0 });
    for (const s of [rows[0], rows[6], rows[8], 'secretname', 'Terrain is known to everyone']) expect(m).not.toContain(s);
    expect(m).toContain('30 by 12');
    expect(m).toContain('Your base is at (2,2)');
    expect(m).toContain('read_map');
    const rules = systemPrompt({ mode: 'prep', budgets: BUDGETS });
    expect(rules).toMatch(/UNKNOWN=4/);
    expect(rules).toContain('A bot can write only what its base loaded into it');
    expect(rules).toMatch(/queue_build[^\n]*firmware/);
  });
  it('tells agents what radio, flashing and docking are each for, and what an opponent can take from them', () => {
    const p = systemPrompt({ mode: 'prep', budgets: BUDGETS });
    expect(p).toContain('the bot changes sides');
    expect(p).not.toMatch(/keeps its faction|still counts as theirs/);
    expect(p).toContain('It carries words, not code');
    expect(p).toContain('From a wreck, what the bot knew');
    expect(p).not.toMatch(/dry bot/);
    expect(p).toContain('From a live bot, the bot itself');
    expect(p).toContain('Assume your opponents will read every program you field');
    expect(p).toMatch(/Mountains block movement, sight and shots; water blocks movement only/);
    expect(p).not.toMatch(/Walls block/);
  });
  it('without examples, the prompt teaches the language but hands over no bot, base program or radio scheme', () => {
    const p = systemPrompt({ mode: 'prep', budgets: BUDGETS, examples: false });
    for (const s of ['pathDir(', 'transmit(', 'export function tick(): void', 'export function run(): void', 'Your library is empty']) expect(p).toContain(s);
    for (const s of ['0x5EED1234', 'NEED_FUEL', '# Example designs', 'spawn("miner"']) expect(p).not.toContain(s);
    expect(systemPrompt({ mode: 'prep', budgets: BUDGETS })).toContain('# Example designs');
  });
  it('the language notes shown in place of examples compile', async () => {
    expect((await compileProgram(LANGUAGE_NOTES)).ok).toBe(true);
  });
  it("adds a faction's own instructions, in prep and in a match, and only when there are some", () => {
    const extra = 'Hold your fire until tick 500.';
    expect(systemPrompt({ mode: 'prep', budgets: BUDGETS, instructions: extra })).toContain(extra);
    expect(systemPrompt({ mode: 'match', budgets: BUDGETS, map: SMALL, faction: 0, names: ['a', 'b'], site: 0, instructions: extra })).toContain(extra);
    expect(systemPrompt({ mode: 'prep', budgets: BUDGETS })).not.toContain('organiser');
  });
  it("a match gives each faction its own instructions and records them in the replay", async () => {
    const seen: string[] = [];
    const spy = (name: string, instructions?: string) => ({ name, model: 'scripted', prep: null, instructions, makeAgent: (system: string) => { seen.push(system); return new ScriptedAgent(async () => {}); } });
    const r = await runMatch({ map: SMALL, seed: 1, sites: [0, 1], rules: { tickCap: 100 }, factions: [spy('a', 'Strike early.'), spy('b')] });
    expect(seen[0]).toContain('Strike early.');
    expect(seen[1]).not.toContain('Strike early.');
    expect(parseReplay(r.replay).header.factions.map((f) => f.instructions)).toEqual(['Strike early.', undefined]);
  });
});

const scripted = (name: string, policy: Policy = defaultPolicy, prep: FactionSetup['prep'] = null): FactionSetup =>
  ({ name, model: 'scripted', prep, makeAgent: () => new ScriptedAgent(policy) });
const text = (replay: Uint8Array) => strFromU8(gunzipSync(replay));

describe('prep, match and series', () => {
  it('without examples, prep and a match with no prep file both start from an empty library', async () => {
    let told = '', listed = '';
    const file = await runPrep(new ScriptedAgent(async (o, tools) => { told = o.text; listed = (await tools.call('list_designs', {})).text; }), 'scripted', { examples: false });
    expect(file.designs).toEqual([]);
    expect(file.baseProgram).toBeNull();
    expect(told).toMatch(/library is empty/);
    expect(listed).not.toContain('miner');

    const tried: boolean[] = [];
    const builder: Policy = async (_o, tools, wake) => { if (wake === 0) tried.push(!!(await tools.call('queue_build', { design: 'miner' })).isError); };
    await runMatch({ map: SMALL, seed: 3, sites: [0, 1], rules: { tickCap: 100 }, examples: false, factions: [scripted('a', builder), scripted('b', async () => {})] });
    expect(tried).toEqual([true]);
  });

  it('with a clock, each wake-up line and the end line say when they were written; without one, neither does', async () => {
    let now = 1_000;
    const timed = parseReplay((await runMatch({ map: SMALL, seed: 1, sites: [0, 1], rules: { tickCap: 250 }, factions: [scripted('a'), scripted('b')], clock: () => (now += 10) })).replay);
    const stamps = timed.wakes.map((w) => w.at!);
    expect(stamps.length).toBeGreaterThan(2);
    expect(stamps.every((t, i) => t > 1_000 && (i === 0 || t > stamps[i - 1]))).toBe(true);
    expect(timed.end!.at).toBeGreaterThan(stamps[stamps.length - 1]);
    expect((await verifyReplay(timed)).ok).toBe(true);
    const plain = parseReplay((await runMatch({ map: SMALL, seed: 1, sites: [0, 1], rules: { tickCap: 100 }, factions: [scripted('a'), scripted('b')] })).replay);
    expect(plain.wakes.some((w) => 'at' in w)).toBe(false);
    expect(plain.end).not.toHaveProperty('at');
  });

  it('a match in progress can hand over the replay so far', async () => {
    const parts: { tick: number; ticks: number; ended: boolean }[] = [];
    await runMatch({ map: SMALL, seed: 1, sites: [0, 1], rules: { tickCap: 250 }, factions: [scripted('a'), scripted('b')],
      onProgress: (tick, snapshot) => { const r = parseReplay(snapshot()); parts.push({ tick, ticks: r.ticks.length, ended: !!r.end }); } });
    expect(parts).toEqual([{ tick: 0, ticks: 0, ended: false }, { tick: 100, ticks: 100, ended: false }, { tick: 200, ticks: 200, ended: false }]);
  });

  it('prep writes a file that a match loads', async () => {
    const file = await runPrep(new ScriptedAgent(async (_o, tools) => {
      await tools.call('save_design', { name: 'digger', kind: 'bot', parts: BASIC, source: IDLE });
      await tools.call('write_notes', { text: 'dig first' });
    }), 'scripted');
    const path = join(mkdtempSync(join(tmpdir(), 'arena-')), 'prep.json');
    writePrep(path, file);
    expect(readFileSync(path, 'utf8')).not.toContain('"wasm"');
    // The session itself is kept, in order, for people to read; a session that did nothing leaves none.
    expect((readPrep(path).transcript as { name: string }[]).map((c) => c.name)).toEqual(['save_design', 'write_notes']);
    expect((await runPrep(new ScriptedAgent(async () => {}), 'scripted')).transcript).toBeUndefined();
    const seenNotes: string[] = [];
    const builder: Policy = async (o, tools, wake) => { seenNotes.push(o.text); if (wake === 0) await tools.call('queue_build', { design: 'digger' }); };
    const r = await runMatch({ map: SMALL, seed: 3, sites: [0, 1], rules: { tickCap: 200 }, factions: [scripted('a', builder, readPrep(path)), scripted('b', async () => {})] });
    const replay = parseReplay(r.replay);
    expect(replay.designs.some((d) => d.name === 'digger' && d.faction === 0)).toBe(true);
    expect(seenNotes[0]).toContain('dig first');
    expect((await verifyReplay(replay)).ok).toBe(true);
  });

  it('delivers a direct message at the recipient\'s next wake-up and records it', async () => {
    const heard: string[] = [];
    const sender: Policy = async (_o, tools, wake) => { if (wake === 0) await tools.call('send_dm', { to: 'b', text: 'pact?' }); };
    const listener: Policy = async (o) => { heard.push(o.text.includes('pact?') ? 'yes' : 'no'); };
    const r = await runMatch({ map: SMALL, seed: 1, sites: [0, 1], rules: { tickCap: 250 }, factions: [scripted('a', sender), scripted('b', listener)] });
    expect(heard).toEqual(['no', 'yes', 'no']);
    expect(parseReplay(r.replay).wakes.find((w) => w.faction === 0 && w.tick === 0)!.dms).toEqual([{ to: 1, text: 'pact?' }]);
  });

  it('skips a wake-up when the model fails, records why, and never writes a key to the replay', async () => {
    const dead = new Fake(() => new Error('401 bad key sk-live-SECRET'));
    const leaky: Policy = async (_o, tools) => { await tools.call('write_notes', { text: 'my key is sk-live-SECRET' }); };
    const r = await runMatch({
      map: SMALL, seed: 1, sites: [0, 1], rules: { tickCap: 150 }, secrets: ['sk-live-SECRET'],
      factions: [{ name: 'a', model: 'fake', prep: null, makeAgent: (system) => new LlmAgent(dead, { system, model: 'fake', vision: false, budgets: BUDGETS }) }, scripted('b', leaky)],
    });
    const wakes = parseReplay(r.replay).wakes.filter((w) => w.faction === 0);
    expect(wakes.length).toBe(2);
    expect(wakes[0].skipped).toContain('401');
    expect(r.skipped).toBe(2);
    expect(text(r.replay)).not.toContain('sk-live-SECRET');
    expect(r.ticks).toBe(150); // the match went on
  });

  it('survives an agent that throws', async () => {
    const r = await runMatch({ map: SMALL, seed: 1, sites: [0, 1], rules: { tickCap: 120 }, factions: [scripted('a', async () => { throw new Error('agent bug'); }), scripted('b')] });
    expect(r.ticks).toBe(120);
    expect(parseReplay(r.replay).wakes.find((w) => w.faction === 0)!.skipped).toContain('agent bug');
  });

  it('the scripted agents play a match whose replay verifies', async () => {
    const r = await runMatch({ map: SMALL, seed: 9, sites: [0, 1], rules: { tickCap: 600 }, factions: [scripted('a'), scripted('b')] });
    const replay = parseReplay(r.replay);
    expect(replay.ticks.some((t) => t.units.length > 2)).toBe(true);           // bots were built
    expect(replay.ticks.some((t) => t.tx.length > 0)).toBe(true);               // somebody used the radio
    expect(replay.cmds.length).toBeGreaterThan(0);
    expect(await verifyReplay(replay)).toMatchObject({ ok: true });
    expect(r.ranking.slice().sort()).toEqual([0, 1]);
  });

  it('a four-faction series gives each faction each site exactly once', async () => {
    const map: MapFile = JSON.parse(readFileSync(join(__dirname, '../maps/ridge-four.json'), 'utf8'));
    const s = await runSeries({ map, seed: 5, rules: { tickCap: 200 }, factions: ['a', 'b', 'c', 'd'].map((n) => scripted(n)) });
    expect(s.matches.length).toBe(4);
    for (let f = 0; f < 4; f++) expect(s.matches.map((m) => m.sites[f]).sort()).toEqual([0, 1, 2, 3]);
    for (const m of s.matches) expect(m.sites.slice().sort()).toEqual([0, 1, 2, 3]);
    expect(s.points.length).toBe(4);
    // Nobody is beaten in 200 ticks, so every match is a four-way draw and nobody scores.
    for (const m of s.matches) expect(m.places).toEqual([0, 0, 0, 0]);
    expect(s.points).toEqual([0, 0, 0, 0]);
    expect(parseReplay(s.matches[2].replay).header.factions.map((f) => f.site)).toEqual(s.matches[2].sites);
  });
});

describe('review fixes: the agent loop', () => {
  it('an empty reply is not kept in the conversation, and the wake-up is recorded as lost', async () => {
    const fake = new Fake((_req, i) => (i === 0 ? [] : [{ type: 'text', text: 'ok' }]));
    const agent = agentWith(fake);
    const tools = new ToolExecutor(await Library.withExamples());
    tools.beginWake();
    const first = await agent.wake(OBS('one'), tools);
    expect(first.skipped).toMatch(/empty reply/);
    const second = await agent.wake(OBS('two'), tools);
    expect(second.skipped).toBeUndefined();
    for (const m of fake.requests[1].messages) expect(m.content.length).toBeGreaterThan(0);
    expect(fake.requests[1].messages.filter((m) => m.role === 'assistant').length).toBe(0);
  });

  it('the model\'s reasoning summary goes into the replay transcript as text', async () => {
    const thinking: Block = { type: 'opaque', provider: 'anthropic', data: { type: 'thinking', thinking: 'Two miners first, then a relay.', signature: 'sig' } };
    const hidden: Block = { type: 'opaque', provider: 'anthropic', data: { type: 'thinking', thinking: '', signature: 'sig' } };
    const fake = new Fake(() => [thinking, hidden, { type: 'text', text: 'done' }]);
    const tools = new ToolExecutor(await Library.withExamples());
    tools.beginWake();
    const rec = await agentWith(fake).wake(OBS('one'), tools);
    const said = (rec.transcript[1] as Msg).content;
    expect(said).toEqual([{ type: 'reasoning', text: 'Two miners first, then a relay.' }, { type: 'text', text: 'done' }]);
  });
});

describe('review fixes: a lost wake-up loses nothing', () => {
  it('direct messages due at a skipped wake-up arrive at the next one', async () => {
    const seen: string[] = [];
    const sender: Policy = async (_obs, tools, wake) => { if (wake === 1) await tools.call('send_dm', { to: 1, text: 'truce until tick 500?' }); };
    let wakes = 0;
    const flaky = { model: 'flaky', wake: async (obs: Observation) => {
      seen.push(obs.text);
      return wakes++ === 2 ? { transcript: [], skipped: 'model call failed: 503', calls: 0, tokens: { input: 0, output: 0 } } : { transcript: [], calls: 0, tokens: { input: 0, output: 0 } };
    } };
    await runMatch({ map: SMALL, seed: 1, sites: [0, 1], rules: { tickCap: 400 }, factions: [
      { name: 'a', model: 'scripted', prep: null, makeAgent: () => new ScriptedAgent(sender) },
      { name: 'b', model: 'flaky', prep: null, makeAgent: () => flaky },
    ] });
    expect(seen.length).toBe(4);
    expect(seen[2]).toContain('truce until tick 500?'); // shown at the wake-up that was then lost
    expect(seen[3]).toContain('truce until tick 500?'); // so shown again
  });
});

describe('review fixes: the match prompt', () => {
  it('tells an agent where its own base is and not where the others are', () => {
    const p = systemPrompt({ mode: 'match', budgets: BUDGETS, map: SMALL, faction: 0, names: ['a', 'b'], site: 0, vision: false });
    expect(p).toContain('(2,2)');
    expect(p).not.toContain('(27,9)');
  });
});
