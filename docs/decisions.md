# Decisions log

Decisions made without the owner, for the owner to revise. Newest first. Each says what was chosen, why, and what to change if it is wrong. Numbers live in `src/config.ts`; the agents' rulebook in `src/harness/prompt.ts` follows them.

## 2026-12-13 (first live evaluation)

One live match, run as the entry below asked: two Claude Opus 5.5 factions (effort medium, vision on) on `faultline`, seed 7, 3,000 ticks, `examples/live-duel.json`. Nothing in the rules was changed; these are findings, and the choices they point to are the owner's.

### What happened
- **Result:** a draw at the cap, both bases on 400 of 400. No shot hit a base. The replay verifies.
- **Cost:** $4.31 in all ($1.32 prep, $2.99 the match; 86 model calls and about 40,000 output tokens in the match). From tick 1,900 both agents mostly just ended their turn.
- **Attacks:** one-sided. Blue raided red's pocket three times (ticks 350, 1,150 and 1,550 to 1,800) with six raiders, killed seven bots and lost five to red's guards. Red never left its pocket. Neither agent ever saw the other's base; blue's notes at tick 1,900 read "Attack futile -> TURTLE for 400hp draw/win".
- **Wells:** barely contested. Red held the north pass well with a relay and haulers from tick 600 until blue killed them (the well dipped once, 750 to 487). Blue never used a pass well, nobody used the south one, and only 480 of the centre's 4,000 ore was mined.
- **Deadlocks:** no movement deadlock. The stalls were fuel: red's base tank was empty from tick 1,000 to the end with a full home well 4 cells away, and three blue miners sat dry by their base for 1,000 ticks. The 6,582 step-budget overruns in the replay are all five dry miners thinking at the 25% dry rate; with fuel no bot came near its cap.
- **Worked as designed:** red towed a blue wreck home, read its radio key and recall code, and built jammers that sent blue's own recall order. Both sides used per-bot data and reflash with data throughout.

### Solar makes the wells optional
- **Found:** blue built nine 65-ore bots with a solar panel that park by the base and transfer their fuel into it. A panel gives about 33 fuel per 100 ticks, more than a home well (30) and with nothing to defend. Blue ended with 1,456 fuel in store and never needed a well; red ended up building solar guards too.
- **Not changed.** Options: raise the panel's cost (40 ore) or `solarInterval` (3), or stop a bot giving fuel to a base unless it mined it.

### A draw is free and the enemy base is hard to find
- **Found:** with base hit points alone deciding and a draw costing nothing, both agents chose to defend, and said so in their notes. Neither found the other's base in 3,000 ticks, though on `faultline` it is the mirror of one's own (blue guessed that for one bot at tick 1,700).
- **Not changed.** Options: tell agents the other base's position on two-faction maps, make fighting worth more than a draw (for example break ties at the cap on damage dealt to the other base), or a longer cap. A longer cap alone would not have changed this match: both sides had stopped by tick 1,900.

## 2026-12-12 (overnight session after the proof of concept)

The owner asked for: a two-player map, slowly regenerating fuel with contested fuel nodes, init data for bots at the dock, a Cloudflare milestone before the commentator, and progress on the first full milestone, without waiting for answers.

### Fuel: deposits are wells that refill
- **Chosen:** every fuel deposit is a well. Mined dry it stays where it is and refills by `regen` fuel per 100 ticks up to `cap`. Maps set both per well; otherwise `RULES.fuelRegen` (25) and the starting amount. `regen: 0` makes a well that runs dry. Ore stays finite and disappears when mined out.
- **Why:** no starvation in long games, but holding more wells means burning more fuel, so wells are worth fighting over. No base trickle, so the map decides the fuel economy.
- **Revisit if:** live games starve again (raise home well rates on the map), or nobody contests the middle (lower home rates).

### Per-bot data at the dock
- **Chosen:** `reflash` takes `data` (new initByte() bytes for the bot itself; left out, it keeps its data). New tool `set_data` swaps a docked bot's data without restarting its program or wiping memory.
- **Why:** one design can be sent out again with new orders. `set_data` is for programs that re-read their data; `reflash` with the same design is a clean restart.

### Tick-cap ranking (open question from the proof of concept)
- **Chosen:** at the cap, survivors are ranked by base hit points only; equal hit points is a draw. Stockpiles count for nothing. Series points: one per faction placed strictly below you.
- **Why:** agents hoarded for the old asset tiebreak instead of attacking.
- **Revisit if:** draws are too common. The next tiebreak to add would be damage dealt to enemy bases, which still rewards attacking.

