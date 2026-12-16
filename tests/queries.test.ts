// One-call queries (Nick, 2026-12-16): what bots looped over their scan for, at RULES.queryCost steps a call.
import { describe, it, expect } from 'vitest';
import { world, open, addDesign, run, IDLE, logsOf, tell } from './helpers';
import { RULES } from '../src/config';
import { setWasmEngine } from '../src/bot/runtime';

const probe = (body: string) => `const buf = new StaticArray<u8>(64);
export function tick(): void { scan(); ${body} }`;

describe('query calls', () => {
  it('seenNearest finds the nearest match by kind, side and range, as a loop over the scan would', async () => {
    const m = world(open(20, 12), { deposits: [{ x: 6, y: 5, kind: 'ore', amount: 100 }] });
    const me = m.spawn(0, await addDesign(m, 0, probe(`
      logi(1, seenNearest(1 << BOT, 2, 0) >= 0 ? seenId(seenNearest(1 << BOT, 2, 0)) : -1);
      logi(2, seenNearest(1 << BOT, 1, 0) >= 0 ? seenId(seenNearest(1 << BOT, 1, 0)) : -1);
      logi(3, seenNearest(1 << ORE, 0, 0) >= 0 ? seenX(seenNearest(1 << ORE, 0, 0)) : -1);
      logi(4, seenNearest(1 << BOT, 2, 1));
      logi(5, seenNearest(1 << ORE, 2, 0));`), { sensor: 2 }), 5, 5);
    const friend = m.spawn(0, await addDesign(m, 0, IDLE), 5, 7);
    const foeNear = m.spawn(1, await addDesign(m, 1, IDLE), 7, 6);
    m.spawn(1, await addDesign(m, 1, IDLE), 9, 5);
    const log = logsOf(run(m, 1), me.id).join('\n');
    expect(log).toContain(`1: ${foeNear.id}`);
    expect(log).toContain(`2: ${friend.id}`);
    expect(log).toContain('3: 6');
    expect(log).toContain('4: -1'); // nothing hostile within 1
    expect(log).toContain('5: -1'); // deposits belong to no one
  });

  it('seenBest picks the lowest hit points, or the lowest charge among bots', async () => {
    const m = world(open(20, 12));
    const me = m.spawn(0, await addDesign(m, 0, probe('logi(1, seenId(seenBest(1 << BOT, 2, 0, 0))); logi(2, seenId(seenBest(1 << BOT, 2, 0, 1)));'), { sensor: 2 }), 5, 5);
    const weak = m.spawn(1, await addDesign(m, 1, IDLE), 7, 5, 600);
    const drained = m.spawn(1, await addDesign(m, 1, IDLE), 6, 7, 0);
    weak.hp = 5;
    const log = logsOf(run(m, 1), me.id).join('\n');
    expect(log).toContain(`1: ${weak.id}`);
    expect(log).toContain(`2: ${drained.id}`);
  });

  it('seenIndex and baseId', async () => {
    const m = world(open(20, 12));
    const other = m.spawn(1, await addDesign(m, 1, IDLE), 6, 6);
    const me = m.spawn(0, await addDesign(m, 0, probe(`logi(1, seenId(seenIndex(${other.id}))); logi(2, seenIndex(12345)); logi(3, baseId());`)), 5, 5);
    const log = logsOf(run(m, 1), me.id).join('\n');
    expect(log).toContain(`1: ${other.id}`);
    expect(log).toContain('2: -1');
    expect(log).toContain(`3: ${m.state.factions[0].baseId}`);
  });

  it('touchRead copies a whole packet at once, and terrainRect a block of the map', async () => {
    for (const engine of ['native', 'interp'] as const) {
      setWasmEngine(engine);
      const rows = open(10, 10); rows[1] = '..#' + rows[1].slice(3);
      const m = world(rows);
      const me = m.spawn(0, await addDesign(m, 0, probe(`
        if (touchCount() > 0) { const n = touchRead(0, changetype<i32>(buf), 64); logi(1, n); logi(2, buf[0] + buf[n - 1] * 1000); }
        logi(3, terrainRect(0, 0, 3, 2, changetype<i32>(buf))); logi(4, buf[5]); logi(5, terrainRect(-1, 0, 1, 1, changetype<i32>(buf))); logi(6, buf[0]);`)), 0, 3);
      m.teach(me.id);
      tell(m, me, Array.from({ length: 40 }, (_, i) => i + 1));
      const log = logsOf(run(m, 1), me.id).join('\n');
      expect(log, engine).toContain('1: 40');
      expect(log, engine).toContain(`2: ${1 + 40 * 1000}`);
      expect(log, engine).toContain('3: 6');
      expect(log, engine).toContain('4: 1'); // (2,1) is rock
      expect(log, engine).toContain('6: 2'); // outside the map
    }
    setWasmEngine('auto');
  });

  it('each call charges queryCost steps, far fewer than the loop it replaces', async () => {
    const m = world(open(24, 16));
    const loop = m.spawn(0, await addDesign(m, 0, probe(`let b = -1; let bd = 1 << 30; for (let i = 0; i < 64; i++) { if (i >= 40) break; }
      const n = scan(); for (let i = 0; i < n; i++) { if (seenKind(i) != BOT || seenFaction(i) == faction()) continue; const dx = seenX(i) - posX(), dy = seenY(i) - posY(); const d = dx * dx + dy * dy; if (d < bd) { bd = d; b = i; } } logi(1, b);`), { sensor: 3 }), 6, 8);
    const one = m.spawn(0, await addDesign(m, 0, probe('logi(1, seenNearest(1 << BOT, 2, 0));'), { sensor: 3 }), 6, 7);
    for (let i = 0; i < 12; i++) m.spawn(1, await addDesign(m, 1, IDLE), 9 + (i % 4), 5 + Math.floor(i / 4) * 2);
    const rec = run(m, 1)[0];
    const steps = (id: number) => rec.steps.find((s) => s[0] === id)![1];
    expect(steps(one.id)).toBeLessThan(steps(loop.id) / 4);
    expect(steps(one.id)).toBeGreaterThanOrEqual(RULES.queryCost);
  });
});
