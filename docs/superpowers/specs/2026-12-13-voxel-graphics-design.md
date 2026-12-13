# Voxel graphics with agent-designed units: design

Status: for the owner's approval. Brainstormed with the owner on 2026-12-13. The rendering engine was decided later the same day (section 9).

## 1. Intent

Ore War is watched. The replay viewer and the hosted app are where people see a match, and commentary (M4) will narrate it. Today the viewer draws placeholder shapes chosen from a bot's parts, in a fixed faction colour. The owner wants the game to be visually appealing ("retro is okay if it's a deliberate choice but it shouldn't look crude") and wants each agent to design the look of its own units, so that a faction's style is part of its personality on screen. The complication is reliability: an agent must be able to get its designs right in one attempt, without seeing them.

## 2. Goals, non-goals, anti-goals

Goals
- A deliberate voxel look for the whole map: terrain, ore, fuel, wrecks, bases and units, seen from a tilted camera.
- Each agent designs its units and its base in a text format a model gets right in one shot.
- Whatever an agent writes, something reasonable is drawn. A look is never a reason for a tool call to fail.
- A spectator can always tell which faction a unit belongs to.
- Looks are cosmetic. They change nothing in the simulation and nothing in what agents perceive.

Non-goals (for this work)
- Agents writing animation, or models with overhangs (true 3D).
- A different look per individual bot, or changing a living bot's look.
- Showing looks to other agents.
- Camera rotation. The tilt is fixed and north stays up.
- Showing fleets in the hosted app's gallery.

Anti-goals
- A look that costs an agent a meaningful share of its prep attention or budget. The brief is short and the format small.
- Crude output. If agent designs read as noise at map size, the work has failed even if the pipeline works.

## 3. Approaches considered

Four formats were mocked up, and two were trialled blind with Sonnet 5.5, Opus 5.5 and Fable 5.2 (six unit types each, one attempt, no render shown).

- **Parts kit:** the agent picks hull, pattern and colours from catalogues. Cannot fail, but every fleet is the same pieces repainted. Dropped: too little freedom.
- **Flat pixel grid:** a 16 by 16 sprite as text. Dropped in favour of its voxel form, which gives rotation and lighting for the same effort.
- **Blueprint:** mirrored vector shapes tagged by role, with the game drawing working parts at agent-chosen mounts. In the trial all three models followed the format exactly and the result was the crispest at map size, but fleets converged (two models independently drew teal arrowheads with orange chevrons).
- **Voxel height map (chosen):** a colour grid and a height grid; the game stacks, lights and animates. In the trial all three fleets rendered well and had the most character. Two models followed the format exactly; one wrote a stray trailing comma and one cell where colour and height disagreed, both repairable. Weakness: murkier at map size than blueprint, answered here by a closer default zoom.

The owner chose voxels ("Definitely voxels"). The trial brief and the rendered voxel sheet are in [`docs/graphics-trial/`](../../graphics-trial/).

## 4. The look format

A look is optional data on a saved bot design. A faction has one base look, set with its livery (section 7).

```
look: {
  colour: [ "........", ... ],   // 16 strings of 8 characters: the LEFT half, mirrored by the game
  height: [ "00000000", ... ],   // 16 strings of 8 digits, 0..6: blocks tall; 0 = empty
  turret: {                      // only used when the design has a weapon
    colour: [ "..L.", ... ],     // 6..12 strings of 4 characters (left half of an 8-wide part)
    height: [ "0010", ... ],     // digits 0..3
    pivot_row: 6,                // turret row that is the centre of rotation
    mount_row: 8                 // hull row it sits above; it rests on the hull's height there
  }
}
```

Row 0 is the front (north). Character 0 is the far left edge; the last character is next to the centre line. Each cell is a solid column from the ground to its height.

The base look uses the same format at 24 by 24 (strings of 12), heights 0..8, no turret. It belongs to the faction, not to a base program: a library can hold several base programs and swap them mid-match, and the base should not change appearance when it does.

Colour letters are roles, not colours:

| Letter | Role |
|---|---|
| `.` | empty |
| `P`, `S` | the faction's primary colour, and a darker shade of it |
| `A` | the faction's accent colour |
| `T` | team colour, assigned by the game (section 5) |
| `D` | near-black: tracks, wheels, vents, bin interiors |
| `L` | light steel: barrels, masts, dishes, hooks |
| `W` | glass |
| `G` | glow: engines, lamps |
| `O` | ore |
| `B` | solar panel blue |

