// Every tunable number in the game lives here.
export const RULES = {
  wakeInterval: 100,
  tickCap: 4000,
  // The siege: from tick `start` on, shots at a base do more and more damage: 100% at `start`, rising evenly to maxPct% at
  // the tick cap. A match that ends by `start` has none, and maxPct: 100 turns it off. See siegePct below.
  siege: { start: 2400, maxPct: 400 },
  // Whether bots can flash (overwrite) other bots' programs in the field. Off by default in one-shot play (see
  // oneShotRules), where nobody is woken to load firmware for it or to read what a capture reveals.
  flashing: true,
  // Radio. 'open': a transmission reaches the whole map at a flat cost (txFlat), every bot with an antenna hears it on its
  // channel, words sent on one channel in the same tick are XORed together, and every bot with an antenna is linked.
  // 'range': the rules before 2026-12-14 (power = range, strength, mixThresholdPct, relayed links), kept so that older
  // replays, whose headers have no `radio`, play as they were recorded.
  radio: 'open' as 'open' | 'range',
  txFlat: 75, // watt-ticks per transmission with open radio (a base pays base.txOre ore instead)
  channels: 8,
  mixThresholdPct: 50, // 'range' radio: signals at least this % as loud as the loudest are XORed together
  touchBytes: 256,
  blueprintMax: 16,        // bot designs a base can hold for its own program to build from
  baseQueueMax: 8,         // a base program's build() is refused while the factory queue is this long
  programBytes: 65536,
  // base hp: with power and crystal nothing sends attackers home, so hit points alone set how fast an unanswered attack
  // ends a game. 1000: the rush ends the game at a median tick of 915 on faultline, two foremen at 2091, and about one
  // foreman game in five runs into the siege (docs/decisions.md, scripts/outcomes.ts).
  // startCrystal 0: crystal lies away from the bases, mostly on ground other factions want too, so it has to be won.
  // txOre: ore a base pays for each word it transmits on open radio (third balance review, 2026-12-14, Nick agreed): a base
  // needs no power, so free words let one line of base code jam a channel every tick for a whole match at no cost. At 1
  // ore a word, ordinary orders stay cheap and jamming one channel all match costs about as much as twenty raiders.
  // Replays recorded before it have no txOre and play with words free.
  base: { hp: 1000, sight: 7, radioRange: 40, steps: 20000, startOre: 400, startCrystal: 0, txOre: 1 },
  // The base's gun (2026-12-14, after hosted matches where raiders parked beside a base decided the game while every
  // new bot died at the factory door). Its program fires it with fire(id), as a bot does: `range` and `damage` as a
  // weapon's, no power, and then it reloads for `every` ticks (fire() is refused meanwhile). Weak on purpose: at most an
  // eighth of a hit point a tick, so a 20 hp miner dies in 160 ticks and a lone 70 hp raider in 560, while a group still
  // brings a base down. Range 3 so that a camper with a level 2 gun cannot outrange it. range 0 turns it off; replays
  // recorded before it existed play without it (see checkHeader).
  turret: { range: 3, damage: 5, every: 40 },
  // Where a new bot appears. 'safe' (Nick, 2026-12-14): on the free cell beside the base farthest from the enemy bots the
  // base can see; when it sees none, on the side facing away from the middle of the map. 'middle': the side facing the
  // middle first (older replays).
  spawn: 'safe' as 'safe' | 'middle',
  mineRate: 8,
  scrapPct: 50,
  buildRate: 4, // ore of cost built per tick
  // Energy. Every bot has a plant that makes watts (W) and a battery that holds watt-ticks (Wt): a part drawing
  // 100 W for one tick takes 100 Wt. Nothing else powers a bot, and a base needs no power.
  stepsPerWt: 160,  // program steps one watt-tick pays for. A bot with nothing in its battery does not think at all
  moveEnergy: 100,  // watt-ticks per step moved
  txEnergy: 25,     // watt-ticks per unit of transmission cost (see txCost): 25 Wt at power 5, 850 at power 40
  towSlowdown: 2,
  // Towing a friendly bot (Nick, 2026-12-16): a bot with a hitch can tow one bot of its own faction, which follows it
  // into the cell it leaves. Each step then costs towBotEnergy watt-ticks on top of moveEnergy, at towSlowdown's
  // pace, and a towed bot cannot tow or be towed by more than one, so there are no trains. With drive 0 (no drive
  // at all) a bot cannot move itself, so this is how static bots get into place. towBots false: tow() takes wrecks
  // only (replays recorded before; see checkHeader).
  towBots: true,
  towBotEnergy: 100,
  // Self-destruct (Nick, 2026-12-16; 0.02 chosen after an arena matrix where bombers joined the equilibrium mixes, 18-33%,
  // without dominating; 0.01 left them near useless): detonate() arms a bot for armTicks ticks, visible to anyone who sees
  // it (seenArming); then it blows up in the shots phase, doing dmgPerWt damage per watt-tick of its charge to every
  // unit within radius (the 8 cells around it at 1), friends included, bases taking baseFactor of that. It leaves an
  // ordinary wreck, cargo and memory intact. null: no self-destruct (and replays recorded before).
  blast: { dmgPerWt: 0.02, armTicks: 2, radius: 1, baseFactor: 0.5 } as null | { dmgPerWt: number; armTicks: number; radius: number; baseFactor: number },
  txCostDivisor: 48, // cost units = ceil(power^2 / divisor), minimum 1; each is txEnergy watt-ticks
  // Eight ways (Nick, 2026-12-16): move() and mine() also take 4 NE, 5 SE, 6 SW, 7 NW, after N E S W so that code written
  // for four ways keeps working. A diagonal step takes diagonalPct% of a straight one's wait and energy, and is refused
  // when either cell it cuts past is mountain, forest or water, so what can be reached is as with four ways (a diagonal
  // line of trees is still a wall). In the arena and in whole games the balance came out as before (report:
  // https://claude.ai/artifact/8bNgkeVMUuWWoFLyjwmCe3). false: four ways only (replays recorded before; see checkHeader).
  diagonal: true,
  diagonalPct: 150,
  pathDirCost: 60,
  // Steps each of the query calls (seenNearest, seenBest, seenIndex, seenTagged, touchRead, terrainRect, baseId) charges, on top of
  // the call itself (Nick, 2026-12-16): they replace loops of hundreds of steps, and a small charge keeps a premium on
  // not asking at all.
  queryCost: 15,
  pathDetour: 2, // extra steps pathDir will take to go round a unit beside the bot rather than wait for it
  reflashTicks: 10,
  // Flashing (2026-12-14, Nick: a bot closing to melee range should be an immediate threat, so that boarding is a real
  // strategy and bots learn to keep their distance). 2 ticks in a row beside the same bot: the target's program sees
  // the boarder on the first and has that one tick to step away, so a bot that reacts and is at least as fast escapes,
  // while one that is slower, pinned, busy mining or firing, or not watching is taken. It was 20 ticks at 40 W, which
  // only ever caught bots that sat still. Replays keep the numbers they were recorded with (their header's rules).
  flashTicks: 2,   // ticks in a row a bot must spend beside another to overwrite its program
  flashPower: 150, // watts drawn while flashing: 300 Wt for the whole of it, less than a shot, so any battery pays
  // Only a bot whose battery holds at most this percentage of what it can hold can be flashed (Nick, 2026-12-14, after
  // the third balance review: with no gate, swarms of the cheapest unarmed boarders beat every counter, 8-0 at any army
  // size). A bot that has been firing or running is open to boarding; one that keeps a reserve is not, but fires less.
  // Gated at 50%, no strategy tried averaged over 0.8 and unarmed boarders still scored about 0.75 (40% and 60% gave
  // boarders 0.86 and 0.93). 100 turns the gate off; replays recorded before it play without it (see checkHeader).
  flashMaxCharge: 50,
  // Whether the charge gate above spares your own bots (Nick, 2026-12-16: a bot can reflash its own side at any
  // charge). false only for replays recorded before (see checkHeader), when the gate held for every target.
  flashOwnAnyCharge: true,
  runawaySteps: 20_000_000, // steps one call into a program may spend, library code included, before it is stopped for good
  // A forest cell ('^') blocks movement, sight and shots like a mountain until bots shoot it down with fireAt: 6 shots
  // of either weapon level. Felled, it is open ground for the rest of the match.
  forestHp: 30,
  memKeyframe: 500,
  hashInterval: 100,
};
export type Rules = typeof RULES;

