// One-shot play (and the preps and rated series that feed it) leaves out flashing, and the rulebook leaves out
// what only an agent woken later could use: reading captures, and guarding code against being read.
import { describe, expect, it } from 'vitest';
import { RULES, oneShotRules } from '../src/config';
import { BOT_API } from '../src/bot/prelude';
import { gameRules, systemPrompt } from '../src/harness/prompt';
import { addDesign, logsOf, open, run, world } from './helpers';

describe('the rules of one-shot play', () => {
  it('turn flashing off unless a config turns it on', () => {
    expect(RULES.flashing).toBe(true);
    expect(oneShotRules()).toEqual({ flashing: false });
    expect(oneShotRules({ tickCap: 100 })).toEqual({ flashing: false, tickCap: 100 });
    expect(oneShotRules({ flashing: true })).toEqual({ flashing: true });
  });

  it('a match with flashing off refuses flash() and nobody changes sides', async () => {
    const FLASH = `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) != faction()) logi(now(), flash(seenId(i))); }`;
    for (const flashing of [true, false]) {
      const m = world(open(16, 8), { rules: { flashing } });
      const boarder = m.spawn(0, await addDesign(m, 0, FLASH), 6, 4);
      const victim = m.spawn(1, await addDesign(m, 1, `export function tick(): void {}`), 7, 4, 0);
      const recs = run(m, RULES.flashTicks + RULES.reflashTicks + 2);
      const first = logsOf(recs, boarder.id)[0];
      if (flashing) { expect(first).not.toBe('0: -1'); expect(victim.faction).toBe(0); }
      else { expect(first).toBe('0: -1'); expect(victim.faction).toBe(1); }
    }
  });
});

describe('the rulebook for one-shot play', () => {
  const lean = gameRules({ ...RULES, ...oneShotRules() }, true);
  const full = gameRules(RULES, false);

  it('leaves out flashing, capture reading and code security, and is shorter for it', () => {
    for (const gone of ['- Flashing: a bot can overwrite', 'Flashing changes the program itself', 'read_capture', 'Assume your opponents will read every program', 'From a live bot', 'From a wreck']) {
      expect(full).toContain(gone);
      expect(lean).not.toContain(gone);
    }
    expect(lean).toContain('two things can change what it does');
    expect(lean).toContain('- Docking is the second');
    expect(lean).not.toMatch(/release, flash, transmit/);
    expect(lean.length).toBeLessThan(full.length - 3000);
  });

  it('keeps towing wrecks home for their ore', () => {
    expect(lean).toContain('can tow a wreck');
    expect(lean).toContain("of the wreck's build cost in ore plus its cargo.");
  });

  it('a woken match keeps flashing but can turn it off, and then says so', () => {
    const noFlash = gameRules({ ...RULES, flashing: false }, false);
    expect(noFlash).toContain('read_capture');
    expect(noFlash).not.toContain('- Flashing: a bot can overwrite');
    expect(noFlash).toContain('An opponent can take one thing from you.');
  });

  it('the prompts of a one-shot prep and match use it', () => {
    const budgets = { toolCallsPerWake: 10, outputTokensPerWake: 1000, maxTokensPerCall: 1000, contextTokens: 10000 };
    expect(systemPrompt({ mode: 'prep', budgets, oneShot: true })).not.toContain('- Flashing: a bot can overwrite');
    expect(systemPrompt({ mode: 'prep', budgets })).toContain('- Flashing: a bot can overwrite');
    expect(systemPrompt({ mode: 'prep', budgets, oneShot: true, rules: { flashing: true } })).toContain('- Flashing: a bot can overwrite');
  });

  it('the flash() doc says when it is refused', () => {
    expect(BOT_API.find((f) => f.name === 'flash')!.doc).toContain('-1');
  });
});
