# Bot Arena proof of concept: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A runnable proof of concept of M1: prep, match and series from a config file, a replay file, `verify`, and a sprite-based viewer.

**Architecture:** One TypeScript package. A pure deterministic simulator (`src/sim`) runs bot programs through a narrow engine interface (`src/bot`). A harness (`src/harness`) drives model endpoints with tools and turns their choices into simulator commands. Everything that happens is written to a replay (`src/replay`), which the viewer (`viewer/`, Vite + PixiJS) plays and `verify` re-runs.

**Tech stack:** Node 22, TypeScript, vitest, AssemblyScript 0.28 (`--runtime minimal`), fflate (gzip, Node and browser), pngjs (agent map image), PixiJS 8, Vite, Playwright (viewer smoke test, pre-installed).

**Spec:** `docs/superpowers/specs/2026-12-12-bot-arena-design.md`

## Global constraints

- Simulator: integer arithmetic, fixed processing order (ascending unit id), seeded randomness only. No `Date`, no `Math.random`.
- Model-written code runs only inside metered WASM. Never `eval`, never on the host.
- Bot memory: one 64 KB page (`--initialMemory 1 --maximumMemory 1`). Program size cap 64 KB.
- Radio: 8 channels, one 32-bit word per transmitter per tick, delivered next tick. Bots listen on one channel; bases hear all. No sender identity. Mixing: signals at least 50% as loud as the loudest at that receiver are XORed.
- Sight gives faction and an opaque unique id. Radio never does.
- The original owner is never told what became of a wreck.
- Maps come from files only. Fairness through series: N factions, N matches, cyclic rotation of starting sites.
- Agents carry only their prep file between matches.
- API keys come from environment variables and are never written to a replay.
- Every number lives in `src/config.ts`.

## Proof-of-concept cuts (differences from the spec, to be reported to the owner)

- Only wrecks can be towed, not dry bots.
- Move conflicts resolve in unit-id order instead of all at once.
- "Enemies first sighted" was left out of the agent's event log at first; it has since been added (a `sighted` faction event, shown in the wake-up report).
- Bots get a host path-finding helper (`pathDir`) at a fixed step charge. Path-finding inside a 64 KB, few-thousand-step budget would otherwise dominate every design.
- Step metering charges per function entry and per loop iteration, by the static instruction count of that region. Library code is charged but never interrupted mid-call; user code is cut off at the next function entry or loop iteration once the budget is spent.
- Reflashing wipes the bot's memory.
- Viewer is truth view only, placeholder sprites generated in code.

## Review focus

1. A bot program that loops forever, traps, or allocates past 64 KB: that bot's tick ends, the match continues, the bot runs again next tick. (Task 2)
2. A design whose source uses an unsupported import or lacks `tick`: save is rejected with a message the agent can act on. (Task 2)
3. A model that sends malformed tool arguments, calls an unknown tool, or never ends its turn: it gets an error result; the budget ends the turn; the match continues. (Task 7)
4. A model endpoint that errors or times out: retried, then that wake-up is skipped and recorded. (Task 7)
5. A map file with too few starting sites, sites on walls, or out-of-bounds deposits: rejected with a clear error before the match starts. (Task 1)

---

## File structure

