// Design checks: mistakes between a program and its parts that the compiler cannot see, reported when it is saved.
import { describe, expect, it } from 'vitest';
import { EXAMPLES } from '../src/harness/examples';
import { Library } from '../src/harness/library';
import { baseChecks, botChecks } from '../src/harness/lint';
import { ToolExecutor } from '../src/harness/tools';
import { BASIC } from './helpers';

const has = (w: string[], re: RegExp) => w.some((x) => re.test(x));

describe('design checks', () => {
  it('pass every example but the base program that builds nothing', () => {
    for (const e of EXAMPLES) expect([e.name, e.parts ? botChecks(e.parts, e.source) : baseChecks(e.source)]).toEqual([e.name, e.name === 'base' ? [expect.stringMatching(/never calls build/)] : []]);
  });

  it('warn of a gun aimed by a number instead of weaponRange(), and of calls the parts cannot carry out', () => {
    const SHOOTS = 'export function tick(): void { if (seenX(0) * seenX(0) <= 9) fire(seenId(0)); }';
    expect(has(botChecks({ ...BASIC, weapon: 1 }, SHOOTS), /never calls weaponRange\(\): its gun reaches 2 cells \(dx\*dx \+ dy\*dy <= 4\)/)).toBe(true);
    expect(has(botChecks({ ...BASIC, weapon: 1 }, `${SHOOTS} // weaponRange() is only named here`), /never calls weaponRange/)).toBe(true);
    expect(has(botChecks({ ...BASIC, weapon: 1 }, SHOOTS.replace('9', 'weaponRange() * weaponRange()')), /weaponRange/)).toBe(false);
    expect(has(botChecks(BASIC, SHOOTS), /has no weapon/)).toBe(true);
    const w = botChecks({ ...BASIC, cargo: 0, antenna: 0 }, 'export function tick(): void { mine(N); transmit(1, 2, 3); tow(5); if (touchByte(0, 0) == 1) move(N); }');
    expect(has(w, /no cargo hold/)).toBe(true);
    expect(has(w, /no antenna/)).toBe(true);
    expect(has(w, /no hitch/)).toBe(true);
    expect(has(w, /without checking touchFaction/)).toBe(true);
    expect(botChecks({ ...BASIC, cargo: 1, antenna: 1, hitch: 1 }, 'export function tick(): void { mine(N); transmit(1, 2, 3); tow(5); if (touchFaction(0) == faction()) move(N); }')).toEqual([]);
  });

  it('warn of a drive or gun the plant cannot keep up with, and of costly code on a small cpu', () => {
    const fast = botChecks({ ...BASIC, drive: 3, plant: 1, battery: 1 }, 'export function tick(): void { move(N); }');
    expect(fast).toEqual([expect.stringMatching(/its plant \(30 W\) cannot keep its drive \(a step every 1 tick\(s\), 100 W\) going: about 8 steps .* then a step every 4 ticks/)]);
    expect(has(botChecks({ ...BASIC, weapon: 1, battery: 1 }, 'export function tick(): void { fire(weaponRange()); }'), /each shot takes 450 Wt: a full battery holds 1 shot\(s\), then .* one every 15 ticks/)).toBe(true);
    expect(has(botChecks(BASIC, 'export function tick(): void { const a = new Array<i32>(4); logi(a.length, 0); }'), /cpu of 2000 steps/)).toBe(true);
    expect(has(botChecks({ ...BASIC, cpu: 2 }, 'export function tick(): void { const a = new Array<i32>(4); logi(a.length, 0); }'), /cpu/)).toBe(false);
  });

  it('come back with the reply when a design is saved, edited or given new parts', async () => {
    const ex = new ToolExecutor(await Library.withExamples(), {} as never);
    const said = async (name: string, args: Record<string, unknown>) => (await ex.call(name, args)).text;
    expect(await said('save_design', { name: 'gunner', kind: 'bot', parts: { ...BASIC, weapon: 1 }, source: 'export function tick(): void { if (seenX(0) <= 3) fire(seenId(0)); }' })).toMatch(/\nCheck "gunner":\n- it shoots but never calls weaponRange\(\)/);
    expect(await said('set_parts', { design: 'gunner', parts: { weapon: 0 } })).toMatch(/has no weapon/);
    expect(await said('edit_design', { name: 'gunner', edits: [{ old_string: 'seenX(0) <= 3', new_string: 'seenX(0) <= weaponRange()' }] })).not.toMatch(/Check/);
    expect(await said('save_design', { name: 'idle_base', kind: 'base', source: 'export function tick(): void {}' })).toMatch(/Check "idle_base":\n- it never calls build\(\)/);
  });
});
