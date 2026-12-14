import { describe, expect, it } from 'vitest';
import { HARNESS } from '../src/config';
import { Library } from '../src/harness/library';
import { FactionView, observe } from '../src/harness/observe';
import { UpdateLog } from '../src/harness/updates';
import { addDesign, IDLE, open, world } from './helpers';

const N = HARNESS.idleTicks;

async function scene() {
  const m = world(open(30, 12), { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] });
  const lib = await Library.withExamples();
  const view = new FactionView(0);
  const step = (n: number) => { for (let i = 0; i < n; i++) { m.tick(); view.track(m); } };
  const warnings = () => observe(m, view, lib, { image: false }).parts!.find((p) => p.key === 'warnings')?.text;
  return { m, view, step, warnings, base: m.unit(m.state.factions[0].baseId)! };
}

describe('wake report warnings', () => {
  it('flags an armed design that has landed no shot for a long time, with where the side lost bots meanwhile', async () => {
    const { m, step, warnings, base } = await scene();
    const guard = await addDesign(m, 0, IDLE, { weapon: 1 }), name = m.designs[guard].name;
    m.spawn(0, guard, base.x + 2, base.y);
    m.spawn(0, guard, base.x + 3, base.y);
    m.spawn(0, await addDesign(m, 0, IDLE + '\n'), base.x, base.y + 2); // unarmed: never flagged
    step(N); // counted from the first tick the side saw them out
    expect(warnings()).toBeUndefined();
    const f = m.state.factions[0];
    f.events.push({ tick: 5, type: 'lost', id: 900, x: base.x + 12, y: base.y }, { tick: 6, type: 'lost', id: 901, x: base.x + 10, y: base.y + 1 }, { tick: 7, type: 'lost', id: 902, x: base.x + 15, y: base.y });
    step(1);
    const text = warnings()!;
    expect(text).toContain(`2 armed bots running ${name} have landed no shot in ${N} ticks; they have stayed within 3 cells of your base.`);
    expect(text).toContain('In that time 3 of your bots were lost, 10 to 15 cells from your base (median 12).');
    expect(text.match(/armed bot/g)).toHaveLength(1);
    // A landed shot starts the count again: the same design now shoots at an enemy bot standing beside it.
    const target = m.spawn(1, await addDesign(m, 1, IDLE), base.x + 4, base.y);
    target.hp = 10_000;
    const firing = await addDesign(m, 0, `export function tick(): void { fire(${target.id}); }`, { weapon: 1 });
    m.designs[firing].name = name; // a new version of the same design
    m.spawn(0, firing, base.x + 3, base.y + 1);
    step(200);
    expect(m.landedAt[0].get(name)).toBeGreaterThan(N);
    expect(warnings()).toBeUndefined();
  });

  it('says it once for a lone bot and one loss', async () => {
    const { m, step, warnings, base } = await scene();
    const guard = await addDesign(m, 0, IDLE, { weapon: 1 });
    m.spawn(0, guard, base.x + 1, base.y);
    m.state.factions[0].events.push({ tick: 3, type: 'lost', id: 900, x: base.x + 4, y: base.y });
    step(N + 1);
    const text = warnings()!;
    expect(text).toContain('1 armed bot running');
    expect(text).toContain('has landed no shot');
    expect(text).toContain('it has stayed within 1 cells');
    expect(text).toContain('In that time 1 of your bots was lost, 4 cells from your base.');
  });

  it('forgets a design when none of its armed bots is out', async () => {
    const { m, view, step, base } = await scene();
    const guard = await addDesign(m, 0, IDLE, { weapon: 1 });
    const u = m.spawn(0, guard, base.x + 2, base.y);
    step(2);
    expect(view.armed.size).toBe(1);
    u.hp = 0;
    step(2);
    expect(view.armed.size).toBe(0);
  });

  it('flags a loaded bot that has stood still, and not one that moved or emptied its hold', async () => {
    const { m, view, step, warnings, base } = await scene();
    const d = await addDesign(m, 0, IDLE);
    const stuck = m.spawn(0, d, base.x + 3, base.y); stuck.ore = 30; stuck.cargoCrystal = 5;
    const empty = m.spawn(0, d, base.x + 4, base.y);
    const moved = m.spawn(0, d, base.x + 5, base.y); moved.ore = 10;
    step(N / 2);
    moved.x += 1;
    step(N / 2 + 1);
    const text = warnings()!;
    expect(text).toContain(`unit ${stuck.id} (${m.designs[d].name}) has stood still at (${stuck.x},${stuck.y}) for ${N} ticks carrying 30 ore and 5 crystal.`);
    expect(text).not.toContain(`unit ${empty.id} `);
    expect(text).not.toContain(`unit ${moved.id} `);
    stuck.ore = 0; stuck.cargoCrystal = 0;
    step(1);
    expect(view.still.has(stuck.id)).toBe(false);
    expect(warnings()).toBeUndefined();
  });

  it('lists at most stuckInReport loaded bots and counts the rest, and drops bots out of contact', async () => {
    const { m, view, step, warnings, base } = await scene();
    const d = await addDesign(m, 0, IDLE);
    const bots = Array.from({ length: HARNESS.stuckInReport + 2 }, (_x, i) => { const u = m.spawn(0, d, 5 + i, 6); u.ore = 1; return u; });
    step(N + 1);
    expect(warnings()).toContain('and 2 more loaded bots standing still as long.');
    const row = view.own.get(bots[0].id)!;
    row.linked = false;
    (view as unknown as { watch(m: unknown): void }).watch(m);
    expect(view.still.has(bots[0].id)).toBe(false);
    expect(base).toBeTruthy();
  });

  it('appears in no-one-awake updates too', async () => {
    const { m, view, base } = await scene();
    const d = await addDesign(m, 0, IDLE);
    m.spawn(0, d, base.x + 3, base.y).ore = 9;
    const log = new UpdateLog(view, N + 1);
    for (let i = 0; i <= N + 1; i++) { log.step(m); m.tick(); view.track(m); }
    expect(log.updates.at(-1)).toContain('has stood still at');
  });
});

describe('stockpile warning', () => {
  it('warns once the base has held a stockpile for long enough, and forgets it when spent', async () => {
    const { step, warnings, base } = await scene();
    const S = HARNESS.stockpile;
    base.ore = S.ore;
    step(S.ticks); // counted from the first tick seen
    expect(warnings()).toBeUndefined();
    step(1);
    expect(warnings()).toContain(`your base has held ${S.ore} ore or more for ${S.ticks} ticks (${S.ore} now, the factory queue is empty)`);
    base.ore = S.ore - 1;
    step(1);
    expect(warnings()).toBeUndefined();
    base.ore = S.ore + 50;
    step(S.ticks);
    expect(warnings()).toBeUndefined();
  });
});
