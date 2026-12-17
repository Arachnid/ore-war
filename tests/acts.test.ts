// The last-action record (src/sim/acts.ts): what each unit asked for in a tick and what came of it. Kept only when a
// match is told to, and keeping it changes nothing in the match.
import { describe, expect, it } from 'vitest';
import { A, OUTCOME, actTable, actText } from '../src/sim/acts';
import { stateHash } from '../src/sim/hash';
import type { Match } from '../src/sim/sim';
import type { TickRecord } from '../src/sim/types';
import { addDesign, world } from './helpers';

/** A busy little scene: bots that move, collide, mine, shoot a unit and a tree, haul, tow, flash, transmit and touch. */
async function scene(record: boolean): Promise<{ m: Match; ids: Record<string, number> }> {
  const rows = ['................', '................', '.....#..........', '................', '.........^......', '................', '................', '................', '................', '................'];
  const m = world(rows, { deposits: [{ x: 3, y: 7, kind: 'ore', amount: 40 }], sites: [{ x: 1, y: 1 }, { x: 14, y: 8 }] });
  m.recordActions = record;
  const ids: Record<string, number> = {};
  const put = async (name: string, faction: number, x: number, y: number, src: string, parts = {}) => { ids[name] = m.spawn(faction, await addDesign(m, faction, src, parts), x, y).id; };
  await put('walker', 0, 4, 2, 'export function tick(): void { move(E); }');            // into the mountain at 5,2
  await put('runner', 0, 15, 0, 'export function tick(): void { move(S); }');           // a step, then waits for the next
  await put('east', 0, 7, 5, 'export function tick(): void { move(E); }', { drive: 3 }); // head-on with west
  await put('west', 1, 8, 5, 'export function tick(): void { move(W); }', { drive: 3 });
  await put('miner', 0, 2, 7, 'export function tick(): void { mine(E); if (cargoOre() > 0) transfer(baseId(), ORE, 5); }');
  await put('gunner', 0, 9, 6, 'export function tick(): void { if (now() % 2 == 0) { fireAt(9, 4); return; } const n = scan(); for (let i = 0; i < n; i++) if (seenFaction(i) != faction() && seenKind(i) == BOT) fire(seenId(i)); }', { weapon: 1, drive: 0 });
  await put('far', 1, 9, 8, 'export function tick(): void { }');
  await put('tug', 0, 12, 3, 'export function tick(): void { if (now() % 2 == 1) { release(); return; } const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) == faction() && seenX(i) == 13) tow(seenId(i)); }', { hitch: 1 });
  await put('trailer', 0, 13, 3, 'export function tick(): void { }');
  await put('talker', 0, 12, 1, 'const b = new StaticArray<u8>(1); export function tick(): void { transmit(3, now(), 5); touchSendBytes(9999, b); }');
  await put('flasher', 1, 8, 8, 'export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) == faction()) flash(seenId(i)); }');
  return { m, ids };
}

const rows = (recs: TickRecord[], id: number) => recs.flatMap((r) => (r.acts ?? []).filter((a) => a[0] === id).map((a) => a[1]));

describe('the last-action record', () => {
  it('changes nothing in the match, and is left out unless asked for', async () => {
    const a = await scene(false), b = await scene(true);
    for (let t = 0; t < 40; t++) {
      const ra = a.m.tick(), rb = b.m.tick();
      expect(ra.acts).toBeUndefined();
      const { acts: _acts, ...rest } = rb;
      expect(rest).toEqual(ra);
      expect(stateHash(b.m)).toBe(stateHash(a.m));
    }
  });

  it('says what each unit asked for and what came of it', async () => {
    const { m, ids } = await scene(true);
    const recs: TickRecord[] = [];
    for (let t = 0; t < 30; t++) recs.push(m.tick());
    expect(rows(recs, ids.walker)).toContain(A.moveTerrain);
    expect(rows(recs, ids.runner)).toEqual(expect.arrayContaining([A.moved, A.moveWait]));
    expect(rows(recs, ids.east)).toContain(A.moveUnit);
    expect(rows(recs, ids.miner)).toEqual(expect.arrayContaining([A.mined, A.transferAway]));
    expect(rows(recs, ids.gunner)).toEqual(expect.arrayContaining([A.hit]));
    expect(rows(recs, ids.tug)).toEqual(expect.arrayContaining([A.towed, A.released]));
    expect(rows(recs, ids.talker)).toEqual(expect.arrayContaining([A.sent, A.touchAway]));
    expect(rows(recs, ids.flasher)).toEqual(expect.arrayContaining([A.flashing, A.flashDone]));
    // A row's arg and detail: the unit in the way.
    const blocked = recs.flatMap((r) => r.acts ?? []).find((a) => a[0] === ids.east && a[1] === A.moveUnit)!;
    expect(blocked[3]).toBe(ids.west);
    expect(actText(blocked[1], blocked[2], blocked[3])).toBe(`move E: blocked by a unit, ${ids.west} (12)`);
  });

  it('words every code, and lists each in the table the test API documents', () => {
    for (const code of Object.values(A)) {
      expect(OUTCOME[code]).toBeTruthy();
      expect(actTable()).toContain(`${code} `);
    }
    expect(actText(A.hit, -1, 5)).toBe('fire at a tree: hit for 5 (20)');
    expect(actText(A.fireRange, 12, 0)).toBe('fire at 12: missed: out of range (21)');
    expect(actText(A.mined, 1, 3)).toBe('mine E: mined 3 (30)');
    expect(actText(A.transferred, 7, 3)).toBe('transfer 7: moved 3 (40)');
    expect(actText(A.released, 0, 0)).toBe('tow release: released (52)');
    expect(actText(A.flashing, 7, 2)).toBe('flash 7: flashing (2 ticks) (60)');
    expect(actText(A.sent, 3, 0)).toBe('transmit on channel 3: sent (70)');
    expect(actText(A.outOfSteps, 0, 0)).toBe('program: ran out of steps (91)');
    expect(actText(999, 0, 0)).toBe('action: ? (999)');
  });
});
