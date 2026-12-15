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

import { HARNESS } from '../src/config';
import { Library } from '../src/harness/library';
import { FactionView, observe } from '../src/harness/observe';
import { UpdateLog } from '../src/harness/updates';
import { addDesign, IDLE, open, world } from './helpers';

async function scene(rows = open(30, 12)) {
  const m = world(rows, { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] });
  const lib = await Library.withExamples();
  const view = new FactionView(0);
  const step = (n: number) => { for (let i = 0; i < n; i++) { m.tick(); view.track(m); } };
  const part = (key: string, o: Parameters<typeof observe>[3] = { image: false }) => observe(m, view, lib, o).parts!.find((p) => p.key === key)?.text;
  return { m, lib, view, step, part, base: m.unit(m.state.factions[0].baseId)! };
}

describe('what hit the side', () => {
  it('names the lost bot\'s design and its killer, tables the hits taken, and gives part levels only for a studied design', async () => {
    const { m, view, lib, step, part } = await scene();
    const mine = await addDesign(m, 0, IDLE, { antenna: 1 });
    const victim = m.spawn(0, mine, 4, 3);
    victim.hp = 3;
    step(1); // in contact from its first tick
    const gun = m.spawn(1, await addDesign(m, 1, `export function tick(): void { fire(${victim.id}); }`, { weapon: 1 }), 5, 3);
    step(3);
    const report = observe(m, view, lib, { image: false });
    const events = report.parts!.find((p) => p.key === 'events')!.text;
    expect(events).toMatch(new RegExp(`unit ${victim.id} \\(${m.designs[mine].name}\\) destroyed at \\(4,3\\) by unit ${gun.id} of f1 \\(faction 1\\), \\d+ per hit`));
    expect(events).not.toContain('built as');
    const hurt = report.parts!.find((p) => p.key === 'hurt')!.text;
    expect(hurt).toContain('Shots that hit your base or your linked bots since the last wake-up');
    expect(hurt).toMatch(new RegExp(`${gun.id}\\s+f1 \\(faction 1\\)\\s+1\\s+\\d+\\s+\\d+\\s+1`));
    // Nothing new since: no table.
    expect(part('hurt')).toBeUndefined();
    // Studied: the part levels appear.
    const v2 = m.spawn(0, mine, 4, 4); v2.hp = 3;
    step(1);
    const gun2 = m.spawn(1, await addDesign(m, 1, `export function tick(): void { fire(${v2.id}); }`, { weapon: 1 }), 5, 4);
    step(3);
    const text = observe(m, view, lib, { image: false, studied: (pd) => (pd === gun2.partsDesign ? '"gunner" (weapon 1)' : undefined) }).text;
    expect(text).toContain(`by unit ${gun2.id} of f1 (faction 1)`);
    expect(text).toContain('built as "gunner" (weapon 1)');
  });
});

describe('a bot taken over by flashing', () => {
  it('is reported taken over, not lost, and names the flasher\'s faction only when the side could see it', async () => {
    const { m, view, step, part } = await scene();
    m.rules.flashMaxCharge = 100;
    const mine = await addDesign(m, 0, IDLE, { antenna: 1 });
    const victim = m.spawn(0, mine, 4, 3);
    step(1); // in contact from its first tick
    const virus = await addDesign(m, 1, `export function tick(): void { flash(${victim.id}); }`);
    m.spawn(1, virus, 5, 3);
    step(m.rules.flashTicks + 1);
    expect(victim.faction).toBe(1);
    const events = part('events')!;
    expect(events).toContain(`unit ${victim.id} (${m.designs[mine].name}) taken over at (4,3): flashed by f1 (faction 1); it now runs their program`);
    expect(events).not.toContain('lost at');
    // Unseen flasher: the faction is not named.
    view.undeliver();
    const e = m.state.factions[0].events.find((x) => x.type === 'lost' && x.id === victim.id)!;
    delete e.faction;
    expect(part('events')).toContain('flashed by another faction (the flasher was not in sight)');
  });
});

describe('the factory line', () => {
  it('counts building, an empty queue, waiting for ore, and a finished bot with nowhere to go', async () => {
    const { m, step, part, base } = await scene();
    const d = await addDesign(m, 0, IDLE);
    step(5);
    expect(part('factory')).toBe('Factory since the last wake-up (5 ticks): built nothing; building 0 ticks, idle 5: queue empty 5. Ore since the last wake-up: in 0, out 0.');
    base.ore = 0;
    m.apply([{ t: 'build', faction: 0, designId: d }]);
    step(4);
    expect(part('factory')).toContain('idle 4: waiting for ore 4');
    // Every cell beside the base taken: the finished bot waits.
    for (const [dx, dy] of [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]) m.spawn(0, d, base.x + dx, base.y + dy);
    base.ore = 10_000;
    step(200);
    const text = part('factory')!;
    expect(text).toMatch(/built nothing; building \d+ ticks, idle \d+: bot finished but no free cell beside the base to put it \d+/);
  });
});

