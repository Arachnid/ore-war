# Voxel Looks (engine-independent part) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Agents can give their bot designs and base a voxel look, get a picture back, and have it carried in prep files and replays, before any viewer draws it.

**Architecture:** A pure module `src/look/` owns the format: types, a repairing reader that turns any input into a valid model, default looks from parts, and a software rasteriser to PNG. The harness stores looks beside designs in the `Library`, exposes them through `save_design`, `set_look` and `set_livery`, and writes them into prep files and replay lines. Looks never enter the simulator.

**Tech Stack:** TypeScript, vitest, pngjs (already a dependency, used by `src/harness/observe.ts`).

**Spec:** `docs/superpowers/specs/2026-12-13-voxel-graphics-design.md` (sections 4 to 7 and steps 1 to 6 of section 10). Steps 7 to 9 (the viewer) wait for the owner's engine decision and are not in this plan.

## Global Constraints

- One task is one pull request, merged on green CI. This thread has one branch, so tasks go up one at a time.
- Coverage thresholds in `vitest.config.ts` (lines 95, statements 95, functions 90, branches 85) must hold; never lower one.
- Looks are cosmetic: nothing in `src/sim/` changes, state hashes do not change, `tests/determinism.test.ts`, `tests/replay.test.ts` and `tests/resim.test.ts` pass unmodified.
- A look is never a reason for a tool call to fail. Any input yields a valid model plus warnings.
- Hull: 16 rows of 8 characters (left half), heights 0..6. Turret: 6..12 rows of 4 characters, heights 0..3. Base: 24 rows of 12 characters, heights 0..8, no turret.
- Role letters: `. P S A T D L W G O B`. Team colour needs at least 4 `T` cells after mirroring on every hull and base.
- Team colours are `FACTION_COLOURS` in `src/palette.ts`, by faction number.
- Reference map size for previews: 48 pixels per cell.
- Record anything decided along the way in `docs/decisions.md`.

## Review Focus

- A look that is not an object at all (a string, a number, an array, `null` nested where a grid should be): the design saves with the default look and one warning.
- Rows containing multi-byte characters or digits in the colour grid: treated as unknown letters, no exception, no misaligned columns.
- A prep file written before looks existed: loads unchanged, designs get default looks, and writing it back adds no look fields for untouched designs.
- A replay recorded before looks existed: reads, verifies and re-simulates exactly as before.
- A model adapter without vision: tool results carry the warnings as text and no image, and nothing else changes.

---

### Task 1: Look format, repair and defaults

**Files:**
- Create: `src/look/types.ts`, `src/look/repair.ts`, `src/look/defaults.ts`
- Test: `tests/look-repair.test.ts`, `tests/look-defaults.test.ts`

**Interfaces:**
- Produces, from `src/look/types.ts`:
  - `type Role = 'P'|'S'|'A'|'T'|'D'|'L'|'W'|'G'|'O'|'B'`
  - `interface Grid { colour: string[]; height: string[] }` (left half, as written)
  - `interface Turret extends Grid { pivot_row: number; mount_row: number }`
  - `interface Look extends Grid { turret?: Turret }` (a repaired, valid look; this is what is stored)
  - `interface Livery { primary: string; accent: string }`
  - `const LOOK = { hull: { rows: 16, half: 8, maxH: 6 }, turret: { minRows: 6, maxRows: 12, half: 4, maxH: 3 }, base: { rows: 24, half: 12, maxH: 8 }, teamCells: 4 }`
  - `const DEFAULT_LIVERY: Livery`
- Produces, from `src/look/repair.ts`:
  - `repairLook(input: unknown, kind: 'bot' | 'base', armed: boolean): { look: Look | null; warnings: string[] }` (`look: null` means "use the default"; returned when input is absent, not an object, or empty after repair)
  - `repairLivery(input: unknown, current: Livery): { livery: Livery; warnings: string[] }`
- Produces, from `src/look/defaults.ts`:
  - `defaultLook(parts: Parts | null): Look` (`null` parts means a base)
  - `defaultTurret(): Turret`

