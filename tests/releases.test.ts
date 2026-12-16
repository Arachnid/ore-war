// Release notes for agents (src/harness/releases.ts): well formed, and kept up with what agents read. The
// fingerprint test fails when anything agents are told changes without the fingerprint being updated with it; a thread
// that changes the rules, the bot API, the commands, the examples or the dev box's AGENTS.md decides then whether
// players need a release note (and an update turn) for it.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { apiReference } from '../src/bot/prelude';
import { debriefPrompt, setupPrompt, updateLastCall, updatePrompt } from '../src/devbox/debrief';
import { botDeclarations, testDeclarations } from '../src/devbox/types';
import { EXAMPLES } from '../src/harness/examples';
import { Library } from '../src/harness/library';
import { DEFAULT_BUDGETS } from '../src/harness/match';
import { systemPrompt } from '../src/harness/prompt';
import { AGENT_FINGERPRINT, AGENT_VERSION, RELEASES, releaseNotesText, releasesSince } from '../src/harness/releases';
import { ToolExecutor } from '../src/harness/tools';
import { validateMatchRequest } from '../src/server/validate';
import { open, world } from './helpers';

/** Everything an agent reads about the game that does not depend on a match in hand. */
function agentSurface(): string {
  const m = world(open(30, 12), { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] });
  const parts = [
    systemPrompt({ mode: 'prep', budgets: DEFAULT_BUDGETS, repo: true }),
    systemPrompt({ mode: 'match', budgets: DEFAULT_BUDGETS, repo: true, simulate: true }),
    apiReference(),
    botDeclarations(),
    testDeclarations(),
    JSON.stringify(new ToolExecutor(new Library()).defs()),
    JSON.stringify(new ToolExecutor(new Library(), { match: m, faction: 0, simulate: true }).defs()),
    JSON.stringify(EXAMPLES),
    readFileSync(join(__dirname, '../cloud/devbox/AGENTS.md'), 'utf8'),
    readFileSync(join(__dirname, '../cloud/devbox/NARRATE.md'), 'utf8'),
    readFileSync(join(__dirname, '../src/devbox/opencode-plugin.ts'), 'utf8'),
    readFileSync(join(__dirname, '../src/devbox/opencode-prompt.md'), 'utf8'),
    setupPrompt({ rules: '', minutes: 15, practice: 40, tokens: 1 }),
    debriefPrompt({ result: { ticks: 1, ranking: [0, 1], places: [0, 1], skippedWakeUps: 0 }, me: 0, names: ['a', 'b'], minutes: 10, practice: 40, tokens: 1 }),
  ];
  return parts.join('\n\u0000\n');
}
const fingerprint = (): string => createHash('sha256').update(agentSurface()).digest('hex').slice(0, 16);

describe('release notes for agents', () => {
  it('number releases 1, 2, 3... in time order, each after the baseline with something to say', () => {
    expect(RELEASES.map((r) => r.version)).toEqual(RELEASES.map((_, i) => i + 1));
    expect(AGENT_VERSION).toBe(RELEASES.length);
    for (const r of RELEASES) expect(r.date).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d$/);
    expect([...RELEASES.map((r) => r.date)].sort()).toEqual(RELEASES.map((r) => r.date));
    expect(RELEASES[0].notes).toEqual([]);
    for (const r of RELEASES.slice(1)) {
      expect(r.notes.length).toBeGreaterThan(0);
      for (const n of r.notes) expect(n.trim()).toBe(n);
    }
  });

  it('give a player the releases after the one it saw, oldest first, and none once it is up to date', () => {
    expect(releasesSince(AGENT_VERSION)).toEqual([]);
    expect(releasesSince(AGENT_VERSION + 3)).toEqual([]);
    expect(releasesSince(AGENT_VERSION - 1).map((r) => r.version)).toEqual([AGENT_VERSION]);
    // The baseline has no notes, so a player at 0 hears the same as one at the baseline.
    expect(releasesSince(0)).toEqual(releasesSince(1));
    const text = releaseNotesText(releasesSince(1));
    expect(text).toMatch(/^## Version 2 \(2026-12-14 13:19 UTC\)\n- /);
    expect(text).toContain(`## Version ${AGENT_VERSION} (`);
    expect(text.indexOf('## Version 2')).toBeLessThan(text.indexOf('## Version 3'));
  });

  it('are told in an update turn that says what to do with them', () => {
    const p = updatePrompt({ notes: releaseNotesText(releasesSince(4)), version: AGENT_VERSION, branch: 'match/m9', minutes: 8, practice: 40, tokens: 300_000 });
    expect(p).toContain(`it is now at version ${AGENT_VERSION}`);
    expect(p).toContain('this is your update turn');
    expect(p).toContain('## Version 5');
    expect(p).not.toContain('## Version 4');
    expect(p).toContain('`match/m9`');
    expect(p).toContain('NOTES.md');
    expect(p).toContain('git push origin main');
    expect(p).toContain('You have about 8 minutes and 300,000 tokens');
    expect(p).toContain('Never stop to ask');
    expect(updatePrompt({ notes: 'x', version: 2, minutes: 1, practice: 1 })).toContain('the branch you have checked out');
    expect(updateLastCall('about 2 minutes')).toMatch(/^Your update turn is nearly over: about 2 minutes left\./);
  });

  it('are kept up with what agents read: the fingerprint of the rules, bot API, commands, examples and AGENTS.md', () => {
    const now = fingerprint();
    expect(now, [
      'What agents read about the game has changed (rules, bot API, orewar commands, examples, setup/debrief prompts or cloud/devbox/AGENTS.md).',
      'If players need to know, add a release to RELEASES in src/harness/releases.ts (every player behind it gets an update turn before its next match).',
      `Either way, set AGENT_FINGERPRINT there to '${now}'.`,
    ].join('\n')).toBe(AGENT_FINGERPRINT);
  });

  it('reach the runner as the newest release a returning player has seen, checked', async () => {
    const setup = (await Library.withExamples()).toFile('anthropic/claude-haiku-5.5');
    const o = { mapsDir: join(__dirname, '../maps'), models: true };
    const box = (extra: object) => ({ map: 'faultline', seed: 1, factions: [{ name: 'red', adapter: 'devbox', model: 'anthropic/claude-haiku-5.5', box: { url: 'http://box', token: 'x'.repeat(16), setup, head: 'http://box/head', ...extra } }, { name: 'blue', adapter: 'scripted' }] });
    expect(validateMatchRequest(box({ seenVersion: 3 }), o).factions[0].box!.seenVersion).toBe(3);
    expect(validateMatchRequest(box({}), o).factions[0].box).not.toHaveProperty('seenVersion');
    expect(() => validateMatchRequest(box({ seenVersion: 1.5 }), o)).toThrow(/seenVersion: must be a whole number/);
    expect(() => validateMatchRequest(box({ seenVersion: -1 }), o)).toThrow(/seenVersion/);
    const noHead = box({ seenVersion: 2 });
    delete (noHead.factions[0].box as { head?: string }).head;
    expect(() => validateMatchRequest(noHead, o)).toThrow(/seenVersion: needs head/);
  });
});
