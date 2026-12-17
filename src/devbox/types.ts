// The bot API and the test API as TypeScript declarations, with their documentation, for an agent's repository:
// `orewar.d.ts` (what a bot or base program can call) and `orewar-test.d.ts` (what a run_test program can call).
// Written from the same tables the compiler declares (src/bot/prelude.ts, src/bench/testbench.ts), so they cannot
// drift. No tsconfig comes with them: tsc rejects ordinary AssemblyScript (bool & bool, the starter bots fail it a
// hundred times over), so programs are checked with `orewar check`, the game's own compiler.
// A dev box writes them into its working copy at every start (cloud/devbox/start.sh), outside git.
//   node types.mjs <working copy>     (the image's bundle of this file)
//   tsx src/devbox/types.ts <working copy>
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BOT_API, type ApiFn } from '../bot/prelude';
import { ACT_KINDS, TEST_API } from '../bench/testbench';
import { START_BUDGET } from '../bot/runtime';
import { HARNESS, RULES } from '../config';

/** Where each group of the bot API starts, by its first function: the heading in orewar.d.ts and a note on using it. */
export const BOT_SECTIONS: Record<string, [string, string?]> = {
  selfId: ['This unit'],
  mapW: ['The map', 'x runs west to east from 0, y north to south from 0. A bot answers from its own map (what its faction knew when it last left the base, plus what it has seen since); a base from your faction\'s map.'],
  scan: ['Sight: scan() and what it found', 'Call scan() once a tick, then read each thing i (0 <= i < what scan() returned) with the seen* calls, which answer from that scan: `const n = scan(); for (let i = 0; i < n; i++) { if (seenKind(i) == BOT && seenFaction(i) != faction()) { ... } }`'],
  listen: ['Radio', 'Words arrive the tick after they are sent. Read this tick\'s with radioCount() and radioWord(i). Anyone can send on any channel, and two words on one channel in one tick arrive as their XOR: check what you obey.'],
  touchCount: ['Touch: private packets to and from a unit next to you', 'A packet can be read only on the tick it arrives: `for (let i = 0; i < touchCount(); i++) if (touchFaction(i) == faction()) { const b0 = touchByte(i, 0); ... }`. Copy what you need into module-level variables.'],
  moved: ['Actions: requests, carried out after every program has run', 'One of each kind a tick. A return of 1 means the request was taken, not that it happened: moved(), fired() and fireMiss() say next tick.'],
  blueprints: ['Base only: the factory and the dock', 'A slot is a place in the blueprints list given with set_base_program, from 0. buildBot() and reflashBot() below are the short forms most programs use.'],
  survey: ['Base only: what your side knows, as your agent\'s wake-up report has it', 'survey() fills the seen* list as scan() does. fleet(), deposits() and enemies() each return a count and fill a list of their own, read by index with the calls that follow each.'],
  log: ['Logging'],
};

