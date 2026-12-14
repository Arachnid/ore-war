import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { HARNESS, PARTS, RULES } from '../src/config';
import { COLOURS } from '../src/palette';
import { loadMap } from '../src/sim/map';
import { Match } from '../src/sim/sim';
import type { Command, MapFile, TickRecord, Unit } from '../src/sim/types';
import { FactionView, MAP_KEY, IMAGE_LEGEND, knownRows, observe } from '../src/harness/observe';
import { Library } from '../src/harness/library';
import { gameRules } from '../src/harness/prompt';
import { apiReference } from '../src/bot/prelude';
import { ReplayWriter, packLines } from '../src/replay/writer';
import { MatchRecorder } from '../src/replay/record';
import { parseReplay } from '../src/replay/reader';
import { verifyReplay } from '../src/replay/verify';
import { Resim } from '../src/replay/resim';
import { REPLAY_VERSION } from '../src/replay/format';
import { runTest } from '../src/bench/testbench';
import { addDesign, BASIC, IDLE, logsOf, open, run, tell, wasmOf, world } from './helpers';

// Level 2 fires on 300 Wt, so two shots fit in a level 1 battery.
const DMG = PARTS.weapon.damage[2], SHOT = PARTS.weapon.energy[2], FULL = PARTS.battery.capacity[1];
const at = (m: Match, x: number, y: number) => y * m.map.width + x;
/** `rows` with a '^' put in at each (x, y). */
const plant = (rows: string[], ...cells: [number, number][]) => {
  const out = [...rows];
  for (const [x, y] of cells) out[y] = out[y].slice(0, x) + '^' + out[y].slice(x + 1);
  return out;
};
/** Shoots (x, y) every tick, and logs what fired() and terrain() said first. */
const feller = (x: number, y: number, extra = '') => `export function tick(): void { logi(1, fired()); logi(2, terrain(${x}, ${y})); fireAt(${x}, ${y}); ${extra} }`;

describe('forest on the map', () => {
  const file = (rows: string[], o: Partial<MapFile> = {}): MapFile => ({ name: 't', width: 8, height: 8, rows, deposits: [], sites: [{ x: 0, y: 0 }], ...o });
  it("reads '^' as a forest cell with the rules' hit points", () => {
    const m = loadMap(file(plant(open(8, 8), [2, 1])), 1);
    expect(m.forest[1 * 8 + 2]).toBe(RULES.forestHp);
    expect(m.forest.reduce((a, b) => a + b, 0)).toBe(RULES.forestHp);
    expect(m.walls[1 * 8 + 2] + m.water[1 * 8 + 2]).toBe(0);
  });
  it('refuses a site or a deposit in a forest', () => {
    const rows = plant(open(8, 8), [2, 1]);
    expect(() => loadMap(file(rows, { sites: [{ x: 2, y: 1 }] }), 1)).toThrow('site 0 at (2,1) is in a forest');
    expect(() => loadMap(file(rows, { deposits: [{ x: 2, y: 1, kind: 'ore', amount: 5 }] }), 1)).toThrow('deposit 0 at (2,1) is in a forest');
  });
});

