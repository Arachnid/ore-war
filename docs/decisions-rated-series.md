# Decisions: rated series (2026-12-13, critics' recommendation 3)

Kept apart from `decisions.md` because every thread adds to the top of that file. Same form: what was chosen without the owner, why, and what to change if it is wrong.

The owner asked for the critics' recommendations to be acted on. Code in `src/harness/rate.ts`, command `arena rate`, README "Rated series".

- **Chosen: the competitor in a series is a prep file's base program and blueprints, with nobody woken.** A one-shot match still wakes each agent once at tick 0; a series game does not. **Why:** the critics found each agent made three trivial tool calls in that wake-up, and leaving it out is what makes a game free and repeatable. **Revisit if** agents turn out to need an opening queued by hand: then save an opening in the prep file and replay it.
- **Chosen: 8 seeds a map, each from both sites, so 32 games a pair on two maps.** Inside the 20 to 40 the critics asked for, and a 32-0 sweep gives an interval of 89% to 100%. Seeds are not shared between maps.
- **Chosen: win rate counts a draw as half, with a 95% Wilson interval; margin is the mean difference in base hit points at the end.** A verdict names a winner only when the interval is clear of 50%. With draws the Wilson interval is a little too wide, which errs towards "not separated". **Revisit if** damage dealt becomes the cap tiebreak: then margin should follow the same measure.
- **Chosen: a pair needs 20 games over two maps, both sites, to count towards a rating** (`SERIES.minGames`, `minMaps`).
- **Chosen: on a four-site map the two setups take sites 0 and 1** (adjacent corners on `highlands` and `ridge-four`). **Revisit if** a two-site map list grows: prefer maps made for two.
- **Not done here:** games run one after another on one core (a few minutes a pair); no replay is saved per game (a game can be re-run from its map, seed and site).
