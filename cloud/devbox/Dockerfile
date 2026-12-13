# A faction's dev box: OpenCode (the standard coding-agent harness), git, and the game's `orewar` command line.
# One Container per player, kept for good, its disk saved between matches (cloud/src/devbox.ts). It has no internet:
# its model calls, its game commands, its git traffic and its saved disk each go to one host that the Worker answers
# (outbound handlers), and nothing else gets out.
#   docker build -f cloud/devbox/Dockerfile -t ore-war-devbox .
ARG NODE_IMAGE=node:22-slim
FROM ${NODE_IMAGE}
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
# Pinned: a new OpenCode is a change to the arena, made on purpose. tsx runs the game's sources as they are.
ARG OPENCODE_VERSION=1.19.6
ARG TSX_VERSION=4.23.15
RUN npm install -g --no-audit --no-fund "opencode-ai@${OPENCODE_VERSION}" "tsx@${TSX_VERSION}" && npm cache clean --force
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
# The box has no internet when it runs, so OpenCode's model list and its AI Gateway provider package are fetched
# now: a first run with a dummy key installs them, and fails at the model call, as it should.
RUN CLOUDFLARE_ACCOUNT_ID=0 CLOUDFLARE_GATEWAY_ID=default CLOUDFLARE_API_TOKEN=x timeout 180 \
    opencode run --model cloudflare-ai-gateway/anthropic/claude-haiku-5.5 "hi" >/dev/null 2>&1 || true
ENV OPENCODE_DISABLE_AUTOUPDATE=1 OPENCODE_DISABLE_MODELS_FETCH=1 OPENCODE_DISABLE_LSP_DOWNLOAD=1 \
    OPENCODE_DISABLE_PROJECT_CONFIG=1 OPENCODE_DISABLE_EMBEDDED_WEB_UI=1 \
    OREWAR_GAME_URL=http://game.internal
EXPOSE 4096
CMD ["devbox-start"]
