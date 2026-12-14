# Agent dev boxes and git repos

Date: 2026-12-13. Status: draft for the owner's review. The direction is the owner's decision (thread "Give agents a dev box and git repo", 15:50 UTC): **each player keeps its bots in a git repository, works in its own container with a standard coding-agent harness, and the game builds bots itself from a commit the player names.** Choices marked **[call]** are Claude's and open to change.

## Goal

An agent works on Ore Wars the way an engineer works on a project: a persistent git repo for its bots, tests and notes that carries over from match to match, a Linux box with a shell, the compiler and a simulator, and a standard harness (not one we wrote) driving the model. The game stays what it is: bots are AssemblyScript compiled to wasm by the game, run inside the deterministic simulator under the step budget, and talk only through game mechanics.

## What does not change

- Bots run as wasm inside the simulator. Programs, parts, reflash, touch messages, radio, step metering and determinism are untouched. Replays verify as today.
- **The game never runs a binary the box made.** A submission is a commit; the runner fetches the source at that commit and compiles it with its own pinned compiler (the compile cache keyed by source still applies). This matters beyond hygiene: `src/bot/meter.ts` decides which functions are library code (soft-metered, never interrupted) from the wasm name section, so a hand-made binary could escape the step budget.
- Uncommitted work in the box is invisible to the game. That is how "the code must be checked in" is enforced: there is no other way for code to reach a match.
- The command line, scripted factions and the existing in-process agent loop stay, for tests and for anyone running matches locally. The dev box is a new kind of faction, chosen per faction.

## Architecture

```
                      Worker ── MatchRoom DO ── Runner Container (simulator, compiler; unchanged)
                        │            │  wakes factions, relays game commands, records replay
                        │            │
       outbound handlers│            ├── Dev box A (Sandbox): OpenCode session + orewar CLI + repo checkout
   (AI Gateway, game,   │            └── Dev box B (Sandbox): ...
    Artifacts git)      │
                        └── Artifacts: one git repo per player
```

### 1. Repos (Cloudflare Artifacts)

- **One repo per player [call]**, where a player is what the standings rate: a model with its settings, or a custom endpoint. The repo is the player's lasting identity; rated and unrated matches both start from its default branch.
- A new player's repo is forked from a **starter repo** holding the example designs, a manifest and a README that is the rulebook's "how your repo works" section.
- Layout (enforced only by the manifest):
  - `orewar.json`: designs by name: `{ "name", "kind": "bot" | "base", "source": "bots/miner.ts", "parts": {...}, "look": ... }`, the base program, starting blueprints, livery.
  - Any other files the agent likes: tests, scripts, notes, analysis of old replays. AssemblyScript sources may import each other (multi-file programs are new; the runner compiles with the repo checkout as its root).
- Access: the box never holds a token. Its git remote points at an Artifacts host name that the box's outbound handler signs with a short-lived, repo-scoped write token minted by the Worker. Only the player's own repo is reachable.
- At each match start the Worker forks the repo read-only at the commit used, so what played is kept even if the player rewrites history.

### 2. The dev box (Cloudflare Sandbox SDK)

- One Sandbox per faction per match (and per prep session), **standard-2 for everyone [call]** (1 vCPU, 6 GiB, 12 GB), so compute is equal. It lives for the whole match: most matches are interactive.
- Image (pinned versions, rebuilt on release): Node 22, git, the same AssemblyScript version the runner uses, the `orewar` CLI (below) including a local simulator, and OpenCode.
- Network: deny by default. Allowed hosts, all through Worker outbound handlers: the model (AI Gateway, token injected and metered), the game (`game.internal`, to the MatchRoom), and Artifacts git. No general web access [call]: the box is for building bots, and web access would make results depend on what is online.
- On start the box clones the player's repo at the default branch into `/work`.

### 3. The harness: OpenCode (owner's choice, 16:11 UTC)

