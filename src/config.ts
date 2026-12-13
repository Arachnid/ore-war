// Every tunable number in the game lives here.
export const RULES = {
  wakeInterval: 100,
  tickCap: 4000,
  // The collapse: from tick `start` on, each base loses one hit point at even intervals, lossPct% of a full base's hit
  // points by the cap, except the base of the one faction with more bots than any other within `radius` cells of the
  // middle of the map. A match that ends by `start` has none, and lossPct: 0 turns it off. See collapseOf below.
  collapse: { start: 2400, lossPct: 80, radius: 4 },
  channels: 8,
  mixThresholdPct: 50, // signals at least this % as loud as the loudest are XORed together
  touchBytes: 256,
  blueprintMax: 16,        // bot designs a base can hold for its own program to build from
  baseQueueMax: 8,         // a base program's build() is refused while the factory queue is this long
  programBytes: 65536,
  // base hp, tuned against the rush example on faultline (scripts/outcomes.ts ... rush:foreman, 16 games of 6000 ticks): at 400
  // the rush destroyed the foreman's base in 15, at a median tick of 477; at 600 in 13, median 1922; at 800 in 7; at 1000 in 2.
  base: { hp: 600, sight: 7, radioRange: 40, steps: 20000, startOre: 400, startFuel: 1200 },
  mineRate: 8,
  fuelRegen: 25, // fuel a fuel well refills per 100 ticks, when its map does not say
  scrapPct: 50,
  buildRate: 4, // ore of cost built per tick
  stepsPerFuel: 16000,
  dryStepsPct: 25,
  fuelEnergy: 100, // watt-ticks of energy in one unit of fuel: a part drawing 100 W burns one fuel a tick
  capacitor: 600,  // watt-ticks a solar bot's capacitor holds. Solar power goes there and nowhere else: never into a tank
  fuelPerMove: 1,
  towSlowdown: 2,
  txCostDivisor: 48, // fuel = ceil(power^2 / divisor), minimum 1
  pathDirCost: 60,
  pathDetour: 2, // extra steps pathDir will take to go round a unit beside the bot rather than wait for it
  reflashTicks: 10,
  flashTicks: 20, // ticks in a row a bot must spend beside another to overwrite its program
  flashFuel: 1,   // fuel per tick of flashing
  runawaySteps: 20_000_000, // steps one call into a program may spend, library code included, before it is stopped for good
  memKeyframe: 500,
  hashInterval: 100,
};
export type Rules = typeof RULES;

/** When the collapse starts and how often a base loses a hit point; null when it is off. The interval is rounded up, so
 *  the loss never passes lossPct% of a full base. */
export function collapseOf(R: Rules): { start: number; every: number; total: number } | null {
  const total = Math.floor(R.base.hp * R.collapse.lossPct / 100);
  const start = R.collapse.start;
  if (total <= 0 || start >= R.tickCap) return null;
  const every = Math.max(1, Math.ceil((R.tickCap - start) / total));
  return { start, every, total: Math.ceil((R.tickCap - start) / every) };
}

export interface Parts {
  drive: number; tank: number; solar: number; armour: number; weapon: number;
  cargo: number; hitch: number; antenna: number; sensor: number; cpu: number;
}

// Index = level. `min` is the lowest level allowed.
export const PARTS = {
  drive: { min: 1, cost: [0, 10, 25, 45], moveEvery: [0, 3, 2, 1] },
  tank: { min: 1, cost: [0, 5, 15, 30], capacity: [0, 60, 150, 300] },
  solar: { min: 0, cost: [0, 40], watts: [0, 20] },
  // armour: levels 1 to 3 are tuned to be worth about the same on a fighter at equal ore (scripts/part-duel.ts); level 0 is for bots not meant to fight
  armour: { min: 0, cost: [0, 30, 55, 85], hp: [20, 40, 50, 60] },
  // weapon: the two levels hit alike; level 2 buys reach. Level 1 is even with it at equal ore in a small fight, level 2 wins when bots are massed (scripts/part-duel.ts)
  weapon: { min: 0, cost: [0, 25, 60], range: [0, 2, 3], damage: [0, 5, 5], fuel: [0, 2, 3] },
  cargo: { min: 0, cost: [0, 10, 25, 45], capacity: [0, 30, 80, 160] },
  hitch: { min: 0, cost: [0, 5] }, // cheap: a wreck is rarely on a bot's way, so the hitch has to cost little to be carried on the chance
  antenna: { min: 0, cost: [0, 10, 25, 45], range: [0, 12, 24, 40] },
  sensor: { min: 1, cost: [0, 5, 15, 30], radius: [0, 3, 5, 7] },
  // cpu: two levels. A third (45 ore, 20000 steps) was dropped: the examples fit in 2000 steps and nothing needed more than 6000
  cpu: { min: 1, cost: [0, 5, 20], steps: [0, 2000, 6000] },
} as const;

export const PART_NAMES = Object.keys(PARTS) as (keyof Parts)[];

export function validateParts(p: Parts): string | null {
  if (!p || typeof p !== 'object') return 'parts must be an object';
  for (const name of PART_NAMES) {
    const v = (p as any)[name];
    const def = PARTS[name];
    const max = def.cost.length - 1;
    if (!Number.isInteger(v)) return `parts.${name} is required and must be an integer ${def.min}..${max}`;
    if (v < def.min || v > max) return `parts.${name} must be ${def.min}..${max}, got ${v}`;
  }
  for (const k of Object.keys(p)) if (!(k in PARTS)) return `unknown part "${k}"`;
  return null;
}