export const TEST_SECTIONS: Record<string, [string, string?]> = {
  world: ['Building the test world', 'Start with world(w, h), then place ground, deposits, bases and bots. Your designs are used as your working tree has them.'],
  step: ['Running it and looking at it'],
  check: ['Results'],
};
const CONSTANTS: { name: string; value: number; doc: string }[] = [
  { name: 'N', value: 0, doc: 'North (y - 1): a direction for move(), mine() and pathDir().' },
  { name: 'E', value: 1, doc: 'East (x + 1).' },
  { name: 'S', value: 2, doc: 'South (y + 1).' },
  { name: 'W', value: 3, doc: 'West (x - 1).' },
  { name: 'NE', value: 4, doc: 'North-east (x + 1, y - 1): a diagonal step costs 1.5 times a straight one.' },
  { name: 'SE', value: 5, doc: 'South-east (x + 1, y + 1).' },
  { name: 'SW', value: 6, doc: 'South-west (x - 1, y + 1).' },
  { name: 'NW', value: 7, doc: 'North-west (x - 1, y - 1).' },
  { name: 'BOT', value: 1, doc: 'seenKind() and enemyKind(): a bot.' },
  { name: 'BASE', value: 2, doc: 'seenKind() and enemyKind(): a base.' },
  { name: 'WRECK', value: 3, doc: 'seenKind(): a wreck, which a bot with a hitch can tow().' },
  { name: 'ORE', value: 4, doc: 'seenKind() and depositKind(): an ore deposit. Also the kind for transfer().' },
  { name: 'CRYSTAL', value: 5, doc: 'seenKind() and depositKind(): a crystal deposit. Also the kind for transfer().' },
  { name: 'UNKNOWN', value: 4, doc: 'terrain(): a cell this bot has no knowledge of.' },
  { name: 'FOREST', value: 5, doc: 'terrain(): a tree, as last seen. fireAt() fells it.' },
  { name: 'OUT_OF_RANGE', value: 1, doc: 'fireMiss(): the target was out of weaponRange().' },
  { name: 'NO_LINE', value: 2, doc: 'fireMiss(): a mountain or a tree was in the way.' },
  { name: 'LOW_CHARGE', value: 3, doc: 'fireMiss(): too little in the battery for the shot.' },
  { name: 'TARGET_GONE', value: 4, doc: 'fireMiss(): the target was gone.' },
];

const HELPERS: { sig: string; doc: string }[] = [
  { sig: 'touchSendBytes(target: i32, data: StaticArray<u8>): i32', doc: `Send the bytes of data (at most ${RULES.touchBytes}) privately to a unit in one of the 8 cells around this one, as touchSend() does: it arrives next tick, with this unit's true id and faction. One a tick. Returns 1 when the request is taken.` },
  { sig: 'buildBot(slot: i32): i32', doc: 'Base only. Queue one bot of the blueprint in a slot, with no message and its own program as firmware: build(slot, -1, 0, 0).' },
  { sig: 'buildBotWith(slot: i32, data: StaticArray<u8>): i32', doc: 'Base only. Queue one bot of a blueprint with a touch message, which is in its inbox on the first tick its program runs.' },
  { sig: 'reflashBot(target: i32, slot: i32): i32', doc: 'Base only. Load a blueprint\'s program into a docked bot of yours: reflash(target, slot, -1, 0, 0).' },
  { sig: 'reflashBotWith(target: i32, slot: i32, data: StaticArray<u8>): i32', doc: 'Base only. Reflash a docked bot with a touch message for the first tick its new program runs.' },
];

const TEST_HELPERS: { sig: string; doc: string }[] = [
  { sig: 'printv(msg: string, values: StaticArray<i32>): void', doc: 'Write msg and several values on one line: printv("pos", [unitX(b), unitY(b), unitHp(b)]) writes "pos: 3 7 40".' },
  { sig: 'sendTouch(from: i32, to: i32, data: StaticArray<u8>): void', doc: 'Hand unit "to" a touch packet as from unit "from" (its true id and faction): use your test base\'s id for orders, another faction\'s unit to test that your program refuses a stranger\'s.' },
];

/** A doc string as a JSDoc block, wrapped at about 110 columns. */
function jsdoc(text: string, indent = ''): string {
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    if (line && line.length + w.length + 1 > 110) { lines.push(line); line = w; } else line = line ? `${line} ${w}` : w;
  }
  if (line) lines.push(line);
  return lines.length === 1 ? `${indent}/** ${lines[0]} */` : [`${indent}/**`, ...lines.map((l) => `${indent} * ${l}`), `${indent} */`].join('\n');
}

/** A parameter as a declaration takes it: a default value becomes an optional parameter. */
const param = (p: string): string => { const m = /^(\w+):\s*([^=]+?)\s*=\s*.+$/.exec(p); return m ? `${m[1]}?: ${m[2]}` : p; };

