// simulate_match: in prep, an agent plays its starting setup through a whole match with nobody awake, reads the
// result, and tries again.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { HARNESS, RULES } from '../src/config';
import { Library } from '../src/harness/library';
import { practiceMap } from '../src/harness/practice';
import { runPrep } from '../src/harness/prep';
import { systemPrompt } from '../src/harness/prompt';
import { ScriptedAgent } from '../src/harness/scripted';
import { describeSimulation, simulateMatch, type SimReport, type SimSide } from '../src/harness/simulate';
import { ToolExecutor } from '../src/harness/tools';
import { loadMap } from '../src/sim/map';
import type { MapFile } from '../src/sim/types';
import { BASIC, IDLE, open, world } from './helpers';

const SMALL: MapFile = {
  name: 'small', width: 32, height: 14, rows: open(32, 14),
  deposits: [{ x: 7, y: 4, kind: 'ore', amount: 1500 }, { x: 24, y: 9, kind: 'ore', amount: 1500 }, { x: 5, y: 8, kind: 'crystal', amount: 400 }, { x: 26, y: 5, kind: 'crystal', amount: 400 }],
  sites: [{ x: 2, y: 2 }, { x: 29, y: 11 }],
};
const side = (lib: Library, o: Partial<SimSide> = {}): SimSide => ({ name: 'side', designs: lib.designs, base: 'foreman', blueprints: ['miner', 'relay', 'raider', 'heavy'], ...o });
const report = (r: SimReport | { error: string }): SimReport => { if ('error' in r) throw new Error(r.error); return r; };

