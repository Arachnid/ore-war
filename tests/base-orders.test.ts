// A base program can run the factory and the dock itself: build, cancelBuild, reflash and scrap, from the
// blueprints its agent gave it with the base program. What an agent can order by tool between ticks, a base
// program can order on any tick, under the same rules.
import { describe, expect, it } from 'vitest';
import { runTest } from '../src/bench/testbench';
import { RULES, designCost } from '../src/config';
import { EXAMPLES } from '../src/harness/examples';
import { Library } from '../src/harness/library';
import { runMatch } from '../src/harness/match';
import { ScriptedAgent } from '../src/harness/scripted';
import { ToolExecutor } from '../src/harness/tools';
import { parseReplay } from '../src/replay/reader';
import { verifyReplay } from '../src/replay/verify';
import { stateHash } from '../src/sim/hash';
import type { Match } from '../src/sim/sim';
import type { MapFile } from '../src/sim/types';
import { BASIC, IDLE, addDesign, logsOf, open, run, world } from './helpers';

// Logs each touch packet it gets as "from: first byte".
const RECV = `export function tick(): void { for (let i = 0; i < touchCount(); i++) logi(touchFrom(i), touchByte(i, 0)); }`;
const baseOf = (m: Match, f = 0) => m.unit(m.state.factions[f].baseId)!;
const bots = (m: Match, f = 0) => m.state.units.filter((u) => u.kind === 'bot' && u.faction === f).sort((a, b) => a.id - b.id);

/** A two-base world whose faction 0 base runs `source` with the given bot designs as blueprints. */
async function withBase(source: string, prints: [string, Partial<typeof BASIC>?][], o: Parameters<typeof world>[1] = {}) {
  const m = world(open(24, 10), { sites: [{ x: 3, y: 3 }, { x: 20, y: 6 }], ...o });
  const ids: number[] = [];
  for (const [src, parts] of prints) ids.push(await addDesign(m, 0, src, parts));
  const prog = await addDesign(m, 0, source, {}, 'base');
  expect(m.apply([{ t: 'baseProgram', faction: 0, designId: prog, blueprints: ids }])[0]).toEqual({ ok: true });
  return { m, ids, base: baseOf(m) };
}

describe('the baseProgram command with blueprints', () => {
  it('gives the base its blueprints, keeps them when a later command names none, and replaces them when one does', async () => {
    const { m, ids } = await withBase(IDLE, [[IDLE], [RECV]]);
    expect(m.state.factions[0].blueprints).toEqual(ids);
    const other = await addDesign(m, 0, 'export function tick(): void { now(); }', {}, 'base');
    expect(m.apply([{ t: 'baseProgram', faction: 0, designId: other }])[0].ok).toBe(true);
    expect(m.state.factions[0].blueprints).toEqual(ids);
    expect(m.apply([{ t: 'baseProgram', faction: 0, designId: other, blueprints: [ids[1]] }])[0].ok).toBe(true);
    expect(m.state.factions[0].blueprints).toEqual([ids[1]]);
    expect(m.apply([{ t: 'baseProgram', faction: 0, designId: other, blueprints: [] }])[0].ok).toBe(true);
    expect(m.state.factions[0].blueprints).toEqual([]);
  });

  it('is refused whole for a blueprint that is not a bot design of one\'s own, or for too many', async () => {
    const { m, ids } = await withBase(IDLE, [[IDLE]]);
    const prog = m.unit(m.state.factions[0].baseId)!.programDesign;
    const theirs = await addDesign(m, 1, RECV);
    expect(m.apply([{ t: 'baseProgram', faction: 0, designId: prog, blueprints: [theirs] }])[0].error).toMatch(/blueprints: no such design/);
    expect(m.apply([{ t: 'baseProgram', faction: 0, designId: prog, blueprints: [prog] }])[0].error).toMatch(/blueprints: .* is a base design/);
    expect(m.apply([{ t: 'baseProgram', faction: 0, designId: prog, blueprints: Array(RULES.blueprintMax + 1).fill(ids[0]) }])[0].error).toMatch(/at most 16 blueprints/);
    expect(m.state.factions[0].blueprints).toEqual(ids);
    expect(m.apply([{ t: 'baseProgram', faction: 0, designId: prog, blueprints: Array(RULES.blueprintMax).fill(ids[0]) }])[0].ok).toBe(true);
  });

  it('blueprints are part of the state fingerprint and of snapshots', async () => {
    const { m, ids } = await withBase(IDLE, [[IDLE], [RECV]]);
    const before = stateHash(m), snap = m.snapshot();
    const prog = baseOf(m).programDesign;
    m.apply([{ t: 'baseProgram', faction: 0, designId: prog, blueprints: [ids[1]] }]);
    expect(stateHash(m)).not.toBe(before);
    m.restore(snap);
    expect(m.state.factions[0].blueprints).toEqual(ids);
    expect(stateHash(m)).toBe(before);
  });
});

