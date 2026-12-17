import { HARNESS, RULES, type Rules } from '../config';
import { compileProgram, type CompileTarget } from '../bot/compile';
import { BotInstance, type HostCalls } from '../bot/runtime';
import { stopText, trapText } from '../bot/srcmap';
import { declarations, type ApiFn } from '../bot/prelude';
import { Match } from '../sim/sim';
import type { Parts } from '../config';
import type { TickRecord } from '../sim/types';
import { ACT_FIRE, ACT_FLASH, ACT_MINE, ACT_MOVE, ACT_PROGRAM, ACT_TOUCH, ACT_TOW, ACT_TRANSFER, ACT_TX, actTable, actText } from '../sim/acts';

/** `origin.path`: the file the source was read from, which trap lines are named by. */
export interface BenchDesign { name: string; kind: 'bot' | 'base'; parts: Parts | null; source: string; wasm: Uint8Array; origin?: { path: string } }
export interface TestResult { passed: boolean; failures: string[]; output: string[]; error?: string }
/** rules: the match's (left out, the standard rules). maxOutput, maxFailures: lines kept (default 200 and 50, what a
 *  game tool's answer has room for; a dev box prints them all). names: every design's name in the order unitDesign()
 *  counts them (orewar.json's), where `designs` holds only some (left out: the order of `designs`). */
export interface TestOptions { rules?: Partial<Rules>; maxOutput?: number; maxFailures?: number; names?: string[] }

/** The kinds unitLastAction() takes, as the test program names them. */
export const ACT_KINDS: [string, number][] = [['ACT_MOVE', ACT_MOVE], ['ACT_FIRE', ACT_FIRE], ['ACT_MINE', ACT_MINE], ['ACT_TRANSFER', ACT_TRANSFER], ['ACT_TOW', ACT_TOW], ['ACT_FLASH', ACT_FLASH], ['ACT_TX', ACT_TX], ['ACT_TOUCH', ACT_TOUCH], ['ACT_PROGRAM', ACT_PROGRAM]];

const f = (sig: string, doc: string, legacy = false): ApiFn => {
  const m = /^(\w+)\(([^)]*)\): (i32|void)$/.exec(sig)!;
  return { name: m[1], params: m[2] ? m[2].split(',').map((s) => s.trim()) : [], ret: m[3] as 'i32' | 'void', doc, ...(legacy ? { legacy } : {}) };
};