describe('forest rules', () => {
  it('stops a bot moving into it', async () => {
    const m = world(plant(open(10, 8), [5, 3]));
    const bot = m.spawn(0, await addDesign(m, 0, 'export function tick(): void { logi(1, moved()); move(E); }'), 4, 3);
    const recs = run(m, 8);
    expect(bot.x).toBe(4);
    expect(logsOf(recs, bot.id)).not.toContain('1: 1');
  });

  it('blocks sight and a shot at a unit behind it; the same scene without it does not', async () => {
    // The shooter learns its target's id by touch, then scans and fires at it every tick.
    const SHOOT = `let t: i32 = 0; export function tick(): void { if (touchCount() > 0) t = touchByte(0, 0) | (touchByte(0, 1) << 8); logi(1, scan()); if (t) fire(t); }`;
    const scene = async (rows: string[]) => {
      const m = world(rows, { sites: [{ x: 1, y: 6 }, { x: 10, y: 6 }] });
      const shooter = m.spawn(0, await addDesign(m, 0, SHOOT, { weapon: 1 }), 3, 2);
      const target = m.spawn(1, await addDesign(m, 1, IDLE), 5, 2);
      tell(m, shooter, [target.id & 255, target.id >> 8]);
      const recs = run(m, 3);
      return { target, recs, scans: logsOf(recs, shooter.id) };
    };
    const blocked = await scene(plant(open(12, 8), [4, 2]));
    expect(blocked.scans).toEqual(['1: 0', '1: 0', '1: 0']);
    expect(blocked.recs.flatMap((r) => r.shots)).toEqual([]);
    expect(blocked.target.hp).toBe(PARTS.armour.hp[1]);
    const clear = await scene(open(12, 8));
    expect(clear.scans[0]).toBe('1: 1');
    expect(clear.target.hp).toBeLessThan(PARTS.armour.hp[1]);
  });

  it('fireAt on a forest cell in range takes the weapon\'s damage from it, costs a shot\'s energy and counts as fired', async () => {
    const m = world(plant(open(10, 8), [5, 3]));
    const bot = m.spawn(0, await addDesign(m, 0, feller(5, 3), { weapon: 2, battery: 2 }), 3, 3);
    const recs = run(m, 2);
    expect(recs[0].trees).toEqual([[5, 3, RULES.forestHp - DMG]]);
    expect(recs[0].chops).toEqual([[bot.id, 5, 3, DMG]]); // who shot it, for the viewer's tracer and turret
    expect(recs[0].shots).toEqual([]);
    expect(m.map.forest[at(m, 5, 3)]).toBe(RULES.forestHp - 2 * DMG);
    expect(logsOf(recs, bot.id)).toEqual(['1: 0', '2: 5', '1: 1', '2: 5']);
    // two shots, less what the plant put back in the second tick and what the program's steps cost
    const charge = m.chargeOf(bot);
    const full = PARTS.battery.capacity[2];
    expect(charge).toBeLessThanOrEqual(full - 2 * SHOT + PARTS.plant.watts[1]);
    expect(charge).toBeGreaterThanOrEqual(full - 2 * SHOT + PARTS.plant.watts[1] - 2);
  });

  it('a shot out of range, with no clear line, or at a cell with no forest does nothing and costs nothing', async () => {
    // (7,1) is out of range 2; (5,3) is behind a mountain; (5,5) behind another forest; (4,6) is open ground; (-1,0) is off the map.
    const rows = plant(open(10, 8), [7, 1], [5, 3], [4, 5], [5, 5]);
    rows[3] = rows[3].slice(0, 4) + '#' + rows[3].slice(5);
    const m = world(rows, { sites: [{ x: 0, y: 7 }, { x: 9, y: 7 }] });
    const bots: Unit[] = [];
    for (const [x, y, tx, ty] of [[4, 1, 7, 1], [3, 3, 5, 3], [3, 5, 5, 5], [3, 6, 4, 6], [0, 0, -1, 0]])
      bots.push(m.spawn(0, await addDesign(m, 0, feller(tx, ty), { weapon: 1 }), x, y));
    const recs = run(m, 3);
    expect(recs.every((r) => r.trees === undefined && r.chops === undefined)).toBe(true);
    for (const [x, y] of [[7, 1], [5, 3], [5, 5]]) expect(m.map.forest[at(m, x, y)]).toBe(RULES.forestHp);
    for (const b of bots) {
      expect(logsOf(recs, b.id).filter((l) => l.startsWith('1:'))).toEqual(['1: 0', '1: 0', '1: 0']);
      expect(m.chargeOf(b)).toBeGreaterThanOrEqual(FULL - 1);
    }
  });

  it('a bot without the charge for a shot does not fire at a tree', async () => {
    const m = world(plant(open(10, 8), [5, 3]));
    const bot = m.spawn(0, await addDesign(m, 0, feller(5, 3), { weapon: 1 }), 3, 3);
    m.setCharge(bot, 0);
    const recs = run(m, 3);
    expect(recs.every((r) => r.trees === undefined)).toBe(true);
    expect(logsOf(recs, bot.id).filter((l) => l.startsWith('1:'))).toEqual(['1: 0', '1: 0', '1: 0']);
  });

  it('a forest at 0 hit points is open ground from the end of the tick: seen as open, walked into', async () => {
    const m = world(plant(open(10, 8), [4, 3]));
    m.map.forest[at(m, 4, 3)] = DMG; // one shot left in it
    const bot = m.spawn(0, await addDesign(m, 0, feller(4, 3, 'move(E);'), { weapon: 1 }), 3, 3);
    const recs = run(m, 2);
    expect(recs[0].trees).toEqual([[4, 3, 0]]);
    expect(recs[1].trees).toBeUndefined(); // a shot at the open cell does nothing
    expect(m.map.forest[at(m, 4, 3)]).toBe(0);
    expect(logsOf(recs, bot.id)).toEqual(['1: 0', '2: 5', '1: 1', '2: 0']);
    expect(bot.x).toBe(4);
  });

  it('two bots shooting one tree in a tick add their damage, and it falls once, in one record', async () => {
    const m = world(plant(open(10, 8), [4, 3], [4, 4]));
    m.map.forest[at(m, 4, 3)] = DMG + 1;
    const a = await addDesign(m, 0, feller(4, 3), { weapon: 2, battery: 2 }), b = await addDesign(m, 0, feller(4, 4), { weapon: 2, battery: 2 });
    const u = [m.spawn(0, a, 3, 3), m.spawn(0, a, 5, 3), m.spawn(0, b, 3, 4), m.spawn(0, b, 5, 4)];
    const recs = run(m, 2);
    expect(recs[0].trees).toEqual([[4, 3, 0], [4, 4, RULES.forestHp - 2 * DMG]]);
    expect(recs[1].trees).toEqual([[4, 4, RULES.forestHp - 4 * DMG]]);
    // Every shot is its own chop, though the tree has one record (in the order the units acted).
    const sorted = (c?: number[][]) => [...(c ?? [])].sort((p, q) => p[0] - q[0]);
    expect(sorted(recs[0].chops)).toEqual(sorted([[u[0].id, 4, 3, DMG], [u[1].id, 4, 3, DMG], [u[2].id, 4, 4, DMG], [u[3].id, 4, 4, DMG]]));
    expect(sorted(recs[1].chops)).toEqual(sorted([[u[2].id, 4, 4, DMG], [u[3].id, 4, 4, DMG]])); // none at the felled tree
  });

  it('a bot fires once a tick: fire and fireAt share the one shot', async () => {
    const m = world(plant(open(10, 8), [4, 3]));
    const bot = m.spawn(0, await addDesign(m, 0, 'export function tick(): void { logi(1, fireAt(4, 3)); logi(2, fire(1234)); logi(3, fireAt(4, 3)); }', { weapon: 1 }), 3, 3);
    const unarmed = m.spawn(0, await addDesign(m, 0, 'export function tick(): void { logi(1, fireAt(4, 3)); }'), 3, 4);
    const recs = run(m, 1);
    expect(logsOf(recs, bot.id)).toEqual(['1: 1', '2: 0', '3: 0']);
    expect(logsOf(recs, unarmed.id)).toEqual(['1: 0']);
    expect(recs[0].trees).toEqual([[4, 3, RULES.forestHp - DMG]]);
  });
});