describe('build() from a base program', () => {
  it('queues a bot of a blueprint, which the factory builds and pays for like any other', async () => {
    const { m, ids, base } = await withBase(`export function tick(): void { if (now() == 0) logi(1, buildBot(0)); logi(2, queueLen()); }`, [[IDLE]]);
    const ore = base.ore, cost = designCost(BASIC);
    const recs = run(m, 1);
    expect(logsOf(recs, base.id)).toEqual(['1: 1', '2: 0']);       // accepted; carried out after the programs ran
    expect(m.state.factions[0].queue).toEqual([{ designId: ids[0], progress: 0, cost, crystal: 0, started: false }]);
    const more = run(m, Math.ceil(cost / RULES.buildRate) + 1);
    expect(logsOf(more, base.id)[0]).toBe('2: 1');
    expect(bots(m)).toHaveLength(1);
    expect(bots(m)[0].partsDesign).toBe(ids[0]);
    expect(base.ore).toBe(ore - cost);
    expect(m.state.factions[0].events.map((e) => e.type)).toContain('built');
    expect(more.flatMap((r) => r.ev).filter((e) => e.type === 'built')).toHaveLength(1);
  });

  it('gives the new bot a touch message from the base on its first tick, and the firmware asked for', async () => {
    const src = `const post: StaticArray<u8> = [77, 5];
      export function tick(): void { if (now() == 0) build(0, 1, changetype<i32>(post), post.length); if (now() == 1) buildBotWith(0, post); }`;
    const { m, ids, base } = await withBase(src, [[RECV], [IDLE]]);
    run(m, 2);
    expect(m.state.factions[0].queue.map((q) => [q.designId, q.message, q.firmware])).toEqual([[ids[0], [77, 5], ids[1]], [ids[0], [77, 5], undefined]]);
    const recs = run(m, 2 * Math.ceil(designCost(BASIC) / RULES.buildRate) + 4);
    const [a, b] = recs.flatMap((r) => r.ev).filter((e) => e.type === 'built').map((e) => m.unit(e.id!)!);
    expect(logsOf(recs, a.id)).toEqual([`${base.id}: 77`]);
    expect(logsOf(recs, b.id)).toEqual([`${base.id}: 77`]);
    expect([a.firmware, b.firmware]).toEqual([ids[1], ids[0]]);
  });

  it('is one per tick, and refused for an empty slot, a bad firmware slot, an over-long message or a full queue', async () => {
    const src = `export function tick(): void {
      if (now() == 0) { logi(1, buildBot(0)); logi(2, buildBot(0)); }
      if (now() == 1) { logi(3, buildBot(1)); logi(4, buildBot(-1)); logi(5, build(0, 3, 0, 0)); logi(6, build(0, -1, 0, ${RULES.touchBytes + 1})); logi(7, build(0, -1, 0, -1)); }
      if (now() >= 2) logi(8, buildBot(0));
    }`;
    const { m, base } = await withBase(src, [[IDLE]], { rules: { base: { ...RULES.base, startOre: 0 } } });
    const recs = run(m, 2 + RULES.baseQueueMax + 2);
    expect(logsOf(recs.slice(0, 2), base.id)).toEqual(['1: 1', '2: 0', '3: 0', '4: 0', '5: 0', '6: 0', '7: 0']);
    expect(m.state.factions[0].queue).toHaveLength(RULES.baseQueueMax);
    expect(logsOf(recs.slice(-2), base.id)).toEqual(['8: 0', '8: 0']);
  });

  it('a base with no blueprints, and a bot, can build nothing', async () => {
    const calls = `export function tick(): void { logi(1, blueprints()); logi(2, blueprintCost(0)); logi(3, buildBot(0)); logi(4, queueLen()); logi(5, cancelBuild(0)); logi(6, reflashBot(selfId(), 0)); logi(7, scrap(selfId())); logi(8, seenSlot(0)); }`;
    const { m, ids, base } = await withBase(calls, []);
    expect(logsOf(run(m, 1), base.id)).toEqual(['1: 0', '2: -1', '3: 0', '4: 0', '5: 0', '6: 0', '7: 0', '8: -1']);
    // A bot calling the base's functions gets nothing, even with blueprints in the base and a queue to cancel.
    const bot = await addDesign(m, 0, calls.replace('logi(1', 'scan(); logi(1'));
    m.apply([{ t: 'baseProgram', faction: 0, designId: base.programDesign, blueprints: [bot] }]);
    m.apply([{ t: 'build', faction: 0, designId: bot }]);
    const u = m.spawn(0, bot, base.x + 1, base.y), v = m.spawn(0, bot, base.x + 1, base.y + 1);
    const recs = run(m, 1);
    expect(logsOf(recs, u.id)).toEqual(['1: 0', '2: -1', '3: 0', '4: 0', '5: 0', '6: 0', '7: 0', '8: -1']);
    expect(m.unit(v.id)).toBeDefined();
    expect(ids).toEqual([]);
  });

  it('blueprints() and blueprintCost() tell the base what it holds', async () => {
    const { m, base } = await withBase(`export function tick(): void { logi(1, blueprints()); logi(2, blueprintCost(0)); logi(3, blueprintCost(1)); logi(4, blueprintCost(2)); logi(5, blueprintCost(-1)); }`, [[IDLE], [RECV, { armour: 2 }]]);
    expect(logsOf(run(m, 1), base.id)).toEqual(['1: 2', `2: ${designCost(BASIC)}`, `3: ${designCost({ ...BASIC, armour: 2 })}`, '4: -1', '5: -1']);
  });
});

