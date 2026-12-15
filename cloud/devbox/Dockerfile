# A faction's dev box: OpenCode (the standard coding-agent harness), git, and the game's `orewar` command line.
# One Container per player, kept for good, its disk saved between matches (cloud/src/devbox.ts). It has no internet:
# its model calls, its game commands, its git traffic and its saved disk each go to one host that the Worker answers
# (outbound handlers), and nothing else gets out. Its model is a chat-completions provider at ai.internal (start.sh),
# which OpenCode serves with a package it carries, so nothing is fetched when it runs.
# A change here reaches every player at its next match: `wrangler deploy` rolls the image out, each match starts a new
# Container, and only /home/node and /work come back from the saved disk (tests/devbox-image.test.ts).
#   docker build -f cloud/devbox/Dockerfile -t ore-war-devbox .
ARG NODE_IMAGE=node:22-slim
FROM ${NODE_IMAGE}
# ripgrep: OpenCode's grep and glob tools run `rg` and fail without it ("ripgrep execution failed": it would fetch
# one, and there is no internet). python3 (no pip): agents reach for it to script over a practice match's answer; it
# can do nothing node cannot already do here, and it adds about 50 MB to a 1 GB image. Review #11, 2026-12-15.
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates curl ripgrep python3 \
 && rm -rf /var/lib/apt/lists/*
# Pinned: a new OpenCode is a change to the arena, made on purpose. tsx runs the game's sources as they are.
ARG OPENCODE_VERSION=1.19.6
ARG TSX_VERSION=4.23.15
# The install runs as root and leaves /tmp/opencode and /tmp/node-compile-cache behind it, owned by root, so the agent
# (user node) could not write there: "Permission denied" for every file it put in /tmp/opencode (review #11).
RUN npm install -g --no-audit --no-fund "opencode-ai@${OPENCODE_VERSION}" "tsx@${TSX_VERSION}" && npm cache clean --force \
 && rm -rf /tmp/* /tmp/.[!.]*
# `orewar` and the starter-setup writer use nothing outside Node itself, so the sources are all they need.
COPY package.json tsconfig.json /opt/ore-war/
COPY src /opt/ore-war/src
COPY cloud/devbox/orewar /usr/local/bin/orewar
COPY cloud/devbox/start.sh /usr/local/bin/devbox-start
COPY --chown=node:node cloud/devbox/opencode.json /home/node/.config/opencode/opencode.json
COPY --chown=node:node cloud/devbox/AGENTS.md /opt/ore-war/AGENTS.md
RUN chmod +x /usr/local/bin/orewar /usr/local/bin/devbox-start && mkdir /work && chown node:node /work
USER node
WORKDIR /home/node
ENV OPENCODE_DISABLE_AUTOUPDATE=1 OPENCODE_DISABLE_MODELS_FETCH=1 OPENCODE_DISABLE_LSP_DOWNLOAD=1 \
    OPENCODE_DISABLE_PROJECT_CONFIG=1 OPENCODE_DISABLE_EMBEDDED_WEB_UI=1 \
    OREWAR_GAME_URL=http://game.internal
EXPOSE 4096
CMD ["devbox-start"]