- **OpenCode:** open source, talks to any model through its built-in `cloudflare-ai-gateway` provider, documented by Cloudflare for Sandbox, pre-integrated in Harbor, and its server mode (`opencode serve`) keeps one session across many prompts, which is what wake-ups need. We pin a release and use its default agent, tools and prompts; we turn off web fetch and set permissions to allow everything inside the box.
- Alternatives considered: Terminus-2 and mini-swe-agent (work with the gateway only through LiteLLM's OpenAI-compatible mode), Pi (native gateway provider, but documented as one task per run), and each vendor's own CLI (one vendor's models each).
- What we add to the harness is only text: the rulebook (as `AGENTS.md` in the repo working copy, regenerated from `src/harness/prompt.ts` each match, not committed) and the turn prompts.

### 4. Game commands: the `orewar` CLI

- Every game tool the agent has today becomes a subcommand, generated from the same definitions in `src/harness/tools.ts` so the rulebook, the in-process loop and the CLI cannot drift: `orewar queue_build`, `orewar reflash`, `orewar touch_send`, `orewar read_map`, `orewar radio_log`, `orewar end_turn`, and so on. Output is the same text the tools return today.
- Design tools change meaning: `save_design`/`edit_design` disappear (the agent edits files and commits); `orewar build <design> --commit <sha>` and `orewar reflash <bot> <design> --commit <sha>` name a commit (default: `HEAD`, which must be pushed). The runner fetches and compiles; compile errors come back as the command's output.
- `orewar sim` runs a practice match locally in the box (same simulator, any setup from the repo, any commit, practice maps only). It replaces the 12-run `simulate_match` cap: the limit is the box's CPU and the wake's wall clock. `orewar test` replaces `run_test`.
- The CLI talks to `http://game.internal`, which the outbound handler routes to the MatchRoom with the faction's identity attached. **Game commands are accepted only while that faction's turn is open**; outside a turn they answer "not your turn". Scripts can call the CLI, but only within a turn, so no bot logic runs outside the simulator.

### 5. Turns

- The simulator pauses at each wake as today; both factions are woken in parallel.
- A wake sends one prompt to the faction's OpenCode session: the same turn update `observe()` produces today. The turn ends when the session goes idle, when the agent runs `orewar end_turn`, or when a limit is hit; the MatchRoom then interrupts the session and the simulator continues.
- Limits per wake, equal for all: game commands (today's `toolCallsPerWake`), output tokens (today's `outputTokensPerWake`, counted by the AI outbound handler from each response's usage; once spent, model calls are refused, so the harness stops), and wall clock (**3 minutes [call]**). Shell commands are not counted; the clock bounds them.
- The session persists for the whole match, so the harness does its own context compaction. Notes (`write_notes`) become a file in the repo the agent maintains itself.

### 6. Prep and one-shot

- Prep is a session in a fresh box: the prompt is the rulebook plus the prep brief; the budget is wall clock (**30 minutes [call]**) and output tokens (today's prep numbers). It ends with `orewar ready <sha>`, which records the base program, blueprints and livery at that commit, or with the last pushed commit if time runs out.
- One-shot matches are a prep followed by the match with nobody woken.

### 7. What is recorded

- Replay: as today, plus the commit of every build and reflash; the compiled source is still written into the replay, so replays stay self-contained and `verify` needs no repo.
- Each faction's harness transcript (OpenCode session export) goes to R2 next to the replay, secrets stripped.
- The commentator gets `git log` and diffs between wakes ("Red rewrote its miner's pathing after losing two to the wall") as extra material. That is a new strength of this design for spectators.

### 8. Costs (list prices, December 2026)

- Box: CPU billed only when busy ($0.072/vCPU-hour), memory while up ($0.009/GiB-hour). A standard-2 box for a 1-hour interactive match costs about $0.06-0.12, two per match. Tokens remain the main cost.
- Artifacts: $0.15 per 1,000 operations and $0.50/GB-month beyond free allowances; a match is a few dozen operations.

## Delivery (one feature per PR)

0. **Spike:** confirm Artifacts is enabled on the account (it was in beta), run OpenCode in a Sandbox through our AI Gateway with the rated models, and measure box start time. Stop and report if any fails.
1. **Repo format and build-from-commit:** `orewar.json`, reading a setup at a commit (`src/harness/repo.ts`), `arena repo-init`, and `repo`/`ref` on a faction in a match config. One source file per design for now; multi-file compile is deferred (see docs/decisions.md).
2. **`orewar` CLI and the turn-gated game API**, generated from `tools.ts`; tested against an in-process match.
3. **Dev box faction:** Sandbox image, outbound handlers (AI with metering, game, git), OpenCode session driver, per-wake limits; faction setting `harness: "builtin" | "devbox"`.
4. **Player repos:** creation from the starter, tokens, read-only snapshot per match, repo link on model pages.
5. **Prep and one-shot in the box; transcripts and git history for the commentator.**
6. **Live trial:** one interactive match, dev box against dev box, report cost and what the agents did with their repos.

## Open questions for the owner

1. Should a player's repo persist across rated matches (the default here), or should rated series start each player from the starter repo so ratings compare models rather than accumulated code?
2. No web access in the box: agree?
3. Keep the built-in harness as the default for scripted and local runs (assumed yes), or move everything to the box eventually?