describe('forest as remembered', () => {
  // A wide map: the base of faction 0 at the far left, the tree far from it, faction 1's base far right.
  const TREE: [number, number] = [40, 6];
  const walk = (dir: string, until: number) => `export function tick(): void { logi(1, terrain(40, 6)); if (now() < ${until}) move(${dir}); }`;
  const LOOKER = 'export function tick(): void { logi(1, terrain(40, 6)); }';

  it('a faction and its bots read a tree felled out of their sight as forest until they see the cell again', async () => {
    // Range radio, as in older replays: contact depends on distance and a relay bridges it.
    const m = world(plant(open(60, 12), TREE), { sites: [{ x: 1, y: 1 }, { x: 58, y: 10 }], rules: { radio: 'range' } });
    const c = at(m, ...TREE);
    const base = await addDesign(m, 0, 'export function tick(): void { logi(7, terrain(40, 6)); }', {}, 'base');
    expect(m.apply([{ t: 'baseProgram', faction: 0, designId: base }])[0].ok).toBe(true);
    // An eye in contact sees the tree and walks away west; then one out of contact sees it and walks away east.
    const linked = m.spawn(0, await addDesign(m, 0, walk('W', 30), { antenna: 3 }), 38, 6);
    run(m, 1);
    expect(m.knownTo(0)[c]).toBe(2);
    run(m, 30);
    const lonely = m.spawn(0, await addDesign(m, 0, walk('E', 61)), 42, 8);
    run(m, 30);
    expect([linked.x, lonely.x, linked.linked, lonely.linked]).toEqual([28, 52, true, false]);
    expect(m.knownBy(lonely.id)![c]).toBe(2);
    // Out of everyone's sight, faction 1 cuts it down.
    m.map.forest[c] = DMG;
    const axe = m.spawn(1, await addDesign(m, 1, feller(...TREE), { weapon: 1 }), 42, 6);
    const felled = run(m, 2);
    expect(felled[0].trees).toEqual([[...TREE, 0]]);
    expect(m.knownBy(axe.id)![c]).toBe(1); // the bot that saw it fall knows
    const last = (recs: TickRecord[], id: number, tag: number) => logsOf(recs, id).filter((l) => l.startsWith(`${tag}:`)).pop();
    const baseId = m.state.factions[0].baseId;
    expect([last(felled, linked.id, 1), last(felled, lonely.id, 1), last(felled, baseId, 7)]).toEqual(['1: 5', '1: 5', '7: 5']);
    // The report, the map tool and the image say forest too.
    const view = new FactionView(0);
    view.track(m);
    const row = (mm: Match) => knownRows(mm, 0, 0, 6, 59, 6)[0].slice(4);
    expect(row(m)[40]).toBe('^');
    const png = PNG.sync.read(Buffer.from(observe(m, view, await Library.withExamples(), { image: true }).png!));
    const C = HARNESS.image.cell, i = ((6 * C + (C >> 1)) * png.width + 40 * C + (C >> 1)) * 4;
    expect((png.data[i] << 16) | (png.data[i + 1] << 8) | png.data[i + 2]).toBe(COLOURS.forest);

    // A bot in contact sees the cell again: the faction's map says open, and the base's program reads it so.
    m.spawn(0, await addDesign(m, 0, LOOKER, { antenna: 3 }), 39, 8);
    const seen = run(m, 2);
    expect(m.knownTo(0)[c]).toBe(1);
    expect(last(seen, baseId, 7)).toBe('7: 0');
    expect(row(m)[40]).toBe('.');
    // The eye out of contact, linked at last through a relay, brings home its older news: it does not undo what the
    // faction knows. And nothing comes down the link to it: it still reads forest.
    m.spawn(0, await addDesign(m, 0, IDLE, { antenna: 3 }), lonely.x, lonely.y - 1);
    const home = run(m, 2);
    expect(lonely.linked).toBe(true);
    expect(m.knownTo(0)[c]).toBe(1);
    expect(last(home, lonely.id, 1)).toBe('1: 5');
  });

  it('a bot docked at its base takes in the faction\'s newer knowledge of a tree', async () => {
    const m = world(plant(open(20, 8), [8, 3]), { sites: [{ x: 1, y: 3 }, { x: 18, y: 6 }] });
    const c = at(m, 8, 3);
    // It sees the tree, then goes home to dock.
    const bot = m.spawn(0, await addDesign(m, 0, 'export function tick(): void { logi(1, terrain(8, 3)); if (posX() > 2) move(W); }'), 6, 3);
    run(m, 4);
    expect([bot.x, m.knownBy(bot.id)![c]]).toEqual([4, 2]);
    // Out of its sight the tree goes, and a bot in contact sees that it has.
    m.map.forest[c] = 0;
    m.spawn(0, await addDesign(m, 0, IDLE, { antenna: 3 }), 9, 4);
    run(m, 1);
    expect([m.knownTo(0)[c], m.knownBy(bot.id)![c]]).toEqual([1, 2]);
    const recs = run(m, 9);
    expect(bot.x).toBe(2);
    expect(m.knownBy(bot.id)![c]).toBe(1);
    expect(logsOf(recs, bot.id).pop()).toBe('1: 0');
  });

  it('pathDir goes round forest it knows of; teach gives a bot the trees too', async () => {
    const PATH = 'export function tick(): void { logi(1, pathDir(7, 3)); logi(2, terrain(4, 3)); }';
    const scene = async (rows: string[]) => {
      const m = world(rows, { sites: [{ x: 0, y: 0 }, { x: 9, y: 7 }] });
      const bot = m.spawn(0, await addDesign(m, 0, PATH), 3, 3);
      m.teach(bot.id);
      return { m, bot, logs: logsOf(run(m, 1), bot.id) };
    };
    const woods = await scene(plant(open(10, 8), [4, 2], [4, 3], [4, 4], [8, 0]));
    expect(['1: 0', '1: 2']).toContain(woods.logs[0]);
    expect(woods.logs[1]).toBe('2: 5');
    expect(woods.m.knownBy(woods.bot.id)![at(woods.m, 8, 0)]).toBe(2); // out of its sight, known from teach
    expect((await scene(open(10, 8))).logs).toEqual(['1: 1', '2: 0']);
  });
});

