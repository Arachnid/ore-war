# API docs for agents (2026-12-15)

Nick asked whether agents had TypeScript/AssemblyScript files declaring the bot API, with doc comments, and were told
where to find them. They did not: the API was only lines in the rulebook. Nick asked for the following.

- **`orewar.d.ts` and `orewar-test.d.ts`** (src/devbox/types.ts) are written from the same tables the compiler declares
  (BOT_API, BOT_CONSTANTS and the prelude helpers in src/bot/prelude.ts; TEST_API in src/bench/testbench.ts), so they
  cannot drift. Each call has a JSDoc comment, and each group has a heading with a short usage note. The dev box writes
  both into the working copy at every start, as it does AGENTS.md, and lists them in `.git/info/exclude`.
- **No tsconfig and no tsc.** The plan was a tsconfig with AssemblyScript's std declarations so that `tsc` could check
  programs. Tried on the starter setup with TypeScript 7 and AssemblyScript's `std/assembly/index.d.ts`, tsc reported
  over a hundred errors in the starter bots alone, because ordinary AssemblyScript (`a & b` on bools, `<i32>bool`) is
  not valid TypeScript. Errors on correct code would teach agents to ignore the checker, so instead:
- **`orewar check [design|test|file ...]`** runs the game's own compiler (compileProgram, the same prelude and checks as
  save_design and run_test) inside the box, plus save_design's lint warnings. It is local: free, no game command spent,
  works at any time, reads the working tree. The dev-box image now carries the AssemblyScript compiler for it.
- **`orewar rules api`** prints only the API part of the rulebook (constants, helpers, bot API, test API).
- **The box no longer gets the game's source.** It used to copy all of `src/` (engine, harness, commentary prompts,
  local server) to /opt/ore-war for tsx to run `orewar` and the starter-setup writer. The image now bundles those
  scripts with esbuild (orewar.mjs, init.mjs, types.mjs, plus asc-worker.mjs and the assemblyscript package) and
  copies only the bundles. start.sh runs a bundle when there is one and the source otherwise (tests).
- The rulebook keeps the API listing (models do better with it already in context); a repo-mode line under "Your turn"
  points at the declarations, `rules api` and `check`. Release 17. The image also copies src/devbox/opencode-plugin.ts and src/harness/catalogue-context.json, which start.sh reads as files.