- [ ] **Step 1: Write failing tests in `tests/look-repair.test.ts`.** One test per rule of spec section 6, with these assertions:
  - a valid 16 by 8 look with 4+ `T` cells returns equal grids and `warnings: []`;
  - short rows are padded with `.`/`0`, long rows cut, missing rows empty, extra rows dropped, each with one warning naming the count;
  - unknown letter becomes `P`; height `9` becomes `6` (hull), `3` max in a turret, `8` max in a base;
  - coloured cell with height `0` becomes height `1`; `.` with height `3` becomes `0`;
  - no `T` cells: every `A` becomes `T`; with no `A` either, the highest cells become `T` until the mirrored count is at least 4;
  - `armed: true` with no turret returns `look.turret` deep-equal to `defaultTurret()`; `armed: false` with a turret drops it with a warning;
  - `pivot_row: 99` clamps to the last turret row; `mount_row: -3` clamps to 0;
  - `repairLook('nope', 'bot', false)`, `repairLook(42, ...)`, `repairLook([], ...)`, `repairLook({ colour: null, height: 7 }, ...)` and an all-empty grid each return `look: null` and exactly one warning;
  - `repairLook(undefined, ...)` returns `look: null` and no warning;
  - a colour row `"PP日本PPPP"` and one of digits `"12345678"` do not throw and yield 8 cells;
  - `repairLivery({ primary: 'red', accent: '#12' }, cur)` keeps `cur` values with two warnings; `{ primary: '#000000' }` is lightened to pass the visibility floor (relative luminance at least 0.08) with a warning; `{ accent: '#00ff88' }` alone keeps the current primary.
  - Property test (200 random inputs built from random strings, numbers, nested arrays and objects, seeded): `repairLook` never throws, and when `look` is non-null it satisfies a local `isValid(look, kind)` checker (row counts, row lengths, letters, height ranges, colour/height agreement, at least 4 mirrored `T`).
- [ ] **Step 2: Run `npx vitest run tests/look-repair.test.ts`; expect failures for missing module.**
- [ ] **Step 3: Implement `src/look/types.ts` and `src/look/repair.ts`.** Iterate rows by code point (`[...row]`), not by UTF-16 unit. Warnings are short sentences an agent can act on, at most 6 per call, then "and N more".
- [ ] **Step 4: Write failing tests in `tests/look-defaults.test.ts`:** for parts with a weapon, with cargo, and with neither (the three classes of `viewer/src/sprites.ts` `classOf`), and for `null` (base), `defaultLook` returns a look that passes `repairLook(look, kind, armed)` with no warnings and unchanged; the three bot classes differ from each other; an armed default has a turret.
- [ ] **Step 5: Implement `src/look/defaults.ts`** with hand-written grids for gun, hauler, light and base.
- [ ] **Step 6: Run both test files, `npm run typecheck`, `npm run coverage`; all pass.**
- [ ] **Step 7: Commit, push, open the pull request.**

### Task 2: Rasteriser

**Files:**
- Create: `src/look/model.ts`, `src/look/raster.ts`
- Test: `tests/look-raster.test.ts`, fixtures in `tests/fixtures/looks/`

**Interfaces:**
- Consumes: `Look`, `Livery`, `LOOK` from Task 1.
- Produces, from `src/look/model.ts`:
  - `interface Model { w: number; d: number; h: number; cell(x: number, y: number): { role: Role; height: number } | null }` (full width, mirrored)
  - `buildModel(grid: Grid): Model`
  - `roleColour(role: Role, livery: Livery, team: number): number` (0xRRGGBB; `team` is a colour)
