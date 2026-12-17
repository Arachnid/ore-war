// A program that runs out of steps stops where it is: what it asked for before that point happens, nothing after it.
// Match jvy5527rkpzdigur: MiMo's army stood at GLM's base for 1,200 ticks without firing, every fighter out of steps
// each tick before reaching its fire(), and nothing told the agent. Now the wake-up report warns of it, and a base
// program can see it (fleetOutOfSteps).
import { describe, expect, it } from 'vitest';
import { Library } from '../src/harness/library';
import { FactionView, observe } from '../src/harness/observe';
import { stateHash } from '../src/sim/hash';
import type { TickRecord } from '../src/sim/types';
import { addDesign, open, world } from './helpers';

// Steps east, then spins until it runs out of steps, so the move it asked for first still happens.
const BURNER = `export function tick(): void { move(E); let x = 0; while (true) { x++; } }`;
const CALM = `export function tick(): void {}`;
// The base logs fleetOutOfSteps for each bot of its fleet, lowest id first, and wakes its agent when one is stuck.
const BASE = `export function tick(): void {
  const n = fleet();
  for (let i = 0; i < n; i++) logi(fleetId(i), fleetOutOfSteps(i));
  if (now() == 30) logi(-1, fleetOutOfSteps(99));
}`;

async function scene() {
  const m = world(open(30, 9), { sites: [{ x: 3, y: 4 }, { x: 26, y: 4 }] });
  const burnerD = await addDesign(m, 0, BURNER), calmD = await addDesign(m, 0, CALM);
  const prog = await addDesign(m, 0, BASE, {}, 'base');
  expect(m.apply([{ t: 'baseProgram', faction: 0, designId: prog, blueprints: [burnerD, calmD] }])[0]).toEqual({ ok: true });
  const base = m.unit(m.state.factions[0].baseId)!;
  const burner = m.spawn(0, burnerD, 5, 2), calm = m.spawn(0, calmD, 5, 6);
  const recs: TickRecord[] = [];
  const view = new FactionView(0);
  const until = (tick: number) => { while (m.state.tick < tick) { recs.push(m.tick()); view.track(m); } };
  const said = (tick: number) => recs[tick].logs.filter((l) => l[0] === base.id).map((l) => l[1].split(': ').map(Number));
  return { m, base, burner, calm, view, until, said, recs };
}

describe('a program that runs out of steps', () => {
  it('still does what it asked for before that point', async () => {
    const { burner, until, recs } = await scene();
    const x = burner.x;
    until(10);
    expect(burner.x).toBeGreaterThan(x);
    expect(recs[5].traps).toContainEqual([burner.id, 'budget', 1]); // with the line it ran out on
  });

  it('shows to its base, ticks in a row, and not in the state hash', async () => {
    const { m, burner, calm, until, said } = await scene();
    until(31);
    const lines = said(30);
    expect(lines).toContainEqual([burner.id, 30]);
    expect(lines).toContainEqual([calm.id, 0]);
    expect(lines).toContainEqual([-1, -1]); // past the end of the list
    const before = stateHash(m);
    burner.outOfSteps = 0;
    expect(stateHash(m)).toBe(before);
  });

  it('is warned of in the wake-up report, by program', async () => {
    const { m, view, until } = await scene();
    until(60);
    const parts = observe(m, view, new Library(), { image: false }).parts!;
    const warn = parts.find((p) => p.key === 'warnings')?.text ?? '';
    expect(warn).toMatch(/bots running \S+ ran out of steps on (\d+) of their \1 program runs since the last wake-up \(100%\), most often at line 1 \(\1 times\); 1 of the 1 in contact did on their last run\. .*a fire\(\) at the end of tick\(\) never runs/);
    expect(warn.match(/ran out of steps/g)).toHaveLength(1); // the calm bot's program is not named
    // The next report counts only what came after this one.
    until(65);
    const next = observe(m, view, new Library(), { image: false }).parts!.find((p) => p.key === 'warnings')?.text ?? '';
    expect(next).not.toMatch(/ran out of steps/);
  });

  it('names the file and line its program ran out on most often, for the design and no single bot', async () => {
    const { m, view, until, burner } = await scene();
    until(20);
    m.designs[burner.programDesign].file = 'bots/burner.ts';
    observe(m, view, new Library(), { image: false });
    until(40);
    const warn = observe(m, view, new Library(), { image: false }).parts!.find((p) => p.key === 'warnings')?.text ?? '';
    // Counted since the last wake-up only: 20 runs, every one on line 1.
    expect(warn).toMatch(/ran out of steps on 20 of their 20 program runs since the last wake-up \(100%\), most often at bots\/burner\.ts:1 \(20 times\);/);
    expect(warn).not.toMatch(/unit \d+|steps used/);
  });
});
