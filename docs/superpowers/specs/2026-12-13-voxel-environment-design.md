# A richer voxel environment: biomes, cliffs and trees

Status: for the owner's approval. Started from his request on 2026-12-13 ("biomes, walls/cliffs that look good, new terrain types such as destructible barriers (trees?) and an appealing visual look for it all instead of gray rock everywhere"). He chose on 2026-12-13 that trees are **destructible walls**.

Mockups: `/mnt/project-files/ore-war/environment-design/` in the project files (`sheet.png` puts today's look beside the three biomes). They were rendered by a throwaway spike in the real viewer on a faultline match; the spike is not part of this work, but its numbers are where the builder should start.

## 1. Intent

Ore Wars is a spectator game. Units already have personality (agent-designed voxel looks), but the ground they fight on is grey blocks on a dark grey floor. The map should look like a place: each map a recognisable landscape, with cliffs that look like cliffs, water with shores, and forests that matter in play because they can be cut through.

## 2. Goals, non-goals, anti-goals

Goals
- Each map has a biome that sets its whole look: ground, cliffs, water, shore, scenery, trees, sky tone and light.
- Cliffs read as rock formations: layered sides, a cap of grass or snow, broken edges and heights that vary by ridge.
- A new terrain type, the forest cell, which blocks like a mountain but can be shot down.
- Units stay easy to find and tell apart on every biome, at every zoom and angle.

Non-goals
- Several biomes on one map, or biomes that change the rules. A biome is looks only; the forest is the only rule change.
- Weather, day and night, animated water.
- Height that matters to play (high ground, slopes). Cliffs are as tall as they look, but a mountain cell is still just "blocked".
- Agents designing terrain.

Anti-goals
- Ground so busy or bright that units, ore or team colours get lost in it. Readability beats prettiness.
- A forest rule that makes matches stall (every base walled in by forest that takes the whole match to clear).

## 3. Approaches considered

- **One biome per map (chosen):** the map file names a biome; the viewer draws everything in its palette. Cheap, cohesive, and gives each map an identity spectators can recognise.
- **Biome regions within a map:** prettier transitions, but every map needs a second layer of data and the palettes have to blend. Not worth it before there are more maps.
- **Painted textures on flat ground:** not voxel, and clashes with the agent-designed units.

For trees the owner was offered three rules: a destructible wall (chosen), cover you can drive through (blocks sight only), or scenery only.

## 4. The look (viewer only, no rule change)

**Biomes.** Three to start, named in the map file as `"biome": "meadow" | "mesa" | "frost"`. A map without one is drawn as `meadow`. My call for the existing maps: faultline is meadow, highlands is frost, ridge-four is mesa.

| | Ground | Cliffs | Water and shore | Trees | Scenery |
|---|---|---|---|---|---|
| Meadow | muted greens with dry patches | tan and brown layers, grass caps | blue, shallows at the edge, sand shore | oaks and pines | grass tufts, small flowers, pebbles |
| Mesa | sand | red, orange and cream bands | an oasis: teal water, a green shore | saguaro cactus and rock spires | scrub, pebbles |
| Frost | blue-grey snow | blue-grey rock, snow caps | dark water with ice floes, an ice shore | pines with snow on their tiers | dark tundra grass, rocks, snow lumps |

**Terrain blocks.** The ground and cliffs are drawn at 4 blocks to a cell (today 2). A cliff's height grows with distance from its edge (an edge block is low and sometimes broken), plus a slow variation along the ridge, up to about 1.75 cells above the ground; tall enough to have sides worth drawing, low enough not to hide much behind it. Side faces are coloured by layer (strata). A cap of grass or snow covers part of the top, with a lip over the edge.

**Water** sits below the ground. Its colour runs from shallow at the edge to deep in the middle; the shore is an uneven band one to three blocks wide.

**Scenery** (tufts, flowers, pebbles) is drawn at 16 blocks to a cell, the same size as unit blocks, on open ground only, never on a site or a deposit's cell. It is sparse enough that the ground reads as one colour from far away.

**Readability.**
- Ground colours are kept less saturated than every team colour. Where a biome's ground is near a team colour (meadow and green), the ring under units gets a dark outline.
- Each biome has its own ore and crystal tints, chosen to stand out from its ground (the mockups show orange ore all but vanishing on mesa sand).
- A unit hidden behind a cliff or a tree is drawn as a silhouette in its team colour through what hides it.
- Fog in a faction's view darkens scenery and trees as it darkens the ground.

## 5. Forests (a rule change)

**On the map.** A new cell symbol, `^`. Each forest cell holds one tree (drawn as one big tree or two small ones). Maps place forests in clumps, never on a site or deposit, and never so that a site is walled in.

**Rules.**
- A forest cell blocks movement, sight and shots, exactly like a mountain.
- It has hit points: 30 (six shots from either weapon level). My call; the balance threads may retune it.
- A bot shoots a forest cell with a new call, `fireAt(x, y)`: the same range, line of fire (the target cell itself does not block it), energy and damage as `fire(id)`, and it sets `fired()` the same way. Shots at a cell that is not forest do nothing and cost nothing.
- At 0 hit points the cell becomes open ground at the end of the tick, and stays open for the rest of the match. A stump and a log are drawn there; they do not block.
- Trees do not grow back. Bases are not trees and cannot be planted.

**What units know.**
- `terrain(x, y)` gains `5`, forest. A faction's map and each bot's own map remember the state of a cell as last seen: a forest felled out of sight still reads as forest until someone sees it again. (Today a known cell is answered from the true map, since mountains never change; this is the one place memory has to start holding cell state.)
- `pathDir` treats known forest as blocked. Bots do not cut paths on their own; a program that wants to cut through shoots.
- `read_map` and the map image show forest as its own symbol and colour; the rulebook gets a line under the map's description and the bot API lists `fireAt`.

**Replay.** Each tick that a forest cell takes damage or falls is recorded, so the viewer can shake the tree and fell it. The replay version goes up; old replays still load (they have no forest).

## 6. Order of work (one feature per pull request, merged on green)

1. **Biome terrain** (viewer): the `biome` field in the map file and loader; the new ground, cliffs, water, shore and scenery; fog over scenery; biomes for the three maps. Screenshots of each biome in the PR.
2. **Readability**: hidden units as team silhouettes; per-biome ore and crystal tints; ring outline.
3. **Forest rules** (sim): `^` in maps, hit points, `fireAt`, terrain code 5, remembered cell state, pathing, replay records, `read_map`, map image, rulebook. Tests first.
4. **Trees in the viewer**: trees per biome, a shake when hit, a fall when felled, stump and log after; trees in fog drawn as last seen.
5. **Forests on the maps**: add forest clumps to the three map generators; run the site-balance script before and after and put the numbers in the PR.

1 and 2 do not touch the rules and can start at once; 3 to 5 follow in order.

## 7. Left to the builder

Exact palettes, noise scales and scenery density (start from the spike's); how tree models vary; the silhouette's style; the stump and log; the fall animation.