- Produces, from `src/look/raster.ts`:
  - `interface Sprite { width: number; height: number; rgba: Uint8Array }`
  - `drawLook(look: Look, livery: Livery, team: number, opts: { cell: number; heading: number; turret?: number }): Sprite` (tilted view with fixed light from the left, shaded sides, transparent background; `cell` is pixels per map cell, `heading` and `turret` in radians)
  - `previewPng(look: Look, livery: Livery, team: number, kind: 'bot' | 'base'): Uint8Array` (one PNG on the viewer's ground colour: a close-up at 4 times reference size beside two headings at 48 pixels per cell)

- [ ] **Step 1: Write failing tests:** `buildModel` mirrors (cell `(0,y)` equals cell `(15,y)`); `roleColour('T', livery, 0x3b82f6)` is `0x3b82f6`, `'P'` is the primary, `'S'` is darker than `'P'`; `drawLook` of a single 1-high block has non-transparent pixels only near the centre and more lit pixels on the left side than the right; taller models produce taller sprites; heading `0` and `Math.PI` of an asymmetric front/back model differ; an armed look draws turret pixels above the hull top; `previewPng` output parses with pngjs and matches the stored golden file for each of four fixture looks (the three default bot looks and the default base). The golden test writes the file when the environment variable `UPDATE_GOLDEN=1` is set.
- [ ] **Step 2: Run; expect failures.**
- [ ] **Step 3: Implement.** Draw columns back to front in screen order after rotating cell centres by `heading`; each column is a top face plus visible side faces as filled quads; vertical scale 0.72 of horizontal (the tilt used in the brainstorm samples); block height on screen is 0.95 of a block's width.
- [ ] **Step 4: Run tests, generate goldens once, look at them, commit them. Typecheck and coverage pass.**
- [ ] **Step 5: Commit, push, open the pull request with the four previews in its description.**

### Task 3: Harness tools, library and rulebook

**Files:**
- Modify: `src/harness/library.ts`, `src/harness/tools.ts`, `src/harness/prompt.ts`, `src/harness/agent.ts`, `src/harness/adapters/types.ts`, `src/harness/adapters/anthropic.ts`, `src/harness/adapters/openai.ts`, `src/config.ts`
- Test: `tests/look-tools.test.ts`; extend `tests/adapters.test.ts`

**Interfaces:**
- Consumes: `repairLook`, `repairLivery`, `defaultLook`, `previewPng`, `DEFAULT_LIVERY`.
- Produces:
  - `SavedDesign` gains `look: Look | null` (`null` = default).
  - `Library` gains `livery: Livery`, `baseLook: Look | null`, `setLook(name: string, look: unknown): { ok: true; warnings: string[] } | { ok: false; error: string }` (error only for an unknown or non-bot design), `setLivery(input: unknown): { warnings: string[] }`, `lookOf(name: string): Look` (stored or default).
  - `Library.save(name, kind, parts, source, look?)`: `look === undefined` keeps the existing look; `null` clears it; anything else goes through `repairLook`. Its success result gains `warnings: string[]`.
  - `PrepFile.designs[].look?: Look`, `PrepFile.livery?: Livery`, `PrepFile.baseLook?: Look`. `version` stays 1; all three optional.
  - `ToolResult` gains `png?: Uint8Array`. Adapters attach it to the tool result as an image when `vision` is on, and drop it otherwise.
  - `HARNESS.look = { preview: true }` in `src/config.ts`.
  - Tools: `save_design` gains optional `look`; new `set_look({ design, look })`; new `set_livery({ primary?, accent?, base? })`.

- [ ] **Step 1: Write failing tests in `tests/look-tools.test.ts`:**
  - `save_design` with a valid look stores it, result text ends without warnings and carries `png`;
  - `save_design` with a broken look still saves (`isError` falsy), text lists the warnings, stored look is valid;
  - re-saving the same design without `look` keeps the look; with `look: null` clears it;
  - `set_look` on a bot design replaces only the look (source and wasm identical objects); on an unknown name or a base program returns an error;
  - `set_livery({ primary: '#aa3300' })` keeps the accent; `set_livery({ base: <24-row look> })` stores `baseLook`; called in a match its text says the change applies from the next match;
  - `toFile` then `fromFile` round-trips looks, livery and base look; a prep file with none of the three loads, and `toFile` of it has no `look`, `livery` or `baseLook` keys;
  - a prep file whose stored look is malformed loads with the repaired look rather than throwing;
  - the rulebook text from `src/harness/prompt.ts` contains the role letters table and the sentence that looks are optional and cosmetic, in prep, match and one-shot modes.
- [ ] **Step 2: Extend `tests/adapters.test.ts`:** a tool result with `png` becomes an image block inside the tool result for the Anthropic adapter and a following user image part for the OpenAI-compatible adapter when vision is on, and is absent when off.
- [ ] **Step 3: Run; expect failures.**
- [ ] **Step 4: Implement.** The rulebook section reuses the wording of `docs/graphics-trial/voxel-brief.md` (known to work), cut to the format, the roles, the team-colour rule, the turret rule and the dull syntax example, and says the look is optional and changes nothing in play.
- [ ] **Step 5: Run the whole suite, typecheck, coverage.**
- [ ] **Step 6: Add a decisions entry (what the tools are, that a look-less re-save keeps the look), commit, push, pull request.**

### Task 4: Replay carriage

**Files:**
- Modify: `src/replay/format.ts`, `src/replay/record.ts`, `src/replay/reader.ts`, `src/harness/match.ts`, `src/harness/tools.ts`, `src/harness/simulate.ts`, `viewer/src/model.ts`
- Test: `tests/look-replay.test.ts`

**Interfaces:**
- Consumes: `Look`, `Livery`, `Library.lookOf`, `Library.livery`, `Library.baseLook`.
- Produces:
  - `DesignLine.look?: Look` (the repaired look; absent means default).
  - `HeaderLine.factions[].livery?: Livery`, `.team?: number` (colour), `.baseLook?: Look`.
  - The recorder's design registration takes the look alongside the design; the simulator's `Design` type is not changed.
  - `ReplayModel` (viewer) exposes `lookOf(designId: number): Look` and `factionStyle(faction: number): { livery: Livery; team: number; baseLook: Look }`, filling defaults for old replays.
  - `REPLAY_VERSION` stays 2: the fields are optional and ignored by re-simulation.

- [ ] **Step 1: Write failing tests:** a scripted match whose libraries carry looks and liveries writes them on design lines and in the header; a design given a new look mid-match (via `set_look` then a build) appears as a new design line and bots built after it reference the new id; `verify` and `Resim` on that replay pass and give the same hashes as the same match recorded without looks; a fixture replay from `tests/fixtures` recorded before this change loads and `lookOf`/`factionStyle` return defaults with `team` equal to `FACTION_COLOURS[faction]`.
- [ ] **Step 2: Run; expect failures.**
- [ ] **Step 3: Implement.** Livery and base look are read from each library once, when the header is written.
- [ ] **Step 4: Whole suite, typecheck, coverage; determinism, replay and resim tests pass unmodified.**
- [ ] **Step 5: Decisions entry, commit, push, pull request.**

### Task 5: Looks for the example library

**Files:**
- Modify: `src/harness/examples.ts` (add `look` to each bot example, and export `EXAMPLE_LIVERY` and `EXAMPLE_BASE_LOOK`), `src/harness/library.ts` (`withExamples` applies them)
- Test: extend `tests/examples.test.ts`
- Create: `docs/graphics-trial/examples.png`

- [ ] **Step 1: Failing test:** every bot example has a look that `repairLook` returns unchanged with no warnings; the base look likewise; the looks are pairwise different; `Library.withExamples()` has them set.
- [ ] **Step 2: Write the looks** for miner, relay, raider and the base, by hand, in the house style of the brainstorm samples.
- [ ] **Step 3: Render `docs/graphics-trial/examples.png` with `previewPng`, look at it, fix what reads badly at 48 pixels per cell.**
- [ ] **Step 4: Suite, typecheck, coverage. Commit, push, pull request with the image.**

### Task 6: Repeatable look trial

**Files:**
- Create: `scripts/look-trial.ts`, `src/look/sheet.ts`
- Test: `tests/look-sheet.test.ts`

**Interfaces:**
- Produces: `sheetPng(fleets: { title: string; livery: Livery; team: number; units: { name: string; look: Look; warnings: number }[] }[]): Uint8Array`; CLI `npx tsx scripts/look-trial.ts --models a,b,c --out dir [--runs n]`.

- [ ] **Step 1: Failing test:** `sheetPng` of two fleets of three units parses as a PNG whose height grows with the number of fleets; with zero fleets it throws a clear error.
- [ ] **Step 2: Implement `sheetPng`** from `drawLook` (close-up row and a 48 pixels per cell strip per fleet).
- [ ] **Step 3: Implement the script.** For each model it runs one tool turn through the existing adapter with the real rulebook section and the real `save_design`, `set_look` and `set_livery` tools, asking for the six unit types of `docs/graphics-trial/voxel-brief.md` plus a base, with previews withheld (`HARNESS.look.preview` off) so the first attempt is measured; it writes the raw tool inputs, a count of warnings per unit, and the sheet. It reads the key from the environment variable the config names and prints token spend. It is not run in CI.
- [ ] **Step 4: Suite, typecheck, coverage. Commit, push, pull request.** Running it against live models spends the owner's evaluation budget, so the run itself waits for the owner's word; the sheet it produces is the sign-off gate before viewer work.
