// The replay analyst: every question on three short matches (the scripted example, a match with model-like agents,
// and one made to hang on three signals), paging, bad arguments, and counterfactual re-runs.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { ANALYST_TOOLS, Analyst, EVENT_TYPES, LIMITS, isError } from '../src/commentary/analyst';
import type { Replay } from '../src/replay/format';
import { emptyReplay, parseReplay } from '../src/replay/reader';
import { Resim } from '../src/replay/resim';
import { agentMatch } from './fixtures/agent-match';
import { CHANNEL, ORDER_TICK, WORD, signalMatch } from './fixtures/signal-match';

let scripted: Replay, agents: Replay, signals: Replay;
let S: Analyst, A: Analyst, G: Analyst;
beforeAll(async () => {
  const out = mkdtempSync(join(tmpdir(), 'arena-analyst-'));
  // Long enough for first contacts, shots, bots destroyed and wrecks, and short of the first base falling (1790 with
  // diagonal moves), so the match runs to its cap.
  expect(await main(['run', join(__dirname, '../examples/scripted.json'), '--out', out, '--ticks', '1700'], () => {})).toBe(0);
  scripted = parseReplay(readFileSync(join(out, 'match-1.replay.gz')));
  agents = parseReplay(await agentMatch(400));
  signals = parseReplay(await signalMatch());
  S = new Analyst(scripted); A = new Analyst(agents); G = new Analyst(signals);
});

/** Every row of a paged answer, by following its closing line to the end. */
function allRows(ask: (from: number) => string): { head: string; rows: string[]; pages: number } {
  const rows: string[] = [];
  let head = '', pages = 0;
  for (let from = 1; ;) {
    const text = ask(from);
    expect(isError(text), text).toBe(false);
    expect(text.length).toBeLessThanOrEqual(LIMITS.answer);
    const lines = text.split('\n'), more = /^… rows (\d+)-(\d+) of (\d+)\.(?: For more, call again with from = (\d+)\.| That is the end\.)$/.exec(lines[lines.length - 1]);
    pages++;
    if (!more) { expect(pages).toBe(1); return { head: lines[0], rows: lines.slice(1), pages }; }
    expect(Number(more[1])).toBe(from);
    const n = Number(more[2]) - from + 1;
    expect(n).toBeGreaterThan(0); expect(n).toBeLessThanOrEqual(LIMITS.rows);
    head = lines[0];
    rows.push(...lines.slice(lines.length - 1 - n, lines.length - 1));
    if (!more[4]) { expect(rows.length).toBe(Number(more[3])); return { head, rows, pages }; }
    from = Number(more[4]);
  }
}
const idsOf = (r: Replay, kind: number, faction?: number) => [...new Set(r.ticks.flatMap((t) => t.units.filter((u) => u[1] === kind && (faction === undefined || u[2] === faction)).map((u) => u[0])))];
const bad = (text: string, about: string | RegExp) => { expect(isError(text), text).toBe(true); expect(text).toMatch(about); expect(text.split('\n').length).toBe(1); };

