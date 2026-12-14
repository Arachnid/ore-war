// What a woken agent is told about its own side (thread "Show agents what the commentator sees", 2026-12-14).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Agent } from '../src/harness/agent';
import { runMatch } from '../src/harness/match';

const faultline = () => JSON.parse(readFileSync(join(__dirname, '../maps/faultline.json'), 'utf8'));
const side = (name: string, make: () => Agent) => ({ name, model: 'test', prep: null, examples: true, makeAgent: make });
const watcher = (seen: { tick: number; text: string }[]): Agent => ({
  model: 'test',
  wake: async (obs) => { seen.push({ tick: obs.tick, text: obs.text }); return { transcript: [], calls: 0, tokens: { input: 0, output: 0 } }; },
});

describe('the first wake-up report', () => {
  it('shows the base program chosen in prep, already running', async () => {
    const seen: { tick: number; text: string }[] = [];
    await runMatch({ map: faultline(), seed: 1, sites: [0, 1], rules: { tickCap: 100 }, factions: [side('a', () => watcher(seen)), side('b', () => watcher([]))] });
    expect(seen[0].tick).toBe(0);
    expect(seen[0].text).toMatch(/program: \w+/);
    expect(seen[0].text).not.toMatch(/program: none/);
  });
});