describe('cancelBuild() from a base program', () => {
  it('takes a build off the queue and returns ore already taken', async () => {
    const src = `export function tick(): void { if (now() < 2) buildBot(0); if (now() == 3) { logi(1, cancelBuild(5)); logi(2, cancelBuild(0)); logi(3, cancelBuild(1)); } }`;
    const { m, base } = await withBase(src, [[IDLE]]);
    const ore = base.ore;
    const recs = run(m, 3);
    expect(base.ore).toBe(ore - designCost(BASIC));       // the first build has started
    recs.push(...run(m, 1));
    expect(logsOf(recs, base.id)).toEqual(['1: 0', '2: 1', '3: 0']);
    expect(base.ore).toBe(ore);
    expect(m.state.factions[0].queue).toHaveLength(1);
    expect(m.state.factions[0].queue[0].started).toBe(false);
  });
});

describe('reflash() from a base program', () => {
  // Reflashes the first bot of its own it sees, once, to blueprint 1 with a message.
  const DOCK = `const orders: StaticArray<u8> = [9]; let done = false;
    export function tick(): void {
      if (done) return;
      const n = scan();
      for (let i = 0; i < n; i++) if (seenKind(i) == BOT) { logi(seenSlot(i), reflashBotWith(seenId(i), 1, orders)); done = true; return; }
    }`;
  const MOVER = `export function tick(): void { move(E); }`;

  it('loads the blueprint into a docked bot: fresh memory, idle a few ticks, then the message on its first tick', async () => {
    const { m, ids, base } = await withBase(DOCK, [[MOVER], [RECV]]);
    const u = m.spawn(0, ids[0], base.x + 1, base.y);
    const recs = run(m, 1);
    expect(logsOf(recs, base.id)).toEqual(['0: 1']);             // it ran blueprint 0
    expect([u.programDesign, u.believed, u.firmware]).toEqual([ids[1], ids[1], ids[1]]);
    expect(u.x).toBe(base.x + 1);                                  // the move it asked for that tick was dropped with its old program
    expect(u.reflashUntil).toBe(RULES.reflashTicks);
    const later = run(m, RULES.reflashTicks + 1);
    expect(logsOf(later, u.id)).toEqual([`${base.id}: 9`]);
    expect(later.flatMap((r) => r.touch)).toEqual([[base.id, u.id, 1]]);
    expect(u.x).toBe(base.x + 1);
  });

  it('sets the firmware asked for, and does nothing to a bot out of reach, an enemy, or with an empty slot', async () => {
    const src = `export function tick(): void {
      const n = scan();
      for (let i = 0; i < n; i++) if (seenKind(i) == BOT) logi(seenId(i), reflash(seenId(i), now() == 0 ? 7 : 1, now() == 1 ? 9 : 0, 0, 0));
    }`;
    const { m, ids, base } = await withBase(src, [[IDLE], [RECV]]);
    const near = m.spawn(0, ids[0], base.x + 1, base.y), far = m.spawn(0, ids[0], base.x + 3, base.y);
    const theirs = m.spawn(1, await addDesign(m, 1, IDLE), base.x, base.y + 1);
    // Only the docked bot of its own is ever accepted, and only one request a tick stands.
    expect(logsOf(run(m, 1), base.id)).toEqual([`${near.id}: 0`, `${theirs.id}: 0`, `${far.id}: 0`]);   // slot 7 is empty
    expect(logsOf(run(m, 1), base.id)).toEqual([`${near.id}: 0`, `${theirs.id}: 0`, `${far.id}: 0`]);   // firmware slot 9 is empty
    expect(near.programDesign).toBe(ids[0]);
    expect(logsOf(run(m, 1), base.id)).toEqual([`${near.id}: 1`, `${theirs.id}: 0`, `${far.id}: 0`]);
    expect([near.programDesign, near.firmware]).toEqual([ids[1], ids[0]]);
    expect([far.programDesign, theirs.programDesign]).toEqual([ids[0], theirs.partsDesign]);
  });

  it('leaves the bot as it was if it has left the dock by the time the order is carried out', async () => {
    // The base asks at tick 1 for the bot it saw at tick 0; ids are stable, so it asks for the right bot, but a bot
    // scrapped by the agent in between is not there to reflash.
    const { m, ids, base } = await withBase(`let id = 0; export function tick(): void { if (now() == 0 && scan() > 0) id = seenId(0); if (now() == 1) logi(1, reflashBot(id, 0)); }`, [[IDLE]]);
    const u = m.spawn(0, ids[0], base.x + 1, base.y);
    run(m, 1);
    m.apply([{ t: 'scrap', faction: 0, unitId: u.id }]);
    expect(logsOf(run(m, 1), base.id)).toEqual(['1: 0']);
  });

  it('a blueprint whose start-up code fails is not loaded: the bot keeps its program and its turn', async () => {
    const bad = `const a = new StaticArray<i32>(4); const x: i32 = a[mapW()]; export function tick(): void {}`;
    const { m, ids, base } = await withBase(`export function tick(): void { if (scan() > 0) reflashBot(seenId(0), 1); }`, [[`export function tick(): void { logi(5, 5); }`], [bad]]);
    const u = m.spawn(0, ids[0], base.x + 1, base.y);
    const recs = run(m, 3);
    expect(u.programDesign).toBe(ids[0]);
    expect(u.reflashUntil).toBe(0);
    expect(logsOf(recs, u.id)).toEqual(['5: 5', '5: 5', '5: 5']);
  });
});

