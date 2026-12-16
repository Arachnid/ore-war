import { describe, expect, it } from 'vitest';
import { RULES } from '../src/config';
import { gameRules } from '../src/harness/prompt';
import { addDesign, logsOf, open, run, world } from './helpers';

// Things the simulator does that the rulebook once left unsaid. Each is checked twice: the rulebook says it, and it is so.
describe('the rulebook states what the simulator does', () => {
  const text = gameRules(RULES);

  it('radio reaches the whole map, and a bot needs an antenna to hear it', async () => {
    expect(text).toContain('it reaches the whole map');
    expect(text).toContain('A bot needs an antenna to transmit or to hear');
    const m = world(open(40, 10), { sites: [{ x: 1, y: 1 }, { x: 38, y: 8 }] });
    const ear = m.spawn(0, await addDesign(m, 0, `export function tick(): void { listen(1); if (radioCount() > 0) logi(7, radioWord(0)); }`), 35, 5);
    const deaf = m.spawn(0, await addDesign(m, 0, `export function tick(): void { listen(1); if (radioCount() > 0) logi(7, radioWord(0)); }`, { antenna: 0 }), 34, 5);
    m.spawn(0, await addDesign(m, 0, `export function tick(): void { transmit(1, 77); }`), 3, 5);
    const recs = run(m, 3);
    expect(logsOf(recs, ear.id).join()).toContain('77');
    expect(logsOf(recs, deaf.id)).toEqual([]);
  });

  it('names the three measures of distance and the order of a tick', () => {
    expect(text).toContain('dx*dx + dy*dy <= r*r');
    expect(text).toContain('the 8 surrounding cells');
    expect(text).toMatch(/then moves; mining; transfers; hitching and releasing tows; blasts and shots; radio and touch/);
    expect(text).toContain('while all 8 cells around the base are taken');
  });

  it('a weapon of range 3 reaches (2,2) and not (3,1), as the rulebook says', async () => {
    const SHOOT = `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) != faction()) { fire(seenId(i)); break; } }`;
    const IDLE = `export function tick(): void {}`;
    for (const [dx, dy, hit] of [[2, 2, true], [3, 1, false], [3, 0, true]] as const) {
      const m = world(open(20, 10));
      const gun = await addDesign(m, 0, SHOOT, { weapon: 2, sensor: 2 });
      expect(m.statsOf(m.spawn(0, gun, 8, 4)).weaponRange).toBe(3);
      const target = m.spawn(1, await addDesign(m, 1, IDLE), 8 + dx, 4 + dy);
      const hp = target.hp;
      run(m, 2);
      expect(target.hp < hp).toBe(hit);
    }
  });
});