The agent models everything itself, including working parts (a cargo bin, a dish, solar panels, a hook). The one exception is the gun: it is the separate `turret` part so the game can aim it.

Livery is set once per faction: `{ primary: "#rrggbb", accent: "#rrggbb", base: <look> }`, each part optional.

## 5. Team colour

Agents choose primary and accent freely, so two factions may choose alike (two of three trial fleets were amber hornets). Identity therefore comes from a third colour the agent does not choose:

- The game assigns each faction a team colour (the existing `FACTION_COLOURS`, by faction number).
- Every hull and base must carry at least 4 cells of `T` (after mirroring), placed where the agent likes: a stripe, a flag, a roof light.
- The viewer also draws a ring in the team colour on the ground under every unit and base, so identity never depends on the agent's placement.
- At prep the agent does not know its team colour; `T` is a role like the others.

## 6. Repair, never reject

The reader is forgiving. Every repair is reported back to the agent as a short warning, and the design is saved either way.

- Rows too short are padded with empty cells; too long are cut. Missing rows are empty; extra rows are dropped.
- An unknown letter becomes `P`. A height out of range is clamped.
- Where colour and height disagree, colour wins: a coloured cell with height 0 gets height 1; an empty cell gets height 0.
- Fewer than 4 `T` cells: the `A` cells become `T`; if there are none, the highest cells do, until there are 4. (My call.) A model too small to hold 4 becomes team colour all over.
- A weapon with no usable turret gets the game's default turret. A turret on an unarmed design is ignored. `pivot_row` and `mount_row` out of range are clamped.
- A livery colour that is not a hex colour, or is too dark to see on the ground, is replaced by the default or lightened. (Threshold is the builder's.)
- A look that is absent, not an object, or empty after repair: the design gets a default look generated from its parts, the voxel successors of today's three placeholder classes.

The look arrives as a tool argument, so the model's API enforces JSON syntax; the trailing-comma failure seen in the trial (where the model wrote a file) should not occur here.

## 7. Where it fits in the harness

- `save_design` (bot designs) gains an optional `look`. Left out, the design keeps the look it has, so fixing a program never costs or wipes a look; `look: null` returns it to the default.
- A new tool, `set_look({ design, look })`, changes a saved bot design's look alone, without resending its source. This is the cheap way to fix a look after seeing its preview.
- A new tool, `set_livery({ primary, accent, base })`, sets the faction's colours and base look; any part left out is kept.
- All three are available in prep and in matches and are saved in the prep file with the library.
- Timing in a match: a faction's livery and base look are recorded as the match starts, and again, with the tick, whenever `set_livery` changes them, so spectators see the change from that moment. (Revised while building: a match does not write its library back to the prep file, so "from the next match" would have meant "never", and a faction with no prep could not have chosen colours at all.) A bot design given a new look mid-match is registered as a new design line, as a re-saved design is today, so bots built afterwards wear it and living bots do not change.
- The result of `save_design`, `set_look` and `set_livery` lists any repairs and, where the model adapter supports images (as the map image already does), includes a small rendered picture of the unit: a close-up and its map-size appearance. Prep and one-shot wake-ups both get this, since both are ordinary tool turns. An agent that never looks still gets a valid unit.
- The rulebook (`src/harness/prompt.ts`) gains a short section, about the length of the trial brief, describing the format, the roles and the team-colour rule, and saying that looks are optional and cosmetic.
- A bot keeps the look of the design it was built from for its whole life. A reflash changes its program, not its look, as it does not change its parts.
- The example library's designs (miner, relay, raider, base) get looks, so the scripted baseline is not drawn with defaults. The prompt's syntax example is a deliberately dull shape, as in the trial, to avoid every fleet imitating it.
- Replays: each design line carries its repaired `look`, and a `style` line per faction carries its livery, team colour and base look (one as the match starts, one more for each change). Looks are outside the simulation: they are not hashed, the re-simulation ignores them, and old replays (no looks) draw with default looks.
- Budget: a look is roughly 600 to 800 output tokens per unit, small beside the prep budget of 60,000. No budget change.

Accepted consequence: an agent can make a hauler look like a tank. Only spectators see looks, the inspector still shows true parts, and a turret is only ever drawn on a design that has a weapon.

## 8. What the game supplies

- **Lighting and finish:** one light direction, shaded sides, a ground shadow. The agent supplies no shading.
- **Motion:** smooth turning; turrets aim at what they shoot and recoil; `G` cells brighten while moving; a new bot rises out of the factory; a destroyed unit breaks into blocks and leaves a heap as its wreck. The wreck is a generic heap tinted with the dead unit's faction primary, which needs no new replay data; a heap made of the unit's own blocks is a nice-to-have if the viewer can link wreck to unit cheaply. Agents never write motion.
- **The map:** rock as raised blocks, water set below ground level, ground with slight variation, ore as crystals, fuel wells, all designed by us in the same block scale as units (a cell is 16 blocks wide).
- **Carried over from the current viewer:** fog and remembered ground in a faction's view, ghosts of out-of-contact bots, health bars, radio pulses, shots, selection, labels, the inspector, the timeline, live following.
- **Zoom:** the default zoom is closer than today's so the smallest units read; fit-to-map stays available.

## 9. The rendering engine

Decided by the owner on 2026-12-13, after the live look trial: **the map moves to a 3D engine**, for a camera that can orbit and tilt in commentary cuts and for real light and shadow. Layer stacking in the PixiJS viewer (each model a stack of flat slices) was the other candidate: the shortest route and an exact match for the agents' preview pictures, but with a camera fixed at one angle.

The engine is **three.js**. Babylon.js and PlayCanvas were looked at: both are full game engines several times its size, and what they add (GUI, physics, an editor, asset pipelines) the viewer either has in plain HTML or has no use for, since every model is blocks generated from data. three.js is also the most widely written of the three.

How the viewer uses it (`viewer/src/scene.ts`):
- One map cell is one unit of the world. Terrain, units, bases, deposits and wrecks are block meshes built from data (`viewer/src/voxels.ts`, which has no engine in it and is tested without a browser), lit by one sun that casts shadows.
- Marks that lie on the ground (radio rings, shots, the edge of sight, selection, note highlights) are flat "ink" redrawn each frame (`viewer/src/ink.ts`).
- Fog is in the ground's own colours, not a layer over it: a layer above blocks of different heights would slide against them as the camera tilts.
- Bars, badges and unit numbers are drawn on a 2D canvas over the map, each where its unit is on the screen, so they stay crisp and the same size at any angle.
- The camera's state is still a point on the ground and a zoom; zoom 1 is 32 screen pixels to a cell at the middle of the view. Orbit and tilt are added to that state in their own step.
- The agents' preview pictures are still drawn by the software rasteriser of step 2. They show the same blocks in the same colours from a similar angle, not the same pixels as the match.

PixiJS is gone from the viewer.

## 10. Order of work (one feature per pull request)

Engine-independent, can start on approval:
1. The look format: types, the repairing reader, default looks from parts. Pure code with exhaustive tests, including property tests that any input yields a valid model.
2. A software rasteriser from a model to a PNG, for the agent's preview. Golden-image tests.
3. Harness: `look` on `save_design`, `set_livery`, prep file, rulebook section, preview in the tool result.
4. Replay carriage: looks on design lines, livery and team colour in the header; old replays still load and verify.
5. Looks for the example library.
6. A repeatable trial script: ask a model for a fleet through the real tool and render a sheet, to compare models and to catch a prompt change that hurts reliability.

Gate before step 7: the owner looks at the sheet from step 6 and the example-library looks, drawn by the rasteriser at the reference map size of 48 pixels per cell (my call; today's cell is 32), and agrees they are not crude.

After the engine decision:
7. The map on three.js: block terrain, deposits and wrecks; units and bases drawn from looks, with team rings. Everything the 2D map showed is still shown.
8. A free camera: orbit and tilt, for a viewer and in commentary shots.
9. Motion extras: turrets that aim, recoil, glow, build-in, break-up.

## 11. Left to the builder

Exact palette values for the fixed roles; the darkness threshold for livery; preview image size and angle; how default looks are generated; the exact wording of the rulebook section (keep it near the trial brief, which is known to work); block scale of terrain features.