describe('scrap() from a base program', () => {
  it('breaks up a docked bot of its own for ore and cargo, and nothing else', async () => {
    const src = `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT) logi(seenId(i), scrap(seenId(i))); }`;
    const { m, ids, base } = await withBase(src, [[`export function tick(): void { move(E); }`]]);
    const far = m.spawn(0, ids[0], base.x + 4, base.y + 3), theirs = m.spawn(1, await addDesign(m, 1, IDLE), base.x, base.y + 1);
    const near = m.spawn(0, ids[0], base.x + 1, base.y);
    near.ore = 7; near.cargoCrystal = 3;
    const ore = base.ore, crystal = base.crystal;
    const recs = run(m, 1);
    expect(logsOf(recs, base.id)).toEqual([`${theirs.id}: 0`, `${near.id}: 1`, `${far.id}: 0`]);
    expect(m.unit(near.id)).toBeUndefined();
    expect(m.state.wrecks).toEqual([]);
    expect(base.ore).toBe(ore + Math.floor((designCost(BASIC) * RULES.scrapPct) / 100) + 7);
    expect(base.crystal).toBe(crystal + 3);
    expect(recs[0].ev).toEqual([{ type: 'scrapped', id: near.id, faction: 0, x: base.x + 1, y: base.y }]);
    expect(m.state.factions[0].events.filter((e) => e.type === 'scrapped')).toHaveLength(1);
    expect(m.unit(far.id)).toBeDefined();
    expect(m.unit(theirs.id)).toBeDefined();
  });

  it('lets go of what the scrapped bot was towing', async () => {
    const { m, ids, base } = await withBase(`export function tick(): void { if (scan() > 0) scrap(seenId(0)); }`, [[IDLE, { hitch: 1 }]]);
    const u = m.spawn(0, ids[0], base.x + 1, base.y);
    m.state.wrecks.push({ id: 99, faction: 1, designId: ids[0], x: u.x, y: u.y, ore: 0, cargoCrystal: 0, cost: 10, memory: new Uint8Array(4), carriedBy: u.id, partsDesign: ids[0], globals: [], firmware: ids[0] });
    u.towing = 99;
    run(m, 1);
    expect(m.unit(u.id)).toBeUndefined();
    expect(m.state.wrecks[0].carriedBy).toBe(0);
  });
});

