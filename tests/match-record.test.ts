// The debrief's match record: one side's view of the finished match, with other sides' designs kept unknown unless
// studied, and the tools that offer it only in a debrief.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { Analyst } from '../src/commentary/analyst';
import { Library } from '../src/harness/library';
import { MatchRecord } from '../src/harness/record';
import { ToolExecutor } from '../src/harness/tools';
import type { Replay } from '../src/replay/format';
import { parseReplay } from '../src/replay/reader';

let replay: Replay;
beforeAll(async () => {
  const out = mkdtempSync(join(tmpdir(), 'arena-record-'));
  expect(await main(['run', join(__dirname, '../examples/scripted.json'), '--out', out, '--ticks', '2000'], () => {})).toBe(0);
  replay = parseReplay(readFileSync(join(out, 'match-1.replay.gz')));
});

const ID = 0, KIND = 1, FACTION = 2, PARTS = 13;
const bots = (r: Replay, f: number) => [...new Map(r.ticks.flatMap((t) => t.units.filter((u) => u[KIND] === 0 && u[FACTION] === f).map((u) => [u[ID], u[PARTS]] as const)))];
/** Names of faction `f`'s designs that no other faction uses. */
const only = (r: Replay, f: number) => r.designs.filter((d) => d.faction === f && !r.designs.some((o) => o.faction !== f && o.name === d.name)).map((d) => d.name);
/** The replay with one wake-up of faction `f` that studied unit `id`. */
const studied = (r: Replay, f: number, id: number): Replay => ({
  ...r, wakes: [...r.wakes, { k: 'wake', tick: 10, faction: f, observation: { text: '' }, transcript: [], commands: [], dms: [], notes: '', studied: [{ id, from: 1 - f, design: 'x' }] }],
});

describe('the match record', () => {
  it('sums up the match from one side, naming only its own designs', () => {
    const text = new MatchRecord(replay, 0).summary();
    expect(text).toMatch(/^Your match as /);
    expect(text).toMatch(/Result at tick \d+/);
    expect(text).toContain('Economy, per side');
    expect(text).toContain('(you)');
    expect(text).toMatch(/Your fleet, by the design/);
    expect(text).toMatch(/Shots that hit you: \d+/);
    expect(text).toMatch(/Radio: your units sent \d+ words?/);
    expect(text).toMatch(/Log lines from your units: \d+/);
    expect(text).toMatch(/Your agent woke \d+ times?/);
    expect(text).toContain('You studied no enemy wreck');
    // Faction 1's designs are never named to faction 0.
    for (const name of only(replay, 1)) expect(text).not.toContain(`"${name}"`);
    // Its own are.
    const built = replay.ticks.flatMap((t) => t.ev).find((e) => e.type === 'built' && e.faction === 0);
    if (built) expect(text).toContain(`"${replay.designs.find((d) => d.id === built.designId)!.name}"`);
  });

  it('names an enemy design, with its parts, once a wreck built that way was studied', () => {
    const enemy = bots(replay, 1)[0];
    expect(enemy).toBeDefined();
    const r = new MatchRecord(studied(replay, 0, enemy[0]), 0);
    expect(r.known.has(enemy[1])).toBe(true);
    const d = replay.designs.find((x) => x.id === enemy[1])!;
    const text = r.summary();
    expect(text).toContain('Wrecks you studied: #');
    if (text.includes(`#${enemy[0]}`)) expect(text).toContain(`"${d.name}"`);
    // Only by the side that studied it.
    expect(new MatchRecord(studied(replay, 0, enemy[0]), 1).known.size).toBe(0);
  });

  it('follows only its own units, and masks other sides\' designs in what it says', () => {
    const r = new MatchRecord(replay, 0);
    const mine = bots(replay, 0)[0], theirs = bots(replay, 1)[0];
    expect(r.unitLife({ unit: mine[0] })).toMatch(new RegExp(`^#${mine[0]}: a bot built as`));
    expect(r.unitLife({ unit: theirs[0] })).toMatch(/^error: unit \d+ was never yours/);
    const events = r.events({ type: ['built', 'command', 'wake', 'died', 'shot'] });
    for (const name of only(replay, 1)) expect(events).not.toContain(`"${name}"`);
    expect(events).toMatch(new RegExp(`\\((${replay.header.factions.slice(1).map((f) => f.name).join('|')}) bot\\)`));
    expect(events).not.toMatch(new RegExp(`${replay.header.factions[1].name} built`));
    // The commentator's analyst, with no view, still sees everything.
    expect(new Analyst(replay).unitLife({ unit: theirs[0] })).toMatch(new RegExp(`^#${theirs[0]}`));
  });

  it('is offered as tools only in a debrief that has it', async () => {
    const lib = await Library.withExamples();
    const plain = new ToolExecutor(lib);
    expect(plain.defs().map((d) => d.name)).not.toContain('match_record');
    expect((await plain.call('match_record', {})).text).toMatch(/only available in a debrief/);
    const t = new ToolExecutor(lib, undefined, { record: new MatchRecord(replay, 0) });
    expect(t.defs().map((d) => d.name)).toEqual(expect.arrayContaining(['match_record', 'unit_history', 'match_events']));
    expect((await t.call('match_record', {})).text).toMatch(/^Your match as /);
    const theirs = bots(replay, 1)[0];
    const refused = await t.call('unit_history', { unit: theirs[0] });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/^unit \d+ was never yours/);
    expect((await t.call('match_events', { type: 'died' })).text).toMatch(/^Events in ticks/);
    // The side's own wake-up reports, as it read them.
    const reports = replay.wakes.filter((w) => w.faction === 0);
    const shown = await t.call('match_report', {});
    if (reports.length) expect(shown.text).toContain(reports.at(-1)!.observation.text);
    else expect(shown).toEqual({ isError: true, text: 'your agent was never woken in this match, so there is no report to show' });
    const woken = new MatchRecord(studied(replay, 0, 1), 0);
    expect(woken.report({ at: 50 })).toMatch(/^Your wake-up report at tick 10 \(wake-up \d+ of \d+;/);
    expect(woken.report({ at: 'x' })).toBe('error: at must be a tick, a whole number');
  });
});

