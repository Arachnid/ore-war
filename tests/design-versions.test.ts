// set_base_program in a match with blueprints left out takes the newest saved version of each it holds, and says
// which versions the base holds (review #8, 2026-12-15: agents called it again after a save and believed the base
// built the new version, while it kept the old one).
import { describe, expect, it } from 'vitest';
import type { Command } from '../src/sim/types';
import { Library } from '../src/harness/library';
import { ToolExecutor } from '../src/harness/tools';
import { BASIC, IDLE, open, world } from './helpers';

const BASE = 'export function tick(): void {}';

async function setUp() {
  const m = world(open(30, 12), { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] });
  const applied: Command[] = [];
  const tools = new ToolExecutor(new Library(), { match: m, faction: 0, applied });
  await tools.call('save_design', { name: 'b', kind: 'base', source: BASE });
  await tools.call('save_design', { name: 'w', kind: 'bot', parts: BASIC, source: IDLE });
  await tools.call('save_design', { name: 'x', kind: 'bot', parts: BASIC, source: IDLE });
  return { m, tools, applied };
}

describe('design versions in a match', () => {
  it('gives the base the newest version of each blueprint when blueprints are left out', async () => {
    const { m, tools, applied } = await setUp();
    expect((await tools.call('set_base_program', { design: 'b', blueprints: ['w', 'x'] })).text).toBe('base program is now "b". Blueprints: 0 w, 1 x');
    const [w1, x1] = m.state.factions[0].blueprints;
    expect((await tools.call('save_design', { name: 'w', kind: 'bot', parts: BASIC, source: IDLE + '\n// v2' })).text).toContain('call set_base_program again');
    expect(m.state.factions[0].blueprints).toEqual([w1, x1]);
    expect((await tools.call('set_base_program', { design: 'b' })).text).toBe('base program is now "b". Blueprints: 0 w v2, 1 x');
    const [w2, x2] = m.state.factions[0].blueprints;
    expect(w2).not.toBe(w1);
    expect(x2).toBe(x1);
    expect(tools.programLabel(w1)).toBe('w v1 (older than saved)');
    // The command carries the ids, so a re-run of the match needs nothing from the library.
    expect(applied.at(-1)).toMatchObject({ t: 'baseProgram', blueprints: [w2, x1] });
  });

  it('leaves the game\'s own command as it was, so old replays play the same', async () => {
    const { m, tools, applied } = await setUp();
    await tools.call('set_base_program', { design: 'b', blueprints: ['w'] });
    const [w1] = m.state.factions[0].blueprints;
    await tools.call('save_design', { name: 'w', kind: 'bot', parts: BASIC, source: IDLE + '\n// v2' });
    // A command recorded before this change, with no blueprints: the base keeps the ids it holds.
    const { blueprints: _, ...old } = applied.at(-1) as Extract<Command, { t: 'baseProgram' }>;
    expect(m.apply([old])[0].ok).toBe(true);
    expect(m.state.factions[0].blueprints).toEqual([w1]);
    expect(tools.programLabel(w1)).toBe('w v1 (older than saved)');
  });

  it('leaves prep as it was: blueprints are held by name', async () => {
    const tools = new ToolExecutor(new Library());
    await tools.call('save_design', { name: 'b', kind: 'base', source: BASE });
    await tools.call('save_design', { name: 'w', kind: 'bot', parts: BASIC, source: IDLE });
    await tools.call('set_base_program', { design: 'b', blueprints: ['w'] });
    expect((await tools.call('set_base_program', { design: 'b' })).text).toBe('base program is now "b". Blueprints: 0 w');
  });

  it('says that queued bots are built as the design was saved when queued', () => {
    const m = world(open(30, 12), { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] });
    const def = new ToolExecutor(new Library(), { match: m, faction: 0 }).defs().find((d) => d.name === 'queue_build')!;
    expect(def.description).toContain('Bots are built as the design was saved when queued; saving it again later does not change them.');
  });
});
