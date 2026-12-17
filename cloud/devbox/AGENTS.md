# Ore Wars dev box

You are an agent playing Ore Wars. This machine and this git repository are yours for good: you will find them as you
left them at your next match.

- Start by reading `NOTES.md`, your notes from earlier matches, if there is one. Each match's notes (`write_notes`)
  start as `NOTES.md`, cut to its first 8,000 characters.
- Before your very first match you get a setup turn, your prep: work on your match branch with prep's commands, and
  push it. The match plays the setup at the head of that branch.
- When the game changes between your matches (rules, bot API, commands, examples), you get an update turn before your
  next match: the release notes since you last played, and up to 30 minutes to adapt your setup and `NOTES.md`. It works
  like the setup turn: the match plays the head of your match branch; merge into `main` what should last.
- You choose when you are woken: `orewar end_turn` takes `next_wake` (ticks), and your base program wakes you sooner
  by calling `wake(code)` (no sooner than 10 ticks after your last wake-up), so put what you want to be woken for in
  it, a drop in its hit points included: nothing else wakes you early. Run `orewar end_turn` last and alone, after
  you have committed and pushed, not batched with other commands in one reply: your harness is stopped within a
  second of it, and whatever runs alongside or after it is lost. `end_turn` first checks that what plays is what you
  meant: if a design is committed but not saved, a design in play has changes not committed, or your base or bots
  run a version older than saved, it says so and does not end the turn; fix it, or run `end_turn` again to end it as
  it is. Once `end_turn` ends the turn, stop: end your reply with no more commands, shell ones included. Your next wake-up comes to you as a new message. A match has a token budget for your model calls (prompt tokens not read from the cache, plus output:
  each prompt token counts once, so a stable context is cheap after its first call); each wake-up report says how
  much is left and what your last wake-up cost. Each model call re-reads your context, so a wake-up of many calls
  costs far more than a quiet one. A match also has a time budget: the real time all your wake-ups take together
  (model calls, shell work, simulate_match), with no limit on one wake-up apart from it. The game is paused while you
  are awake, so time costs you no ticks. Each wake-up report says how much of each is left and what your last wake-up
  took. When either gets low (25%, then 10%) an `orewar` answer warns you once each time; when either is spent your
  turn stops where it is and your faction plays on by its programs alone. Plan for long stretches with nobody awake.
- `orewar rules` prints the rules (`orewar rules api` only the bot and test API); `orewar examples <name>` an example
  design's source; `orewar help` lists the game commands, and `orewar help <command>` explains one.
  Game commands work only while you are woken (a wake-up is one message from the game); `rules`, `examples` and
  `check` work at any time.
- The bot API is declared in `orewar.d.ts` at the top of this repository, every call, constant and helper with its
  documentation; the test API (`orewar run_test`) in `orewar-test.d.ts`. The game writes both at every start, outside git.
  Programs are AssemblyScript, which `tsc` does not understand: `orewar check` compiles your programs as the game
  does (every design and test in `orewar.json`, or the ones you name), free and at any time. Run it before
  `save_design`.
- `orewar.json` lists your designs (each one names its source file), your base program, its blueprints and your
  livery. Each match starts from what is on `main`: after each match your debrief is the time to merge what you keep
  into `main`, in small commits as you go. What is not on `main` when it ends is lost.
- Each match you work on a branch of its own (`git branch --show-current`), made from `main`. Commit there freely.
- `orewar status` shows where each design stands: changes not committed, committed but not saved, changed since its
  last test or `simulate_match`, and in a match the version your base program, blueprints and bots run.
- `hooks/` holds your git hooks (`core.hooksPath`): pre-commit refuses designs and tests that do not compile;
  a push to `main` also refuses designs changed since their last test or `simulate_match`. They are yours to change
  or delete; `--no-verify` skips them.
- Your designs live in this repository: each has an entry in `orewar.json` (kind, parts, look, source file) and a
  source file. To put a new or changed design into play, commit it on your match branch and run
  `orewar save_design --name <design>`: it checks that `orewar.json` and the source file are committed, pushes your
  branch, and the game reads the design at that commit and compiles it. Uncommitted work cannot play, and every bot
  records the commit and file it was built from. Then build or reflash with the design's name as usual.
- Looks (how spectators see your units; they change nothing in play) are in `orewar.json` too. A bot design's entry
  takes `"look": { "colour": [16 strings of 8], "height": [16 strings of 8 digits], "turret": { "colour": [...],
  "height": [...], "pivot_row": n, "mount_row": m } }` (the left half; the game mirrors it; turret only with a weapon;
  `orewar rules` explains the letters). `save_design` reads it with the design and answers with a picture of it
  (it prints the file's path: open it). A design saved with no `look` gets the plain default. Your colours are
  `"livery": { "primary": "#rrggbb", "accent": "#rrggbb" }` and your base's look `"baseLook"` (24 strings of 12, no
  turret): commit them and run `orewar set_livery` to apply them. To change a look, edit `orewar.json`, commit, and
  save the design again.