```
package.json  tsconfig.json  vitest.config.ts
maps/ridge-four.json            four-site 48x48 map
src/config.ts                   RULES, PARTS, cost and stat helpers
src/sim/types.ts                State, Unit, Base, Wreck, Deposit, Command, TickRecord
src/sim/map.ts                  loadMap(json) with validation
src/sim/rng.ts                  seeded PRNG
src/sim/geometry.ts             dist2, lineOfSight, bearing16, pathDir
src/sim/radio.ts                deliver(transmissions, receivers) -> per-receiver messages
src/sim/vision.ts               visibleTo(state, viewer), linkedUnits(state, faction)
src/sim/sim.ts                  Match class: create, registerDesign, apply(commands), tick, ranking
src/sim/hash.ts                 stateHash(match)
src/bot/prelude.ts              AssemblyScript declarations of the host API + API reference text
src/bot/compile.ts              compileProgram(source) -> {wasm} | {errors}
src/bot/meter.ts                instrument(wasm) -> wasm with meter calls
src/bot/runtime.ts              BotInstance: runTick(budget), memory(), HostCalls interface
src/bench/testbench.ts          runTest(source, designs) -> {passed, failures, log}
src/replay/format.ts            line types, REPLAY_VERSION
src/replay/writer.ts            ReplayWriter (gz JSONL)
src/replay/reader.ts            parseReplay(bytes) (Node and browser)
src/replay/verify.ts            verifyReplay(replay) -> {ok, firstMismatchTick?}
src/harness/adapters/types.ts   ModelAdapter, Msg, Block, ToolDef
src/harness/adapters/openai.ts  OpenAI-compatible chat completions
src/harness/adapters/anthropic.ts  Anthropic Messages
src/harness/library.ts          design library, prep file load and save
src/harness/tools.ts            tool definitions and executor
src/harness/observe.ts          observation table and PNG
src/harness/prompt.ts           system prompts
src/harness/examples.ts         example designs: miner, relay, raider, base program
src/harness/agent.ts            LlmAgent: turn loop, budgets, context trimming
src/harness/scripted.ts         ScriptedAgent: fixed policy, no model
src/harness/prep.ts             runPrep
src/harness/match.ts            runMatch, runSeries
src/cli.ts                      prep | run | view | verify
viewer/index.html  viewer/src/{main,controller,scene,sprites,ui}.ts
tests/*.test.ts
```

## Key interfaces

```ts
// src/bot/runtime.ts
export interface HostCalls { [name: string]: (...args: number[]) => number | void }
export class BotInstance {
  constructor(wasm: Uint8Array, host: (inst: BotInstance) => HostCalls);
  runTick(budget: number): { steps: number; trap?: string };
  memory(): Uint8Array;                 // live view, 65536 bytes
  readString(ptr: number): string;      // AssemblyScript string
}
// src/bot/compile.ts
export function compileProgram(source: string): Promise<{ ok: true; wasm: Uint8Array } | { ok: false; errors: string }>;

// src/sim/sim.ts
export class Match {
  constructor(opts: { map: MapFile; seed: number; factions: { name: string; site: number }[]; rules?: Partial<Rules> });
  registerDesign(d: Design): number;                      // returns designId
  apply(commands: Command[]): CommandResult[];
  tick(): TickRecord;                                     // advances one tick
  readonly state: State;
  memoryOf(unitId: number): Uint8Array | undefined;
  ranking(): number[];                                    // faction indices, best first
  finished(): boolean;
}
export type Command =
  | { t: 'build'; faction: number; designId: number; initData: number[] }
  | { t: 'cancel'; faction: number; index: number }
  | { t: 'baseProgram'; faction: number; designId: number }
  | { t: 'reflash'; faction: number; unitId: number; designId: number };

// src/harness/adapters/types.ts
export type Block =
  | { type: 'text'; text: string } | { type: 'image'; pngBase64: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; id: string; text: string; isError?: boolean };
export interface Msg { role: 'user' | 'assistant'; content: Block[] }
export interface ModelAdapter {
  complete(req: { system: string; messages: Msg[]; tools: ToolDef[]; maxTokens: number }):
    Promise<{ content: Block[]; usage: { input: number; output: number } }>;
}
export interface Agent {                                   // LlmAgent and ScriptedAgent
  wake(obs: Observation, tools: ToolExecutor): Promise<WakeRecord>;
}
```

---

### Task 1: Scaffold, rules and map loader

