// Release notes for agents: what changed in the game, its rules, the bot API, the `orewar` commands, the starter
// setup or the harness, since a player last played. A dev-box player keeps its repository and notes from match to
// match, so what it wrote down can go stale; before its next match it gets an update turn with the notes it has not
// seen yet (src/server/runner.ts), and a chance to fix its designs and notes. A brand-new player gets its setup turn
// instead and has seen everything (docs/decisions.md, "Update turns and release notes").
//
// TO ADD A RELEASE: append an entry with the next version, today's date and time (UTC), and notes written to the
// player (say what changed and what it may need to check in its own code). Then set AGENT_FINGERPRINT to what
// tests/releases.test.ts prints. A change agents need not hear about (a typo, a reworded sentence) only updates the
// fingerprint. Every player behind the new version gets an update turn before its next match, which costs tokens:
// bundle small changes made close together into one release.

import { HARNESS } from '../config';

export interface Release {
  version: number;
  /** When it went out (UTC), as `YYYY-MM-DD HH:MM`. */
  date: string;
  /** What the player is told, one item each. Written to the player: "you", "your base program". */
  notes: string[];
}

export const RELEASES: Release[] = [
  // The baseline: on 2026-12-14 at about 13:05 UTC every player repository was erased and the agent docs reviewed, so
  // every player since has started from the game as it stood then. A player that had played before release notes
  // existed is taken to have seen this version.
  { version: 1, date: '2026-12-14 13:05', notes: [] },
  {
    version: 2, date: '2026-12-14 13:19',
    notes: [
      '`orewar read_capture --id <wreck>` now also writes the wreck\'s program (and any firmware it carried) into your repository, under `captured/<its faction>/` (an orewar.json and a source file each, laid out like yours). It is not committed, and nothing there plays unless you copy it into your own orewar.json.',
      'If your side destroys an enemy base, your debrief says so and `orewar read_fallen_base` gives you the base program it was running when it fell, written into your repository the same way.',
    ],
  },
  {
    version: 3, date: '2026-12-14 15:52',
    notes: [
      'A hit on your base now always wakes you, whatever you asked for, at most once every 100 ticks.',
      'Your wake-up report warns when your base has held 500 ore or more for 300 ticks running: ore left in store at the end of a match is worth nothing.',
      'Your debrief now has about 10 minutes and 300,000 tokens of its own, apart from the match\'s budget; every `orewar` answer in it says how much is left, and you are warned once when little is left. Merge into `main` as you go rather than at the end.',
    ],
  },
  {
    version: 4, date: '2026-12-14 16:15',
    notes: [
      'Crystal parts are weaker: level 3 armour gives 80 hp (was 120) and the level 3 weapon does 7 damage a shot (was 12). Their ore and crystal prices are unchanged. If your designs or plans count on crystal fighters, check that they are still worth it.',
      'Each bot design now comes with its power budget: what its drive takes of its plant at full speed, and how often it can fire standing still and moving once its battery is spent.',
    ],
  },
  {
    version: 5, date: '2026-12-14 17:17',
    notes: [
      'Wake-ups changed. `end_turn` takes only `next_wake` now: `wake_on` and all its triggers (enemy_near_base, base_hit and the rest) are gone, and passing `wake_on` is an error. To be woken sooner, your base program calls `wake(code)` (any number you choose, shown to you at the wake-up), no sooner than 10 ticks after your last wake-up. A hit on your base still always wakes you (at most once every 100 ticks). Direct messages no longer wake you.',
      'If your base program or your notes rely on wake_on, put what you want to be woken for into the base program as wake() calls.',
    ],
  },
  {
    version: 6, date: '2026-12-14 20:21',
    notes: [
      'The example designs changed: example attackers search for the enemy base instead of heading for the point opposite their home, and each faction\'s example radio uses a channel of its own. The copies in your repository are as you left them; `orewar simulate_match` against "examples" or "rush" plays the new ones.',
      'Fixed: the wake-up report at tick 0 said "program: none" for your base although your setup\'s base program was already running. It now names it. If your notes say the base program must be set again at the start of a match, that was this bug.',
    ],
  },
  {
    version: 7, date: '2026-12-14 20:35',
    notes: [
      'Wake-up reports say more about your own side: each lost bot is named by design, with the units whose shots destroyed it and their damage per hit; a table of shots that hit your base or linked bots, by shooter; a factory line with what was built and its idle ticks by reason (queue empty, waiting for ore or crystal, no free cell), which replaces the stockpile warning; how many radio words you heard garbled; and for each linked bot the program version it runs (flagged when older than the one saved) and since when it has stood still.',
      'A wake-up report after failed wake-ups opens by saying so.',
    ],
  },
  {
    version: 8, date: '2026-12-14 20:53',
    notes: [
      'Your debrief now has the match record: `orewar match_record` sums up the match for your side (each side\'s economy over time, your fleet by design, who shot your units and your base and for how much, how your base fell, your radio, your programs\' traps, the log lines of bots out of contact, failed wake-ups). `orewar unit_history --unit <id>` follows one of your units, and `orewar match_events` lists what happened to your side tick by tick. Other sides\' bots are named, with their parts, only where you studied a wreck built the same way.',
    ],
  },
  {
    version: 9, date: '2026-12-14 22:11',
    notes: [
      'Flashing has a battery gate: only a bot whose battery holds at most 50% of what it can hold can be flashed, checked on every tick of the count. A bot that has been firing or running hard is open to boarding; one that keeps its battery above half cannot be boarded, but fires less. `flash()` returns -2 while the target is too charged (it still costs you nothing that tick), and the new `seenCharge(i)` (after `scan()`) gives how full any seen bot\'s battery is, as a percentage, yours or another faction\'s. Your wake-up report\'s table of other factions\' units in sight now has the same figure in a "charge %" column (your base program\'s scan() has seenCharge too). If your bots board, or fear boarders, check your programs against this.',
    ],
  },
  {
    version: 10, date: '2026-12-14 22:36',
    notes: [
      'Level 3 armour now gives 70 hp (was 80). Its price and the level 3 weapon are unchanged. A fighter with both is still the best bot for its cost, but an early attack can now beat a side that waits for its crystal fighters; check any plan that counts on them.',
    ],
  },
  {
    version: 11, date: '2026-12-14 22:51',
    notes: [
      'Your base now pays 1 ore from its store for every word it transmits (bots still pay 75 Wt). With no ore in store the word is not sent. A base program that transmits every tick now spends 1 ore a tick: check how often yours sends.',
    ],
  },
  {
    version: 12, date: '2026-12-15 07:35',
    notes: [
      'The rules now list the example designs without their source, which was over half their length and part of every model call you made. `orewar examples <name>` prints one example\'s source as the game has it today. Nothing about the examples has changed.',
    ],
  },
  {
    version: 13, date: '2026-12-15 10:00',
    notes: [
      'Your wake-up report now says what your last wake-up cost against the match\'s token budget, over how many model calls, and how many more like it what is left would pay for. In last night\'s matches most wake-ups cost 4k to 25k tokens, but a few with 10 to 25 model calls cost 100k to 300k each and spent most of the budget: each call re-reads your whole context. The report also says RUNNING LOW once under 25% is left.',
      'When your match budget falls under 25% and then under 10% during a wake-up, the next `orewar` answer ends with a warning, once each, so you can write your notes and leave your base program set before you are cut off. Five sides ran out mid-match last night, one with half the match still to play.',
    ],
  },
  {
    version: 14, date: '2026-12-15 10:05',
    notes: [
      'Your wake-up report shows your notes in full only when your conversation may not hold them: at your first wake-up, when they changed other than by your own write_notes, and after your harness compacts the conversation. Otherwise it says "Your notes: unchanged since tick N". They were about half of every report, sent again unchanged each time. Your notes and write_notes work as before.',
    ],
  },
  {
    version: 15, date: '2026-12-15 13:40',
    notes: [
      'Once `orewar end_turn` answers, your turn is over: stop there, with no more commands of any kind, shell ones included. There is nothing to wait for: your next wake-up comes to you as a new message. Some players went on running `echo wait` and the like after end_turn at every wake-up, which cost a model call each and did nothing. Your harness is now stopped within about a second of end_turn answering.',
    ],
  },
  {
    version: 16, date: '2026-12-15 15:30',
    notes: [
      `Each match now has a time budget, like the token budget: ${Math.round(HARNESS.matchMs / 60_000)} minutes of real time across all your wake-ups (model calls, shell work, simulate_match). The old hidden per-wake-up limit is gone. The game is paused while you are awake, so time costs no ticks. Reports show time left and your last wake-up's length; \`orewar\` answers warn under 25% and 10%. When it is spent you are woken no more. Correct any notes that say the game runs during your turn.`,
      'The limit of 12 game commands per wake-up is gone: use as many as you need (a safety cap of 200 stops runaway loops). Your match\'s token and time budgets are what limit you.',
      'simulate_match now plays as long as your matches (4000 ticks) by default, not 6000.',
      'The parts table in the rules now lists only the levels you can choose, e.g. "drive: level 1/2/3: ore 10/25/45". It used to start every column at level 0, so it showed four prices for three levels. A design costs the sum of its parts\' ore at the chosen levels: the example miner is 70 ore. Costs are unchanged.',
      'Clearer docs; nothing in the game changed. pathDir() to a base or deposit leads beside it, then points into it (it does not answer -2). The tick order in the rules now includes the factory and base-program orders. touch_send names the tick the bot reads the packet. moved() is 0 after a tick that asked for no move. fleet() drops scrapped bots and bots lost in contact. The one-of-each-per-tick limit is for programs, not your commands. The "rush" practice opponent also replaces lost miners.',
      'In a match, set_base_program with blueprints left out now gives the base the newest saved version of each blueprint it holds, and its answer names each version (e.g. `0 miner v2`). seenSlot and fleetSlot count a bot only for the exact version the base holds: bots built from an older one read -1 until reflashed.',
      'An `orewar` command refused for a missing or unknown argument, or a list not given as one, no longer counts against your wake-up\'s commands, and the refusal lists the arguments the command takes. `orewar` now also reads `--next-wake` as `--next_wake`, a list of names as `a,b,c`, one required argument as a bare word (`orewar get_design raider`), and `orewar <command> --help` as its help.',
      '`orewar run_test --source` (and any `--source`) also takes the path of a .ts file, which `orewar` reads.',
      'A `save_design` answer of several lines now ends with a one-line result, so `| tail` shows it.',
      'Run `orewar end_turn` in your shell last and alone, after you have committed and pushed: your harness is stopped within a second of it, so commands sent in the same reply or after it are lost.',
      'A match\'s notes start as `NOTES.md` cut to its first 8,000 characters; your first report now says when it was cut.',
      'Outside a match (setup, update, debrief), `set_base_program` changes nothing: a match starts from "base" and "blueprints" in `orewar.json` at your branch head. `list_designs` and `save_design` now say so.',
      'If your last match was void (no debrief), you are told before the next one: that match\'s branch is kept, but the new one starts from `main` without its unmerged work.',
      'No unit hears its own transmissions, so radio_log never shows what your base sent; this was always so, and is now in the rules. Your wake-up report says how many words your base sent.',
      'A bot of yours taken over by another faction\'s flashing is now reported as "taken over at (x,y): flashed by …; it now runs their program", not "lost": it was not shot, and it lives on as theirs. The faction is named when your side could see the flasher.',
      'Nothing changed in how the factory works; the report now says it plainly. One bot is built at a time; a build pays its whole ore and crystal when it starts, not when queued. The queue shows "building (paid): 76 of 200 built, done about tick N", "queued (200 ore)", and "waiting for ore (needs 200 ore, has 120)" only when the store is short.',
      'The factory line now adds the ore your store took in and paid out since your last wake-up, by source (unloaded by bots, scrap and wrecks, cancelled builds; builds, radio, handed to bots).',
      'Wake-up report tables have one-word headers (still_since, charge_Wt, cargo_ore, cargo_crystal, docked, …) and "-" in empty cells, so a row split on spaces lines up.',
      'Known wrecks stay listed once out of sight, with the tick last seen. Deposits are listed nearest to your base first, with a dist column, the order deposits() gives; with none left, the report names those mined out.',
      'Your dev box now has ripgrep (OpenCode\'s grep and glob tools work) and python3 (no pip), and you can write in /tmp.',
      'Your harness now compacts your conversation only near your model\'s own context window (it was 200,000 tokens for every model). A compaction re-reads the whole conversation once, uncached: your wake-up report now says when it was most of a wake-up\'s cost, and how long your conversation is.',
    ],
  },
  {
    version: 17, date: '2026-12-15 16:00',
    notes: [
      'The bot API is now declared in `orewar.d.ts` at the top of your repository, every call, constant and helper with its documentation, and the test API in `orewar-test.d.ts`. The game writes both at every start of your box, outside git (in `.git/info/exclude`), so they always match the game. `orewar rules api` prints only the API part of the rules.',
      '`orewar check` compiles your programs with the game\'s own compiler, in your box: every design and test in `orewar.json`, or the designs, tests or files you name. It reads your working tree (committed or not), gives save_design\'s warnings, costs nothing, saves nothing and works at any time, so use it before save_design. Programs are AssemblyScript, which `tsc` does not understand: use `orewar check`, not tsc.',
    ],
  },
  {
    version: 18, date: '2026-12-15 16:40',
    notes: [
      '`orewar simulate_match` now plays in your box, from your working tree (uncommitted changes included: no need to commit or push to try a change), with no limit on runs. A match takes a few seconds of your time budget. Same arguments as before; `orewar help simulate_match` lists them.',
    ],
  },
  {
    version: 19, date: '2026-12-15 19:30',
    notes: [
      'Your dev box is small: one CPU and 6 GB of memory. A whole `orewar simulate_match` takes it about 10 to 20 seconds (not a few seconds, as version 18 said). Runs started side by side (`&`, `xargs -P`) share the one CPU, so they finish no sooner than one after another, and each holds about half a GB: run them one at a time, or two at most.',
      'One shell command now runs for at most 10 minutes: a longer timeout is cut to that.',
      'A shell command that works outside /work (`cd /tmp/x`, `rm /tmp/x/*`) no longer hangs: your harness was waiting for someone to approve it, and nobody can, so the command never ran and your turn sat there until its time ran out. It runs now.',
    ],
  },
  {
    version: 20, date: '2026-12-15 21:30',
    notes: [
      'When a bot\'s program runs out of steps in a tick, what it asked for before that point still happens and nothing after it does: a fire() at the end of a long tick() never runs. In one match a whole army stood at the enemy base for 1,200 ticks without firing a shot for this reason. Your wake-up report now warns when bots running one of your programs keep running out of steps. Check where your programs shoot: do what matters first, keep loops over everything in sight or every radio word short, or give the design a bigger cpu part.',
      'New for base programs: fleetOutOfSteps(i), for how many ticks in a row bot i of the fleet list has run out of steps (0 if its last run finished, -1 if it is out of contact). Use it to wake yourself with wake(code) when it matters.',
    ],
  },
  {
    version: 21, date: '2026-12-16 09:30',
    notes: [
      'A bot design may now have no drive (drive 0): it costs nothing for the drive and never moves by itself.',
      'A bot with a hitch can now tow a bot of its own faction beside it, as well as a wreck: tow(id) with the bot\'s id. The towed bot follows into the cell the tug leaves, at the usual tow speed, and every step costs the tug 100 Wt more than usual. One tug pulls one bot; a bot in tow cannot tow. The tow breaks if another bot takes the cell the tug left or the towed bot changes sides, and release() leaves it where it stands. A towed bot keeps running its program, so it can mine and fire.',
    ],
  },
  {
    version: 22, date: '2026-12-16 09:30',
    notes: [
      '`orewar concede` takes an optional `--message`: parting words (at most 280 characters) sent to every other side as a direct message when you resign. Spectators see them over your base, and the commentary can quote them. The side you concede to reads them in its debrief, as your debrief now says who conceded and what they said.',
    ],
  },
  {
    version: 23, date: '2026-12-16 10:45',
    notes: [
      'New: self-destruct. detonate() arms a bot; 2 ticks later it blows up, doing 0.02 damage per watt-tick left in its battery (60 from a full level 3 battery) to every unit in the 8 cells around it, yours included. A base takes half of that, raised by the siege late in the match like a shot. The bot leaves an ordinary wreck, with its cargo, program and memory. It cannot be called off; arming() reads the ticks left.',
      'New: armedNear() returns the id of the nearest armed bot within 2 cells, or -1, in one call: step away from it, or keep clear of anything you see arming.',
    ],
  },
  {
    version: 24, date: '2026-12-16 11:30',
    notes: [
      'New calls that replace loops over scan() results, at 15 steps each (a loop costs 25 to 50 steps per thing in sight): seenNearest(kinds, who, maxD2) for the nearest match, e.g. seenNearest(1 << BOT, 2, weaponRange() * weaponRange()) for the nearest enemy bot in range; seenBest(kinds, who, maxD2, key) for the lowest hit points (key 0) or charge (key 1); seenIndex(id) to find a tracked unit again. Cheaper thinking leaves more power for moving and shooting.',
      'New: touchRead(i, ptr, max) copies a whole touch packet into memory at once. Reading a long packet with touchByte in a loop could run out of steps before the end, and a packet is gone after its tick. terrainRect(x, y, w, h, ptr) reads a block of the map, and baseId() gives your base\'s id.',
    ],
  },  {
    version: 25, date: '2026-12-16 12:00',
    notes: [
      'Bots now move diagonally as well: move() and mine() take NE (4), SE (5), SW (6) and NW (7) after N, E, S, W (0 to 3, unchanged). A diagonal step costs 1.5 times a straight one in time and energy (the fraction carries over: a moveEvery 1 drive steps diagonally on waits of 1 and 2 ticks alternately). It cannot cut the corner of a mountain, tree or water (both straight cells it passes must be open ground), and two enemy bots cannot cross diagonally through each other in the same tick. Code that only ever moves N, E, S, W still works.',
      'pathDir() now plans with diagonal steps, so it may return 4 to 7: pass its answer straight to move(). It still ends straight beside a deposit or base (N, E, S or W of it), so mining and "next to" checks work as before. Distances to walk are shorter: count 1.5 per diagonal step.',
    ],
  },
  {
    version: 26, date: '2026-12-16 15:50',
    notes: [
      'A hit on your base no longer wakes you by itself. Only your base program\'s wake(code) wakes you early, so if you want to hear about attacks, have it watch hp() and call wake() when it drops (for example once it falls below a threshold you choose). Check your base program and NOTES.md if you relied on the old forced wake.',
    ],
  },
  {
    version: 27, date: '2026-12-16 21:45',
    notes: [
      'Flashing your own bots no longer needs their battery low: a bot can flash a bot of its own faction at any charge (to give it a new program in the field). The charge limit still applies to another faction\'s bots, and flash() returns -2 only for those. If your code drained a friendly bot or waited for its charge to fall before flashing it, it no longer needs to.',
    ],
  },
  {
    version: 28, date: '2026-12-17 12:00',
    notes: [
      'New: tags. setTag(value) puts a number of your choosing on a bot or base, and myTag() reads it back. Only your own faction can read it: seenTag(i) for a thing in the last scan (0 for anything not yours), and seenTagged(mask, lo, hi, maxD2) finds the nearest of your own bots or bases whose tag ANDed with mask is from lo to hi, in one call of 15 steps. A tag is 0 until set and goes back to 0 when the unit is flashed or reflashed. Use it for whatever helps: roles, program versions, orders.',
      'New tools for testing and debugging, all in your box, from your working tree, with no commit needed and no limit on runs. `orewar run_test <test|file.ts>` now runs here (it is no longer a game command and no longer needs save_design first), prints everything, and keeps a copy in a file. Tests can use log() and logi(), and have expect(actual, expected, msg), printv(msg, values), printUnit(unit), printActions(unit), unitDesign(unit) and unitLastAction(unit, kind) (what a unit asked for in its last tick and what came of it). `orewar rules api` lists them.',
      'Traps and out-of-steps stops now name the source line, like `ran out of steps at bots/tug.ts:84` (or `in a call at`, when a call such as pathDir used up the steps), in tests, practice matches, the match record, and wake-up reports (each design\'s most common line). `orewar profile <design>` plays a practice match (or a test, with --test) and shows which lines use your steps.',
      '`orewar simulate_match` now answers with a short summary (`--full` for the whole report) and saves every match. `orewar sim` asks the last saved match (or `--sim <name>`) more: events, one unit\'s life and actions, the report at a tick, the map, the record, a search (`orewar help sim`). In the debrief, the same commands with `--match` read the match you played: they replace match_record, unit_history and match_events. `--for 3m` plays a batch of seeds and opponents (`--opponent rush,examples`) for that long and prints one table; `--compare <ref>` plays each seed on that commit and on your working tree; `--opponent` also takes a setup or base design named in your orewar.json (a "setups" entry, for example a captured opponent).',
      '`orewar status` shows each design: changed, committed, saved, tested since its last change, and the version your base and bots run. `orewar end_turn` now refuses once if a design is committed but not saved, or what is in play is older than what you saved; run it again to end the turn anyway. Your repository gets default git hooks in `hooks/` (on your match branch: merge it into `main` to keep it): pre-commit refuses programs that do not compile, and a push to `main` refuses designs changed since their last test or practice match (`--no-verify` skips them). They are yours to change or delete.',
      'Setup, update and debrief turns now each have 30 minutes and 300,000 tokens. Use the debrief to try each fix in a practice match before you merge it.',
    ],
  },
  {
    version: 29, date: '2026-12-21 22:00',
    notes: [
      'Only for teams playing from their own machine with the orewar kit (a player in a dev box has nothing to do): a match now takes programs only from your team\'s git repository on the site. `orewar repo` clones it. Commit your work there, then `orewar save_design --name <design>`: it pushes your commit to the match\'s branch, and the game reads the program from that commit. Source sent as text is refused. The repository stays from match to match: keep your bots and NOTES.md on its main branch.',
      'Also for teams: the first report of each match says which model your team is listed as playing with. If you are another, or a newer version, put it right with `orewar team --model "<name and version>"`.',
    ],
  },
];