/** The rules of a one-shot match, a prep for one, or a rated series of preps: flashing is off unless `over` turns it on. */
export const oneShotRules = (over: Partial<Rules> = {}): Partial<Rules> => ({ flashing: false, ...over });

/** The tick from which shots at a base do extra damage, or -1 when the siege is off. */
export const siegeStart = (R: Rules): number => (R.siege.maxPct > 100 && R.siege.start < R.tickCap ? R.siege.start : -1);

/** What a shot at a base does at tick t, as a percentage of the weapon's damage: 100 until the siege starts, then rising
 *  evenly to maxPct at the tick cap. */
export function siegePct(R: Rules, t: number): number {
  const start = siegeStart(R);
  if (start < 0 || t <= start) return 100;
  return 100 + Math.floor((R.siege.maxPct - 100) * (Math.min(t, R.tickCap) - start) / (R.tickCap - start));
}

export interface Parts {
  drive: number; plant: number; battery: number; armour: number; weapon: number;
  cargo: number; hitch: number; antenna: number; sensor: number; cpu: number;
}

// Index = level. `min` is the lowest level allowed.
// `crystal` is what a level takes from the base's crystal store when the build starts, on top of its ore cost.
// Only top levels take any, and every level below needs only ore: a faction with no crystal can build every ordinary
// bot. Crystal buys the upgrade, not the army.
export const PARTS = {
  drive: { min: 0, cost: [0, 10, 25, 45], crystal: [0, 0, 0, 20], moveEvery: [0, 3, 2, 1] },
  plant: { min: 1, cost: [0, 0, 20, 50], crystal: [0, 0, 0, 20], watts: [0, 30, 60, 120] },
  battery: { min: 1, cost: [0, 5, 15, 30], crystal: [0, 0, 0, 20], capacity: [0, 600, 1500, 3000] }, // watt-ticks
  // armour and weapon: the levels below the top need only ore and are tuned so that each wins at equal cost in fights
  // of some size, with a fighter's real plant (level 1 small, level 2 massed; scripts/part-duel.ts, docs/decisions.md).
  // The top level is the crystal upgrade (2026-12-14, Nick: crystal is a late-game upgrade that is fought for, never a
  // staple), better per bot than level 2 but not out of proportion (Nick, 2026-12-14, after a sample match that three
  // heavies decided): a raider with both is worth about 1.75 to 2 ore-only raiders in a fight, against about 3.5 at
  // 120 hp and 12 damage, so a crystal pays for itself when it is worth about 1.5 to 2 ore. Level 0 armour is for bots
  // not meant to fight. Armour 3 went 80 -> 70 hp after the third balance review (2026-12-14): in whole scripted games
  // between competent strategies, crystal tech at 80 hp beat every ore-only strategy (mean 0.73, no answer above 0.44);
  // at 70 it averages about 0.59, still beats the same strategy without crystal 0.62, and an early rush beats it 0.59.
  // Cutting the crystal gun instead (7 -> 6 damage, or 375 Wt a shot) made going for crystal a mistake (0.28-0.31).
  armour: { min: 0, cost: [0, 30, 50, 60], crystal: [0, 0, 0, 40], hp: [20, 40, 50, 70] },
  // weapon: levels 1 and 2 hit alike; level 2 buys reach and fires a little more often on the same power. Level 3, the
  // crystal gun, hits 40% harder and fires a little faster, at level 2's reach (so it cannot outrange a base).
  weapon: { min: 0, cost: [0, 35, 60, 70], crystal: [0, 0, 0, 50], range: [0, 2, 3, 3], damage: [0, 5, 5, 7], energy: [0, 450, 375, 300] },
  cargo: { min: 0, cost: [0, 10, 25, 45], crystal: [0, 0, 0, 20], capacity: [0, 30, 80, 160] },
  hitch: { min: 0, cost: [0, 5], crystal: [0, 0] }, // cheap: a wreck is rarely on a bot's way, so the hitch has to cost little to be carried on the chance
  // antenna: with open radio, level 1 is the only one a new design can have: any antenna reaches the whole map. Levels 2
  // and 3 and the ranges remain for older replays, played with 'range' radio.
  antenna: { min: 0, top: 1, cost: [0, 10, 25, 45], crystal: [0, 0, 0, 20], range: [0, 12, 24, 40] },
  sensor: { min: 1, cost: [0, 5, 15, 30], crystal: [0, 0, 0, 20], radius: [0, 3, 5, 7] },
  // cpu: two levels. A third (45 ore, 20000 steps) was dropped: the examples fit in 2000 steps and nothing needed more than 6000
  cpu: { min: 1, cost: [0, 5, 20], crystal: [0, 0, 0], steps: [0, 2000, 6000] },
} as const;

