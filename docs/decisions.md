# Decisions log

Decisions made without the owner, for the owner to revise. Newest first. Each says what was chosen, why, and what to change if it is wrong. Numbers live in `src/config.ts`; the agents' rulebook in `src/harness/prompt.ts` follows them.

## 2026-12-13 (solar as a per-bot power budget)

The owner asked for: solar gives limited power to the bot it is on and never fuel for other bots; a solar bot cannot max out movement, compute and other modules together; energy in watts; solar supplies a fixed amount and fuel makes up the difference. (In the first live match one side fed its base from nine parked solar bots and never needed a well.)

### Energy in watts; solar charges a capacitor
- **Chosen:** one fuel is 100 watt-ticks (`RULES.fuelEnergy`). Existing prices are unchanged and are now stated in watts: a step moved 100 Wt (a drive at full speed draws 33/50/100 W), thinking 1 Wt per 160 steps (a cpu flat out 12.5/37.5/125 W), a shot 200/300 Wt, a transmission 100 Wt times ceil(p*p/48), flashing 100 W. A solar panel gives a fixed 20 W (`PARTS.solar.watts`) into a capacitor on its own bot that holds 600 Wt (`RULES.capacitor`). The capacitor is spent before fuel; fuel is burnt only for the shortfall. Solar never enters a tank, so it cannot be transferred. Programs read the capacitor with `charge()`.
- **Why 20 W:** less than the slowest drive at full speed (33 W), so a bot on solar alone always trades: a step every 5 ticks if it barely thinks, a level 1 shot every 10 ticks, a power 5 transmission every 5. The program is paid first each tick, so steps burnt are watts the drive does not get. With fuel, a panel just stretches the tank (a drive 3 bot at full speed burns 80 fuel per 100 ticks, not 100).
- **Why a capacitor:** single actions cost more than one tick of sunlight, so solar has to be saved up somewhere that is not the tank. Its size is a second limit: nothing dearer than 600 Wt (a transmission above power 16, a full flash) can be done on solar alone.
- **Chosen without asking:** a bot with a panel and an empty tank is not "dry": it cannot be hitched and towed, and it thinks as fast as its capacitor pays for (never below the 25% dry rate). Fuel costs stay whole-number fuel in config; watts are derived, to keep this change small.
- **Revisit:** the 20 W and 600 Wt numbers after a live match; whether solar should have levels (more watts for more ore); whether a solar bot should be towable when its capacitor is empty; whether the 40 ore price still fits a much weaker panel.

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

### Live evaluation not run
- This environment has no `ANTHROPIC_API_KEY` or other model key, so no live match was played and none of the $25 budget was spent. All balance numbers come from the scripted baseline. The first thing to do with a key: one two-player match on `faultline` (for example two Opus factions, `examples/duel.json` with `anthropic` adapters, 3,000 to 6,000 ticks) to see whether agents now attack and contest the wells.