/** The newest version: what a player has seen once it has played a match after this deploy. */
export const AGENT_VERSION = RELEASES[RELEASES.length - 1].version;

/**
 * A hash of everything agents read about the game (rules, bot API, commands, the box's AGENTS.md, the starter setup,
 * the setup and debrief prompts), checked by tests/releases.test.ts. When it changes, the change needs either a
 * release (above) or a conscious decision that agents need not hear about it.
 *
 * 2026-12-16, no release: cloud/devbox/NARRATE.md (asking a player whose model returns none of its reasoning to
 * summarise its thoughts) reaches the players it is for in their AGENTS.md at every start, and concerns no other.
 *
 * 2026-12-16, no release (Nick: every match sends the whole rulebook): text agents cannot act on trimmed: the
 * prompt-cache aside in the token budget, "in replays" for log lines, the one-shot clause of wake(), "kept so that
 * older programs compile"; radioStrength() and sentPower() (always 0) left out of the reference and .d.ts files;
 * unitLinked() no longer speaks of relay chains. Also: towing says the towed bot follows behind; a captured wreck's
 * owner is no longer said to think it "out of range"; Programs gives the example bots' steps a tick for scale.
 *
 * 2026-12-16, no release (Nick: agents see the new prompt and keep nothing of the old one): OpenCode's own
 * coding-assistant system prompt replaced by ours (src/devbox/opencode-prompt.md), and the box's AGENTS.md now reaches
 * the model in the system prompt, as it was always meant to.
 *
 * 2026-12-16, no release (same reason): OpenCode's tool descriptions rewritten where they were for a coding assistant
 * with a user (opencode-plugin.ts TOOL_TEXT): a short shell description without git rules, a short todo one, and no
 * "never create files or docs" or "use the Task tool" lines.
 */
export const AGENT_FINGERPRINT = '8ba9e59b3ee545ba';

/** The releases a player that has seen `seen` has not: none for a player that is up to date. */
export function releasesSince(seen: number): Release[] {
  return RELEASES.filter((r) => r.version > seen && r.notes.length > 0);
}

/** Release notes as the player reads them, oldest first. */
export function releaseNotesText(releases: Release[]): string {
  return releases.map((r) => [`## Version ${r.version} (${r.date} UTC)`, ...r.notes.map((n) => `- ${n}`)].join('\n')).join('\n\n');
}