export const PART_NAMES = Object.keys(PARTS) as (keyof Parts)[];

/** A table of part levels shaped like PARTS. A match plays by its own (a replay's header records it), so that a match
 *  recorded before the prices or stats changed still re-runs as it was played. */
export type PartTable = { readonly [K in keyof typeof PARTS]: { readonly [F in keyof (typeof PARTS)[K]]: (typeof PARTS)[K][F] extends readonly number[] ? readonly number[] : (typeof PARTS)[K][F] } };

export function validateParts(p: Parts): string | null {
  if (!p || typeof p !== 'object') return 'parts must be an object';
  for (const name of PART_NAMES) {
    const v = (p as any)[name];
    const def = PARTS[name];
    const max = 'top' in def ? def.top : def.cost.length - 1;
    if (!Number.isInteger(v)) return `parts.${name} is required and must be an integer ${def.min}..${max}`;
    if (v < def.min || v > max) return `parts.${name} must be ${def.min}..${max}, got ${v}`;
  }
  for (const k of Object.keys(p)) if (!(k in PARTS)) return `unknown part "${k}"`;
  return null;
}

export function designCost(p: Parts, T: PartTable = PARTS): number {
  let c = 0;
  for (const name of PART_NAMES) c += T[name].cost[p[name]];
  return c;
}