describe('forest in the rulebook and the reports', () => {
  it('has a symbol, a colour, a rule and fireAt in the API', () => {
    expect(MAP_KEY).toContain("'^' forest");
    expect(IMAGE_LEGEND).toMatch(/green is forest/);
    const text = gameRules(RULES);
    expect(text).toContain('fireAt(x, y)');
    expect(text).toContain(`${RULES.forestHp} hit points`);
    expect(text).toContain('FOREST=5');
    expect(apiReference()).toMatch(/fireAt\(x: i32, y: i32\): i32/);
    expect(apiReference()).toMatch(/5 \(FOREST\)/);
  });
});

describe('forest in the test bench', () => {
  it('plants a tree, and reads its hit points as bots shoot it', async () => {
    const src = feller(5, 3);
    const designs = [{ name: 'axe', kind: 'bot' as const, parts: { ...BASIC, weapon: 2, battery: 2 }, source: src, wasm: await wasmOf(src) }];
    const r = await runTest(`export function run(): void {
      world(10, 8); forest(5, 3);
      check(forestHp(5, 3) == ${RULES.forestHp}, 'planted'); check(forestHp(4, 3) == 0, 'open');
      check(forestHp(-1, 3) == 0, 'off the map'); forest(-1, 3);
      const a = spawn('axe', 0, 3, 3);
      check(spawn('axe', 0, 5, 3) == 0, 'no bot in a tree');
      step(2);
      check(forestHp(5, 3) == ${RULES.forestHp - 2 * DMG}, 'two shots');
      printi(1, forestHp(5, 3));
    }`, designs);
    expect(r.error).toBeUndefined();
    expect(r.failures).toEqual(['cell (5,3) is not free']);
    expect(r.output.at(-1)).toBe(`1: ${RULES.forestHp - 2 * DMG}`);
  });
});

