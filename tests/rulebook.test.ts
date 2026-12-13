import { describe, expect, it } from 'vitest';
import { RULES } from '../src/config';
import { gameRules } from '../src/harness/prompt';
import { addDesign, logsOf, open, run, world } from './helpers';

// Things the simulator does that the rulebook once left unsaid. Each is checked twice: the rulebook says it, and it is so.
describe('the rulebook states what the simulator does', () => {
  const text = gameRules(RULES);

  it('listening needs no antenna', async () => {
    expect(text).toContain('Listening needs no antenna');
    const m = world(open(20, 10));
    const ear = m.spawn(0, await addDesign(m, 0, `export function tick(): void { listen(1); if (radioCount() > 0) logi(7, radioWord(0)); }`, { antenna: 0 }), 5, 5, 50);
    m.spawn(0, await addDesign(m, 0, `export function tick(): void { transmit(1, 77, 5); }`), 7, 5, 50);
    expect(logsOf(run(m, 3), ear.id).join()).toContain('77');
  });

  it('names the three measures of distance and the order of a tick', () => {
    expect(text).toContain('dx*dx + dy*dy <= r*r');
    expect(text).toContain('the 8 surrounding cells');
    expect(text).toMatch(/then moves; mining; transfers; hitching and releasing tows; shots; radio and touch/);
    expect(text).toContain('while all 8 cells around the base are taken');
  });

  it('a weapon of range 3 reaches (2,2) and not (3,1), as the rulebook says', async () => {
    const SHOOT = `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) != faction()) { fire(seenId(i)); break; } }`;
    const IDLE = `export function tick(): void {}`;
    for (const [dx, dy, hit] of [[2, 2, true], [3, 1, false], [3, 0, true]] as const) {
      const m = world(open(20, 10));
      const gun = await addDesign(m, 0, SHOOT, { weapon: 2, sensor: 2 });
      expect(m.statsOf(m.spawn(0, gun, 8, 4, 50)).weaponRange).toBe(3);
      const target = m.spawn(1, await addDesign(m, 1, IDLE), 8 + dx, 4 + dy, 50);
      const hp = target.hp;
      run(m, 2);
      expect(target.hp < hp).toBe(hit);
    }
  });
});
