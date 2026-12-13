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
  deposits: [{ x: 7, y: 4, kind: 'ore', amount: 1500 }, { x: 24, y: 9, kind: 'ore', amount: 1500 }, { x: 5, y: 8, kind: 'fuel', amount: 400 }, { x: 26, y: 5, kind: 'fuel', amount: 400 }],
  sites: [{ x: 2, y: 2 }, { x: 29, y: 11 }],
};
const side = (lib: Library, o: Partial<SimSide> = {}): SimSide => ({ name: 'side', designs: lib.designs, base: 'foreman', blueprints: ['miner', 'relay', 'raider'], ...o });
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
    expect(m.deposits.some((d) => d.kind === 'fuel')).toBe(true);
    expect(m.rows.join('')).toMatch(/#/);
    expect(m.rows.join('')).toMatch(/~/);
  });
});

describe('simulateMatch', () => {
  it('plays two setups to the tick cap and reports what each built, lost and held', async () => {
    const lib = await Library.withExamples();
    const r = report(simulateMatch([side(lib, { name: 'a' }), side(lib, { name: 'b' })], { map: SMALL, ticks: 900, seed: 3 }));
    expect(r.ticks).toBe(900);
    expect(r.factions.map((f) => f.name)).toEqual(['a', 'b']);
    for (const f of r.factions) {
      expect(f.built.miner).toBeGreaterThanOrEqual(4);
      expect(Object.values(f.alive).reduce((a, b) => a + b, 0) + f.lost + f.scrapped).toBeGreaterThanOrEqual(Object.values(f.built).reduce((a, b) => a + b, 0) - f.lost);
      expect(f.baseHp).toBeGreaterThan(0);
      expect(f.eliminatedAt).toBe(-1);
    }
    expect(r.timeline[0]).toEqual({ tick: 0, sides: [{ ore: 400, fuel: 1200, bots: 0, queue: 0, hp: 400 }, { ore: 400, fuel: 1200, bots: 0, queue: 0, hp: 400 }] });
    expect(r.timeline[r.timeline.length - 1].tick).toBe(900);
    expect(r.timeline.length).toBe(HARNESS.simulate.timelineRows + 1);
    expect(r.timeline.some((row) => row.sides[0].bots > 0)).toBe(true);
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
    expect(r.timeline[0].sides[0].queue).toBe(3);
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
    const lost = describeSimulation({ ...r, places: [1, 0], factions: [r.factions[1], r.factions[0]] });
    expect(lost).toMatch(/^YOU LOST: your base fell at tick/);
  });

  it('reports traps, programs that stopped for good, running out of steps and log lines, by design', async () => {
    const lib = await Library.withExamples();
    await lib.save('crasher', 'bot', BASIC, `const a = new StaticArray<i32>(2); export function tick(): void { logi(7, now()); a[now() + 5] = 1; }`);
    await lib.save('spinner', 'bot', BASIC, `export function tick(): void { let x = 0; for (;;) x++; }`);
    await lib.save('deadstart', 'bot', BASIC, `const a = new StaticArray<i32>(4); const x: i32 = a[mapW()]; export function tick(): void {}`);
    const r = report(simulateMatch([side(lib, { base: null, blueprints: [], opening: [{ design: 'crasher' }, { design: 'spinner' }, { design: 'deadstart' }] }), side(lib, { base: null, blueprints: [] })], { map: SMALL, ticks: 300 }));
    const f = r.factions[0];
    expect(f.traps['crasher: trapped']).toBeGreaterThan(10);
    expect(f.traps['spinner: ran out of steps']).toBeGreaterThan(10);
    expect(f.traps['deadstart: stopped for good']).toBe(1);
    expect(f.trapSamples.length).toBe(HARNESS.simulate.samples);
    expect(f.trapSamples[0]).toMatch(/^t\d+ crasher \(unit \d+\): trap: /);
    expect(f.stopped).toHaveLength(1);
    expect(f.stopped[0]).toMatch(/^deadstart \(unit \d+\): start-up code failed/);
    expect(f.logs.length).toBe(HARNESS.simulate.logLines);
    expect(f.logs[0]).toMatch(/^t\d+ crasher \(unit \d+\): 7: \d+$/);
    const text = describeSimulation(r);
    expect(text).toContain('program trouble (ticks): ');
    expect(text).toContain('  never ran again: deadstart');
    expect(text).toContain('first log lines of your units:');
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
    expect(report(simulateMatch([idle, idle], { map: SMALL })).ticks).toBe(HARNESS.simulate.defaultTicks);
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

  it('says which designs ran out of power or stood still, when the fuel store was empty and which deposits ran out', async () => {
    const lib = await Library.withExamples();
    // Little fuel anywhere and little ore: the stores and the deposits run out, and bots are left without power.
    const POOR: MapFile = { ...SMALL, deposits: [{ x: 5, y: 4, kind: 'ore', amount: 40 }, { x: 26, y: 9, kind: 'ore', amount: 40 }, { x: 4, y: 5, kind: 'fuel', amount: 10, regen: 1, cap: 10 }, { x: 27, y: 8, kind: 'fuel', amount: 10, regen: 1, cap: 10 }] };
    const r = report(simulateMatch([side(lib, { name: 'a' }), side(lib, { name: 'b' })], { map: POOR, ticks: 2500, seed: 2, rules: { base: { ...RULES.base, startFuel: 150 } } }));
    const me = r.factions[0];
    expect(me.fuelLow.ticks).toBeGreaterThan(0);
    expect(me.fuelLow.first).toBeGreaterThan(0);
    expect(r.exhausted.map((d) => d.kind).sort()).toEqual(['fuel', 'fuel', 'ore', 'ore']);
    expect(r.exhausted.filter((d) => d.kind === 'fuel').every((d) => d.dryTicks > 0)).toBe(true);
    const miner = me.bots.miner;
    expect(miner.count).toBe(me.built.miner);
    expect(miner.dryTicks).toBeGreaterThan(0);
    expect(miner.firstDry).toBeGreaterThan(0);
    expect(miner.botTicks).toBeGreaterThan(miner.dryTicks);
    const text = describeSimulation(r);
    expect(text).toMatch(/FUEL STORE NEARLY EMPTY \(under 20\) for \d+ of 2500 ticks, first at tick \d+/);
    expect(text).toMatch(/  miner: \d+ \| no power \d+% of the time \(\d+ bot-ticks, first at tick \d+\) \| /);
    expect(text).toContain('--- deposits that ran out (4)');
    expect(text).toMatch(/fuel at \(4,5\): first empty at tick \d+, empty for \d+ ticks in all/);
    expect(text).toMatch(/ore at \(5,4\): first empty at tick \d+\n/);
    // The opponent's bots are not broken down: an agent is told of its own.
    expect(text.match(/by design/g)).toHaveLength(1);
    // Standing with power is counted; a bot that never stands long is not.
    await lib.save('sleeper', 'base', null, 'export function tick(): void {}');
    await lib.save('post', 'bot', BASIC, IDLE);
    const parked = report(simulateMatch([side(lib, { base: 'sleeper', blueprints: [], opening: [{ design: 'post' }] }), side(lib, { base: null, blueprints: [] })], { map: SMALL, ticks: 600 }));
    expect(parked.factions[0].bots.post).toMatchObject({ count: 1, still: 1, longestDocked: true });
    expect(parked.factions[0].bots.post.longest).toBeGreaterThan(500);
    expect(describeSimulation(parked)).toMatch(/post: 1 \| never without power \| 1 stood still, the longest \d+ ticks from tick \d+ at \(\d+,\d+\), beside your base/);
    expect(describeSimulation(parked)).not.toContain('deposits that ran out');
    expect(parked.exhausted).toEqual([]);
  });

  it('says when a factory stood idle with ore it could have spent', async () => {
    const lib = await Library.withExamples();
    await lib.save('sleeper', 'base', null, 'export function tick(): void {}');
    // A base that never builds, holding blueprints and its starting ore: idle from the first tick to the last.
    const lazy = side(lib, { name: 'lazy', base: 'sleeper', blueprints: ['miner'] });
    const r = report(simulateMatch([lazy, side(lib, { base: null, blueprints: [] })], { map: SMALL, ticks: 500 }));
    expect(r.factions[0].idle).toEqual({ ticks: 500, from: 0, to: 500, ore: RULES.base.startOre, fuelMin: expect.any(Number), fuelMax: RULES.base.startFuel });
    expect(r.factions[1].idle).toBeNull(); // no blueprints: it cannot build for itself, so there is nothing to say
    const text = describeSimulation(r);
    expect(text).toContain('FACTORY IDLE: nothing was queued from tick 0 to tick 500 (500 ticks)');
    expect(text.match(/FACTORY IDLE/g)).toHaveLength(1);
    // A factory that keeps building is not called idle, and a short wait is not reported.
    const busy = report(simulateMatch([side(lib), lazy], { map: SMALL, ticks: 250 }));
    expect(busy.factions[0].idle!.to - busy.factions[0].idle!.from).toBeLessThan(250);
    expect(describeSimulation(busy)).not.toContain('FACTORY IDLE');
  });

  it('counts bots scrapped by a base, bots taken by flashing and what is hauled in', async () => {
    const lib = await Library.withExamples();
    await lib.save('scrapper', 'base', null, `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) == faction()) { scrap(seenId(i)); return; } }`);
    await lib.save('sitter', 'bot', BASIC, IDLE);
    const r = report(simulateMatch([side(lib, { base: 'scrapper', blueprints: [], opening: [{ design: 'sitter', count: 2 }] }), side(lib, { base: null, blueprints: [] })], { map: SMALL, ticks: 200 }));
    expect(r.factions[0].scrapped).toBe(2);
    expect(r.factions[0].alive).toEqual({});
    expect(describeSimulation(r)).toContain('scrapped: 2;');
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
    expect(r.text).toContain('--- you (you) ---');
    expect(r.text).toContain('--- opponent (examples) ---');
    expect(r.text).toContain('built: 1 relay');                       // the examples' opening
    expect(r.text).toMatch(/\n500 \| \d+ \d+ \d+ \d+ \d+ \| \d+ \d+ \d+ \d+ \d+$/);
    expect(r.text.length).toBeLessThan(HARNESS.toolResultChars);
  });

  it('plays a mirror, another setup from the library, and other seeds and sites', async () => {
    const { lib, tools } = await prep();
    const mirror = await tools.call('simulate_match', { opponent: 'mirror', ticks: 300, seed: 9, site: 1 });
    expect(mirror.text).toMatch(/^Practice match 1 against mirror, seed 9, starting at site 1\./);
    await lib.save('idle', 'base', null, IDLE);
    const old = await tools.call('simulate_match', { opponent_base: 'idle', opponent_blueprints: ['miner'], ticks: 300, opening: [{ design: 'miner', count: 2 }, { design: 'relay', message: [9, 9] }] });
    expect(old.text).toMatch(/^Practice match 2 against your "idle"/);
    expect(old.text).toMatch(/--- opponent \(your "idle"\) ---\n[^\n]*\nbuilt: none/);
    // Another base and other blueprints for one's own side, without changing what the library starts matches with.
    const other = await tools.call('simulate_match', { base: 'idle', blueprints: [], opponent_base: 'idle', ticks: 50 });
    expect(other.text).toMatch(/--- you \(you\) ---\n[^\n]*\nbuilt: none/);
    expect(lib.baseProgram).toBe('foreman');
    expect(lib.blueprints).toEqual(['miner', 'relay', 'raider', 'fighter']);
  });

  it('uses the practice map and rules it was given', async () => {
    const custom = await prep({ map: SMALL, rules: { buildRate: 1000 } });
    const r = await custom.tools.call('simulate_match', { ticks: 13, opponent: 'mirror' });
    expect(r.text).toMatch(/\n13 \| \d+ \d+ 3 0 400 \| /);          // a 13-tick match, and three miners already built at the faster rate
  });

  it('refuses bad arguments without using up a run, and stops at the limit', async () => {
    const { tools } = await prep();
    const bad = async (a: Record<string, unknown>) => (await tools.call('simulate_match', a)).text;
    expect(await bad({ ticks: -1 })).toBe('ticks must be a whole number, 0 or more');
    expect(await bad({ seed: 1.5 })).toBe('seed must be a whole number, 0 or more');
    expect(await bad({ site: 3 })).toBe('not played. site must be 0 or 1');
    expect(await bad({ opponent: 'nobody' })).toBe('opponent must be "examples", "rush" or "mirror"');
    expect(await bad({ blueprints: 'miner' })).toBe('blueprints must be a list of at most 16 design names');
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

  it('a setup with no base program plays, and builds only its opening', async () => {
    const lib = new Library();
    await lib.save('sitter', 'bot', BASIC, IDLE);
    const r = await new ToolExecutor(lib).call('simulate_match', { opponent: 'mirror', ticks: 200, opening: [{ design: 'sitter' }] });
    expect(r.text).toContain('built: 1 sitter');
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
      await tools.call('set_base_program', { design: 'foreman', blueprints: ['miner', 'relay', 'raider'] });
      seen.push((await tools.call('simulate_match', { ticks: 13, opponent: 'mirror' })).text);
    }), 'scripted', { practice: { map: SMALL, rules: { buildRate: 1000 } } });
    expect(told).toContain('try the whole setup with simulate_match');
    expect(seen[0]).toMatch(/\n13 \| \d+ \d+ 0 0 400 \| /);          // the plain base program builds nothing
    expect(seen[1]).toMatch(/\n13 \| \d+ \d+ 3 0 400 \| /);          // the foreman has miners out
    expect(file.baseProgram).toBe('foreman');
    let scratch = '';
    await runPrep(new ScriptedAgent(async (o) => { scratch = o.text; }), 'scripted', { examples: false });
    expect(scratch).toContain('try the whole setup with simulate_match');
  });

  it('arena prep refuses a practice map that is missing or not a map', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arena-practice-'));
    const cli = async (cfg: object) => { const lines: string[] = []; writeFileSync(join(dir, 'c.json'), JSON.stringify(cfg)); const code = await main(['prep', join(dir, 'c.json')], (l) => lines.push(l)); return { code, out: lines.join('\n') }; };
    const base = { map: join(__dirname, '../maps/faultline.json'), factions: [{ name: 'a', adapter: 'anthropic', model: 'm', apiKeyEnv: 'ORE_WAR_TEST_NO_SUCH_KEY' }, { name: 'b', adapter: 'scripted' }] };
    expect(await cli({ ...base, practiceMap: 'nope.json' })).toMatchObject({ code: 1, out: expect.stringContaining('no such practice map file') });
    writeFileSync(join(dir, 'bad.json'), '{"name":"x"}');
    expect(await cli({ ...base, practiceMap: 'bad.json' })).toMatchObject({ code: 1, out: expect.stringContaining('practice map') });
    // A good one gets as far as needing the key.
    expect(await cli({ ...base, practiceMap: join(__dirname, '../maps/faultline.json') })).toMatchObject({ code: 1, out: expect.stringContaining('ORE_WAR_TEST_NO_SUCH_KEY') });
  });
});