describe('the practice map', () => {
  it('is a valid two-site map with exact half-turn symmetry', () => {
    const m = practiceMap();
    expect(() => loadMap(m, 2)).not.toThrow();
    const turned = [...m.rows].reverse().map((r) => [...r].reverse().join(''));
    expect(turned).toEqual(m.rows);
    const key = (d: { x: number; y: number; kind: string; amount: number }) => `${d.x},${d.y},${d.kind},${d.amount}`;
    const all = new Set(m.deposits.map(key));
    for (const d of m.deposits) expect(all.has(key({ ...d, x: m.width - 1 - d.x, y: m.height - 1 - d.y }))).toBe(true);
    expect(m.sites[1]).toEqual({ x: m.width - 1 - m.sites[0].x, y: m.height - 1 - m.sites[0].y });
    expect(m.deposits.some((d) => d.kind === 'crystal')).toBe(true);
    expect(m.rows.join('')).toMatch(/#/);
    expect(m.rows.join('')).toMatch(/~/);
  });
});

describe('simulateMatch', () => {
  it('plays two setups to the tick cap and reports what each built, lost and held', async () => {
    const lib = await Library.withExamples();
    const r = report(simulateMatch([side(lib, { name: 'a' }), side(lib, { name: 'b' })], { map: SMALL, ticks: 600, seed: 3 }));
    expect(r.ticks).toBe(600);
    expect(r.factions.map((f) => f.name)).toEqual(['a', 'b']);
    for (const f of r.factions) {
      expect(f.built.miner).toBeGreaterThanOrEqual(4);
      expect(Object.values(f.alive).reduce((a, b) => a + b, 0) + f.lost + f.scrapped).toBeGreaterThanOrEqual(Object.values(f.built).reduce((a, b) => a + b, 0) - f.lost);
      expect(f.baseHp).toBeGreaterThan(0);
      expect(f.eliminatedAt).toBe(-1);
    }
    // The first side's turn updates: one for every wake-up report it would have had, and one at the end.
    expect(r.wakeInterval).toBe(RULES.wakeInterval);
    expect(r.updates.map((u) => u.every)).toEqual(HARNESS.simulate.updateEvery.map((k) => k * RULES.wakeInterval));
    expect(r.updates[0].text.map((t) => t.split('\n')[0])).toEqual([...Array.from({ length: 6 }, (_x, i) => `=== Tick ${i * 100} ===`), '=== Tick 600, the end of the match ===']);
    expect(r.updates[1].text.map((t) => t.split('\n')[0])).toEqual(['=== Tick 0 ===', '=== Tick 200 ===', '=== Tick 400 ===', '=== Tick 600, the end of the match ===']);
    expect(r.updates[0].text[0]).toContain(', 1000 hp, 400 ore, 0 crystal, program: foreman');
    expect(r.updates[0].text.join('\n')).toMatch(/tick \d+: built unit \d+ \(miner\)/);
  });

  it('is the same match for the same seed, and the site chooses the corner', async () => {
    const lib = await Library.withExamples();
    const run = (seed: number, site?: number) => JSON.stringify(report(simulateMatch([side(lib), side(lib)], { map: practiceMap(), ticks: 600, seed, site })));
    expect(run(2)).toBe(run(2));
    expect(run(2)).not.toBe(run(3));
    expect(simulateMatch([side(lib), side(lib)], { map: SMALL, site: 2 })).toEqual({ error: 'site must be 0 or 1' });
  });

  it('queues the opening by hand, with its messages, before the base program builds anything', async () => {
    const lib = await Library.withExamples();
    const r = report(simulateMatch([side(lib, { base: null, blueprints: [], opening: [{ design: 'miner', count: 2 }, { design: 'relay', message: [8, 6] }] }), side(lib, { base: null, blueprints: [] })], { map: SMALL, ticks: 400 }));
    expect(r.updates[0].text[0]).toMatch(/Factory queue \(one bot at a time[^\n]*:\n#  design  status\n0  miner .*\n1  miner\s+queued \(\d+ ore\)\n2  relay\s+queued /);
    expect(r.factions[0].built).toEqual({ miner: 2, relay: 1 });
    expect(r.factions[1].built).toEqual({});
  });

  it('ends when a base falls, and places the survivor first', async () => {
    const lib = await Library.withExamples();
    // A raider that goes straight for the enemy base, against a base that does nothing.
    expect(await lib.save('killer', 'bot', { ...lib.designs.get('raider')!.parts! }, `export function tick(): void {
      const n = scan();
      for (let i = 0; i < n; i++) if (seenKind(i) == BASE && seenFaction(i) != faction()) {
        const dx = seenX(i) - posX(), dy = seenY(i) - posY();
        if (dx * dx + dy * dy <= 9) { fire(seenId(i)); return; }
      }
      const d = pathDir(mapW() - 1 - baseX(), mapH() - 1 - baseY()); if (d >= 0) move(d);
    }`)).toMatchObject({ ok: true });
    const r = report(simulateMatch([side(lib, { base: null, blueprints: [], opening: [{ design: 'killer', count: 2 }] }), side(lib, { base: null, blueprints: [] })], { map: SMALL, ticks: 3000, rules: { base: { ...RULES.base, hp: 40 } } }));
    expect(r.places).toEqual([0, 1]);
    expect(r.ticks).toBeLessThan(3000);
    expect(r.factions[1].eliminatedAt).toBe(r.ticks - 1);
    expect(r.factions[1].baseHp).toBe(0);
    expect(r.factions[1].baseDamage).toBeGreaterThanOrEqual(40);
    expect(r.factions[1].firstHit).toBeGreaterThan(0);
    const text = describeSimulation(r);
    expect(text).toMatch(/^YOU WON: the opponent's base fell at tick \d+\. The match ran \d+ ticks\./);
    expect(text).toContain('base 0 hp, took');
    expect(text).toMatch(/=== Tick \d+, the end of the match ===\nFactions still in the match: side \(faction 0\)\n/);
    const lost = describeSimulation({ ...r, places: [1, 0], factions: [r.factions[1], r.factions[0]] });
    expect(lost).toMatch(/^YOU LOST: your base fell at tick/);
  });

  it('reports, by design, shots ordered that never went off', async () => {
    const lib = await Library.withExamples();
    // Test match 3: defenders fired from beyond their guns' reach all match long and did no damage.
    await lib.save('far', 'bot', { ...lib.designs.get('raider')!.parts! }, `export function tick(): void {
      const n = scan();
      for (let i = 0; i < n; i++) if (seenKind(i) == BASE && seenFaction(i) != faction()) {
        const dx = seenX(i) - posX(), dy = seenY(i) - posY();
        if (dx * dx + dy * dy <= 100) fire(seenId(i));
      }
      const d = pathDir(mapW() - 1 - baseX(), mapH() - 1 - baseY()); if (d >= 0) move(d);
    }`);
    const r = report(simulateMatch([side(lib, { base: null, blueprints: [], opening: [{ design: 'far' }] }), side(lib, { base: null, blueprints: [] })], { map: SMALL, ticks: 300 }));
    expect(r.factions[0].misfires['far: out of range']).toBeGreaterThan(0);
    expect(r.factions[1].misfires).toEqual({});
    expect(describeSimulation(r)).toMatch(/shots ordered that never went off .*: \d+ far: out of range/);
    const quiet = report(simulateMatch([side(lib, { base: null, blueprints: [] }), side(lib, { base: null, blueprints: [] })], { map: SMALL, ticks: 50 }));
    expect(describeSimulation(quiet)).not.toContain('never went off');
  });

  it('reports traps, programs that stopped for good, running out of steps and log lines, by design', async () => {
    const lib = await Library.withExamples();
    await lib.save('crasher', 'bot', BASIC, `const a = new StaticArray<i32>(2); export function tick(): void { logi(7, now()); a[now() + 5] = 1; }`);
    // Read from a repository, so its file is known: the lines it stops on are named by it.
    await lib.save('spinner', 'bot', BASIC, `export function tick(): void {\n  let x = 0;\n  for (;;) x++;\n}`, undefined, { commit: 'c0ffee', path: 'bots/spinner.ts', blob: 'b' });
    await lib.save('deadstart', 'bot', BASIC, `const a = new StaticArray<i32>(4); const x: i32 = a[mapW()]; export function tick(): void {}`);
    const r = report(simulateMatch([side(lib, { base: null, blueprints: [], opening: [{ design: 'crasher' }, { design: 'spinner' }, { design: 'deadstart' }] }), side(lib, { base: null, blueprints: [] })], { map: SMALL, ticks: 300 }));
    const f = r.factions[0];
    expect(f.traps['crasher: trapped at line 1']).toBeGreaterThan(10);
    expect(f.traps['spinner: ran out of steps at bots/spinner.ts:3']).toBeGreaterThan(10);
    expect(f.traps['deadstart: stopped for good']).toBe(1);
    expect(f.stops).toContainEqual({ design: 'spinner', file: 'bots/spinner.ts', kind: 'budget', line: 3, n: f.traps['spinner: ran out of steps at bots/spinner.ts:3'], first: expect.any(Number) });
    expect(f.stops.find((s) => s.design === 'crasher')).toMatchObject({ kind: 'trap', line: 1 });
    expect(f.maxSteps.spinner).toBeGreaterThan(f.maxSteps.crasher);
    expect(f.maxSteps.crasher).toBeGreaterThan(0);
    expect(f.trapSamples.length).toBe(HARNESS.simulate.samples);
    expect(f.trapSamples[0]).toMatch(/^t\d+ crasher \(unit \d+\): trapped at line 1: /);
    expect(f.stopped).toHaveLength(1);
    expect(f.stopped[0]).toMatch(/^deadstart \(unit \d+\): start-up code failed/);
    // The crasher stands by its base, in radio contact: its log lines are in the updates. Only the line of its first
    // tick, before any link was made, is listed apart.
    expect(f.logs).toHaveLength(1);
    expect(f.logs[0]).toMatch(/^t\d+ crasher \(unit \d+\): 7: \d+$/);
    const text = describeSimulation(r);
    expect(text).toContain('program trouble (ticks): ');
    expect(text).toContain('  never ran again: deadstart');
    expect(text).toMatch(/Log lines from your base and your bots in contact since the last update \(\d+, the last 40 shown\):\ntick \d+ unit \d+ \(crasher\): 7: \d+\n/);
    expect(text).toContain('first log lines your bots wrote out of radio contact');
    expect(text).toMatch(/^DRAW: both bases stand with equal hit points\. The match ran 300 ticks\./);
    // The opponent's troubles and logs are not the agent's to read.
    const swapped = describeSimulation({ ...r, factions: [r.factions[1], r.factions[0]] });
    expect(swapped).not.toContain('never ran again');
    expect(swapped).not.toContain('first log lines');
  });

  it('refuses a setup that names what is not there, saying whose it is', async () => {
    const lib = await Library.withExamples();
    const play = (a: Partial<SimSide>, b: Partial<SimSide> = {}) => simulateMatch([side(lib, a), side(lib, b)], { map: SMALL, ticks: 10 });
    expect(play({ base: 'nope' })).toEqual({ error: 'your setup: no design named "nope"' });
    expect(play({ base: 'miner' })).toEqual({ error: 'your setup: "miner" is a bot design; this needs a base design' });
    expect(play({ blueprints: ['base'] })).toEqual({ error: 'your setup: blueprints: "base" is a base design; this needs a bot design' });
    expect(play({ opening: [{ design: 'gone' }] })).toEqual({ error: 'your setup: opening: no design named "gone"' });
    expect(play({ opening: [{ design: 'miner', message: Array(300).fill(1) }] })).toEqual({ error: 'your setup: opening: a touch packet is limited to 256 bytes' });
    expect(play({}, { base: 'nope' })).toEqual({ error: 'the opponent\'s setup: no design named "nope"' });
    await lib.save('badbase', 'base', null, `const a = new StaticArray<i32>(4); const x: i32 = a[mapW()]; export function tick(): void {}`);
    expect(play({ base: 'badbase' })).toMatchObject({ error: expect.stringMatching(/^your setup: the program was not installed/) });
  });

  it('limits the length of a practice match', async () => {
    const lib = await Library.withExamples();
    const idle = side(lib, { base: null, blueprints: [] });
    expect(report(simulateMatch([idle, idle], { map: SMALL, ticks: HARNESS.simulate.maxTicks + 5000 })).ticks).toBe(HARNESS.simulate.maxTicks);
    expect(report(simulateMatch([idle, idle], { map: SMALL })).ticks).toBe(RULES.tickCap);
    expect(report(simulateMatch([idle, idle], { map: SMALL, ticks: 0 })).ticks).toBe(1);
  });

  it('is as long as the matches the config plays, unless a length is asked for', async () => {
    const lib = await Library.withExamples();
    const idle = side(lib, { base: null, blueprints: [] });
    expect(report(simulateMatch([idle, idle], { map: SMALL, rules: { tickCap: 700 } })).ticks).toBe(700);
    expect(report(simulateMatch([idle, idle], { map: SMALL, rules: { tickCap: 700 }, ticks: 300 })).ticks).toBe(300);
    const t = new ToolExecutor(lib, undefined, { rules: { tickCap: 700 } });
    expect(t.defs().find((d) => d.name === 'simulate_match')!.description).toContain('default 700 (the length of your matches)');
    expect((await t.call('simulate_match', { opponent: 'mirror' })).text).toContain('The match ran 700 ticks.');
  });

  it('is as long as a standard match when nothing sets a length (the dev box: review #12)', () => {
    const def = new ToolExecutor(new Library()).defs().find((d) => d.name === 'simulate_match')!;
    expect(def.description).toContain(`default ${RULES.tickCap} (the length of your matches)`);
  });

  it('counts bots scrapped by a base, bots taken by flashing and what is hauled in', async () => {
    const lib = await Library.withExamples();
    await lib.save('scrapper', 'base', null, `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) == faction()) { scrap(seenId(i)); return; } }`);
    await lib.save('sitter', 'bot', BASIC, IDLE);
    const r = report(simulateMatch([side(lib, { base: 'scrapper', blueprints: [], opening: [{ design: 'sitter', count: 2 }] }), side(lib, { base: null, blueprints: [] })], { map: SMALL, ticks: 200 }));
    expect(r.factions[0].scrapped).toBe(2);
    expect(r.factions[0].alive).toEqual({});
    expect(describeSimulation({ ...r, factions: [r.factions[1], r.factions[0]] })).toContain('scrapped: 2;');
    // In its own updates the side reads of each one as it happened.
    expect(describeSimulation(r).match(/tick \d+: unit \d+ scrapped at your base for \d+ ore/g)).toHaveLength(2);
  });
});

describe('the simulate_match tool', () => {
  async function prep(practice?: ConstructorParameters<typeof ToolExecutor>[2]) {
    const lib = await Library.withExamples();
    const tools = new ToolExecutor(lib, undefined, practice);
    await tools.call('set_base_program', { design: 'foreman' });
    return { lib, tools };
  }

  it('plays the chosen setup against the examples by default and says how many runs are left', async () => {
    const { tools } = await prep();
    const r = await tools.call('simulate_match', { ticks: 500 });
    expect(r.isError).toBeUndefined();
    expect(r.text).toMatch(new RegExp(`^Practice match 1 against examples, seed 1, starting at site 0\\. ${HARNESS.simulate.runs - 1} run\\(s\\) left this session\\.\\n`));
    expect(r.text).toContain('--- opponent (examples), the truth at the end ---');
    expect(r.text).toContain('built: 1 relay');                       // the examples' opening
    // A raider whose target steps away in the same tick shoots at nothing: that is reported too.
    expect(r.text).toMatch(/--- your programs ---\nprogram trouble \(ticks\): none\n(shots ordered that never went off [^\n]*\n)?--- the match as your wake-up reports would have shown it, one update every 100 ticks ---\n/);
    expect(r.text).toContain('\n=== Tick 0 ===\n');
    expect(r.text).toContain('\n\n=== Tick 500, the end of the match ===\n');
    // The whole match is there, although it is longer than other tools' answers may be.
    expect(r.text.length).toBeGreaterThan(HARNESS.toolResultChars);
    expect(r.text).not.toContain('(cut off)');
    // A longer interval, for a shorter answer.
    const brief = await tools.call('simulate_match', { ticks: 500, updates_every: 300 });
    expect(brief.text).toContain('one update every 400 ticks (a woken agent gets one every 100) ---');
    expect(brief.text).toContain('or the one you asked for.');
    expect(brief.text.match(/=== Tick \d+/g)).toEqual(['=== Tick 0', '=== Tick 400', '=== Tick 500']);
    expect(brief.text.length).toBeLessThan(r.text.length);
  });

  it('plays a mirror, another setup from the library, and other seeds and sites', async () => {
    const { lib, tools } = await prep();
    const mirror = await tools.call('simulate_match', { opponent: 'mirror', ticks: 300, seed: 9, site: 1 });
    expect(mirror.text).toMatch(/^Practice match 1 against mirror, seed 9, starting at site 1\./);
    await lib.save('idle', 'base', null, IDLE);
    const old = await tools.call('simulate_match', { opponent_base: 'idle', opponent_blueprints: ['miner'], ticks: 300, opening: [{ design: 'miner', count: 2 }, { design: 'relay', message: [9, 9] }] });
    expect(old.text).toMatch(/^Practice match 2 against your "idle"/);
    expect(old.text).toMatch(/--- opponent \(your "idle"\), the truth at the end ---\n[^\n]*\nbuilt: none/);
    // Another base and other blueprints for one's own side, without changing what the library starts matches with.
    const other = await tools.call('simulate_match', { base: 'idle', blueprints: [], opponent_base: 'idle', ticks: 50 });
    expect(other.text).toContain(', program: idle\nFactory queue: empty\nYour linked units: none\n');
    expect(lib.baseProgram).toBe('foreman');
    expect(lib.blueprints).toEqual(['miner', 'relay', 'raider', 'heavy', 'fighter']);
  });

  it('uses the practice map and rules it was given', async () => {
    const custom = await prep({ map: SMALL, rules: { buildRate: 1000 } });
    const r = await custom.tools.call('simulate_match', { ticks: 13, opponent: 'mirror' });
    expect(r.text).toContain('=== Tick 13, the end of the match ===');
    expect(r.text).toMatch(/Your linked units \(3\)\. /);          // a 13-tick match, and three miners already built at the faster rate
    expect(r.text).toContain('Columns x 0..31 left to right');
  });

  it('refuses bad arguments without using up a run, and stops at the limit', async () => {
    const { tools } = await prep();
    const bad = async (a: Record<string, unknown>) => (await tools.call('simulate_match', a)).text;
    expect(await bad({ ticks: -1 })).toBe('ticks must be a whole number, 0 or more');
    expect(await bad({ seed: 1.5 })).toBe('seed must be a whole number, 0 or more');
    expect(await bad({ updates_every: 'often' })).toBe('updates_every must be a whole number, 0 or more');
    expect(await bad({ site: 3 })).toBe('not played. site must be 0 or 1');
    expect(await bad({ opponent: 'nobody' })).toBe('opponent must be "examples", "rush" or "mirror"');
    expect(await bad({ blueprints: 'miner' })).toBe('blueprints must be a list of at most 16 names: blueprints ["a","b","c"]');
    expect(await bad({ base: 4 })).toBe('base must be the name of a saved base design');
    expect(await bad({ base: 'nope' })).toBe('not played. your setup: no design named "nope"');
    expect(await bad({ opening: 'miner' })).toBe('opening must be a list of at most 10 builds');
    expect(await bad({ opening: [{ count: 2 }] })).toBe('opening: every build needs a design');
    expect(await bad({ opening: [{ design: 'miner', count: 99 }] })).toBe('opening: count must be 1..10');
    expect(await bad({ opening: [{ design: 'miner', message: [999] }] })).toMatch(/^opening: message must be an array/);
    expect(await bad({ opponent_blueprints: ['miner'] })).toMatch(/^opponent_base must be the name of a saved base design/);
    expect(await bad({ opponent_base: 'base', opponent_blueprints: [3] })).toBe('opponent_blueprints must be a list of at most 16 design names');
    expect(await bad({ opponent_base: 'nope' })).toBe('not played. the opponent\'s setup: no design named "nope"');
    for (let i = 0; i < HARNESS.simulate.runs; i++) expect((await tools.call('simulate_match', { ticks: 5, opponent: 'mirror' })).text).toContain(`Practice match ${i + 1} `);
    expect(await bad({ ticks: 5 })).toBe(`all ${HARNESS.simulate.runs} practice matches of this session are used`);
  });

  it('is a prep tool: not listed and not run in a match', async () => {
    const lib = await Library.withExamples();
    const m = world(open(30, 12), { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] });
    const inMatch = new ToolExecutor(lib, { match: m, faction: 0 });
    expect(inMatch.defs().map((d) => d.name)).not.toContain('simulate_match');
    expect((await inMatch.call('simulate_match', {})).text).toBe('"simulate_match" is only available during prep');
    expect(new ToolExecutor(lib).defs().map((d) => d.name)).toContain('simulate_match');
  });

  it('is offered in a match that allows it (a dev box), with one session\'s runs for the whole match', async () => {
    const lib = await Library.withExamples();
    const m = world(open(30, 12), { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] });
    const inMatch = new ToolExecutor(lib, { match: m, faction: 0, simulate: true });
    expect(inMatch.defs().map((d) => d.name)).toEqual(expect.arrayContaining(['simulate_match', 'queue_build']));
    expect(inMatch.defs().find((d) => d.name === 'simulate_match')!.description).toContain('this whole match is one session');
    for (let i = 0; i < HARNESS.simulate.runs; i++) {
      inMatch.beginWake(); // runs are counted for the match, not per wake-up
      expect((await inMatch.call('simulate_match', { ticks: 5, opponent: 'mirror' })).text).toContain(`Practice match ${i + 1} `);
    }
    expect((await inMatch.call('simulate_match', { ticks: 5, opponent: 'mirror' })).text).toBe(`all ${HARNESS.simulate.runs} practice matches of this match are used`);
    expect(m.state.tick).toBe(0); // the match itself did not move
  });

  it('a setup with no base program plays, and builds only its opening', async () => {
    const lib = new Library();
    await lib.save('sitter', 'bot', BASIC, IDLE);
    const r = await new ToolExecutor(lib).call('simulate_match', { opponent: 'mirror', ticks: 200, opening: [{ design: 'sitter' }] });
    expect(r.text).toMatch(/tick \d+: built unit \d+ \(sitter\)/);
  });
});

describe('prep with practice matches', () => {
  it('the prep prompt tells the agent to work in rounds with simulate_match; a match prompt does not mention it', () => {
    const budgets = { toolCallsPerWake: 6, outputTokensPerWake: 1000, maxTokensPerCall: 1000, contextTokens: 1000 };
    const p = systemPrompt({ mode: 'prep', budgets });
    expect(p).toContain('# Practice matches');
    expect(p).toContain(`you have ${HARNESS.simulate.runs} runs`);
    expect(p).toContain('work in rounds');
    expect(p).toContain('end_turn, and in prep only simulate_match.');
    expect(systemPrompt({ mode: 'prep', budgets, oneShot: true })).toContain('then play whole matches with simulate_match');
    const m = systemPrompt({ mode: 'match', budgets, map: SMALL, faction: 0, names: ['a', 'b'], site: 0 });
    expect(m).not.toContain('simulate_match');
    expect(m).not.toContain('# Practice matches');
  });

  it('a prep session can simulate, change its setup and simulate again, on the practice map it was given', async () => {
    const seen: string[] = [];
    let told = '';
    const file = await runPrep(new ScriptedAgent(async (o, tools) => {
      told = o.text;
      seen.push((await tools.call('simulate_match', { ticks: 13, opponent: 'mirror' })).text);
      await tools.call('set_base_program', { design: 'foreman', blueprints: ['miner', 'relay', 'raider', 'heavy'] });
      seen.push((await tools.call('simulate_match', { ticks: 13, opponent: 'mirror' })).text);
    }), 'scripted', { practice: { map: SMALL, rules: { buildRate: 1000 } } });
    expect(told).toContain('try the whole setup with simulate_match');
    expect(seen[0]).toContain('=== Tick 13, the end of the match ===');
    expect(seen[0]).not.toContain('Your linked units (3)');          // the idle base built nothing
    expect(seen[1]).toContain('Your linked units (3)');              // the foreman did, at the faster rate
    expect(file.baseProgram).toBe('foreman');
    let scratch = '';
    await runPrep(new ScriptedAgent(async (o) => { scratch = o.text; }), 'scripted', { examples: false });
    expect(scratch).toContain('try the whole setup with simulate_match');
  });

  it('arena prep refuses a practice map that is missing or not a map', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arena-practice-'));
    const cli = async (cfg: object) => { const lines: string[] = []; writeFileSync(join(dir, 'c.json'), JSON.stringify(cfg)); const code = await main(['prep', join(dir, 'c.json')], (l) => lines.push(l)); return { code, out: lines.join('\n') }; };
    const base = { map: join(__dirname, '../maps/faultline.json'), factions: [{ name: 'a', adapter: 'gateway', model: 'local-m', baseUrl: 'http://127.0.0.1:1', apiKeyEnv: 'ORE_WAR_TEST_NO_SUCH_KEY' }, { name: 'b', adapter: 'scripted' }] };
    expect(await cli({ ...base, practiceMap: 'nope.json' })).toMatchObject({ code: 1, out: expect.stringContaining('no such practice map file') });
    writeFileSync(join(dir, 'bad.json'), '{"name":"x"}');
    expect(await cli({ ...base, practiceMap: 'bad.json' })).toMatchObject({ code: 1, out: expect.stringContaining('practice map') });
    // A good one gets as far as needing the key.
    expect(await cli({ ...base, practiceMap: join(__dirname, '../maps/faultline.json') })).toMatchObject({ code: 1, out: expect.stringContaining('ORE_WAR_TEST_NO_SUCH_KEY') });
  });
});