describe('the factory queue and the store\'s ore', () => {
  it('says what each build waits for, when the one building is done, and where the ore went', async () => {
    const { m, view, lib, step, base } = await scene();
    const report = () => Object.fromEntries(observe(m, view, lib, { image: false }).parts!.map((p) => [p.key, p.text]));
    const d = await addDesign(m, 0, IDLE);
    m.apply([{ t: 'build', faction: 0, designId: d }, { t: 'build', faction: 0, designId: d }]);
    const cost = m.state.factions[0].queue[0].cost, rate = m.rules.buildRate;
    base.ore = cost - 1;
    let r = report();
    expect(r.queue).toContain("a build's ore and crystal are paid in full when it starts");
    expect(r.queue).toMatch(new RegExp(`0  \\S+\\s+waiting for ore \\(needs ${cost} ore, has ${cost - 1}\\)`));
    expect(r.queue).toMatch(new RegExp(`1  \\S+\\s+queued \\(${cost} ore\\)`));
    // With the ore in store the first starts, paid in full at once.
    base.ore = cost + 50;
    step(3);
    expect(base.ore).toBe(50);
    const done = Math.min(3 * rate, cost);
    r = report();
    expect(r.queue).toContain(`building (paid): ${done} of ${cost} built, done about tick ${m.state.tick + Math.ceil((cost - done) / rate)}`);
    expect(r.queue).toMatch(new RegExp(`1  \\S+\\s+queued \\(${cost} ore\\)`));
    expect(r.factory).toContain(`Ore since the last wake-up: in 0, out ${cost} (paid for builds ${cost}).`);
    // Cancelling the one building gives its ore back, and the next starts with it.
    m.apply([{ t: 'cancel', faction: 0, index: 0 }]);
    step(1);
    expect(report().factory).toContain(`in ${cost} (back from cancelled builds ${cost}), out ${cost} (paid for builds ${cost}).`);
  });
});

describe('radio health', () => {
  it('counts words heard garbled, and those in ticks its own side was sending', async () => {
    const { m, step, part, base } = await scene();
    const talk = await addDesign(m, 0, 'export function tick(): void { transmit(1, 5); }', { antenna: 1 });
    const them = await addDesign(m, 1, 'export function tick(): void { transmit(1, 9); }', { antenna: 1 });
    m.spawn(0, talk, base.x + 2, base.y);
    m.spawn(1, them, base.x + 4, base.y);
    step(4);
    expect(part('radio')).toMatch(/Of \d+ words your base and linked bots heard, \d+ were garbled: two or more words sent on one channel in one tick, heard XORed together \(bearing -1\); \d+ of them on a channel and in a tick your own side was sending\./);
  });

  // A base never hears itself, and players took its silent radio_log to mean their base program never ran (trace
  // review, 2026-12-15): the report counts what it sent.
  it('says how many words the base sent, which its own radio_log never shows', async () => {
    const { m, step, part, base } = await scene();
    const prog = await addDesign(m, 0, 'export function tick(): void { transmit(2, 7); }', {}, 'base');
    expect(m.apply([{ t: 'baseProgram', faction: 0, designId: prog }])[0].ok).toBe(true);
    base.ore = 3;
    step(5);
    expect(m.state.factions[0].heard).toEqual([]);
    expect(part('radio')).toBe('Radio: 0 word(s) heard by your base since the last wake-up. Your base sent 3 word(s), which radio_log does not show: no unit hears its own.');
  });
});

describe('failed wake-ups and still bots', () => {
  it('opens with the wake-ups that failed, and shows since when a linked bot has stood still', async () => {
    const { m, view, lib, step, base } = await scene();
    const u = m.spawn(0, await addDesign(m, 0, IDLE), base.x + 3, base.y);
    step(HARNESS.stillInReport + 1);
    view.failed = [100, 200];
    const r = observe(m, view, lib, { image: false });
    expect(r.parts![1]).toEqual({ key: 'failed', text: `YOUR LAST 2 WAKE-UPS FAILED (at ticks 100, 200): your model did not answer, so nothing was done then. This report covers everything since tick 0.` });
    expect(r.parts!.find((p) => p.key === 'linked')!.text).toMatch(new RegExp(`${u.id}\\s+\\S+\\s+\\S+\\s+${u.x}\\s+${u.y}\\s+1 `));
  });
});