**Files:** `package.json`, `tsconfig.json`, `vitest.config.ts`, `src/config.ts`, `src/sim/types.ts`, `src/sim/map.ts`, `src/sim/rng.ts`, `src/sim/geometry.ts`, `maps/ridge-four.json`, `tests/map.test.ts`, `tests/geometry.test.ts`

- [ ] Tests: `loadMap` accepts `ridge-four.json`; rejects fewer sites than factions, a site on a wall, a deposit out of bounds, each with a message naming the problem. `lineOfSight` is blocked by a wall cell. `bearing16(0,-1)` is 0 (north), `(1,0)` is 4, `(0,1)` is 8, `(-1,0)` is 12. `pathDir` routes around a wall and returns -1 when sealed off.
- [ ] Implement. `designCost(parts)` and `designStats(parts)` in `config.ts`.
- [ ] Commit.

### Task 2: Bot toolchain

**Files:** `src/bot/prelude.ts`, `src/bot/compile.ts`, `src/bot/meter.ts`, `src/bot/runtime.ts`, `tests/bot.test.ts`

- [ ] Tests: a program calling `move(1)` reaches the host with 1. Globals persist across ticks. `while(true){}` returns `trap: 'budget'` with steps ≥ budget, and the next `runTick` works. A program allocating in a loop survives 1000 ticks (collection runs after each tick). A program that allocates 100 KB traps, and the next tick still runs. Source without `tick` is rejected. Source using `Math.random` or `Date.now` is rejected, the message naming the import. Compile errors carry the agent's own line numbers. Same program and inputs give the same step count twice.
- [ ] `compile.ts`: prelude on one line ahead of the source; `asc --runtime minimal --exportRuntime -O1 --debug --initialMemory 1 --maximumMemory 1`; then `instrument`; then check exports and imports against the host API list; then size cap.
- [ ] `meter.ts`: parse the binary; find the function index of `env.__meter` and `env.__meterSoft`; read the name section; for each function body insert `i32.const <count>; call <meter>` at entry and at each `loop` start. Functions named `~lib/...` or `~...` use the soft meter. Unknown opcode: throw, which rejects the design.
- [ ] `runtime.ts`: `__meter(n)` adds `max(n,1)` and throws `BudgetExceeded` once over; `__meterSoft` only adds. `runTick` catches, calls `__collect()` when not trapped mid-allocation (guarded with try), returns steps.
- [ ] Commit.

### Task 3: Simulator core

**Files:** `src/sim/sim.ts`, `tests/sim-core.test.ts`

Uses small inline maps and hand-written AssemblyScript programs compiled in the test.

- [ ] Tests: a build command spends ore, takes build time, and a bot appears next to the base with a full tank. A bot moves at its drive speed and is blocked by walls, deposits and units. Mining fills cargo and drains the deposit; unloading when docked credits the base. Moving, shooting, transmitting and thinking burn fuel; a dry bot cannot move; solar trickles. Weapons need range and line of sight; a bot at zero hit points becomes a wreck in the same tick and its program never runs again. A wreck towed to a base is consumed: that faction gets scrap ore and a capture with the source and memory; the original owner's state and records contain nothing about it. Touch packets arrive next tick with sender id and faction, capped at 256 bytes. A base at zero is eliminated and its bots keep running. `ranking()` at the cap orders by base hit points then asset value. Ids are unique and not sequential.
- [ ] Implement `Match`. Tick order per the spec section 8.
- [ ] Commit.

### Task 4: Radio, sight and links

**Files:** `src/sim/radio.ts`, `src/sim/vision.ts`, wire into `sim.ts`, `tests/radio.test.ts`, `tests/vision.test.ts`

- [ ] Radio tests: a word sent at power p reaches receivers within p cells next tick and no further. A bot tuned to channel 3 does not get a word on channel 2; a base gets both. Two signals where the weaker is at least half the louder's amplitude: receiver gets `a ^ b`. Weaker below half: receiver gets the louder word only. Three signals: XOR of those over the threshold. Bearing and strength are the loudest's. The sender does not hear itself. Fuel cost rises with power.
- [ ] Vision tests: sight radius and walls limit what a bot's scan returns; scan entries carry faction and id. A chain base → A → B is linked when each hop is within both antennas' range; remove A and B is unlinked with its last-linked tick and position kept.
- [ ] Commit.