/** Crystal a design takes from the base's store when its build starts. */
export function designCrystal(p: Parts, T: PartTable = PARTS): number {
  let c = 0;
  for (const name of PART_NAMES) c += T[name].crystal[p[name]];
  return c;
}

export interface Stats {
  moveEvery: number; /** watts the plant makes */ plant: number; /** watt-ticks the battery holds */ battery: number; hp: number;
  weaponRange: number; weaponDamage: number; /** watt-ticks per shot */ weaponEnergy: number;
  cargo: number; hitch: boolean; txRange: number; sight: number; steps: number;
}

export function designStats(p: Parts, T: PartTable = PARTS): Stats {
  const PARTS = T;
  return {
    moveEvery: PARTS.drive.moveEvery[p.drive],
    plant: PARTS.plant.watts[p.plant],
    battery: PARTS.battery.capacity[p.battery],
    hp: PARTS.armour.hp[p.armour],
    weaponRange: PARTS.weapon.range[p.weapon],
    weaponDamage: PARTS.weapon.damage[p.weapon],
    weaponEnergy: PARTS.weapon.energy[p.weapon],
    cargo: PARTS.cargo.capacity[p.cargo],
    hitch: p.hitch > 0,
    txRange: PARTS.antenna.range[p.antenna],
    sight: PARTS.sensor.radius[p.sensor],
    steps: PARTS.cpu.steps[p.cpu],
  };
}

