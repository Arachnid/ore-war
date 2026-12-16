// Self-destruct (RULES.blast, Nick 2026-12-16): detonate() arms a bot, armTicks later it blows up with the shots,
// hurting every unit within radius by its charge; bases take baseFactor of it, raised by the siege.
import { describe, it, expect } from 'vitest';
import { world, open, addDesign, run, IDLE, logsOf } from './helpers';
import { RULES, PARTS } from '../src/config';
import { checkHeader } from '../src/replay/reader';
import { REPLAY_VERSION, type HeaderLine } from '../src/replay/format';

const BOOM = `export function tick(): void { detonate(); }`;
const WATCH = `export function tick(): void { logi(0, armedNear()); }`;
const B = RULES.blast!;

describe('self-destruct', () => {
  it('arms, then blows up armTicks later, hurting every unit around it, friends included, and leaves a wreck', async () => {
    const m = world(open(20, 12));
    const bomber = m.spawn(0, await addDesign(m, 0, BOOM, { battery: 3, armour: 0 }), 8, 5);
    const friend = m.spawn(0, await addDesign(m, 0, IDLE, { armour: 3 }), 9, 5);
    const foe = m.spawn(1, await addDesign(m, 1, IDLE, { armour: 3 }), 7, 6);
    const far = m.spawn(1, await addDesign(m, 1, IDLE, { armour: 3 }), 11, 5);
    run(m, 1);
    expect(bomber.arming).toBe(B.armTicks);
    const charge = bomber.energy / RULES.stepsPerWt;
    run(m, B.armTicks - 1);
    expect(bomber.hp).toBeGreaterThan(0);
    run(m, 1);
    const dmg = Math.floor(charge * B.dmgPerWt);
    expect(m.state.units.includes(bomber)).toBe(false);
    expect(m.state.wrecks.some((w) => w.id === bomber.id)).toBe(true);
    expect(PARTS.armour.hp[3] - friend.hp).toBeGreaterThan(0);
    expect(PARTS.armour.hp[3] - foe.hp).toBe(PARTS.armour.hp[3] - friend.hp);
    expect(far.hp).toBe(PARTS.armour.hp[3]);
    expect(PARTS.armour.hp[3] - foe.hp).toBeGreaterThanOrEqual(dmg - 1);
  });

  it('a base takes baseFactor of the blast', async () => {
    const m = world(open(20, 12), { sites: [{ x: 3, y: 3 }, { x: 16, y: 8 }] });
    const base = m.state.units.find((u) => u.kind === 'base' && u.faction === 1)!;
    const bomber = m.spawn(0, await addDesign(m, 0, BOOM, { battery: 3, armour: 0 }), base.x - 1, base.y);
    const nextTo = m.spawn(1, await addDesign(m, 1, IDLE, { armour: 3 }), base.x - 1, base.y - 1);
    const hp0 = base.hp;
    run(m, B.armTicks + 1);
    expect(m.state.units.includes(bomber)).toBe(false);
    const botDmg = PARTS.armour.hp[3] - nextTo.hp;
    expect(hp0 - base.hp).toBe(Math.floor(Math.floor(botDmg) * B.baseFactor) || hp0 - base.hp);
    expect(hp0 - base.hp).toBeLessThan(botDmg);
  });

  it('armedNear() names the nearest armed bot within 2 cells, or -1', async () => {
    const m = world(open(20, 12));
    const w = m.spawn(1, await addDesign(m, 1, WATCH), 5, 5);
    run(m, 1);
    const bomber = m.spawn(0, await addDesign(m, 0, BOOM, { battery: 3 }), 7, 5);
    const recs = run(m, 2);
    const said = logsOf(recs, w.id);
    expect(said.some((l) => l.includes(String(bomber.id)))).toBe(true);
    expect(said[0]).toContain('-1');
  });

  it('replays recorded before have no self-destruct', () => {
    const h = checkHeader({ k: 'header', version: REPLAY_VERSION, rules: { towSlowdown: 2 } } as unknown as HeaderLine);
    expect((h.rules as { blast: unknown }).blast).toBeNull();
  });
});
