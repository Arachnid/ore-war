# Decisions log

Decisions made without the owner, for the owner to revise. Newest first. Each says what was chosen, why, and what to change if it is wrong. Numbers live in `src/config.ts`; the agents' rulebook in `src/harness/prompt.ts` follows them.

## 2026-12-17: setup, update and debrief turns get 30 minutes and 300K tokens each, and a turn's token cap is enforced per model call
**[Nick]** Setup, update and debrief turns all get 30 minutes and 300,000 tokens (were 15 min / 1M, 8 min / 300K, 10 min / 300K). Debriefs held 41 remarks that a fix was untested or that there was no time to test it, and no setup turn had used more than 24% of its 1M tokens. `HARNESS.devbox` in src/config.ts; the prompts state the minutes from it. A dev-box match's allowance (`devBoxAllowanceMs`: the longer of setup and update, plus the debrief) grows from 25 to 60 minutes, and with it the room's deadline, a fixture's booking span and the runner Container's life.
- **[call]** The debrief prompt (and AGENTS.md) asks for each fix to be tried in a practice match before it is merged or noted as untested: GLM left its fixes for "the next setup turn where I can simulate properly", which a returning player never gets.
- **[call]** Gemini 4 Carbon's debrief in match onjo spent 492K of its 300K. The runner's watch reads the box's meter every 2 s and aborts the turn once the count passes the limit, but the meter counts a call only when it is answered, and by then OpenCode may already have begun the next, which the Worker finishes and counts. Now the runner POSTs the turn's cap to the meter (`{ cap }` at `/_orewar/usage`: the count so far plus the turn's limit) before each turn with a token budget, and the Worker refuses the box's model calls once the cap is reached (HTTP 402, which OpenCode does not retry), before they are made. A turn can still overrun by the one call that crosses its limit: its size is known only once it is answered. An OpenCode plugin hook (tool.execute.before) was the other option, but the box cannot see its own spend, and a check per tool call still lets a model call through.
- What changes if this is wrong: the numbers in `HARNESS.devbox`; the cap is `setCap` in src/devbox/opencode.ts and `DevBox.setCap` / `capped` in cloud/src/devbox.ts.

## 2026-12-15: a match pauses while a side's model provider is down
Nick asked (after the GLM v MiMo semi-final kwz4c14q7c704b3g was voided: MiMo's provider hung 10 minutes per call and answered 503, then 429, from 13:28 to 14:04, and 10 of its 18 wake-ups were lost) for provider errors to pause the match rather than waste the work on a rerun: "up to 6 hours, say, with exponential backoff". The game already waits for every agent it wakes, so pausing means not giving up on the wake-up: one lost before the model answered at all, to anything but a refused request (no reply in 300 s, a 5xx or 429, a dropped connection; not HTTP 4xx or the gateway's 7003), holds the game at that tick and wakes the side again with the same report (Nick: no extra line in it) after 30 s, then waits doubling to 15 minutes (my cap). The game may be held 6 hours in all per match, all sides together (HARNESS.devbox.outage); past that the match ends there, stopped 'provider-outage' and void. Failed calls cost nothing at the gateway, so waiting is cheap. The room's deadline, the runner Container's life and the worker's live-row window grow by 6 hours. A fixture's booking span does not, or every fixture would keep its models from others for 9 hours: booking ahead takes a running match to end within its span, while starting now (a fixture falling due, or start-now) waits for any match of the model still running. Nothing agents see changes, so no release note. Change the numbers in src/config.ts.

## 2026-12-15: ripgrep and python3 in the dev box, and how a new box image reaches existing players
**[Nick]** Install ripgrep (OpenCode's grep and glob tools failed without it, "ripgrep execution failed") and Python unless there is harm, and make sure existing dev boxes get the change. /tmp/opencode was owned by root (left by the image's `npm install -g`), so files agents wrote there were refused; the image now empties /tmp after that install.
- **[call]** python3 without pip: about 50 MB on a 1.1 GB image. It is no new power: node is already there, the box has no internet, and bots are AssemblyScript, so it cannot play. Every box gets the same image, so it is fair.
- **How existing boxes upgrade:** nothing to do by hand. `wrangler deploy` (deploy.yml, on green master) builds cloud/devbox/Dockerfile and rolls the new image out to the `DevBox` application. A box never outlives its match: `boot` stops any box still up and starts a new Container for each match, and only `/home/node` and `/work` come back from the saved disk (start.sh), so everything else (/usr, /tmp, `/opt/ore-war`, AGENTS.md, which start.sh copies into the repository at every start) is the image's. A player therefore gets the new image at its first match that starts after the rollout reaches its box; a box running during the deploy keeps the old image until that match ends (`rollout_active_grace_period`) or a restart. tests/devbox-image.test.ts checks that the saved disk stays limited to those two folders.

## 2026-12-14: update turns and release notes for returning players
**[Nick]** When the API or anything else that affects an agent changes, a returning player gets a lighter setup phase before its next match, with a list of release notes, and a chance to make any tweaks it needs before the match starts.
- **[call]** Release notes live in code, `src/harness/releases.ts`: a list of numbered releases (version, date, notes written to the player). AGENT_VERSION is the newest. Kept in code rather than a changelog file so that the runner, the hosted Worker and the tests read the same list with no file to ship.
- **[call]** Each dev box remembers the newest release its player has seen (`seen` in the DevBox Durable Object, next to `played`), set when a match that began releases the box, to the version current when that match booted. A new player's setup turn shows it the game as it is, so it never gets old notes; a deleted repository forgets `seen` along with `played`.
- **[call]** Backfill: version 1 is the baseline, the game as it stood at the reset of 2026-12-14 ~13:05 UTC (all player repositories erased, agent docs reviewed). Every player since started from at least that, so a box that played before `seen` was kept counts as having seen version 1. Versions 2 to 8 are today's agent-facing changes after the reset, grouped by when they merged: captured programs written into the repo and read_fallen_base (PRs 233/234); base hit always wakes, stockpile warning, bigger debrief (236/238); crystal parts toned down and power budgets (239); wake(code) replacing wake_on (249); example changes and the tick-0 "program: none" fix (253/254/260); wake reports on the agent's own side (270); the debrief's match record (279). Some of today's players saw some of these already in the rules; hearing them once more is cheap, and their notes may still say otherwise. Flash in 2 ticks (PR 231) merged before the reset, so it is in the baseline.
- **[call]** The update turn: 8 minutes and 300,000 tokens (a debrief's tokens; a setup turn is 15 minutes and 1M), prep's tools and simulate runs, the release notes since the player's version and no rulebook (`orewar rules` has it; the match's first wake-up sends the whole rulebook, since it changed). The match plays the head of the match branch, read again afterwards as after a setup turn, and the agent is told to merge what it changes into `main` too, so that it lasts if the match is called off. Kept in the replay as a `setup` line with `update: <version>`.
- **[call]** Booking: a player gets a setup turn or an update turn, never both, so the booking window and the room's deadline allow the longer of the two (the setup turn's 15 minutes): no change to today's spans.
- **[call]** A guard: `tests/releases.test.ts` hashes what agents read (both rulebooks, the bot API, every tool definition, the examples, the setup and debrief prompts and the box's AGENTS.md) and fails when it changes without AGENT_FINGERPRINT being updated. The thread making the change then decides whether players need a release note; a reworded sentence only updates the fingerprint. Wake-up reports are not in it (they depend on a match).
- What changes if this is wrong: the numbers are HARNESS.devbox.updateMs/updateTokens; to change what agents read without an update turn, update only the fingerprint; to show a player everything again, delete `seen` in its DevBox (or reset the player).

## 2026-12-17: tags, readable by your own side only
Nick asked how a bot can tell which friends run outdated code. A game-reported program id would hand bots the answer and could not help code written before it, so (Nick) each unit gets a tag its own program sets: setTag, myTag, seenTag, and seenTagged(mask, lo, hi, maxD2) for the nearest friendly bot or base whose masked tag is in range, at queryCost steps. Only the same faction reads it (0 to anyone else): a public tag would mostly hand readers a target list and duplicates the radio's info war. Flash or reflash sets it back to 0, as for a new bot. Stored only while non-zero, so older states hash the same.

## 2026-12-14: crystal is a late-game upgrade that is fought for
**[Nick]** (match review comment on P2, "Crystal should never lock a faction out of fighting") More parts available without crystal, the crystal variants proportionally quite powerful, and nearly all crystal in contested areas, so that crystal is a late-game upgrade that is fought for rather than a staple.
- **[call]** Only the top level of a part takes crystal; every level below needs only ore. Armour 2 and weapon 2 lost their crystal price (they were the ordinary fighter's parts: in M1 Sonnet's raider needed 80 crystal and its army stopped). New crystal levels: armour 3 is 120 hp (was 70) for 60 ore + 40 crystal; weapon 3 (new) hits for 12 at 300 Wt, range 3, for 70 ore + 50 crystal. Range 3, not 4, so that a crystal camper cannot outrange the base gun. The other top levels (drive, plant, battery, cargo, sensor 3) keep 20 crystal and roughly double level 2.
- **[call]** Weapon 2 is now ore only, so it was made weaker to keep weapon 1 worth buying: 375 Wt a shot (was 300). scripts/part-duel.ts, plant 2: weapon 1 wins small fights 8-2, weapon 2 massed 8-2; armour 1 v 2 still split by fight size.
- **[call]** How strong the crystal levels are: a raider with both (weapon 3, armour 3) beats a crystal-free raider at equal value 10-0 in small and massed fights with a crystal counted as 2 or 3 ore, and breaks even at about 4 to 5 ore (6-4 small at 4, 2-7 massed at 5). Each crystal level alone, at 2 ore a crystal, wins massed fights 10-0 and small ones 4-6 (a small budget buys only one or two).
- **[call]** base.startCrystal is 0, and on the fixed maps every crystal deposit near a base became ore of the same amount (faultline 4 x 300, highlands 4 x 500 and 4 x 300, ridge-four 4 x 500). What crystal is left is between bases: faultline's two 3,600 deposits in the middle; highlands' 400s between neighbours and its middle four, raised from 250 to 550 to keep the map's total; ridge-four's 1,200s between neighbours. Random maps: the "Make random maps the standard" thread sets home crystal to 0 and keeps it at outposts and in the middle.
- **[call]** Examples: the raider needs no crystal. New example `heavy` (the raider's program with armour 3 and weapon 3, the fighter's old slab look). The foreman takes a fourth blueprint, heavy, builds one instead of a raider whenever the store has the crystal, and from tick 800, short of crystal, calls NEED_CRYSTAL every 300 ticks, at a time of its own per faction (two foremen calling on the same tick cancelled each other's word, since open radio XORs them). A miner sent for crystal with none known looks around the middle of the map. The rush's fighter is ore only (armour 2) and wears a raider-like look.
- Scripted results on faultline, 12 games, cap 4000 (`scripts/outcomes.ts`, which now also counts bots built by design): foreman v foreman, every game ends in a base kill, median tick 2035, 2.4 heavies a game (on master: half the games reached the cap, median kill 2853); rush v foreman 3-9, as on master.
- What changes if this is wrong: the numbers are in PARTS and base.startCrystal; the maps' crystal can go back near the bases deposit by deposit.

## 2026-12-14: a match plays by its own part table
**[call]** (crystal rework, first step) `Match` takes `parts` (a replay header's) and keeps it as `match.parts`; build costs, crystal and stats come from it, and the recorder writes it to the header. Re-simulation, verification and the commentary analyst pass the header's table, so a match recorded before part prices or stats change still re-runs and verifies as it was played (the header has always recorded `parts`). What changes if this is wrong: nothing for new matches; old replays would stop verifying after any price change.

## 2026-12-14: looks in a dev box come from orewar.json
**[Nick]** Fix the look issues in the dev box. A repository player's rulebook (`looks(true)`) says looks live in orewar.json: a design entry's `look`, and `livery` and `baseLook`. save_design's answer carries the look's picture, which `orewar` writes to a file (`OREWAR_PICTURES`, else a temp folder) and names. set_livery there takes only the commit and applies orewar.json's livery and base look. The file is the record, so a design saved with no `look`, or a livery applied with no `baseLook`, gets the default look; the rulebook says so. set_look and edit_design stay off the record. Change: if agents want to try a look without committing, offer set_look as a preview that says it will not last.

## 2026-12-14: wake reports give each wreck's value
**[Nick]** Wakes report the value of each wreck, not just its presence. The "Wrecks in sight now" table has the ore the wreck would give if delivered (`Match.wreckValue`: scrapPct% of its build cost plus the ore in its cargo) and the crystal in its cargo; a delivery's event says what it brought.

## 2026-12-14: at the tick cap, value destroyed before damage to bases
**[Nick]** (match review comment) Rank survivors' ties first on remaining base hit points, then on value destroyed. The ore build cost of other factions' bots destroyed now comes before the damage done to other bases, which is kept as the last tiebreak (it only separates survivors when three or more factions play).

## 2026-12-14: captured programs are written into the agent's repository
**[Nick]** read_capture writes the wreck's source and design to files in the agent's own repository format, at a path for captured bots; in the debrief, an agent whose side destroyed an enemy base gets that base's program as it was when it fell, the same way, and is told so. Never for a tiebreak win.
- **[call]** Files go under `captured/<faction name, made safe>/`: an `orewar.json` listing the designs and `bots/<name>.ts` / `base/<name>.ts`, with sources named from the repository top so an entry can be copied into the agent's own `orewar.json` as it is. `save_to` picks another folder. A later capture merges into that `orewar.json` (same name replaced). The firmware a wreck carried is written too. Nothing is committed; nothing there plays.
- **[call]** The game sends the files with the tool's answer (`files`) and `orewar` writes them; the built-in loop ignores them. The fallen base comes from a debrief-only command, `read_fallen_base` (the runner cannot write into a box), named in the debrief prompt.
- **[call]** "Destroyed by" = factions whose shots hit the base on the tick it fell (`FactionState.fell`, not hashed). A conceded base names nobody, even if hit that tick. Looks and base slots are not in the files: the simulator does not keep them.

## 2026-12-14: the debrief and setup turns have token budgets of their own
**[Nick]** Give the wrap-up a token cap (200K) and 10 minutes instead of 5. Until now the debrief and the setup turn were limited only by time.
- **[call]** `HARNESS.devbox.extraTokens` 200,000 for each of the debrief and the setup turn, counted as the match budget is (budgetTokens: uncached prompt plus output) and apart from it; OpenCode's meter watch stops the turn there. Both prompts say the time and the tokens. `debriefMs` 600,000.

## 2026-12-14: example attackers search; nothing in the examples hints at mirrored bases
**[Nick]** Nothing the agents see should make them expect the enemy base opposite their own. The example attack code (`TARGET` in src/harness/examples.ts, used by the starter raider, fighter and heavy) no longer tries the point opposite home first: with no base known it searches. Comments that spoke of mirror maps, turned maps and corners are reworded, and simulate_match's `site` is "which of the map's two bases is yours", not "the corner you start in".
- Rush v foreman on 12 random 2-player maps went from rush 2 (one on hit points) to rush 4, no draws. tests/rush.test.ts now plays random maps rather than mirror-image faultline, where the guess used to land.

## 2026-12-14: enemies are remembered where last seen
**[Nick]** Maps show the last known positions of enemy bases and bots that are no longer visible.
- **[call]** The simulator keeps, per faction, other factions' units as its base or linked bots last saw them (`FactionMemory.enemies`: place, hp, tick). A bot's row goes when the side sees its wreck (wrecks keep the bot's id) or sees it in its own colours (taken over); a base's when its site is in plain view and empty. A bot's last place being in view does not drop it: it is where it was last seen, which is usually at the edge of sight.
- **[call]** Shown in the wake-up report (a table, bases first then the latest seen, at most 20 rows), on read_map and the report's text map ('E' a base, 'e' a bot), in the map image (hollow squares in their faction colour) and as ghosts in the viewer's faction view. Not part of the state hash.

## 2026-12-14: radio reaches the whole map
**[Nick]** No radio range: messages have no signal strength and reach across the map; bases and agents see through every live bot; same-tick words on one channel garble (XOR), Nick's card; the antenna stays a part, so a bot can be radio-less.
- **[call]** `RULES.radio` is 'open'. A transmission costs a flat `txFlat` 75 Wt (a base pays nothing), reaches every unit with an antenna on that channel, and all words sent on a channel in one tick are XORed for everyone. Bearing is the sender's, or -1 when words were mixed; radioStrength() answers 0. transmit()'s power argument is optional and ignored, so older programs still compile.
- **[call]** A bot needs an antenna to send or to hear (before, any bot heard). Every bot with an antenna is linked while its base stands; one without is never linked, as before. Antenna level 1 is the only level a new design can have; a design saved with 2 or 3 (an older repository) is saved at 1 with a warning.
- **[call]** Older replays keep playing as recorded: a header with no `radio` rule is read as 'range', which keeps the old code (power, strength, mixThresholdPct, relayed links). PARTS keeps the antenna's old levels and ranges for them, so no replay version bump.
- **[call]** Examples: the relay is now a lookout (antenna 1, sensor 2, sends nothing); raiders answer an ALERT only within 10 cells of home and miners a NEED_CRYSTAL only within 12, the reach the old powers gave. On faultline, 32 scripted games: games end sooner (mean 1,213 ticks, was 1,444) and foreman beats rusher 5 of 8 (was 6 of 8).

## 2026-12-14: designs are checked when saved
**[Nick]** Yes to warnings when a design is saved, and to looking for more such checks. `src/harness/lint.ts` reads the program text (comments left out) against the parts and the reply to save_design, edit_design and set_parts lists what it finds under "Check". It only warns. Bot checks: shooting without calling weaponRange() (test match 3's mistake), or with no weapon; mine() with no cargo; transmit() with no antenna; tow() with no hitch; touch packets read without checking touchFaction() or touchFrom(); a drive drawing at least 1.5 times what the plant makes (how many steps a full battery gives, then how often it steps); a gun whose plant pays for a shot only every 10 ticks or more; arrays, maps or strings on a level-1 cpu. Base check: a program that never builds (test match 4's mistake).
**[call]** The same check found the examples' tree cutting assuming a gun reach of three cells; it now uses weaponRange() and returns at once for a bot with no gun.

## 2026-12-14: shots that do not land are reported, live and to the bot
Nick asked how to make mistakes like Gemini's out-of-range defenders obvious. Two changes (a third, showing enemy parts, is Nick's call):
- **[call]** Each wake-up report has a table of the shots at units its linked bots ordered since the last wake-up, by design: ordered, landed, damage, and why the rest did not land (out of range, no clear line, too little charge, target gone). Bots out of radio contact are not counted, as their owner could not know of them. The counts (`Match.combat`) are not part of a snapshot or of the state hash; the report reads and resets them.
- **[call]** `fireMiss()` tells a bot why its last fire() did not land: OUT_OF_RANGE 1, NO_LINE 2, LOW_CHARGE 3, TARGET_GONE 4, else 0. The reason sits on the unit (`Unit.miss`), left out of the state hash so earlier replays still verify. The order of checks changed from charge first to range, line, then charge; it changes nothing that happens, only which reason is given.

## 2026-12-14: the viewer has two sizes and two views
**[Nick]** Combine the viewer and match pages: a small viewer with no controls that goes full screen on a click, with a clear way back; follow the commentary by default, with a clear switch to the timeline; the logo links home. Mockup approved as drawn (https://claude.ai/artifact/1SqpL9hjXo9v7HEXnuLTMV).
- **[call]** `viewer/src/frame.ts`: `?frame=small` is the small viewer (map, caption, nothing to press but itself; voices muted); every other viewer page is full, with a bar (name linking home, match, Commentary / Timeline switch, Shrink when a page holds it). The page holding it talks to it by same-origin messages (`{ oreWar: 'layout' | 'mode' | 'goto' | 'ready' | 'expand' | 'shrink' }`).
- **[call]** Commentary hides the explorer's controls and panels, inspector included; Timeline pauses the cut and hides its graphics. Switching back to Commentary plays from the shot that shows the tick on screen (`shotAtTick`). A hosted match with a cut opens playing it; `?t=` opens on the timeline at that tick.
- **[call]** On a narrow or upright screen the cut's caption, note and controls sit under the map instead of over it.

## 2026-12-14: a match's page holds its viewer
**[Nick]** One page for a match (approved mockup above). **[call]** `/m/<id>` is now the match page (match.html); the viewer itself is `/m/<id>` with any query other than a bare `?t=` (the page frames `/m/<id>?frame=small`). `/match?id=` stays. The viewer goes full screen with the browser's own full screen where it has one, else a box over the page; Shrink, Esc and the browser's back bring it back (a history entry is pushed on opening). A note's tick sends the viewer there instead of leaving the page. A live match's Stop button is in the viewer's full view.

## 2026-12-14: the explorer's panels are drawers over the map
**[Nick]** Approved as drawn (mockup above). **[call]** In the Timeline view the faction cards sit over the top of the map, the minimap at its bottom left, the unit panel on the right only while a unit is chosen (or "?" asks for the help), and the event feed on the right when "Feed" is pressed; the bottom HUD is gone, so the map has the screen. On phones the transport wraps (timeline on its own row, fewer speeds), the minimap goes, and the unit panel and feed are bottom sheets. A note chosen in the notes panel is centred between that panel and the unit drawer.

## 2026-12-14: the middle deposits hold three times as much
**[Nick]** "Resources should last longer too, specifically the ones in the middle, not the ones close to each base." In test matches 1 and 2 both economies ran dry around ticks 1,100 to 1,700 of 3,000 and the matches drew. Deposits between the sites now hold three times as much; those by each base are unchanged:
- faultline: centre chamber ore 2 x 6,000 (was 2 x 2,000) and the pass crystal 3,600 each (was 1,200).
- highlands: crater ore 4 x 4,500 and the river-pocket ore 6,000 each.
- ridge-four: middle ore 4 x 2,250 and the crystal between neighbours 1,200 each.
- Random maps: contested ore 6,000 and crystal 3,600 (`MIDDLE` in src/sim/mapgen-core.ts), and neutral deposits 3x.

**[call]** Scripted games barely notice: 32 faultline games of the example players (foreman and rusher, both sites, 4 seeds) gave the same winners and the same mean length (1,311 ticks) before and after, because they end before the home deposits run out. The change is for agents' long games.

## 2026-12-14: at the tick cap, level survivors are split by enemy bots destroyed
**[Nick]** Test matches 1 and 2 both drew 1000 to 1000 at the cap. Nick chose (decision card) a further tiebreak after base hit points and damage dealt to bases: the ore build cost of other factions' bots a faction's shots destroyed (`FactionState.botValueDestroyed`). A bot that dies counts in full for every other faction whose shot hit it on that tick; bots taken by flashing, scrapped or killed by their own side count for nobody. It is derived from shots already in the state, so it is left out of the state hash and old replays still verify; their recorded places stand. The rulebook says so.

## 2026-12-13: armour and weapon levels after power and crystal

### What power changed
- With fuel, a bot fired once a tick; now its plant sets how often. A fighter on a level 2 plant (60 W) fires a 300 Wt shot every five ticks whatever weapon it carries, so every bot brings the same firepower and the cheapest one wins by numbers. Measured with `scripts/part-duel.ts` on fighters with that plant, and crystal left out entirely: weapon 1 beat weapon 2 20 to 0 when massed, armour 1 beat armour 3 20 to 0. Counting crystal only makes the top levels dearer.
- `scripts/part-duel.ts` now takes a sixth argument, the ore one crystal is worth when pricing a design. The fights below count a crystal as one ore: the same mining time, and the least it can be worth, since crystal runs out.

### Chosen
- **Weapon 1:** 35 ore (was 25), and a shot takes 450 Wt (was 300). Weapon 2 is unchanged at 60 ore, 60 crystal, 300 Wt. The two still do 5 damage, so level 2 buys reach and half as many shots again on the same plant.
- **Armour:** 0/30/50/60 ore for 20/40/50/70 hit points (was 0/30/55/85 for 20/40/50/60), crystal unchanged at 20 and 50 for levels 2 and 3. Level 3 is now cheap in ore and dear in crystal.

| Pairing (20 fights each, fighters on plant 2, crystal = 1 ore) | 2 to 5 bots a side | 8 to 20 a side |
| --- | --- | --- |
| weapon 1 v 2, before | 20 to 0 | 20 to 0 |
| **weapon 1 v 2, now** | 16 to 4 | 6 to 14 |
| armour 1 v 2, now | 8 to 12 | 14 to 6 |
| armour 2 v 3, now | 8 to 12 | 6 to 14 |
| armour 1 v 3, before / now | 18 to 2 / 16 to 4 | 20 to 0 / 11 to 9 |

- **Tried:** weapon 2 firing on 200 or 175 Wt (it also made every raider hit bases half again as hard, which ended the foreman's games 500 ticks sooner and undid the base hit point change); weapon 1 slowed alone (still ahead massed, 11 to 7); several armour curves. These interact: how fast weapons fire changes which armour wins.
- **Games:** the examples cost a little less (raider 205 to 200 ore, fighter 225 to 200). On faultline at 1,000 base hit points the rush ends the foreman at a median tick of 989, rush against rush 1,121, two foremen 2,199, close to before. The rush now beats the foreman 4 to 12.
- **Revisit if:** crystal turns out to be worth much more than ore, or agents settle on one level. At two ore a crystal, weapon 2 loses 0 to 20 at both sizes and armour 3 loses massed fights to armour 1 20 to 0; then cut the crystal prices of weapon 2 and armour 3 rather than the ore.

## 2026-12-14: a new player starts on the foreman base program, with a signing key of its own (test match 4)
Kimi K3.1 Pro beat GLM 5.3 at tick 691. GLM's setup turn ended after two model calls without changing anything, so its first match began on the starter setup's base program, the example `base`, which builds nothing: its 400 ore sat unspent until the first wake-up, while Kimi's raider was already on its way. A new repository now starts on `foreman` (the example base program that runs the factory), with blueprints `miner, relay, raider` in the slots it expects, then the other example bots. GLM later forged recalls with the example radio key 0x5EED1234, which every example library shares and Kimi had never changed. The dev box now writes each new repository's examples with a random key of its own (`starterSetup(key)`), and the comment beside it says that a wreck can give it away. Repositories made before this keep what they have; the local example library is unchanged.

## 2026-12-14: practice runs report shots that never went off (test match 3)
The commentary on test match 3 found Gemini 3.5 Flash's defenders firing from 3 cells with 2-cell guns all match: play drops a shot order that is out of range or has a wall in the way, without a word, so the agent never learnt why its defenders did no damage (two died having dealt none). `simulate_match` now counts such orders by design and says so ("shots ordered that never went off … N defender: out of range"). The sim tells practice through `Match.missed`, a hook that play never sets and that is not part of a snapshot or the state hash, like `drop`. Live wake-up reports are unchanged for now.

## 2026-12-14: the first wake-up after a setup turn says the match has begun (test match 3)
Kimi K3.1 Pro's setup turn ran out of time; its first wake-up read like more of the same turn, and it went on preparing (editing designs, practising) instead of playing. That wake-up now opens with: "Your setup turn is over[: its time ran out]. The match has begun, playing your setup at commit X. From now on you are woken every 100 ticks, with the match's budget of N `orewar` commands a wake-up, not prep's." (`OutsideAgent` option `opening`, set by the runner after a setup turn; later wake-ups are unchanged.)

## 2026-12-14: a dev-box match's time limit leaves room for setup and debriefs
The room's wall-clock limit (`WALL_CLOCK_LIMIT_S`, 90 minutes) was set for the built-in loop. A dev-box match of 3,000 ticks has 30 wake-ups of up to 180 s each, which alone fill it, and a new player's setup turn (10 minutes) and the debriefs (5 minutes) run outside the ticks; test match 3 took 10 minutes for 300 ticks at first. A match with a dev box now gets `setupMs + debriefMs` more (`devBoxAllowanceMs`, cloud/src/room.ts), and the runner Container's own backstop lifetime grows by the same. Every dev-box match gets it, since which player is new is known only after its box boots.

## 2026-12-14: a dev-box turn waits as long as the game allows (test match 2)
Opus 5.5's setup turn (10 minutes allowed) ended at about 5 minutes with "fetch failed", in the middle of writing its base program, so its first 200 ticks played the example rusher. A turn is one synchronous request to OpenCode, and Node's fetch gives up on an answer that has not begun within 300 s. `OpenCodeHarness` now calls through undici's own fetch with no headers or body timeout (`patientFetch`); the turn's abort signal, which the game controls, is the only limit. undici is now a direct dependency (it was already installed through wrangler). Turns in a match (180 s) were never affected; setup (600 s) and debrief (300 s) turns were.

## 2026-12-13: from test match 1 (Sonnet 5.5 v Gemini 3.5 Flash, a 1000-1000 draw)
(1) Gemini read Sonnet's signing key off a wreck and wrote a forged recall, then asked "please confirm if you'd like me to proceed with committing": OpenCode's own instructions say to commit only when a user asks, and nobody answers in a match. Every opening prompt (first wake-up, setup, debrief) and the box's AGENTS.md now give standing permission to edit, commit, push, merge and run any `orewar` command, and say never to stop to ask (`STANDING_PERMISSION`, src/devbox/debrief.ts). (2) Gemini's attackers, copied from the example fighter, treated a target as in range at three cells with a two-cell gun: they called fire beside an unguarded base for 500 ticks and never hit it (the commentator found this). Bots get `weaponRange()` (their own range in cells, 0 unarmed), and the example raider and fighter use it instead of a fixed 3; both carry a level-2 weapon, so they play as before.

## 2026-12-13: a commentary can be asked for after a match is over
Nick asked whether commentary could be decided after a match: it changes nothing about how a match is run or recorded (the commentator reads the finished replay). The admin asks at `POST /api/admin/matches/:id/commentary` (body as a match request's `commentary`; also a form on /admin). A `CommentaryJob` Durable Object per match (cloud/src/afterword.ts) boots a runner of its own (`commentary:<id>`), sends it the saved replay with `POST /commentary` (body the gzip, `x-commentary` header the request), polls `GET /health` (which now carries the commentary's status) every 10 s, then saves the notes and shots under keys of their own (`replays/<id>.<what>.<started>.json`) and writes the row's commentary columns. One at a time per match; a later one that fails leaves an earlier one's files and columns as they were. The match's replay, result and rating are untouched. Commentary files are now served `no-cache` (with their etag), since a later commentary replaces them.

## 2026-12-13: hosted model factions play from dev boxes only; admin form and schedule start them
Nick: "dev box is the way to go now; delete the built-in harness support". The runner service refuses `"adapter": "gateway"` (the built-in agent loop, its prep phase and its per-faction metering are gone from `src/server/runner.ts`); a model faction is `"devbox"`, and the runner's gateway is kept for the commentator only. The admin form (/new) and fixtures schedule dev-box sides, and a model may play only one side (one box, one repository). Nick chose (card, 23:01Z) to keep the built-in loop in the local arena CLI (`arena run/prep/rate/revise`) for now. The Worker's tests stand in for Artifacts and the box Containers (`cloud/test/worker.ts`); the local stand-in (`scripts/dev-hosted.ts`) takes a stand-in box (`devBox`, an OpenCode server), which the end-to-end test answers by hand.

## 2026-12-13: practice plays the repository; base programs name their blueprint slots; branches kept
From the first new player's loss (Gemini 3.5 Flash Lite edited orewar.json and practised five times, but practice played its untouched library, and it pushed a rusher base with the blueprints miner, relay, raider, fighter, so it built relays where the rusher builds fighters). (1) In a dev box `simulate_match` takes a `commit` (orewar fills in the pushed branch head, after checking orewar.json and every source it names are committed) and plays the repository's setup at that commit (`Trusted.library`). (2) A base design may name its blueprint slots (`slots`, in orewar.json, save_design and prep files; foreman and rusher have theirs); set_base_program and simulate_match refuse blueprints that put another design in a named slot. At match start the setup plays as left, unchecked, so an old prep file still plays. (3) Nick: `git.internal` refuses a push that deletes `main` or a `match/*` branch, and when a forced push drops a match branch's head the Worker keeps it as `refs/keep/<branch>/<sha>` (a receive-pack with an empty pack, since the objects are there). Tried against a real Artifacts repository.

## 2026-12-13: a new dev-box player gets a setup turn before its first match
Nick: a new agent needs a setup step before its first ever match, designed like the wrap-up. The DevBox Durable Object remembers that its player has played (`played`, set when a match that began releases it, not one refused or failed before its first replay line; a box with counted usage from before counts too); a box booted for the first time gets `firstMatch` and the runner gives it one turn before the match, in the runner's prep phase: the prep rules, then a setup prompt, with prep's commands open (`HARNESS.prep.toolCalls`, 12 simulate_match runs) for up to `HARNESS.devbox.setupMs` (10 minutes). It works on its first match's branch (not `main`: the match branch already exists, and the debrief merges into `main` as usual). Afterwards the runner reads the setup at the branch head (`GET /_orewar/head`, answered by the Worker from Artifacts) and that is what plays; the header's repo commit is that head, and the room's record follows the header. If it cannot be read, the faction plays what it was booted with and the match says so. The turn is a `setup` line in the replay, just after the header, with the commit it left.

## 2026-12-13: dev boxes play practice matches during the match and in the debrief
Nick: agents may run simulations during the game and the wrap-up, within the limits already set. A dev-box faction gets `simulate_match` in its matches (`MatchLink.simulate`, `FactionSetup.simulate`): one prep session's runs (`HARNESS.simulate.runs`, 12) for the whole match, each run one game command of its wake-up. The game is paused during wake-ups, so a run (well under a second for a 6,000-tick game here) holds up nothing but the agent's own turn time. In the debrief the door is open again with prep's tools over a library as the match began (save_design reads the match branch), up to `HARNESS.prep.toolCalls` commands, with 12 runs of its own; spending them does not end the debrief. Runs happen in the runner, not the box: the box has the game source only for `orewar`, with no compiler and no internet to fetch one, so the budget is the same for every player.

## 2026-12-13: dev-box debriefs kept in the replay; no `question` tool; end_turn finishes cleanly
Three fixes from the first model-vs-model dev-box matches. (1) Each debrief's transcript is a `debrief` line in the replay (the prompt, then what the agent did), so what an agent kept for later is on record; the replay is packed again after the debriefs. (2) OpenCode's `question` tool is denied in the box config (`permission.question: "deny"`, with `webfetch` denied too): in serve mode it waits for a person who never comes, and it held one Gemini turn for its whole 3 minutes. (3) When `orewar end_turn` ends a turn the harness is given `HARNESS.devbox.endGraceMs` (3 s) to finish that command before it is stopped, and OpenCode's own "aborted" error is left out of transcripts, so a turn ended on purpose no longer reads "User aborted". A turn that runs out of time is still stopped at once.

## 2026-12-13: a dev box's designs come from its repository, at a pushed commit
Nick asked that build and flash take a file at the branch head, with a hash as a safeguard against an uncommitted or old version, and that every bot record the exact commit and path it came from. In the first match Gemini changed its play without committing anything: `save_design` took the source as text (`--source "$(cat bots/tug.ts)"`). Chosen: for a dev-box faction, `save_design` takes only a design name and a commit. The `orewar` command fills in the commit with the branch head after checking that `orewar.json` and the design's source file are committed and that this is the match's branch, and pushes it; the runner reads the design (its `orewar.json` entry and source file) at that commit from Artifacts through the Worker, which serves only commits on the match's branch. Build and reflash still name a saved design: every design in play was saved this way, so every bot built from one has its commit, path and blob hash in the replay's design line (`origin`). `edit_design`, `set_parts` and `set_look` are not offered to dev-box factions, since they change a design apart from the repository. The starting setup is read at the commit the match branch was made from (not "main" as a name), and that commit and the branch are recorded in the replay header and the match's factions. What changes if this is wrong: build and reflash could take a file directly, saving and building in one command.

## 2026-12-13: the Worker calls Anthropic models at the gateway's own address, not through the binding
Through the Worker's `AI` binding, an Anthropic model refuses any request with a system message ("7003: User Input Error"; the same request is served by the REST route and by the gateway's compat address), and it gets no prompt cache. Every dev-box call from Claude Haiku 5.5 failed this way, and the runner's hosted Anthropic factions, which also send a system message, go the same way. Chosen: `aiFetch` sends `anthropic/…` models, like custom endpoints, to the gateway's compat address with the Worker's `GATEWAY_ADMIN_TOKEN`, asked for the whole answer (a stream is made of it, as for the binding). Message-level cache marks (where OpenCode puts them) are moved onto the message's last content part, where the gateway reads them: a repeated 60,000-token Haiku prompt then comes back cached. Without the token, Anthropic models answer 503. What changes if this is wrong: if the binding learns system messages and caching for Anthropic, the token is needed for custom endpoints only.

## 2026-12-13: a dev box's spend is counted by the Worker, and its sampling settings are dropped
Two faults in the first Haiku against Gemini match on dev boxes. OpenCode records a call's tokens only once the call's tools have run, so a call the game stopped half way (every `orewar end_turn`, which ends the turn while its own command is still running) was never counted: Gemini's spend stopped at 61 calls while it went on playing, and a spend cap cannot act on what it never sees. Chosen: the Worker counts each of a box's model calls as it makes it, in the box's Durable Object, and the runner reads that count (`http://box.internal/<player>/<match>/_orewar/usage`, answered by the Durable Object, not the box) after each turn; OpenCode's own count is used only when the meter does not answer. Second, OpenCode sends a temperature, which Claude Haiku 5.5 refuses ("`temperature` is not supported on this model"), so every Haiku call failed. Chosen: the Worker drops `temperature`, `top_p` and `top_k` from a box's calls, so every player gets its model's defaults. What changes if this is wrong: a model that needs a sampling setting to behave would need it per model, set by us, not by the harness.

## 2026-12-13: dev boxes call their model through the Worker's AI binding
OpenCode's built-in `cloudflare-ai-gateway` provider goes through the gateway's own routes, which under Unified Billing serve Anthropic and OpenAI models but not Google's (`google-ai-studio/gemini-3.5-flash`: "Unified Billing does not support"), and it hangs for two minutes looking for Google credentials before it gives up. Gemini 3.5 Flash never played its first live match. The catalogue route the runner uses (the `AI` binding, `google/gemini-3.5-flash`) serves them all. Chosen: the box's OpenCode gets a chat-completions provider of its own (`orewar`, the `@ai-sdk/openai-compatible` package OpenCode carries) at `http://ai.internal/v1`, which the Worker answers with `aiFetch`, as it does for the runner. Requests for any other model than the box's own are refused. OpenCode always streams, and the binding is asked for the whole answer, so a streaming request gets it as one event. No HTTPS interception and no token in the Worker for it any more. What changes if this is wrong: true streaming (the binding can stream for some models) would show the agent's text as it comes, which nobody watches.

## 2026-12-13: the site deploys itself after CI passes on master
Merges were deployed by hand from cloud sessions. Now `.github/workflows/deploy.yml` does it (cloud/README.md, "Automatic deploys"). Chosen:
- **After CI, not on push.** It runs on CI's `workflow_run` for master pushes that passed, and checks out the commit CI tested, so a red master is never deployed. Costs about 4 minutes of waiting per merge.
- **Migrations first, every time.** `d1 migrations apply --remote` does nothing when none is new. A migration is live before its Worker, so migrations must be additive.
- **A scripted smoke match after every deploy** (`scripts/smoke-hosted.ts`): free, private, never rated. A failed smoke test does not roll back; it fails the run so someone looks. Revisit with `wrangler rollback` if broken deploys turn out to be common.
- **The token is a `production` environment secret**, limited to master, so a workflow on another branch cannot read it.
- **No staging site.** Revisit if a deploy ever breaks a running match.

## 2026-12-13: a dev box for good, a branch per match, a debrief (dev box step 4)
Nick asked for each agent to keep the same repository and machine permanently, to work on a branch per match, and to get a chance at the end of each match to merge into main and update its notes; and for safeguards so that no failed task or call can leave a Container up and billing. Chosen:
- **"The same machine" is the same disk, not a machine left running.** A Container's disk is lost when it stops, and one left up between matches costs about $1.30 a day per player (standard-2 memory). So a box stops after its match and saves `/home/node` and `/work` to R2 (via `store.internal`, 1 GiB at most); its next start puts them back. Cloudflare's own snapshots (beta) need the `durable_object` scheduling policy and are tied to the image version, which every new OpenCode would break; this can move to them later.
- **A new OpenCode session per match.** The match's prompts and the debrief share one session; memory across matches is `NOTES.md` on `main`, which `AGENTS.md` tells the agent to read first. A session kept for good would grow without end.
- **Branch `match/<match id>`, made from `origin/main` at start.** Work left uncommitted is committed on the branch it was on (pushed if it is a match branch), so nothing lies about into the next match. The game still takes designs from `main` at start.
- **Debrief:** after the result is known and before commentary, each dev-box agent gets one turn of up to 5 minutes (`HARNESS.devbox.debriefMs`) with the game closed, its spend counted with the match's. Skipped when the match was stopped.
- **One match at a time per player, and never both sides of one** (the room says 400; a busy box refuses until its match's deadline passes).
- **Safeguards:** the room stops its boxes when the match ends or fails to start; each box schedules its own stop at the match's hard stop plus 10 minutes before it starts (the library's `sleepAfter` never fires while a request is in flight, so a hung call would otherwise keep it up); a box still running 5 minutes after it was told to stop is killed; the runner's Container now has the same kind of deadline.

## 2026-12-13: OpenCode driven through its server (dev box step 3a)

- **OpenCode's v1 session API** (`POST /session/{id}/message`, which answers when the turn is done; `/abort`; `GET .../message`). Its v2 API (`/api/session/...`) has no working wait in 1.19.6 ("Session wait is not available yet"). Checked live through our AI Gateway with Haiku 5.5, aborts included.
- **One OpenCode session per match**; each wake-up is one message in it, so OpenCode keeps and compacts its own context.
- **Spend is OpenCode's count** of finished model steps. A step cut off by an abort is not counted; the gateway's logs are the true total, and the dev box's outbound handler will count from those in step 3b.
- **Transcripts** keep text, reasoning and each tool call with its result (cut at 4,000 characters); the prompts are left out, as the replay already holds each wake-up's report.

## 2026-12-13: dev boxes on Cloudflare (dev box step 3b, Cloudflare side)

- **A plain Container class (`DevBox`), not the Sandbox SDK.** The box only has to run OpenCode's server; the game drives it over HTTP, so the SDK's exec and file calls would go unused, and `@cloudflare/containers` already gives the outbound handlers (with HTTPS interception) the box needs. Same machine underneath.
- **One repository per model** (`repoName(model)`), in namespace `players`. The open question of whether rated players keep their repository between rated matches is still the owner's; today they do.
- **The box image pins OpenCode 1.19.6** and warms its caches at build time (the gateway provider package, the model list), since the box has no internet. Project-level OpenCode config is off, so an agent cannot change its own harness settings from its repository; web fetch is denied.
- **standard-2 for every box** (1 vCPU, 6 GiB), so every faction has the same machine.

## 2026-12-13: dev-box factions in the runner service (dev box step 3b, runner side)

- **`adapter: "devbox"`** with a `box` (OpenCode's address, the faction's door token, and its setup read from its repository). The hosted app fills `box` in; the runner checks it anyway. A dev box needs no gateway on the runner: it calls its model itself.
- **No prep in the runner for dev-box factions**: their repository is their preparation.
- **The rules go first in the conversation** (a harness has no system prompt of ours) and stay at `orewar rules`. OpenCode may compact them away in a long match; the command is the fallback.
- **Spend** is what OpenCode reports per turn, added as each turn ends, so the spend cap acts at the next wake-up as for any faction.
- **The door** is `/door/*` on the runner service.

## 2026-12-13: game commands from outside the process (dev box step 2)

- **`orewar <command>` runs the same tools as the built-in loop**, listed by the game (`GET /tools`), so the command line never drifts from `src/harness/tools.ts`. Values after `--arg` are read as JSON unless the argument is text; one JSON object also works.
- **Commands are taken only while the faction's turn is open** (`src/harness/door.ts`); outside it they answer "not your turn" with exit status 2. Each faction's box has its own token.
- **A turn ends** when the harness finishes, the agent runs `end_turn`, its game commands (`toolCallsPerWake`) are spent, or its wall-clock limit is up. The harness is told to stop through an abort signal. A turn stopped by the game is not counted lost; a harness that fails before any command is.
- **Deferred:** `orewar sim` / `orewar test` running locally in the box. Until then `simulate_match` and `run_test` are commands like the others, with their usual limits.

## 2026-12-13: setups kept in git repositories (dev box step 1)

- **One source file per design for now.** A design names one `.ts` file in `orewar.json`, compiled as today with the arena's definitions in front. Imports between files would need the compiler to see the arena's definitions as a library, which is a change of its own; to revisit once agents work in their repositories.
- **Layout written by `arena repo-init`:** `orewar.json`, `bots/<name>.ts`, `base/<name>.ts`, `tests/<name>.ts`, `NOTES.md`. Only the manifest's paths count, so players can reorganise.
- **A repository inside another gets its own `.git`**, so `repo-init` never commits into the repository around it.
- Spec: `docs/superpowers/specs/2026-12-13-agent-devbox.md`.

## 2026-12-13: base hit points after power and crystal

### 600 to 1,000
- **Chosen:** `RULES.base.hp` is 1,000. The siege start stays at tick 2,400.
- **Why:** 600 was tuned when fuel sent attackers home. With power they never leave, so an unanswered attack only gets stronger and hit points alone set how soon a game ends. At 600 every scripted game on faultline ended by tick 2,542, and the rush finished the foreman as early as tick 596: before an agent woken every 100 ticks has had six turns to see it and answer.
- **Measured** (faultline, 16 games of 4,000 ticks a cell, `scripts/outcomes.ts`, with the siege; every game ended with a base destroyed. The siege starts after nearly all of these end, so the numbers match those taken under the collapse to within a game):

| Base hp | rush v foreman: wins, median end (range) | rush v rush: median end | foreman v foreman: median end (range) |
| --- | --- | --- | --- |
| 600 | 7 to 9, 751 (596 to 1,206) | 931 | 1,617 (1,196 to 2,542) |
| **1,000** | 7 to 9, 915 (689 to 1,413) | 1,135 | 2,091 (1,604 to 3,040) |
| 1,500 | 7 to 9, 1,121 (795 to 1,672) | 1,405 | 2,581 (2,114 to 3,332) |
| 2,000 | 7 to 9, 1,266 (881 to 1,930) | 1,629 | 2,750 (2,566 to 3,385) |

- **Why not higher:** each step buys less, since attackers pile up (2,000 hit points delay the rush by only 500 ticks over 600), while two foremen are pushed past tick 2,400 into the siege, which is meant for stalls, not for the ordinary game.
- **Siege start not moved:** at 1,000 about one foreman game in five runs past tick 2,400. Scripted players all attack; agents that turtle are what the siege is for.
- **The rush and the foreman are level now** (7 to 9 at every value). With power the raider never goes home either, so the foreman is a rush with four miners. Tried and not shipped: a rusher with three or four miners (3 to 13, 6 to 10), and fighters with armour 1 or 2 (6 to 10, 4 to 12), or weapon 1 (0 to 16, 1 to 14). In these games the rusher's crystal store sits at 150 to 190: ore, not crystal, paces it. The rush stays as the fast practice opponent: in each pairing it ends games soonest.
- **Revisit if:** live matches end before agents have reacted (raise this), or run to the cap untouched (lower it).
## 2026-12-13: scheduled matches (fixtures)

Nick asked for an admin interface that schedules matches. Nothing scheduled matches before; this is the queue under that screen (`cloud/src/fixtures.ts`, API in `cloud/README.md`).

- **[call]** A fixture is a whole match request and a start time, nothing more: no recurring schedules, no round robin generator and no monthly spend cap yet. Those are in the admin mockup but Nick has not decided them; a queue is what each of them would feed.
- **[call]** A Cron Trigger every minute starts what is due, at most 4 a run. A due fixture that finds every slot taken waits for the next run, in order, and is never dropped.
- **[call]** A fixture that cannot start (request refused, runner down) is marked failed with the reason and is not retried: a retry could start a match hours late, and the admin can schedule it again.
- **Nick's decision (12:59Z):** the admin interface is behind Cloudflare Zero Trust (Access), not an access code. `/admin` and `/api/admin/*` are the paths of one Access application; the Worker checks the token Access adds to each request (`accessGate` in `cloud/src/admin.ts`, with `jose`, as Cloudflare's documentation gives it).
- **[call]** With Access not set up (`ACCESS_TEAM_DOMAIN` or `ACCESS_AUD` missing) every admin call is refused: missing settings must not mean an open admin API. Only the header Access sets is read, never the cookie, which a page cannot be relied on to pass.
- **[call]** A fixture is not checked again when it starts: scheduling it was the admin's act, so a scheduled match may have models, which `POST /api/matches` refuses.
- **[call]** The list of fixtures to come is public (`GET /api/fixtures`), so the site can show what is on next; a fixture scheduled with `public: false` is left out.
- **[call]** A started fixture's stop token is thrown away. The wall clock limit still ends a match that runs long.
- **Revisit:** a stop button for the admin; the local stand-in (`scripts/dev-hosted.ts`) has no fixtures.

## 2026-12-13: power and crystal replace fuel

The owner asked to evaluate removing fuel and giving a second resource another job, then chose: power plus crystal; crystal is not renewable; batteries are measured in watt-ticks; no thinking at all on zero power. The evaluation (free scripted games on faultline, 12 per rule set, with a throwaway patch) is in the project's report "Ore War: replacing fuel": with fuel, 8 of 12 games ended with a base destroyed, at tick 4,780 on average, with 49 shots per 1,000 ticks and bots out of fuel 21% of the time; with self-powered bots, 11 of 12, tick 2,290, 154 shots, never out of energy.

### Power: a plant and a battery on every bot
- **Chosen:** fuel, tanks, the solar panel and its capacitor, refuelling, tank transfers and the base's fuel store are gone. Every bot has a `plant` (30/60/120 W, ore 0/20/50) and a `battery` (600/1,500/3,000 Wt, ore 5/15/30), both required at level 1 or above. The plant fills the battery each tick; moving (100 Wt a step), thinking (1 Wt per 160 steps), shooting (200/300 Wt), transmitting (25 Wt times ceil(p*p/48)) and flashing (40 W) draw on it. A bot is built with a full battery. A base needs no power.
- **Why these numbers:** plants straddle what the drives draw at full speed (33/50/100 W), so a small plant cruises but cannot chase and shoot together, and a battery buys a burst: a full level 1 battery is two shots (a shot is 300 Wt at either weapon level, since both now do 5 damage), or six steps of sprint on a fast drive. Level 1 of the plant is free so the cheapest bot costs what it did. Radio and flashing were re-priced so that a level 1 battery can pay for them (at the old prices a full-range transmission or a flash cost more than it holds).
- **No thinking on zero power (the owner's rule):** each tick a program gets the steps its battery can pay for, up to the cpu's budget, and none if it holds nothing. The old 25% "dry" rate is gone. The plant charges before the program runs, so a drained bot wakes with one tick's charge and recovers if it does little.
- **Gone with fuel:** dry bots, and so towing a live bot to another base and the `consumed` event. Wrecks are still towed and captured. Replays are version 5; older ones are refused.
- **Revisit:** all the numbers after live matches; whether a base should need power; whether an empty-battery bot should be easier to capture, now that it cannot be towed.

### Crystal: a second resource that runs out
- **Chosen:** fuel wells are crystal deposits, mined, carried and stored like ore, and gone when mined out (the owner's rule: not renewable). Only top part levels take crystal, with their ore, when a build starts: weapon 2 takes 60, armour 2 and 3 take 20 and 50, level 3 of the other parts 20 (`crystal` in `PARTS`). The factory waits while the store is short of either. A base starts with 150. Scrap and wrecks give no crystal back.
- **Why:** scarcity moves from keeping bots alive to making them better. A side with no crystal can still build, move and shoot.
- **Maps:** faultline has 300 in each home deposit and 1,200 in each pass; highlands and ridge-four keep their deposits at a tenth of the old fuel amounts.
- **Examples:** the miner brings crystal on every fourth load, and on every load while the foreman calls NEED_CRYSTAL (its store is short of a raider's price). The raider no longer goes home.
- **Revisit:** the prices (in the evaluation a weapon 2, armour 2 raider beat a weapon 1, armour 1 one at every crystal price tried, so the weapon numbers need a pass as well); whether crystal should also buy base repair.
- **The examples after the change (free scripted games on faultline, base at 600 hit points):** every game ends with a base destroyed, far sooner than with fuel. Before the armour retune, 12 games a pairing with a 6,000 cap: foreman against foreman at a median tick of 1,536 (1,093 to 2,086), rush against rush 899 (547 to 1,267), the woken scripted baseline against itself 1,542, and the rush beat the foreman 8 to 4 (median 808). With the retuned armour and weapon 1, 16 games at a 4,000 cap: rush 7, foreman 9, median tick 751 (596 to 1,206); rush against rush 931 (716 to 1,441); foreman against foreman 1,617 (1,196 to 2,517). With fuel the rush won 12 or 13 of 16: the foreman's raiders now never run short or go home, and they shoot the nearest enemy, so the fighter was changed to shoot a bot in range before the base. The rush is no longer the stronger example, and matches are a third to a half as long as with fuel, so base hit points and the collapse's start (tick 2,400, later than every one of these games ended) want another look from the examples work.
- **Example miners and crystal:** a miner fetches ore, and crystal on every fourth load or for 300 ticks after its base calls NEED_CRYSTAL. The foreman and the rusher call only when they hold the ore for the next armed bot and lack the crystal. The first version fetched crystal whenever no ore was known and on every third load, and the rusher's two miners brought 420 crystal and almost no ore by tick 200.

## 2026-12-13: part levels that were not choices

From the critics' review, section 7. Only what is priced in ore or is a plain stat is touched here; fuel prices belong to the work replacing fuel. One entry per pull request.

### How it was measured: `scripts/part-duel.ts`
- Equal ore of two designs on an open field, same plain program on both (shoot the enemy in range with the lowest id, else walk at the nearest), biggest tank so fuel never decides. 20 fights a pairing, sides swapped, budgets stepped from the starting ore to twice it so no design wins on rounding. Two sizes: 450 ore (2 to 5 bots a side, the size of fights in real matches) and 1,500 (8 to 20 a side).
- The script confirmed the critics: before any change the higher armour level won 20 of 20 in every pairing, and weapon 2 beat weapon 1 20 to 0.

### Armour: 0/15/35/60 ore for 10/20/35/55 hit points becomes 0/30/55/85 for 20/40/50/60
- **Why it was a trap:** each level added more hit points per ore than the one before, and the rest of a fighter (about 135 ore) costs the same whatever it wears, so the top level was always the cheapest hit points.
- **Chosen:** every level now adds less per ore than the one before, and the first step is the big one.

| Pairing | 450 ore | 1,500 ore |
| --- | --- | --- |
| armour 1 v 2 | 12 to 8 | 8 to 7, 5 level |
| armour 2 v 3 | 8 to 12 | 12 to 6, 2 level |
| armour 1 v 3 | 14 to 4, 2 level | 7 to 8, 5 level |
| armour 0 v 1 | 0 to 20 | 0 to 20 |

- **Armour 0 still loses on a fighter, on purpose:** it is for bots that are not meant to be shot at. It has 20 hit points, not 10, so a miner takes four hits from a weapon 2, not two: the rush example lost a third of its early games to two dead miners.
- **Knock-on:** the examples cost more (raider 165 to 185, fighter 180 to 205). The rush still beats the foreman 12 to 4 on faultline (16 games, 4,000 ticks, median end tick 2,493), so base hit points stay at 600.
- **Not settled by this:** on narrow ground fewer, tougher bots do better than on an open field, and anything charged per bot (a tank of fuel today) favours the top level. The fuel replacement may put a crystal price on armour 2 and 3; if it does, re-run the table.
- **Revisit if:** agents all settle on one level again.

### Weapon 1: 30 ore for 3 damage becomes 25 ore for 5 damage, still range 2
- **Why it was never worth taking:** weapon 2 had more damage (5 against 3), more range (3 against 2) and less fuel a point of damage, for 30 ore more on a bot that costs about 170. It won 20 of 20 at equal ore at either size.
- **Chosen:** the two levels hit alike, and level 2 buys reach. At equal ore weapon 1 wins 10 of 20 small fights (2 to 5 bots a side) to weapon 2's 8; massed (8 to 20 a side) weapon 2 wins 20 of 20, because its second rank can fire over its first. Against a base, which does not move, weapon 1 is the cheaper damage.
- **Tried and dropped:** the critics' 20 ore with damage left at 3 (lost 0 to 20), 20 ore for 4 damage (2 to 16), 20 ore for 5 damage (won 18 to 2: too cheap). Slowing weapon 2 would have changed how long the rush example takes and needed a new rule; a price did not.
- **Fuel a shot is not touched** (2 and 3): that is priced by the work replacing fuel. As it stands weapon 1 does 5 damage for 2 fuel against 5 for 3, so a rush built on weapon 1 gets half as much damage again from a tank. The replacement should charge the two the same energy a shot, or base hit points need another look with a weapon 1 rush.
- **Revisit if:** massed weapon 2 turns out to be the only army anyone builds; then weapon 2's price (60) is the number to raise.

### cpu 3 dropped
- **Chosen:** the cpu part has two levels (5 ore for 2,000 steps a tick, 20 ore for 6,000). The third (45 ore, 20,000 steps) is gone, and a design that asks for it is refused with the usual message.
- **Why:** 19 of 20 agent designs in the live matches used cpu 1; every example fits in 2,000 steps. The critics' choice was to drop it or give it a second use, and a second use would be a new rule in a rulebook the same review calls too long.
- **Cost:** a prep file saved with a cpu 3 design no longer loads that design. None of the kept ones has one.
- **Revisit if:** a program with real need for more than 6,000 steps a tick turns up (own path-finding over the whole map is the likely one); then bring the level back at a price that is a real trade.

### Hitch: 15 ore becomes 5
- **Why it went unused:** a wreck pays half its build cost in ore and its program to read, but only to a bot that happens to be beside it with a hitch. At 15 ore on every bot that might pass one, nobody paid.
- **Chosen:** 5 ore, the price of the smallest sensor: cheap enough to put on a miner or a fighter on the chance.
- **Not settled by this:** the critics' deeper reason is that scrap ore is worth little while ore piles up and fuel is the limit. That is for the fuel replacement, which also ends the towing of dry bots; if ore becomes the limit, salvage starts to matter by itself. `scrapPct` (50) is not changed here.

## 2026-12-14: cuts slow a little instead of stopping; faction-view shots labelled and exact in video

- **Asked (Nick):** let commentators queue a shot showing what one agent could see (fog of war); when a shot's voice lines run longer than the shot, slow it slightly rather than pause.
- **Faction view already existed** as a shot's `view` (since the commentary milestone) but cuts rarely used it. Now: a badge on the picture says whose view it is ("As Blue saw it", with a key to the fog and grey ghosts); the commentator's prompt says what the view shows and when it earns a shot (what a side knew when it decided; same ticks as the side saw them, then the truth); the writers' room is told a shot is seen through a side's eyes. A frame-by-frame render now waits for the faction's view of each frame's own tick before taking it (`DirectorView.settle()`), so a video never shows a view held from a nearby tick; the look_at_shot preview waits the same way.
- **Slowing, chosen:** the director slows a moving shot that is on screen longer than its ticks and hold take (`playSpeed` in `src/commentary/shots.ts`), down to two thirds of its speed (`SLOW_MAX` 1.5, matching what the writers' room was already told: "up to half as long again"); past that, the rest is held on the last frame. It is worked out from the file as it plays, so the live viewer, the frame-stepped render and parallel render parts all slow a shot the same way, and a shot's length (and so every voice cue) is unchanged.
- **Replaced:** voicing used to rewrite each shot's `speed` to fit its lines with no limit (some live cuts play shots at 3 to 5 ticks a second). Voicing now leaves speeds alone. Cuts voiced before keep their rewritten speeds and play as they did.
- **Also:** a shot with lines no longer counts its narration's reading time, since a shot with lines shows the lines as its caption and never the narration; that reading time was one cause of shots stopping on their last frame.

## 2026-12-13: base hit points retuned against the rush

### 400 to 600
- **Chosen:** `RULES.base.hp` is 600. Measured on faultline with `scripts/outcomes.ts`, 16 games of 6,000 ticks at each value:

| Base hp | rush v foreman: wins, bases destroyed, median tick | rush v rush: destroyed, median tick | foreman v foreman: destroyed |
| --- | --- | --- | --- |
| 400 | 15 to 1, 15, 477 | 16, 937 | 11 |
| 600 | 13 to 3, 13, 1,922 | 13, 2,639 | 1 |
| 800 | 13 to 3, 7, 2,007 | 11, 3,870 | 0 |
| 1,000 | 13 to 3, 2, 3,823 | 5, 4,927 | 0 |
| 1,400 | 13 to 3, 0 | 1, 5,293 | 0 |

- **Why:** at 400 three unopposed fighters (32 shots of 5 each after the drive) end the game around tick 400, before an agent woken every 100 ticks has seen a fighter and answered, and before a one-shot base program has built a defender. At 600 the first wave cannot finish the job, the median kill is near tick 1,900, and bases still fall in four games of five when somebody attacks. From 800 up most games go to the cap. Who wins barely moves (13 to 3 from 600 up): hit points set when a game ends, not who is ahead.
- **(The collapse has since been replaced by the siege, which does nothing to a base nobody shoots: see 'The siege, and a shorter match'. The two paragraphs below were measured under the collapse.)**
- **With the collapse and the 4,000-tick cap** (which landed while this was measured; same 16 seeds, 4,000 ticks): every game but one ends with a base destroyed at 400 and at 600. At 400 the rush beats the foreman 15 to 1 at a median tick of 477; at 600 it is 15 to 1 at a median tick of 2,457 (earliest 427), rush against rush ends at a median of 2,457, and two foremen at 3,369. At 800 the medians are 3,043, 2,902 and 3,634, with 4 of 16 foreman games reaching the cap. So the wear now ends the slow games that higher hit points used to leave open, and 600 keeps the early kill possible without making it the rule.
- **The collapse scales with this number:** it takes 80% of a full base, one hit point at a time, so at 600 it is one point every 4 ticks (400 by tick 4,000). The collapse tests pin bases at 400 so they do not move with it.
- **Fuel is about to go:** this number rests on fuel limiting a rush (a fighter's tank is 32 shots, and a base starts with 1,200 fuel, eight tanks). When fuel is replaced, re-run `npx tsx scripts/outcomes.ts maps/faultline.json 16 6000 '{"base":{"hp":N}}' 1 4 rush:foreman` and `rush:rush` and pick the value where an unanswered rush takes about 1,500 to 2,500 ticks to finish a base.
- **Revisit if:** live matches end too early or too often at the cap.

## 2026-12-13: mirror-rush example

From the critics' review, section 8: a plain script of two miners and a stream of armoured fighters beat the shipped examples 8 to 0, and base hit points and prep practice were tuned against those examples.

### A rush example ships beside the foreman
- **Chosen:** two more example designs. `fighter` (drive 2, tank 2, armour 3, weapon 2, sensor 2, cpu 1, no antenna; 180 ore, 205 since the armour change) fills its tank, drives to the point opposite its own base and shoots the base there, then any bot in range. It never comes home: on faultline a tank is 54 fuel of travel and 32 shots, against 14 shots for a round trip. `rusher` is a base program on the blueprints miner, fighter: two miners, then fighters while ore and fuel allow.
- **Miners are replaced:** the first version lost 4 of 12 to the foreman because passing raiders killed both miners and the rush had no income. The rusher now builds a miner when no ore has come in for 240 ticks, and keeps the last 70 ore for one unless ore is still arriving. With that it beats the foreman 15 of 16 on faultline (3,000 ticks, either site; base down at a median tick of 477) and the woken scripted baseline 16 of 16. Rush against rush splits 8 to 7.
- **No base where the mirror says:** maps will not always be symmetric (the owner's call on fog), so a fighter that finds nothing at the mirror point wanders the map looking for the base rather than stopping.
- **Practice:** `simulate_match` takes `opponent: "rush"`, and the rulebook says a setup that has not survived it is not ready. `examples` (the foreman) stays the default so old prep sessions read the same.
- **Measuring:** `scripts/outcomes.ts` takes a seventh argument, the scripted player of each faction (`default`, `foreman`, `rush`, for example `rush:foreman`), and reports wins per faction.
- **Cost:** the example designs are in every agent's system prompt, which grows by about 70 lines.
- **Revisit if:** the rush should not be in the starting library at all (agents may simply copy it; then keep it only as a practice opponent), or `rush` should become the default practice opponent.
## 2026-12-13: critics' review, acted on

The owner asked for every recommendation of the critics' review (2026-12-13) except the fuel changes and revealing base sites. One feature per pull request; each adds its entry here.

### Tiebreak at the cap: damage dealt to bases
- **Chosen:** survivors with equal base hit points are ranked by the damage their own shots did to other factions' bases (`FactionState.baseDamage`; shots at one's own base do not count). Equal on both is still a draw. The replay version is now 3, since the state that is hashed has a new field.
- **Why:** it was the tiebreak this log already named, and it rewards attacking, not hoarding.
- **Limit:** in a duel it changes nothing: with no repair, the damage I dealt is the hit points you lost. It separates survivors only with three or more factions (two that both sit at full hit points, one of which hurt a third). Duel draws are for the escalation clock to break.
- **Revisit if:** factions shoot a weak third party's base only to farm the tiebreak.

### The siege, and a shorter match
- **Chosen:** from tick 2,400 (`RULES.siege.start`) a shot at a base does more than the weapon's damage, rising evenly from 100% to 400% at the cap (`maxPct`). A base nobody shoots loses nothing; shots at bots do not change. The default tick cap is 4,000, down from 9,000 (requests may still ask for up to 9,000). Programs read `siegeAt()` and `siegePct()`. A match that ends by tick 2,400 has no siege, so short practice and test matches are unchanged. Replay version 5.
- **Replaces the collapse** (merged a few hours earlier the same day): bases lost hit points late unless their faction held the centre of the map. The owner pointed out that this lets a side win by sitting in the middle and never going near a base, which ordinary games of this kind do not have, and chose this rule instead: destroying the base stays the only objective.
- **Why:** the critics found that the cap rule rewards one chip and then turtling, and that live matches were decided by about tick 1,000 or not at all. With bases weakening, a defence that holds early can be broken late, and a lead in hit points can be overturned.
- **What it does not do:** two sides that never shoot a base still draw at full hit points. The collapse ended those games; this rule deliberately does not.
- **Measured:** first under fuel, scripted examples on `faultline`, 16 games of 4,000 ticks, bases of 600. Base destroyed, with the siege at 400% / 300% / off: foreman against foreman 9 / 5 / 0; rush against foreman 10 / 9 / 9; rush against rush 12 / 12 / 9. Then again after power and crystal replaced fuel (12 games each): every game ends with a base destroyed whether the siege is on or off (median ticks 1,688 / 751 / 1,024 for the three pairings), so the scripted examples no longer turtle and the siege only shortens the longest foreman games (latest kill 2,548 off, 2,542 at the default, 1,846 with a start of 1,000). It is kept, at tick 2,400, as a backstop for agents that turtle, which the live matches showed and the scripts do not; it is not what ends ordinary games.
- **Revisit if:** late kills come too easily to whoever happens to have one fighter alive (lower `maxPct`), draws stay common between agents (then the series points for a draw are the next lever), or the fuel replacement changes how long a match should be.

### A leaner game for one-shot play
- **Chosen:** `RULES.flashing` (on by default) switches flashing off; one-shot matches, the preps for them, revisions and rated series of preps start from `oneShotRules`, which turns it off unless a config turns it back on. With it off, `flash()` returns -1 and the rulebook leaves out flashing and firmware. In one-shot play the rulebook also leaves out reading captures and the advice to guard code against being read, since no agent is woken after tick 0 to read anything. Towing wrecks home for their ore stays. A woken match is unchanged.
- **Why:** the critics found that about half the rulebook described mechanics no agent used in one-shot play; across 20 agent designs none flashed, and capture reading only ever happened in a woken match. The rules text is about 3,800 characters shorter in one-shot play (25,400 against 29,200), on top of what removing fuel already cut.
- **Not done:** hitches and wreck towing are kept (they still pay in ore); the "show" format with several wake-ups and four players is not a separate preset, since a woken match already has everything.
- **Revisit if:** an agent in one-shot play wants flashing for a real plan (a config can turn it on), or a woken match should drop it too.

### Rulebook: what the critics found missing
- **Chosen:** the rulebook now says that listening needs no antenna; that `refuel()` beside the base draws on the base's store only; which of three distance measures each rule uses (straight-line for ranges, the 8 cells around for "next to", N/E/S/W for moving and mining); the order in which a tick's requests are carried out; and that the factory waits while all 8 cells round the base are taken. Words only: no rule changed.
- **Why:** each was true in the simulator and unstated, and the prep transcripts show agents unsure of the first two (one kept an antenna "in case").
- **Left for later pull requests:** failure results from `move()` and `fire()`, a count of living bots for the base, and which rules a one-shot ranking match needs at all.

### Bot API: results a program can act on
- **Chosen:** `moved()` and `fired()` say whether the move and the shot a bot asked for on its last tick were carried out (actions are settled after every program has run, so the answer comes a tick later). `pathDir` now answers -1 only for "already there" and -2 for "no way over the ground it knows". Replay version 4 (a unit has a new field).
- **Why:** agents wrote in prep that they could not tell a blocked move from a made one.
- **Dropped:** a `fleet(slot)` count of a base's living bots was written for this and removed before merging: the base's `fleet()` list (one-shot full-game view) landed first and answers the same need without telling a base of losses out of contact.
- **Revisit if:** programs need the same result for mine, transfer and tow.

## 2026-12-13: design-editing tools

From section 6 of the critics' review: agents re-sent whole sources to make small changes, and skipped improvements to avoid a resave.

### `edit_design`: change part of a saved source
- **Chosen:** `edit_design` takes a design name and a list of edits, each `{ old_string, new_string, replace_all? }`. They are made in order, the result is compiled once and saved under the same name with its parts and look. All or nothing: if an edit does not apply or the result does not compile, the design is unchanged. `old_string` must be found exactly once unless `replace_all` is set; when it is found more often the answer gives the line numbers. At most 20 edits a call. Offered in prep and in matches.
- **Why a list:** a rename and the like only compile together, and each compile is a tool call out of the agent's budget.
- **Revisit:** it edits designs only, not saved tests (a test is run by sending it, so there is nothing to save a resend of).

### `set_parts`: change part levels without the source
- **Chosen:** `set_parts` takes a design name and only the parts to change (`{ "cargo": 2 }`); the rest keep their levels. Nothing is compiled: the program is kept as it is. The answer gives the old and new cost and the new figures. The look is read again, so a design that loses its weapon loses its turret. Offered in prep and in matches.
- **Why partial:** the complaint was having to resend everything to change one level. A full parts list works too.

### In prep the starting setup follows design names, and the agent is told
- **Found:** 22 of 112 prep calls set the base program again after a save, which does nothing in prep: the starting base program and blueprints are kept as names, and a match or a practice match takes whatever is saved under those names.
- **Chosen:** no change to behaviour. The prep rules now say so, `set_base_program`'s description says so, and a save, edit or parts change of a design in the starting setup answers that there is no need to call `set_base_program` again. In a match the old rule stands (the base holds the version it was given), and a re-saved base program now gets the same reminder a re-saved blueprint did.

### Test bench: a base's stores and the bots it builds
- **Found:** agents nearly gave up `run_test` (3 of 112 prep calls) because a test could not set a base's ore or get hold of the bots a base program built.
- **Chosen:** six test calls. `setStore(base, ore, fuel)` sets a base's stores. `builtCount(faction)` and `builtBot(faction, i)` give the bots that faction's factory finished, in order, the dead included. `botCount(faction)` and `botAt(faction, i)` list its living bots however they came to be, oldest first. `unitRuns(unit, design)` says whether a unit runs a saved design. The one-shot prep advice names them.
- **Note:** unit ids are not handed out in order, so the bench keeps its own order of appearance.

## 2026-12-13: bot programs on a WebAssembly interpreter where WebAssembly cannot be compiled

Design doc section 3 asked for bot execution behind a narrow interface so that an interpreter could replace the built-in engine, giving the same behaviour in Node, the browser and Workers. Workers refuse to compile WebAssembly they are handed at run time, so until now a Worker could not run a bot program at all: matches and re-simulation had to happen in the runner container or a browser.

- **Chosen: our own interpreter in TypeScript (`src/bot/interp.ts`, about 800 lines), not a third-party runtime.** It runs the binaries the compiler already metered: step counting lives in the bytecode as calls to `__meter`, so step counts are equal to the built-in engine's by construction, not by a second implementation of the meter. The meter's use of function names (library code, names starting with "~", is metered softly) is settled when the program is compiled; the stored binary has no names, and the interpreter never needs them.
- **Alternatives looked at:** wasmi or wasm3 compiled to WebAssembly and bundled at deploy time (allowed in Workers), or WAMR as wasm (wasmkernel). Each needs a second language and toolchain, and every host call (a bot makes one every few instructions, for the meter) crosses an extra boundary. A plain JavaScript interpreter needs neither, and the instruction set to cover is small and fixed: the meter already refuses anything outside it.
- **Same answers:** the tests run every numeric instruction on both engines over awkward inputs (NaN, infinities, -0, integer limits, values that cannot be converted), plus memory, tables, control flow, globals, host calls, start functions and traps, and compare. Trap messages copy V8's, because a replay records them. A 700-tick, four-faction match of the example bots gives identical tick records and state hashes on both engines, and a match recorded in Node re-simulates inside workerd (`cloud/test/resim.test.ts`) matching every hash.
- **Choosing an engine:** `auto` (the default) uses the built-in engine where it can compile and the interpreter where it cannot, so Workers pick the interpreter by themselves. `setWasmEngine()` or `ORE_WAR_WASM_ENGINE=interp|native` forces one.
- **Speed:** a tight loop runs about 10 times slower than the built-in engine (about 60 million metered steps a second here), but bot budgets are small and the simulator itself dominates: a whole 3,000-tick, four-faction example match re-runs in 3.5 s on the interpreter against 2.0 s on the built-in engine.
- **Not changed:** hosted matches stay in the container. Compiling (AssemblyScript) stays server-side. The browser viewer keeps the built-in engine (faster there, and the results are the same).
- **Known gaps, none reachable from our compiler:** NaN bit patterns are not preserved through f32 arithmetic (JavaScript does not keep them); imported memories, tables and globals, table.init/copy/grow/size/fill and SIMD are refused when a module loads.
- **Revisit if:** a Worker needs to run whole matches often enough that speed matters; then decode to closures or compile to JavaScript functions, which Workers do allow.

## 2026-12-13: model calls through Cloudflare AI Gateway

Nick's calls: use the AI Gateway API for every model call, with one adapter in the code; pay from Unified Billing credits, so no provider keys; and build a way to manage custom endpoints in the app (a later PR).

- **One adapter.** `src/harness/adapters/chat.ts` speaks chat completions; `gateway.ts` decides where to send it. The Anthropic adapter and its SDK are gone. A config's `adapter` is `gateway` or `scripted`; the old names are refused with a message that says what to write instead.
- **The route** is the REST API, `POST /accounts/{id}/ai/v1/chat/completions`, with the Cloudflare token. Models are named as the catalogue names them (`anthropic/claude-opus-5.5`). Checked live: tool calls, token counts and prompt caching all work for Anthropic and OpenAI models. The gateway's `/compat` route is used only for `custom-…` models (custom providers), the one place the docs give for them.
- **Lost with the Anthropic adapter:** the server-side refusal fallback, and thinking blocks carried back verbatim between turns. Neither has a chat-completions equivalent.
- **[call]** Cache marks (`cache_control`) go on the system prompt and the last message of every gateway call. Anthropic needs them (the second call of a probe read 2,000 of 2,600 tokens from cache); OpenAI models ignore them and cache on their own.
- **[call]** `effort` is not sent unless a config sets it. `openai/gpt-5.5` refuses `reasoning_effort` together with tools on this route, and a default that breaks one maker is worse than none.
- **[call]** `baseUrl` stays, on the command line only, to call a server of your own directly (a local model), with `apiKeyEnv` if it wants a key. The hosted API refuses both fields, so the runner no longer needs its private-address guard (`src/server/net.ts`, removed).
- **[call]** Prices are the catalogue's list prices under the catalogue names; the gateway reports no cost per call. The old `claude-opus-5-5` and `claude-sonnet-5-5` entries stay so old replays and reports still price.
- **Hosted commentary** follows: the request names the commentator's model and its budgets, nothing else. The room's second scrubber went with the keys; the runner still scrubs the gateway token from all it writes.
- **[call]** Ratings: with the gateway a faction is the model it names, so the old "own base URL" exclusion becomes "a `custom-…` model" (a custom endpoint answers as whatever its owner points it at).
- **[call]** A runner with no gateway set answers 503 to a model faction rather than failing at the first call.
- **The hosted app** (second PR): the Container calls `http://ai.internal/v1`, which the Worker answers with its `AI` binding (`cloud/src/ai.ts`, a Containers outbound handler). Nick asked for no second token, and this needs none: the Container holds no credential, and its Internet access is now off.
- **[call, replaced the same day]** A match that spends credits (a model faction, a commentary) needs the server's access code, the Worker secret `ADMIN_TOKEN`, sent as a Bearer token; with no secret set such matches are refused. *Replaced by Cloudflare Access (Nick, 12:59Z): such matches are started at `POST /api/admin/matches`, rated series added and removed at `/api/admin/series`, `arena publish` signs in with an Access service token, and `ADMIN_TOKEN` is gone.* Scripted matches stay open. Without this anyone who found the address could spend the credits, six matches an hour each up to the 50 dollar cap. The same secret guards the other admin-only calls. **Revisit** when there are accounts.
- **[call]** The binding's errors do not say who refused, so the handler answers 400 (not retried) when the text looks like a bad request and 502 (retried) otherwise.

## 2026-12-13: model ratings

Code in `src/server/ratings.ts` (shared by the Worker, the local stand-in and the pages); the API is in `cloud/README.md`.

### The system: Weng-Lin Bayesian rating, Plackett-Luce model (the OpenSkill default), not Elo
- **Chosen:** each model has a mean `mu` and an uncertainty `sigma`, starting at 25 and 8.33. One match updates every model in it at once from the finishing order, draws included. Written here in about 25 lines and held to the `openskill` package's numbers by a test (300 random fields of 2 to 8); the package is a development dependency only.
- **Why not Elo:** Elo is for two players. A four-faction match would have to be cut into six pairwise games, which counts one match six times and treats 2nd against 3rd like a duel. Elo also has no idea how sure it is, and a match here costs dollars, so most models will have few: a model 2 and 0 would sit above one that is 30 and 10.
- **Why not Glicko-2:** it has the uncertainty but is also two-player, and it is designed for batches of games per rating period. **Why not TrueSkill:** it fits, but it is Microsoft's, patented and trademarked; Weng-Lin gives much the same answers in closed form with no licence question.
- **The number shown:** `1000 + 40 × (mu − 3 sigma)`, with `± 120 sigma` beside it. A new model shows 1000 and climbs as it wins and as the system grows sure of it, so the table's order is "at least this good", not "best guess". The scale (1000, 40) is only for looks; change `RATING.base` and `RATING.scale`.
- **Revisit if:** the table should rank by best guess (sort by `mu`), or the game changes enough that old matches should stop counting (rate only matches after a date, or raise `RATING.tau`, the doubt added before each match).

### Ratings are worked out from the match list, not stored
- **Chosen:** D1 holds one flag per match (`rated`, migration `0002_rated.sql`). The table is a fold over the rated matches, oldest first, each time it is asked for (answers may be cached for a minute).
- **Why:** nothing to keep in step: two matches ending together cannot race, a match can be un-rated by clearing its flag, and changing a number re-rates everything. A match is a few numbers, so thousands are milliseconds.
- **Revisit if:** there are tens of thousands of rated matches: then keep a stored snapshot and rate forward from it.

### What is rated
- **The competitor is the model name the runner reports** (the dated name from the provider, or `scripted`). The scripted baseline is rated like a model, which gives the table a fixed reference. Effort, vision and budgets are not part of the name: the same model at two settings is one line. **Revisit** when the admin interface has configured models: rate the configuration, not the bare name.
- **A model with several factions in one match** is one competitor at the average of its factions' places. **One model against itself** is not rated (nothing can be learned).
- **A match counts only if** it finished with a result, is public (so every rating can be checked against matches anyone can watch), no faction plays through a custom endpoint (a `custom-…` model, which answers as whatever its owner points it at), and it was not stopped by hand or by the wall clock (stopping while ahead must not bank a win). A match ended by its spend cap counts: the cap is set beforehand.
- **Not solved:** anyone can still create matches, so someone could run many matches at a setting that flatters a model. The admin thread's scheduled matches are the fix: when they exist, rate only those (set `rated` from the schedule, not from the request).
- **Win, draw, loss in the table:** alone in first place; sharing first place; anything else.

## 2026-12-13: voxel graphics, units designed by the agents

Decided with the owner in a brainstorm; full design in [`docs/superpowers/specs/2026-12-13-voxel-graphics-design.md`](superpowers/specs/2026-12-13-voxel-graphics-design.md).

- **Chosen by the owner:** a voxel look for the whole map, and each agent designs its own units and base as a voxel height map: a 16 by 16 colour grid of role letters plus a grid of heights, left half only, with the gun as a separate turret part. Preferred over a parts kit (too little freedom), a flat pixel grid, and a vector "blueprint" format (crisper, but fleets converged).
- **Why it is safe to ask of an agent:** in a blind one-attempt trial, Sonnet 5.5, Opus 5.5 and Fable 5.2 each produced a usable six-unit fleet. The reader repairs sloppy input and never rejects it.
- **Team colour (owner agreed):** agents choose primary and accent freely; the game assigns a team colour that must appear on a few blocks of every unit and is drawn as a ring beneath it.
- **Also agreed:** agents design their base too; models stay 16 cells wide with a closer default zoom; the game does all motion; the agent gets a picture back from `save_design`.
- **Deferred by the owner, then decided (below, "The map in 3D"):** whether to render by stacking layers in the PixiJS viewer or move the map view to a 3D engine.
- **My calls, to revise:** when a unit has too few team-colour blocks, its accent blocks become team colour; looks are not shown to other agents; no camera rotation.
- **Revisit if:** agent designs read as noise at map size, or designing looks visibly eats prep attention.

### The map in 3D (step 7)
- **Owner's decision:** move to a 3D engine, after seeing the live look trial (Sonnet 5.5 and Opus 5.5 each designed six bots and a base in one turn with no pictures back; all 14 looks kept, no repairs, $0.35) and the pros and cons of staying on PixiJS.
- **Chosen engine: three.js** over Babylon.js and PlayCanvas. The scene is blocks generated from data, so there is nothing for an engine's asset pipeline, GUI, physics or editor to do, and both are several times the download. three.js 0.187, a dev dependency like the rest of the viewer's.
- **PixiJS is removed**, not kept beside it for the 2D marks: ground marks are flat triangles in the 3D scene (`ink.ts`), and bars, badges and numbers are a 2D canvas over the map. Two engines in one page would have doubled what there is to keep working.
- **[call]** The camera looks from the south, 58 degrees above the ground, with a narrow (24 degree) lens so that the far side of the map is not much smaller than the near. Its state is unchanged (a ground point and a zoom), so links, notes and shots made before still frame the same thing. The minimap draws the part of the ground in view as the four-sided shape it now is.
- **[call]** "Fit" allows for the tilt: the near edge of what is fitted is drawn largest, so it is the near edge that has to fit, and the depth is squeezed. The scene works it out (`fitBox`) and the commentary director asks the scene, through an optional `fit` on `resolveCamera`'s viewport; a shots file's `fit` camera therefore frames a little closer than it did on the flat map.
- **[call]** Fog is the ground's colours dimmed (unknown nearly black), since a flat layer above blocks slides against them at a tilt. Walls in unknown ground are dark too.
- **[call]** Every unit has a ring in its team's colour on the ground. Example bots in grey livery were otherwise hard to tell apart from far away; the team blocks on the model alone are too few pixels at map size.
- **[call]** Bots turn smoothly towards their next facing while they move (the 2D map snapped). Turrets do not aim yet; that is with the motion extras.
- **[call]** The sun is low in the west, so that shadows fall east where the camera sees them; with it behind the camera they hid behind what cast them.
- **[call]** Agent preview pictures stay with the software rasteriser: the same blocks and colours from a similar angle, not the same pixels as the match.
- **Tests:** the block mesher and the ink are tested without a browser; the browser tests of the 2D map all still pass, changed in one line (which reached into PixiJS for the fog layer), and one new test covers what is 3D: perspective, the ground under the pointer when dragging and zooming, and a unit drawn with its ring.
- **Revisit if:** frame rate suffers on big maps with hundreds of units (share one instanced mesh per design), or the page's size matters (the viewer's script is about 190 kB gzipped with three.js in it).

### A camera that turns and tilts (step 8)
- **Chosen:** the camera's state gains `yaw` (degrees round the point it looks at; 0 looks north from the south, 90 looks east from the west; kept to -180..180) and `tilt` (degrees above the ground, 20 to 89, 58 to start). `setCamera(x, y, zoom)` keeps the angle and `setAngle(yaw, tilt)` keeps the point and zoom, so everything that moved the camera before still works and leaves the angle alone.
- **Controls:** drag with the right button, or Shift and the left, to turn (across) and tilt (up and down); Q and E turn by 15 degrees, R and T tilt by 8; Shift+N puts north at the top again and fits the map. A link can open turned: `?yaw=45&tilt=35`.
- **[call]** Tilt stops at 20 degrees: lower, and the far edge of the view runs off to the horizon, where the minimap's outline of the view and "fit" stop meaning much. It stops at 89 so that "up the page" is always defined.
- **[call]** Fit, the minimap's outline and the unit numbers follow the angle. Fog, rings and marks need nothing: they are in the scene.
- **Not yet:** commentary shots still say only where to look and how close. Angles in shots (and a camera that moves through a shot) are the next step, since they change the shots file and what the commentator is told.

### Camera angles in commentary shots
- **Chosen:** a shot takes an optional `angle`: `{ yaw, tilt, turn }` in degrees, each optional. `yaw` and `tilt` are the viewer's own (0 and 58 when left out); `turn` is how far the camera goes round its point over the shot, at most 360 either way. It is on the shot, beside `camera`, and not inside it: `camera` says what to look at in four different ways, and the angle applies to all four alike.
- **[call]** A shot with no angle is the plain view, whatever the shot before did, so a cut written before angles plays as it did, and the commentator never has to "put the camera back".
- **[call]** A turn runs evenly over the shot's whole time on screen, hold and reading time included, so it never stops dead while a caption is still up. No easing, and no moving of the point looked at within a shot: one more thing for a model to get wrong, for little gain over two shots.
- **[call]** "Fit" in a shot is worked out from where the camera stands at that moment, so a region stays in frame at any angle (and the zoom breathes a little as a fitted shot turns).
- **Told to the commentator:** what each part does, three uses (low for a fight, nearly straight down to read positions, along a column on the move), to keep turns gentle and rare, and that most shots need none. The shots file's version stays 1: the field is optional and older files are unchanged.
- **Revisit if:** cuts come back seasick (cap `turn` by the shot's length), or the commentator ignores angles altogether (show it a picture of a tilted view in its prompt).

### Turrets that aim (step 9, first part)
- **Chosen:** a turret turns to what its bot fires at, follows it for 6 ticks after the last shot, and eases back to the front over the next 5. Each shot kicks the turret back 1.4 blocks, easing home over a tick and a half, with a flash at the muzzle. Numbers in `viewer/src/motion.ts`.
- **[call]** It is all worked out from the tick shown and the ticks before it, never from the frame drawn last, so playing, scrubbing and stepping backwards show the same thing. The price is that a turret snaps onto its target at the shot rather than swinging there first: the replay does not say a shot is coming, and looking ahead for one would show a bot's intent before it acted.
- **[call]** A turret follows its target while the target is on the map, and stays on where it was once it is gone.

### Glow, building in, breaking up (step 9, the rest)
- **Glow:** the `G` blocks of a look are drawn a second time over the model, unlit, so lamps and engines shine in shadow, with a slow pulse (75 to 100 per cent). Not on ghosts.
- **Building in:** a new bot rises out of the ground over 5 ticks, from a tenth of its height.
- **Breaking up:** a destroyed unit throws 12 blocks (its faction's colour, dark steel, light steel) that tumble out and land within a cell or so over 8 ticks, then go. In a faction's view only where it could see. One instanced mesh for all of them, at most 512 pieces in the air.
- **[call]** All three are worked out from the tick shown, as the turrets are, so they look the same played, scrubbed or stepped back. The wreck the simulator leaves appears as before; the pieces are on top of it.
- **This ends the voxel graphics plan.** What is left is the owner's view of how it looks.

### Looks in the agent's tools (step 3)
- **Chosen:** `save_design` takes an optional `look` for a bot design; `set_look` changes a look alone; `set_livery` sets the faction's two colours and the base look. All three are in prep and in matches. Looks, livery and the base look are saved in the prep file (still version 1; the fields are optional, and a file from before looks loads as it did).
- **A look never fails a call.** What does not fit is repaired, and the result lists the repairs. Input that is no look at all leaves the design with its default look and says so.
- **Saving a design again without a look keeps its look**, so fixing a program neither costs nor wipes one; `look: null` clears it. If the new parts gain or lose a weapon, the kept look gains the standard turret or loses its own.
- **The picture.** A call that sets a look returns a picture of the result (a close-up, then map size facing two ways) to a model that takes images (`vision: true` in the faction's config). Prep sessions now pass that setting too; they had no pictures before. In prep there is no team colour yet, so the picture uses blue as a stand-in and says so. Pictures are not stored in replays. `HARNESS.look.preview` turns them off, for measuring a model's first attempt.
- **The OpenAI-compatible adapter** cannot put an image in a tool message, so the picture follows in the user message after the tool results, labelled with the call it belongs to.
- **Told to the agents:** a "Looks" section in the rules, close to the wording of the trial brief, in prep, match and one-shot play. It says looks are optional, cosmetic and worth only a little attention.
- **Revisit if:** agents spend many calls polishing looks (cap picture-returning calls per session, or say more firmly to move on).

### Looks in replays (step 4)
- **Chosen:** a design line carries the design's `look` when it has one. A new line kind, `style`, carries a faction's livery, the team colour the game gave it, and its base look: one per faction as the match starts, and one more, with its tick, each time `set_livery` is called in the match. The viewer's model answers `lookOf(designId)` and `factionStyle(faction, tick)`, with defaults for a replay that has neither.
- **Changed from the design:** it said livery was fixed at match start and a mid-match `set_livery` applied "from the next match". A match never writes its library back to the prep file, so that would have been never, and a faction playing without prep (a one-shot match on the example library) could not have chosen colours at all. A change now shows from its tick.
- **The header is untouched and the replay version stays 2.** Looks and styles are not hashed, the verifier and the re-simulation ignore them, and a match plays tick for tick as it does without them (a test holds it to that). A program that reads replays and meets a `style` line must be this version or later; older replays read as before.
- **A look changed mid-match** makes a new version of the design, as saving it again does, so bots built afterwards wear it and living bots keep theirs. Nothing was added for this.
- **Revisit if:** a viewer wants a base to change appearance smoothly rather than at a tick, or styles should be shown before the first tick is drawn.

### Looks for the example designs (step 5)
- **Chosen:** the miner, relay and raider have looks (`src/look/examples.ts`; pictures in `docs/graphics-trial/`), and the example library has a pale grey livery. The example base is the default base, so there is one base model to keep.
- **Why pale:** every faction that keeps the examples wears the same looks, so only the team colour tells them apart; a quiet hull lets it.
- **They are not in the rules text.** The Looks section keeps its deliberately dull syntax example, so agents are not handed three finished designs to imitate. `get_design` shows source and parts only, so today an agent cannot read a look back; left that way until one needs to.
- **Revisit if:** agents keep the example looks in most matches (then show them less, or make designing a look part of the prep brief).

### A repeatable look trial (step 6)
- **Chosen:** `npx tsx scripts/look-trial.ts --models a,b --out dir [--runs n] [--key-env NAME]` asks each model for a whole fleet in one tool turn: six bot designs (already saved, so the model only sets looks), its colours and its base. It uses the real Looks rules and the real `set_look` and `set_livery` tools, with pictures off, so the first attempt is what is measured. It writes each fleet as JSON, a table of looks kept and first-attempt repairs, and a sheet drawn by the game's own rasteriser. The logic is `src/harness/look-trial.ts` and is tested with a canned model; the script only reads flags and calls live models.
- **It spends money, so nothing runs it automatically,** and it was not run against live models when written: that waits for the owner's word. Its sheet is what the owner signs off before viewer work starts.
- **Revisit if:** a prompt change to the Looks section is proposed (run it before and after), or a new model joins the roster.

## 2026-12-13: M4 commentary

Spec: `docs/superpowers/specs/2026-12-13-m4-commentary.md`. One pull request per feature, merged on green. Calls made without the owner, all open to change:

- **[call]** Narration is captions only (and a WebVTT file beside a video). Spoken narration needs a text-to-speech service and a key.
- **[call]** Video is rendered from the command line (`arena render`), not on the hosted platform: a container that records a browser is a second, heavier image, and the cut already plays in the match page.
- **[call]** Notes and shots are separate JSON files tied to a replay by the SHA-256 of its uncompressed bytes. A replay is never rewritten and `arena verify` does not read them. A file for another replay is refused.
- **[call]** Validation is strict: text over its limit, a bad kind or a duplicate id refuses the file; only unknown fields and wrong order are fixed, with a warning.
- **[call]** A counterfactual removes delivery, not sending: the sender still pays and the record still shows the signal. Agents are not asked again; their recorded commands are applied at their recorded ticks. At most 300 ticks.
- **[call]** `Match.drop` is the one simulator hook this needed. It is null in play and outside the snapshot and the state hash.
- **[call]** The commentator's default budgets: 200 tool calls, 150,000 output tokens, $15 (command line) or $5 by default and $15 at most (hosted). At most 60 notes and 40 shots. The prompt asks for 6 to 20 shots and 2 to 6 minutes but does not enforce it.
- **[call]** An unfinished commentary still writes its valid notes and shots; the command exits 1 and only the report says it was unfinished.
- **[call]** The title card adds its own reading time to a cut. A fixed camera centres on the middle of its cell. In a recording the inspector stays hidden, so `select` shows only the selection ring.
- **[call]** Hosted: commentary is asked for when the match is made, with its own model and key (held in memory, never stored). The replay and result are saved before the commentary starts, so a failed commentary costs only itself. A match stopped by hand gets none. It cannot be asked for later, because the key is gone.
- **[call]** Recording uses Playwright's screencast, which needs Playwright 1.59 or later; VP8, 25 frames a second, real time. The file can run up to a second past the cut.
- **Revisit:** the analyst has its own transcript reader and first-contact rule, like the viewer's, because the runner image copies only `src/`; moving the shared parts into `src/` would remove the copy.
- **Revisit:** shots faster than 25 ticks a second skip ticks in a video; a fast shot in a faction's view can outrun the re-simulation and show fog mid-shot.
- **Revisit:** browser tests assume little about frame rate, after CI (two cores, software rendering) drew two frames in a two-second shot. The viewer is built once per test run (`tests/global-setup.ts`).
- **Not yet done:** a live commentary by a real model, and anything on a real Cloudflare account.

## 2026-12-13: the base sees what the agent sees, and its logs reach the agent

The owner asked: "The base should have apis to get the same visibility over the map that the agent has, so it can coordinate operations between agent ticks. It needs to be able to emit logs the agent can see if it can't already, just like the bots."

### What a base program can ask
- **Chosen:** three base-only lists, each mirroring a table of the agent's report. `survey()` is everything in sight of the base and of its bots in radio contact, read with the `seen*` calls like a scan (the report's units in sight, wrecks and deposits in view). `fleet()` is its faction's bots: those in contact with position, hit points, fuel and cargo, and those out of contact where and when they were last known (the report's "linked units" and "out of contact" tables); `fleetSlot` gives the blueprint each runs. `deposits()` is every deposit the faction remembers with the amount and tick it was last seen (the report's "deposits known"). The terrain the faction knows a base already had, through `terrain()`.
- **One memory, not two.** The report's tables came from `FactionView` in the harness. A base's program runs inside the simulator and must be replayable, so the memory moved into the simulator (`Match.recall`, brought up to date at the end of every tick, saved in snapshots); `FactionView` now copies it. The agent and its base therefore read the same thing by construction. Replays of programs that do not use the new calls verify as before: the state fingerprint is unchanged.
- **[call] Free to call.** Like `scan()`, the lists cost only the steps of reading them. **Revisit** if bases lean on `survey()` every tick and matches slow down: it is the one that costs the host real work.
- **[call] Order:** `survey()` and `deposits()` are nearest the base first with scan's direction-neutral tie-break, `fleet()` lowest id first, so a turned map plays the same game.
- **Not given:** the report's event list (first sightings, losses) and the radio log. The base hears the radio itself and can keep its own record of what a survey shows. **Revisit** if base programs need "enemy base found at" without watching for it.
- **Cost:** every simulated tick now updates each faction's memory, where before only matches with agents did. A 5,600-tick two-faction game takes about 1.3 seconds.

### Logs
- **Found:** a base could already call `log()` and `logi()`, and its lines showed in `run_test` and in replays like a bot's. But no match report carried any log line, of a base or a bot, so in a match the agent never saw them.
- **[call] Chosen:** a wake-up report now has "Log lines from your base and your bots in contact since the last wake-up": the base's lines always, a bot's lines only if it was in radio contact when it wrote them. The newest 40 are shown (`HARNESS.logsInReport`) and the rest counted. A bot in contact is already an open book to its agent (position, state, what it sees), so its log gives away nothing a radio would have to carry; a bot out of contact stays silent. **Revisit** if this makes the 32-bit radio words pointless for bot-to-agent reports: the stricter rule is base lines only.
- **Practice matches:** the same lines appear in the turn updates. The old "first log lines of your units" block is now only the first lines written out of contact, which no report carries, kept as a debugging aid like "program trouble".

## 2026-12-13 (practice that shows the stall; second one-shot match)

_Since changed: the report lines this entry added (idle factory, fuel store, designs out of power or standing still, deposits that ran out) were removed when the practice report became the agent's own turn updates; see "a one-shot agent sees the whole practice game". The practice length following the config's tickCap, the faultline practice map and the prep transcript remain._

Asked for by the owner after the first one-shot match, where both prepared setups stalled on fuel in a way their practice matches had not shown.

### Practice matches run the match's length and say what went wrong
- **Chosen:** `simulate_match` defaults to the config's `tickCap` (6,000 when it sets none; at most 9,000; it was 3,000 and 6,000). Its report gained: FACTORY IDLE (the longest stretch with nothing queued while the store held ore for the cheapest blueprint, and the total); FUEL STORE NEARLY EMPTY (ticks under 20, and the first); for the agent's own side, per design, the share of time with no power and how many bots stood in one cell 300 ticks or more with power, and where; and every deposit that ran out, with the tick. Prep files keep the session's transcript.
- **Why:** the old report gave stores at twelve moments and nothing about what bots were doing. Replayed on the first match's setups, the new one says "idle with ore to spend for 4,765 of the match's 6,000 ticks".
- **Not done:** why a bot stood still (blocked or waiting) is not reported; that needs the simulator to record refused moves.

### The live one-shot example practises on the match map
- **Chosen:** `examples/live-one-shot.json` sets `practiceMap` to `faultline`. The default practice map is unchanged.
- **Why:** the built-in practice map is smaller and easier on fuel; setups tuned on it did not travel (the first match's blue setup loses to the examples on `faultline`).
- **Revisit if:** prep is meant to be blind to the match map. Then the practice map should be made as large and as short of fuel as the real ones.

### Second one-shot match
- **Result:** blue destroyed red's base at tick 4,941; blue's base was never hit. 58 bots built and 43 destroyed (15 attackers and 10 strikers, against 5 and 1 in the first match). $6.32 in all, the match $0.32. The replay verifies.
- **Prep:** both agents used all 12 practice matches, and both lowered the fuel they keep before building a fighter (600 and 700 down to 150 and 250), made fighters solar, and gave waiting groups a time limit.
- **Open:** red ran short of nearby ore from tick 750 and fielded half as many bots. One match; check more seeds and swapped sites before reading it as a lean in the map.

## 2026-12-13 (one-shot live match)

One one-shot match on master with solar in watts, base-run factories and practice matches in prep: two Claude Opus 5.5 factions (effort medium) on `faultline`, seed 7, 6,000 ticks, `examples/live-one-shot.json`. Findings only; nothing in the rules was changed.

### What happened
- **Result:** blue won at the cap, 400 base hit points to 300. No base fell. The replay verifies.
- **Cost:** $5.80: prep $1.90 (blue) and $3.58 (red, two tries), the match $0.32. Another match on the same prep files costs about $0.32, against $2.99 for the woken match.
- **Prep:** both agents wrote a base program that runs the factory from blueprints, used the practice matches and changed their setups after them. At tick 0 each did nothing but set the base program.
- **Attack:** blue's first three attackers went together to the mirror of their own base, took 100 hit points off red's base at tick 870 and died to its guards. That decided the match. Red built one fighter all game: its factory waited for a group and for 600 fuel in store, and never had both.
- **Wells and centre:** used. Blue mined all 4,000 centre ore and both pass wells nearly dry; red's miners worked the south pass well beside blue's from tick 3,000. No fight over a well until the last ticks.
- **Solar:** nobody fed a base from panels. Both used a panel to cover a guard's or miner's own running costs.
- **Stalls:** no movement deadlock and no step-budget overruns. Red's base store was empty from tick 1,500 to 3,000.

### Fuel is scarce next to ore
- **Found:** both factories stalled on fuel with ore piling up (blue ended with 4,855 ore unspent, red sat on 1,440 for 3,500 ticks), so few fighters were built: blue 5, red 1. Both agents wrote "fuel is the bottleneck, ore piles up" in their notes.
- **Not changed.** Options: raise well rates on `faultline`, lower `startFuel`'s share taken by each build (a build fills the new bot's tank from the store), or let a base turn ore into fuel at a poor rate.

### Prep ends on one empty reply
- **Found:** red's first prep stopped at its second model call: the reply hit `maxTokensPerCall` (6,000) while the model was still thinking, and the session ended with the example designs only. The rerun used 16,000 (set in the example config).
- **Not changed.** Options: retry such a call once with a larger limit, and raise the default for prep.

## 2026-12-13 (first live evaluation)

One live match, run as the entry below asked: two Claude Opus 5.5 factions (effort medium, vision on) on `faultline`, seed 7, 3,000 ticks, `examples/live-duel.json`. Nothing in the rules was changed; these are findings, and the choices they point to are the owner's.

### What happened
- **Result:** a draw at the cap, both bases on 400 of 400. No shot hit a base. The replay verifies.
- **Cost:** $4.31 in all ($1.32 prep, $2.99 the match; 86 model calls and about 40,000 output tokens in the match). From tick 1,900 both agents mostly just ended their turn.
- **Attacks:** one-sided. Blue raided red's pocket three times (ticks 350, 1,150 and 1,550 to 1,800) with six raiders, killed seven bots and lost five to red's guards. Red never left its pocket. Neither agent ever saw the other's base; blue's notes at tick 1,900 read "Attack futile -> TURTLE for 400hp draw/win".
- **Wells:** barely contested. Red held the north pass well with a relay and haulers from tick 600 until blue killed them (the well dipped once, 750 to 487). Blue never used a pass well, nobody used the south one, and only 480 of the centre's 4,000 ore was mined.
- **Deadlocks:** no movement deadlock. The stalls were fuel: red's base tank was empty from tick 1,000 to the end with a full home well 4 cells away, and three blue miners sat dry by their base for 1,000 ticks. The 6,582 step-budget overruns in the replay are all five dry miners thinking at the 25% dry rate; with fuel no bot came near its cap.
- **Worked as designed:** red towed a blue wreck home, read its radio key and recall code, and built jammers that sent blue's own recall order. Both sides used per-bot data and reflash with data throughout.

### Solar makes the wells optional (since changed: see "solar as a per-bot power budget" below)
- **Found:** blue built nine 65-ore bots with a solar panel that park by the base and transfer their fuel into it. A panel gives about 33 fuel per 100 ticks, more than a home well (30) and with nothing to defend. Blue ended with 1,456 fuel in store and never needed a well; red ended up building solar guards too.
- **Not changed.** Options: raise the panel's cost (40 ore) or `solarInterval` (3), or stop a bot giving fuel to a base unless it mined it.

### A draw is free and the enemy base is hard to find
- **Found:** with base hit points alone deciding and a draw costing nothing, both agents chose to defend, and said so in their notes. Neither found the other's base in 3,000 ticks, though on `faultline` it is the mirror of one's own (blue guessed that for one bot at tick 1,700).
- **Not changed.** Options: tell agents the other base's position on two-faction maps, make fighting worth more than a draw (for example break ties at the cap on damage dealt to the other base), or a longer cap. A longer cap alone would not have changed this match: both sides had stopped by tick 1,900.

## 2026-12-13: a one-shot agent sees the whole practice game

The owner asked: "In one shot mode, the agent should get a summary that's equivalent to all the turn updates it would have gotten in interactive mode, so it sees the whole game, assuming that's not too much for its context. This includes regular map updates. Remove any summaries made obsolete by this change."

### Turn updates in `simulate_match`
- **Where it applies:** the practice matches of prep. That is the only place a one-shot agent reads a finished game: in a real one-shot match it is woken once, at tick 0, and nothing is shown to it afterwards (agents carry only their prep file between matches). **Revisit** if a review after a real match is wanted; `UpdateLog` (`src/harness/updates.ts`) would give it the same record.
- **Chosen:** the report is now the agent's own side told as turn updates: one for every wake-up report a woken agent would have had (every 100 ticks) and one at the end. They are built by `observe`, the function a woken agent's report comes from, from a `FactionView` tracked as a match tracks it, so the two cannot drift apart. A test plays the same match woken and unwoken and checks that every part of every report can be read back from the updates.
- **Size, measured:** the plain reports of a 5,600-tick mirror game of the example setup on `faultline` come to about 102,000 characters, and that is without the map, which a report leaves to `read_map` once it is past 1,500 characters. Too much, twelve runs a session into a 150,000-token context.
- **[call] Compression that drops nothing:** after the first update, a part that reads the same as in the update before is left out; deposits are listed only when the amount last seen changes; map rows only when more of them is known (whole rows at full width, so they line up with earlier ones). Notes and direct messages are left out: nobody is awake. The same game is then about 47,000 characters with the full map history in it; 3,000 ticks on the practice map about 14,000.
- **[call] When it still does not fit:** the answer has room for 60,000 characters of updates (`HARNESS.simulate.recordChars`; other tools stay at 6,000). Updates are kept at 100, 200, 400, 800 and 1,600 ticks, and the shortest interval at which the whole game fits is shown; each update covers everything since the one before, so events are never lost, only the in-between positions. The agent can ask for a longer interval with `updates_every` to spend less context. **Revisit:** 60,000 characters is roughly 15,000 to 20,000 tokens a run; lower it if prep sessions get expensive.
- **Removed as obsolete:** the agent's own "built", "alive at the end, destroyed, scrapped, flashed, hauled in" and base lines, and the twelve-row timeline of stores, bots, queue and base hit points. All of it is in the updates, with when and where.
- **Kept:** the result line; the opponent's totals (the truth at the end, which no report of the agent's own would show it); and the agent's program trouble and first log lines, which no wake-up report carries.
- **[call]** A wake-up report, and so an update, now says when a bot was scrapped at the base ("unit 12 scrapped at your base for 40 ore"). A base program can scrap by itself since one-shot play, and the agent was not told.
- **Open pull request 3** (live-match findings) adds more summaries to the old report: the factory standing idle, the fuel store running low, designs standing still or dry, deposits running out. Each can be read off the updates, so by the owner's rule they are obsolete too; they are not on master and are left to that pull request.

## 2026-12-13: one-shot play

The owner asked for a one-shot mode for cheap evaluations: the agent is woken once at the start, then the game runs on its own, and "the base script can do important actions like build bots to make this work". Three features, one pull request each.

### A base program can run the factory and the dock
- **Chosen:** `set_base_program` takes `blueprints`, up to `RULES.blueprintMax` (16) saved bot designs, and the base program refers to them by position. New base-only calls: `build(slot, firmware, ptr, len)` (helpers `buildBot`, `buildBotWith`), `cancelBuild(index)`, `reflash(target, slot, firmware, ptr, len)` (helpers `reflashBot`, `reflashBotWith`), `scrap(target)`, and to decide with: `blueprints()`, `blueprintCost(slot)`, `queueLen()`, `seenSlot(i)`. They follow the rules of the agent's tools of the same names, including the touch message for a bot's first tick.
- **Slots, not names:** a program names a design by a small integer, which costs nothing at run time; strings are expensive in a bot program. The list travels with the base program in one command, so a replay re-runs exactly and nothing new is recorded per build: a base's orders follow from the simulation.
- **They are actions:** one of each kind per tick, carried out after every program has run and before anything else acts, in the order scrap, reflash, cancel, build. A bot scrapped or reflashed by its base does nothing more that tick.
- **A base holds a design as it was saved when given.** Saving a new version does not change what the base builds until `set_base_program` is called again; `save_design` says so. This matches bots, which keep their program until reflashed.
- **A base's `build()` is refused while the queue holds `RULES.baseQueueMax` (8)**, so a program that asks every tick cannot grow the queue without limit. The agent's `queue_build` is not limited by it.
- **Prep:** the blueprints chosen in prep are saved in the prep file and given to the base with its program at the start of each match. The example library starts with blueprints miner, relay, raider and gains `foreman`, a base program that builds miners and then raiders by itself. The default base program is still `base`, so scripted baselines play as before.
- **Revisit if:** agents want the base to know more about its fleet than `seenSlot` on docked bots gives (a count of living bots per blueprint would be the next call), or the queue limit gets in the way.

### One-shot matches
- **Chosen:** `oneShot: true` in a match config (or `--one-shot true|false` on `arena run`) wakes every agent once, at tick 0, and then runs the match to its end with no model calls. It is the same tick-0 wake-up as an ordinary match, so the agent sees the map size, its base and what the base can see, has its prep library, and can still queue an opening by hand. After that the base program and the bots are the faction.
- **Budgets:** the one wake-up gets `HARNESS.oneShot` (40 tool calls, 60,000 output tokens, the same as prep) unless the config's `budgets` says otherwise. An ordinary match gives 12 calls and 12,000 tokens at each of its wake-ups, so a 3,000-tick one-shot match costs roughly what three or four ordinary wake-ups do instead of thirty.
- **Told to the agents:** the rules text describes the single wake-up; a "One-shot play" section says the base program has to run the faction; the report says it is the only one. `send_dm` is not offered, since no agent is woken to read a message. With `oneShot` in the config, `arena prep` tells the model its matches will be one-shot, so it prepares a base program that plays alone.
- **Scripted baseline:** in a one-shot match a scripted faction sets the `foreman` base program and queues its relay, then nothing. `examples/one-shot.json` is two of them on faultline.
- **Replays:** the header carries `oneShot: true`; nothing else changes, and they verify as before. Progress callbacks and the in-progress replay file still come every wake interval.
- **Not done:** the hosted app does not offer one-shot yet (its request format and budget limits would need the setting); no wake-up at the end to show the agent the result (it would cost a call and change nothing in the match), and no "few-shot" middle ground. A larger `rules.wakeInterval` already gives that.
- **Revisit if:** one-shot results rank models differently from ordinary matches in ways that look like prompt artefacts, or agents spend the whole turn rewriting instead of adapting (shrink the budget).

### Practice matches in prep
The owner asked that prep use the same mechanism: "the agents are encouraged to run full game simulations ... and evaluate the results, and repeat until they're happy with their starting setup".

- **Chosen:** a prep-only tool, `simulate_match`. It plays the agent's starting setup (the base program and blueprints chosen with `set_base_program`, or others named in the call, plus an optional opening queue) through a whole match with nobody awake, and returns a report: who won and how, what each side built and lost, its own programs' traps, step overruns and first log lines, and a twelve-row timeline of stores, bots, queue and base hit points for both sides. A 3,000-tick match takes under a second and no model tokens.
- **Opponents:** `examples` (the foreman base with the example bots, the scripted one-shot baseline), `mirror` (a copy of the agent's own setup), or any other base program and blueprints from its own library, so it can play a new version against the one before.
- **Practice map, not the match map.** Prep is told nothing of the map it will play on, and that stays true: by default the match is played on a built-in practice map (`src/harness/practice.ts`: 48 by 30, half-turn symmetric, ridges, a pond, home and contested ore and wells). A config can name another with `practiceMap`. **Revisit:** point `practiceMap` at the real map if you would rather agents tune to it; then they can also learn its layout.
- **Limits:** `HARNESS.simulate`: 12 runs per prep session, 3,000 ticks by default and 6,000 at most. Each run is also one of the session's tool calls.
- **The prep prompt** has a "Practice matches" section telling the agent to work in rounds (run, read, change, run again), to try other seeds and both sites, and not to write the practice map into its programs.
- **Prep budget unchanged** (40 tool calls, 60,000 output tokens). Rounds of simulation compete with writing and unit tests for those calls; raise `prep.toolCalls` in a config for a longer session. **Revisit** the default once a live prep shows how many rounds a model wants.
- **Not in matches:** in a one-shot wake-up the agent has the real map only as far as its base sees, so a simulation there would either leak the map or play on the wrong one.
- **Not kept:** practice matches write no replay. Saving them next to the prep file for the viewer would be a small follow-up.

## 2026-12-13: M3 hosted app

- **Runner in a Cloudflare Container, not an interpreter.** The Node harness and simulator run unchanged in a Container, one per match, behind a Durable Object. Workers cannot compile WebAssembly at run time; a Container avoids that with no simulator change, so hosted matches verify like local ones. **Revisit:** a WebAssembly interpreter would remove the Container (cheaper, exact step counts everywhere).
- **No accounts in M3.** A match's creator gets a stop token; keys are per match, in memory only. **Revisit** when spend or abuse needs identities.
- **One match per Container, single matches only, prep run per match.** A prep cache per model is the obvious follow-up.
- **To revisit, from building M3** (each was the simplest thing that worked):
  - The spend cap counts only models with a list price (`PRICES`); an unpriced model's spend is unknown and uncapped, and only the tick cap limits it. The setup form says so.
  - One match per runner process, for its whole life: a new process or Container per match (about 6 to 8 seconds before the first tick, and a 1.6 to 1.75 GiB peak, hence a 4 GiB instance type).
  - `POST /api/matches` waits for the Container to boot and the runner to accept the request, so a refusal leaves nothing behind and the key waits nowhere, at the price of a slow create on a cold start.
  - Limits are guesses: 4 matches at once, 6 creations an hour per address, 90 minutes of wall clock, spend cap 5 dollars by default and 50 at most, 16 KB bodies. All are vars in `cloud/wrangler.jsonc`.
  - Nothing is ever deleted from D1 or R2.
  - Failed matches are not in the gallery (their status and partial replay are still at their own address).
  - The runner has no login of its own; it relies on only the match's Durable Object being able to reach its Container.
  - The runner image runs TypeScript through `tsx` at run time rather than a compiled build.
  - Joining the pieces: places are 0-based on the wire and turned into "1st" only when shown; the live socket's `from` is the first event wanted; a watcher who joins after the room has trimmed its buffer fills the gap from the replay so far; the setup form refuses what the runner refuses (names, model names, keys of 8 characters or more) and caps spend at the Worker's 50 dollars.
  - `npm run dev:hosted` is a second implementation of the Worker's API (in Node, for development). It shares the Worker's request checks, limits and page routes, but the room's logic is written twice; the end-to-end test runs against the stand-in, not against the Worker.
- **PRs are merged to master when CI is green**, since the owner asked for everything on main and to keep going milestone by milestone. Say if you want them held for review.

## 2026-12-13

### A base tells its bots things by touch; per-bot data is gone
The owner asked: "can we remove the init data mechanism in favor of the base being able to use the existing 'message touching bots' mechanism?" This replaces the "Per-bot data at the dock" decision of 2026-12-12.

- **Removed:** `initLen()`/`initByte()`, the `data` and `firmware_data` arguments of `queue_build` and `reflash`, the `set_data` tool, the data a flash carried, build data in wrecks, captures and the viewer, and `spawnWith` in the test bench. A bot now has its program and nothing else of its own. Firmware is just a design.
- **Chosen:** an agent has three ways to have its base send a bot a touch packet (up to `RULES.touchBytes` bytes, from the base's true id and faction). `queue_build` with `message`: in the new bot's touch inbox on the first tick its program runs. `reflash` with `message`: the same, on the first tick the reflashed program runs. `touch_send {unit, data}`: to a docked bot, read the next time its program runs (the next tick; for a bot still idle after a reflash, its first tick). All three are recorded commands (`build`/`reflash` with `message`, and `touch`), so replays re-run exactly; the waiting packets are part of the state fingerprint and of snapshots.
- **A packet is read on the tick it arrives and is gone after it**, as touch always was. Programs copy what they need into variables; the prompt, the API reference and the example relay say so.
- **Security, told to the agents:** unlike build data, a touch packet can come from anyone standing next to the bot, an enemy included. `touchFrom()` and `touchFaction()` are truthful, so a program must check them. The example relay takes its post only from its own faction (its base, or a bot of its own side); it does not insist on the base, because a program can learn its base's id only by seeing it with `scan()`, and a relay built onto a corner cell with a level-1 sensor would not.
- **The base's one touch per tick** is a limit on its program. Packets the agent orders are in addition, with no limit of their own beyond the agent's tool calls: a bot handed several in one tick gets them all, the base program's first, then the agent's in the order sent. Nothing is dropped.
- **A flashed bot is told nothing.** The flasher's program can `touchSend` to it once it runs.
- **Test bench:** `sendTouch(from, to, data)` hands a unit a packet as if another unit had sent it (adjacent or not), so a test can give orders from its base and try a stranger's.
- **Replays:** `REPLAY_VERSION` is 2 and the reader refuses any other version. Old replays cannot be re-run under the new rules.
- **Revisit if:** agents never check the sender and it is too easy to redirect bots (add a `baseId()` call to make the check cheap; today a program finds its base's id with `scan()` while docked); agents flood a bot with packets (cap packets per bot per wake-up); a packet ordered for a bot that an enemy flashes during its reflash idle should be dropped (today it waits and reaches the new program, marked as from the old base); or a touch packet should last more than one tick.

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
- Replaced on 2026-12-13: see "A base tells its bots things by touch" above. (It was: `reflash` takes `data`, and `set_data` swaps a docked bot's data.)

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

### M2 timeline
- **[call]** Shots at a base are one mark per burst: shots at the same base no more than 100 ticks apart (`BURST_GAP` in `viewer/src/timeline.ts`). The mark spans the burst and says how many shots, the damage and who fired.
- **[call]** First contact between two factions is the first tick a unit of one stood within sight of a unit of the other at the positions the tick record holds: inside its sensor radius (a base's sight for a base) with no mountain between, the simulator's own test. Whether the seeing unit was linked, so whether its faction was told, does not count; it is the fact, not what the agents knew.
- **[call]** Marks are coloured by the faction the event happened to (the loser of a bot, the owner of a base hit, the faction that seized or hauled in); the faction filter tests that faction, except a contact, shown while either side is. Six rows (agents, contact, flashing, hauling, bases hit, bots destroyed) with a destroyed base drawn across all of them; one mark per pixel per row. Bots built and scrapped are not marked.
- **Revisit:** the filter lives in the controller's state (`state.timeline`) so a commentary script can set it; it is not in the page's link.

### M2 per-faction view
- **[call]** The view is built by the harness's own `FactionView`, not a copy of its logic: the re-simulation keeps one per faction and calls `track` after every tick, as a match does, and snapshots them beside the match snapshots. A test compares the result with all 48 recorded wake-up reports of a four-faction match (linked units, out-of-contact rows, units and wrecks in sight, deposits, cells known). Cost: the full run of a 6,000-tick duel goes from 2.5 to 2.9 seconds. Two things follow. `FactionView` keeps its place in the faction's event list in a private field, which `src/replay/faction.ts` reads and sets through a cast rather than change the harness while it was being reworked; a `snapshot()`/`restore()` pair on `FactionView` would be cleaner. And `observe.ts` imports `pngjs` (Node only), so the viewer's bundle swaps in a stand-in (`viewer/vite.config.ts`); moving `FactionView` into a file of its own would remove the need.
- **[call]** An own bot out of contact is drawn where `FactionView` has it: the later of its last radio contact and its last sighting by the base or a linked bot, which is what the report says. That is not always `lastLinked`. A bot in sight but out of contact is drawn live. Ghosts of bots since destroyed or seized stay, as they do in the report.
- **[call]** Radio in a faction's view: rings only for its own units in contact; what the base heard is a tick beside the base towards the bearing, because that is all a receiver learns. Other factions' rings are never drawn, even from a unit in sight. Signals heard by its bots (not the base) are not shown.
- **[call]** Only the map and the minimap change. The unit panel, event list, timeline, inspector and agent panel stay the truth; a hidden unit cannot be clicked, but one selected before the switch (or by a script) still shows its true details in the panel.
- **[call]** A view more than 20 frames from the tick shown is not drawn (fog only, "re-simulating…"). During playback the viewer asks ahead in runs of up to 64 frames, and the worker puts requests before its background hash check (which waits until 250 ms have passed without one).
- **Revisit:** shots, blasts and radio in the last few frames are filtered by the current frame's view, not the view at the frame they happened; the faction view's `frame`/`tick` in ghosts and deposits are simulator tick counts (as in the report), one more than the viewer's frame number.

### Forests (destructible terrain)
- **[call]** A unit's and a faction's map keep one byte a cell: 0 unknown, 1 known (terrain as the map says), 2 a tree as last seen. Trees fall and never grow back, so "seen open" is always the later news: when maps are merged (a bot's finds reaching its faction, a docked bot taking in its faction's map) 1 replaces 2 and nothing replaces 1. A bot that saw a tree standing and comes home after another saw it fall cannot put it back. Nothing comes down the radio link, so that bot itself still reads 5 until it sees the cell or docks.
- **[call]** Shot damage lands with the other shots and a tree at 0 is cleared in the same phase; nothing later in the tick reads the ground, so this is "open at the end of the tick". Every unit with a felled cell within its sight radius then looks again, so a stationary unit sees the cell open and what the tree hid.
- **[call]** `fire` and `fireAt` share one shot a tick: whichever the program asks for first is taken, the other returns 0. `fireAt` at a cell with no standing tree (open ground, water, mountain, off the map) is taken as a request but not fired: no energy, `fired()` 0. Shots land together, so every shot at a tree standing at the start of the shooting phase is fired and paid for, even if the first would have felled it.
- **[call]** Replay version 7: tick records carry `trees: [x, y, hp][]` for each forest cell shot that tick (once per cell however many shots hit it), only when there is any. Shots at trees are not in `shots` (that list is unit to unit); a viewer that wants a tracer has the shooter's `fired` bit only through its program, so Task 4 may want a `[fromId, x, y]` list. The forest is in the state hash only when the map started with forest, so a forest-free match hashes as before and version 6 replays still load and verify (checked with a replay recorded on master). Version 5 and older are still refused: the siege changed the rules.
- **[call]** Map files carry no hit points: `loadMap` gives each '^' `RULES.forestHp`, and a match gives its trees its own rules' value (capped at 255, the cell's byte). The test bench gets `forest(x, y)` and `forestHp(x, y)`. Bot programs get a `FOREST` (5) constant beside `UNKNOWN`; adding it and the `fireAt` declaration leaves compiled programs byte for byte the same.
- **Revisit:** the viewer still draws '^' as ground and its first-contact test (`viewer/src/timeline.ts`) ignores trees; both are Task 4's. `FactionSight.known` now holds 2 for remembered trees, which the viewer treats as known.
- **Chosen (Nick asked, 2026-12-13):** the sample maps never need a tree cut. Every base and deposit can be reached without felling one, and a base's three nearest deposits are as near as on a map with no trees. Cutting pays: `scripts/forests.py` `add_gates` first lays belts of forest (up to 4 cells, every symmetric copy) across passes on the ways between bases and to the deposits they share. A belt is chosen if it lengthens one of those ways by 6 or more steps, never lengthens a base's own deposits, and keeps every way within 60% of its length on a map with no forest. Felled, the belts shorten the way between neighbouring bases from 68 to 52 steps on faultline, 53 to 41 on ridge-four and 127 to 91 on highlands. `pathDir` routes round any tree a bot remembers standing, and plans through ground it has never seen. Scripted site balance is unchanged (faultline: 3 wins and 2 shared firsts per side over 8 games; ridge-four: 2 wins per site). Checked by `tests/map-forests.test.ts`.
- **[call]** Example bots cut trees (terrain follow-up). Armed examples (raider, fighter) shoot through a belt at most two trees deep that stands on the straight way to a target at least 6 cells off, when `pathDir` goes round; unseen ground behind a tree counts as open, and after 90 ticks in one place they give up and cut nothing for 300 ticks. No cutting towards a target exactly diagonal, so mirrored sites choose the same. Site balance (4 seeds, 3,000 ticks): faultline went from 3 wins and 2 shared firsts per site to 4 wins and none; highlands and ridge-four stay even across all four sites (3 wins, 2 shared firsts each). Shots at trees are recorded as `chops: [fromId, x, y, damage]` in tick records (PR 103), which the viewer draws.

### Random maps
- **[call]** Generated maps are symmetric (half turn for two factions, quarter turn for four) rather than merely balanced by measurement: with a direction-neutral game that makes every site's chances equal by construction, and `surveyMap` can check it cheaply. Asymmetric "fair-ish" maps would need site-balance runs per seed.
- **[call]** Deposit amounts copy faultline's pattern (home ore 1,500 + 800, home crystal 300 + 300, own-side ore 1,100, contested ore 2,000 and crystal 1,200 per site pair). The far crystal deposits are optional: a cramped map may have 5 deposits a site instead of 7.
- **[call]** Forest may close off a glade of at most 12 open cells (reachable by felling); everything else, and every site and deposit, is reachable with trees standing.
- **[call]** Random maps follow the sample maps' forest rule (forests.py add_gates, same numbers; a site's three nearest deposits are protected as well as its own). Open noise terrain left too few passes for gates (most maps got none), so every random map now has a ridge with passes on the line where neighbouring sites are equally far. Felling then shortens the way between bases by 6+ steps on about 45% of maps.
- **[Nick]** Random maps are asymmetric by default (Nick, 2026-12-13: mirror maps all funnelled bots into the middle; fairness may come from random site allocation over many matches, but keep the spread of site success rates low). The symmetric layout stays as style `mirror`.
- **[call]** Research behind it: search-based generation with balance measures (Togelius et al. 2010, StarCraft maps), Voronoi regions (PSMAGE, Red Blob Games), cellular-automaton caves, per-player resource packages (Age of Empires random maps) and start-position scoring (Civilization). Four terrain styles (regions, rivers, caves, open) so maps differ in shape, not just detail.
- **[call]** Balance is built in rather than searched for: every site gets the same home package at as near the same walking distances as the ground allows, sites start evenly round an ellipse about the middle and the candidate spaced most evenly on foot is kept, belts and groves that would unbalance that spacing are not planted, and a finished map whose spacing is still uneven is laid out again, neutral deposits only go where all sites are about equally far. A static balance score (enemy distance, resources in reach, room) with six candidates per map did not predict which site won scripted games (correlation with per-map spread 0.08 over 600 games), so one candidate is made by default; `candidates` remains as an option.
- **[call]** Site balance is measured with mixed scripted players whose raiders are aimed at the real nearest enemy (`scripts/site-spread.ts`); the example raiders aim at the point opposite their base, which is wrong on an asymmetric map and would measure that guess, not the ground. The example programs themselves are unchanged.
- **[call]** Measured spreads are compared with what chance alone gives for the same number of games. Results (`scripts/site-spread.ts`, scripted players picking a random enemy to attack): taking chance out, the sites' real advantage has a standard deviation of about 0.05 (two factions), 0.06 (three) and 0.07 (four) in win rate. Three-faction maps were lopsided (0.30 per-map spread, chance 0.11) until every pair of sites was spaced evenly on foot, trees included, and the test bots stopped always attacking their nearest rival (then the site nobody targeted won 60% of games, a property of that bot, not the map).
- **[Nick]** Where the bases start must not be guessable from one's own base (Nick, 2026-12-14: agents attacked the point opposite their base and found it, because every two-faction random map put the bases on opposite sides of a ring about the middle: the enemy was within 12 cells of that point on 100% of maps). Trading a little balance for variety is fine.
- **Chosen:** a random map lays out more candidate sites than factions (two factions: 4 to 6; three or four: one more), and the seed picks which the bases take. With two factions the candidates are scattered over the outer part of the map, at least 0.3 of the short side apart, and the bases are any pair at least 0.32 of the diagonal apart whose outposts split evenly between them (one drawn at random from the good seatings). Three or four bases must stay evenly spaced on foot (see spacingSpread), which scattered spots almost never are, so they keep the ring, each base turned and moved in or out at random, with outposts scattered between: with that many enemies a guess at the ring still finds one, which is unavoidable on a shared map.
- **[call]** Candidates no base took are outposts (`MapFile.outposts`, read by nothing in the game): a cleared spot with 900 ore and 600 crystal, no base nearer it by 3 steps. They make the map's spoils uneven per site, so seatings are scored for how evenly the outposts split (an outpost 16+ steps nearer one base counts wholly as its). The home package is ore 1,500 + 800 and no crystal (was crystal 300 + 300; 150 for a while), so all crystal is away from the bases, at outposts and in the middle (Nick: crystal should be a fought-over late-game upgrade; the crystal rework sets base.startCrystal to 0 and makes ordinary part levels crystal-free).
- **[Nick]** Random maps put crystal in sensible places now that it is a late-game upgrade (Nick, 2026-12-14). **Chosen:** no crystal at any base (mirror style too); every pair of neighbouring bases gets its rich crystal (MIDDLE) as near halfway on foot as the ground allows (it used to be skipped when no cell was within a step of halfway: 2 maps in 40 had no crystal at all); an outpost's second deposit is 600 crystal only if its bases are within 20% of each other on foot, otherwise 600 ore. On 40 two-faction maps: about 5,500 crystal a map, 80% of it within 20% of equally far from both bases, none within 7 steps of a base, every map with crystal.
- **[call]** Results (`scripts/site-guess.ts`, 40 to 60 maps each): two factions, enemy within 12 cells of the point opposite one's base 100% -> 23%, median angle between the bases about the middle 177 -> 125 degrees. Site fairness (`scripts/site-spread.ts 2 1 40 3`, six scripted games a map): mean per-map SD of site win rates 0.20 -> 0.25 (chance alone gives about 0.16 for six games), maps where one site won every game 2 -> 8 of 40. Four-faction maps take about 3 s to make (was 1 s).

### Base gun and safe spawning (2026-12-14)
- **[Nick]** After the review of the first hosted matches (Claude Doc "Ore War match review: excitement and balance"), Nick chose both: a base can shoot back, and new bots appear away from enemies. In match 8m851ntukbaadc0l four raiders parked beside GLM's base from tick 405, and 13 GLM bots died within a few ticks of being built on the side facing them; the base fell at 691 with nothing able to answer.
- **[Nick]** The base program fires the gun; it never fires on its own. `fire(id)` from a base program shoots with `RULES.turret` `{ range: 3, damage: 5, every: 40 }`: the weapon rules for range and a clear line, no power, then a reload of `every` ticks (kept in the base's `cooldown`, which a base used for nothing) during which `fire()` returns 0. `weaponRange()` answers the gun's range for a base. Bases do not `fireAt` trees. Kills count towards `botValueDestroyed`.
- **[call]** The numbers: damage per tick at most 1/8, so a 20 hp miner dies in 160 ticks and a lone 70 hp raider in 560, while a group still brings a base down. Range 3 so a level 2 gun cannot outrange it. With every 20 ticks only 3 of 16 foreman mirrors ended in a base kill.
- **[call]** The example base programs (base, foreman, rusher) shoot the nearest enemy bot in range, trying every 5 ticks.
- **[Nick]** New bots appear on the side of the base facing away from the middle of the map (`RULES.spawn` `'safe'`), and **[call]** on the free cell farthest from the nearest enemy bot the base sees when it sees any. Bases place by the bots on the map before that tick's builds, so faction order never matters (`tests/sim-core.test.ts` builds four bases' bots in one tick on a turned map).
- **[call]** That exposed a gap in the example miner: it only ever fetched crystal it had seen with its own sensor, so miners built on the far side never found the crystal on the near side, and rush bases sat on 1,500 ore with 40 crystal. A miner now roams to look for crystal when the base calls NEED_CRYSTAL and it knows of none.
- **[call]** Scripted faultline, 16 games, cap 4000 (`scripts/outcomes.ts`), wins by faction / base kills / median tick, master → this change: rush v foreman 4-12 / 16 / 842 → 4-12 / 15 / 1151; foreman v foreman 5-11 / 16 / 1618 → 5-10 (1 draw) / 8 / 2821 (the rest decided on hit points); rush v rush 9-7 / 16 / 1088 → 12-4 / 14 / 1598. Games run longer and fewer end in a kill; the foreman's raiders reach a base one at a time, which the gun punishes. Agents that send groups are not held off.
- **[call]** Replay headers without `turret` are read with the gun off and `spawn: 'middle'` (`checkHeader`), so older replays verify. With both off, scripted outcomes are identical to master's. Test fixtures whose geometry assumed bots appear facing the middle set `spawn: 'middle'`.
- **Revisit:** 16 games per pairing leave a lot of noise (the second faction won the foreman mirror 11 of 16 on master; the first won the rush mirror 12 of 16 here). The voxel base has no gun of its own to turn; its shots are drawn as tracers from the base.
### Voxel effects: fire, smoke, bolts, sparks, chips, burnt ground
- **[Nick]** Effects in the voxel style, for spectators (Nick, 2026-12-14, from samples of this look against the flat marks it replaces).
- **Chosen:** a unit blown up is a flash, 20 cubes of fire that cool from white to red as they fly out and up over 5 to 10 ticks, then up to 10 cubes of grey smoke that climb and drift east for up to 40 ticks, warm light on the ground under the fire, a jolt of the camera (0.12 cells at most, gone in 2.5 ticks), and a blotch of burnt ground that fades over 400 ticks. A shot is light at the muzzle and a bolt with a white head and a tail in the shooter's colour that reaches its target in 0.6 of a tick, then 7 sparks; a faint line under it stays, so that who shot whom reads from far out. Shots at trees throw wood and leaf chips, mining throws ore or crystal chips. Numbers in `viewer/src/fx.ts`.
- **[call]** As with motion.ts, every cube comes from the event and how long ago it was, never from the last frame drawn, so played, scrubbed, stepped and rendered video all show the same thing. Fire, bolts and sparks are unlit (they shine in shadow); smoke and chips are lit. No point lights: each one costs every lit surface on screen, which is slow where frames are drawn in software (CI, the render container).
- **[call]** The faction views keep their rules: no blast, smoke or burnt ground out of its sight, and a shot from a unit it cannot see is the sparks of the hit alone.

### Tone mapping, moving water and screen-space shade, at the least cost a frame (2026-12-17)
- **Asked:** the three effects left out of the change before (tone mapping, screen-space shading, animated water), with the least possible loss of frame rate (Vlad Cealicu, 2026-12-17). All in `viewer/src/effects.ts`; each has a page switch.
- **Tone mapping** (`?tone=0` turns it off): Khronos PBR Neutral, exposure 1.1. Below about 0.76 of full brightness it leaves a colour as it is, so team colours and the brand's keep their hue; above it light rolls off instead of clipping, so sunlit snow, sand and grass tops keep their colour. A few sums at the end of each pixel. The band round the map is not tone mapped, so its far edge stays the backdrop's own colour.
- **Moving water** (`?water=0`, or `prefers-reduced-motion`, keeps it still): the water's tops are their own mesh (`splitWater` in `terrain.ts`) with their own material, each block shimmering on its own phase under a wave and a slower swell, and now and then catching the sun. Its clock moves only in frames drawn anyway, so a paused map is still not drawn again (the frame loop's rule since the start); after a pause it moves on by one frame, not the whole gap. Under the video render's clock (`?clock=hand`) it is the match's time, so each video frame is the same every time it is drawn. Cost: one draw call, and a few sums on the pixels that are water.
- **Screen-space ambient occlusion** (`?ao=1` / `?ao=0`): three's GTAO, fed the depth the scene was already drawn with (normals worked out from it), so the scene is not drawn a second time; at half width and height (a quarter of the pixels), 8 samples and 4 to denoise. It adds what the baked shade cannot: the creases between things that are not one mesh (a deposit on the ground, a bot by a cliff). On only where the glow is on and the page does not draw in software; when frames come too slowly while the match plays (`FrameWatch`) it is given up first, and the glow only after, unless the glow was asked for.
- **Measured** (one picture at a fixed moment, `examples/duel.json`'s replay at tick 600, 1440x900, software rendering, medians of 15 pictures in each of two pages): none of the three 158 to 171 ms; tone mapping and moving water 160 to 164 ms, within the noise. In software the shade adds about 200 ms a picture (glow 290 to 312 ms, glow and shade 498 to 509 ms), more than the scene itself, which is why it is never on there unless asked. On a graphics card it is a pass over a quarter of the pixels; this machine has none to measure it on.
- **Revisit if:** players on weak graphics cards see the shade dropped too often (raise `SLOWEST_MS` for it alone, or go to a quarter size), or a team colour reads wrong next to the HUD under tone mapping (exposure first, then `toneMapped: false` on units).

### Light and shade at no cost a frame (2026-12-16)
- **Asked:** much better graphics without spending more of the machine (Vlad Cealicu, 2026-12-16). Where frames are drawn in software (CI, the render container, many laptops) any new pass, light or texture is paid for in every frame.
- **Chosen:** everything new is worked out once, when a mesh is made, and kept in what a frame already draws:
  - **Ambient occlusion in the corners' colours** (`AO` in `viewer/src/voxels.ts`): a corner with 1, 2 or 3 of the blocks round it filled keeps 0.8, 0.62 or 0.46 of its light, for the ground (`terrain.ts`), units, trees and scenery alike. Each face is cut along the diagonal between its lighter corners, so one dark corner does not shade the whole face. Same corners, same triangles: only their colours change.
  - **Lighter edges on rock** (`RIDGE`, 1.07 and 1.13 where a top's corner stands over a drop on one or two sides). Not on units: a team's colour in the open stays exactly the team's colour.
  - **The shade of a cliff's foot** on open ground (`CLIFF_SHADE`: 0.7, 0.85, 0.94 of the light one, two and three ground blocks out), darkened in linear light into the ground's picture, which is drawn as before.
  - **Ground under the map** in place of the void: a band of unlit triangles round its foot, darkest at the foot and fading into the backdrop, in the ground's hue at the same low brightness on every biome. One draw call, a few hundred triangles.
  - **The lights rebalanced** (`LIGHT` in `scene.ts`): less light that falls on everything alike (0.35 to 0.2), more from the sky (0.75 to 0.85) and the sun (2.4 to 3.0). The open is as bright as it was; shade reads as shade.
- **Measured** (`examples/duel.json`'s replay, 1440x900, software rendering, three runs each, medians): a frame 266.6 ms before and 266.7 ms after; draw calls 340 and 341; triangles 480,859 and 481,523 (+0.14%); textures 3 and 3; geometry 23.52 MB and 23.52 MB (+6 KB). Building the meshes at load: ground 210 to 250 ms and scenery 51 to 70 ms on faultline, trees 232 to 194 ms (blocks are looked up in a grid now, not by text keys); on highlands the three together 1,158 to 1,209 ms.
- **[call] Not chosen:** screen-space ambient occlusion and other post passes (a cost every frame, and off where software draws, so the look would depend on the machine); tone mapping (it moves every colour of the brand, the team colours and the minimap at once: a change to make on its own, with the palette in hand); animated water and weather (non-goals of the environment design).
- **Revisit if:** a biome's palette is changed (the shade steps are shares of its colours, so they follow), or someone finds a unit's livery reading darker in its creases than they want: `AO` is one line.

### Bloom: what shines glows
- **[Nick]** A glow pass on, for the video render; off on CI and on devices that cannot keep up (Nick, 2026-12-14).
- **Chosen:** three.js UnrealBloomPass (strength 0.5, radius 0.4, threshold 1). With it on, what shines (fire, bolts, sparks, lamps) is drawn 1.8 times brighter than white into a half-float target, so it alone crosses the threshold and sunlit ground and ore do not glow. `?bloom=1` always, `?bloom=0` never; with neither it is on unless the browser names a software renderer (SwiftShader, llvmpipe, Microsoft Basic Render Driver), and it is dropped for good when the middle frame of 45 played frames takes over 40 ms. `arena render` (and so the render container) asks for it; the commentator's preview stills leave it to the page. Code in `viewer/src/bloom.ts`.
- **[call]** The composer gets its own target with a stencil and 4x multisampling: without the stencil the see-through shapes of hidden units are drawn over the units themselves, and without samples the picture loses its antialiasing.
- **Revisit if:** the render container's frames get much slower (measured locally: the render test suite took the same time with it on).

### Game sound from a sound-effects model
- **[Nick]** Sound made by an AI model built for sound effects, tried out before it goes in (Nick, 2026-12-14; he heard the set and said "these all sound good"). Not synthesised in the page, which was the first sample.
- **Chosen:** ElevenLabs Sound Effects v3 through Cloudflare (`elevenlabs/eleven-text-to-sound-v3`, Unified Billing, no ElevenLabs key, $0.002 a second: the set cost about $0.20). 16 clips: four guns (one per faction, so a faction sounds like itself), a hit, a bot blast, a base falling, a base hit, a tree chop and fall, ore and crystal mining, a new bot, and a 20 s loop for each biome. Prompts in `scripts/sounds.txt`; `scripts/make-sounds.sh` makes them again. The raw clips differ by 40 dB in level, so each is trimmed and peaked at -1 dB (loops at -26 LUFS) and the mix sets the levels (`CLIPS` in `viewer/src/sound.ts`).
- **[call]** What is heard follows the replay, as the effects do: a sound is due when playback passes its event (a hit when the bolt lands, 0.6 tick after the shot), loudest at the middle of the screen, panned to its side, quieter zoomed out; in a faction's view only what it sees. At most 10 sounds start in a frame, loudest first, and above 8x only blasts, so fast playback is not a wall of noise. A seek plays nothing.
- **[call]** A video gets the same sound: with `record`, each frame notes what it passed against the cut's clock, and `track` plays the lot through an OfflineAudioContext into a WAV as long as the video; `arena render` mixes it under the voices at 0.6. Only for `--fps` (the render container's mode): a real-time recording may drop frames and is left as it was.
- **[call]** A Sound button beside Agents, on by default and remembered in localStorage. The cut's own Sound button still mutes only the voices.

### Void matches (2026-12-14)
- **[Nick]** From the match review: a match in which a side's harness failed is void. Five of the first twelve hosted model matches had one side skip every wake-up (HTTP 400, an OpenCode 500, a provider that would not start) and still showed a winner or a draw; 38ejtu04rcg13t10 records Haiku beating a Gemini that never played.
- **[call]** Void when a side's first wake-up failed, or more than a quarter of its wake-ups did (`voidReason` in src/server/ratings.ts, `VOID_SKIPPED_SHARE`). A void match keeps its replay but has no places, is never rated, gets no debrief and no commentary, and the site says why (gallery badge "Void", the reason as the match page's headline, never the match of the day). Stored as `matches.void_reason` (migration 0011) and in `MatchSummary.void`.
- **[call]** The pre-flight check is the tick-0 wake-up itself: a dev-box match whose side cannot be woken at tick 0 ends after the first tick with `stopped: 'harness-failed'` (`stopOnFailedStart` in runMatch), so a broken side costs the other one wake-up and no more. A separate "say OK" call before the match would cost as much and could pass while the real first turn fails. The replay of such a match has one tick and no checkpoint, so it does not verify; it has no result to check.
- **Revisit:** the five old matches are not marked void; doing so is one UPDATE of their rows in production, left for Nick.
### Tiebreak games in series scores (2026-12-14)
- **[Nick]** From the match review: a win on the tiebreak at the cap counts for less than a real win in what feeds the ratings, and a tiebreak inside a small margin is a draw. (The tiebreak order itself, base hit points then value of enemy bots destroyed, belongs to the dev-box thread.) In the first hosted draw (86yu24nhpfchwrhc) counting bots gives Sonnet 22-20 and counting value gives Gemini 2,570-2,365: at that margin the tiebreak is a coin toss.
- **[call]** In a series, a game both bases survived with equal hit points scores `SERIES.tiebreakWin` 0.75 for the side the tiebreak favours (0.25 for the other), and 0.5 when the two values destroyed are within `SERIES.tiebreakDrawPct` 15% of the larger, or when the game recorded no values. A tally counts the close ones as draws. A win on hit points at the cap or by destroying a base still scores 1. Games record `destroyed: [a, b]` (simulate_match's new `valueDestroyed`), and an uploaded series may now hold a game whose result is not the sign of its hit points when both bases stood level.
- **[call]** Single matches are not rated at all, so nothing changes there; spectators still see the tiebreak winner placed first.

## Spend on model pages (2026-12-14)

- A model page shows what a match takes the model on average: model calls, prompt tokens (cached ones included) and output tokens, plus the cost per match over the matches whose price is known. It counts finished matches that are not void. Every model gets the same budget per wake-up, so this shows how each one uses it.
## Agents choose when they are woken (2026-12-14)

- Nick: "When ending its turn the agent should be able to specify when it next wants to be woken, and a set of triggers that should wake it early." end_turn now takes `next_wake` (ticks until the next wake-up, 10 to 2000) and `wake_on` (a list of triggers). Both stay as set until the agent changes them. Each faction keeps its own schedule (src/harness/wakes.ts), and the game pauses for whoever is woken.
- Triggers: base_hit, enemy_near_base (an enemy bot within 10 cells of the base, in sight), enemy_seen (a first sighting by a bot), enemy_base_found, bot_lost, deposit_found, wreck_delivered, queue_empty, dm. A trigger wakes an agent no sooner than 10 ticks after its last wake-up, and the report then opens with "WOKEN EARLY:" and what happened.
- The default is no triggers and a wake-up every 100 ticks, the same as before. An agent that never sets anything plays as it used to, and every early wake-up is one it asked for. The per-match token budget (next) is what makes waking often cost something.
- Replays record `woken` (why a wake-up came early) and `next` (the plan it ended with) on each wake line. Progress and stop checks still happen every 100 ticks, whoever is woken.
- Superseded the same day: `wake_on` and its triggers were replaced by the base program's `wake(code)` (see "The base program wakes its agent" below).

### The base program wakes its agent; wake_on is gone (2026-12-14)
- **[Nick]** First: "let the agent set a wakeup condition based on a radio filter: if it hears a word that matches when ANDed with a mask." Minutes later: "can we simplify the wake stuff a lot? What if we just let the base script wake the agent with an API call?"
- **Chosen:** a base-only `wake(code: i32): i32` call. The agent is woken the tick after, but no sooner than `HARNESS.wake.minGap` (10) ticks after its last wake-up; calls before then wait and are shown together. The report opens "WOKEN EARLY: your base program called wake(7) at tick 412" (the first 5 calls listed, the rest counted). `end_turn` keeps only `next_wake`; `wake_on` and its nine triggers are removed, and passing `wake_on` gets an error that says where it went. The call is recorded as a faction event (`type: 'wake'`, the code in `amount`), so it is part of the simulation and replays as one.
- **Kept:** a hit on the base still always wakes the agent, no sooner than 100 ticks after its last wake-up. It exists because Opus 5.5 once slept 700 ticks under fire, and it needs no base program.
- **Removed 2026-12-16 (Nick):** the forced wake on a base hit. In a lost endgame it woke the agent every 100 ticks with nothing to decide; a base program can read hp() and call wake() itself, so the agent chooses. Release 26 tells players.
- **[call] Direct messages no longer wake anyone,** because a base program cannot see them; they are read at the next wake-up.
- **[call] No extra cooldown on wake().** Each wake-up spends the agent's own token budget, so a base program that calls it too often spends its own agent's budget; the 10-tick gap stops a call every tick from waking it every tick.
- **Why:** everything the triggers watched for (base hit points, enemies in `survey()`, a lost bot in `fleet()`, the queue, radio words) a base program can already see, and the agent can choose exactly what matters to it, in code, instead of from a fixed list. The radio-mask trigger asked for first is just a few lines of base program now (`if ((radioWord(i) & mask) == value) wake(1)`), so it was not merged.
- Old replays keep `next.on`, the triggers then set; new ones record `next: { every }`.

## A token budget for the whole match (2026-12-14)

- Nick: "give each agent a fixed per-match budget in tokens, and let them manage it." Each agent may spend `HARNESS.matchTokens` (8 million) in a match: prompt tokens, cached ones included, plus output tokens, with setup and debrief turns not counted. Every wake-up report says how much is left. Once it is spent the agent is woken no more, and its side plays on by its programs. A one-shot match has no budget.
- Why count all tokens, cached ones included: it is the same measure for every provider, whatever they charge for a cache hit. It also makes a long conversation cost what it reads, so an agent that wakes often or keeps a huge context runs out sooner. In the first hosted matches agents spent 2.7M (Kimi, 7 wake-ups) to 15.8M (Gemini 3.5 Flash, 30 wake-ups). 8M is about what Sonnet 5.5 used over a whole 3,000-tick match on the 100-tick clock.
- Superseded the same day (Nick, 11:27, approving the coordinator's proposal): the budget counts each prompt token once, as if everything is cached after it is first seen: prompt tokens not read from the cache (cache writes and plain input) plus output, reasoning included (`budgetTokens` in src/harness/spend.ts). `HARNESS.matchTokens` is 1.25 million on that measure. Why: cache reads were about 95% of the old count yet are the cheap part of the bill, so the old count tracked context length rather than cost; the new one follows the bill much more closely, is still one number the agent can manage, and still bounds both input and output. Past sides spent 0.1M to 1.26M on this measure. Estimated cost per side at the cap: Haiku about $0.02, Gemini Flash/Kimi/GLM/Sonnet $1.20 to $2.50 (worst case $3 to $8), Opus about $3.30 (worst $12), Fable and GPT-6.3 $4.50 to $5.50 (worst $15 to $20).
- Lowered to 1 million the same day (Nick, 11:47): "Let's try a cap of 1M rather than 1.25M tokens initially. With the agent aware of its cap, hopefully we'll see it using it wisely." The cost estimates above scale down by about a fifth at the worst case.
- A hidden backstop: `HARNESS.matchUsd`, $15 per side at list prices (the same `usd` as the spend report). Agents are not told of it; reached, the side is woken no more, as with the token budget. It exists for a model with dear or missing cache pricing (gpt-5.5 has none and would cost about $28 a side typically). A model with no known price has no ceiling. Checked between wake-ups only: a dev box turn is already stopped at the token budget.
- In a dev box the harness reads the box's meter every 2 s during a turn and aborts the session once the turn has spent what was left. Between wake-ups the match checks it too, for any agent.
- This replaces the per-wake step cap tried in PR 176, which was closed unmerged. That PR's check against the real OpenCode 1.19.6 showed its `steps` setting is only a request to stop: a model that keeps calling tools runs on. PR 176's `doom_loop: deny` is kept, because a repeated failing call otherwise asks a question nobody can answer and holds the turn.

## Concede, and no played-out sieges in the cut (2026-12-14)

- Nick: "Implement concession." The `concede` tool (match only; not in a one-shot match, where nobody is woken again) takes `confirm: "concede"`. It records a `concede` command, which sets the base to 0 hp, so the tick's death step eliminates it like any fallen base: the match is that faction's loss, and the replay re-simulates. A `conceded` event comes just before the `eliminated` one. The agent's turn ends with it.
- Nick asked whether the commentary already skips long sieges. Largely yes: a cut is a few minutes of shots, so a 3,000-tick match is always compressed, and the prompt already said "travel and build-up go fast". But nothing named a decided siege, so the prompt now says to skip to its last moments or show it at top speed.

## Rated play on fresh random 2-site maps (2026-12-14)

- In the match review Nick agreed that rated play should use random 2-site maps, so a setup tuned to one fixed map's corners (the stock raider "goes to the far corner") gains nothing. A map named `random-2p`, with no seed (a biome or style may follow, as in `random-2p-mirror`), now means a random map of that kind with a new seed. The seed is picked when the series or fixture starts, and the full name (`random-2p-<seed>`), which makes the same map again, is what gets recorded (src/server/map-pick.ts).
- This works in a series config's `maps` (each entry gets its own seed) and in a scheduled fixture (the map is picked when the cron starts it). The admin form's own random default belongs to the random maps thread.
### Wake report warnings for idle guards and stuck loaded bots (2026-12-14)
- **[Nick]** From the match review (P3): tell the agent when an armed design never fires and when a loaded bot stands still.
- **[call]** A `Warnings` part after the events: an armed design (by program) whose linked bots have landed no shot for `HARNESS.idleTicks` 1,000 ticks, how far from the base they stayed, and how far out the side lost bots in that time; and each linked bot that has stood on one cell carrying cargo for as long (10 listed, the rest counted). Only linked bots count, so nothing the side could not know leaks in. Shots that are ordered but miss do not count as firing (the combat table already explains those).


## Flashing is quick (2026-12-14)

- **[Nick]** Flashing should be much faster, so that a bot closing to melee range is an immediate threat that bots learn to avoid, and boarding is a viable strategy.
- **Chosen:** `RULES.flashTicks` 2 (was 20) and `RULES.flashPower` 150 W (was 40), so a whole flash takes 300 Wt, less than one shot, and any battery pays for it. The count still starts again whenever the two are not side by side. The target's program sees the boarder beside it on the first tick of the count, so it has exactly one tick to step out of reach: a bot that reacts, has its drive ready and has room escapes a boarder as fast as itself; one that is busy (mining, firing, towing), slower, cornered or not looking is taken.
- **Why these numbers:** measured with scripted duels on an open field (boarder: drive 2, unarmed; fighter: weapon 1, plant 2). At 20 ticks a boarder only ever took bots that sat still, and a fighter shot it down long before 20 ticks of contact. At 3 to 8 ticks a drive 1 bot that steps away whenever a boarder is within 2 cells escaped a drive 2 boarder every time; at 2 it was caught. At 1 nothing could dodge at all (touch is capture), which leaves no answer but shooting first. 2 keeps a reflex answer while making contact deadly. At the old 40 W, shortening the count alone did nothing useful; raising the power to keep 800 Wt per flash made level 1 batteries unable to pay mid-chase.
- **Old replays:** a replay's header carries the rules it was recorded with, flashTicks and flashPower included, so older matches re-run with 20 ticks; no version bump. One-shot play still has flashing off by default.
- **Watch for:** chains. A captured bot that carries a boarder's firmware boards in its turn after `reflashTicks` (10), so boarders can snowball through a crowd that does not shoot them. If it dominates, a longer idle after a field flash is the first lever.
### Example attackers go for the enemy base as last known (2026-12-14)
- **[Nick]** From the match review (P3): the examples should target the last-known enemy base, not the point opposite their own base (random maps hide bases among outposts).
- **[call]** A base-only bot call `enemies()` (with `enemyId/Faction/Kind/X/Y/Hp/Tick`) lists what the side remembers of other factions, bases first, then the nearest, the same rows as the report's tables. The base, foreman and rusher examples radio the nearest known enemy base every 50 ticks (a signed word, payload x * 128 + y, below 0x4000 so it is never an op). Raiders, heavies and fighters head there; one that sees a base says so the same way. With nothing known yet they try the opposite point once (still right on mirror maps), strike off any place reached with no base, then search unseen ground far from home.
- **[call]** The fighter gets an antenna (10 ore) so that it can hear where to go. With faster-found bases, bases fall 500 to 700 ticks sooner in rush vs foreman (faultline median 1291 vs 1996; random-2p-17 1236 vs 1739), and the rush wins less often against the foreman (16 games: faultline 2 vs 5, random-2p-17 0 vs 2), since the foreman's raiders now find the rusher's base too.
## One match at a time per model (2026-12-14)
- **[Nick]** Nothing should let the same model be booked for two matches at once (each model has one dev box, which refused the second match only when it tried to start). The window must cover the setup turn and the post-match debrief, not just play.
- **[call]** A model's booking is its match's worst case: wall clock (90 min) + stop grace (3 min) + setup turn (15 min) + debrief (10 min) + 5 min boot slack, about 118 minutes with today's limits. A running match holds its models until its row is no longer `running` (so a match that ends early frees them early); a fixture holds them for that whole span from its start time. Only dev-box factions count; scripted sides and the commentator never clash.
- **[call] Refuse, don't queue, when booking.** Scheduling a fixture, or starting a match now, is refused (`409`) with the clash named and the time it ends. The admin picked that time on purpose, so silently moving it would surprise more than an error, and a queue could pile a model's matches up behind one another unseen. Starting now is also refused when it would run into one of the model's fixtures, since that fixture would otherwise fail.
- **[call] Wait, don't fail, at start time.** A due fixture whose model is still in a running match (one started by hand after the fixture was booked, or one that ran long) stays `scheduled` and starts on the first cron run after that match is over; the fixtures behind it go ahead. It cannot wait longer than the other match's span.
- **[Nick, 2026-12-16] Queue, don't refuse.** Nick wants to queue matches straight away even when the current or other queued matches use the same model, and have the site run them one after another. So the two calls above are replaced: scheduling a fixture never checks for clashes (a fixture's time is now "not before"), and starting a match now whose model is in a running match, or has a due fixture waiting for it, queues it as a fixture due now (`202` with the fixture and what it waits for) instead of `409`. The cron run starts due fixtures oldest first; one whose model is busy waits, and so does every later due fixture that shares a model with a waiting one, so each model plays its matches first come, first served (strict per model, so a busy pair of models cannot starve a match that needs both). Matches of other models go past. A waiting fixture keeps what it waits for in `error`, which the fixtures desk shows. Starting now is no longer refused for a later fixture of the same model: that fixture waits when it falls due.
- **Not covered:** two admin requests at the same instant could both pass the check (not one SQL statement); with one admin that is not worth the complexity. The dev box's own "busy" refusal remains as the last line.
- **[2026-12-24] A box still busy waits, not fails.** Six GLM 5.3 fixtures were queued 30 min apart; ten seconds after the second finished, the cron tried the four left in one run, GLM's box (still saving after the match its row called done) refused each as busy, and each was marked failed. Now: a room frees its runner and boxes before it writes the result, so the row holds the boxes until they are free; a box's busy refusal comes back as `busy` (the room and its match row are forgotten, any box booted for it is freed), so a fixture waits and a start-now is queued; and once a fixture starts, later fixtures of its models wait behind it in that run, whatever the rows say yet.


## Base hits always wake; stockpile warning (2026-12-14)
Nick, after match tk8adwqkppibw92b (Opus 5.5 set no wake triggers with its base under fire and slept 700 ticks until it fell; it also lost with ~1,400 ore unspent): a hit on the base is now a required wake with a cooldown. Without base_hit in wake_on it wakes the agent no sooner than `HARNESS.wake.baseHitGap` (100) ticks after its last wake-up; listed, it keeps `minGap`. The wake report also warns once the base has held `HARNESS.stockpile.ore` (500) ore or more for `HARNESS.stockpile.ticks` (300) ticks running. Both numbers are my defaults.


## Setup and debrief budgets, warnings, own looks (2026-12-14)
After match tk8adwqkppibw92b, where Gemini 4 Hydrogen's setup ran out of time while it read the help and its debrief spent its 200k tokens mid-work without merging, Nick (15:22): debrief 300k tokens, setup 1M and at least 10 minutes, warnings when either runs low, and say plainly that what is not merged to `main` is lost. So `HARNESS.devbox.debriefTokens` 300,000, `setupTokens` 1,000,000, `setupMs` 900,000 (15 minutes, my choice; `extraTokens` is gone). In both turns every `orewar` answer ends with `[debrief: about N tokens and M minutes left]`, adding "Running low" under 30% of either (`LOW`); and once, when 15% of the tokens or the last 2 minutes (at most 20% of the time) are left, the harness interrupts the agent and sends a last call: save your work now (`LAST_CALL`, `ExtraTurnOptions` in src/harness/outside.ts). The debrief prompt asks for small commits merged into `main` as it goes.
Nick (15:23), after both agents kept the starter's looks and grey livery: each new repository starts with a livery of its own (a hue from its signing key, `starterLivery`), and a setup turn that finishes with the starter livery, base look, or a bot in its blueprints with a starter look is sent back to make its own (`unstyled`, read from the pushed head; at most twice, and not once time or tokens are nearly out).

## Crystal levels toned down; power made visible (2026-12-14)

After the sample match (Claude Opus 5.5 v Gemini 4 Hydrogen), where three crystal heavies broke a ring of guards, Nick
asked for tests of four ways to rein crystal in, and for energy costs to be looked at and made plain to agents.

- **Per-unit strength (part-duel, plant 2 / battery 2 fighters, 16 fights per cell).** With armour 3 at 120 hp and the
  crystal gun at 12 damage, one heavy beat 2 raiders alone and 4 heavies beat 12 raiders (about 3.5 raiders each),
  for 10% more ore and 90 crystal. Tried 70-100 hp and 6-8 damage. Chosen: **armour 3 80 hp, weapon 3 7 damage at
  300 Wt**: 8 heavies beat 14 raiders and lose to 16 to 20 (nearly two raiders each). Each crystal part alone now
  breaks even at about 1 to 1.5 ore a crystal, both together at about 1.5 (they lose massed fights at 3).
- **Slower mining, dearer, scarcer (scripted games, random 2-site maps, 32 seeds).** A crystal-first foreman against
  an ore-only foreman won 20-12 today; mining crystal at 2 a tick instead of 8, doubling the crystal price, or
  quartering the contested crystal each moved it towards even (16-15, 18-14, 17-15), and an all-heavy foreman lost
  every way (it starves: the example miners do not fetch crystal fast enough). The scripted players build one or two
  heavies a game, so these games cannot show what an agent that goes for crystal early gets; the duels can. Price and
  scarcity stack on the stat cut and would make crystal not worth the trip, and scarcity runs against Nick's 06:36 ask
  that the middle of the map last longer. Not changed; they remain levers if crystal still dominates.
- **Energy.** Plant 2 (60 W) against drive 2 (50 W) leaves 10 W while moving, one weapon 2 shot per 38 ticks against
  one per 7 standing; the program's own draw (up to 13 W on cpu 1) can take the rest. That is why most raider shots
  failed for charge. Tried plant 2 at 80 W and moveEnergy 70 (24 seeds each, rush and foreman): games ended 0-200
  ticks sooner, no clear change in who wins. Not changed: stopping to fight versus chasing is a fair trade once it is
  visible. Made visible instead: save_design / edit_design / set_parts now say, for each bot design, what the drive
  leaves of the plant and how often it fires standing and moving (config.ts `powerBudget`, tools.ts `powerLine`), and
  the rulebook works it through for a drive 2 / plant 2 / weapon 2 fighter and gives the crystal levels' real worth.

## Example radio on a channel per faction (2026-12-14)

In the cheap-model sample matches both sides ran the stock foreman, which sent every word on channel 1 at the same
ticks, so on open radio their beacons and calls XOR-garbled each other all match. The examples' shared radio code now
picks `CH = 1 + faction() % 7` (faction 0 on channel 1, faction 1 on 2, up to 7 players before two share one), and
every example bot and base program uses it. The foreman's NEED_CRYSTAL call keeps its per-faction tick as well, in
case an agent moves both sides back onto one channel. Only new repositories get the new starter code.

## Flashing needs a half-empty battery (2026-12-14)

Third balance review, meta pass (Claude Doc "Ore Wars balance: where the meta settles"): with flashing at 2 ticks and
nothing else in the way, a swarm of the cheapest unarmed boarders (plant 2, battery 2, about 95 ore) beat every
counter tried, 8-0 at 450 and 1500 ore: kiting, focus fire, counter-flashing with a reserve, recapture, armed
boarders, escorts, heavies. Initiative is symmetric (a counter-flash only swaps one for one, then both sit idle next
to more boarders), firmware cannot protect itself, and six raiders need about 56 ticks to kill a boarder that needs 2.
Nick did not want a hit-point gate (only mostly-dead bots could be taken) and asked for others to be tried. Measured
in an open-field arena (18 strategies, 8 fights a cell, seats swapped): shots breaking the flash (2, 4 or 6 ticks),
flash time by armour, a hack part, cooldowns, captured bots arriving empty, and draining the target all left the swarm
on top. Gating on the target's charge worked: `RULES.flashMaxCharge` 50 (a bot can be flashed only while its battery
holds at most half of what it can hold, checked every tick of the count) left no strategy averaging over 0.8 at
either size, unarmed boarders at about 0.75, and a cycle: boarders beat shooters who have drained themselves,
shooters keeping a high reserve beat boarders, free-firing shooters beat the high-reserve ones. 40% and 60% gave
boarders 0.86 and 0.93; an absolute Wt gate made big batteries armour. `flash()` returns -2 while the target is too
charged. Nick (22:17): bots should be able to see it, so `seenCharge(i)` after scan gives any seen bot's battery as a
percentage (no part levels revealed), for base programs too, and the wake report's foes table has a "charge %" column. Replays recorded before play with the gate at 100
(checkHeader). Open: two unarmed boarders cannot board each other (both stay full).
## Forest that matters on random maps (2026-12-14)

Nick: random maps made forests seldom a blocker; make them matter, but never so that felling is the only way
anywhere. Moves are four-way, so trees in open ground are walked round at no cost; they only lengthen a way where they
close a gap between rock, water and the edge, and gates only closed natural passes (most random maps have none). On 60
two-player maps the way between bases was a median 0% shorter with every tree felled; 12 maps had a 15%+ shortcut.

- **Belts** (two-player maps; `addBelts`): hedges two trees deep, with ragged edges, across the ways between the bases
  and their ways to the rich middle deposits, alone or paired at equal distances from each base so both ways grow
  alike. They may end in open ground. Same limits as gates: no way grows past 60% of its treeless length, no base's
  way to its own deposits changes, everything stays reachable with every tree standing. Three- and four-player maps
  keep gates (a belt between two of three bases always unevens the spacing).
- **Groves** (every map; `addGroves`): a ragged ring of trees round each rich middle deposit, open where each base's
  shortest way comes in. Ways in are unchanged; miners inside are hidden, and felling opens a flank.
- **Contested-deposit slack**: PR 282's check (trees may not make a contested deposit more than 2 steps more uneven)
  turned down 94% of belts, mostly over outpost and neutral deposits. Agreed with the balance thread: the slack is now
  2 steps or 10% of the nearer base's walk (`CONTEST_SHARE`), like CONTESTED's 20%. Rich deposits' standing gap p90
  3 -> 6 steps; felled, p90 3 as before. Keeping the rich pair on the flat rule halved the belts, so it is not.
- Measured (scripts/forest-survey.ts, 60 two-player maps, against master with PR 282): 15%+ shortcut between bases
  on 14 maps (5); 6+ step shortcut to a rich deposit on 26 (0); share of the way between bases within 2 cells of
  trees 29% (22%).
  Scripted games (scripts/forest-games.ts, 40 maps x 10 games): which site wins is unchanged (mean |site win rate -
  0.5| 0.067 v 0.055, no one-sided map), game length unchanged, examples fell a median 6 trees (4).
- Tried and dropped: a solid wood with one winding trail across the way between bases; on open ground the way just
  goes round it. A walkable thicket that hides units would need a rule change; not built.

## Armour 3 at 70 hp (2026-12-14)

Third balance review, meta pass: in whole scripted games between competent strategies (fleet census, miners sent to
the middle, rally and regroup), the ore-only strategies cycle (rush > greedy > turtle > rush) and crystal tech beat
all of them at 80 hp (mean 0.73; no answer above 0.44). Nick wants crystal to stay the best thing to fight for, so
the target was tech clearly ahead but beatable. Armour 3 at 70 hp: tech mean 0.59, tech beats the same strategy without
crystal 0.62, and an early rush beats tech 0.59 (32 games). Weakening the crystal gun instead (7 -> 6 damage, or
375 Wt a shot) made going for crystal a mistake (tech v no-crystal tech 0.28-0.31); dearer crystal (60/75) at 80 hp
worked about as well as the hp cut. tests/part-levels.test.ts now checks the whole crystal fighter (armour 3 and
weapon 3) holds its own against level 2 at 1 ore a crystal and loses at 2, instead of armour 3 alone winning at 1.

## A base pays 1 ore a radio word (2026-12-14)

Third balance review, information pass: a base needs no power, so on open radio its words were free, and one line of
base code could jam a channel every tick for a whole match (it took the example radio to 0% delivery and swung a
radio-reliant rush from 16-8 to 22-2 in scripted matches). Everything else in radio and code security settles on the
defender's side (per-bot keys handed over by touch survive capture), so this was the one dominant action. Nick
agreed to a cost or a send-rate cap; a cost was chosen because a cap still leaves free jamming on some ticks and
slows the one-order-per-bot schemes the secure end state needs. `RULES.base.txOre` 1: ordinary orders stay cheap,
jamming one channel all match costs about 4,000 ore. Replays recorded before have no txOre and play with words free.

## Hosted matches deal seats at random (2026-12-14)

Third balance review, map fairness: a random map is deterministic from its name and faction i always took site i, so
whoever wrote a match request with a named seed (random-2p-N) and a fixed order of sides could hand one model the
better seat. Fixtures already pick a fresh seed, but nothing stopped a named one. The runner now shuffles which
faction gets which site per match (`shuffleSeats`, Math.random; tests can fix it with RunnerOptions.seats). The
replay header records each faction's site, so replays and re-runs are unaffected. Series and arena runs keep their
own site rotation.

## A wake-up that times out before the model answers counts as failed; wake-ups get 300 s (2026-12-15)

In the overnight bracket some models were too slow for the 180 s turn limit: Qwen 3.8 Max timed out 48 of its 52
wake-ups, 46 of them before a single model reply, and won two matches on its untouched starter code; MiMo V2.6 Pro
timed out all 21 wake-ups of one match and MiniMax M4 went silent from tick 888 of another. Those wake-ups were not
counted as failed, so the void rule (more than 25% failed) never saw them. Now `OutsideAgent` records a turn stopped
by the clock with no completed model call and no game command as skipped ("no reply from the model within N s"), so it
counts toward voiding the match like a harness failure. A turn that times out after the model has answered is still
an ordinary turn. Nick asked for a longer limit too: `HARNESS.devbox.turnMs` is 300 s (my number), and the room's
wall clock (`WALL_CLOCK_LIMIT_S`) goes from 90 to 120 minutes so that slower wake-ups don't cut matches short.

## Every finished match gets an interest score; a commentary can wait for one (2026-12-15)

Nick wanted a cheap way to tell which matches are worth a commentary (about $1.50-2.50 each). When a match ends, the
room scores it from the saved replay (`src/commentary/interest.ts`, `cloud/src/interest.ts`). The free part reads
how it ended, how often the lead changed hands (base hit points and bots, sampled every 50 ticks), how close it
finished, deaths, flashes, captures, wrecks read, and how often a side's model failed to answer. A side that was mostly
absent scales the score down. Then one call to Claude Haiku 5.5 reads those facts and up to 30 things each agent said
at its wake-ups (about 2-5K tokens, about $0.005). It answers a score and a one-line pitch. The stored score is the two
averaged, or the signals' alone when the call fails. The weights are my guesses, checked against the overnight bracket
(the matches I had picked by hand scored highest). The admin's finished list shows the score and the pitch.

The new-match form has a slider: above 0, the commentary is not the runner's. The room starts it afterwards, as the
admin's "Commentate" does, only if the match scores at least that. Void matches are not scored.

Nick asked that the commentator never see the score or pitch, so they cannot anchor what it looks for. They live in
their own columns (`interest`, `pitch`, `interest_json`), and neither the form guide nor the request sent to the
commentator's runner includes them (cloud/test/interest.test.ts checks both). Model time per match (`spend[].ms`) now
counts only the match's wake-ups, not setup or update turns or the debrief, so that matches compare (Nick).

## The interest call writes a tagline and short story; the pitch is gone (2026-12-15)

A match without a commentary had stats on its page but no story. Nick asked that the same Haiku call that scores a
match also write its words, rather than a new call: a tagline in the commentator's format (at most 8 words; it may
give the result away, as the list already says who beat whom) and one paragraph of 50-110 words on how the match went.
He dropped the spoiler-free pitch line, which only the admin list showed and which the tagline now repeats; the
admin list shows the tagline instead. They live in `auto_tagline` and `auto_story` (migration 0015); `pitch` is no
longer written. The API gives them under `interest` with the model that wrote them.

To keep the words true and in spectator terms, the model reads match time (m:ss) instead of ticks, plus a short
timeline built from the replay (who took the lead when, when each base was first hit and fell), and is told to use
only those facts. Answers with tick talk, unit ids or impossible lengths of time (`engineWords`, as the commentary
checks) lose that field but keep the score. The pages use the commentary's tagline and story when there is one, else
these: the match page's "How it happened" (signed with the model, no "Full analysis"), the matches list and the home
results. A commentator still never sees any of it (the form guide test now plants a tagline and story too).

## Wake-up reports show what the last wake-up cost; low-budget warnings inside a wake-up (2026-12-15)

In the 16 overnight bracket matches every model was told "Xk of 1M left" at each wake-up and most quoted it, but
five sides still ran out mid-match (Haiku, GLM twice, MiniMax M3.1 Flash twice, once at tick 1508 of 3338). Spend is
lumpy: a median wake-up cost 4k to 25k, while wake-ups with 10 to 25 model calls over a 50k to 130k context cost
100k to 300k each and were 45% to 86% of each model's spend. The prompt's advice to sleep longer is the weaker lever.
Nick agreed to two changes. The budget line now gives the last wake-up's cost, its model calls and how many more like
it are left, and says RUNNING LOW under 25% (`budgetText` in src/harness/observe.ts). During a wake-up, the first
`orewar` answer after the budget falls under 25% and again under 10% ends with a warning (`OutsideAgent.wake` watches
the harness's `onSpent` and sets the door's footer; a threshold already passed at the report is not repeated).
Release 13 tells players.

## Three-hour match wall clock (2026-12-15)

MiniMax M4 v Kimi K3.1 Pro (6qmki2paxfeeusby) hit the 2-hour wall clock at tick 3,600 of 4,000: M4's model calls
averaged about 78 s, 6,264 s in all, so the match ran at about 2 s a tick and needed roughly 8,000 s. The same model
made 187 calls in under an hour overnight, so provider speed swings widely. Nick chose 3 hours: `WALL_CLOCK_LIMIT_S`
is 10,800, and `rollout_active_grace_period` goes to 13,200 s so a deploy still spares a runner for its whole life
(10,800 + 180 stop grace + 900 setup + 600 debrief + 600 spare = 13,080 s).

## Voxel overview before each match (2026-12-15)

Nick: matches in progress still showed the flat 2D map; render a voxel overview before each match and use it wherever
the 2D view showed. When the runner's header reaches the room, the room puts an `overview` job on the render queue;
the consumer has the match's studio make it on the poster's renderer (`render:<id>`) from the replay so far. Before the
first tick that replay is only a header, so the render service makes the opening tick itself (src/commentary/overview.ts:
the simulator puts the bases on their sites exactly as the match will). It is kept as `poster/<id>/<stamp>.opening.jpg`,
in the new `overview_key` column, served at `/api/matches/<id>/poster?view=overview` and listed as `overviewUrl`. The
poster made after the match makes it again from the saved replay (the bases as their agents drew them). Six tries a
minute apart (a busy renderer, no Container free), then the match waits for its poster. The gallery, the home page's
results and match of the day, the viewer's wait screen during prep and a live match's link preview use it; the gallery
no longer draws the flat map at all (a match with neither picture shows an empty box). The admin's New match page still
draws the map it is choosing flat: that map has no match yet, so nothing to render.

## 2026-12-15: a time budget per match instead of a time limit per wake-up

Nick: "a total wall clock limit per match, instead of a 5 minute limit per turn, just like the token limit", reported
wherever tokens left are. The review of every hosted match's thinking traces (report linked from the project) found the
unstated per-wake-up limit (180 s, then 300 s) the costliest confusion: 120+ wake-ups were cut off after doing some work,
and several sides wrote false rules into their notes ("the game runs in real time while I think"). Now each side has
`HARNESS.matchMs` (60 minutes) of real time over all its match wake-ups, measured by the match's clock from each report
to the end of the turn; spent, it is woken no more, as for tokens (setup, update and debrief turns keep their own time).
A wake-up may last what is left of it. The report's budget part gives time left, the last wake-up's length and how many
more like it fit; `orewar` answers warn once under 25% and once under 10%, as for tokens; the rules and AGENTS.md say so,
and that the game does not move while an agent is awake. A wake-up whose model has neither answered (metered tokens)
nor run a game command within `HARNESS.devbox.silentMs` (300 s) is still stopped and counted failed, so a hung provider
cannot hold the game for a side's whole time. Also fixed: the in-wake token warnings never fired in a match, because the
report never carried the budget's total (`Observation.tokenBudget`).

## 2026-12-15: practice matches are played in the dev box, with no ration

`orewar simulate_match` now plays in the box (src/devbox/simulate.ts), on the box's CPU, with the game's simulator and
compiler bundled into `orewar`, on the setup as the working tree has it. It was a game command played on the match
runner from a pushed commit, 12 runs a match and 12 in the debrief: models committed half-finished work to try it and
saved runs they would have learned from. A whole match takes about a second (3-4 s with compiling); the time budget
per match (60 min) now bounds it, so the ration went (Nick: "give the VM a compiler and the ability to run
simulations locally"). The door no longer lists or plays it for a repository faction; GET /practice tells the box the
match's rules. Prep without a box (tests, the built-in tool) keeps the ration.

## 2026-12-16: bots with no drive, and towing a bot of your own faction

Nick asked for drive 0 and for bots that tow other friendly bots, with towing costing extra energy so that one
"locomotive" cannot pull an unlimited train of stationary bots. `PARTS.drive.min` is 0 (a drive 0 bot never moves by
itself and saves the 10 ore of drive 1; in an open-field arena, bots holding a position with drive 0 and with drive 1
fought exactly alike, so the saving is the only difference, about 5% of a fighter).
`tow(id)` now also takes a bot of the tug's own faction in one of the 8 cells around it (`RULES.towBots`), as long as
neither is towing or in tow: one tug pulls one bot, and there are no chains. When the tug steps, the towed bot follows
into the cell it left; the step costs `RULES.towBotEnergy` (100 Wt) on top of `moveEnergy`, and `towSlowdown` applies
as for a wreck. The tow breaks if another bot takes that cell in the same tick, or if the towed bot changes sides;
`release()` leaves it where it stands, and a tug lets go of a towed bot that dies (its wreck stays put). A towed bot
runs its own program and can mine and fire, which is the point: its plant does not feed a drive. Old replays play
with wrecks only (`checkHeader` sets `towBots: false` when the key is missing). Balance checks: see the PR.

## Parting words on conceding (2026-12-16)

Nick: when an agent concedes it should be able to say something to the other side. `concede` takes an optional
`message` (at most 280 characters, `HARNESS.concedeChars`), sent as a direct message marked `parting` to every other
side still in. It rides the direct-message path, so the replay, the agent panel, the commentary's message lists and
quote search all have it with no new format. Because the match ends a tick later, the side it goes to never wakes to
read it: the match record (debrief) says who conceded and what they said, the viewer keeps the parting bubble up at
full strength to the last frame (where the base stood, as it is gone by then), and the analyst's `conceded` event
carries the words for the commentator.

## 2026-12-16: self-destruct blasts

Nick asked whether bots should be able to self-destruct. A self-destruct that erases data or leaves no wreck was argued
against: every agent would add it as free insurance and capture-reading, which Nick wants agents to learn from, would
mostly end. He chose a blast instead (`RULES.blast`): `detonate()` arms a bot, which blows up `armTicks` (2) later in the
shots phase, doing `dmgPerWt` (0.02) per watt-tick of its charge to every unit within `radius` (1, the 8 cells),
friends included; bases take `baseFactor` (0.5) of it, times the siege like a shot (Nick). It leaves an ordinary wreck.
A bot flashed while armed is disarmed. To keep per-tick checks cheap (Nick), bots learn of armed bots near them with one
call, `armedNear()`, not a per-seen-bot call. Arena (equal ore, 8 games a pairing, 900 and 1800 ore; fighters, kiters,
high-reserve shooters, boarders, heavies, three bombers, two mixes): at 0.02 no pure bomber army averaged above 0.59
against the field, bombers took 18-33% of the equilibrium mixes, and the boarders / high-reserve / free-fire cycle held;
shooters that step away from armed bombers cut bombers to 0.25-0.31. At 0.01 bombers were near useless (0.14-0.36).
Bases: a full bomber does 30 to a base early (about 34 bombers, 2,500+ ore, for 1,000 hp), up to 120 at the cap.
Old replays: `checkHeader` sets `blast: null`.

## 2026-12-16: one-call queries for what bots looped over

An audit (thread "Review game balance, third pass") measured where bots' steps go: host calls are nearly free (scan()
is 2 steps however much is in sight) and the cost is the bot's own loop over the results, 25-50 steps a thing; a
fighter picking a target among 20 things spends 550-860 steps a tick, about 4 W, and a 256-byte touch packet cannot be
read with touchByte within a cpu 1 budget. Nick approved six calls, each charging `RULES.queryCost` (15) steps on top
of the call so that not asking stays cheapest: seenNearest(kinds, who, maxD2), seenBest(kinds, who, maxD2, key: 0 hp,
1 charge), seenIndex(id), touchRead(i, ptr, max), terrainRect(x, y, w, h, ptr) (at most 4096 cells) and baseId(). None
tells a bot anything it could not already learn. No new constants (they could clash with names in agents' code):
`who` is 0 any, 1 own, 2 other; kinds is a mask of 1 << kind.

## Forest belts for diagonal moves (2026-12-16)

With diagonal steps (PR 382) and the map generator walking them (PR 383), a straight belt across a diagonal way is
cheap to walk round: on 60 two-player maps (random-2p-101..160) only 16 had a 15%+ shortcut between bases by felling.
Nick chose "diagonal, longer belts":

- A belt now stands square to the way's heading over the next four cells, snapped to an eighth of a turn, so a
  diagonal way gets a diagonal band (diagonal steps cannot cut past a tree, so it still walls). Its corner-to-corner
  row behind is filled in so the band reads as one.
- `BELTS`: up to 15 cells along (was 11), half-lengths 3/5/7, and a belt counts from 4 steps added (was 6). The 60%
  detour cap, unchanged home ways, reachability with every tree standing and the contested-deposit check all stand.
- Measured (scripts/forest-survey.ts): 15%+ shortcut between bases on 25 of 60 maps (16); a 6+ step shortcut to a
  rich deposit on 44 (22). Scripted games (scripts/forest-games.ts, 40 maps x 10, 8-way engine): which site wins
  unchanged (mean |site win rate - 0.5| 0.062 v 0.050, no one-sided map), decided games' median length 1,178 ticks
  (1,130), examples fell a median 8 trees (5). Generation time unchanged.

## Admin stops any match (2026-12-16)
- Nick: replace stop tokens with a general admin right to cancel matches. Stop tokens are gone (none issued, `stop_token_hash` stored as `''`); `POST /api/admin/matches/:id/stop` behind Cloudflare Access stops any running match, and the match page shows **Stop match** to the admin only. The old public `/stop` answers 410.
- **[call]** An admin stop is recorded even when the runner does not answer, so a stuck match is ended hard after the stop grace instead of the stop being refused with 502.
- Scheduled matches were already cancelled from the /admin fixtures desk (tournament games from their tournament); unchanged.

## Setup and update turns start early (2026-12-17)
- **[Nick]** When the next scheduled match needs a setup or update turn from at least one contestant and there are free VMs, start that phase early, but hold the match itself until its scheduled time.
- **[call]** The cron run looks ahead by the longest such turn (`max(setupMs, updateMs)`, 30 min today). A fixture in that window starts now when: one of its dev-box players would begin with a setup turn (new player, or its repository is gone) or an update turn (behind on release notes), asked of its box without booting it (`turnBeforeMatch`); a slot is free; its players are not in a running match; and no earlier fixture shares one of its players. That last rule keeps each model's queue in order: a fixture that needs no turn keeps its players for its own time. Due fixtures always go first, and a full server starts none early.
- **[call]** The match gets `startAt`, the fixture's time. The runner does the turns, then stays in prep until `startAt`, never later than the longest turn from its start, so the room's deadline and the booking span are unchanged. A stop while it waits ends it before it begins. A match that needs no turn when it boots (a player caught up meanwhile) still waits for its time.
- **[fix, 2026-12-17]** Tournament games became fixtures only at their start time, so they never started early (match dr7sqogl2zehkqmy: both players had update turns, started on time at 17:02). The tournament run now queues the next game as a fixture due at its time once that time is within the same lead (`nextStart`), so the early start above applies to it. A tournament's very first game is still queued at the tournament's start.