export const TEST_API: ApiFn[] = [
  f('world(w: i32, h: i32): void', 'Start an empty w×h world (8..64). Call first. Factions 0..3 exist, with no bases.'),
  f('wall(x: i32, y: i32): void', 'Put a mountain in a cell: it stops movement and sight.'),
  f('water(x: i32, y: i32): void', 'Put water in a cell: it stops movement only.'),
  f('forest(x: i32, y: i32): void', `Put a tree in a cell: it stops movement, sight and shots, like a mountain, until bots shoot its ${RULES.forestHp} hit points away with fireAt.`),
  f('forestHp(x: i32, y: i32): i32', 'Hit points of the tree in a cell, or 0 if there is none (never was, or felled).'),
  f('deposit(x: i32, y: i32, kind: i32, amount: i32): void', 'Put an ORE or CRYSTAL deposit in a cell.'),
  f('base(faction: i32, x: i32, y: i32): i32', 'Give a faction a base. Returns its unit id.'),
  f('setBaseProgram(faction: i32, design: string): void', 'Run one of your saved base programs on that base.'),
  f('setBlueprint(faction: i32, slot: i32, design: string): void', `Give that faction's base one of your saved bot designs as the blueprint in a slot (0..${RULES.blueprintMax - 1}), for its program to build() and reflash() from. Fill slots in order from 0.`),
  f('queueLength(faction: i32): i32', 'Builds in that faction\'s factory queue.'),
  f('setStore(base: i32, ore: i32, crystal: i32): void', 'Set the ore and crystal stores of a base (by its unit id): a rich base to test what a base program builds, or a poor one to test what it does when it cannot.'),
  f('builtCount(faction: i32): i32', 'How many bots that faction\'s factory has finished in this test.'),
  f('builtBot(faction: i32, i: i32): i32', 'The unit id of the i-th bot that faction\'s factory finished (0 is the first), or 0. It stays in the list if the bot dies: ask alive().'),
  f('botCount(faction: i32): i32', 'How many living bots that faction has now: placed by spawn, built by its base, or taken over.'),
  f('botAt(faction: i32, i: i32): i32', 'The unit id of the i-th of them, oldest first, or 0.'),
  f('unitRuns(unit: i32, design: string): i32', '1 if the unit (a bot or a base) runs the program of your saved design of that name.'),
  f('spawn(design: string, faction: i32, x: i32, y: i32): i32', 'Place a bot of one of your saved designs, battery full. Returns its unit id, or 0.'),
  f('touchPacket(from: i32, to: i32, ptr: i32, len: i32): void', `Hand unit "to" a touch packet (at most ${RULES.touchBytes} bytes) as if unit "from" had sent it, with from's true id and faction: a base giving a bot its orders, or an enemy trying to. They need not be side by side. Read on the next step. Use sendTouch().`),
  f('teach(unit: i32): void', 'Give a bot the whole map of this world, as if its base had known it. Without this a bot knows only the ground it has seen.'),
  f('setFirmware(unit: i32, design: string): void', 'Load one of your saved bot designs as the firmware a bot writes when it flashes another. A bot placed by spawn carries its own program.'),
  f('setCharge(unit: i32, wattTicks: i32): void', 'Set the charge in a bot\'s battery, in watt-ticks (at most what it holds).'),
  f('setCrystal(unit: i32, amount: i32): void', 'Set the crystal in a base\'s store.'),
  f('setHp(unit: i32, amount: i32): void', 'Set a unit\'s hit points. 0 kills it on the next tick.'),
  f('setCargo(unit: i32, ore: i32, crystal: i32): void', 'Set a bot\'s cargo.'),
  f('inject(channel: i32, word: i32, x: i32, y: i32, power: i32): void', 'Transmit one word from a position, as if an unseen unit sent it. Heard on the next step. power is ignored.'),
  f('step(n: i32): void', 'Advance n ticks.'),
  f('tickNow(): i32', 'Current tick.'),
  f('alive(unit: i32): i32', '1 if the unit still exists.'),
  f('unitX(unit: i32): i32', 'x, or -1.'),
  f('unitY(unit: i32): i32', 'y, or -1.'),
  f('unitHp(unit: i32): i32', 'Hit points.'),
  f('unitCharge(unit: i32): i32', 'Watt-ticks in a bot\'s battery.'),
  f('unitCrystal(unit: i32): i32', 'Crystal in a base\'s store.'),
  f('unitCargoOre(unit: i32): i32', 'Cargo ore (a base: ore store).'),
  f('unitCargoCrystal(unit: i32): i32', 'Cargo crystal.'),
  f('unitFaction(unit: i32): i32', 'The faction it belongs to now, or -1. A bot flashed by another faction changes sides.'),
  f('unitDesign(unit: i32): i32', 'The design whose program the unit runs, as its place in your list of designs, from 0, or -1. printUnit() prints its name; unitRuns() asks by name.'),
  f('unitLastAction(unit: i32, kind: i32): i32', `What came of the action of that kind (ACT_MOVE, ACT_FIRE, ACT_MINE, ACT_TRANSFER, ACT_TOW, ACT_FLASH, ACT_TX, ACT_TOUCH, or ACT_PROGRAM for the program itself) that the unit asked for in the last tick its program ran, or 0 if it asked for none. A code: kind * 10 + 0 when it was done, or + why not. ${actTable()}. printActions() prints them in words.`),
  f('printActions(unit: i32): void', 'Write what the unit asked for in the last tick its program ran, and what came of each, in words.'),
  f('printUnit(unit: i32): void', 'Write a line on the unit: its design, place, hit points, charge, cargo, link, and what it asked for in its last tick.'),
  f('unitLinked(unit: i32): i32', '1 if the unit is linked (in radio contact): a bot with an antenna while its base stands.'),
  f('sentCount(unit: i32): i32', 'How many words the unit has transmitted so far.'),
  f('sentWord(unit: i32, i: i32): i32', 'The i-th word it sent.'),
  f('sentChannel(unit: i32, i: i32): i32', 'The channel of the i-th word.'),
  f('sentPower(unit: i32, i: i32): i32', 'Always 0: radio has no power.', true),
  f('check(cond: bool, msg: string): void', 'Record a failure with this message if cond is false. The test continues.'),
  f('expect(actual: i32, expected: i32, msg: string): void', 'Record a failure, "msg: expected <expected>, got <actual>", if the two differ. The test continues.'),
  f('print(msg: string): void', 'Write a line to the test output.'),
  f('printi(tag: i32, value: i32): void', 'Write "tag: value" to the test output.'),
  // Behind printv(), which is what the documentation shows (marked legacy only to keep it out of the documentation).
  f('printValues(msg: string, ptr: i32, len: i32): void', 'Write msg and len i32 values from memory. Use printv().', true),
  f('log(msg: string): void', 'The same as print(), so code shared with your bots compiles in a test.'),
  f('logi(tag: i32, value: i32): void', 'The same as printi().'),
];

