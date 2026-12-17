// What each unit asked for in a tick and what came of it: the "last action" record. Agents could not tell why a bot
// stood still (blocked by a unit? by terrain? out of charge?) without instrumenting it and reading log lines, and a
// test could only see where it ended up. The match keeps this only when asked (Match.recordActions: a test, or a
// practice match played to be studied), never in a live match, where it would cost every replay and report bandwidth
// for nothing (Nick, 2026-12-17). It is not part of the state: keeping it never changes a tick.
//
// A row is [unit id, code, arg, detail]. code = kind * 10 + outcome, where outcome 0 is "done" and anything else says
// why not. arg is what was asked (a direction, a target id, a channel; -1 a tree); detail adds what happened (the unit
// in the way, the amount mined or moved, the damage dealt, the ticks spent flashing).

export const ACT_MOVE = 1, ACT_FIRE = 2, ACT_MINE = 3, ACT_TRANSFER = 4, ACT_TOW = 5, ACT_FLASH = 6, ACT_TX = 7, ACT_TOUCH = 8, ACT_PROGRAM = 9;

/** The codes, by name. */
export const A = {
  moved: 10, moveTerrain: 11, moveUnit: 12, moveCharge: 13, moveCannot: 14, moveWait: 15,
  hit: 20, fireRange: 21, fireLine: 22, fireCharge: 23, fireGone: 24, fireCannot: 25,
  mined: 30, mineNothing: 31, mineFull: 32,
  transferred: 40, transferAway: 41, transferNone: 42,
  towed: 50, towFailed: 51, released: 52, releaseNone: 53,
  flashing: 60, flashFailed: 61, flashDone: 62,
  sent: 70, sendCannot: 71, sendCharge: 72,
  touched: 80, touchAway: 81,
  outOfSteps: 91, trapped: 92, noCharge: 93,
} as const;

const KIND = ['', 'move', 'fire', 'mine', 'transfer', 'tow', 'flash', 'transmit', 'touch', 'program'];

/** What came of it, by code. */
export const OUTCOME: Record<number, string> = {
  10: 'moved', 11: 'blocked by terrain, a deposit or the map edge', 12: 'blocked by a unit', 13: 'too little charge for a step',
  14: 'cannot move (no drive, or in tow)', 15: 'waiting: its last step is not finished',
  20: 'hit', 21: 'missed: out of range', 22: 'missed: no line of fire', 23: 'missed: too little charge', 24: 'missed: target gone',
  25: 'cannot fire (no weapon, or the base gun is reloading)',
  30: 'mined', 31: 'no deposit there', 32: 'cargo full',
  40: 'moved', 41: 'target not beside it', 42: 'nothing moved (none to give, or no room)',
  50: 'took it in tow', 51: 'failed', 52: 'released', 53: 'nothing in tow',
  60: 'flashing', 61: 'failed (not beside, too little charge, or it cannot be flashed)', 62: 'finished: target overwritten',
  70: 'sent', 71: 'cannot (no antenna)', 72: 'too little charge (a base: ore)',
  80: 'sent', 81: 'target not beside it',
  91: 'ran out of steps', 92: 'stopped with an error', 93: 'did not run: battery empty',
};

const DIR = ['N', 'E', 'S', 'W', 'NE', 'SE', 'SW', 'NW'];

/** One row in words: "move E: blocked by a unit, 4041 (12)". */
export function actText(code: number, arg: number, detail: number): string {
  const kind = Math.floor(code / 10);
  const asked = kind === ACT_MOVE || kind === ACT_MINE ? ` ${DIR[arg] ?? arg}`
    : kind === ACT_FIRE ? (arg < 0 ? ' at a tree' : ` at ${arg}`)
    : kind === ACT_TRANSFER || kind === ACT_TOUCH || kind === ACT_FLASH || code === A.towed || code === A.towFailed ? ` ${arg}`
    : kind === ACT_TX ? ` on channel ${arg}` : code === A.released || code === A.releaseNone ? ' release' : '';
  const more = code === A.moveUnit && detail ? `, ${detail}` : code === A.mined || code === A.transferred ? ` ${detail}` : code === A.hit ? ` for ${detail}` : code === A.flashing ? ` (${detail} ticks)` : '';
  return `${KIND[kind] ?? 'action'}${asked}: ${OUTCOME[code] ?? '?'}${more} (${code})`;
}

/** The code table, short, for the test API's documentation. */
export function actTable(): string {
  return 'move 10 moved, 11 blocked by terrain, a deposit or the edge, 12 blocked by a unit, 13 low charge, 14 cannot (no drive, in tow), 15 still waiting from its last step; ' +
    'fire 20 hit, 21 out of range, 22 no line of fire, 23 low charge, 24 target gone, 25 cannot; mine 30 mined, 31 no deposit, 32 cargo full; ' +
    'transfer 40 done, 41 not beside, 42 nothing moved; tow 50 hitched, 51 failed, 52 released, 53 nothing to release; flash 60 flashing, 61 failed, 62 finished; ' +
    'transmit 70 sent, 71 no antenna, 72 low charge or ore; touch 80 sent, 81 not beside; program 91 ran out of steps, 92 error, 93 battery empty';
}