describe('seenSlot()', () => {
  it('is the blueprint slot of the program the base believes a bot of its own runs', async () => {
    const src = `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) logi(seenId(i), seenSlot(i)); logi(0, seenSlot(99)); }`;
    const { m, ids, base } = await withBase(src, [[IDLE], [RECV]], { deposits: [{ x: 5, y: 5, kind: 'ore', amount: 50 }] });
    const a = m.spawn(0, ids[0], base.x + 1, base.y), b = m.spawn(0, ids[1], base.x + 2, base.y);
    const stray = m.spawn(0, await addDesign(m, 0, 'export function tick(): void { hp(); }'), base.x, base.y + 2);
    const theirs = m.spawn(1, await addDesign(m, 1, IDLE), base.x, base.y + 1);
    const logs = logsOf(run(m, 1), base.id);
    expect(logs).toContain(`${a.id}: 0`);
    expect(logs).toContain(`${b.id}: 1`);
    expect(logs).toContain(`${stray.id}: -1`);
    expect(logs).toContain(`${theirs.id}: -1`);
    expect(logs).toContain('0: -1');                                // the deposit, and an index past the end
    expect(logs).toHaveLength(6);
  });
});

describe('set_base_program with blueprints', () => {
  async function linked() {
    const m = world(open(30, 12), { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] });
    const lib = await Library.withExamples();
    return { m, lib, tools: new ToolExecutor(lib, { match: m, faction: 0 }) };
  }

  it('sends the blueprints with the program, in order, and remembers them in the library', async () => {
    const { m, lib, tools } = await linked();
    // foreman names the design it expects at each slot: blueprints that put others there are refused.
    expect((await tools.call('set_base_program', { design: 'foreman', blueprints: ['raider', 'miner'] })).text).toMatch(/^not set: "foreman" builds by slot number and expects blueprints 0 miner, 1 relay, 2 raider, 3 heavy: slot 0 should be "miner", not "raider"; slot 1 should be "relay", not "miner"; slot 2 should be "raider", but it is empty; slot 3 should be "heavy", but it is empty/);
    expect(tools.commands).toEqual([]);
    const r = await tools.call('set_base_program', { design: 'base', blueprints: ['raider', 'miner'] });
    expect(r.text).toBe('base program is now "base". Blueprints: 0 raider, 1 miner');
    expect(lib.blueprints).toEqual(['raider', 'miner']);
    expect(m.state.factions[0].blueprints.map((id) => m.designs[id].name)).toEqual(['raider', 'miner']);
    expect(tools.commands).toEqual([{ t: 'baseProgram', faction: 0, designId: m.unit(m.state.factions[0].baseId)!.programDesign, blueprints: m.state.factions[0].blueprints }]);
    // Left out: the base, and the library, keep what they have.
    expect((await tools.call('set_base_program', { design: 'base' })).text).toBe('base program is now "base". Blueprints: 0 raider, 1 miner');
    expect(m.state.factions[0].blueprints.map((id) => m.designs[id].name)).toEqual(['raider', 'miner']);
    expect((await tools.call('set_base_program', { design: 'base', blueprints: [] })).text).toBe('base program is now "base". Blueprints: none (its program cannot build or reflash)');
    expect(m.state.factions[0].blueprints).toEqual([]);
    expect((await tools.call('list_designs', {})).text).toContain('\nblueprints: none\n');
  });

  it('refuses a list that is not bot designs of one\'s own, and changes nothing', async () => {
    const { m, lib, tools } = await linked();
    expect((await tools.call('set_base_program', { design: 'base', blueprints: ['miner', 'base'] })).text).toBe('blueprints: "base" is a base design; this needs a bot design');
    expect((await tools.call('set_base_program', { design: 'base', blueprints: ['nope'] })).text).toMatch(/^blueprints: no design named "nope"/);
    expect((await tools.call('set_base_program', { design: 'base', blueprints: 'miner' })).text).toBe('blueprints must be a list of at most 16 names: blueprints ["a","b","c"]');
    expect((await tools.call('set_base_program', { design: 'base', blueprints: Array(17).fill('miner') })).text).toMatch(/must be a list of at most 16/);
    expect(tools.commands).toEqual([]);
    expect(m.state.factions[0].blueprints).toEqual([]);
    expect(lib.blueprints).toEqual(['miner', 'relay', 'raider', 'heavy', 'fighter']);
  });

  it('holds a design as saved when given: a new version reaches the base only when set_base_program is called again', async () => {
    const { m, lib, tools } = await linked();
    await tools.call('set_base_program', { design: 'base', blueprints: ['miner'] });
    const old = m.state.factions[0].blueprints[0];
    const miner = lib.designs.get('miner')!;
    const saved = await tools.call('save_design', { name: 'miner', kind: 'bot', parts: miner.parts, source: miner.source + '\n// v2' });
    expect(saved.text).toMatch(/Your base still holds the old version as a blueprint: call set_base_program again/);
    expect((await tools.call('save_design', { name: 'other', kind: 'bot', parts: BASIC, source: IDLE })).text).not.toMatch(/blueprint/);
    expect(m.state.factions[0].blueprints).toEqual([old]);
    await tools.call('set_base_program', { design: 'base', blueprints: ['miner'] });
    expect(m.state.factions[0].blueprints[0]).not.toBe(old);
    expect(m.designs[m.state.factions[0].blueprints[0]].source).toMatch(/v2$/);
  });

  it('in prep it only chooses what the base starts with, and the choice is kept in the prep file', async () => {
    const lib = await Library.withExamples();
    const tools = new ToolExecutor(lib);
    expect((await tools.call('set_base_program', { design: 'foreman', blueprints: ['miner', 'relay', 'raider', 'heavy'] })).isError).toBeUndefined();
    expect((await tools.call('set_base_program', { design: 'base', blueprints: ['miner', 'raider'] })).isError).toBeUndefined();
    expect((await tools.call('save_design', { name: 'miner', kind: 'bot', parts: BASIC, source: IDLE })).text).toMatch(/one of your starting blueprints, which are held by name: no need to call set_base_program again/);
    const file = lib.toFile('m');
    expect(file.blueprints).toEqual(['miner', 'raider']);
    expect((await Library.fromFile(file)).blueprints).toEqual(['miner', 'raider']);
    // A file from before blueprints, or naming designs that are not bot designs, loads with what is valid.
    expect((await Library.fromFile({ ...file, blueprints: undefined })).blueprints).toEqual([]);
    expect((await Library.fromFile({ ...file, blueprints: ['raider', 'gone', 'base'] })).blueprints).toEqual(['raider']);
    expect(new Library().toFile('m').blueprints).toBeUndefined();
  });
});