const TEST_PRELUDE =
  declarations(TEST_API) +
  ' const ORE: i32 = 4; const CRYSTAL: i32 = 5; const N: i32 = 0; const E: i32 = 1; const S: i32 = 2; const W: i32 = 3;' +
  // The diagonals, which orewar-test.d.ts and the rules have listed for tests all along.
  ' const NE: i32 = 4; const SE: i32 = 5; const SW: i32 = 6; const NW: i32 = 7;' +
  ACT_KINDS.map(([k, v]) => ` const ${k}: i32 = ${v};`).join('') +
  ' function sendTouch(from: i32, to: i32, data: StaticArray<u8>): void { touchPacket(from, to, changetype<i32>(data), data.length); }' +
  ' function printv(msg: string, values: StaticArray<i32>): void { printValues(msg, changetype<i32>(values), values.length); }';

export const TEST_TARGET: CompileTarget = {
  prelude: TEST_PRELUDE,
  imports: new Set([...TEST_API.map((a) => a.name), '__meter', '__meterSoft', 'abort']),
  entry: 'run',
  entrySignature: 'export function run(): void',
};

const TEST_STEPS = HARNESS.test.steps, TEST_TICKS = HARNESS.test.ticks, TEST_UNITS = HARNESS.test.units, TEST_BOT_STEPS = HARNESS.test.botSteps;