describe('match summary', () => {
  it('says who played, how it ended, what happened and how each side fared', () => {
    const text = S.summary();
    expect(text).toContain('Match on map "ridge-four"');
    expect(text).toContain('1700 ticks recorded (0 to 1699)');
    for (const f of ['red', 'blue', 'amber', 'green']) expect(text).toMatch(new RegExp(`  \\d ${f} \\(model scripted\\), base #\\d+ at \\(\\d+,\\d+\\)`));
    expect(text).toMatch(/Result at tick 1700: 1st=? \w+, /);
    const built = scripted.ticks.reduce((n, t) => n + t.ev.filter((e) => e.type === 'built').length, 0), shots = scripted.ticks.reduce((n, t) => n + t.shots.length, 0);
    expect(shots).toBeGreaterThan(0);
    expect(text).toContain(`built ${built},`); expect(text).toContain(`shot ${shots},`); expect(text).toMatch(/died \d+/); expect(text).toMatch(/wake \d+, command \d+/);
    // The economy table: a few rows, the first and the last tick among them, one column per faction.
    const rows = text.split('\n').filter((l) => /^  \d+ +(\d+\/\d+\/\d+\/\d+|out)/.test(l));
    expect(rows.length).toBe(LIMITS.curve);
    expect(rows[0]).toMatch(/^  0 +0\/\d+\/0\/1000 +0\//); expect(rows[rows.length - 1]).toMatch(/^  1699 /);
    const base = scripted.ticks[1699].units.find((u) => u[1] === 1 && u[2] === 0)!, bots = scripted.ticks[1699].units.filter((u) => u[1] === 0 && u[2] === 0).length;
    expect(rows[rows.length - 1]).toContain(base ? `${bots}/${base[7]}/${base[6]}/${base[5]}` : 'out');
    expect(text).toMatch(/tick \d+: first contact between \w+ and \w+: #\d+ \(\w+ \w+\) at \(\d+,\d+\) had #\d+ \(\w+ \w+\) at \(\d+,\d+\) within sight/);
    expect(text).toMatch(/  red: \d+ "base" \(base\)|  red: \d+ "\w+" \(bot, built \d+\)/);
    expect(text.length).toBeLessThanOrEqual(LIMITS.answer);
  });
  it('marks a draw, a one-shot match, a stopped one and a replay with no end', () => {
    expect(G.summary()).toContain('Result at tick 140: 1st= red, 1st= blue.');
    expect(G.summary()).toContain('blue: none');
    const cut = new Analyst({ ...signals, end: undefined, header: { ...signals.header, oneShot: true } });
    expect(cut.summary()).toContain('Result: none recorded'); expect(cut.summary()).toContain('one-shot');
    expect(new Analyst({ ...signals, end: { ...signals.end!, stopped: 'the owner stopped it' } }).summary()).toContain('(stopped early: the owner stopped it)');
    // A faction whose base is gone is "out"; no meeting is said so.
    const alone = new Analyst({ ...signals, ticks: signals.ticks.slice(0, 40).map((t) => ({ ...t, units: t.units.filter((u) => u[2] === 0) })) });
    expect(alone.summary()).toMatch(/ out$/m); expect(alone.summary()).toContain('First contacts: none'); expect(alone.summary()).toContain('1 blue (model scripted), no base in the record');
  });
  it("says what a fallen base held when it fell, which the table's samples miss", () => {
    const fell = new Analyst({ ...signals, ticks: signals.ticks.slice(0, 40).map((t, i) => (i < 23 ? t : { ...t, units: t.units.filter((u) => !(u[1] === 1 && u[2] === 1)) })) });
    const base = signals.ticks[22].units.find((u) => u[1] === 1 && u[2] === 1)!, bots = signals.ticks[22].units.filter((u) => u[1] === 0 && u[2] === 1).length;
    expect(fell.summary()).toContain(`  blue's base fell at tick 23 with ${base[7]} ore and ${base[6]} crystal in store, ${bots} bots alive.`);
    expect(G.summary()).not.toContain('base fell');
  });
  it('answers for a replay with nothing in it yet', () => {
    const none = new Analyst(emptyReplay(signals.header));
    expect(none.summary()).toContain('0 ticks recorded.'); expect(none.summary()).toContain('nothing happened');
    for (const text of [none.events(), none.radio(), none.touches(), none.mapAt({ tick: 0, x: 1, y: 1 }), none.counterfactual({ tick: 0 })]) bad(text, 'the replay has no ticks recorded');
    expect(none.designs()).toBe('Designs: 0. Read one with design_source.\nNone.');
    bad(none.source({ design: 0 }), 'Designs: none'); bad(none.wakes({ faction: 0 }) === 'x' ? '' : none.wake({ faction: 0 }), 'red has no wake-ups in the record');
    expect(none.wakes({ faction: 0 })).toContain(': 0.'); expect(none.messages()).toBe('Direct messages: 0.\nNone.');
  });
});

describe('events', () => {
  it('lists what happened, filtered by ticks, type, faction and unit, a page at a time', () => {
    const all = allRows((from) => S.events({ from }));
    expect(all.pages).toBeGreaterThan(2);
    expect(all.head).toBe(`Events in ticks 0 to 1699, of every type but log, shot and radio: ${all.rows.length}.`);
    const ticks = all.rows.map((r) => Number(/^tick (\d+) \[/.exec(r)![1]));
    expect([...ticks].sort((a, b) => a - b)).toEqual(ticks);
    expect(all.rows.some((r) => r.includes('[shot]') || r.includes('[log]'))).toBe(false);
    for (const type of ['built', 'died', 'wake', 'command', 'contact']) expect(all.rows.some((r) => r.includes(`[${type}]`)), type).toBe(true);

    const died = allRows((from) => S.events({ type: 'died', from })).rows;
    expect(died.length).toBe(scripted.ticks.reduce((n, t) => n + t.ev.filter((e) => e.type === 'died').length, 0));
    expect(died.some((r) => /^tick \d+ \[died\] #\d+ \(\w+ \w+\) was destroyed at \(\d+,\d+\), shot this tick by #\d+ \(\w+ \w+\)/.test(r))).toBe(true);
    const shots = allRows((from) => S.events({ type: ['shot'], from_tick: 0, to_tick: 99999, from })).rows;
    expect(shots.length).toBe(scripted.ticks.reduce((n, t) => n + t.shots.length, 0));
    expect(shots[0]).toMatch(/^tick \d+ \[shot\] #\d+ \(\w+ \w+\) shot #\d+ \(\w+ \w+\) for \d+$/);

    const first = scripted.ticks.find((t) => t.ev.some((e) => e.type === 'died'))!, dead = first.ev.find((e) => e.type === 'died')!;
    const one = S.events({ unit: dead.id, type: ['built', 'died', 'shot'], faction: dead.faction });
    expect(one).toContain(`[built] ${scripted.header.factions[dead.faction!].name} built #${dead.id}`); expect(one).toContain(`[died] #${dead.id}`);
    expect(one).toMatch(new RegExp(`involving ${scripted.header.factions[dead.faction!].name}, involving #${dead.id} `));
    expect(S.events({ from_tick: first.t, to_tick: first.t, type: 'died', faction: scripted.header.factions[dead.faction!].name })).toContain(`[died] #${dead.id}`);
    expect(S.events({ from_tick: 1, to_tick: 1, type: 'eliminated' })).toBe('Events in ticks 1 to 1, of type eliminated: 0.\nNone.');
    // Commands and wake-ups are told in words; logs too.
    expect(G.events({ type: 'command' })).toContain(`tick ${ORDER_TICK} [command] red's agent ordered: touch-send [9] to #`);
    expect(G.events({ type: 'log' })).toMatch(/\[log\] #\d+ \(red listener\) logged: 7: 42/);
    expect(A.events({ type: 'wake', from_tick: 0, to_tick: 0 })).toContain("[wake] red's agent woke (2 commands, 1 message sent)");
    expect(A.events({ type: 'wake' })).toMatch(/blue's agent woke \(skipped: model call failed: endpoint answered 503\)/);
  });
  it('tells every kind of simulator event and command in words', () => {
    const t0 = signals.ticks[50], bot = idsOf(signals, 0)[0], base = idsOf(signals, 1, 0)[0];
    const made = new Analyst({
      ...signals,
      cmds: [{ k: 'cmd', tick: 50, commands: [
        { t: 'build', faction: 0, designId: 0, message: [1, 2], firmware: 1 }, { t: 'cancel', faction: 0, index: 0 }, { t: 'baseProgram', faction: 0, designId: 7, blueprints: [0, 1] },
        { t: 'baseProgram', faction: 0, designId: 7 }, { t: 'reflash', faction: 0, unitId: bot, designId: 1 }, { t: 'scrap', faction: 0, unitId: bot }, { t: 'mystery' } as never] }],
      ticks: signals.ticks.map((t) => (t !== t0 ? t : { ...t, traps: [[bot, 'ran out\nof steps']], ev: [
        { type: 'flashed', id: bot, faction: 1, from: 0, designId: 1, x: 4, y: 5 }, { type: 'flashed', id: bot, faction: 0, from: 0, designId: 1, x: 4, y: 5 },
        { type: 'delivered', id: bot, faction: 1 }, { type: 'scrapped', id: bot, faction: 0, x: 4, y: 5 },
        { type: 'eliminated', id: base, faction: 0 }, { type: 'novel' }] })),
    });
    const text = made.events({ from_tick: 50, to_tick: 50, type: [...EVENT_TYPES] });
    for (const want of ['build "listener", telling it [1, 2], carrying "caller"', 'cancel build queue item 0', 'run design 7 on the base with blueprints "listener", "caller"', `reflash #${bot} with "caller"`, `scrap #${bot}`, '{"t":"mystery"}',
      `blue flashed red's #${bot} at (4,5): it changed side and now runs "caller"`, `red reflashed its own #${bot} in the field at (4,5) with "caller"`, `blue hauled the wreck of #${bot} (red listener) into its base`,
      `red scrapped #${bot} (red listener) at its base`, `red's base #${base} was destroyed: red is eliminated`, `[trap] the program of #${bot} (red listener) stopped: ran out of steps`])
      expect(text).toContain(want);
    expect(made.summary()).toContain('novel 1');
    expect(made.events({ from_tick: 50, to_tick: 50, type: 'command', unit: bot }).split('\n').length).toBe(3);
    // How it ended shows in its life, and its program stopping.
    expect(made.unitLife({ unit: bot })).toMatch(/Its program stopped: tick 50: ran out of steps\.\nEnd: scrapped at its base at tick 50, last at .* Its wreck was hauled into blue's base at tick 50\./);
    const towed = new Analyst({ ...signals, ticks: signals.ticks.map((t) => (t !== t0 ? t : { ...t, ev: [{ type: 'died', id: 99 }, { type: 'built' }] })) });
    expect(towed.events({ from_tick: 50, to_tick: 50 })).toContain('[died] #99 was destroyed\n'); expect(towed.events({ from_tick: 50, to_tick: 50 })).toContain('[built] unknown built  from no program');
    expect(made.unitLife({ unit: base })).toContain('End: destroyed, which eliminated its faction at tick 50');
  });
  it('refuses a bad question in one line', () => {
    bad(S.events({ type: 'explosion' }), /there is no event type "explosion"\. Types: built, died/);
    bad(S.events({ faction: 9 }), /there is no faction 9\. Factions: 0 red, 1 blue, 2 amber, 3 green/);
    bad(S.events({ faction: 'mauve' }), 'there is no faction "mauve"');
    bad(S.events({ unit: 5 }), 'there is no unit 5 in the record');
    bad(S.events({ from_tick: 5000 }), 'there is no from_tick 5000: the match has ticks 0 to 1699');
    bad(S.events({ from_tick: 10, to_tick: 5 }), 'from_tick (10) is after to_tick (5)');
    bad(S.events({ from_tick: 1.5 }), 'from_tick must be a whole number');
    bad(S.events({ from_tick: -1 }), 'from_tick must be 0 or more');
    bad(S.events({ from: 0 }), 'from must be 1 or more');
    bad(S.events({ from: 1e6 }), /from is past the end: there are only \d+ rows/);
    bad(S.events({ unit: {} }), 'unit must be a whole number');
  });
});

describe('a unit\'s life', () => {
  it('tells a bot from its building to its end', () => {
    const first = scripted.ticks.find((t) => t.ev.some((e) => e.type === 'died'))!, dead = first.ev.find((e) => e.type === 'died')!;
    const id = dead.id!, built = scripted.ticks.find((t) => t.ev.some((e) => e.type === 'built' && e.id === id))!;
    const text = S.unitLife({ unit: id });
    expect(text).toMatch(new RegExp(`^#${id}: a bot built as "\\w+" \\(design \\d+\\) for \\w+ at tick ${built.t}\\.\nIn the record from tick ${built.t} to tick ${first.t - 1}\\.`));
    expect(text).toMatch(/Owner: \w+ from tick \d+\./); expect(text).toMatch(/Program: "\w+" from tick \d+\. Firmware it carried at tick \d+: "\w+"\./);
    const path = /Path \(tick: x,y; every (\d+) ticks?\): (.*)/.exec(text)!;
    const pts = path[2].split(' · ');
    expect(pts.length).toBeGreaterThan(2); expect(pts.length).toBeLessThanOrEqual(LIMITS.path + 1);
    for (const p of pts) { const [, t, x, y] = /^(\d+): (\d+),(\d+)$/.exec(p)!.map(Number); const row = scripted.ticks[t].units.find((u) => u[0] === id)!; expect([row[3], row[4]]).toEqual([x, y]); }
    expect(pts[0]).toMatch(new RegExp(`^${built.t}: `)); expect(pts[pts.length - 1]).toMatch(new RegExp(`^${first.t - 1}: `));
    expect(text).toMatch(/Moved \d+ cells in \d+ ticks; in radio contact with its base for \d+ of them\./);
    expect(text).toMatch(/Carried: most ore \d+.*Battery \(watt-ticks\): \d+ at tick \d+, lowest \d+ \(tick \d+\), \d+ at tick \d+\./);
    expect(text).toMatch(/Took \d+ in \d+ shots? \(first at tick \d+; from #\d+ \(\w+ \w+\)/);
    expect(text).toMatch(new RegExp(`End: destroyed at tick ${first.t}, last at \\(\\d+,\\d+\\)\\.`));
    expect(text.length).toBeLessThan(LIMITS.answer);
    // A stretch of it.
    const part = S.unitLife({ unit: id, from_tick: built.t + 5, to_tick: built.t + 9 });
    expect(part).toContain(`what follows covers ticks ${built.t + 5} to ${built.t + 9}`); expect(part).toContain('(tick: x,y; every tick)'); expect(part).toContain('in 5 ticks');
    bad(S.unitLife({ unit: id, from_tick: first.t + 1 }), `unit ${id} is in the record only from tick ${built.t} to tick ${first.t - 1}`);
    // A shooter, and a miner that carried something.
    const shooter = scripted.ticks.find((t) => t.shots.length)!.shots[0][0];
    expect(S.unitLife({ unit: shooter })).toMatch(/dealt \d+ in \d+ shots? \(at #\d+/);
    const carrier = scripted.ticks.find((t) => t.units.some((u) => u[1] === 0 && u[7] > 0))!.units.find((u) => u[1] === 0 && u[7] > 0)![0];
    expect(S.unitLife({ unit: carrier })).toMatch(/most ore [1-9]\d* \(tick \d+\)/);
  });
  it('tells a base, a bot alive at the end and one that vanishes', () => {
    const [listener, caller] = idsOf(signals, 0), base = idsOf(signals, 1, 0)[0];
    expect(G.unitLife({ unit: base })).toMatch(/^#\d+: the base of red at \(3,5\)\.\nIn the record from tick 0 to tick 139\.\nOwner: red from tick 0\.\nStores: ore 340 at tick 0, 280 at tick 139; crystal 0 at tick 0, 0 at tick 139\./);
    expect(G.unitLife({ unit: listener })).toContain('End: still on the map at the last tick (139), at (23,5) with 20 hit points.');
    expect(G.unitLife({ unit: listener })).toContain('Signals: sent 0 radio words, heard 1; sent 0 touch packets, was sent 1. Log lines: 1.');
    expect(G.unitLife({ unit: caller })).toContain('sent 1 radio word, heard 0; sent 1 touch packet, was sent 1');
    const gone = new Analyst({ ...signals, ticks: signals.ticks.map((t) => (t.t < 100 ? { ...t, ev: [] } : { ...t, units: t.units.filter((u) => u[0] !== caller) })) });
    expect(gone.unitLife({ unit: caller })).toMatch(/for red, first in the record at tick 29\.[^]*End: gone from the record after tick 99, last at \(3,6\)\./);
    // Changes of owner, program and tow are listed, and a long list is cut short.
    const turned = new Analyst({ ...signals, ticks: signals.ticks.map((t) => ({ ...t, units: t.units.map((u) => (u[0] !== caller ? u : u.map((v, i) => (i === 2 ? t.t % 2 : i === 12 ? (t.t > 60 ? 0 : 1) : i === 10 ? (t.t === 70 ? listener : 0) : v)))) })) });
    const text = turned.unitLife({ unit: caller });
    expect(text).toMatch(/Owner: blue from tick 29; red from tick 30; .*; and \d+ more\./); expect(text).toContain('Program: "caller" from tick 29; "listener" from tick 61.'); expect(text).toContain(`Towed: #${listener} from tick 70.`);
    bad(G.unitLife({}), 'missing argument "unit"'); bad(G.unitLife({ unit: 1 }), 'there is no unit 1');
  });
});

describe('the map around a cell', () => {
  it('draws the ground, the units, the wrecks and the deposits, with a legend and a table', () => {
    const text = G.mapAt({ tick: 100, x: 5, y: 5 });
    const lines = text.split('\n');
    expect(lines[0]).toBe('Tick 100, cells x 0 to 11 (left to right), y 0 to 11 (top to bottom):');
    expect(lines.slice(1, 13)).toEqual(['  0 ............', '  1 ............', '  2 ..........#~', '  3 ............', '  4 ............', '  5 ...A........', '  6 ...a........', '  7 ............', '  8 ............', '  9 ......$.....', ' 10 ............', ' 11 ............']);
    expect(lines[13]).toContain('Legend: . open, # mountain, ~ water, $ ore, % crystal, x wreck'); expect(lines[13]).toContain('A/a red, B/b blue');
    expect(lines[14]).toBe('In it: 2 units, 1 other thing.');
    expect(lines[15]).toMatch(/^#\d+ \(red base\) at \(3,5\): hp 1000, ore 280, crystal 0$/);
    expect(lines[16]).toMatch(/^#\d+ \(red caller\) at \(3,6\): hp 20, battery \d+ Wt, ore 0, cargo crystal 0, in contact, runs "caller"$/);
    expect(lines[17]).toBe('ore deposit at (6,9): 50 left');
    // The other side of the map, a smaller radius, the edge.
    const east = G.mapAt({ tick: 139, x: 23, y: 5, radius: 3 }).split('\n');
    expect(east[0]).toBe('Tick 139, cells x 20 to 23 (left to right), y 2 to 8 (top to bottom):');
    expect(east[4]).toBe('  5 ...a'); expect(east[5]).toBe('  6 B...');
    expect(G.mapAt({ tick: 0, x: 15, y: 2, radius: 1 })).toContain('crystal deposit at (15,2): 80 left');
    expect(G.mapAt({ tick: 0, x: 12, y: 9, radius: 1 })).toMatch(/In it: 0 units, 0 other things\.\nNothing but ground\.$/);
  });
  it('shows wrecks, mined deposits and bots out of contact as the record has them', () => {
    const t = scripted.ticks.findLast((x) => x.wrecks.some((w) => !w[4]))!, w = t.wrecks.find((x) => !x[4])!;
    const text = S.mapAt({ tick: t.t, x: w[1], y: w[2], radius: 2 });
    expect(text).toContain(`wreck of #${w[0]} (`);
    const rowOf = text.split('\n')[1 + w[2] - Math.max(0, w[2] - 2)], cell = rowOf[4 + w[1] - Math.max(0, w[1] - 2)];
    expect(scripted.ticks[t.t].units.some((u) => u[3] === w[1] && u[4] === w[2]) ? /[a-d]/ : /x/).toSatisfy((re: RegExp) => re.test(cell));
    // A deposit that has been mined shows what is left at that tick.
    const mined = scripted.ticks.find((x) => x.deposits.length)!, [dx, dy, left] = mined.deposits[mined.deposits.length - 1];
    expect(S.mapAt({ tick: mined.t, x: dx, y: dy, radius: 1 })).toMatch(new RegExp(`(ore|crystal) deposit at \\(${dx},${dy}\\): ${left} left`));
    const before = scripted.header.map.deposits.find((d) => d.x === dx && d.y === dy)!;
    if (mined.t > 0) expect(S.mapAt({ tick: 0, x: dx, y: dy, radius: 1 })).toContain(`deposit at (${dx},${dy}): ${before.amount} left`);
    // With open radio the example bots all have antennas, so one is taken out of contact in a copy of the record.
    const at = scripted.ticks[1500], lone = at.units.find((u) => u[1] === 0)!;
    const cut = new Analyst({ ...scripted, ticks: scripted.ticks.map((x) => (x !== at ? x : { ...x, units: x.units.map((u) => (u === lone ? u.map((v, i) => (i === 11 ? 0 : v)) : u)) })) });
    expect(cut.mapAt({ tick: at.t, x: lone[3], y: lone[4], radius: 1 })).toMatch(new RegExp(`#${lone[0]} \\(.*out of contact`));
    const big = S.mapAt({ tick: 1699, x: 20, y: 15, radius: 12 });
    expect(big.length).toBeLessThanOrEqual(LIMITS.answer); expect(isError(big)).toBe(false);
    // An ore deposit mined out is gone from the map; a tow is said.
    const tug = at.units.find((u) => u[1] === 0)!;
    const made = new Analyst({ ...scripted, ticks: scripted.ticks.map((x) => (x.t !== 5 ? x : { ...x, deposits: [[before.x, before.y, 0]], units: x.units.map((u) => (u[0] === x.units.find((v) => v[1] === 0)?.[0] ? u.map((v, i) => (i === 10 ? 77 : v)) : u)) })) });
    const five = scripted.ticks[5].units.find((u) => u[1] === 0);
    if (before.kind === 'ore') expect(made.mapAt({ tick: 6, x: dx, y: dy, radius: 1 })).not.toContain(`deposit at (${dx},${dy})`);
    if (five) expect(made.mapAt({ tick: 5, x: five[3], y: five[4], radius: 1 })).toContain('towing #77');
    expect(tug).toBeDefined();
  });
  it('refuses a bad question', () => {
    bad(G.mapAt({ x: 1, y: 1 }), 'missing argument "tick"'); bad(G.mapAt({ tick: 140, x: 1, y: 1 }), 'there is no tick 140: the match has ticks 0 to 139');
    bad(G.mapAt({ tick: 1, x: 24, y: 1 }), 'x must be from 0 to 23'); bad(G.mapAt({ tick: 1, x: 1, y: -1 }), 'y must be from 0 to 11');
    bad(G.mapAt({ tick: 1, x: 1, y: 1, radius: 13 }), 'radius must be from 1 to 12'); bad(G.mapAt({ tick: 'soon', x: 1, y: 1 }), 'tick must be a whole number');
  });
});

describe('inspecting a unit', () => {
  it('shows its program, variables and memory at a tick, by re-simulation', () => {
    const [listener, caller] = idsOf(signals, 0), base = idsOf(signals, 1, 0)[0];
    const text = G.inspect({ tick: 100, unit: listener, mem_from: 40000, mem_len: 20 });
    expect(text).toContain(`#${listener} (red listener) at tick 100: a bot on the map.`);
    expect(text).toContain('Program: "listener" (design 0); built as "listener" (design 0); carries "listener" (design 0) as firmware. It runs.');
    expect(text).toContain('Source line: not available.');
    expect(text).toMatch(/Memory: \d+ bytes? of 65536 changed in this tick \(0x[0-9a-f]{4}/);
    expect(text).toContain('Bytes 0x9c40 to 0x9c53:\n  9c40: 2a 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00\n  9c50: 00 00 00 00');
    expect(text).toMatch(new RegExp(`Variables \\(module level; \\* changed in this tick\\): 2\\.\n  heard = ${WORD}\n  touched = 42$`));
    // The tick a variable changes, it is starred; the tick before the touch arrived, the byte is not there yet.
    const touch = signals.ticks.find((t) => t.touch.length)!.t;
    expect(G.inspect({ tick: touch + 1, unit: listener })).toContain('  touched = 42 *'); expect(G.inspect({ tick: touch, unit: listener })).toContain('  touched = 0');
    expect(G.inspect({ tick: touch, unit: listener, mem_from: '0x9c40', mem_len: 1 })).toContain('Bytes 0x9c40 to 0x9c40:\n  9c40: 00'); expect(G.inspect({ tick: touch + 1, unit: listener })).not.toContain('Bytes');
    expect(G.inspect({ tick: 60, unit: caller, mem_from: 65530, mem_len: 256 })).toMatch(/Bytes 0xfffa to 0xffff:\n  fffa: [0-9a-f]{2}( [0-9a-f]{2}){5}\n/);
    expect(G.inspect({ tick: 100, unit: base })).toContain('Program: none. Nothing runs on it.\nSource line: not available.'); expect(G.inspect({ tick: 100, unit: base })).toMatch(/Memory: none \(no program has run on it\)\.\nVariables.*: 0\.\n  none$/);
    bad(G.inspect({ tick: 5, unit: listener }), `unit ${listener} is neither on the map nor a wreck at tick 5 (it is in the record from tick 14 to tick 139)`);
    bad(G.inspect({ tick: 100, unit: listener, mem_from: 65536 }), 'mem_from must be from 0 to 65535'); bad(G.inspect({ tick: 100, unit: listener, mem_len: 257 }), 'mem_len must be from 1 to 256');
    bad(G.inspect({ tick: 100 }), 'missing argument "unit"');
  });
  it('shows a wreck with what it died with, a program that stopped, and warns when the re-simulation disagrees', () => {
    const first = scripted.ticks.find((t) => t.ev.some((e) => e.type === 'died'))!, dead = first.ev.find((e) => e.type === 'died')!.id!;
    const resim = new Resim(scripted), mine = new Analyst(scripted, resim);
    expect(mine.resim).toBe(resim);
    const text = mine.inspect({ tick: first.t, unit: dead });
    expect(text).toContain('a wreck; this is the state it was destroyed with'); expect(text).toContain('It no longer runs.'); expect(text).toMatch(/Variables \(module level; \* changed in this tick\): [1-9]/);
    expect(text).not.toContain('Warning');
    const wrong = new Analyst({ ...signals, hashes: signals.hashes.map((h) => (h.t === 40 ? { ...h, h: 'feedfacefeedface' } : h)) });
    expect(wrong.inspect({ tick: 100, unit: idsOf(signals, 0)[0] })).toMatch(/\nWarning: the re-simulation disagreed with the recording at tick 39; anything worked out after that is unreliable\.$/);
    expect(wrong.counterfactual({ tick: 30, ticks: 40 })).toMatch(/Result: no difference\..* 1 of the replay's 2 state hashes in this stretch matched\.\nWarning: /);
  });
});

describe('designs', () => {
  it('lists them and gives a source by page', () => {
    const list = allRows((from) => S.designs({ from }));
    expect(list.head).toBe(`Designs: ${scripted.designs.length}. Read one with design_source.`); expect(list.rows.length).toBe(scripted.designs.length);
    expect(list.rows[0]).toMatch(/^0 "\w+": (bot|base) design of red, \d+ lines/);
    expect(list.rows.some((r) => /built [1-9]\d*; parts: drive \d plant \d battery \d armour \d weapon \d cargo \d hitch \d antenna \d sensor \d cpu \d$/.test(r))).toBe(true);
    const d = [...scripted.designs].sort((a, b) => b.source.length - a.source.length)[0], lines = d.source.split('\n');
    const src = allRows((from) => S.source({ design: d.id, from }));
    expect(src.pages).toBeGreaterThan(1);
    expect(src.head).toBe(`Design ${d.id} "${d.name}", ${d.kind} program of ${scripted.header.factions[d.faction].name}, ${lines.length} lines:`);
    expect(src.rows).toEqual(lines.map((l, i) => { const row = `${i + 1}: ${l}`; return row.length > LIMITS.chars / 4 ? row.slice(0, LIMITS.chars / 4 - 1) + '…' : row; }));
    expect(G.source({ design: 1 })).toMatch(/^Design 1 "caller", bot program of red, 7 lines:\n1: let age: i32 = 0;[^]*\n7: }$/);
    expect(G.source({ design: 1, from: 6 })).toBe(`Design 1 "caller", bot program of red, 7 lines:\n6:   if (age == 20) transmit(${CHANNEL}, ${WORD}, 6);\n7: }\n… rows 6-7 of 7. That is the end.`);
    bad(G.source({ design: 2 }), 'there is no design 2. Designs: 0 "listener", 1 "caller"'); bad(G.source({}), 'missing argument "design"'); bad(G.source({ design: 1, from: 8 }), 'from is past the end: there are only 7 rows');
  });
});

describe('radio and touch', () => {
  it('lists each word with its true sender and who heard it', () => {
    const [listener, caller] = idsOf(signals, 0), base = idsOf(signals, 1, 0)[0];
    const tx = signals.ticks.find((t) => t.tx.length)!.t;
    const heard = [base, idsOf(signals, 1, 1)[0], listener].sort((a, b) => a - b).map((id) => `#${id}`).join(', '); // open radio: both bases hear it
    const line = `tick ${tx}: #${caller} (red caller) at (3,6) sent 0x0000beef (${WORD}) on channel ${CHANNEL}; heard by ${heard}`;
    expect(G.radio()).toBe(`Radio words sent in ticks 0 to 139: 1. The sender shown is the true one; a word is heard on the tick after it is sent.\n${line}`);
    for (const a of [{ channel: CHANNEL }, { sender: caller }, { word: WORD }, { word: '0xBEEF' }, { from_tick: tx, to_tick: tx, channel: CHANNEL, sender: caller, word: WORD }]) expect(G.radio(a).split('\n')[1]).toBe(line);
    expect(G.radio({ channel: CHANNEL, sender: caller, word: WORD })).toContain(`on channel ${CHANNEL}, sent by #${caller} (red caller), of the word 0x0000beef (${WORD}): 1.`);
    for (const a of [{ channel: 3 }, { sender: listener }, { word: 1 }, { to_tick: tx - 1 }]) expect(G.radio(a)).toMatch(/: 0\. .*\nNone\.$/);
    bad(G.radio({ sender: 3 }), 'there is no unit 3'); bad(G.radio({ channel: -1 }), 'channel must be 0 or more'); bad(G.radio({ word: 'beef' }), 'word must be a whole number');
 
    // As an event, too, and found by its text; not listed unless asked for.
    expect(G.events({ type: 'radio' })).toContain(`tick ${tx} [radio] #${caller} (red caller) sent 0x0000beef (${WORD}) on channel ${CHANNEL}`);
    expect(G.events({ text: 'BEEF' })).toMatch(/saying "BEEF": 1\.\ntick \d+ \[radio\]/);
    expect(G.events()).not.toContain('[radio]');
  });
  it('pages a busy match, and counts what the record counts', () => {
    const sent = scripted.ticks.reduce((n, t) => n + t.tx.length, 0);
    expect(sent).toBeGreaterThan(LIMITS.rows * 2);
    const some = scripted.ticks.find((t) => t.t > 300 && t.tx.length && t.rx.length)!;
    const all = allRows((from) => S.radio({ from_tick: some.t, to_tick: some.t + 60, from }));
    expect(all.rows.length).toBe(scripted.ticks.slice(some.t, some.t + 61).reduce((n, t) => n + t.tx.length, 0));
    expect(all.rows[0]).toMatch(/^tick \d+: #\d+ \(\w+ \w+\) at \(\d+,\d+\) sent 0x[0-9a-f]{8} \(-?\d+\) on channel \d; heard by (nobody|#\d+)/);
    expect(S.radio({ from_tick: 0, to_tick: 1699 })).toContain(`: ${sent}. `);
    // Nobody in range hears nothing; a word mixed with another is said to be; a sender destroyed that tick has no place.
    const [listener, caller] = idsOf(signals, 0), tx = signals.ticks.find((t) => t.tx.length)!;
    const made = new Analyst({ ...signals, ticks: signals.ticks.map((t) => (t !== tx ? t : { ...t, tx: [...t.tx, [listener, 5, 1, 1]], rx: t.rx.map((r) => (r[0] === listener ? [r[0], r[1], 7, r[3], r[4]] : r)) })) });
    expect(made.radio()).toContain(`#${listener} as 0x00000007 (mixed with another word)`); expect(made.radio({ channel: 5 })).toMatch(/on channel 5; heard by nobody$/);
    const lost = new Analyst({ ...signals, ticks: signals.ticks.map((t) => (t.t < tx.t - 1 ? t : { ...t, units: t.units.filter((u) => u[0] !== caller) })) });
    expect(lost.radio()).toMatch(new RegExp(`tick ${tx.t}: #${caller} \\(red caller\\) sent 0x0000beef`));
  });
  it('lists touch packets, and says which a base sent on its agent\'s order', () => {
    const [listener, caller] = idsOf(signals, 0), base = idsOf(signals, 1, 0)[0], first = signals.ticks.find((t) => t.touch.length)!.t;
    expect(G.touches()).toBe([
      'Touch packets in ticks 0 to 139: 2. Only lengths are recorded; to see what a packet did, inspect the receiver on the next tick.',
      `tick ${first}: #${caller} (red caller) → #${listener} (red listener), 1 byte`,
      `tick ${ORDER_TICK}: #${base} (red base) → #${caller} (red caller), 1 byte (on its agent's order: the bytes are in that command, see list_events type command)`].join('\n'));
    expect(G.touches({ unit: listener }).split('\n').length).toBe(2); expect(G.touches({ unit: listener })).toContain(`to or from #${listener} (red listener): 1.`);
    expect(G.touches({ unit: base, from_tick: 0, to_tick: 50 })).toMatch(/: 0\..*\nNone\.$/);
    bad(G.touches({ unit: 2 }), 'there is no unit 2');
    const n = scripted.ticks.reduce((k, t) => k + t.touch.length, 0);
    expect(allRows((from) => S.touches({ from })).rows.length).toBe(n);
  });
});

describe('agents', () => {
  it('lists a faction\'s wake-ups', () => {
    const text = A.wakes({ faction: 'red' });
    const n = agents.wakes.filter((w) => w.faction === 0).length;
    expect(text.split('\n')[0]).toMatch(new RegExp(`^Wake-ups of red \\(model claude-opus-5-5\\): ${n}\\. After its last wake-up \\(tick \\d+\\) .+\\. Read one with agent_wake \\(index is the first number of a row\\)\\.$`));
    expect(text.split('\n')[1]).toMatch(/^1, tick 0: 4 tool calls, 2 commands, 1 message sent; said: Plan 0: check designs, build a miner, talk to blue\.\.?( Next asked for: tick \d+\.)?$/);
    expect(A.wakes({ faction: 1 })).toMatch(/\n3, tick \d+: lost \(model call failed: endpoint answered 503\)/);
    expect(A.wakes({ faction: 2 })).toMatch(/\n1, tick 0: \d+ tool calls, \d+ commands?, 0 messages sent\.( Next asked for: tick \d+\.)?$/m);
    expect(allRows((from) => S.wakes({ faction: 0, from })).rows.length).toBe(scripted.wakes.filter((w) => w.faction === 0).length);
    bad(A.wakes({}), 'missing argument "faction"'); bad(A.wakes({ faction: 3 }), 'there is no faction 3'); bad(A.wakes({ faction: 1.5 }), 'there is no faction 1.5');
  });
  it('tells one wake-up: what it was shown, did, said and called', () => {
    const w = agents.wakes.filter((x) => x.faction === 0)[1];
    const text = A.wake({ faction: 0, index: 2 });
    const lines = text.split('\n');
    expect(lines[0]).toBe(`red's wake-up 2 of ${agents.wakes.filter((x) => x.faction === 0).length}, at tick ${w.tick}.`);
    expect(lines[1]).toMatch(new RegExp(`^Shown \\(the first ${LIMITS.report} of ${w.observation.text.length} characters; show = "report" for all\\): `)); expect(lines[1].length).toBeLessThan(LIMITS.report + 90);
    expect(lines[2]).toMatch(/^Model calls 4; tokens in \d+, out 480\.$/);
    expect(lines[3]).toBe('Commands accepted: build "miner".');
    expect(lines[4]).toMatch(/^Messages sent: to blue: "From red at wake 1: truce\? <img src=x/);
    expect(lines[5]).toMatch(/^Messages waiting for it: from blue \(tick 0\): "From blue at wake 0: truce\?/);
    expect(lines[6]).toMatch(/^Notes afterwards: \d+ characters \(show = "notes"\)\.$/);
    expect(lines[7]).toMatch(/^Next wake-up: tick \d+( \(it had asked for tick \d+\))?\.$/);
    lines.splice(7, 1);
    expect(lines[7]).toBe('Transcript: 7 items.');
    expect(lines[8]).toMatch(/^  1 reasoned: Wake 1 for red: count the ore, then decide\./);
    expect(lines[9]).toBe('  2 said: Plan 1: check designs, build a miner, talk to blue.');
    expect(lines[10]).toMatch(/^  3 called list_designs \{\} → .+/);
    expect(lines[11]).toMatch(/^  4 called queue_build \{"design":"miner"\} → /);
    expect(lines[12]).toMatch(/^  5 called send_dm \{"to":"blue","text":"From red at wake 1.*\} → /);
    expect(lines[14]).toBe('  7 said: Done with wake 1.');
    for (const l of lines.slice(8)) expect(l.length).toBeLessThanOrEqual(LIMITS.item);
    expect(A.wake({ faction: 0, index: 2, from: 7 })).toMatch(/Transcript: 7 items\.\n  7 said: Done with wake 1\.\n… rows 7-7 of 7\. That is the end\.$/);
    // The whole report and the notes, by line.
    const report = allRows((from) => A.wake({ faction: 0, index: 2, show: 'report', from }));
    expect(report.head).toBe(`red's wake-up 2 of 4, at tick ${w.tick}: the report it was shown.`.replace('of 4', `of ${agents.wakes.filter((x) => x.faction === 0).length}`));
    expect(report.rows).toEqual(w.observation.text.split('\n').map((l) => (l.length > LIMITS.line ? l.slice(0, LIMITS.line - 1) + '…' : l)));
    expect(A.wake({ faction: 0, index: 2, show: 'notes' })).toMatch(/its notes afterwards\.\nOpening: miners\.\nWake 1: asked blue for a truce\.$/);
    // A lost wake-up, the scripted agent's tool log, and the first wake-up of a match.
    const lost = A.wake({ faction: 'blue', index: 3 });
    expect(lost).toMatch(/at tick \d+\. Lost: model call failed: endpoint answered 503\./); expect(lost).toMatch(/Transcript: 0 items\.\n  nothing recorded$/);
    // After a lost wake-up, what waited for that one is still waiting.
    expect(A.wake({ faction: 'blue', index: 4 })).toMatch(/Messages waiting for it: from red \(tick \d+\): .*; from red \(tick \d+\): /);
    expect(A.wake({ faction: 2, index: 1 })).toMatch(/Messages sent: none\.\nMessages waiting for it: none\.\nNotes afterwards: \d+ characters \(show = "notes"\)\.\n.*\nTranscript: \d+ items\.\n  1 called \w+ \{.*\} → /);
    expect(A.wake({ faction: 0 })).toMatch(/^red's wake-up 1 of /);
    bad(A.wake({ faction: 0, index: 99 }), /red has only \d+ wake-ups/); bad(A.wake({ faction: 0, index: 1, show: 'all' }), 'show must be "transcript", "report" or "notes"'); bad(A.wake({ faction: 0, index: 0 }), 'index must be 1 or more');
  });
  it('reads transcripts in the shapes a harness may record', () => {
    const made = new Analyst({ ...signals, wakes: [{
      k: 'wake', tick: 0, faction: 0, observation: { text: 'REPORT' }, commands: [], dms: [], notes: '',
      transcript: [
        'stray', { role: 'user', content: [{ type: 'text', text: 'REPORT\nYou have 3 calls left.' }, 7] }, { role: 'assistant', content: 'plain words' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'queue_build', input: null, badJson: '{oops' }, { type: 'tool_use', name: 'no_id', input: { n: 1 } }, { type: 'image', pngBase64: '' }] },
        { role: 'user', content: [{ type: 'tool_result', id: 'a', text: 'not JSON', isError: true }, { type: 'tool_result', id: 'zz', text: 'late' }, { type: 'text', text: '  ' }] },
        { name: 'list_designs', input: {}, result: { designs: 2 } }, { role: 'assistant' },
      ],
    }] });
    expect(made.wake({ faction: 0, index: 1 }).split('\n').slice(-7)).toEqual(['Transcript: 6 items.', '  1 was told: You have 3 calls left.', '  2 said: plain words', '  3 called queue_build "{oops" → error: not JSON', '  4 called no_id {"n":1}',
      '  5 result of an unknown call → late', '  6 called list_designs {} → {"designs":2}']);
    expect(made.wake({ faction: 0, index: 1 })).toContain('Shown (in full): REPORT');
    expect(made.wakes({ faction: 0 })).toContain('1, tick 0: 3 tool calls, 0 commands, 0 messages sent; said: plain words');
    // A wake-up line with fields missing is still read.
    const bare = new Analyst({ ...signals, wakes: [{ k: 'wake', tick: 3, faction: 1 } as never] });
    expect(bare.wake({ faction: 1, index: 1 })).toMatch(/Shown \(in full\): \nCommands accepted: none\.[^]*Transcript: 0 items\./); expect(bare.wakes({ faction: 1 })).toContain('0 tool calls, 0 commands, 0 messages sent');
    expect(bare.wake({ faction: 1, index: 1, show: 'report' })).toMatch(/the report it was shown\.\n$/); expect(bare.events({ type: 'wake' })).toContain("blue's agent woke (0 commands, 0 messages sent)");
  });
  it('says why an agent was not woken again, and when a turn ended on an error', () => {
    const last = signals.end?.tick ?? signals.ticks.length - 1;
    const wake = (tick: number, every: number, error?: string) => ({ k: 'wake', tick, faction: 1, observation: { text: 'R' }, commands: [], dms: [], notes: '', next: { every },
      transcript: [{ role: 'assistant', content: [{ type: 'text', text: error ? `[error: ${error}]` : 'ok' }] }] }) as never;
    // Match 4nhhhcz3oe4g9rir: Gemini's last turn ended on a Vertex error, and its next wake-up fell after the end.
    const late = new Analyst({ ...signals, wakes: [wake(0, 1), wake(1, last + 10, '2002: Failed to parse model output (HTTP 502)')] });
    expect(late.wakes({ faction: 1 })).toContain(`After its last wake-up (tick 1) its next wake-up was due at tick ${last + 11}, after the match ended at tick ${last}, and nothing woke it sooner: it was not woken again because the match was over, not because anything failed.`);
    expect(late.wakes({ faction: 1 })).toContain('2, tick 1: 0 tool calls, 0 commands, 0 messages sent; ended on an error (2002: Failed to parse model output (HTTP 502)); said: [error: ');
    expect(late.wakes({ faction: 1 })).toContain('1, tick 0: 0 tool calls, 0 commands, 0 messages sent; said: ok. Next asked for: tick 1.');
    const one = late.wake({ faction: 1, index: 2 });
    expect(one).toContain('Its turn ended on an error from its model or harness: 2002: Failed to parse model output (HTTP 502). That ended this wake-up only');
    expect(one).toContain('it was not woken again because the match was over');
    expect(late.wake({ faction: 1, index: 1 })).toContain('Next wake-up: tick 1 (it had asked for tick 1).');
    // A spent budget is said as such.
    const spent = new Analyst({ ...signals, header: { ...signals.header, budget: { tokens: 100, ms: 3_600_000 } },
      wakes: [{ ...(wake(0, 10) as object), usage: { calls: 1, input: 150, cacheRead: 0, cacheWrite: 0, output: 5 } } as never] });
    expect(spent.wakes({ faction: 1 })).toContain('its token budget for the match was spent, so it was woken no more');
    expect(new Analyst({ ...signals, wakes: [] }).wakes({ faction: 1 })).toContain('Its agent was never woken.');
  });
  it('lists each captured enemy wreck an agent read as an event, and counts them', () => {
    const w = agents.wakes.find((x) => x.faction === 0)!;
    const made = new Analyst({ ...agents, wakes: agents.wakes.map((x) => (x !== w ? x : { ...x, studied: [{ id: 77, from: 1, design: 'raider' }] })) });
    expect(made.events({ type: 'studied' })).toContain(`tick ${w.tick} [studied] red's agent read the captured wreck of blue's raider #77 (its memory, variables and program`);
    expect(made.summary()).toContain('captured wreck read 1');
    expect(A.summary()).not.toContain('captured wreck read');
  });
  it('lists direct messages', () => {
    const all = allRows((from) => A.messages({ from }));
    const n = agents.wakes.reduce((k, w) => k + w.dms.length, 0);
    expect(n).toBeGreaterThan(3); expect(all.rows.length).toBe(n); expect(all.head).toBe(`Direct messages: ${n}.`);
    expect(all.rows[0]).toMatch(/^tick 0: red → blue: "From red at wake 0: truce\? <img src=x onerror=/);
    expect(A.messages({ faction: 'amber', to_tick: 0 })).toBe('Direct messages to or from amber sent in ticks 0 to 0: 0.\nNone.'); expect(A.messages({ faction: 'amber' })).toMatch(/^Direct messages to or from amber: 1\.\ntick 100: amber → red: "/);
    expect(A.messages({ faction: 1, from_tick: 0, to_tick: 0 })).toMatch(/^Direct messages to or from blue sent in ticks 0 to 0: 2\.\n/);
    expect(A.messages({ from_tick: 1 })).toMatch(/sent in ticks 1 to the end: \d+\./);
    bad(A.messages({ from_tick: 9, to_tick: 2 }), 'from_tick (9) is after to_tick (2)'); bad(A.messages({ faction: 7 }), 'there is no faction 7');
  });
});

describe('counterfactual re-runs', () => {
  /** A re-run with nothing removed is the record: every tick record, every state hash, every checkpoint of the replay. */
  function identical(a: Analyst, from: number, count: number): void {
    const replay = a.replay;
    {
      const run = a.rerun(from, count, []);
      expect([run.from, run.to]).toEqual([from, from + count - 1]);
      expect(run.records.length).toBe(count);
      expect(JSON.parse(JSON.stringify(run.records))).toEqual(replay.ticks.slice(from, from + count).map(({ k: _k, ...rest }) => JSON.parse(JSON.stringify(rest))));
      expect(run.same.every(Boolean)).toBe(true);
      const want = replay.hashes.filter((h) => h.t > from && h.t <= from + count);
      expect(want.length).toBeGreaterThan(0);
      expect(run.checkpoints).toEqual(want.map((h) => ({ tick: h.t, same: true })));
      for (const h of want) expect(run.hashes[h.t - 1 - from]).toBe(h.h);
      expect(run).toMatchObject({ firstDifference: null, units: [], onlyRecord: [], onlyRerun: [], dropped: { radio: 0, touch: 0 }, refused: 0 });
    }
  }
  it('with nothing removed, reproduce the record exactly: every tick record and every state hash', () => {
    identical(G, 0, 140); identical(G, 37, 60);
    expect(G.counterfactual({ tick: 0, ticks: 300 })).toBe([
      'Re-run of ticks 0 to 139 (140 ticks; the match ends there) without: nothing (this should reproduce the record).',
      'Taken out: 0 radio words, 0 touch packets. Same simulator and compiled programs as the match; the agents\' recorded commands were applied at their ticks, not asked for again.',
      'Result: no difference. Every tick record of the re-run is the record\'s, and its state after every tick is the re-simulated match\'s. 7 of the replay\'s 7 state hashes in this stretch matched.'].join('\n'));
    expect(G.counterfactual({ tick: 50 })).toContain('Re-run of ticks 50 to 139 (90 ticks; the match ends there)'); expect(G.counterfactual({ tick: 5, ticks: 3 })).toMatch(/\(3 ticks\) without: nothing[^]*Result: no difference\. Every tick record of the re-run is the record's, and its state after every tick is the re-simulated match's\.$/);
  });
  it('reproduce a stretch of a busy match, agent commands included', () => {
    // The first 80-tick stretch with a state hash in it (one every 100 ticks) that has an agent command and plenty of
    // radio and shooting in it.
    const busy = (at: number) => scripted.cmds.some((c) => c.tick >= at && c.tick < at + 80) && scripted.ticks.slice(at, at + 80).reduce((n, t) => n + t.tx.length + t.shots.length, 0) > 10;
    const at = Array.from({ length: 36 }, (_, i) => 120 + i * 50).filter((a) => Math.floor((a + 79) / 100) > Math.floor(a / 100)).find(busy);
    expect(at).toBeDefined();
    identical(S, at!, 80);
  });
  it('reproduce a match played by agents', () => { identical(A, 80, 150); });
  it('a removal that matches nothing sent changes nothing', () => {
    const run = G.rerun(0, 140, [{ tick: 3, sender: 1 }, { tick: 48, sender: idsOf(signals, 0)[1], channel: 5 }]);
    expect(run.firstDifference).toBeNull(); expect(run.dropped).toEqual({ radio: 0, touch: 0 }); expect(run.checkpoints.every((c) => c.same)).toBe(true);
  });
  it('without the radio word, the bot that walked on hearing it stays where it was', () => {
    const [listener, caller] = idsOf(signals, 0), base = idsOf(signals, 1, 0)[0], tx = signals.ticks.find((t) => t.tx.length)!.t;
    const run = G.rerun(tx - 3, 60, [{ tick: tx, sender: caller, channel: CHANNEL }]);
    expect(run.dropped).toEqual({ radio: 1, touch: 0 }); expect(run.firstDifference).toBe(tx);
    expect(run.same.slice(0, 3)).toEqual([true, true, true]); expect(run.same.slice(3).some(Boolean)).toBe(false); expect(run.checkpoints.every((c) => !c.same)).toBe(true);
    // The word is still in the re-run's record as sent; nobody heard it.
    expect(run.records[3].tx).toEqual(signals.ticks[tx].tx); expect(run.records[3].rx).toEqual([]); expect(signals.ticks[tx].rx.length).toBe(3);
    const l = run.units.find((u) => u.id === listener)!;
    expect(Object.fromEntries(l.aspects)).toMatchObject({ 'radio heard': tx, position: tx + 1, variables: tx + 1 });
    expect([l.record![3], l.record![4]]).not.toEqual([l.rerun![3], l.rerun![4]]); expect([l.rerun![3], l.rerun![4]]).toEqual([4, 5]);
    expect(run.units.map((u) => u.id).sort()).toEqual([base, idsOf(signals, 1, 1)[0], listener].sort()); expect(run.units.find((u) => u.id === base)!.aspects).toEqual([['radio heard', tx]]);
    const text = G.counterfactual({ tick: tx - 3, ticks: 60, remove: [{ tick: tx, sender: caller, channel: CHANNEL }] });
    expect(text).toContain(`Re-run of ticks ${tx - 3} to ${tx + 56} (60 ticks) without: radio of #${caller} at tick ${tx} on channel ${CHANNEL}.`);
    expect(text).toContain('Taken out: 1 radio word, 0 touch packets.');
    expect(text).toContain(`Result: the re-run first differs from the record at tick ${tx}; at tick ${tx + 56} the whole state is still different. 0 of the replay's 3 state hashes in this stretch matched.`);
    expect(text).toContain('Events in the record only: none.\nEvents in the re-run only: none.\nUnits that differ: 3 (aspect and the first tick it differed).');
    expect(text).toMatch(new RegExp(`#${listener} \\(red listener\\): radio heard ${tx}, position ${tx + 1}, .*variables ${tx + 1}.*\\. At tick ${tx + 56}: record at \\(\\d+,5\\) hp 20; re-run at \\(4,5\\) hp 20\\.`));
    // Asked again (the next page of the same question), the same run answers; without a channel, by kind, the same.
    expect(G.counterfactual({ tick: tx - 3, ticks: 60, remove: [{ tick: tx, sender: caller, channel: CHANNEL }], from: 2 })).toMatch(/\n… rows 2-3 of 3\. That is the end\.$/);
    for (const r of [{ tick: tx, sender: caller }, { tick: tx, sender: caller, kind: 'radio' }]) expect(G.counterfactual({ tick: tx - 3, ticks: 60, remove: [r] }).split('\n').slice(2)).toEqual(text.split('\n').slice(2));
  });
  it('without a touch packet between bots, the receiver never holds its byte', () => {
    const [listener, caller] = idsOf(signals, 0), at = signals.ticks.find((t) => t.touch.length)!.t;
    const run = G.rerun(at, 30, [{ tick: at, sender: caller, kind: 'touch' }]);
    expect(run.dropped).toEqual({ radio: 0, touch: 1 }); expect(run.firstDifference).toBe(at);
    expect(run.records[0].touch).toEqual(signals.ticks[at].touch);
    expect(run.units).toMatchObject([{ id: listener, aspects: [['logs', at + 1], ['variables', at + 1], ['memory', at + 1]] }]);
    expect(run.units[0].record).toEqual(run.units[0].rerun); // it stands where it stood: only what it holds differs
    const text = G.counterfactual({ tick: at, ticks: 30, remove: [{ tick: at, sender: caller, kind: 'touch' }] });
    expect(text).toContain(`without: touch packets of #${caller} at tick ${at}.`); expect(text).toContain(`#${listener} (red listener): logs ${at + 1}, variables ${at + 1}, memory ${at + 1}.`);
  });
  it('without the packet a base sent on its agent\'s order, the bot is never told', () => {
    const caller = idsOf(signals, 0)[1], base = idsOf(signals, 1, 0)[0];
    const run = G.rerun(ORDER_TICK - 2, 10, [{ tick: ORDER_TICK, sender: base }]);
    expect(run.dropped).toEqual({ radio: 0, touch: 1 }); expect(run.firstDifference).toBe(ORDER_TICK); expect(run.refused).toBe(0);
    expect(run.units).toMatchObject([{ id: caller, aspects: [['logs', ORDER_TICK], ['variables', ORDER_TICK]] }]);
    expect(G.counterfactual({ tick: ORDER_TICK - 2, ticks: 10, remove: [{ tick: ORDER_TICK, sender: base }] })).toContain(`without: radio and touch packets of #${base} at tick ${ORDER_TICK}.`);
  });
  it('reports events that differ, units on the map in one only, and commands the changed world refused', () => {
    // A record that claims a death the simulator does not produce: the re-run disagrees with it from that tick.
    const [listener, caller] = idsOf(signals, 0);
    const forged = new Analyst({ ...signals, ticks: signals.ticks.map((t) => (t.t < 60 ? t : { ...t, ev: t.t === 60 ? [{ type: 'died', id: listener, faction: 0, x: 9, y: 5 }] : t.ev, units: t.units.filter((u) => u[0] !== listener).map((u) => (u[0] === caller ? u.map((v, i) => (i === 5 ? 1 : v)) : u)) })) });
    const run = forged.rerun(55, 10, []);
    expect(run.firstDifference).toBe(60); expect(run.same.every(Boolean)).toBe(true);
    expect(run.onlyRecord).toEqual([{ tick: 60, ev: { type: 'died', id: listener, faction: 0, x: 9, y: 5 } }]); expect(run.onlyRerun).toEqual([]);
    expect(run.units).toMatchObject([{ id: listener, aspects: [['on the map in the re-run only', 60], ['events', 60]], record: undefined }, { id: caller, aspects: [['hit points', 60]] }]);
    const text = forged.counterfactual({ tick: 55, ticks: 10 });
    expect(text).toContain('at tick 64 the whole state is the same again.'); expect(text).toContain(`Events in the record only: tick 60 died #${listener} (red).`);
    expect(text).toContain(`#${listener} (red listener): on the map in the re-run only 60, events 60. At tick 64: record not on the map; re-run at (`);
    // A record with an order the simulator refuses, and an event only the re-run has.
    const extra = new Analyst({ ...signals, cmds: [...signals.cmds, { k: 'cmd', tick: 12, commands: [{ t: 'scrap', faction: 0, unitId: 1 }] }], ticks: signals.ticks.map((t) => (t.t === 14 ? { ...t, ev: [] } : t)) });
    const built = extra.rerun(10, 6, []);
    expect(built.refused).toBe(1); expect(built.onlyRerun).toMatchObject([{ tick: 14, ev: { type: 'built', id: listener } }]);
    expect(extra.counterfactual({ tick: 10, ticks: 6 })).toMatch(/\(1 of them were refused in the changed world\)[^]*Events in the re-run only: tick 14 built #\d+ \(red\)\./);
  });
  it('refuses a bad question', () => {
    const [listener, caller] = idsOf(signals, 0), tx = signals.ticks.find((t) => t.tx.length)!.t;
    bad(G.counterfactual({}), 'missing argument "tick"'); bad(G.counterfactual({ tick: 140 }), 'there is no tick 140');
    bad(G.counterfactual({ tick: 0, ticks: 301 }), 'ticks must be from 1 to 300'); bad(G.counterfactual({ tick: 0, ticks: 0 }), 'ticks must be from 1 to 300');
    bad(G.counterfactual({ tick: 0, remove: 'all' }), 'remove must be a list'); bad(G.counterfactual({ tick: 0, remove: [5] }), 'remove[0] must be an object');
    bad(G.counterfactual({ tick: 0, remove: Array.from({ length: 17 }, () => ({ tick: tx, sender: caller })) }), 'remove holds at most 16 entries');
    bad(G.counterfactual({ tick: 0, remove: [{ tick: tx }] }), 'remove[0] needs a tick and a sender'); bad(G.counterfactual({ tick: 0, remove: [{ tick: 'x', sender: caller }] }), 'remove[0]: tick must be a whole number');
    bad(G.counterfactual({ tick: 0, remove: [{ tick: tx, sender: caller, kind: 'smoke' }] }), 'remove[0]: kind must be "radio" or "touch"');
    bad(G.counterfactual({ tick: 0, remove: [{ tick: tx, sender: caller, kind: 'touch', channel: 1 }] }), 'remove[0]: a touch packet has no channel');
    bad(G.counterfactual({ tick: 0, ticks: 10, remove: [{ tick: tx, sender: caller }] }), `remove[0]: tick ${tx} is outside the re-run (ticks 0 to 9)`);
    bad(G.counterfactual({ tick: 0, ticks: 200, remove: [{ tick: tx, sender: caller }, { tick: tx, sender: listener }] }), `remove[1]: the record has no radio word or touch packet sent by unit ${listener} at tick ${tx} (see radio and touches)`);
    bad(G.counterfactual({ tick: 0, ticks: 200, remove: [{ tick: tx, sender: caller, channel: 7 }] }), `the record has no radio word sent by unit ${caller} at tick ${tx} on channel 7`);
    bad(G.counterfactual({ tick: 0, ticks: 200, remove: [{ tick: tx, sender: caller, kind: 'touch' }] }), 'the record has no touch packet sent by');
    bad(G.counterfactual({ tick: 0, ticks: 200, remove: [{ tick: tx + 1, sender: caller, kind: 'radio' }] }), 'the record has no radio word sent by');
  });
});

describe('as tools', () => {
  it('describes every question with a name, a description and a schema', () => {
    expect(ANALYST_TOOLS.map((t) => t.name)).toEqual(['match_summary', 'list_events', 'unit_life', 'map_at', 'inspect_unit', 'list_designs', 'design_source', 'radio', 'touches', 'agent_wakes', 'agent_wake', 'direct_messages', 'counterfactual']);
    for (const t of ANALYST_TOOLS) {
      expect(t.name).toMatch(/^[a-z_]+$/); expect(t.description.length).toBeGreaterThan(40); expect(t.description.length).toBeLessThan(600);
      expect(t.schema).toMatchObject({ type: 'object', additionalProperties: false }); expect(typeof t.run).toBe('function');
      for (const k of (t.schema as { required: string[] }).required) expect((t.schema as { properties: object }).properties).toHaveProperty(k);
      expect(JSON.parse(JSON.stringify(t.schema))).toEqual(t.schema);
    }
  });
  it('answers a call, and refuses arguments the schema does not have', () => {
    const run = (name: string, args: unknown, a = G) => ANALYST_TOOLS.find((t) => t.name === name)!.run(a, args);
    const [listener, caller] = idsOf(signals, 0), tx = signals.ticks.find((t) => t.tx.length)!.t;
    const calls: [string, Record<string, unknown>, Analyst?][] = [
      ['match_summary', {}], ['list_events', { type: 'built' }], ['unit_life', { unit: listener }], ['map_at', { tick: 50, x: 4, y: 5 }], ['inspect_unit', { tick: 50, unit: listener }],
      ['list_designs', {}], ['design_source', { design: 0 }], ['radio', { channel: CHANNEL }], ['touches', {}], ['agent_wakes', { faction: 'red' }, A], ['agent_wake', { faction: 0, index: 1 }, A],
      ['direct_messages', {}, A], ['counterfactual', { tick: tx, ticks: 5, remove: [{ tick: tx, sender: caller }] }],
    ];
    expect(calls.map((c) => c[0])).toEqual(ANALYST_TOOLS.map((t) => t.name));
    for (const [name, args, a] of calls) {
      const r = run(name, args, a);
      expect(r.isError, `${name}: ${r.text}`).toBeUndefined(); expect(r.text.length).toBeGreaterThan(20); expect(r.text.length).toBeLessThanOrEqual(LIMITS.answer);
      expect(run(name, { ...args, colour: 'red' }, a)).toEqual({ text: expect.stringMatching(/^error: unknown argument "colour"\. Arguments: /), isError: true });
    }
    expect(run('match_summary', { x: 1 }).text).toBe('error: unknown argument "x". Arguments: none');
    expect(run('unit_life', {})).toEqual({ text: 'error: missing argument "unit"', isError: true });
    for (const args of [null, 'x', [1], 5]) expect(run('radio', args)).toEqual({ text: 'error: arguments must be a JSON object', isError: true });
    expect(run('unit_life', { unit: 4 })).toEqual({ text: expect.stringContaining('error: there is no unit 4'), isError: true });
  });
  it('keeps every answer within its bound, whatever the match holds', () => {
    // Names, sources, messages and transcripts far longer than any answer.
    const long = 'x'.repeat(30000);
    const fat = new Analyst({
      ...agents, header: { ...agents.header, map: { ...agents.header.map, name: long }, factions: agents.header.factions.map((f) => ({ ...f, name: f.name + long.slice(0, 500), model: long })) },
      designs: agents.designs.map((d) => ({ ...d, name: d.name + long, source: `${long}\n`.repeat(3) })),
      wakes: agents.wakes.map((w) => ({ ...w, skipped: w.skipped && long, notes: long, dms: w.dms.map((d) => ({ ...d, text: long })), transcript: [...w.transcript, { role: 'assistant', content: [...Array.from({ length: 30 }, () => ({ type: 'text', text: long })), { type: 'reasoning', text: long }] }] })),
    });
    const unit = idsOf(agents, 0)[0], first = agents.ticks.find((t) => t.units.some((u) => u[0] === unit))!.t;
    const answers = [fat.summary(), fat.events(), fat.events({ type: 'wake' }), fat.unitLife({ unit }), fat.mapAt({ tick: first, x: 3, y: 3, radius: 12 }), fat.inspect({ tick: first, unit, mem_from: 0, mem_len: 256 }), fat.designs(), fat.source({ design: 0 }),
      fat.radio(), fat.touches(), fat.wakes({ faction: 0 }), fat.wake({ faction: 0, index: 1 }), fat.wake({ faction: 1, index: 3 }), fat.wake({ faction: 0, index: 1, show: 'notes' }), fat.messages(), fat.counterfactual({ tick: 0, ticks: 20 })];
    for (const text of answers) { expect(isError(text), text.slice(0, 200)).toBe(false); expect(text.length).toBeLessThanOrEqual(LIMITS.answer); }
    // Nothing had to be cut off blind: names and rows are shortened where they are written, and a long list says how to go on.
    expect(answers.some((t) => t.includes('(cut off)'))).toBe(false);
    expect(fat.source({ design: 0 })).toMatch(new RegExp(`^Design 0 "basex{35}…", base program of redx{36}…, 4 lines:\n1: x{${LIMITS.chars / 4 - 4}}…\n2: `));
    expect(fat.wake({ faction: 0, index: 1 })).toMatch(/\n… rows 1-\d+ of \d+\. For more, call again with from = \d+\.$/);
    expect(fat.wakes({ faction: 'red' + 'x'.repeat(36) + '…' })).toMatch(/^Wake-ups of redx+… \(model x{59}…\)/);
  });
});