describe('forest in replays', () => {
  // Bots that wander and shoot at the cell east of them: some of them hit trees, some fell them.
  const LUMBER = `export function tick(): void { fireAt(posX() + 1, posY()); fireAt(posX(), posY() - 1); move(random() & 3); }`;
  const rows = open(24, 16).map((r, y) => (y >= 2 && y <= 13 ? r.slice(0, 6) + '^^^^' + r.slice(10, 14) + '^^^^' + r.slice(18) : r));
  const MAP: MapFile = { name: 'woods', width: 24, height: 16, rows, deposits: [], sites: [{ x: 2, y: 3 }, { x: 21, y: 12 }] };

  async function record(version?: number, map: MapFile = MAP): Promise<{ bytes: Uint8Array; forests: Uint8Array[] }> {
    const m = new Match({ map: loadMap(map, 2), seed: 7, factions: [{ name: 'a', site: 0 }, { name: 'b', site: 1 }], rules: { memKeyframe: 100, base: { ...RULES.base, startCrystal: 200 } } });
    const w = new ReplayWriter(), r = new MatchRecorder(w, m);
    r.header(map, 7, [{ name: 'a', site: 0, model: 'scripted' }, { name: 'b', site: 1, model: 'scripted' }]);
    const wasm = await wasmOf(LUMBER);
    for (const f of [0, 1]) r.design(m.registerDesign({ faction: f, name: 'lumber', kind: 'bot', parts: { ...BASIC, weapon: 1, battery: 3, plant: 3 }, source: LUMBER, wasm }));
    const cmds: Command[] = [0, 1].flatMap((f) => [1, 2, 3, 4].map((): Command => ({ t: 'build', faction: f, designId: f })));
    r.commands(cmds); m.apply(cmds);
    const forests = [m.map.forest.slice()];
    for (let i = 0; i < 300; i++) { r.tick(m.tick()); forests.push(m.map.forest.slice()); }
    r.end();
    const lines = w.lines();
    if (version !== undefined) for (const l of lines) if (l.k === 'header') l.version = version;
    return { bytes: packLines(lines), forests };
  }

  it('records each tick\'s changed trees, verifies, and re-simulates the same forest at any tick', async () => {
    const { bytes, forests } = await record();
    const replay = parseReplay(bytes);
    expect(replay.header.version).toBe(REPLAY_VERSION);
    const changes = replay.ticks.flatMap((t) => t.trees ?? []);
    expect(changes.length).toBeGreaterThan(0);
    expect(changes.some((c) => c[2] === 0)).toBe(true); // at least one tree fell
    // Each tree's loss in a tick is the damage of the shots recorded at it, each from a bot of the match.
    const before = loadMap(MAP, 2).forest;
    for (const t of replay.ticks) {
      const lost = new Map<number, number>();
      for (const [from, x, y, dmg] of t.chops ?? []) {
        expect(t.units.some((u) => u[0] === from && u[1] === 0)).toBe(true);
        lost.set(y * 24 + x, (lost.get(y * 24 + x) ?? 0) + dmg);
      }
      expect(new Set((t.trees ?? []).map(([x, y]) => y * 24 + x))).toEqual(new Set(lost.keys()));
      for (const [x, y, hp] of t.trees ?? []) { expect(hp).toBe(Math.max(0, before[y * 24 + x] - lost.get(y * 24 + x)!)); before[y * 24 + x] = hp; }
    }
    // The records alone rebuild the forest at every tick, as a viewer would.
    const forest = loadMap(MAP, 2).forest;
    replay.ticks.forEach((t, i) => {
      for (const [x, y, hp] of t.trees ?? []) forest[y * 24 + x] = hp;
      expect(forest).toEqual(forests[i + 1]);
    });
    expect((await verifyReplay(replay)).ok).toBe(true);
    const re = new Resim(replay, { snapshotEvery: 50 });
    for (const t of [300, 120, 260, 7, 0, 151]) expect(re.seekTick(t).map.forest, `tick ${t}`).toEqual(forests[t]);
    expect(re.verifyAll().mismatches).toEqual([]);
    // The faction view knows which cells it has seen as forest.
    const view = re.factionView(299, 0);
    expect(view.known.some((k) => k === 2)).toBe(true);
  });

  it('a version 6 replay, from before forests, still loads and verifies; older ones do not', async () => {
    const plain = { ...MAP, rows: open(24, 16) };
    const { bytes } = await record(6, plain);
    const replay = parseReplay(bytes);
    expect(replay.header.version).toBe(6);
    expect(replay.ticks.every((t) => t.trees === undefined)).toBe(true);
    expect(await verifyReplay(replay)).toMatchObject({ ok: true });
    const old = (await record(5, plain)).bytes, newer = (await record(REPLAY_VERSION + 1, plain)).bytes;
    expect(() => parseReplay(old)).toThrow(/version 5.*rules have changed/);
    expect(() => parseReplay(newer)).toThrow(/version 8; this program reads versions 6 to 7$/);
  });
});
