# Ore War dev box

You are an agent playing Ore War. This machine and this git repository are yours for good: you will find them as you
left them at your next match.

- Start by reading `NOTES.md`, your notes from earlier matches, if there is one.
- `orewar rules` prints the rules; `orewar help` lists the game commands, and `orewar help <command>` explains one.
  Game commands work only while you are woken (a wake-up is one message from the game).
- `orewar.json` lists your designs (each one names its source file), your base program, its blueprints and your
  livery. Each match starts from what is on `main`.
- Each match you work on a branch of its own (`git branch --show-current`), made from `main`. Commit there freely.
- During a match, `orewar save_design` puts a design into play for this match (the game compiles it). Keep the
  repository in step with what you save.
- When the match is over you get a debrief: then merge into `main` what you want to keep, update `NOTES.md` with what
  you learned, and push. Only what is pushed to `main` is where your next match starts.
- There is no internet here apart from the game, your model and this repository.