export function designCost(p: Parts): number {
  let c = 0;
  for (const name of PART_NAMES) c += PARTS[name].cost[p[name]];
  return c;
}

export interface Stats {
  moveEvery: number; tank: number; /** watts from the panel; 0 with none */ solar: number; hp: number;
  weaponRange: number; weaponDamage: number; weaponFuel: number;
  cargo: number; hitch: boolean; txRange: number; sight: number; steps: number;
}

export function designStats(p: Parts): Stats {
  return {
    moveEvery: PARTS.drive.moveEvery[p.drive],
    tank: PARTS.tank.capacity[p.tank],
    solar: PARTS.solar.watts[p.solar],
    hp: PARTS.armour.hp[p.armour],
    weaponRange: PARTS.weapon.range[p.weapon],
    weaponDamage: PARTS.weapon.damage[p.weapon],
    weaponFuel: PARTS.weapon.fuel[p.weapon],
    cargo: PARTS.cargo.capacity[p.cargo],
    hitch: p.hitch > 0,
    txRange: PARTS.antenna.range[p.antenna],
    sight: PARTS.sensor.radius[p.sensor],
    steps: PARTS.cpu.steps[p.cpu],
  };
}

export function txFuelCost(power: number, rules: Rules = RULES): number {
  return Math.max(1, Math.ceil((power * power) / rules.txCostDivisor));
}

/** The most a part can draw, in watts, at each level: a drive stepping as often as it can, a cpu using every step,
 *  a weapon firing every tick. One fuel is `fuelEnergy` watt-ticks. */
export function peakWatts(rules: Rules = RULES): { drive: number[]; cpu: number[]; weapon: number[] } {
  const w = (fuel: number) => Math.round(fuel * rules.fuelEnergy * 10) / 10;
  return {
    drive: PARTS.drive.moveEvery.map((n) => (n ? w(rules.fuelPerMove / n) : 0)),
    cpu: PARTS.cpu.steps.map((n) => w(n / rules.stepsPerFuel)),
    weapon: PARTS.weapon.fuel.map((n) => w(n)),
  };
}

// Budgets and limits for the agent harness. A match config may override the per-wake and context numbers.
export const HARNESS = {
  attempts: 3,            // tries per model call before the wake-up is skipped
  retryDelayMs: 1000,
  timeoutMs: 300_000,
  toolCallsPerWake: 12,
  outputTokensPerWake: 12_000,
  maxTokensPerCall: 6_000,
  contextTokens: 150_000, // per-match context limit
  contextWarnPct: 80,
  notesChars: 8_000,
  dmChars: 2_000,
  buildCountMax: 10,
  radioLogLines: 200,
  memReadBytes: 1_024,
  toolResultChars: 6_000,
  mapInReportChars: 1_500, // a known map no bigger than this is shown in every report; a bigger one is read with read_map
  sightingsInReport: 10, // first sightings of enemy bots listed one by one in a report; the rest are counted (enemy bases are always listed)
  logsInReport: 40, // log lines of the base and linked bots shown in a report: the newest, the rest counted
  sourceChars: 40_000,
  maxDesigns: 24,
  compileTimeoutMs: 20_000, // a program whose compile takes longer is rejected
  compilerStartMs: 180_000, // how long the compiler itself may take to load, before any compile is timed (30 s on half a vCPU)
  compileMemoryMb: 1024,
  contextKeepPct: 50,     // after dropping old turns, keep about this much of the limit
  // simulate_match in prep: full practice matches with nobody awake. runs is per prep session.
  // A practice match is as long as the matches the config plays (its tickCap) unless the agent asks for another length;
  // defaultTicks is the length when the config sets no cap.
  // updateEvery: the intervals its turn updates are kept at, in wake intervals, shortest first; recordChars: the room
  // the updates get in the tool's answer (the shortest interval that fits is shown).
  simulate: { runs: 12, defaultTicks: 6000, maxTicks: 9000, samples: 6, logLines: 12, updateEvery: [1, 2, 4, 8, 16], recordChars: 60_000 },
  // the single wake-up of a one-shot match: everything the agent will ever do in it
  oneShot: { toolCalls: 40, outputTokens: 60_000 },
  prep: { toolCalls: 40, outputTokens: 60_000, contextTokens: 150_000 },
  // one run_test call: the test program's own steps, simulated ticks, units placed, and steps by all its units together
  test: { steps: 2_000_000, ticks: 2000, units: 24, botSteps: 20_000_000 },
  image: { cell: 10 },    // pixels per map cell in the agent's map image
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
  },
  // looks: whether saving one returns a picture (to models that take images). Off to measure a model's first attempt.
  look: { preview: true },
};
export type Budgets = Pick<typeof HARNESS, 'toolCallsPerWake' | 'outputTokensPerWake' | 'maxTokensPerCall' | 'contextTokens'>;
/** What one commentary may use. */
export type CommentaryBudgets = Pick<typeof HARNESS.commentary, 'toolCalls' | 'outputTokens' | 'maxUsd' | 'contextTokens' | 'maxTokensPerCall'>;