describe('the test bench and base orders', () => {
  it('setBlueprint and queueLength let a test try a base program\'s factory', async () => {
    const lib = await Library.withExamples();
    const r = await runTest(`export function run(): void {
      world(24, 12);
      const b = base(0, 4, 4);
      setBlueprint(0, 0, "miner"); setBlueprint(0, 1, "relay"); setBlueprint(0, 2, "raider");
      setBaseProgram(0, "foreman");
      step(6);
      check(queueLength(0) == 1, "the foreman queued a build");
      step(120);
      check(unitCargoOre(b) < 500, "ore was spent");
      printi(1, queueLength(0));
    }`, [...lib.designs.values()]);
    expect(r.failures).toEqual([]);
    expect(r.passed).toBe(true);
  });

  it('setBlueprint refuses a bad faction, a slot out of order, and what is not a bot design', async () => {
    const lib = await Library.withExamples();
    const r = await runTest(`export function run(): void {
      world(16, 16); base(0, 4, 4);
      setBlueprint(9, 0, "miner"); setBlueprint(0, 1, "miner"); setBlueprint(0, -1, "miner"); setBlueprint(0, 0, "base"); setBlueprint(0, 0, "nope");
      check(queueLength(9) == 0, "no such faction: no queue");
    }`, [...lib.designs.values()]);
    expect(r.failures).toEqual(['faction must be 0..3, got 9', 'setBlueprint: slot must be 0..0 (fill slots in order)', 'setBlueprint: slot must be 0..0 (fill slots in order)', 'design "base" is a base design', 'no design named "nope" in your library']);
  });
});