### Deposit deadlocks (open question from the proof of concept)
- **Chosen:** moves now resolve simultaneously (the design's rule; the proof of concept used unit-id order). Queues move together, rings turn, bots of the same faction pass each other head-on, enemies block each other. When several bots want one cell, the match's seeded random source picks one. `pathDir` steps around a unit in a neighbouring cell when the detour costs at most `RULES.pathDetour` (2) extra steps.
- **Why:** the live deadlocks were friendly bots facing each other at a deposit in a narrow space; the friendly pass alone fixes the reproduced case (`tests/examples.test.ts`). "Nobody moves" for contested cells would have created a new deadlock in the open.
- **Revisit:** whether enemies meeting head-on should also be resolved (they now block until one steps aside), and the detour limit.

### Base hit points 1000 → 400
- **Chosen:** 400.
- **Why:** with 1000, the scripted baseline never destroyed a base in 48 games on `faultline`, even at 9,000 ticks, so every game went to the cap. With 400 it destroys one in about 42% of 6,000-tick games (earliest about tick 1,800). Measured with `scripts/outcomes.ts`.
- **Revisit if:** live agents find bases too easy to kill (450 to 500 is the conservative choice). Not measured on four-player maps.

### Two-player map `faultline`
- 64 by 44, exact half-turn symmetry, 54 steps base to base (a medium tank's round trip), three gates per home pocket, routes of 54, 60, 60 and 62 steps. Home: two small wells (30 per 100 ticks, up to 300), 2,300 ore. Contested: a rich well in each pass (75, up to 750) the same 30 steps from both bases, 4,000 ore in a walled centre chamber, ore by the fords. Generator: `scripts/make-faultline.py`.
- `examples/duel.json` stops at 6,000 ticks: the baseline's attacks fade after that.

### Direction bias found and fixed
- The north-west site won more often on both maps. Causes: `scan()` broke ties between equally near things in compass order (so twin miners chose different deposits), and the example programs made random choices and spent steps in compass terms. Ties are now broken towards the map centre, then clockwise, as `spawnCells` already did; the examples are direction-neutral. Faultline now gives 79 wins each over 160 games, and `tests/turned.test.ts` holds full scripted matches to it.
- **Revisit:** scan ties could be relative to the bot's own base instead of the map centre; both are fair.

### Towing dry bots
- Any bot with a hitch can tow a bot with an empty tank, of any faction, as well as a wreck. The towed bot follows into the cell its tug leaves and cannot move itself until released, even if it gets fuel. Released beside another faction's base it is taken in like a wreck (scrap ore, cargo and tank fuel, a capture to read); its owner is told what a death would tell it. Released anywhere else, including beside its own base, it is just let go.
- **Revisit:** it counts as beside a base if either the tug or the towed bot is; bots cannot see another bot's fuel, so a tug has to keep trying `tow`.

### First sightings
- An agent's report now says when its base or a linked bot first sees each unit of another faction, enemy bases stated plainly with their position. Up to 10 bot sightings are listed per report (`HARNESS.sightingsInReport`).

### Milestones
- Added **M3, hosted app on Cloudflare**, before commentary (now M4); the visual design round is on hold. Outline in the design doc, section 12.1. The main open question there: Workers cannot compile WebAssembly at run time, so model-written bots need either a Cloudflare Container or a WebAssembly interpreter (the design's "approach 2"). Leaning to the interpreter.

### Project setup
- Renamed to Ore War (package, viewer title, prompt, README). Branch and file names under `docs/superpowers/` still say bot-arena.
- CI on GitHub Actions: type check, then tests with coverage thresholds (statements 95, branches 85, functions 90, lines 95). Raise them as coverage grows.
- This work is one pull request against `poc`, not `master`, so the proof of concept can be reviewed and merged first.

### Live evaluation not run (run on 2026-12-13, see above)
- This environment has no `ANTHROPIC_API_KEY` or other model key, so no live match was played and none of the $25 budget was spent. All balance numbers come from the scripted baseline. The first thing to do with a key: one two-player match on `faultline` (for example two Opus factions, `examples/duel.json` with `anthropic` adapters, 3,000 to 6,000 ticks) to see whether agents now attack and contest the wells.
