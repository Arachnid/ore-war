// The host API a bot program can call. One table drives the AssemblyScript declarations,
// the import check at compile time, and the reference text shown to agents.

import { HARNESS, RULES } from '../config';

/** `legacy`: still compiled, so older programs keep working, but left out of what agents read (it does nothing). */
export interface ApiFn { name: string; params: string[]; ret: 'i32' | 'void'; doc: string; legacy?: boolean }

const f = (sig: string, doc: string, legacy = false): ApiFn => {
  const m = /^(\w+)\(([^)]*)\): (i32|void)$/.exec(sig)!;
  return { name: m[1], params: m[2] ? m[2].split(',').map((s) => s.trim()) : [], ret: m[3] as 'i32' | 'void', doc, ...(legacy ? { legacy } : {}) };
};

export const BOT_API: ApiFn[] = [
  // status
  f('selfId(): i32', 'This unit\'s unique id.'),
  f('faction(): i32', 'This unit\'s faction number.'),
  f('isBase(): i32', '1 if this program is running a base, else 0.'),
  f('posX(): i32', 'Own x.'),
  f('posY(): i32', 'Own y.'),
  f('hp(): i32', 'Own hit points.'),
  f('charge(): i32', 'Watt-ticks in the battery (0 for a base, which needs no power).'),
  f('crystal(): i32', 'Base only. Crystal in store (0 for a bot).'),
  f('cargoOre(): i32', 'Ore in the cargo hold (for a base: ore in store).'),
  f('cargoCrystal(): i32', 'Crystal in the cargo hold.'),
  f('cargoFree(): i32', 'Free cargo space.'),
  f('now(): i32', 'Current tick.'),
  f('siegeAt(): i32', 'The tick from which shots at a base do extra damage, or -1 if this match has no siege.'),
  f('siegePct(): i32', 'What a shot at a base does this tick, as a percentage of the weapon\'s damage: 100 before the siege, then rising to the cap.'),
  f('weaponRange(): i32', 'Own weapon range in cells (0 without a weapon; for a base, its gun\'s): a target is in range when dx*dx + dy*dy <= weaponRange()*weaponRange().'),
  f('stepsLeft(): i32', 'Steps left in this tick\'s budget.'),
  f('towing(): i32', 'Id of the wreck, or of the bot of your own faction, this bot is towing, or 0.'),
  f('random(): i32', 'A random 31-bit number.'),
  // map
  f('mapW(): i32', 'Map width.'),
  f('mapH(): i32', 'Map height.'),
  f('terrainRect(x: i32, y: i32, w: i32, h: i32, ptr: i32): i32', `What terrain() would say for every cell of the w by h block with its top-left corner at (x, y), one byte a cell, row by row, written into your memory at ptr. At most 4096 cells. Returns the bytes written (0 if the block is too big or does not fit). Costs ${RULES.queryCost} steps.`),
  f('terrain(x: i32, y: i32): i32', '0 open, 1 mountain, 2 outside the map, 3 water, 4 (UNKNOWN) a cell this bot has no knowledge of, 5 (FOREST) a tree, as last seen: one felled out of sight still reads 5 until the cell is seen again. A bot knows the cells it has seen itself and those its faction knew when it was last beside its base; a base knows what its faction knows.'),
  f('baseId(): i32', `Own base id (what transfer() and touchSend() need), or -1 if it is gone. Costs ${RULES.queryCost} steps.`),
  f('baseX(): i32', 'Own base x, or -1 if it is gone.'),
  f('baseY(): i32', 'Own base y, or -1 if it is gone.'),
  f('pathDir(x: i32, y: i32): i32', `First step (any of the 8 directions) of a shortest path to (x,y) around the mountains, forest, water, deposits and bases this bot knows of; cells it has no knowledge of count as open. Bots further off are ignored, but a unit in one of the 8 cells around it is gone round if that adds at most ${RULES.pathDetour} steps; otherwise the step is the plain one, through that unit's cell, and the bot waits there (a friend coming the other way passes it). Diagonal steps count ${RULES.diagonalPct / 100} steps, as they cost, and the way never cuts the corner of a mountain, tree or water. Of equally short routes, the most direct. -1 if already there, -2 if there is no way over the ground it knows. The target itself may be a cell no bot can enter (a base, a deposit, a mountain): the path then leads to a cell straight beside it (N/E/S/W, never diagonally, so mine() and nextTo checks work), and from there the step points into the target and is not carried out, so stop when beside it. Costs ${RULES.pathDirCost} steps.`),
  // sight
  f('scan(): i32', 'Look around. Returns how many things are in sight, nearest first (of things equally near, the one more nearly towards the middle of the map first); read them with the seen* calls.'),
  f('seenKind(i: i32): i32', 'BOT, BASE, WRECK, ORE or CRYSTAL.'),
  f('seenId(i: i32): i32', 'Unique id (0 for deposits).'),
  f('seenFaction(i: i32): i32', 'Faction number (-1 for deposits).'),
  f('seenX(i: i32): i32', 'x.'),
  f('seenY(i: i32): i32', 'y.'),
  f('seenHp(i: i32): i32', 'Hit points of a unit, amount left in a deposit, 0 for a wreck.'),
  f('seenNearest(kinds: i32, who: i32, maxD2: i32): i32', `Index of the nearest thing in the last scan() that matches, or -1: one call instead of a loop. kinds: a mask of (1 << kind), e.g. (1 << BOT) | (1 << BASE), or 0 for any kind. who: 0 anyone's, 1 your own faction's, 2 another faction's (deposits belong to no one and match only 0). maxD2: only things with dx*dx + dy*dy at most this, e.g. weaponRange() * weaponRange(); 0 for no limit. Costs ${RULES.queryCost} steps.`),
  f('seenBest(kinds: i32, who: i32, maxD2: i32, key: i32): i32', `Like seenNearest, but the match with the lowest value of key: 0 hit points (seenHp), 1 battery charge in percent (seenCharge; bots only). Ties go to the nearest. -1 if nothing matches. Costs ${RULES.queryCost} steps.`),
  f('setTag(value: i32): i32', 'Set this unit\'s tag: any number your program chooses (a role, a program version, an order it is on). Only units of your own faction can read it, with seenTag() and seenTagged(); to anyone else it reads 0. It stays until changed, and goes back to 0 when the unit is flashed or reflashed, as for a new bot. Returns 1.'),
  f('myTag(): i32', 'This unit\'s tag, as last set with setTag(), or 0.'),
  f('seenTag(i: i32): i32', 'The tag of thing i in the last scan() if it is a bot or base of your own faction, else 0.'),
  f('seenTagged(mask: i32, lo: i32, hi: i32, maxD2: i32): i32', `Index of the nearest bot or base of your own faction in the last scan() whose tag, ANDed with mask, is from lo to hi, or -1. E.g. with the version in the low byte of the tag, seenTagged(0xff, 0, VERSION - 1, 2) finds a friend beside you still on an older program (one never tagged counts as 0); seenTagged(0xf00, 0x300, 0x300, 0) the nearest with role 3 in bits 8-11. maxD2 as for seenNearest. Costs ${RULES.queryCost} steps.`),
  f('seenIndex(id: i32): i32', `Index of the unit or wreck with this id in the last scan(), or -1 if it is not in sight. Costs ${RULES.queryCost} steps.`),
  f('seenCharge(i: i32): i32', `How full a seen bot's battery is, as a percentage of what it can hold (0-100), as of now: ${RULES.flashMaxCharge < 100 ? `another faction's bot at ${RULES.flashMaxCharge} or less can be flashed (your own, at any charge)` : 'shows how much it has left to fire and move on'}. -1 for anything that is not a bot.`),
  // radio
  f('listen(channel: i32): void', 'Tune to a channel 0..7. Stays until changed. A base hears every channel; a bot hears only with an antenna.'),
  f('radioCount(): i32', 'Messages received this tick. A unit never receives its own transmissions.'),
  f('radioChannel(i: i32): i32', 'Channel of message i.'),
  f('radioWord(i: i32): i32', 'The 32-bit word. If several units sent on this channel in the same tick, this is the XOR of all their words.'),
  f('radioBearing(i: i32): i32', 'Direction of the sender, 0..15 clockwise from north, or -1 if several words were mixed.'),
  f('radioStrength(i: i32): i32', 'Always 0: radio has no signal strength.', true),
  f('transmit(channel: i32, word: i32, power: i32 = 0): i32', `Send one word to every unit on the map listening on the channel; it arrives next tick. Needs an antenna; costs ${RULES.txFlat} Wt (a base: ${RULES.base.txOre} ore from its store, and with less the word is not sent). power is ignored. One per tick. Returns 1 when the request is taken.`),
  // touch
  f('touchCount(): i32', 'Touch packets received this tick. A packet can be read only on the tick it arrives: copy what you need into your own variables.'),
  f('touchFrom(i: i32): i32', 'Sender id of packet i: the true id, of whoever it was. Any unit beside you can send you one.'),
  f('touchFaction(i: i32): i32', 'Sender faction of packet i, truthfully. Check it before obeying a packet.'),
  f('touchLen(i: i32): i32', 'Length of packet i.'),
  f('touchByte(i: i32, j: i32): i32', 'Byte j of packet i.'),
  f('touchRead(i: i32, ptr: i32, max: i32): i32', `Copy up to max bytes of packet i into your memory at ptr (e.g. changetype<usize>(buf) for a StaticArray<u8>, or a memory.data block), all at once. Returns the bytes copied. Costs ${RULES.queryCost} steps, against about 15 a byte reading touchByte in a loop.`),
  f('touchSend(target: i32, ptr: i32, len: i32): i32', `Send up to ${RULES.touchBytes} bytes privately to a unit in one of the 8 surrounding cells; it arrives next tick. One per tick. Use touchSendBytes().`),
  // actions
  f('moved(): i32', '1 if the move this bot asked for on the last tick it acted was carried out, else 0 (the drive was not ready, too little in the battery, the cell was a wall, water or a deposit, or another unit held or won it, or that tick asked for no move). The last tick it acted is the last tick it made any request (a move, a shot, mining, a transmission and so on); a tick with none leaves the answer as it was.'),
  f('fired(): i32', '1 if the shot this bot asked for on the last tick it acted landed, else 0 (out of range, no clear line, too little in the battery, the target was gone, or fireAt aimed at a cell with no tree).'),
  f('fireMiss(): i32', 'Why the fire() this bot asked for on the last tick it acted did not land: OUT_OF_RANGE (1), NO_LINE (2, a mountain or tree in the way), LOW_CHARGE (3), TARGET_GONE (4); 0 when it landed or no fire() was asked for. Checked in that order, after the tick\'s moves.'),
  f('move(dir: i32): i32', `Step N, E, S, W, or diagonally NE, SE, SW, NW (4 to 7). A diagonal step costs ${RULES.diagonalPct / 100} times a straight one, in time and energy, and is refused when either cell it cuts past (the straight neighbours on its way) is mountain, forest or water, or when an enemy bot crosses it diagonally the other way at the same time. One step per tick at most; speed depends on the drive. Returns 1 when the request is taken, which is not yet the step: read moved() next tick.`),
  f('fire(target: i32): i32', `Shoot a unit by id. Needs range and a clear line. One shot a tick, this or fireAt. Returns 1 when the request is taken; read fired() next tick to learn whether it landed, and fireMiss() why not. A base fires its gun with it: ${RULES.turret.damage} damage, no power, then ${RULES.turret.every} ticks to reload, during which fire() returns 0.`),
  f('fireAt(x: i32, y: i32): i32', `Shoot the tree in a forest cell, as fire() shoots a unit: the same range, clear line (the tree's own cell does not block it), energy and damage, and fired() tells whether it landed. A tree has ${RULES.forestHp} hit points; at 0 it is open ground from the end of the tick. Aimed at a cell with no tree, the shot is not fired and costs nothing. One shot a tick, this or fire. Returns 1 when the request is taken.`),
  f('mine(dir: i32): i32', 'Mine the deposit in the next cell in that direction (any of the 8) into cargo.'),
  f('transfer(target: i32, kind: i32, amount: i32): i32', 'Give to an adjacent unit: ORE or CRYSTAL from cargo (into its cargo, or a base\'s store). A base gives from its store.'),
  f('tow(id: i32): i32', 'Hitch a wreck in your cell or one of the 8 around, or a bot of your own faction in one of the 8 around (one that is not towing or in tow). Needs a hitch. A towed bot follows into the cell you leave; each step then costs you extra energy.'),
  f('detonate(): i32', `Self-destruct, where the match allows it: the bot arms and, a few ticks later, blows up, damaging every unit around it (yours included) by how much charge it has left. Bots around it can tell with armedNear(). Its wreck, cargo and memory are left as for any other death. Cannot be called off. Returns 0 where the match has no self-destruct or the bot is already armed.`),
  f('arming(): i32', 'Ticks until this bot blows up after detonate(), or 0.'),
  f('armedNear(): i32', 'Id of the nearest armed bot (one that has called detonate()), yours or theirs, within 2 cells and in sight, or -1. One call covers every bot around you.'),
  f('release(): i32', 'Let go of what you tow. A wreck next to a base is taken in by it (your own first); a bot is left where it stands.'),
  f('flash(target: i32): i32', `Overwrite the program of a bot in one of the 8 surrounding cells with the firmware you carry (your own program unless your base loaded another). The flashed bot starts clean and is told nothing: touchSend to it if it needs orders. It takes ${RULES.flashTicks} ticks in a row beside the same bot, drawing ${RULES.flashPower} W; any break starts the count again. A bot of another faction becomes your faction's. ${RULES.flashMaxCharge < 100 ? `Your own bots can be flashed at any charge; another faction's bot only while its battery holds at most ${RULES.flashMaxCharge}% of what it can hold, checked every tick of the count.` : 'A bot can be flashed at any charge.'} Returns the ticks still needed after this one, -2 if the target is another faction's bot whose battery is too full to be flashed now, or -1 if the target is not a bot beside you, you cannot pay, or this match is played without flashing.`),
  // base only: the factory and the dock
  f('blueprints(): i32', 'Base only. How many bot designs this base holds: the blueprints given with set_base_program, numbered from 0 in that order.'),
  f('blueprintCost(slot: i32): i32', 'Base only. Ore cost of the design in a blueprint slot, or -1 if there is none.'),
  f('blueprintCrystal(slot: i32): i32', 'Base only. Crystal the design in a blueprint slot takes when its build starts, or -1 if there is none.'),
  f('wake(code: i32): i32', `Base only. Wake your agent early, telling it the code (any number you choose). It is woken no sooner than ${HARNESS.wake.minGap} ticks after its last wake-up; calls before then are all shown to it at that wake-up. Each wake-up costs the agent tokens. One per tick. Returns 1 when the request is taken (0 for a bot).`),
  f('queueLen(): i32', 'Base only. Builds in the factory queue, counting the one under way.'),
  f('build(slot: i32, firmware: i32, ptr: i32, len: i32): i32', `Base only. Add one bot of a blueprint to the end of the factory queue, as queue_build does; ore and crystal are taken when the build starts, and the factory waits while the store is short of either. firmware: the blueprint slot of the program the bot will write when it flashes another, or -1 for its own. ptr, len: a touch message for the new bot (len 0 for none), in its inbox on the first tick it runs. One per tick. Returns 0, and queues nothing, if a slot is empty or the queue already holds ${RULES.baseQueueMax}. Use buildBot() or buildBotWith().`),
  f('cancelBuild(index: i32): i32', 'Base only. Remove the build at a position in the queue (0 is the one under way); ore and crystal already taken come back. One per tick.'),
  f('reflash(target: i32, slot: i32, firmware: i32, ptr: i32, len: i32): i32', 'Base only. Load a blueprint\'s program into one of your bots in the 8 cells around the base, as the reflash tool does: its memory is wiped and it is idle for a few ticks. firmware and the message are as for build. One per tick. Use reflashBot() or reflashBotWith().'),
  f('scrap(target: i32): i32', `Base only. Break up one of your bots in the 8 cells around the base for ${RULES.scrapPct}% of its build cost in ore, plus its cargo. One per tick.`),
  f('seenSlot(i: i32): i32', 'Base only. For a bot of yours in the last scan: the blueprint slot of the program your base believes it runs, or -1 if that is not one of the blueprints. A bot counts only for the exact version of a design the base holds: one built from an older version reads -1 once the base holds a newer one, until reflashed.'),
  // base only: the map as the agent's report has it
  f('survey(): i32', 'Base only. Like scan(), but through the eyes of the base and of every bot of yours in radio contact (every live bot with an antenna): everything your agent\'s report would list as in sight now, nearest to the base first. Returns how many; read them with the seen* calls (it replaces the last scan), and seenSlot for your own bots.'),
  f('fleet(): i32', 'Base only. List your faction\'s bots as your agent\'s report has them, lowest id first: those in radio contact (with an antenna), and those without one at the place they were last in contact or in sight. Returns how many; read them with the fleet* calls until you call fleet() again. A bot leaves the list once it is scrapped, or lost while in contact (destroyed or taken over), from the next tick. A bot destroyed out of contact stays listed: nobody knows.'),
  f('fleetId(i: i32): i32', 'Base only. Id of bot i in the fleet list.'),
  f('fleetSlot(i: i32): i32', 'Base only. The blueprint slot of the program your base believes bot i runs, or -1 if that is not one of the blueprints; as for seenSlot, only the exact version the base holds counts.'),
  f('fleetLinked(i: i32): i32', 'Base only. 1 if bot i is in radio contact, else 0.'),
  f('fleetX(i: i32): i32', 'Base only. x of bot i: where it is if in contact, else where it was last known to be.'),
  f('fleetY(i: i32): i32', 'Base only. y of bot i, likewise.'),
  f('fleetTick(i: i32): i32', 'Base only. The tick bot i was last in contact or in sight.'),
  f('fleetHp(i: i32): i32', 'Base only. Hit points of bot i, or -1 if it is out of contact.'),
  f('fleetCharge(i: i32): i32', 'Base only. Watt-ticks in the battery of bot i, or -1 if it is out of contact.'),
  f('fleetOre(i: i32): i32', 'Base only. Ore in the cargo of bot i, or -1 if it is out of contact.'),
  f('fleetCargoCrystal(i: i32): i32', 'Base only. Crystal in the cargo of bot i, or -1 if it is out of contact.'),
  f('fleetOutOfSteps(i: i32): i32', 'Base only. For how many ticks in a row the program of bot i has run out of steps (its cpu part\'s budget, or what its battery pays for) before finishing: 0 when its last run finished, -1 if it is out of contact. A bot that runs out of steps does what it asked for before that point and nothing after it, so a fire() at the end of a long tick() never happens.'),
  f('deposits(): i32', 'Base only. List the deposits your faction knows of, in the order of your agent\'s report: each as last seen by the base or a bot in contact, nearest to the base first by straight-line distance. One seen to be mined out is dropped. Returns how many; read them with the deposit* calls until you call deposits() again.'),
  f('depositKind(i: i32): i32', 'Base only. ORE or CRYSTAL.'),
  f('depositX(i: i32): i32', 'Base only. x of deposit i.'),
  f('depositY(i: i32): i32', 'Base only. y of deposit i.'),
  f('depositAmount(i: i32): i32', 'Base only. The amount in deposit i when it was last seen.'),
  f('depositTick(i: i32): i32', 'Base only. The tick deposit i was last seen.'),
  f('enemies(): i32', 'Base only. List the units of other factions your side remembers, as your agent\'s report has them: those in sight of the base or a bot in contact now, and the rest where they were last seen. Bases first, then the nearest to your base. A bot is dropped when its wreck is seen, a base when its site is seen empty. Returns how many; read them with the enemy* calls below, until the next enemies().'),
  f('enemyId(i: i32): i32', 'Base only. Id of unit i in the enemies list.'),
  f('enemyFaction(i: i32): i32', 'Base only. Faction of unit i.'),
  f('enemyKind(i: i32): i32', 'Base only. BOT or BASE.'),
  f('enemyX(i: i32): i32', 'Base only. x of unit i, where it was last seen.'),
  f('enemyY(i: i32): i32', 'Base only. y of unit i, likewise.'),
  f('enemyHp(i: i32): i32', 'Base only. Hit points of unit i when it was last seen.'),
  f('enemyTick(i: i32): i32', 'Base only. The tick unit i was last seen (now, if it is in sight).'),
  f('log(msg: string): void', 'Write a line for your agent. It reads the base\'s lines, and a bot\'s lines written while the bot was in radio contact, in its next report; every line shows in tests. At most 16 lines a tick for each unit. Building strings costs hundreds of steps; prefer logi.'),
  f('logi(tag: i32, value: i32): void', 'Write a line "tag: value", as log does. Cheap.'),
];

const INTERNAL = ['__meter', '__meterSoft', 'abort'];
export const BOT_IMPORTS = new Set([...BOT_API.map((a) => a.name), ...INTERNAL]);

export const BOT_CONSTANTS =
  'const N: i32 = 0; const E: i32 = 1; const S: i32 = 2; const W: i32 = 3; const NE: i32 = 4; const SE: i32 = 5; const SW: i32 = 6; const NW: i32 = 7; ' +
  'const BOT: i32 = 1; const BASE: i32 = 2; const WRECK: i32 = 3; const ORE: i32 = 4; const CRYSTAL: i32 = 5; const UNKNOWN: i32 = 4; const FOREST: i32 = 5; ' +
  'const OUT_OF_RANGE: i32 = 1; const NO_LINE: i32 = 2; const LOW_CHARGE: i32 = 3; const TARGET_GONE: i32 = 4; ';

export function declarations(api: ApiFn[]): string {
  const decl = api.map((a) => `@external("env","${a.name}") declare function ${a.name}(${a.params.join(', ')}): ${a.ret};`).join(' ');
  return (
    '@external("env","__meter") declare function __meter(n: i32): void; ' +
    '@external("env","__meterSoft") declare function __meterSoft(n: i32): void; ' +
    'export function __touch(): void { __meter(0); __meterSoft(0); } ' + decl
  );
}

/** One line, so the agent's source keeps its own line numbers (shifted by exactly one). */
export const BOT_PRELUDE =
  declarations(BOT_API) + ' ' + BOT_CONSTANTS +
  'function touchSendBytes(target: i32, data: StaticArray<u8>): i32 { return touchSend(target, changetype<i32>(data), data.length); } ' +
  'function buildBot(slot: i32): i32 { return build(slot, -1, 0, 0); } ' +
  'function buildBotWith(slot: i32, data: StaticArray<u8>): i32 { return build(slot, -1, changetype<i32>(data), data.length); } ' +
  'function reflashBot(target: i32, slot: i32): i32 { return reflash(target, slot, -1, 0, 0); } ' +
  'function reflashBotWith(target: i32, slot: i32, data: StaticArray<u8>): i32 { return reflash(target, slot, -1, changetype<i32>(data), data.length); }';

export function apiReference(api: ApiFn[] = BOT_API): string {
  return api.filter((a) => !a.legacy).map((a) => `${a.name}(${a.params.join(', ')}): ${a.ret}  // ${a.doc}`).join('\n');
}