/** What a bot's power allows once its battery is spent, before its program's own draw: the watts its drive takes at
 *  full speed, what the plant has left over then, and how often it can fire standing still and while moving at full
 *  speed (0: never, the drive takes all of it). Shown to players with each design, so the trade between speed, power
 *  and fire is in plain sight. */
export function powerBudget(s: Stats, rules: Rules = RULES): { drive: number; spare: number; shotEvery: number; shotEveryMoving: number; batteryShots: number } {
  const drive = s.moveEvery ? rules.moveEnergy / s.moveEvery : 0;
  const spare = s.plant - drive;
  const every = (w: number) => (s.weaponEnergy && w > 0 ? Math.ceil(s.weaponEnergy / w) : 0);
  return { drive: Math.round(drive), spare: Math.round(spare), shotEvery: every(s.plant), shotEveryMoving: every(spare), batteryShots: s.weaponEnergy ? Math.floor(s.battery / s.weaponEnergy) : 0 };
}

/** Watt-ticks one transmission at this power (range in cells) takes. */
export function txCost(power: number, rules: Rules = RULES): number {
  return rules.txEnergy * Math.max(1, Math.ceil((power * power) / rules.txCostDivisor));
}

/** The most a part can draw, in watts, at each level: a drive stepping as often as it can, a cpu using every step,
 *  a weapon firing every tick. */
export function peakWatts(rules: Rules = RULES): { drive: number[]; cpu: number[]; weapon: number[] } {
  const r = (w: number) => Math.round(w * 10) / 10;
  return {
    drive: PARTS.drive.moveEvery.map((n) => (n ? r(rules.moveEnergy / n) : 0)),
    cpu: PARTS.cpu.steps.map((n) => r(n / rules.stepsPerWt)),
    weapon: PARTS.weapon.energy.map((n) => r(n)),
  };
}