describe('the foreman example', () => {
  const MAP: MapFile = {
    name: 'foreman', width: 32, height: 14, rows: Array.from({ length: 14 }, () => '.'.repeat(32)),
    deposits: [{ x: 7, y: 4, kind: 'ore', amount: 1500 }, { x: 24, y: 9, kind: 'ore', amount: 1500 }, { x: 5, y: 8, kind: 'crystal', amount: 400 }, { x: 26, y: 5, kind: 'crystal', amount: 400 }],
    sites: [{ x: 2, y: 2 }, { x: 29, y: 11 }],
  };

  it('is in the example library with the blueprints it expects', async () => {
    const lib = await Library.withExamples();
    expect(lib.designs.get('foreman')?.kind).toBe('base');
    expect(lib.blueprints).toEqual(EXAMPLES.filter((e) => e.kind === 'bot').map((e) => e.name));
    expect(lib.blueprints.slice(0, 3)).toEqual(['miner', 'relay', 'raider']);
  });

  it('builds miners and then raiders in a match whose agents never queue a build, and the replay verifies', async () => {
    // Each agent's whole part in the match: choose the foreman at the first wake-up.
    const idle = () => new ScriptedAgent(async (_obs, tools, wake) => { if (wake === 0) await tools.call('set_base_program', { design: 'foreman' }); });
    const r = await runMatch({
      map: MAP, seed: 3, sites: [0, 1], rules: { tickCap: 1500 },
      factions: ['red', 'blue'].map((name) => ({ name, model: 'scripted', prep: null, makeAgent: idle })),
    });
    const replay = parseReplay(r.replay);
    expect((await verifyReplay(replay)).ok).toBe(true);
    const built = replay.ticks.flatMap((t) => t.ev).filter((e) => e.type === 'built');
    const names = (f: number) => built.filter((e) => e.faction === f).map((e) => replay.designs.find((d) => d.id === e.designId)!.name);
    for (const f of [0, 1]) {
      expect(names(f).slice(0, 4)).toEqual(['miner', 'miner', 'miner', 'miner']);
      expect(names(f)).toContain('raider');
    }
    // No build command ever came from an agent.
    expect(replay.wakes.flatMap((w) => w.commands).map((c) => c.t)).toEqual(['baseProgram', 'baseProgram', 'baseProgram', 'baseProgram']);
  });
});
