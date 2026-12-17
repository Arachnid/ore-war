// Tags (Nick, 2026-12-17): a number a unit's own program sets, readable only by its own faction, with a one-call
// search (seenTagged) so a bot can find, say, a friend still on an old program without looping over its scan.
import { describe, it, expect } from 'vitest';
import { world, open, addDesign, run, IDLE, logsOf } from './helpers';
import { RULES } from '../src/config';

const tagged = (v: number) => `export function tick(): void { setTag(${v}); }`;

describe('tags', () => {
  it('only the unit\'s own faction reads its tag, and seenTagged finds the nearest friend whose masked tag is in range', async () => {
    const m = world(open(20, 12));
    const oldFriend = m.spawn(0, await addDesign(m, 0, IDLE), 5, 7);          // never tagged: reads 0
    const roleTwo = m.spawn(0, await addDesign(m, 0, tagged(0x209)), 7, 5);   // role 2, version 9
    const foe = m.spawn(1, await addDesign(m, 1, tagged(7)), 6, 6);
    const me = m.spawn(0, await addDesign(m, 0, `export function tick(): void {
      setTag(0x305); scan();
      logi(1, myTag());
      logi(2, seenTag(seenIndex(${roleTwo.id})));
      logi(3, seenTag(seenIndex(${foe.id})));
      logi(4, seenId(seenTagged(0xff, 9, 9, 0)));
      logi(5, seenId(seenTagged(0xf00, 0x200, 0x200, 0)));
      logi(6, seenId(seenTagged(0xffff, 0, 0, 8)));
      logi(7, seenTagged(0xff, 7, 7, 0));
      logi(8, seenTagged(0xff, 9, 9, 1));
    }`, { sensor: 2 }), 5, 5);
    const log = logsOf(run(m, 2), me.id).join('\n');
    expect(log).toContain(`1: ${0x305}`);
    expect(log).toContain(`2: ${0x209}`);
    expect(log).toContain('3: 0');                 // the foe's tag is not ours to read
    expect(log).toContain(`4: ${roleTwo.id}`);
    expect(log).toContain(`5: ${roleTwo.id}`);
    expect(log).toContain(`6: ${oldFriend.id}`);   // an untagged friend counts as 0
    expect(log).toContain('7: -1');                // nor do searches find it
    expect(log).toContain('8: -1');                // nothing that close
  });

  it('a tag goes back to 0 when the unit is flashed, and states without tags hash as before', async () => {
    const m = world(open(20, 12));
    const target = m.spawn(0, await addDesign(m, 0, tagged(0x42)), 6, 5);
    m.spawn(0, await addDesign(m, 0, `export function tick(): void { if (now() > 1) flash(${target.id}); }`), 5, 5);
    run(m, 1);
    expect(target.tag).toBe(0x42);
    run(m, RULES.flashTicks + 3);
    expect(target.tag).toBeUndefined();
    expect(JSON.stringify(m.state.units)).not.toContain('"tag"');
  });
});
