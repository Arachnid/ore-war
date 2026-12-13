# Voxel Environment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Biomes, layered cliffs, shores and scenery for the voxel map, readability fixes, and forests as destructible walls.

**Architecture:** Biomes are viewer-only: the map file's optional `biome` travels in the replay header (`header.map` is the `MapFile`), and a new engine-free module `viewer/src/terrain.ts` turns a map plus biome into mesh data that `scene.ts` hands to three.js. Forests are a sim change: a third cell layer `forest` (hit points per cell) beside `walls` and `water`, shot with `fireAt`, recorded in the replay per tick.

**Tech Stack:** TypeScript, three.js 0.187, vitest, AssemblyScript bot prelude, Playwright for screenshots.

**Spec:** `docs/superpowers/specs/2026-12-13-voxel-environment-design.md`

## Global Constraints

- One feature per pull request, merged on green CI (owner's standing rule). Branch per PR from current master.
- Biomes: `"meadow" | "mesa" | "frost"`; a map without one is drawn as `meadow`. faultline = meadow, highlands = frost, ridge-four = mesa.
- Terrain at 4 blocks to a cell; scenery and trees at 16 blocks to a cell. Cliffs at most about 1.75 cells above the ground.
- Forest symbol `^`; 30 hit points; blocks movement, sight and shots like a mountain; felled at 0 hp at the end of the tick, open for the rest of the match.
- `terrain(x, y)` returns 5 for forest. `fireAt(x, y)`: same range, line of fire, energy, damage and `fired()` as `fire(id)`; a shot at a non-forest cell does nothing and costs nothing.
- Remembered cell state: a forest felled out of sight reads as forest until seen again. `pathDir` treats known forest as blocked.
- Old replays (no `biome`, no forest) still load and verify. Coverage thresholds in CI must hold.
- Starting palettes and generators: the spike in the project files (`ore-war/environment-design/`) and `viewer/src/env-spike.ts` on the local `env-spike` branch; copy what works, not its shortcuts.

## Review Focus

- A map with forest next to a site or deposit: the loader must still reject a site or deposit on `^` (as on `#`).
- Two bots shooting the same tree in one tick: damage adds, the cell falls once, one replay record.
- A felled tree that a faction last saw standing: its map and its bots' `terrain()` say 5 until a unit sees the cell again; `read_map` and the map image agree.
- Faction (fogged) view in the viewer: scenery and trees darken with the ground; trees show the state last seen.
- An unknown `biome` string in a map file: rejected by the loader with a message naming it (not silently drawn as meadow).

---

### Task 1: Biome terrain (PR "Biome terrain")

**Files:**
- Modify: `src/sim/types.ts` (`MapFile.biome?: Biome`; export `type Biome = 'meadow' | 'mesa' | 'frost'`, `BIOMES` list), `src/sim/map.ts` (validate), `maps/*.json` and `scripts/make-*.py` (add `biome`)
- Create: `viewer/src/terrain.ts` (engine-free), `viewer/src/biomes.ts` (palettes)
- Modify: `viewer/src/scene.ts` (`terrain()` uses `terrain.ts`; scenery mesh; clear colour and lights from the biome; fog applies to scenery)
- Test: `tests/terrain.test.ts`, `tests/map.test.ts`

**Interfaces:**
- Produces: `biomeOf(map: MapFile): BiomePalette`; `groundMesh(map: MapFile, p: BiomePalette): MeshData & { cellOf: Uint32Array }` (map cell of each vertex, for fog); `sceneryMesh(map: MapFile, p: BiomePalette, skip: (x: number, y: number) => boolean): MeshData & { cellOf: Uint32Array }`; `voxelMesh(blocks: Map<string, number>): MeshData` in `viewer/src/voxels.ts`; `FINE = 16`, `TSUB = 4`.

- [ ] Test: `loadMap` accepts each biome and no biome; rejects `"biome": "jungle"` with an error containing `jungle`.
- [ ] Test: `groundMesh` on a 8x8 map with one `#` block: the wall's top is higher than ground and at most `G + 7` blocks; every vertex's `cellOf` is the cell under it; a water cell's top is below ground.
- [ ] Test: `sceneryMesh` puts nothing on a wall, water, site or deposit cell (check by `cellOf`); is deterministic (two calls equal).
- [ ] Test: `voxelMesh` of two touching blocks has 10 faces (shared faces hidden).
- [ ] Run, see them fail; implement; run, see them pass.
- [ ] Wire into `scene.ts`; build the viewer; take screenshots of the three maps (fit and close) with `scripts/screenshot.ts`, check by eye, attach to the PR.
- [ ] `npm run typecheck && npx vitest run tests/terrain.test.ts tests/map.test.ts`; commit; PR; merge on green.

### Task 2: Readability (PR "Hidden-unit silhouettes and biome ore tints")

**Files:** Modify `viewer/src/scene.ts`, `viewer/src/biomes.ts`. Test: `tests/terrain.test.ts` (palette contrast).

- [ ] Test: for every biome, ore and crystal tints differ from the biome's ground colours by a luminance or hue distance the test fixes (contrast ratio >= 2 against each ground colour).
- [ ] Implement per-biome `ore`/`crystal` in palettes; deposits use them.
- [ ] Hidden units: draw each unit's meshes a second time with a team-colour material, `depthFunc: GreaterDepth`, opacity ~0.45, `depthWrite: false`, so only the parts behind terrain show. Ring under units gets a dark outline on meadow.
- [ ] Screenshots at a low angle behind a cliff; commit; PR; merge on green.

### Task 3: Forest rules (PR "Forests: destructible terrain")

**Files:** Modify `src/sim/types.ts` (`GameMap.forest: Uint8Array` = hp, 0 none), `src/sim/map.ts` (`^`, sites/deposits not on forest), `src/sim/sim.ts` (blocked cells, `fireAt` action, felling, vision via `notWall`, remembered state), `src/sim/vision.ts`, `src/bot/prelude.ts` (`fireAt`, terrain 5), `src/harness/observe.ts` (`^` in read_map, colour in image), `src/palette.ts` (`COLOURS.forest`), `src/harness/prompt.ts` (rulebook line), `src/replay/format.ts` (+ reader/writer: per-tick `trees: [x, y, hp][]` for changed cells; bump `REPLAY_VERSION`), `src/bench/testbench.ts` (forest helper), `src/config.ts` (`RULES.forestHp = 30`).
**Test:** `tests/forest.test.ts`, plus existing map/replay/resim tests.

**Interfaces:**
- Produces: `GameMap.forest: Uint8Array` (current hp per cell); replay tick record `trees?: [x: number, y: number, hp: number][]`; terrain code `5`; `RULES.forestHp`.

- [ ] Tests (testbench): a bot cannot move into `^`; `^` blocks sight and `fire(id)` past it; `fireAt` on a forest cell in range reduces hp by weapon damage and costs weapon energy; out of range or blocked line does nothing and costs nothing; at 0 hp the cell is open next tick and the bot can move in; two shooters same tick fell once with one replay record; `fireAt` on open ground costs nothing; a faction that saw a tree, then lost sight while it was felled, still reads 5 until it sees it again; `pathDir` routes round known forest; `read_map` shows `^`; replay round-trip and `arena verify` re-sim match with forests; a version-5/6 replay without forest still loads.
- [ ] Run, fail; implement; pass. Full suite once at the end (sim change).
- [ ] Commit; PR; merge on green.

### Task 4: Trees in the viewer (PR "Trees: biome models, shake, fall, stumps")

**Depends on:** Tasks 1 and 3. **Files:** `viewer/src/trees.ts` (engine-free models per biome: oak, pine, snowy pine, cactus, rock spire, stump and log), `viewer/src/model.ts` (forest hp per tick from replay `trees` records), `viewer/src/scene.ts`. **Test:** `tests/trees.test.ts`.

- [ ] Test: `treeModel(biome, x, y)` deterministic, fits within one cell footprint (±0.6 cell), height <= 2 cells; `ReplayModel.forestAt(tick)` gives 30 before the first hit, the logged hp after, 0 after felling.
- [ ] Implement; trees shake for a few frames when hp drops, topple and break into blocks at 0, leaving stump and log; in a faction view, trees as last seen and darkened like the ground.
- [ ] Screenshots; commit; PR; merge on green.

### Task 5: Forests on the maps (PR "Forest clumps on the three maps")

**Depends on:** Task 3. **Files:** `scripts/make-faultline.py`, `make-highlands.py`, `make-ridge-four.py`, `maps/*.json`.

- [ ] Add clumps (noise beside rock and water, none within 4 cells of a site or 1 of a deposit, symmetric as each map already is); regenerate.
- [ ] Run `npx tsx scripts/site-balance.ts` before and after; put both tables in the PR; `npx vitest run tests/map.test.ts tests/faultline.test.ts`.
- [ ] Commit; PR; merge on green.
