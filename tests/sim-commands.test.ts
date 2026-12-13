import { describe, expect, it } from 'vitest';
import { loadMap } from '../src/sim/map';
import { Match } from '../src/sim/sim';
import { designCost, RULES } from '../src/config';
import { BASIC, IDLE, addDesign, open, world } from './helpers';

const COST = designCost(BASIC);
const bytes = (n: number) => Array.from({ length: n }, (_, i) => i & 255);

describe('simulator commands: what the game refuses', () => {
  it('refuses commands from a faction that is not in the match or has no base', () => {
    const m = world(open(12, 12));
    expect(m.apply([{ t: 'cancel', faction: 7, index: 0 }])[0]).toEqual({ ok: false, error: 'faction is not in the match' });
    const map = loadMap({ name: 't', width: 12, height: 12, rows: open(12, 12), deposits: [], sites: [] }, 0);
    const bare = new Match({ map, seed: 1, factions: [{ name: 'a', site: null }] });
    expect(bare.apply([{ t: 'cancel', faction: 0, index: 0 }])[0]).toEqual({ ok: false, error: 'faction has no base' });
  });

  it('a build needs a bot design of the faction\'s own, and data of at most 256 bytes', async () => {
    const m = world(open(12, 12));
    const mine = await addDesign(m, 0, IDLE);
    const theirs = await addDesign(m, 1, IDLE + ' ');
    const base = await addDesign(m, 0, IDLE + '  ', {}, 'base');
    expect(m.apply([{ t: 'build', faction: 0, designId: theirs, initData: [] }])[0]).toEqual({ ok: false, error: 'no such design' });
    expect(m.apply([{ t: 'build', faction: 0, designId: 999, initData: [] }])[0]).toEqual({ ok: false, error: 'no such design' });
    expect(m.apply([{ t: 'build', faction: 0, designId: base, initData: [] }])[0].error).toMatch(/is a base design, not a bot design/);
    expect(m.apply([{ t: 'build', faction: 0, designId: mine, initData: bytes(257) }])[0].error).toMatch(/256 bytes/);
    expect(m.apply([{ t: 'build', faction: 0, designId: mine, initData: [], firmware: theirs }])[0]).toEqual({ ok: false, error: 'no such design' });
    expect(m.apply([{ t: 'build', faction: 0, designId: mine, initData: [], firmware: mine, firmwareData: bytes(257) }])[0].error).toMatch(/firmware data is limited/);
    expect(m.state.factions[0].queue).toEqual([]);
    expect(m.apply([{ t: 'build', faction: 0, designId: mine, initData: bytes(256) }])[0].ok).toBe(true);
    expect(m.state.factions[0].queue).toHaveLength(1);
  });

  it('a base program must be a base design', async () => {
    const m = world(open(12, 12));
    const bot = await addDesign(m, 0, IDLE);
    expect(m.apply([{ t: 'baseProgram', faction: 0, designId: bot }])[0].error).toMatch(/is a bot design, not a base design/);
  });

  it('cancelling a build not yet started changes nothing else; cancelling one under way gives its ore back', async () => {
    const m = world(open(12, 12));
    const d = await addDesign(m, 0, IDLE);
    const base = m.unit(m.state.factions[0].baseId)!;
    const ore = base.ore;
    m.apply([{ t: 'build', faction: 0, designId: d, initData: [] }, { t: 'build', faction: 0, designId: d, initData: [] }]);
    m.tick();
    expect(base.ore).toBe(ore - COST);
    expect(m.state.factions[0].queue[0].started).toBe(true);
    expect(m.state.factions[0].queue[1].started).toBe(false);
    expect(m.apply([{ t: 'cancel', faction: 0, index: 5 }])[0]).toEqual({ ok: false, error: 'no build at position 5' });
    expect(m.apply([{ t: 'cancel', faction: 0, index: 1 }])[0].ok).toBe(true);
    expect(base.ore).toBe(ore - COST);
    expect(m.apply([{ t: 'cancel', faction: 0, index: 0 }])[0].ok).toBe(true);
    expect(base.ore).toBe(ore);
    expect(m.state.factions[0].queue).toEqual([]);
  });

  it('a build waits for ore instead of going into debt', async () => {
    const m = world(open(12, 12));
    const d = await addDesign(m, 0, IDLE);
    const base = m.unit(m.state.factions[0].baseId)!;
    base.ore = COST - 1;
    m.apply([{ t: 'build', faction: 0, designId: d, initData: [] }]);
    for (let i = 0; i < 5; i++) m.tick();
    expect(base.ore).toBe(COST - 1);
    expect(m.state.factions[0].queue[0].started).toBe(false);
    base.ore = COST;
    m.tick();
    expect(base.ore).toBe(0);
    expect(m.state.factions[0].queue[0].started).toBe(true);
  });

  it('a finished build waits while every cell around the base is taken', async () => {
    const rows = open(9, 9);
    // Base at (1,1): wall in every neighbour except (2,2), which a bot already holds.
    rows[0] = '#########'; rows[1] = '#.#......'; rows[2] = '##.......';
    const m = world(rows, { sites: [{ x: 1, y: 1 }, { x: 7, y: 7 }] });
    const d = await addDesign(m, 0, IDLE);
    const blocker = m.spawn(0, d, 2, 2);
    m.apply([{ t: 'build', faction: 0, designId: d, initData: [] }]);
    const ticks = Math.ceil(COST / RULES.buildRate) + 3;
    for (let i = 0; i < ticks; i++) m.tick();
    expect(m.state.factions[0].queue).toHaveLength(1);
    expect(m.state.factions[0].queue[0].progress).toBeGreaterThanOrEqual(COST);
    expect(m.state.units.filter((u) => u.faction === 0 && u.kind === 'bot').map((u) => u.id)).toEqual([blocker.id]);
  });

  it('reflash, set_data and scrap need a docked bot of one\'s own; data is limited to 256 bytes', async () => {
    const m = world(open(14, 14), { sites: [{ x: 2, y: 2 }, { x: 11, y: 11 }] });
    const d = await addDesign(m, 0, IDLE);
    const base1 = await addDesign(m, 0, IDLE + ' ', {}, 'base');
    const theirs = await addDesign(m, 1, IDLE + '  ');
    const docked = m.spawn(0, d, 3, 3), far = m.spawn(0, d, 8, 8), foreign = m.spawn(1, theirs, 3, 2);
    for (const t of ['scrap', 'setData', 'reflash'] as const) {
      const extra = t === 'scrap' ? {} : t === 'setData' ? { initData: [] } : { designId: d };
      expect(m.apply([{ t, faction: 0, unitId: far.id, ...extra } as never])[0].error).toBe('the bot is not docked at your base');
      expect(m.apply([{ t, faction: 0, unitId: foreign.id, ...extra } as never])[0].error).toBe('no such bot of yours');
      expect(m.apply([{ t, faction: 0, unitId: m.state.factions[0].baseId, ...extra } as never])[0].error).toBe('no such bot of yours');
    }
    expect(m.apply([{ t: 'setData', faction: 0, unitId: docked.id, initData: bytes(257) }])[0].error).toMatch(/256 bytes/);
    expect(m.apply([{ t: 'reflash', faction: 0, unitId: docked.id, designId: base1 }])[0].error).toMatch(/base design/);
    expect(m.apply([{ t: 'reflash', faction: 0, unitId: docked.id, designId: d, initData: bytes(257) }])[0].error).toMatch(/256 bytes/);
    expect(m.apply([{ t: 'reflash', faction: 0, unitId: docked.id, designId: d, firmware: theirs }])[0].error).toBe('no such design');
    expect(m.unit(docked.id)!.reflashUntil).toBe(0);
    expect(m.apply([{ t: 'setData', faction: 0, unitId: docked.id, initData: [300, 1] }])[0].ok).toBe(true);
    expect(m.unit(docked.id)!.initData).toEqual([300 & 255, 1]);
  });

  it('scrapping a bot that tows a wreck lets the wreck go', async () => {
    const m = world(open(14, 14), { sites: [{ x: 2, y: 2 }, { x: 11, y: 11 }] });
    const d = await addDesign(m, 0, IDLE, { hitch: 1 });
    const bot = m.spawn(0, d, 3, 3);
    const victim = m.spawn(1, await addDesign(m, 1, IDLE + ' '), 6, 6);
    victim.hp = 0;
    m.tick();
    const w = m.state.wrecks[0];
    expect(w).toBeDefined();
    w.carriedBy = bot.id; bot.towing = w.id;
    expect(m.apply([{ t: 'scrap', faction: 0, unitId: bot.id }])[0].ok).toBe(true);
    expect(m.unit(bot.id)).toBeUndefined();
    expect(w.carriedBy).toBe(0);
  });
});

describe('simulator set-up errors', () => {
  it('refuses a faction whose site the map lacks', () => {
    const map = loadMap({ name: 't', width: 12, height: 12, rows: open(12, 12), deposits: [], sites: [{ x: 2, y: 2 }] }, 1);
    expect(() => new Match({ map, seed: 1, factions: [{ name: 'a', site: 0 }, { name: 'b', site: 3 }] })).toThrow(/starting site 3/);
  });

  it('refuses a second base, a base on a taken cell, and a bot of a base design or on a taken cell', async () => {
    const m = world(open(12, 12));
    const b0 = m.unit(m.state.factions[0].baseId)!;
    expect(() => m.addBase(0, 5, 5)).toThrow(/already has a base/);
    const bot = await addDesign(m, 0, IDLE), base = await addDesign(m, 0, IDLE + ' ', {}, 'base');
    expect(() => m.spawn(0, base, 5, 5)).toThrow(/not a bot design/);
    expect(() => m.spawn(0, 999, 5, 5)).toThrow(/not a bot design/);
    expect(() => m.spawn(0, bot, b0.x, b0.y)).toThrow(/not free/);
  });
});