// Budgets and limits for the agent harness. A match config may override the per-wake and context numbers.
export const HARNESS = {
  attempts: 3,            // tries per model call before the wake-up is skipped
  retryDelayMs: 1000,
  timeoutMs: 300_000,
  // Game commands per wake-up: a safety cap, not a ration. It was 12 from the built-in agent loop's days; with tokens and
  // real time both budgeted per match, Nick (2026-12-15) chose a cap of 200 that only stops a shell loop that sends
  // commands without spending tokens (in the traces, guessed arguments and refusals used up the 12 and lost wake-ups).
  toolCallsPerWake: 200,
  outputTokensPerWake: 12_000,
  maxTokensPerCall: 6_000,
  contextTokens: 150_000, // per-match context limit
  contextWarnPct: 80,
  notesChars: 8_000,
  dmChars: 2_000,
  /** A conceding side's parting words: short enough for a speech bubble and a quote card. */
  concedeChars: 280,
  buildCountMax: 10,
  radioLogLines: 200,
  memReadBytes: 1_024,
  toolResultChars: 6_000,
  mapInReportChars: 1_500, // a known map no bigger than this is shown in every report; a bigger one is read with read_map
  lastSeenInReport: 20, // other factions' units out of sight listed in a report, at their last known place; the rest are counted
  sightingsInReport: 10, // first sightings of enemy bots listed one by one in a report; the rest are counted (enemy bases are always listed)
  // a linked bot that has not moved for this many ticks shows the tick it stopped in the report's unit table (match
  // wpeicxwy4iqndl3j: raiders still running an old program sat on one cell for 2,259 ticks)
  stillInReport: 100,
  // most shooters listed in the report's table of shots that hit the side
  hurtInReport: 10,
  idleTicks: 1_000, // the report warns of an armed design with no landed shot, or a loaded bot standing still, for this long
  stuckInReport: 10, // loaded bots standing still listed in a report; the rest are counted
  outOfSteps: { share: 0.1, min: 20 }, // the report warns of a program that ran out of steps on this share of its runs, and at least this many, since the last one
  logsInReport: 40, // log lines of the base and linked bots shown in a report: the newest, the rest counted
  sourceChars: 40_000,
  maxDesigns: 24,
  compileTimeoutMs: 20_000, // a program whose compile takes longer is rejected
  compilerStartMs: 180_000, // how long the compiler itself may take to load, before any compile is timed (30 s on half a vCPU)
  compileMemoryMb: 1024,
  contextKeepPct: 50,     // after dropping old turns, keep about this much of the limit
  // simulate_match in prep: full practice matches with nobody awake. runs is per prep session.
  // A practice match is as long as the matches the config plays (its tickCap, else RULES.tickCap) unless the agent asks
  // for another length. (A separate default of 6000 made dev-box practice longer than the 4000-tick matches, while the
  // help said it was "the length of your matches": review #12, 2026-12-15.)
  // updateEvery: the intervals its turn updates are kept at, in wake intervals, shortest first; recordChars: the room
  // the updates get in the tool's answer (the shortest interval that fits is shown).
  simulate: { runs: 12, maxTicks: 9000, samples: 6, logLines: 12, updateEvery: [1, 2, 4, 8, 16], recordChars: 60_000 },
  // When agents are woken (src/harness/wakes.ts). Each sets its own next wake-up, minTicks to maxTicks ahead; its base
  // program's wake() wakes it sooner, but no sooner than minGap ticks after its last wake-up.
  // A hit on the base no longer wakes the agent by itself (Nick, 2026-12-16): its base program can read hp() and call
  // wake(). The forced wake (baseHitGap 100, from 2026-12-14) woke a losing side every 100 ticks with nothing to do.
  wake: { minTicks: 10, maxTicks: 2000, minGap: 10 },
  // Tokens one agent may spend in one match, setup and debrief turns apart, counting each prompt token once: prompt
  // tokens not read from the cache, plus output (reasoning included). Nick, 2026-12-14: "give each agent a fixed
  // per-match budget in tokens, and let them manage it"; then (11:27) count input once, as if everything is cached after
  // it is first seen. Cache reads were about 95% of the old count (all prompt tokens), and they are the cheap part.
  // Past sides spent 0.1M to 1.26M on this measure; Nick (11:47) set 1M to start, so agents must spend it wisely.
  // Spent, it is woken no more and its side plays on by its programs.
  matchTokens: 1_000_000,
  // A hidden backstop in dollars per side per match, at list prices (src/harness/spend.ts), for a model whose cache is
  // dear or missing. Agents are not told of it; reached, it ends the side's wake-ups like the token budget.
  matchUsd: 15,
  // Real time one agent may spend in one match, like its tokens: the wall-clock time of all its match wake-ups together
  // (model calls, shell work, simulate_match), setup and debrief turns apart. The game is paused while it is awake, so
  // this is the only thing its time costs it. Nick, 2026-12-15: "a total wall clock limit per match, instead of a 5
  // minute limit per turn, just like the token limit" (wake-ups cut off by the old 180-300 s limit, which no agent was
  // told of, were the costliest confusion in the traces of 2026-12-14/15). Past sides took 9-45 minutes of model time a
  // match under those limits; most wake-ups took 15 s to 3 minutes (M4 and Kimi about 66 s over 13-15 wake-ups, Luna 14 s
  // over 77), M3.1 Flash about 4.5 minutes. Nick (14:54) found 30 minutes low against the 3-hour match limit: 60 minutes.
  // Spent, it is woken no more and its side plays on by its programs. Two sides woken one after the other then take at
  // most two hours of model time, inside WALL_CLOCK_LIMIT_S (3 hours) with room for the game itself.
  matchMs: 60 * 60_000,
  // the single wake-up of a one-shot match: everything the agent will ever do in it
  oneShot: { toolCalls: 40, outputTokens: 60_000 },
  prep: { toolCalls: 40, outputTokens: 60_000, contextTokens: 150_000 },
  // An agent in a dev box (an outside harness): how long one wake-up may take, game commands, shell work and all; and
  // how long its debrief may take once the match is over (merging what it keeps into main, updating its notes); and
  // how long a new player's setup turn may take before its first match (its prep). Each of those two turns also has
  // its own token budget, counted as the match's is (budgetTokens) and apart from it (Nick, 2026-12-14). Nick, 15:22:
  // debrief 300k tokens, setup 1M and at least 10 minutes, both with warnings when low (Gemini 4 Hydrogen spent its
  // 200k debrief mid-work and never merged; its setup ran out of time reading the help). 15 minutes is my choice.
  // A returning player behind on release notes (src/harness/releases.ts) gets an update turn before its match instead:
  // lighter than a setup turn, since it only adapts what it has (Nick, 2026-12-14: "a lighter setup phase"). It never
  // has both, so the setup turn's time covers it in the booking window. 8 minutes and 300k tokens are my choice: a
  // debrief's tokens, a little less time, room for a practice run or two. Nick, 2026-12-17: all three turns get 30
  // minutes and 300k tokens. 41 debrief remarks called a fix "untested" or said there was no time to test it, and a
  // practice match takes 10 to 50 s on the box; no setup turn had used more than 24% of its 1M tokens. A match's
  // booking span and the room's deadline grow with it (cloud/src/room.ts devBoxAllowanceMs: 25 to 60 minutes).
  // A wake-up's time is the match's (matchMs), but
  // one whose model has not answered once, nor run a game command, within silentMs is stopped and counts as failed
  // (outside.ts): a hung provider must not hold the game for a side's whole time. (Until 2026-12-15 every wake-up had
  // a limit of its own, 180 s then 300 s, when slow models timed out most of theirs.) endGraceMs: how long
  // after end_turn answers the harness runs on before it is stopped, enough for that answer to reach the agent. It was
  // 3 s until 2026-12-15, when Muse Spark Open spent it on every wake-up on 1-3 more model calls (`echo wait1670`),
  // about 45% of its calls in match tp670z6jttybpggo; at 0.75 s it gets one at most.
  // outage: a wake-up lost before the model answered at all, to anything but a request it would refuse again (no reply
  // in silentMs, a 5xx or 429, a dropped connection), holds the game instead of counting as failed, and the side is
  // woken again with the same report after 30 s, then waits doubling to 15 minutes, for up to 6 hours in all per match
  // (all sides together); past that the match ends there as void (src/harness/match.ts pause). The room's deadline,
  // the runner's life and a running match's hold on its boxes grow by `ms`; a fixture's booking span does not.
  // Nick, 2026-12-15, after the GLM v MiMo semi-final kwz4c14q7c704b3g was voided (MiMo's provider hung 10 minutes and
  // answered 503 from 13:28 to 14:04, then 429; 10 of its 18 wake-ups lost): "up to 6 hours, with exponential
  // backoff. We're throwing away a lot of work when we void a match." The 15-minute cap on a wait is my choice.
  // A turn that played and was then broken off by such an error (WakeRecord.broken) waits the same way and is taken up
  // again where it stopped, from the same pause allowance (match 4nhhhcz3oe4g9rir, Nick 2026-12-18).
  devbox: { silentMs: 300_000, debriefMs: 1_800_000, setupMs: 1_800_000, updateMs: 1_800_000, endGraceMs: 750, debriefTokens: 300_000, setupTokens: 300_000, updateTokens: 300_000,
    outage: { ms: 6 * 3600_000, backoffMs: [30_000, 60_000, 120_000, 240_000, 480_000, 900_000] } },
  // A team (a person and the agent they bring, playing from their own machine with the `orewar` kit: the centaur arena,
  // docs/decisions-centaur.md). Its clock is the match's (matchMs), and it ends its own turns with `orewar wait`. A
  // turn in which nothing is heard from it (no game command, no `orewar ping`) for keepaliveMs is ended for it, and its
  // bots play on: the team chooses the time with `orewar wait --keepalive <minutes>`, 5 minutes unless it says, 1 to
  // 30 (Nick, 2026-12-16; the bounds are my choice). holdMs: how long one `orewar wait` request is held before it is
  // answered "nothing yet" and asked again, short of what proxies allow an idle connection. sourceBytes: the most
  // source one saved design may have (Nick: "for example 64 KB per design").
  // A team's turns (src/harness/team.ts): keepalive, how long a wait is held, the largest design source, the longest note
  // for spectators (`orewar wait --note`), and how long its debrief after the match may last.
  team: { keepaliveMs: 5 * 60_000, keepaliveMinMs: 60_000, keepaliveMaxMs: 30 * 60_000, holdMs: 25_000, sourceBytes: 64 * 1024, noteChars: 1_000, debriefMs: 10 * 60_000 },
  // one run_test call: the test program's own steps, simulated ticks, units placed, and steps by all its units together
  test: { steps: 2_000_000, ticks: 2000, units: 24, botSteps: 20_000_000 },
  image: { cell: 10 },    // pixels per map cell in the agent's map image
  // A finished match's interest score, tagline and story (src/commentary/interest.ts): one call to a cheap model, about 2-5K
  // tokens in (~$0.005 with Haiku). Room for its reasoning: with 300 output tokens it thought and never answered.
  // maxTokens covers Haiku's thinking too: at 2000 it sometimes ran out before answering (2026-12-17).
  interest: { model: 'anthropic/claude-haiku-5.5', maxTokens: 8000, perSide: 30, chars: 260 },
  // The commentator: one session over one replay. A commentator config may override the first five.
  commentary: {
    toolCalls: 200,          // tool calls in the whole session
    outputTokens: 150_000,   // output tokens in the whole session, reasoning included
    maxUsd: 15,              // stop once the session has cost this much; only where the model's price is known
    contextTokens: 150_000,  // conversation size at which the oldest rounds are dropped
    maxTokensPerCall: 8_000,
    roundToolCalls: 10,      // the session is cut into rounds of about this many tool calls; old rounds are what gets dropped
    failedRounds: 2,         // rounds lost in a row to a failed model call or an empty reply before giving up
    idleRounds: 3,           // rounds in a row with no tool call before giving up
    notes: 60, shots: 40,    // the most of each one commentary may hold
    // What the prompt asks of the cut. Advice, not a rule: a short match may need less.
    cut: { shotsMin: 6, shotsMax: 20, minutesMin: 2, minutesMax: 6 },
    // The two voices of a spoken cut: a caller and an analyst. Voices are ElevenLabs premade voices (Liam, Charlotte).
    cast: [
      { name: 'Jax Calder', role: 'play-by-play: says what is happening, with energy', colour: '#ffd23f', voice: 'TX3LPaxmHKxFdv7VOQHJ' },
      { name: 'Ada Voss', role: 'analyst: explains why, from the programs and the agents\' reasoning; dry', colour: '#7fd1ff', voice: 'XB0fDUnXU5powFXDhCwa' },
    ],
  },
  // looks: whether saving one returns a picture (to models that take images). Off to measure a model's first attempt.
  look: { preview: true },
};
export type Budgets = Pick<typeof HARNESS, 'toolCallsPerWake' | 'outputTokensPerWake' | 'maxTokensPerCall' | 'contextTokens'>;
/** What one commentary may use. */
export type CommentaryBudgets = Pick<typeof HARNESS.commentary, 'toolCalls' | 'outputTokens' | 'maxUsd' | 'contextTokens' | 'maxTokensPerCall'>;