function functions(api: ApiFn[], sections: Record<string, [string, string?]>): string[] {
  const out: string[] = [];
  for (const a of api.filter((x) => !x.legacy)) {
    const sec = sections[a.name];
    if (sec) out.push('', `// ---- ${sec[0]} ----`, ...(sec[1] ? ['', jsdoc(sec[1]).replace(/^\/\*\*/, '/*')] : []));
    out.push('', jsdoc(a.doc), `declare function ${a.name}(${a.params.map(param).join(', ')}): ${a.ret};`);
  }
  return out;
}

const helpers = (list: { sig: string; doc: string }[]): string[] => list.flatMap((h) => ['', jsdoc(h.doc), `declare function ${h.sig};`]);
const constants = (names?: string[]): string[] =>
  CONSTANTS.filter((c) => !names || names.includes(c.name)).flatMap((c) => ['', jsdoc(c.doc), `declare const ${c.name}: i32; // = ${c.value}`]);

const HEADER = (what: string) => [
  `// ${what}`,
  '// Written by the game at every start of your dev box, from the tables its compiler uses, so it is always the API in play.',
  '// It is not committed (it is in .git/info/exclude), and edits to it are lost: it only describes, it changes nothing.',
  '// Numbers in it are the standard rules; `orewar rules` has the rules of your match.',
  '// Programs are AssemblyScript (i32, u8, StaticArray<T>...), not TypeScript: check one with `orewar check`, which compiles',
  '// it as the game does, at no cost. TypeScript\'s own checker (tsc) rejects ordinary AssemblyScript, such as `a & b` on bools.',
];

/** orewar.d.ts: everything a bot or base program can call. */
export function botDeclarations(): string {
  return [
    ...HEADER('The Ore Wars bot API: what a bot program or a base program can call. Export `function tick(): void`.'),
    `// A program gets a step budget each tick from its cpu part; start-up code (module-level initialisers) has ${START_BUDGET.toLocaleString('en-GB')} steps.`,
    '// Functions marked "Base only" do nothing useful in a bot.',
    '',
    '// ---- Constants ----',
    ...constants(),
    ...functions(BOT_API, BOT_SECTIONS),
    '',
    '// ---- Helpers, written in AssemblyScript around the calls above ----',
    ...helpers(HELPERS),
    '',
  ].join('\n');
}

/** orewar-test.d.ts: everything a run_test program can call. Its programs do not see the bot API. */
export function testDeclarations(): string {
  return [
    ...HEADER('The Ore Wars test API: what a run_test program can call. Export `function run(): void`.'),
    `// A test may simulate up to ${HARNESS.test.ticks.toLocaleString('en-GB')} ticks and place up to ${HARNESS.test.units} units. It runs in a private world`,
    '// with your designs as your working tree has them (`orewar run_test <test>`), costs no ore and does not touch the match.',
    '',
    '// ---- Constants ----',
    ...constants(['N', 'E', 'S', 'W', 'NE', 'SE', 'SW', 'NW', 'ORE', 'CRYSTAL']),
    '', '/** The kinds of action unitLastAction() asks about. */',
    ...ACT_KINDS.map(([k, v]) => `declare const ${k}: i32; // = ${v}`),
    ...functions(TEST_API, TEST_SECTIONS),
    '',
    '// ---- Helpers ----',
    ...helpers(TEST_HELPERS),
    '',
  ].join('\n');
}

/** The files written into a working copy, by path from its top. */
export const TYPE_FILES = ['orewar.d.ts', 'orewar-test.d.ts'];

/** Writes the declarations into a working copy. Returns what it wrote. */
export function writeTypes(dir: string): string[] {
  writeFileSync(join(dir, 'orewar.d.ts'), botDeclarations());
  writeFileSync(join(dir, 'orewar-test.d.ts'), testDeclarations());
  return TYPE_FILES;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  console.log(`wrote ${writeTypes(process.argv[2] ?? '/work').join(', ')}`);
}
