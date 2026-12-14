import { describe, expect, it } from 'vitest';
import { FactionView, observe } from '../src/harness/observe';
import { Library } from '../src/harness/library';
import { ToolExecutor } from '../src/harness/tools';
import { factionSight, restoreView, snapshotView } from '../src/replay/faction';
import { IDLE, addDesign, open, run, world } from './helpers';

// Other factions' units out of sight: where and when one's side last saw them.
describe('last known enemy positions', () => {
  const EAST = `export function tick(): void { move(E); }`;
  async function scene() {
    // Faction 0's base at (2,4) sees 7 cells. An enemy walks east out of its sight; an enemy base stands far off.
    const m = world(open(40, 9), { sites: [{ x: 2, y: 4 }, { x: 37, y: 4 }] });
    const runner = m.spawn(1, await addDesign(m, 1, EAST, { drive: 3 }), 6, 4);
    const sitter = m.spawn(1, await addDesign(m, 1, IDLE), 5, 2);
    const view = new FactionView(0);
    const step = (n: number) => { for (let i = 0; i < n; i++) { m.tick(); view.track(m); } };
    return { m, view, step, runner, sitter };
  }

  it('remembers where an enemy was last seen until its wreck is seen, and a base until its site is seen empty', async () => {
    const { m, view, step, runner, sitter } = await scene();
    step(1);
    expect(view.enemies.get(runner.id)).toMatchObject({ faction: 1, kind: 'bot', tick: 1 });
    step(10);
    expect(runner.x).toBeGreaterThan(12);
    const last = view.enemies.get(runner.id)!;
    expect(last.x).toBeLessThanOrEqual(9);           // the edge of the base's sight
    expect(last.tick).toBeLessThan(m.state.tick);
    expect(view.enemies.get(sitter.id)).toMatchObject({ x: 5, y: 2, tick: m.state.tick }); // still in sight
    // The sitter is destroyed in sight: its wreck, which keeps its id, says it is gone.
    sitter.hp = 0;
    step(1);
    expect(view.enemies.has(sitter.id)).toBe(false);
    expect(view.enemies.has(runner.id)).toBe(true);
    // A snapshot keeps the memory.
    const snap = m.snapshot(), before = [...m.recall(0).enemies.values()].map((e) => ({ ...e }));
    m.recall(0).enemies.clear();
    m.restore(snap);
    expect([...m.recall(0).enemies.values()]).toEqual(before);
  });

  it('lists them in the report, marks them on read_map and draws them in the faction view', async () => {
    const { m, view, step, runner } = await scene();
    step(11);
    const lib = new Library();
    const o = observe(m, view, lib, { image: true });
    const part = o.parts!.find((p) => p.key === 'lastseen')!.text;
    const last = view.enemies.get(runner.id)!;
    expect(part).toMatch(/^Other factions' units last seen, out of sight now \(1\)\./);
    expect(part).toMatch(new RegExp(`^${runner.id} +.*\\(faction 1\\) +bot +${last.x} +${last.y} +\\d+ +tick ${last.tick}$`, 'm'));
    expect(o.data.lastSeen).toEqual([last]);
    expect(o.png!.length).toBeGreaterThan(0);
    const map = (await new ToolExecutor(lib, { match: m, faction: 0 }).call('read_map', {})).text;
    const row = map.split('\n').find((l) => l.startsWith(String(last.y).padStart(3) + ' '))!;
    expect(row[4 + last.x - Number(/x (\d+)\.\./.exec(map)![1])]).toBe('e');
    const sight = factionSight(m, view);
    expect(sight.ghosts).toContainEqual({ id: runner.id, x: last.x, y: last.y, tick: last.tick, design: '', faction: 1, kind: 'bot' });
    expect(restoreView(0, snapshotView(view)).enemies.get(runner.id)).toEqual(last);
  });

  it('marks an enemy base as E, listed before bots', async () => {
    const m = world(open(20, 9), { sites: [{ x: 2, y: 4 }, { x: 8, y: 4 }] });
    const view = new FactionView(0);
    m.tick(); view.track(m);
    const baseId = m.state.factions[1].baseId;
    expect(view.enemies.get(baseId)).toMatchObject({ kind: 'base', x: 8, y: 4 });
    const map = (await new ToolExecutor(new Library(), { match: m, faction: 0 }).call('read_map', {})).text;
    expect(map).toMatch(/^ {2}4 .*E/m);
    // Destroyed: its site, in plain view, is empty, and it is dropped.
    m.unit(baseId)!.hp = 0;
    m.tick(); m.tick(); view.track(m);
    expect(view.enemies.has(baseId)).toBe(false);
  });
});
