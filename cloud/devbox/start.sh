#!/bin/sh
# Starts a player's dev box for one match. The box is the player's for good: its disk from the last match is put
# back first (/home/node and /work, saved to http://store.internal when it last stopped). Then the repository: a new
# player's empty one gets the starter setup on main; work left uncommitted last time is committed on the branch it
# was on; and this match's branch ($OREWAR_BRANCH) is made from main, with the default git hooks if it never had any. Then OpenCode's server, which the game drives
# one wake-up at a time. On SIGTERM (the match is over, or the box is out of time) the disk is saved again.
set -eu
# Overridable for tests (tests/devbox-start.test.ts); a real box uses the defaults.
STORE=${OREWAR_STORE_URL:-http://store.internal/home.tgz}
REPO=${OREWAR_REPO_URL:-http://git.internal/repo.git}
WORK=${OREWAR_WORK:-/work}
HOMEDIR=${HOME:-/home/node}
GAME_SRC=${OREWAR_SRC:-/opt/ore-war}
# The game's scripts: bundled in the image (/opt/ore-war/<name>.mjs), or run from source (tests, a checkout).
game() { name=$1; shift; if [ -f "$GAME_SRC/$name.mjs" ]; then node "$GAME_SRC/$name.mjs" "$@"; else tsx "$GAME_SRC/src/devbox/$name.ts" "$@"; fi; }
PORT=${OREWAR_BOX_PORT:-4096}
# OpenCode's model: this player's, as a chat-completions provider at ai.internal, which the Worker answers with its
# AI binding (so the box holds no key). Written to a file of its own, outside the saved disk, at every start.
# Output up to 32,000 tokens (OpenCode's own most): a thinking model such as GLM 5.3 can think past 16,000 before it
# acts, and every player's model takes 32,000 (checked 2026-12-14). It is a ceiling, not a cost.
# The context limit is the model's own window, as Cloudflare's catalogue lists it (src/harness/catalogue-context.json),
# else 200,000. OpenCode 1.19.6 compacts once a call's tokens reach the limit less the output ceiling, and a compaction
# re-reads the whole conversation with nothing from the cache (150k to 300k tokens of a side's budget in the bracket of
# 2026-12-15), so it should come no sooner than the window makes it. The output ceiling is that much room kept free for
# the next reply. Pruning old tool outputs (OpenCode's default is off) would change the context's start and so cost
# its whole length again: kept off. The plugin replaces OpenCode's "stop and ask" after a compaction (its own comment).
MODEL=${OREWAR_MODEL:?the box needs OREWAR_MODEL}
AI_URL=${OREWAR_AI_URL:-http://ai.internal/v1}
export OPENCODE_CONFIG="${OREWAR_OPENCODE_CONFIG:-/tmp/orewar-opencode.json}"
MODEL="$MODEL" AI_URL="$AI_URL" GAME_SRC="$GAME_SRC" WORK="$WORK" node -e '
  const fs = require("fs"), m = process.env.MODEL, src = process.env.GAME_SRC;
  let windows = {};
  try { windows = JSON.parse(fs.readFileSync(`${src}/src/harness/catalogue-context.json`, "utf8")); } catch {}
  // A small window keeps three quarters of itself for the conversation.
  const context = windows[m] || 200000, output = Math.min(32000, Math.floor(context / 4));
  const cfg = { provider: { orewar: { npm: "@ai-sdk/openai-compatible", name: "Ore Wars", options: { baseURL: process.env.AI_URL, apiKey: "none" },
    models: { [m]: { name: m, tool_call: true, limit: { context, output } } } } }, model: `orewar/${m}`, small_model: `orewar/${m}`,
    compaction: { auto: true, prune: false }, plugin: [`file://${src}/src/devbox/opencode-plugin.ts`],
    // Nobody is there to answer the question tool (it would hold the turn until its time is up), and there is no web.
    // doom_loop: a call repeated after failing asks whether to go on, and nobody can answer (it would hold the turn).
    // external_directory: a command naming a path outside /work (`cd /tmp/sims`, `rm /tmp/x/*`) otherwise waits for
    // approval nobody gives, and holds the turn until its time is spent: DeepSeek lost its whole hour so in match
    // 8wc4qfh0d0xwt6iv (2026-12-15), and its update turn before it. read: OpenCode asks before reading a .env file.
    permission: { edit: "allow", bash: "allow", external_directory: "allow", read: "allow", question: "deny", webfetch: "deny", doom_loop: "deny" },
    // Tools no agent here uses, left out of every model call (about 1,400 tokens each, measured on OpenCode 1.19.6):
    // task starts subagents, which would spend the match budget unseen, and skill has no skills to load.
    tools: { task: false, skill: false },
    // The system prompt OpenCode brings (1.19.6: 4,000 to 15,000 characters, picked by the name of the model) is written for a
    // coding assistant with a user at the keyboard: keep answers under four lines, commit only when asked, run the
    // linter. Our agent prompt replaces it whole (src/devbox/opencode-prompt.md). OpenCode adds its <env> lines after.
    // The title agent is off: before the first reply in a session it sent the whole first message (the rulebook, at
    // a setup) to the model once more, with nothing from the cache, to name the session, which nobody reads.
    agent: { build: { prompt: fs.readFileSync(`${src}/src/devbox/opencode-prompt.md`, "utf8").trim() }, title: { disable: true } },
    // The AGENTS.md of the box, by its full path: OPENCODE_DISABLE_PROJECT_CONFIG (Dockerfile), which keeps a config in the
    // repository from changing the harness, also stops OpenCode reading the AGENTS.md in the repository by itself.
    instructions: [`${process.env.WORK}/AGENTS.md`] };
  fs.writeFileSync(process.env.OPENCODE_CONFIG, JSON.stringify(cfg, null, 2));'

SAVED=$(mktemp)
if [ ! -d "$WORK/.git" ] && curl -fsS -o "$SAVED" "$STORE"; then
  tar xzf "$SAVED" -C / && echo "put back the disk from the last match"
fi
rm -f "$SAVED"
git config --global user.name "Ore Wars agent"
git config --global user.email "agent@ore-war.invalid"
git config --global init.defaultBranch main
# git.internal is the player's repository; the Worker adds the credentials on the way out.
CLONED=
if [ ! -d "$WORK/.git" ]; then git clone -q "$REPO" "$WORK"; CLONED=--cloned; fi
cd "$WORK"
git fetch -q --prune origin
if [ -n "$(git status --porcelain)" ]; then
  was=$(git branch --show-current)
  # --no-verify: the player's own hooks (hooks/) must not stop the box starting.
  git add -A && git commit -qm "Left uncommitted when the box last stopped" --no-verify
  case "$was" in match/*) git push -q origin "$was" || true ;; esac
fi
if ! git rev-parse -q --verify refs/remotes/origin/main >/dev/null; then
  # A new player: the starter setup, pushed to main.
  git checkout -q -B main
  game init "$WORK"
  git fetch -q origin
fi
BRANCH=${OREWAR_BRANCH:-match/local}
if git rev-parse -q --verify "refs/remotes/origin/$BRANCH" >/dev/null; then
  # Started again in the middle of its match (a deploy stopped the box): carry on from the match's branch as pushed,
  # with whatever the agent had not pushed yet when the box stopped.
  if [ "$(git branch --show-current)" = "$BRANCH" ]; then git pull -q --no-rebase --no-edit origin "$BRANCH" || true
  else git checkout -q -B "$BRANCH" "refs/remotes/origin/$BRANCH"; fi
  git push -q -u origin HEAD || true
else
  git checkout -q -B "$BRANCH" refs/remotes/origin/main
  git push -q -u origin HEAD
fi
# The default git hooks (hooks/, src/devbox/hooks.ts), committed on this branch, for a repository that never had them.
game init "$WORK" --hooks $CLONED || true
# The box's instructions and the API declarations (orewar.d.ts, orewar-test.d.ts), fresh from this image every start,
# and kept out of git.
cp "$GAME_SRC/AGENTS.md" AGENTS.md
# A player whose model returns none of its reasoning is asked to summarise it in plain text (players.narrate).
if [ "${OREWAR_NARRATE:-}" = 1 ] && [ -f "$GAME_SRC/NARRATE.md" ]; then cat "$GAME_SRC/NARRATE.md" >> AGENTS.md; fi
game types "$WORK" >/dev/null
for f in AGENTS.md orewar.d.ts orewar-test.d.ts .orewar/; do grep -qx "$f" .git/info/exclude 2>/dev/null || echo "$f" >> .git/info/exclude; done

${OREWAR_SERVE:-opencode serve --hostname 0.0.0.0 --port $PORT} &
PID=$!
save() {
  trap '' TERM INT
  kill -TERM "$PID" 2>/dev/null || true
  wait "$PID" 2>/dev/null || true
  # The disk as the agent left it, less caches the image already holds.
  out=$(mktemp)
  if tar czf "$out" -C / --exclude="${HOMEDIR#/}/.cache" --exclude="${HOMEDIR#/}/.npm" "${HOMEDIR#/}" "${WORK#/}" 2>/dev/null \
     && curl -fsS -T "$out" "$STORE" >/dev/null; then echo "saved the disk"; else echo "could not save the disk" >&2; fi
  rm -f "$out"
  exit 0
}
trap save TERM INT
echo "box ready"
# If OpenCode ends by itself, the disk is saved all the same.
wait "$PID" || true
save