describe('turn updates at several intervals', () => {
  it('each tells the shots and hits since its own last update', async () => {
    const { m, view, step } = await scene();
    const victim = m.spawn(0, await addDesign(m, 0, IDLE), 10, 5);
    victim.hp = 10_000;
    m.spawn(1, await addDesign(m, 1, `export function tick(): void { fire(${victim.id}); }`, { weapon: 1 }), 11, 5);
    const short = new UpdateLog(view, 10), long = new UpdateLog(view, 20);
    for (let i = 0; i <= 20; i++) { short.step(m); long.step(m); step(1); }
    const hits = (u: string) => Number(/f1 \(faction 1\)\s+(\d+)/.exec(u)?.[1] ?? 0);
    expect(hits(long.updates[1])).toBe(hits(short.updates[1]) + hits(short.updates[2]));
    expect(hits(long.updates[1])).toBeGreaterThan(0);
  });
});

import { ToolExecutor } from '../src/harness/tools';
import { BASIC } from './helpers';

describe('program versions', () => {
  it('names one version plainly, numbers versions once there are two, and flags one older than saved', async () => {
    const m = world(open(30, 12), { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] });
    const tools = new ToolExecutor(new Library(), { match: m, faction: 0 });
    await tools.call('save_design', { name: 'w', kind: 'bot', parts: BASIC, source: IDLE });
    await tools.call('queue_build', { design: 'w' });
    const first = m.state.factions[0].queue[0].designId;
    expect(tools.programLabel(first)).toBe('w');
    await tools.call('save_design', { name: 'w', kind: 'bot', parts: BASIC, source: IDLE + '\n// v2' });
    expect(tools.programLabel(first)).toBe('w v1 (older than saved)');
    await tools.call('queue_build', { design: 'w' });
    const second = m.state.factions[0].queue[1].designId;
    expect(tools.programLabel(second)).toBe('w v2');
    expect(tools.programLabel(first)).toBe('w v1 (older than saved)');
    expect(tools.programLabel(99999)).toBe('?');
  });
});

describe('report readability', () => {
  it('keeps one-word headers and "-" in empty cells, so a row split on spaces lines up', async () => {
    const { m, step, part, base } = await scene();
    const u = m.spawn(0, await addDesign(m, 0, `export function tick(): void { move(now() % 2 == 0 ? 1 : 3); }`, { antenna: 1 }), base.x + 3, base.y);
    step(2);
    const lines = part('linked')!.split('\n');
    expect(lines[1].split(/\s+/)).toEqual(['id', 'design', 'program', 'x', 'y', 'still_since', 'hp', 'charge_Wt', 'cargo_ore', 'cargo_crystal', 'docked']);
    const row = lines.find((l) => l.startsWith(`${u.id} `))!.split(/\s+/);
    expect(row).toHaveLength(11);
    expect([row[5], row[10]]).toEqual(['-', 'no']);
  });

  it('lists deposits nearest to the base first with their distance, and says which were mined out when none are left', async () => {
    const m = world(open(30, 12), { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }], deposits: [{ x: 8, y: 2, kind: 'ore', amount: 50 }, { x: 3, y: 5, kind: 'ore', amount: 40 }] });
    const lib = await Library.withExamples(), view = new FactionView(0);
    const step = (n: number) => { for (let i = 0; i < n; i++) { m.tick(); view.track(m); } };
    const deposits = () => observe(m, view, lib, { image: false }).parts!.find((p) => p.key === 'deposits')!.text;
    step(1);
    expect(deposits()).toMatch(/nearest first\):\nx +y +kind +amount +dist +seen\n3 +5 +ore +40 +3 +now\n8 +2 +ore +50 +6 +now$/);
    // Both mined out, in plain view of the base.
    m.state.deposits.splice(0);
    step(1);
    expect(deposits()).toBe(`Deposits known: none left (mined out: (3,5) at tick ${m.state.tick}, (8,2) at tick ${m.state.tick})`);
  });

  it('keeps a wreck once out of sight, with the tick it was last seen', async () => {
    const { m, step, part } = await scene();
    const scout = m.spawn(0, await addDesign(m, 0, IDLE, { antenna: 1 }), 15, 2);
    const foe = m.spawn(1, await addDesign(m, 1, IDLE), 17, 2);
    step(1);
    foe.hp = 0;
    step(1);
    const seenAt = m.state.tick;
    expect(part('wrecks')).toMatch(new RegExp(`^${foe.id} +f1 \\(faction 1\\) +17 +2 +\\d+ +0 +now$`, 'm'));
    scout.hp = 0; // the only eye on it gone
    step(3);
    const text = part('wrecks')!;
    expect(text).toMatch(/^Wrecks known \(1; /);
    expect(text).toMatch(new RegExp(`^${foe.id} +f1 \\(faction 1\\) +17 +2 +\\d+ +0 +tick ${seenAt}$`, 'm'));
  });
});