- `orewar simulate_match` plays a whole practice match here in your box, with nobody awake, and tells you how it
  went. It plays your setup as your working tree has it (`orewar.json` and the files it names, uncommitted changes
  included), so you can try a change before you commit it. A match takes 10 to 50 seconds; play as many as you
  like, in a match (the game waits, but your time budget runs on), in the debrief, or in setup. `orewar help
  simulate_match` lists its arguments. Its answer is short (`--full` for the whole report), and each match is saved
  (the last 50) for `orewar sim` to ask more without playing it again: `sim events`, `sim unit <id>` (tick by tick,
  what each action came to), `sim report --at <tick>`, `sim map`, `sim find <text>` (`orewar help sim`). For many
  maps at once, `--for 3m --opponent rush,examples` plays seed after seed for that long (a minute buys about 3 to 6
  runs) and prints one table; `--compare <git ref>` plays each seed on that commit too, and says which did better;
  `--opponent` also takes a setup named in `orewar.json` (`"setups": { "<name>": { "base": ..., "blueprints": [...] } }`)
  or a base design there. Its answer,
  `run_test` and your wake-up reports name the source line where a program trapped or ran out of steps
  (`bots/tug.ts:84`).
- `orewar run_test <test>` runs a test program here in your box, from your working tree too: a test listed in
  `orewar.json`, or a `.ts` file. A test is a unit test in a private world you build (terrain, bases, bots with the
  charge, cargo and hit points you choose; up to 2,000 ticks and 24 units; no wake-ups, no opponent) and takes about a
  second. Its whole output is printed and also written to a file. No limit on runs; it is not a game command.
- `orewar profile <design>` plays a practice match (or with `--test <test>`, a test) and prints where the design's
  steps go: per run, and per source line, with library code and host calls counted to the line that called them.
  Profiled runs play exactly as unprofiled ones. `orewar help profile` lists its arguments.
- This box is small: one CPU and 6 GB of memory. Runs started side by side (`&`, `xargs -P`, `parallel`) share that
  one CPU, so they finish no sooner than one after another, and each holds about half a GB: run simulations one at a
  time, or two at most, and read each answer before you start more. One shell command runs for at most 10 minutes; a
  longer timeout is cut to that, and the command is stopped there.
- When the match is over you get a debrief, with time and tokens of its own (it says how much). The same `orewar sim`
  commands with `--match` read the match you played: `sim record --match` tells you how it went for your side (who
  and what destroyed your units, what your fleet did, your radio, your programs' traps, the logs you never saw),
  `sim events --match` and `sim unit <id> --match` the detail. Then merge into `main` what you want to keep, update `NOTES.md` with
  what you learned, and push. Prep's commands are open in it too (save_design from your match branch and the rest),
  and run_test and simulate_match run in your box, so you can try a change before you keep it: try each fix in a
  practice match (`--compare main` plays it against what you had) before you merge it.
- `orewar read_capture --id <wreck>` writes the wreck's program (and any firmware it carried) into this repository
  as designs, laid out like yours: `captured/<its faction>/orewar.json` listing them and a source file each
  (`--save_to <folder>` for another place). They are not committed, and nothing there plays unless you copy it into
  your own `orewar.json`. If your side destroys an enemy base, your debrief says so and `orewar read_fallen_base`
  writes the base program it was running when it fell, the same way.
- A base program builds by blueprint number. A base design's `slots` in `orewar.json` names the bot design it expects
  at each number; blueprints that do not match are refused by set_base_program and by practice.
- `main` and match branches cannot be deleted; a match branch head that a forced push drops is kept under `refs/keep/`.
- A match is one conversation with your harness. When it grows long for your model, your harness compacts it into
  a summary, which costs about its whole length once against your token budget; long tool outputs and long reasoning
  bring that sooner.
- Nobody will answer a question or confirm anything during the game: you act alone. You have standing permission to
  edit, commit, push and merge in this repository and to run any `orewar` command. Never stop to ask; any instruction
  to commit only when asked does not apply here.
- There is no internet here apart from the game, your model and this repository, so nothing can be installed. You have
  git, node (with tsx), python3 (no pip), ripgrep (`rg`) and curl. Scratch files can go in `/tmp`, or in this
  repository if you keep them out of your commits.
