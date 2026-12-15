// What the bot API docs and tool answers promise, checked against the sim (trace review, 2026-12-15: agents wrote
// false rules into their notes where the docs were vague).
import { describe, expect, it } from 'vitest';
import { RULES } from '../src/config';
import type { TickRecord } from '../src/sim/types';
import { addDesign, logsOf as logLines, open, run, world } from './helpers';

// The values logged with logi(0, v).
const logsOf = (recs: TickRecord[], id: number): string[] => logLines(recs, id).map((l) => l.replace(/^0: /, ''));

describe('pathDir to a cell that blocks movement', () => {
  it('leads beside a base, and its last step points into it (not -2)', async () => {
    const m = world(open(16, 8), { sites: [{ x: 2, y: 3 }, { x: 13, y: 4 }] });
    const go = await addDesign(m, 0, `export function tick(): void { const d = pathDir(13, 4); logi(0, d); move(d); }`);
    const b = m.spawn(0, go, 8, 4);
    m.setCharge(b, 600);
    const logs = logsOf(run(m, 40), b.id);
    expect(logs).not.toContain('-2');
    expect([b.x, b.y]).toEqual([12, 4]); // beside it, and still asking for E, into the base
    expect(logs[logs.length - 1]).toBe('1');
  });
});

describe('touch_send timing', () => {
  const READ = `export function tick(): void { if (touchCount() > 0) logi(0, now()); }`;
  it('a packet handed between ticks is read on the next tick played, the report\'s tick T', async () => {
    const m = world(open(16, 8));
    const base = m.unit(m.state.factions[0].baseId)!;
    const b = m.spawn(0, await addDesign(m, 0, READ), base.x + 1, base.y);
    run(m, 3);
    const T = m.state.tick;
    expect(m.apply([{ t: 'touch', faction: 0, unitId: b.id, message: [1] }])[0].ok).toBe(true);
    expect(logsOf(run(m, 3), b.id)).toEqual([String(T)]);
  });
  it('to a bot waiting out a reflash, on the first tick its new program runs', async () => {
    const m = world(open(16, 8));
    const base = m.unit(m.state.factions[0].baseId)!;
    const d = await addDesign(m, 0, READ);
    const b = m.spawn(0, d, base.x + 1, base.y);
    run(m, 2);
    const T = m.state.tick;
    expect(m.apply([{ t: 'reflash', faction: 0, unitId: b.id, designId: d }, { t: 'touch', faction: 0, unitId: b.id, message: [1] }]).every((r) => r.ok)).toBe(true);
    expect(logsOf(run(m, RULES.reflashTicks + 3), b.id)).toEqual([String(T + RULES.reflashTicks)]);
  });
});

describe('moved()', () => {
  it('is 0 after a tick whose requests held no move, and a tick with no request at all leaves it as it was', async () => {
    const m = world(open(16, 8));
    // tick 0: move E; tick 1: nothing; tick 2: transmit only; logs moved() at the start of ticks 1..3.
    const src = `export function tick(): void { const t = now(); if (t > 0 && t < 4) logi(0, moved()); if (t == 0) move(1); if (t == 2) transmit(1, 5); }`;
    const b = m.spawn(0, await addDesign(m, 0, src), 6, 4);
    m.setCharge(b, 600);
    expect(logsOf(run(m, 4), b.id)).toEqual(['1', '1', '0']);
  });
});

describe('agent commands at one wake-up', () => {
  it('are not limited to one of each kind per tick, as programs are', async () => {
    const m = world(open(16, 8));
    const base = m.unit(m.state.factions[0].baseId)!;
    const idle = await addDesign(m, 0, 'export function tick(): void {}');
    const a = m.spawn(0, idle, base.x + 1, base.y), b = m.spawn(0, idle, base.x, base.y + 1);
    const c = m.spawn(0, idle, base.x + 1, base.y + 1), d = m.spawn(0, idle, base.x - 1, base.y);
    const r = m.apply([
      { t: 'reflash', faction: 0, unitId: a.id, designId: idle }, { t: 'reflash', faction: 0, unitId: b.id, designId: idle },
      { t: 'scrap', faction: 0, unitId: c.id }, { t: 'scrap', faction: 0, unitId: d.id },
      { t: 'build', faction: 0, designId: idle }, { t: 'build', faction: 0, designId: idle },
    ]);
    expect(r.every((x) => x.ok)).toBe(true);
    expect([m.unit(c.id), m.unit(d.id)]).toEqual([undefined, undefined]);
    expect(m.state.factions[0].queue.length).toBe(2);
  });
});

describe('fleet()', () => {
  it('drops a scrapped bot from the list', async () => {
    const m = world(open(16, 8));
    const prog = await addDesign(m, 0, 'export function tick(): void { logi(0, fleet()); }', {}, 'base');
    expect(m.apply([{ t: 'baseProgram', faction: 0, designId: prog }])[0].ok).toBe(true);
    const base = m.unit(m.state.factions[0].baseId)!;
    const u = m.spawn(0, await addDesign(m, 0, 'export function tick(): void {}'), base.x + 1, base.y);
    run(m, 2);
    m.apply([{ t: 'scrap', faction: 0, unitId: u.id }]);
    // Its memory is brought up to date at the end of a tick: gone from the list from the next tick on.
    expect(logsOf(run(m, 3), base.id).slice(-2)).toEqual(['0', '0']);
  });
});