describe('the match record, read plainly', () => {
  it('labels a design saved in more than one version, and says a step-budget trap ended only that tick\'s run', () => {
    const [id, parts] = bots(replay, 0)[0];
    const d = replay.designs.find((x) => x.id === parts)!;
    const again = { ...d, id: Math.max(...replay.designs.map((x) => x.id)) + 1 };
    const t = replay.ticks.findIndex((x) => x.units.some((u) => u[ID] === id));
    const ticks = replay.ticks.map((x, i) => (i === t ? { ...x, traps: [...x.traps, [id, 'budget'] as [number, string]] } : x));
    const text = new MatchRecord({ ...replay, designs: [...replay.designs, again], ticks }, 0).summary();
    expect(text).toContain(`"${d.name.slice(0, 39)}${d.name.length > 40 ? '…' : ''}" v1: built`);
    expect(text).toMatch(/Program runs cut short \(trapped\): \d+ times\. Each ended only that tick's run, and the program ran again the next tick, unless it says "stopped for good"\./);
    expect(text).toMatch(/, "[^"]+" v\d: ran out of steps in that tick$/m);
  });

  it('names the file and line a program stopped on, by the program the unit ran', () => {
    const [id] = bots(replay, 0)[0];
    const t = replay.ticks.findIndex((x) => x.units.some((u) => u[ID] === id));
    const prog = replay.ticks[t].units.find((u) => u[ID] === id)![12];
    const designs = replay.designs.map((d) => (d.id === prog ? { ...d, origin: { commit: 'abcdef1234', path: 'bots/tug.ts', blob: 'b' } } : d));
    const ticks = replay.ticks.map((x, i) => (i === t ? { ...x, traps: [...x.traps, [id, 'budget', 84, 1], [id, 'trap: abort', 12]] as typeof x.traps } : x));
    const text = new MatchRecord({ ...replay, designs, ticks }, 0).summary();
    expect(text).toMatch(/^  1x from tick \d+ in 1 unit, "[^"]+": ran out of steps in that tick in a call at bots\/tug\.ts:84$/m);
    expect(text).toMatch(/^  1x from tick \d+ in 1 unit, "[^"]+": trapped at bots\/tug\.ts:12: abort$/m);
  });
});

describe('bots flashed away in the match record', () => {
  it('counts a bot taken over by another side\'s flashing apart from those destroyed, by its design', () => {
    const [id, parts] = bots(replay, 0)[0];
    const t = replay.ticks.findIndex((x) => x.units.some((u) => u[ID] === id));
    const ticks = replay.ticks.map((x, i) => (i === t ? { ...x, ev: [...x.ev, { type: 'flashed', id, faction: 1, from: 0, designId: 0, x: 0, y: 0 }] } : x));
    const text = new MatchRecord({ ...replay, ticks }, 0).summary();
    const name = replay.designs.find((d) => d.id === parts)!.name;
    expect(text).toMatch(new RegExp(`"${name.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^\\n]*: built \\d+, destroyed \\d+, taken over 1, shots`));
    expect(text).toMatch(/1 of yours were flashed by an enemy/);
  });
});