### Task 5: Test bench

**Files:** `src/bench/testbench.ts`, `tests/testbench.test.ts`

- [ ] Tests: a test program that spawns a design, steps 10 ticks and asserts on its position passes. A failing `check` reports its message. An injected radio word is received by a tuned bot. A test that loops forever is cut off and reported. Bot log lines appear in the output.
- [ ] Test API (host functions for the test program): `world(w,h)`, `wall(x,y)`, `deposit(x,y,kind,amount)`, `base(faction,x,y)`, `spawn(designName,faction,x,y)`, `setInit(unit, ptr, len)`, `inject(channel,word,x,y,power)`, `step(n)`, `unitX/Y/Hp/Fuel/CargoOre/CargoFuel(unit)`, `alive(unit)`, `sentCount(unit)`, `sentWord(unit,i)`, `sentChannel(unit,i)`, `check(cond,msg)`, `print(msg)`.
- [ ] Commit.

### Task 6: Replay and verify

**Files:** `src/replay/format.ts`, `writer.ts`, `reader.ts`, `verify.ts`, `src/sim/hash.ts`, `tests/replay.test.ts`

- [ ] Tests: write then parse round-trips every line type. A short scripted match verifies. Changing one recorded command makes verify fail and name the first mismatching tick. No line contains the configured key value.
- [ ] Line kinds: `header`, `design`, `wake`, `tick`, `mem` (every 500 ticks and at death), `hash` (every 100 ticks), `end`.
- [ ] Commit.

### Task 7: Harness

**Files:** everything under `src/harness/`, `tests/harness.test.ts`, `tests/adapters.test.ts`

- [ ] Adapter tests against a local mock HTTP server: each adapter sends system, tools, images and tool results in its provider's shape and parses tool calls back into `Block`s. A 500 then a 200 succeeds on retry; three failures throw.
- [ ] Agent tests with a fake `ModelAdapter`: unknown tool and malformed arguments produce error results and the turn continues; the tool-call budget ends the turn; a thrown adapter error yields a skipped wake-up record; over the context limit the oldest turns are dropped and the notes remain in the next observation.
- [ ] Tool tests: `save_design` returns compile errors or cost; `queue_build` rejects unknown designs; `read_memory` works only for docked own bots and the base; `read_capture` returns source and memory; `send_dm` arrives in the recipient's next observation.
- [ ] Observation tests: unlinked own units appear with last-known position only; enemy units appear only when seen by the base or a linked unit; remembered deposits keep their last-seen amount; the PNG decodes at the expected size.
- [ ] Prep and series tests with scripted agents: prep writes a file that a match loads; a four-faction series gives each faction each site exactly once.
- [ ] Commit.

### Task 8: Command line

**Files:** `src/cli.ts`, `examples/series.json`, `README.md`, `tests/cli.test.ts`

- [ ] Test: `run examples/scripted.json` writes a replay that `verify` accepts.
- [ ] Commit.

### Task 9: Viewer

**Files:** `viewer/*`, `tests/viewer.spec.ts`

- [ ] `controller.ts`: `goTo(tick)`, `play()`, `pause()`, `setSpeed(x)`, `setCamera(x,y,zoom)`, `select(unitId)`, `onChange(cb)`. The UI uses only this.
- [ ] Browser test: load a sample replay, wait for the canvas, scrub to the middle, click a unit, expect the panel to show its design name; screenshot.
- [ ] Commit.

### Task 10: End to end

- [ ] Run a scripted four-faction series; verify every replay; open one in the viewer and look at screenshots at several ticks.
- [ ] Record what was and was not exercised (live model endpoints in particular).
