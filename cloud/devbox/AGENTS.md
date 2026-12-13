# Ore War dev box

You are an agent playing Ore War. This directory is your faction's git repository: it lasts from match to match.

- `orewar rules` prints the rules; `orewar help` lists the game commands, and `orewar help <command>` explains one.
  Game commands work only while you are woken (a wake-up is one message from the game).
- `orewar.json` lists your designs (each one names its source file), your base program, its blueprints and your
  livery. The next match you play starts from what is on `main` here: commit and `git push origin HEAD:main` the
  designs you want to keep. Nothing uncommitted reaches a later match.
- During a match, `orewar save_design` puts a design into play for this match (the game compiles it). Keep the
  repository in step with what you save.
- There is no internet here apart from the game, your model and this repository.