/** Run one agent-written test against a small private world. Nothing here touches a real match. */
export async function runTest(source: string, designs: BenchDesign[], opts: TestOptions = {}): Promise<TestResult> {
  const compiled = await compileProgram(source, TEST_TARGET);
  if (!compiled.ok) return { passed: false, failures: [], output: [], error: compiled.errors };

  const failures: string[] = [];
  const output: string[] = [];
  const maxOutput = opts.maxOutput ?? 200, maxFailures = opts.maxFailures ?? 50;
  const say = (line: string) => { if (output.length < maxOutput) output.push(line); };
  const fail = (msg: string) => { if (failures.length < maxFailures) failures.push(msg); };
  let match: Match | undefined;
  let ticks = 0, placed = 0, botSteps = 0;
  const registered = new Map<string, number>();
  const sent = new Map<number, number[][]>();
  /** The bots each faction's factory finished, in order. */
  const built = new Map<number, number[]>();
  /** Every bot there has been, in the order they appeared (unit ids are not in order). */
  const order: number[] = [];
  /** Each unit's rows of the last tick its program ran (src/sim/acts.ts), and its design's name, kept past its death. */
  const lastActs = new Map<number, number[][]>();
  const names = new Map<number, string>();
  const nameOf = (id: number): string => {
    const u = match?.unit(id);
    if (u) names.set(id, u.kind === 'base' && u.programDesign < 0 ? 'base' : match!.designs[u.programDesign]?.name ?? '?');
    return names.get(id) ?? '?';
  };
  /** A line's label: the unit, its design and the tick. */
  const label = (id: number, t: number) => `[unit ${id} ${nameOf(id)} t${t}]`;

  const need = (): Match | undefined => { if (!match) fail('call world() before anything else'); return match; };
  const designId = (m: Match, name: string, faction: number, kind: 'bot' | 'base'): number => {
    const key = `${faction}:${name}`;
    if (registered.has(key)) return registered.get(key)!;
    const d = designs.find((x) => x.name === name);
    if (!d) { fail(`no design named "${name}" in your library`); return -1; }
    if (d.kind !== kind) { fail(`design "${name}" is a ${d.kind} design`); return -1; }
    const id = m.registerDesign({ faction, name: d.name, kind: d.kind, parts: d.parts, source: d.source, wasm: d.wasm, ...(d.origin ? { file: d.origin.path } : {}) });
    registered.set(key, id);
    return id;
  };
  const record = (rec: TickRecord) => {
    for (const t of rec.tx) { let l = sent.get(t[0]); if (!l) sent.set(t[0], (l = [])); l.push(t); }
    for (const e of rec.ev) if (e.type === 'built') { let l = built.get(e.faction!); if (!l) built.set(e.faction!, (l = [])); l.push(e.id!); order.push(e.id!); }
    for (const [id] of rec.steps) lastActs.set(id, []);
    for (const row of rec.acts ?? []) { let l = lastActs.get(row[0]); if (!l) lastActs.set(row[0], (l = [])); l.push(row); }
    // Each line names the unit's design, and a stop the line it stopped on: models could not tell which program a
    // unit ran, nor where it ran out of steps (MiniMax M4 spent a 20-call wake-up guessing).
    for (const [id, text] of rec.logs) say(`${label(id, rec.t)} ${text}`);
    for (const [id, why, line, inCall] of rec.traps) say(`${label(id, rec.t)} ${trapText(why, line ? { line, inCall: !!inCall } : undefined, designOf(id)?.file)}`);
    // Named while they stand, for the lines of a unit that dies on a later tick.
    for (const u of match?.state.units ?? []) nameOf(u.id);
  };
  /** The program each unit ran when last seen before a tick: one that died in the tick is still named. */
  const ran = new Map<number, number>();
  const designOf = (id: number) => { const p = match?.unit(id)?.programDesign ?? ran.get(id); return p === undefined ? undefined : match!.designs[p]; };
  const actsLine = (id: number): string => { const l = lastActs.get(id); return l?.length ? l.map((r) => actText(r[1], r[2], r[3])).join('; ') : l ? 'asked for nothing' : 'its program has not run'; };

  const host = (inst: BotInstance): HostCalls => {
    const str = (p: number) => inst.readString(p);
    const unit = (id: number) => match?.unit(id);
    const place = (namePtr: number, faction: number, x: number, y: number): number => {
      const m = need(); if (!m) return 0;
      if (faction < 0 || faction > 3) { fail(`faction must be 0..3, got ${faction}`); return 0; }
      const id = designId(m, str(namePtr), faction, 'bot');
      if (id < 0) return 0;
      if (++placed > TEST_UNITS) { fail(`a test may place at most ${TEST_UNITS} units`); return 0; }
      try { const u = m.spawn(faction, id, x, y).id; order.push(u); return u; } catch (e) { fail((e as Error).message); return 0; }
    };
    const bots = (faction: number) => order.map((id) => match!.unit(id)).filter((u) => u?.faction === faction);
    return {
      world: (w, h) => {
        if (match) { fail('world() may only be called once'); return; }
        if (!(w >= 8 && w <= 64 && h >= 8 && h <= 64)) { fail('world size must be 8..64'); return; }
        match = new Match({
          map: { name: 'test', width: w, height: h, walls: new Uint8Array(w * h), water: new Uint8Array(w * h), forest: new Uint8Array(w * h), deposits: [], sites: [] },
          seed: 1, factions: [0, 1, 2, 3].map((i) => ({ name: 'f' + i, site: null })), ...(opts.rules ? { rules: opts.rules } : {}),
        });
        match.recordActions = true;
      },
      wall: (x, y) => { const m = need(); if (m && x >= 0 && y >= 0 && x < m.map.width && y < m.map.height) m.map.walls[y * m.map.width + x] = 1; },
      water: (x, y) => { const m = need(); if (m && x >= 0 && y >= 0 && x < m.map.width && y < m.map.height) m.map.water[y * m.map.width + x] = 1; },
      forest: (x, y) => { const m = need(); if (m && x >= 0 && y >= 0 && x < m.map.width && y < m.map.height) m.map.forest[y * m.map.width + x] = m.rules.forestHp; },
      forestHp: (x, y) => { const m = need(); return m && x >= 0 && y >= 0 && x < m.map.width && y < m.map.height ? m.map.forest[y * m.map.width + x] : 0; },
      deposit: (x, y, kind, amount) => {
        const m = need(); if (!m) return;
        if (x < 0 || y < 0 || x >= m.map.width || y >= m.map.height || amount <= 0) { fail('deposit must be inside the world with a positive amount'); return; }
        m.state.deposits.push({ x, y, kind: kind === 5 ? 'crystal' : 'ore', amount });
      },
      base: (faction, x, y) => { const m = need(); if (!m) return 0; try { return m.addBase(faction, x, y).id; } catch (e) { fail((e as Error).message); return 0; } },
      setBaseProgram: (faction, namePtr) => {
        const m = need(); if (!m) return;
        const id = designId(m, str(namePtr), faction, 'base');
        if (id < 0) return;
        const r = m.apply([{ t: 'baseProgram', faction, designId: id }])[0];
        if (!r.ok) fail(r.error ?? 'could not set base program');
      },
      setBlueprint: (faction, slot, namePtr) => {
        const m = need(); if (!m) return;
        if (!m.state.factions[faction]) { fail(`faction must be 0..3, got ${faction}`); return; }
        const id = designId(m, str(namePtr), faction, 'bot');
        if (id < 0) return;
        const prints = m.state.factions[faction].blueprints;
        if (!(slot >= 0 && slot <= prints.length && slot < m.rules.blueprintMax)) { fail(`setBlueprint: slot must be 0..${Math.min(prints.length, m.rules.blueprintMax - 1)} (fill slots in order)`); return; }
        prints[slot] = id;
      },
      queueLength: (faction) => need()?.state.factions[faction]?.queue.length ?? 0,
      setStore: (id, ore, crystal) => {
        const u = unit(id);
        if (!u || u.kind !== 'base') { fail(`setStore: unit ${id} is not a base (setCargo and setCharge are for bots)`); return; }
        u.ore = Math.max(0, ore); u.crystal = Math.max(0, crystal);
      },
      builtCount: (faction) => built.get(faction)?.length ?? 0,
      builtBot: (faction, i) => built.get(faction)?.[i] ?? 0,
      botCount: (faction) => bots(faction).length,
      botAt: (faction, i) => bots(faction)[i]?.id ?? 0,
      unitRuns: (id, namePtr) => { const u = unit(id); return u && match!.designs[u.programDesign]?.name === str(namePtr) ? 1 : 0; },
      spawn: place,
      touchPacket: (from, to, ptr, len) => {
        const m = need(); if (!m) return;
        if (len < 0 || len > m.rules.touchBytes) { fail(`sendTouch: a touch packet is limited to ${m.rules.touchBytes} bytes`); return; }
        for (const id of [from, to]) if (!unit(id)) { fail(`sendTouch: there is no unit ${id}`); return; }
        m.handTouch(to, from, inst.readBytes(ptr, len));
      },
      teach: (id) => { need()?.teach(id); },
      setFirmware: (id, namePtr) => {
        const m = need(), u = unit(id); if (!m || !u || u.kind !== 'bot') return;
        const d = designId(m, str(namePtr), u.faction, 'bot');
        if (d >= 0) u.firmware = d;
      },
      setCharge: (id, n) => { const u = unit(id); if (u && u.kind === 'bot') match!.setCharge(u, n); },
      setCrystal: (id, n) => { const u = unit(id); if (u && u.kind === 'base') u.crystal = Math.max(0, n); },
      setHp: (id, n) => { const u = unit(id); if (u) u.hp = n; },
      setCargo: (id, ore, crystal) => { const u = unit(id); if (u && u.kind === 'bot') { u.ore = Math.max(0, ore); u.cargoCrystal = Math.max(0, crystal); } },
      inject: (ch, word, x, y, power) => { const m = need(); if (m && ch >= 0 && ch < m.rules.channels && power > 0) m.injectTx({ from: 0, x, y, ch, word: word | 0, power }); },
      step: (n) => {
        const m = need(); if (!m) return;
        for (let i = 0; i < n; i++) {
          if (++ticks > TEST_TICKS) throw new Error(`a test may simulate at most ${TEST_TICKS} ticks`);
          for (const u of m.state.units) ran.set(u.id, u.programDesign);
          const rec = m.tick();
          record(rec);
          for (const s of rec.steps) botSteps += s[1];
          if (botSteps > TEST_BOT_STEPS) throw new Error(`the units in this test used more than ${TEST_BOT_STEPS} steps in total. Use fewer units, fewer ticks or lighter programs`);
        }
      },
      tickNow: () => match?.state.tick ?? 0,
      alive: (id) => (unit(id) ? 1 : 0),
      unitX: (id) => unit(id)?.x ?? -1, unitY: (id) => unit(id)?.y ?? -1,
      unitHp: (id) => unit(id)?.hp ?? 0, unitCharge: (id) => { const u = unit(id); return u && u.kind === 'bot' ? match!.chargeOf(u) : 0; }, unitCrystal: (id) => unit(id)?.crystal ?? 0,
      unitCargoOre: (id) => unit(id)?.ore ?? 0, unitCargoCrystal: (id) => unit(id)?.cargoCrystal ?? 0,
      unitFaction: (id) => unit(id)?.faction ?? -1,
      unitLinked: (id) => (unit(id)?.linked ? 1 : 0),
      unitDesign: (id) => { const u = unit(id), name = u && match!.designs[u.programDesign]?.name; return name === undefined ? -1 : (opts.names ?? designs.map((d) => d.name)).indexOf(name); },
      unitLastAction: (id, kind) => lastActs.get(id)?.find((r) => Math.floor(r[1] / 10) === kind)?.[1] ?? 0,
      printActions: (id) => say(`${label(id, match?.state.tick ?? 0)} ${actsLine(id)}`),
      printUnit: (id) => {
        const u = unit(id), t = match?.state.tick ?? 0;
        if (!u) { say(`[unit ${id}${names.has(id) ? ` ${names.get(id)}` : ''} t${t}] gone`); return; }
        const charge = u.kind === 'bot' ? `charge ${match!.chargeOf(u)}, cargo ${u.ore} ore ${u.cargoCrystal} crystal` : `store ${u.ore} ore ${u.crystal} crystal`;
        say(`${label(id, t)} faction ${u.faction} at ${u.x},${u.y} hp ${u.hp}, ${charge}${u.kind === 'bot' ? `, ${u.linked ? 'linked' : 'not linked'}` : ''}; last tick: ${actsLine(id)}`);
      },
      sentCount: (id) => sent.get(id)?.length ?? 0,
      sentWord: (id, i) => sent.get(id)?.[i]?.[2] ?? 0,
      sentChannel: (id, i) => sent.get(id)?.[i]?.[1] ?? -1,
      sentPower: (id, i) => sent.get(id)?.[i]?.[3] ?? 0,
      check: (cond, msgPtr) => { if (!cond) fail(str(msgPtr) || 'check failed'); },
      expect: (actual, expected, msgPtr) => { if (actual !== expected) fail(`${str(msgPtr) || 'expect'}: expected ${expected}, got ${actual}`); },
      print: (p) => say(str(p)),
      printi: (tag, value) => say(`${tag}: ${value}`),
      printValues: (p, ptr, len) => {
        if (len < 0 || len > 1000) { fail('printv: at most 1000 values'); return; }
        const b = inst.readBytes(ptr, len * 4), v = new DataView(b.buffer, b.byteOffset, b.byteLength);
        say(`${str(p)}: ${Array.from({ length: len }, (_, i) => v.getInt32(i * 4, true)).join(' ')}`);
      },
      log: (p) => say(str(p)),
      logi: (tag, value) => say(`${tag}: ${value}`),
    };
  };

  let error: string | undefined;
  try {
    const inst = new BotInstance(compiled.wasm, host, 'run');
    const r = inst.runTick(TEST_STEPS);
    const where = r.at ? ` ${stopText(r.at)}` : '';
    if (r.trap === 'budget') error = `the test ran past its step budget of ${TEST_STEPS}${where} (an endless loop?)`;
    else if (r.trap) error = `the test stopped${where}: ${r.trap.replace(/^trap: /, '')}`;
  } catch (e) {
    error = (e as Error).message;
  }
  return { passed: !error && failures.length === 0, failures, output, ...(error ? { error } : {}) };
}
